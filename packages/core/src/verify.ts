import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { hashFile } from "./download.js";
import { nowIso, withFileLock, writeAtomic, writeJson } from "./jsonfile.js";
import { packRelativeDir } from "./packs.js";
import { openPacksWithRegions } from "./regions.js";
import { firstArmoryRelative, manifestCompareKey } from "./paths.js";
import type {
  PackItem,
  PackVerify,
  PackVerifyStatus,
  PackVerifyTrust,
  VerifyIssue,
  VerifyMode,
  VerifyReport,
  VerifyVerdict,
} from "./types.js";

const MANIFEST = "manifests/SHA256SUMS";
const ARCHIVE_TOPS = ["weights", "runtimes", "knowledge"] as const;
const SAMPLE_MIN_BYTES = 1024 * 1024;
const SAMPLE_MODULUS = 16;

export interface ManifestRow {
  sha256: string;
  size: number | null;
  path: string;
}

export interface VerifyOptions {
  now?: string;
  windows?: boolean;
  /** Limit the walk and the manifest check to these top-level directories. */
  scope?: readonly string[];
  mode?: VerifyMode;
  /** Test hook. Files at or below this size are always hashed in sample mode. Default 1 MiB. */
  sampleMinBytes?: number;
  /** Test hook. Sample mode hashes a large file when `sha256(path)[0] % modulus === 0`. Default 16. */
  sampleModulus?: number;
}

interface DiskFile {
  path: string;
  size: number;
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
  const packs = packSuffix(report);
  switch (report.verdict) {
    case "not_baselined":
      return (report.extra.length
        ? `No checksums recorded. ${report.extra.length} files on disk have no baseline.`
        : "No checksums recorded.") + packs;
    case "clean":
      if (report.mode === "quick") return `Size-checked ${report.passed} files${packs}`;
      if (report.mode === "sample") return `Size-checked ${report.passed} files, hashed ${report.hashed}${packs}`;
      return `Verified ${report.passed} files${packs}`;
    case "changed":
      return `Verify failed: ${report.changed.length} changed, ${report.missing.length} missing${packs}`;
    case "missing":
      return `Verify failed: ${report.missing.length} missing${packs}`;
    case "untracked":
      return `Recorded files match. ${report.extra.length} untracked.${packs}`;
    default: {
      const unreachable: never = report.verdict;
      return unreachable;
    }
  }
}

/**
 * True when sample mode reads this file.
 * Files up to 1 MiB are always hashed. Larger files are hashed when the first
 * byte of sha256(path) is divisible by 16, so repeated runs pick the same set.
 */
export function sampleIncludes(
  relativePath: string,
  size: number,
  opts: { minBytes?: number; modulus?: number } = {},
): boolean {
  const minBytes = opts.minBytes ?? SAMPLE_MIN_BYTES;
  const modulus = opts.modulus ?? SAMPLE_MODULUS;
  if (modulus <= 1) return true;
  if (size <= minBytes) return true;
  const byte = createHash("sha256").update(relativePath).digest()[0] ?? 0;
  return byte % modulus === 0;
}

export function parseVerifyOptions(input: unknown): VerifyOptions {
  const body = input && typeof input === "object" ? (input as { scope?: unknown; quick?: unknown; sample?: unknown }) : {};
  let scope: string[] | undefined;
  if (typeof body.scope === "string") {
    scope = body.scope.split(",").map((item) => item.trim()).filter(Boolean);
  } else if (Array.isArray(body.scope)) {
    scope = body.scope.map((item) => String(item).trim()).filter(Boolean);
  }
  if (scope) {
    scope = [...new Set(scope)];
    if (scope.length === 0) throw new Error("verify scope is empty");
    for (const item of scope) {
      if (!ARCHIVE_TOPS.includes(item as (typeof ARCHIVE_TOPS)[number])) {
        throw new Error(`unknown verify scope ${JSON.stringify(item)}. Use weights, runtimes, or knowledge.`);
      }
    }
  }
  const quick = body.quick === true;
  const sample = body.sample === true;
  if (quick && sample) throw new Error("pass either quick or sample, not both");
  const mode: VerifyMode = sample ? "sample" : quick ? "quick" : "full";
  return { scope, mode };
}

