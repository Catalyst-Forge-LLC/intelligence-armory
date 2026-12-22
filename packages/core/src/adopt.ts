import { constants } from "node:fs";
import { copyFile, mkdir, readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { readLocal, readQueue } from "./armory.js";
import { mergeCatalog, readCatalog } from "./catalog.js";
import { hashFile, publishedChecksumHex } from "./download.js";
import { nowIso, writeJson } from "./jsonfile.js";
import { armoryRelative, assertSafeSegment, insideRoot, manifestCompareKey } from "./paths.js";
import { addPackJobs, findPack, loadBundledPacks, openPacks, packDownloadFiles, packRelativeDir, packSlug } from "./packs.js";
import { emptyQueue } from "./queue.js";
import type { CatalogFile, CatalogItem, PackItem, PackVerifyStatus, PackVerifyTrust, PacksFile, QueueFile } from "./types.js";
import { appendManifest, packStatus, parseManifest, readTrustMarks, type ManifestRow } from "./verify.js";

export type AdoptMatch = "name+size+checksum" | "name+size" | "name" | "layout+checksum" | "layout";

export interface ImportedFile {
  source: string;
  path: string;
  pack_id: string;
  name: string;
  bytes: number;
  match: AdoptMatch;
  sha256: string;
  expected_sha256: string | null;
  copied: boolean;
}

export interface ImportReport {
  schema: "ia.import/1";
  imported: ImportedFile[];
  rejected: Array<{ source: string; pack_id: string | null; reason: string }>;
  unmatched: Array<{ source: string; bytes: number; reason: string }>;
}

export type CheckVerdict = PackVerifyStatus | "mismatch" | "unchecked" | "unknown";

export interface FileCheck {
  path: string;
  bytes: number | null;
  asset: "model" | "runtime" | "repo" | "pack" | "unknown";
  catalog_id: string | null;
  pack_id: string | null;
  name: string | null;
  expected_sha256: string | null;
  expected_size: number | null;
  actual_sha256: string | null;
  size_ok: boolean | null;
  /** True when the pack matches its manifest, false when verify would call it changed or missing, null when there is nothing to check. */
  verified: boolean | null;
  verdict: CheckVerdict;
  /** Same status `ia verify` reports for this pack. Null when the file is not under `knowledge/`. */
  pack_status: PackVerifyStatus | null;
  pack_trust: PackVerifyTrust | null;
  pack_detail: string | null;
  detail: string;
}

interface PackCandidate {
  item: PackItem;
  name: string;
  bytes: number;
  exactSize: boolean;
  relative: string;
}

/** Copy catalog files you already have into `knowledge/` and record them for verify. The source is left in place. */
export async function importPackFiles(root: string, sourcePath: string): Promise<ImportReport> {
  const armory = path.resolve(root);
  const source = path.resolve(sourcePath);
  let sourceStat;
  try {
    sourceStat = await stat(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`No such file: ${sourcePath}`);
    throw error;
  }
  if (!sourceStat.isFile() && !sourceStat.isDirectory()) throw new Error(`Not a file or directory: ${sourcePath}`);
  const opened = await openPacks(armory);
  const index = indexPackFiles(opened.packs);
  const checksums = sourceStat.isDirectory() ? await checksumIndex(source) : emptyChecksumIndex();
  const files = sourceStat.isDirectory() ? await collectFiles(source) : [source];
  const report: ImportReport = { schema: "ia.import/1", imported: [], rejected: [], unmatched: [] };
  const queue = await readQueue(armory);
  let queueChanged = false;
  const recorded: Array<{ absolute: string; trust?: PackVerifyTrust }> = [];

  for (const file of files) {
    const st = await stat(file);
    const base = path.basename(file);
    const choice = chooseCandidate(index.get(base) ?? [], st.size);
    if (choice.reason) {
      report.rejected.push({ source: file, pack_id: choice.packId ?? null, reason: choice.reason });
      continue;
    }
    const picked = choice.chosen ?? matchLayout(file, opened.packs);
    if (!picked) {
      report.unmatched.push({ source: file, bytes: st.size, reason: "no catalog entry matches this file name" });
      continue;
    }
    const relative = picked.relative;
    if (!insideRoot(armory, path.join(armory, ...relative.split("/")))) {
      report.rejected.push({ source: file, pack_id: picked.item.id, reason: "target is outside the armory" });
      continue;
    }
    const expected = await expectedChecksum(file, sourceStat.isDirectory() ? source : path.dirname(file), checksums);
    let actual: string | null = null;
    if (expected) {
      actual = await hashFile(file, expected.algorithm);
      if (actual !== expected.hex) {
        report.rejected.push({
          source: file,
          pack_id: picked.item.id,
          reason: `checksum mismatch: expected ${expected.hex}, got ${actual}. The file was left where it is.`,
        });
        continue;
      }
    }
    const dest = path.join(armory, ...relative.split("/"));
    let copied: boolean;
    try {
      copied = await placeFile(file, dest);
    } catch (error) {
      if (error instanceof AdoptSkip) {
        report.rejected.push({ source: file, pack_id: picked.item.id, reason: error.message });
        continue;
      }
      throw error;
    }
    const sha256 = expected?.algorithm === "sha256" && actual ? actual : await hashFile(dest);
    const trust = expected ? expected.trust : "first-download";
    const match: AdoptMatch = choice.chosen
      ? expected
        ? "name+size+checksum"
        : choice.chosen.exactSize
          ? "name+size"
          : "name"
      : expected
        ? "layout+checksum"
        : "layout";
    report.imported.push({
      source: file,
      path: relative,
      pack_id: picked.item.id,
      name: picked.item.name,
      bytes: st.size,
      match,
      sha256,
      expected_sha256: expected?.algorithm === "sha256" ? expected.hex : null,
      copied,
    });
    recorded.push(trust ? { absolute: dest, trust } : { absolute: dest });
    if (rememberImport(queue, armory, picked.item, relative, st.size, file)) queueChanged = true;
  }

  if (recorded.length) await appendManifest(armory, recorded);
  if (queueChanged) await writeJson(path.join(armory, "queue.json"), queue);
  if (recorded.length) {
    const rows = await readManifest(armory);
    for (const item of report.imported) {
      const row = rows.find((candidate) => manifestCompareKey(candidate.path) === manifestCompareKey(item.path));
      if (row) item.sha256 = row.sha256;
    }
  }
  return report;
}

export function formatImport(report: ImportReport): string {
  const lines: string[] = [];
  lines.push(`Imported ${report.imported.length} ${report.imported.length === 1 ? "file" : "files"}`);
  for (const item of report.imported) {
    const checksum = item.expected_sha256 ? `, checksum ${item.sha256}` : `, recorded ${item.sha256}`;
    lines.push(`  ${item.pack_id}  ${item.path}  ${item.match}${checksum}`);
  }
  if (report.rejected.length) {
    lines.push(`Rejected ${report.rejected.length}`);
    for (const item of report.rejected) lines.push(`  ${item.source}  ${item.reason}`);
  }
  if (report.unmatched.length) {
    lines.push(`Unmatched ${report.unmatched.length}`);
    for (const item of report.unmatched) lines.push(`  ${item.source}  ${item.reason}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Say what a model, runtime, or pack file is, and whether its checksum matches. */
export async function checkFile(file: string, opts: { root?: string | null; hash?: boolean } = {}): Promise<FileCheck> {
  const abs = path.resolve(file);
  let st;
  try {
    st = await stat(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        path: abs,
        bytes: null,
        asset: "unknown",
        catalog_id: null,
        pack_id: null,
        name: null,
        expected_sha256: null,
        expected_size: null,
        actual_sha256: null,
        size_ok: null,
        verified: false,
        verdict: "missing",
        pack_status: null,
        pack_trust: null,
        pack_detail: null,
        detail: "File not found.",
      };
    }
    throw error;
  }
  if (!st.isFile()) throw new Error(`Not a file: ${file}`);
  const root = opts.root ? path.resolve(opts.root) : await findRootNear(abs);
  const catalog = root ? await openCatalog(root) : null;
  const packs = root ? (await openPacks(root)).packs : await loadBundledPacks();
  const rel = root ? armoryRelative(root, abs) : null;
  const row = root && rel ? await manifestRow(root, rel) : null;
  const sidecarHit = row ? null : await expectedChecksum(abs, path.dirname(abs), emptyChecksumIndex());
  const sidecar = sidecarHit?.algorithm === "sha256" ? sidecarHit.hex : null;
  const nameHit = chooseCandidate(indexPackFiles(packs).get(path.basename(abs)) ?? [], st.size);
  const catalogHit = catalog ? matchCatalog(catalog, rel, path.basename(abs)) : null;
  const namedPack = nameHit.named?.item ?? (nameHit.packId ? findPack(packs, nameHit.packId) ?? null : null);
  const pack = namedPack ?? (rel ? matchPackPath(packs, rel) : null);
  const expectedSha = row?.sha256 ?? sidecar;
  const packSize = nameHit.named?.exactSize ? nameHit.named.bytes : null;
  const expectedSize = row?.size ?? packSize ?? catalogHit?.bytes ?? null;
  const sizeOk = expectedSize == null ? null : st.size === expectedSize;
  const namedReject = Boolean(nameHit.reason && !nameHit.chosen);
  const sizeDisagrees = sizeOk === false || namedReject;
  const needHash = Boolean(opts.hash || expectedSha);
  const actual = needHash ? await hashFile(abs) : null;
  const hashOk = expectedSha == null || actual === expectedSha;
  let verified: boolean | null;
  let verdict: CheckVerdict;
  if (expectedSha && hashOk && !sizeDisagrees) {
    verified = true;
    verdict = "verified";
  } else if ((expectedSha && !hashOk) || sizeDisagrees) {
    verified = false;
    verdict = "mismatch";
  } else if (pack || catalogHit) {
    verified = null;
    verdict = "unchecked";
  } else {
    verified = null;
    verdict = "unknown";
  }
  const asset = pack ? "pack" : catalogHit?.asset ?? "unknown";
  const name = pack?.name ?? catalogHit?.item.name ?? null;
  const onDisk = root ? await packStatus(root, abs, { hash: Boolean(opts.hash || expectedSha) }) : null;
  if (onDisk) {
    verdict = onDisk.status;
    verified = onDisk.status === "verified" || onDisk.status === "trust_on_first_download"
      ? true
      : onDisk.status === "partial" || onDisk.status === "unverified"
        ? null
        : false;
  }
  return {
    path: abs,
    bytes: st.size,
    asset,
    catalog_id: catalogHit?.item.id ?? null,
    pack_id: onDisk?.id ?? pack?.id ?? null,
    name,
    expected_sha256: expectedSha,
    expected_size: expectedSize,
    actual_sha256: actual,
    size_ok: sizeOk,
    verified,
    verdict,
    pack_status: onDisk?.status ?? null,
    pack_trust: onDisk?.trust ?? null,
    pack_detail: onDisk?.detail ?? null,
    detail: onDisk
      ? `${onDisk.id} is ${onDisk.status}. ${onDisk.detail}`
      : nameHit.reason && !nameHit.chosen
        ? nameHit.reason
        : checkDetail({ verdict, asset, name, packId: pack?.id ?? null, catalogId: catalogHit?.item.id ?? null, expectedSha, actual, expectedSize, size: st.size }),
  };
}

export function formatCheck(report: FileCheck): string {
  const lines = [report.detail, `verdict: ${report.verdict}`];
  if (report.pack_status) lines.push(`pack status: ${report.pack_status}`);
  if (report.pack_trust) lines.push(`trust: ${report.pack_trust}`);
  if (report.bytes != null) lines.push(`size: ${report.bytes}`);
  if (report.expected_sha256) lines.push(`expected sha256: ${report.expected_sha256}`);
  if (report.actual_sha256) lines.push(`actual sha256: ${report.actual_sha256}`);
  if (report.pack_id) lines.push(`pack: ${report.pack_id}`);
  if (report.catalog_id) lines.push(`catalog: ${report.catalog_id}`);
  return `${lines.join("\n")}\n`;
}

class AdoptSkip extends Error {}

function chooseCandidate(candidates: PackCandidate[], size: number): { chosen?: PackCandidate; named?: PackCandidate; reason?: string; packId?: string } {
  if (candidates.length === 0) return {};
  const exact = candidates.filter((candidate) => candidate.exactSize);
  if (exact.length) {
    const sized = exact.filter((candidate) => candidate.bytes === size);
    if (sized.length === 1) return { chosen: sized[0], named: sized[0] };
    if (sized.length > 1) return { reason: "matches more than one pack", packId: sized[0]?.item.id };
    const listed = exact.map((candidate) => `${candidate.item.id} (${candidate.bytes} bytes)`).join(", ");
    return { named: exact.length === 1 ? exact[0] : undefined, reason: `size ${size} does not match ${listed}`, packId: exact[0]?.item.id };
  }
  if (candidates.length === 1) return { chosen: candidates[0], named: candidates[0] };
  return { reason: "matches more than one pack", packId: candidates[0]?.item.id };
}

function indexPackFiles(packs: PacksFile): Map<string, PackCandidate[]> {
  const index = new Map<string, PackCandidate[]>();
  for (const item of packs.items) {
    if (item.source.type !== "http") continue;
    for (const file of packDownloadFiles(item)) {
      const candidate: PackCandidate = {
        item,
        name: file.name,
        bytes: file.bytes,
        exactSize: !item.bytes_estimated,
        relative: `${packRelativeDir(item)}/${file.name}`,
      };
      const list = index.get(file.name) ?? [];
      list.push(candidate);
      index.set(file.name, list);
    }
  }
  return index;
}

function matchLayout(file: string, packs: PacksFile): PackCandidate | null {
  const normalized = file.replace(/\\/g, "/");
  for (const item of packs.items) {
    if (item.source.type === "http") continue;
    const dir = packRelativeDir(item);
    const marker = `/${dir}/`;
    const at = normalized.lastIndexOf(marker);
    if (at === -1) continue;
    const rest = normalized.slice(at + marker.length);
    if (!rest || rest.split("/").some((part) => part === ".." || part === "")) continue;
    try {
      for (const part of rest.split("/")) assertSafeSegment("imported file", part);
      packSlug(item.id);
    } catch {
      continue;
    }
    return {
      item,
      name: path.posix.basename(rest),
      bytes: item.bytes,
      exactSize: false,
      relative: `${dir}/${rest}`,
    };
  }
  return null;
}

function matchPackPath(packs: PacksFile, rel: string): PackItem | null {
  const parts = rel.split("/");
  if (parts[0] !== "knowledge" || !parts[1] || !parts[2]) return null;
  return packs.items.find((item) => item.kind === parts[1] && packSlug(item.id) === parts[2]) ?? null;
}

function matchCatalog(catalog: CatalogFile, rel: string | null, base: string): { item: CatalogItem; asset: "model" | "runtime" | "repo"; bytes: number | null } | null {
  if (rel) {
    const byPath = catalogByPath(catalog, rel);
    if (byPath) return byPath;
  }
  const named = catalog.items.find((item) => catalogFileNames(item).includes(base));
  if (!named || (named.kind !== "model" && named.kind !== "runtime" && named.kind !== "repo")) return null;
  const names = catalogFileNames(named);
  const bytes = names.length === 1 && !named.bytes_estimated ? named.bytes : null;
  return { item: named, asset: named.kind, bytes };
}

function catalogByPath(catalog: CatalogFile, rel: string): { item: CatalogItem; asset: "model" | "runtime" | "repo"; bytes: number | null } | null {
  const parts = rel.split("/");
  let item: CatalogItem | undefined;
  if (parts[0] === "weights" && parts[1] === "hf" && parts[2] && parts[3]) {
    const repo = `${parts[2]}/${parts[3]}`;
    item = catalog.items.find((candidate) => candidate.source.repo === repo || candidate.source.also?.some((extra) => extra.repo === repo));
  } else if (parts[0] === "weights" && parts[1] === "ollama") {
    const base = parts.at(-1) ?? "";
    item = catalog.items.find((candidate) => candidate.source.type === "ollama" && candidate.source.tag != null && base.includes(candidate.source.tag));
  } else if (parts[0] === "runtimes" && parts[1] === "repos" && parts[2]) {
    item = catalog.items.find((candidate) => candidate.source.git?.some((git) => git.name === parts[2]));
  } else if (parts[0] === "runtimes" && parts[1] === "bin" && parts[2]) {
    item = catalog.items.find((candidate) => candidate.source.releases?.some((release) => release.dest === parts[2]));
  } else if (parts[0] === "runtimes" && parts[1] === "wheels") {
    item = catalog.items.find((candidate) => candidate.source.type === "pip");
  }
  if (!item || (item.kind !== "model" && item.kind !== "runtime" && item.kind !== "repo")) return null;
  const base = parts.at(-1) ?? "";
  const names = catalogFileNames(item);
  const bytes = names.length === 1 && names[0] === base && !item.bytes_estimated ? item.bytes : null;
  return { item, asset: item.kind, bytes };
}

function catalogFileNames(item: CatalogItem): string[] {
  const names: string[] = [];
  for (const pattern of item.source.include ?? []) {
    if (pattern && !/[*?\[]/.test(pattern)) names.push(pattern);
  }
  for (const release of item.source.releases ?? []) {
    for (const pattern of release.patterns) {
      if (pattern && !/[*?\[]/.test(pattern)) names.push(pattern);
    }
  }
  return names;
}

async function placeFile(source: string, dest: string): Promise<boolean> {
  const sourceReal = await realpath(source);
  try {
    const destReal = await realpath(dest);
    if (destReal === sourceReal) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(path.dirname(dest), { recursive: true });
  try {
    await copyFile(source, dest, constants.COPYFILE_EXCL);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const [sourceStat, destStat] = await Promise.all([stat(source), stat(dest)]);
  if (sourceStat.size !== destStat.size) {
    throw new AdoptSkip(`the armory already has a different file at ${dest}`);
  }
  const [sourceHash, destHash] = await Promise.all([hashFile(source), hashFile(dest)]);
  if (sourceHash !== destHash) throw new AdoptSkip(`the armory already has a different file at ${dest}`);
  return false;
}

function rememberImport(queue: QueueFile, root: string, item: PackItem, relative: string, bytes: number, source: string): boolean {
  const now = nowIso();
  const existing = queue.jobs.find((job) => job.target === relative);
  if (existing) {
    if (existing.state === "done" && existing.bytes_downloaded === bytes) return false;
    existing.state = "done";
    existing.bytes_downloaded = bytes;
    existing.error = null;
    existing.last_output = `imported from ${source}`;
    existing.updated_at = now;
    return true;
  }
  const created = addPackJobs(emptyQueue(), root, item).find((job) => job.target === relative);
  if (!created) return false;
  created.state = "done";
  created.bytes_downloaded = bytes;
  created.error = null;
  created.last_output = `imported from ${source}`;
  created.updated_at = now;
  queue.jobs.push(created);
  return true;
}

interface ExpectedChecksum {
  hex: string;
  algorithm: "sha256" | "md5";
  trust?: PackVerifyTrust;
}

interface ChecksumIndex {
  hashes: Map<string, string>;
  marks: Map<string, PackVerifyTrust>;
}

function emptyChecksumIndex(): ChecksumIndex {
  return { hashes: new Map(), marks: new Map() };
}

async function expectedChecksum(file: string, indexRoot: string, index: ChecksumIndex): Promise<ExpectedChecksum | null> {
  for (const candidate of [`${file}.sha256`, `${file}.sha256.txt`, `${file}.md5`]) {
    try {
      const hex = publishedChecksumHex(await readFile(candidate, "utf8"));
      if (!hex) continue;
      if (hex.length === 64) return { hex, algorithm: "sha256", trust: "publisher" };
      if (hex.length === 32) return { hex, algorithm: "md5", trust: "publisher" };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const rel = path.relative(indexRoot, file).split(path.sep).join("/");
  const hex = index.hashes.get(rel) ?? index.hashes.get(path.basename(file));
  if (!hex) return null;
  const trust = index.marks.get(manifestCompareKey(rel)) ?? index.marks.get(manifestCompareKey(path.basename(file)));
  return trust ? { hex, algorithm: "sha256", trust } : { hex, algorithm: "sha256" };
}

async function checksumIndex(root: string): Promise<ChecksumIndex> {
  const index = emptyChecksumIndex();
  for (const file of [path.join(root, "SHA256SUMS"), path.join(root, "manifests", "SHA256SUMS")]) {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const row of parseChecksumLines(text)) {
      index.hashes.set(row.path.replace(/\\/g, "/"), row.sha256);
      index.hashes.set(path.posix.basename(row.path), row.sha256);
    }
    for (const [key, trust] of readTrustMarks(text)) index.marks.set(key, trust);
  }
  return index;
}

/**
 * Checksum list beside a copied archive.
 * `sha256  size  path` rows go through `parseManifest`.
 * A publisher line `sha256  filename` is kept too; `parseManifest` rejects that shape.
 */
export function parseChecksumLines(text: string): Array<{ sha256: string; path: string }> {
  const gnu: Array<{ sha256: string; path: string }> = [];
  const ours: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (/^[0-9a-fA-F]{64}  \d+  \S/.test(line)) {
      ours.push(line);
      continue;
    }
    if (!/^[0-9a-fA-F]{64}\s/.test(line)) continue;
    const file = line.slice(64).trim().replace(/^\*/, "").trim();
    if (file) gnu.push({ sha256: line.slice(0, 64).toLowerCase(), path: file });
  }
  const parsed = ours.length ? parseManifest(`${ours.join("\n")}\n`) : [];
  return [...parsed.map((row) => ({ sha256: row.sha256, path: row.path })), ...gnu];
}

async function collectFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  await walkFiles(dir, out);
  return out;
}

async function walkFiles(dir: string, out: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await walkFiles(abs, out);
      continue;
    }
    if (!entry.isFile() || skipName(entry.name)) continue;
    out.push(abs);
  }
}

function skipName(name: string): boolean {
  return name.endsWith(".partial") || name.endsWith(".tmp") || name.endsWith(".sha256") || name.endsWith(".md5") || name === "SHA256SUMS" || name === "MD5SUMS";
}

async function readManifest(root: string): Promise<ManifestRow[]> {
  try {
    const text = await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8");
    return text.trim() ? parseManifest(text) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function manifestRow(root: string, rel: string): Promise<ManifestRow | null> {
  const key = manifestCompareKey(rel);
  const rows = await readManifest(root);
  return rows.find((row) => manifestCompareKey(row.path) === key) ?? null;
}

async function findRootNear(file: string): Promise<string | null> {
  let dir = path.dirname(file);
  for (;;) {
    try {
      await stat(path.join(dir, "armory.json"));
      return dir;
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }
}

async function openCatalog(root: string): Promise<CatalogFile> {
  return mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
}

function checkDetail(opts: {
  verdict: CheckVerdict;
  asset: FileCheck["asset"];
  name: string | null;
  packId: string | null;
  catalogId: string | null;
  expectedSha: string | null;
  actual: string | null;
  expectedSize: number | null;
  size: number;
}): string {
  if (opts.verdict === "missing") return "File not found.";
  const who = opts.packId ?? opts.catalogId;
  if (opts.verdict === "unknown" || !who) return "No catalog or pack entry matches this file.";
  const label = opts.name ? `${who} (${opts.name})` : who;
  if (opts.verdict === "verified") return `${label} matches${opts.expectedSha ? ` ${opts.expectedSha}` : ""}.`;
  if (opts.expectedSize != null && opts.expectedSize !== opts.size) {
    return `${label} does not match: size ${opts.size}, catalog ${opts.expectedSize}.`;
  }
  if (opts.expectedSha && opts.actual && opts.actual !== opts.expectedSha) {
    return `${label} does not match: expected ${opts.expectedSha}, got ${opts.actual}.`;
  }
  if (opts.expectedSize != null && opts.expectedSize === opts.size) {
    return `${label} matches by name and size. No checksum is recorded yet.`;
  }
  return `${label} matches by name. No checksum is recorded yet.`;
}
