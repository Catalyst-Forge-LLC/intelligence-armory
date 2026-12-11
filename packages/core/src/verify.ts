import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { hashFile } from "./download.js";
import { nowIso, writeJson } from "./jsonfile.js";
import { relForward } from "./paths.js";
import type { VerifyIssue, VerifyReport } from "./types.js";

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

export async function verifyArmory(root: string, opts: { now?: string } = {}): Promise<VerifyReport> {
  const manifestPath = path.join(root, MANIFEST);
  let text = "";
  try {
    text = await (await import("node:fs/promises")).readFile(manifestPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const rows = text ? parseManifest(text) : [];
  const expected = new Map(rows.map((row) => [row.path, row]));
  const missing: VerifyIssue[] = [];
  const changed: VerifyIssue[] = [];
  let passed = 0;
  for (const row of rows) {
    const abs = path.join(root, row.path);
    let st;
    try {
      st = await stat(abs);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        missing.push({ path: row.path, status: "missing", expected_sha256: row.sha256, expected_size: row.size ?? undefined });
        continue;
      }
      throw error;
    }
    const actual = await hashFile(abs);
    if (actual !== row.sha256 || (row.size != null && st.size !== row.size)) {
      changed.push({
        path: row.path,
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

  const onDisk = await listArchived(root);
  const extra: VerifyIssue[] = [];
  for (const rel of onDisk) {
    if (!expected.has(rel)) extra.push({ path: rel, status: "extra" });
  }
  const report: VerifyReport = {
    schema: "ia.verify/1",
    checked_at: opts.now ?? nowIso(),
    ok: missing.length === 0 && changed.length === 0,
    checked: rows.length,
    missing,
    changed,
    extra,
    passed,
  };
  await writeJson(path.join(root, "logs", "verify-last.json"), report);
  return report;
}

async function listArchived(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const top of ["weights", "runtimes"]) {
    await walk(path.join(root, top), root, out);
  }
  return out.sort();
}

async function walk(dir: string, root: string, out: string[]): Promise<void> {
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
    if (ent.isDirectory()) await walk(abs, root, out);
    else if (ent.isFile()) out.push(relForward(root, abs));
  }
}

export async function appendManifest(root: string, files: Array<{ absolute: string }>): Promise<void> {
  const { readFile, writeFile, mkdir } = await import("node:fs/promises");
  const manifestPath = path.join(root, MANIFEST);
  await mkdir(path.dirname(manifestPath), { recursive: true });
  let existing: ManifestRow[] = [];
  try {
    existing = parseManifest(await readFile(manifestPath, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const byPath = new Map(existing.map((row) => [row.path, row]));
  for (const file of files) {
    const rel = relForward(root, file.absolute);
    const st = await stat(file.absolute);
    const sha256 = await hashFile(file.absolute);
    byPath.set(rel, { sha256, size: st.size, path: rel });
  }
  await writeFile(manifestPath, formatManifest([...byPath.values()]), "utf8");
}