export async function verifyArmory(root: string, opts: VerifyOptions = {}): Promise<VerifyReport> {
  const windows = opts.windows ?? process.platform === "win32";
  const mode = opts.mode ?? "full";
  const tops = scopeTops(opts.scope);
  const limited = Boolean(opts.scope?.length);
  const roots = await compareRoots(root);
  const manifestPath = path.join(root, MANIFEST);
  const stored = await readManifest(manifestPath, windows);
  const listed = await listArchived(root, roots, windows, tops);
  const onDisk = new Map<string, DiskFile>();
  for (const file of listed.files) onDisk.set(manifestCompareKey(file.path, windows), file);

  const expected = new Map<string, ManifestRow>();
  const missing: VerifyIssue[] = [];
  const changed: VerifyIssue[] = [];
  let passed = 0;
  let checked = 0;
  let hashed = 0;

  for (const row of stored.rows) {
    const rel = firstArmoryRelative(roots, row.path, windows);
    const scopePath = rel ?? looseRel(row.path);
    if (limited && !pathInTops(scopePath, tops)) continue;
    checked += 1;
    if (!rel) {
      missing.push({ path: row.path, status: "missing", expected_sha256: row.sha256, expected_size: row.size ?? undefined });
      continue;
    }
    const key = manifestCompareKey(rel, windows);
    expected.set(key, { ...row, path: rel });
    const disk = pathInTops(rel, tops) ? onDisk.get(key) : undefined;
    if (!disk) {
      const issue = await checkByStat(root, rel, row, mode, opts);
      if (issue.kind === "missing") missing.push(issue.issue);
      else if (issue.kind === "changed") changed.push(issue.issue);
      else passed += 1;
      hashed += issue.hashed;
      continue;
    }
    const result = await compareFile(path.join(root, ...rel.split("/")), rel, disk.size, row, mode, opts);
    hashed += result.hashed;
    if (result.issue) changed.push(result.issue);
    else passed += 1;
  }

  const extra: VerifyIssue[] = [];
  for (const file of listed.files) {
    if (!expected.has(manifestCompareKey(file.path, windows))) extra.push({ path: file.path, status: "extra" });
  }

  const packs = tops.includes("knowledge")
    ? await packStatuses({
        root,
        windows,
        files: listed.files,
        partials: listed.partials,
        missing,
        changed,
        expected,
        marks: stored.marks,
      })
    : [];

  const report: VerifyReport = {
    schema: "ia.verify/1",
    checked_at: opts.now ?? nowIso(),
    ok: missing.length === 0 && changed.length === 0,
    verdict: "not_baselined",
    mode,
    scope: [...tops],
    checked,
    hashed,
    missing,
    changed,
    extra,
    passed,
    packs,
  };
  report.verdict = verifyVerdict(report);
  await writeJson(path.join(root, "logs", "verify-last.json"), report);
  return report;
}

/**
 * Hash every file under weights/, runtimes/, and knowledge/ and rewrite SHA256SUMS.
 * Pass `scope` to replace only those trees and keep the other rows.
 * This does not delete archived files. Partial files are left out of the manifest.
 */
export async function recordBaseline(root: string, opts: VerifyOptions = {}): Promise<VerifyReport> {
  const windows = opts.windows ?? process.platform === "win32";
  const tops = scopeTops(opts.scope);
  const limited = Boolean(opts.scope?.length);
  const roots = await compareRoots(root);
  const manifestPath = path.join(root, MANIFEST);
  const index = await packIndex(root, windows);
  await withFileLock(manifestPath, async () => {
    const previous = await readManifest(manifestPath, windows);
    const listed = await listArchived(root, roots, windows, tops);
    const rows: ManifestRow[] = [];
    const marks = new Map<string, PackVerifyTrust>();
    if (limited) {
      for (const row of previous.rows) {
        const rel = firstArmoryRelative(roots, row.path, windows) ?? looseRel(row.path);
        if (pathInTops(rel, tops)) continue;
        const key = manifestCompareKey(rel, windows);
        rows.push({ ...row, path: rel });
        const mark = previous.marks.get(key) ?? previous.marks.get(manifestCompareKey(row.path, windows));
        if (mark) marks.set(key, mark);
      }
    }
    for (const file of listed.files) {
      const abs = path.join(root, ...file.path.split("/"));
      const sha256 = await hashFile(abs);
      const key = manifestCompareKey(file.path, windows);
      rows.push({ sha256, size: file.size, path: file.path });
      let mark = previous.marks.get(key);
      if (!mark) {
        const dir = packDirKey(file.path, windows);
        const pack = dir ? index.get(dir) : undefined;
        if (pack && !publishesChecksum(pack)) mark = "first-download";
      }
      if (mark) marks.set(key, mark);
    }
    await writeAtomic(manifestPath, renderManifest(rows, marks, windows));
  });
  return verifyArmory(root, opts);
}

