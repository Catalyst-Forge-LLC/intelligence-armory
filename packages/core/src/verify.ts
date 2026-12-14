import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { hashFile } from "./download.js";
import { nowIso, withFileLock, writeAtomic, writeJson } from "./jsonfile.js";
import { firstArmoryRelative, manifestCompareKey } from "./paths.js";
import type { VerifyIssue, VerifyReport, VerifyVerdict } from "./types.js";

const MANIFEST = "manifests/SHA256SUMS";

export interface ManifestRow {
  sha256: string;
  size: number | null;
  path: string;
}

/** `sha256  size  relative/path` with two spaces between fields. */
export function formatManifest(rows: ManifestRow[]): string {
  const lines = rows
    .slice()
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((row) => `${row.sha256}  ${row.size ?? 0}  ${row.path}`);
  return lines.length ? `${lines.join("\n")}\n` : "";
}

export function parseManifest(text: string): ManifestRow[] {
  const rows: ManifestRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^([0-9a-f]{64})  (\d+)  (.+)$/.exec(line);
    if (!match || !match[1] || !match[2] || !match[3]) {
      throw new Error(`Bad SHA256SUMS line: ${line}`);
    }
    rows.push({ sha256: match[1], size: Number(match[2]), path: match[3] });
  }
  return rows;
}

export function verifyVerdict(report: {
  checked: number;
  passed?: number;
  missing: readonly unknown[];
  changed: readonly unknown[];
  extra: readonly unknown[];
}): VerifyVerdict {
  if (report.checked <= 0) return "not_baselined";
  if (report.changed.length > 0) return "changed";
  if (report.missing.length > 0) return "missing";
  if (report.extra.length > 0) return "untracked";
  if (report.passed != null && report.passed !== report.checked) return "changed";
  return "clean";
}

export function verifySummary(report: VerifyReport): string {
  switch (report.verdict) {
    case "not_baselined":
      return report.extra.length
        ? `No checksums recorded. ${report.extra.length} files on disk have no baseline.`
        : "No checksums recorded.";
    case "clean":
      return `Verified ${report.passed} files`;
    case "changed":
      return `Verify failed: ${report.changed.length} changed, ${report.missing.length} missing`;
    case "missing":
      return `Verify failed: ${report.missing.length} missing`;
    case "untracked":
      return `Recorded files match. ${report.extra.length} untracked.`;
    default: {
      const unreachable: never = report.verdict;
      return unreachable;
    }
  }
}