export async function appendManifest(
  root: string,
  files: Array<{ absolute: string; trust?: PackVerifyTrust }>,
): Promise<void> {
  const windows = process.platform === "win32";
  const roots = await compareRoots(root);
  const manifestPath = path.join(root, MANIFEST);
  await withFileLock(manifestPath, async () => {
    const previous = await readManifest(manifestPath, windows);
    const byPath = new Map<string, ManifestRow>();
    const marks = new Map<string, PackVerifyTrust>(previous.marks);
    for (const row of previous.rows) {
      const rel = firstArmoryRelative(roots, row.path, windows) ?? row.path;
      const key = manifestCompareKey(rel, windows);
      byPath.set(key, { ...row, path: rel });
      const mark = previous.marks.get(key) ?? previous.marks.get(manifestCompareKey(row.path, windows));
      if (mark) marks.set(key, mark);
    }
    for (const file of files) {
      const rel = firstArmoryRelative(roots, file.absolute, windows);
      if (!rel) throw new Error(`refusing to record a path outside the armory: ${file.absolute}`);
      const st = await stat(file.absolute);
      const sha256 = await hashFile(file.absolute);
      const key = manifestCompareKey(rel, windows);
      byPath.set(key, { sha256, size: st.size, path: rel });
      if (file.trust) marks.set(key, file.trust);
    }
    await writeAtomic(manifestPath, renderManifest([...byPath.values()], marks, windows));
  });
}

/** Hash each regular file under a finished rsync, dataset, or git pack. Skips partials and `.cache`. */
export async function appendManifestTree(root: string, absoluteDir: string): Promise<void> {
  const windows = process.platform === "win32";
  const roots = await compareRoots(root);
  const files: DiskFile[] = [];
  await walk(absoluteDir, roots, windows, files, [], { skipCache: true, followLinks: true });
  if (files.length === 0) return;
  await appendManifest(
    root,
    files.map((file) => ({
      absolute: path.join(root, ...file.path.split("/")),
      trust: "first-download" as const,
    })),
  );
}

export async function recordPackDownload(root: string, target: string): Promise<void> {
  const dest = path.join(root, ...target.split("/"));
  let st;
  try {
    st = await stat(dest);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`pack download finished but ${target} is missing`);
    }
    throw error;
  }
  if (st.isDirectory()) await appendManifestTree(root, dest);
  else await appendManifest(root, [{ absolute: dest, trust: "first-download" }]);
}

/**
 * The status `ia verify` would report for the pack that contains `file`.
 * Reads the manifest already on disk and does not write `verify-last.json`.
 * `hash` re-hashes that pack's files; otherwise only sizes are compared, as `--quick` does.
 */
export async function packStatus(root: string, file: string, opts: { hash?: boolean } = {}): Promise<PackVerify | null> {
  const windows = process.platform === "win32";
  const roots = await compareRoots(root);
  const rel = firstArmoryRelative(roots, file, windows);
  if (!rel) return null;
  const dirKey = packDirKey(rel, windows);
  if (!dirKey) return null;
  const index = await packIndex(root, windows);
  if (!index.has(dirKey)) return null;

  const stored = await readManifest(path.join(root, MANIFEST), windows);
  const listed = await listArchived(root, roots, windows, ["knowledge"]);
  const inPack = (value: string) => packDirKey(value, windows) === dirKey;
  const files = listed.files.filter((item) => inPack(item.path));
  const partials = listed.partials.filter(inPack);
  const mode: VerifyMode = opts.hash ? "full" : "quick";
  const expected = new Map<string, ManifestRow>();
  const missing: VerifyIssue[] = [];
  const changed: VerifyIssue[] = [];

  for (const row of stored.rows) {
    const rowRel = firstArmoryRelative(roots, row.path, windows) ?? looseRel(row.path);
    if (!inPack(rowRel)) continue;
    const key = manifestCompareKey(rowRel, windows);
    expected.set(key, { ...row, path: rowRel });
    const disk = files.find((item) => manifestCompareKey(item.path, windows) === key);
    if (!disk) {
      const issue = await checkByStat(root, rowRel, row, mode, { mode });
      if (issue.kind === "missing") missing.push(issue.issue);
      else if (issue.kind === "changed") changed.push(issue.issue);
      continue;
    }
    const result = await compareFile(path.join(root, ...rowRel.split("/")), rowRel, disk.size, row, mode, { mode });
    if (result.issue) changed.push(result.issue);
  }

  const reports = await packStatuses({
    root,
    windows,
    files,
    partials,
    missing,
    changed,
    expected,
    marks: stored.marks,
  });
  return reports[0] ?? null;
}

async function compareFile(
  abs: string,
  rel: string,
  size: number,
  row: ManifestRow,
  mode: VerifyMode,
  opts: VerifyOptions,
): Promise<{ issue: VerifyIssue | null; hashed: number }> {
  const sizeMismatch = row.size != null && size !== row.size;
  if (mode !== "full" && sizeMismatch) {
    return {
      hashed: 0,
      issue: {
        path: rel,
        status: "changed",
        expected_sha256: row.sha256,
        expected_size: row.size ?? undefined,
        actual_size: size,
      },
    };
  }
  const hashThis = mode === "full" || (mode === "sample" && sampleIncludes(rel, size, {
    minBytes: opts.sampleMinBytes,
    modulus: opts.sampleModulus,
  }));
  if (!hashThis) return { issue: null, hashed: 0 };
  const actual = await hashFile(abs);
  if (actual !== row.sha256 || sizeMismatch) {
    return {
      hashed: 1,
      issue: {
        path: rel,
        status: "changed",
        expected_sha256: row.sha256,
        actual_sha256: actual,
        expected_size: row.size ?? undefined,
        actual_size: size,
      },
    };
  }
  return { issue: null, hashed: 1 };
}

async function checkByStat(
  root: string,
  rel: string,
  row: ManifestRow,
  mode: VerifyMode,
  opts: VerifyOptions,
): Promise<{ kind: "ok" | "missing" | "changed"; issue: VerifyIssue; hashed: number }> {
  const abs = path.join(root, ...rel.split("/"));
  let st;
  try {
    st = await stat(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        kind: "missing",
        hashed: 0,
        issue: { path: rel, status: "missing", expected_sha256: row.sha256, expected_size: row.size ?? undefined },
      };
    }
    throw error;
  }
  if (!st.isFile()) {
    return {
      kind: "missing",
      hashed: 0,
      issue: { path: rel, status: "missing", expected_sha256: row.sha256, expected_size: row.size ?? undefined },
    };
  }
  const result = await compareFile(abs, rel, st.size, row, mode, opts);
  if (result.issue) return { kind: "changed", issue: result.issue, hashed: result.hashed };
  return {
    kind: "ok",
    hashed: result.hashed,
    issue: { path: rel, status: "ok" },
  };
}

async function packStatuses(input: {
  root: string;
  windows: boolean;
  files: DiskFile[];
  partials: string[];
  missing: VerifyIssue[];
  changed: VerifyIssue[];
  expected: Map<string, ManifestRow>;
  marks: Map<string, PackVerifyTrust>;
}): Promise<PackVerify[]> {
  const index = await packIndex(input.root, input.windows);
  const groups = new Map<string, { item: PackItem; files: DiskFile[]; partials: string[]; missing: VerifyIssue[]; changed: VerifyIssue[] }>();
  const take = (rel: string) => {
    const dir = packDirKey(rel, input.windows);
    if (!dir) return undefined;
    const item = index.get(dir);
    if (!item) return undefined;
    let group = groups.get(item.id);
    if (!group) {
      group = { item, files: [], partials: [], missing: [], changed: [] };
      groups.set(item.id, group);
    }
    return group;
  };
  for (const file of input.files) take(file.path)?.files.push(file);
  for (const rel of input.partials) take(rel)?.partials.push(rel);
  for (const issue of input.missing) take(issue.path)?.missing.push(issue);
  for (const issue of input.changed) take(issue.path)?.changed.push(issue);

  const reports: PackVerify[] = [];
  for (const group of groups.values()) {
    const item = group.item;
    const expectedNames = expectedHttpFiles(item);
    const presentExpected = expectedNames
      ? expectedNames.filter((name) => group.files.some((file) => manifestCompareKey(file.path, input.windows) === manifestCompareKey(name, input.windows))).length
      : null;
    const unverified = group.files.filter((file) => !input.expected.has(manifestCompareKey(file.path, input.windows))).length;
    const trust = packTrust(item, group.files.map((file) => file.path), input.marks, input.windows);
    let status: PackVerifyStatus;
    if (group.changed.length > 0) status = "changed";
    else if (group.missing.length > 0) status = "missing";
    else if (group.partials.length > 0) status = "partial";
    else if (presentExpected != null && group.files.length > 0 && presentExpected < (expectedNames?.length ?? 0)) status = "partial";
    else if (unverified > 0) status = "unverified";
    else if (group.files.length === 0) continue;
    else if (trust === "first-download") status = "trust_on_first_download";
    else status = "verified";
    const report: PackVerify = {
      id: item.id,
      kind: item.kind,
      path: packDirectories(item)[0] ?? packRelativeDir(item),
      status,
      trust,
      files: group.files.length,
      bytes: group.files.reduce((sum, file) => sum + file.size, 0),
      partial: group.partials.length,
      detail: packDetail(status, group, presentExpected, expectedNames, unverified, item.provenance.checksum),
    };
    if (item.provenance.checksum) report.published_checksum = item.provenance.checksum;
    reports.push(report);
  }
  reports.sort((a, b) => a.id.localeCompare(b.id));
  return reports;
}