export async function verifyArmory(root: string, opts: { now?: string; windows?: boolean } = {}): Promise<VerifyReport> {
  const windows = opts.windows ?? process.platform === "win32";
  const roots = await compareRoots(root);
  const manifestPath = path.join(root, MANIFEST);
  let text = "";
  try {
    text = await readFile(manifestPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const rows = text ? parseManifest(text) : [];
  const expected = new Map<string, ManifestRow>();
  const missing: VerifyIssue[] = [];
  const changed: VerifyIssue[] = [];
  let passed = 0;
  for (const row of rows) {
    const rel = firstArmoryRelative(roots, row.path, windows);
    if (!rel) {
      missing.push({ path: row.path, status: "missing", expected_sha256: row.sha256, expected_size: row.size ?? undefined });
      continue;
    }
    expected.set(manifestCompareKey(rel, windows), { ...row, path: rel });
    const abs = path.join(root, ...rel.split("/"));
    let st;
    try {
      st = await stat(abs);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        missing.push({ path: rel, status: "missing", expected_sha256: row.sha256, expected_size: row.size ?? undefined });
        continue;
      }
      throw error;
    }
    if (!st.isFile()) {
      missing.push({ path: rel, status: "missing", expected_sha256: row.sha256, expected_size: row.size ?? undefined });
      continue;
    }
    const actual = await hashFile(abs);
    if (actual !== row.sha256 || (row.size != null && st.size !== row.size)) {
      changed.push({
        path: rel,
        status: "changed",
        expected_sha256: row.sha256,
        actual_sha256: actual,
        expected_size: row.size ?? undefined,
        actual_size: st.size,
      });
      continue;
    }
    passed += 1;
  }

  const onDisk = await listArchived(root, roots, windows);
  const extra: VerifyIssue[] = [];
  for (const rel of onDisk) {
    if (!expected.has(manifestCompareKey(rel, windows))) extra.push({ path: rel, status: "extra" });
  }
  const report: VerifyReport = {
    schema: "ia.verify/1",
    checked_at: opts.now ?? nowIso(),
    ok: missing.length === 0 && changed.length === 0,
    verdict: "not_baselined",
    checked: rows.length,
    missing,
    changed,
    extra,
    passed,
  };
  report.verdict = verifyVerdict(report);
  await writeJson(path.join(root, "logs", "verify-last.json"), report);
  return report;
}

/**
 * Hash every file under weights/ and runtimes/ and rewrite SHA256SUMS to match.
 * This replaces the baseline. It does not delete archived files.
 */
export async function recordBaseline(root: string, opts: { now?: string; windows?: boolean } = {}): Promise<VerifyReport> {
  const windows = opts.windows ?? process.platform === "win32";
  const roots = await compareRoots(root);
  const files = await listArchived(root, roots, windows);
  const manifestPath = path.join(root, MANIFEST);
  await withFileLock(manifestPath, async () => {
    const rows: ManifestRow[] = [];
    for (const rel of files) {
      const abs = path.join(root, ...rel.split("/"));
      const st = await stat(abs);
      const sha256 = await hashFile(abs);
      rows.push({ sha256, size: st.size, path: rel });
    }
    await writeAtomic(manifestPath, formatManifest(rows));
  });
  return verifyArmory(root, opts);
}

async function compareRoots(root: string): Promise<string[]> {
  const resolved = path.resolve(root);
  const roots = [resolved];
  try {
    const real = await realpath(resolved);
    if (real !== resolved) roots.push(real);
  } catch {
    /* The root may not exist yet. Relative paths still use the path we were given. */
  }
  return roots;
}

async function listArchived(root: string, roots: string[], windows: boolean): Promise<string[]> {
  const out: string[] = [];
  for (const top of ["weights", "runtimes"]) {
    await walk(path.join(root, top), roots, windows, out);
  }
  return out.sort();
}

async function walk(dir: string, roots: string[], windows: boolean, out: string[]): Promise<void> {
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const ent of names) {
    if (ent.name.endsWith(".partial") || ent.name.endsWith(".tmp")) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(abs, roots, windows, out);
    else if (ent.isFile()) {
      const rel = firstArmoryRelative(roots, abs, windows);
      if (rel) out.push(rel);
    }
  }
}

export async function appendManifest(root: string, files: Array<{ absolute: string }>): Promise<void> {
  const windows = process.platform === "win32";
  const roots = await compareRoots(root);
  const manifestPath = path.join(root, MANIFEST);
  await withFileLock(manifestPath, async () => {
    let existing: ManifestRow[] = [];
    try {
      existing = parseManifest(await readFile(manifestPath, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const byPath = new Map<string, ManifestRow>();
    for (const row of existing) {
      const rel = firstArmoryRelative(roots, row.path, windows) ?? row.path;
      byPath.set(manifestCompareKey(rel, windows), { ...row, path: rel });
    }
    for (const file of files) {
      const rel = firstArmoryRelative(roots, file.absolute, windows);
      if (!rel) throw new Error(`refusing to record a path outside the armory: ${file.absolute}`);
      const st = await stat(file.absolute);
      const sha256 = await hashFile(file.absolute);
      byPath.set(manifestCompareKey(rel, windows), { sha256, size: st.size, path: rel });
    }
    await writeAtomic(manifestPath, formatManifest([...byPath.values()]));
  });
}