function packDetail(
  status: PackVerifyStatus,
  group: { changed: VerifyIssue[]; missing: VerifyIssue[]; partials: string[] },
  presentExpected: number | null,
  expectedNames: string[] | null,
  unverified: number,
  publishedChecksum?: string,
): string {
  switch (status) {
    case "changed":
      return `${group.changed.length} ${group.changed.length === 1 ? "file differs" : "files differ"} from the manifest`;
    case "missing":
      return `${group.missing.length} recorded ${group.missing.length === 1 ? "file is" : "files are"} missing`;
    case "partial":
      if (group.partials.length > 0) {
        return `${group.partials.length} incomplete ${group.partials.length === 1 ? "file" : "files"}`;
      }
      return `${presentExpected ?? 0} of ${expectedNames?.length ?? 0} files on disk`;
    case "unverified":
      return `${unverified} ${unverified === 1 ? "file has" : "files have"} no checksum yet`;
    case "trust_on_first_download":
      return publishedChecksum
        ? `no publisher sha256 or md5; trusted the first download. ${publishedChecksum} is not compared`
        : "no publisher sha256 or md5; trusted the first download";
    case "verified":
      return "matches the manifest";
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}

function packTrust(item: PackItem, files: string[], marks: Map<string, PackVerifyTrust>, windows: boolean): PackVerifyTrust {
  let publisher = false;
  let first = false;
  for (const rel of files) {
    const mark = marks.get(manifestCompareKey(rel, windows));
    if (mark === "publisher") publisher = true;
    if (mark === "first-download") first = true;
  }
  if (first) return "first-download";
  if (publisher) return "publisher";
  return publishesChecksum(item) ? "publisher" : "first-download";
}

function publishesChecksum(item: PackItem): boolean {
  if (item.source.sha256_url || item.source.md5_url) return true;
  return Boolean(item.source.files?.some((file) => file.sha256_url || file.md5_url));
}

function expectedHttpFiles(item: PackItem): string[] | null {
  if (item.source.type !== "http") return null;
  const dir = packRelativeDir(item);
  if (item.source.extract?.filename) return [`${dir}/${item.source.extract.filename}`];
  if (item.source.files?.length) return item.source.files.map((file) => `${dir}/${file.name}`);
  const name = item.source.url?.split("/").pop();
  if (!name) return null;
  return [`${dir}/${name}`];
}

function packDirectories(item: PackItem): string[] {
  if (item.source.type === "git" && item.source.git?.length) {
    return item.source.git.map((repo) => `knowledge/git-mirror/${repo.name}`);
  }
  return [packRelativeDir(item)];
}

async function packIndex(root: string, windows: boolean): Promise<Map<string, PackItem>> {
  const packs = await openPacksWithRegions(root);
  const index = new Map<string, PackItem>();
  for (const item of packs.items) {
    for (const dir of packDirectories(item)) index.set(manifestCompareKey(dir, windows), item);
  }
  return index;
}

function packDirKey(rel: string, windows: boolean): string | null {
  const parts = rel.split("/");
  if (parts.length < 3) return null;
  const top = windows ? parts[0]?.toLowerCase() : parts[0];
  if (top !== "knowledge") return null;
  return manifestCompareKey(parts.slice(0, 3).join("/"), windows);
}

const PACK_STATUS_ORDER: PackVerifyStatus[] = [
  "changed",
  "missing",
  "partial",
  "unverified",
  "trust_on_first_download",
  "verified",
];

function packSuffix(report: VerifyReport): string {
  if (!report.packs?.length) return "";
  const counts = new Map<string, number>();
  for (const pack of report.packs) counts.set(pack.status, (counts.get(pack.status) ?? 0) + 1);
  const parts = PACK_STATUS_ORDER.filter((status) => counts.has(status)).map((status) => {
    const label = status === "trust_on_first_download" ? "trust-on-first-download" : status;
    return `${counts.get(status)} ${label}`;
  });
  return ` Packs: ${parts.join(", ")}.`;
}

function scopeTops(scope: readonly string[] | undefined): string[] {
  if (!scope || scope.length === 0) return [...ARCHIVE_TOPS];
  const tops = [...new Set(scope)];
  for (const item of tops) {
    if (!ARCHIVE_TOPS.includes(item as (typeof ARCHIVE_TOPS)[number])) {
      throw new Error(`unknown verify scope ${JSON.stringify(item)}. Use weights, runtimes, or knowledge.`);
    }
  }
  return tops;
}

function pathInTops(rel: string, tops: readonly string[]): boolean {
  return tops.some((top) => rel === top || rel.startsWith(`${top}/`));
}

function looseRel(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "");
}

function renderManifest(rows: ManifestRow[], marks: Map<string, PackVerifyTrust>, windows: boolean): string {
  const comments: string[] = [];
  for (const row of [...rows].sort((a, b) => a.path.localeCompare(b.path))) {
    const mark = marks.get(manifestCompareKey(row.path, windows));
    if (!mark) continue;
    const label = mark === "publisher" ? "publisher-checked" : "trust-on-first-download";
    comments.push(`# ${label} ${row.path}`);
  }
  const body = formatManifest(rows);
  if (!comments.length) return body;
  return `${comments.join("\n")}\n${body}`;
}

/** Trust comments in SHA256SUMS: `# publisher-checked path` and `# trust-on-first-download path`. */
export function readTrustMarks(text: string, windows = process.platform === "win32"): Map<string, PackVerifyTrust> {
  return trustMarks(text, windows);
}

function trustMarks(text: string, windows: boolean): Map<string, PackVerifyTrust> {
  const marks = new Map<string, PackVerifyTrust>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^# (trust-on-first-download|publisher-checked) (.+)$/.exec(line);
    if (!match?.[1] || !match[2]) continue;
    marks.set(manifestCompareKey(match[2].trim(), windows), match[1] === "publisher-checked" ? "publisher" : "first-download");
  }
  return marks;
}

async function readManifest(manifestPath: string, windows: boolean): Promise<{ text: string; rows: ManifestRow[]; marks: Map<string, PackVerifyTrust> }> {
  let text = "";
  try {
    text = await readFile(manifestPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { text, rows: text ? parseManifest(text) : [], marks: trustMarks(text, windows) };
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

async function listArchived(
  root: string,
  roots: string[],
  windows: boolean,
  tops: readonly string[],
): Promise<{ files: DiskFile[]; partials: string[] }> {
  const files: DiskFile[] = [];
  const partials: string[] = [];
  for (const top of tops) {
    await walk(path.join(root, top), roots, windows, files, partials, {
      skipCache: top === "knowledge",
      followLinks: top === "knowledge",
    });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  partials.sort();
  return { files, partials };
}

function isIncomplete(name: string): boolean {
  return name.endsWith(".partial") || name.endsWith(".tmp") || name.endsWith(".incomplete");
}

async function walk(
  dir: string,
  roots: string[],
  windows: boolean,
  files: DiskFile[],
  partials: string[],
  opts: { skipCache: boolean; followLinks: boolean },
): Promise<void> {
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const ent of names) {
    if (opts.skipCache && ent.name === ".cache" && ent.isDirectory()) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      await walk(abs, roots, windows, files, partials, opts);
      continue;
    }
    const rel = firstArmoryRelative(roots, abs, windows);
    if (!rel) continue;
    if (isIncomplete(ent.name)) {
      partials.push(rel);
      continue;
    }
    if (ent.isSymbolicLink()) {
      if (!opts.followLinks) continue;
      try {
        const st = await stat(abs);
        if (!st.isFile()) continue;
        files.push({ path: rel, size: st.size });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      continue;
    }
    if (!ent.isFile()) continue;
    const st = await stat(abs);
    files.push({ path: rel, size: st.size });
  }
}
