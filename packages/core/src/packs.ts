import { lstat, readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { signCatalog, verifyCatalogSignature, type CatalogDiff, type SyncResult } from "./catalog.js";
import { shellJoin } from "./commands.js";
import { nowIso, writeJson } from "./jsonfile.js";
import { assertHfRepo, assertSafeSegment, insideRoot, relForward } from "./paths.js";
import type {
  LocalPacks,
  PackExtract,
  PackItem,
  PackKind,
  PackPlanFile,
  PackSource,
  PackTier,
  PacksFile,
  QueueFile,
  QueueJob,
} from "./types.js";
import { LOCAL_PACKS_SCHEMA, PACK_PLAN_SCHEMA, PACKS_SCHEMA } from "./types.js";
import { formatBytes } from "./units.js";

export const PACK_TIERS = ["K0", "K1", "K2", "K3"] as const;

export const PACK_TIER_LABEL: Record<PackTier, string> = {
  K0: "Pocket",
  K1: "Practical",
  K2: "Deep",
  K3: "Archive",
};

const PACK_KINDS = new Set(["zim", "docset", "dataset", "git-mirror", "pmtiles", "dump", "doc-bundle"]);
const PACK_USES = new Set(["reference", "rag", "training", "code", "maps"]);
const PACK_SOURCES = new Set(["http", "rsync", "hf", "git"]);
const RESOLUTIONS = new Set(["directory", "latest", "pinned"]);

export function bundledPacksPath(): string {
  return fileURLToPath(new URL("../data/packs.json", import.meta.url));
}

export async function loadBundledPacks(): Promise<PacksFile> {
  return readPacks(bundledPacksPath());
}

export async function readPacks(file: string): Promise<PacksFile> {
  return parsePacks(await readFile(file, "utf8"));
}

export function parsePackTier(value: string): PackTier {
  const tier = value.toUpperCase();
  if (tier !== "K0" && tier !== "K1" && tier !== "K2" && tier !== "K3") {
    throw new Error(`Unknown pack tier ${JSON.stringify(value)}. Use K0, K1, K2, or K3.`);
  }
  return tier;
}

export function tierRank(tier: PackTier): number {
  return PACK_TIERS.indexOf(tier);
}

/** Snapshot token at the end of a dated filename, such as `2026-11` or `2026-12a`. */
export function snapshotToken(name: string): string | null {
  const match = /_(\d{4}-\d{2}[a-z]?)(?:\.[^./]+)+$/.exec(name);
  return match?.[1] ?? null;
}

/**
 * Newest filename that starts with `prefix` and ends with `suffix`.
 * Snapshot tokens sort lexicographically, so `2026-12b` beats `2026-12a` and `2026-11`.
 */
export function pickLatestName(names: readonly string[], prefix: string, suffix = ".zim"): string | null {
  const matches = names.filter((name) => {
    if (!name.startsWith(prefix) || !name.endsWith(suffix)) return false;
    if (name.endsWith(`${suffix}.sha256`) || name.endsWith(`${suffix}.md5`)) return false;
    return true;
  });
  if (matches.length === 0) return null;
  return matches.slice().sort((a, b) => {
    const left = snapshotToken(a) ?? "";
    const right = snapshotToken(b) ?? "";
    if (left !== right) return left < right ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }).at(-1) ?? null;
}

export function parsePacks(text: string): PacksFile {
  const value = JSON.parse(text) as PacksFile;
  if (!value || value.schema !== PACKS_SCHEMA || !Array.isArray(value.items) || typeof value.version !== "string") {
    throw new Error("packs.json is not an ia.packs/1 document");
  }
  const ids = new Set<string>();
  for (const item of value.items) {
    validatePackItem(item);
    if (ids.has(item.id)) throw new Error(`duplicate pack id ${item.id}`);
    ids.add(item.id);
  }
  assertSupersedes(value.items);
  return value;
}

export function emptyLocalPacks(): LocalPacks {
  return { schema: LOCAL_PACKS_SCHEMA, hidden: [], overrides: {}, items: [] };
}

export function parseLocalPacks(text: string): LocalPacks {
  const value = JSON.parse(text) as LocalPacks;
  if (!value || value.schema !== LOCAL_PACKS_SCHEMA || !Array.isArray(value.hidden) || !Array.isArray(value.items)) {
    throw new Error("packs.local.json is not an ia.packs.local/1 document");
  }
  if (!value.overrides || typeof value.overrides !== "object") value.overrides = {};
  for (const item of value.items) validatePackItem(item);
  return value;
}

export async function readLocalPacks(root: string): Promise<LocalPacks> {
  try {
    return parseLocalPacks(await readFile(path.join(root, "packs.local.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyLocalPacks();
    throw error;
  }
}

/** Layer packs.local.json onto a base catalog. Does not write the local file. */
export function mergePacks(base: PacksFile, local: LocalPacks): PacksFile {
  const hidden = new Set(local.hidden ?? []);
  const items: PackItem[] = [];
  for (const item of base.items) {
    if (hidden.has(item.id)) continue;
    const patch = local.overrides?.[item.id];
    if (!patch) {
      items.push(item);
      continue;
    }
    const next: PackItem = { ...item, ...patch, id: item.id, source: patch.source ?? item.source };
    validatePackItem(next);
    items.push(next);
  }
  for (const extra of local.items ?? []) {
    if (!items.some((item) => item.id === extra.id) && !hidden.has(extra.id)) items.push(extra);
  }
  return { ...base, items };
}

const DATED = /^\d{4}-\d{2}-\d{2}$/;

/** An armory made by an older app still sees books added since. Entries it already has are left alone. */
export function withNewBooks(base: PacksFile, bundled: PacksFile): PacksFile {
  if (!DATED.test(base.version) || !DATED.test(bundled.version) || base.version >= bundled.version) return base;
  const have = new Set(base.items.map((item) => item.id));
  const added = bundled.items.filter((item) => !have.has(item.id) && (!item.supersedes || have.has(item.supersedes)));
  return added.length > 0 ? { ...base, items: [...base.items, ...added] } : base;
}

export async function openPacks(root: string): Promise<{ packs: PacksFile; source: "armory" | "bundled" }> {
  let source: "armory" | "bundled" = "armory";
  let base: PacksFile;
  try {
    base = await readPacks(path.join(root, "packs.json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    base = await loadBundledPacks();
    source = "bundled";
  }
  if (source === "armory") base = withNewBooks(base, await loadBundledPacks());
  return { packs: mergePacks(base, await readLocalPacks(root)), source };
}

export function findPack(packs: PacksFile, id: string): PackItem | undefined {
  return packs.items.find((item) => item.id === id);
}

const DIFF_FIELDS = ["bytes", "license", "name", "tier", "snapshot", "notes", "supersedes"] as const;

export function diffPacks(current: PacksFile, next: PacksFile): CatalogDiff {
  return diffPackFields(current, next);
}

/** ed25519, same bytes-and-signature check as the model catalog. Never writes packs.local.json. */
export async function syncPacks(opts: {
  current: PacksFile;
  nextText: string;
  signatureB64?: string | null;
  publicKeyPem?: string | null;
  trust: "bundled" | "pinned-key" | "unsigned";
  accept: boolean;
  destFile?: string;
}): Promise<SyncResult> {
  const next = parsePacks(opts.nextText);
  const diff = diffPackFields(opts.current, next);
  if (opts.trust === "pinned-key") {
    if (!opts.publicKeyPem) {
      return { accepted: false, wrote: false, reason: "pinned-key trust requires a public key", diff };
    }
    if (!opts.signatureB64) {
      return { accepted: false, wrote: false, reason: "pinned-key trust requires a detached signature", diff };
    }
    const ok = verifyCatalogSignature(Buffer.from(opts.nextText, "utf8"), opts.signatureB64, opts.publicKeyPem);
    if (!ok) {
      return { accepted: false, wrote: false, reason: "packs signature did not verify", diff };
    }
  }
  const empty = diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0;
  if (!opts.accept) {
    return {
      accepted: false,
      wrote: false,
      reason: empty ? "packs match; pass --accept to record it" : "diff ready; pass --accept to write packs.json",
      diff,
    };
  }
  if (opts.destFile) await writeJson(opts.destFile, next);
  return {
    accepted: true,
    wrote: Boolean(opts.destFile),
    reason: empty ? "packs unchanged" : "packs.json updated",
    diff,
  };
}

export { signCatalog as signPacks };

export interface PackPlanInput {
  tier: PackTier;
  budgetBytes: number;
  modelSelectedBytes: number;
  modelPreset?: string;
  modelPlan?: "saved" | "computed";
  now?: string;
}

/**
 * Select every pack at or below `tier`, drop packs that a selected pack supersedes,
 * then fit what remains into the bytes left after the model plan.
 */
export function makePackPlan(packs: PacksFile, input: PackPlanInput): PackPlanFile {
  const limit = tierRank(input.tier);
  const candidates = packs.items
    .map((item, index) => ({ item, index }))
    .filter((row) => tierRank(row.item.tier) <= limit);
  return finishPackPlan(input.tier, candidates, input, "tier");
}

export interface PackSelectionInput extends Omit<PackPlanInput, "tier"> {
  ids: readonly string[];
}

/**
 * Fit an explicit pack list into the bytes left after the model plan.
 * A pack named by `supersedes` is dropped when the pack that replaces it is also requested.
 * `tier` on the result is the highest tier among the requested ids.
 */
export function selectPacks(packs: PacksFile, input: PackSelectionInput): PackPlanFile {
  const byId = new Map(packs.items.map((item, index) => [item.id, { item, index }]));
  const seen = new Set<string>();
  const candidates: Array<{ item: PackItem; index: number }> = [];
  for (const id of input.ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const row = byId.get(id);
    if (!row) throw new Error(`Unknown pack id ${id}`);
    candidates.push(row);
  }
  candidates.sort((a, b) => a.index - b.index);
  const highest = candidates.reduce<PackTier>((max, row) => (tierRank(row.item.tier) > tierRank(max) ? row.item.tier : max), "K0");
  return finishPackPlan(highest, candidates, input, "ids");
}

function finishPackPlan(
  tier: PackTier,
  candidates: Array<{ item: PackItem; index: number }>,
  input: Omit<PackPlanInput, "tier">,
  mode: "tier" | "ids",
): PackPlanFile {
  const byId = new Map(candidates.map((row) => [row.item.id, row.item]));
  const replacedBy = new Map<string, string>();
  for (const row of candidates) {
    let current = row.item.supersedes;
    const seen = new Set<string>([row.item.id]);
    while (current && !seen.has(current)) {
      seen.add(current);
      if (!byId.has(current)) break;
      if (!replacedBy.has(current)) replacedBy.set(current, row.item.id);
      current = byId.get(current)?.supersedes ?? null;
    }
  }
  const knowledgeBudget = Math.max(0, input.budgetBytes - Math.max(0, input.modelSelectedBytes));
  const pool = candidates
    .filter((row) => !replacedBy.has(row.item.id))
    .sort((a, b) => tierRank(a.item.tier) - tierRank(b.item.tier) || a.index - b.index);
  const selected: typeof pool = [];
  const deferred: Array<{ item: PackItem; index: number; reason: string }> = [];
  let used = 0;
  for (const row of pool) {
    if (row.item.bytes === 0 || used + row.item.bytes <= knowledgeBudget) {
      selected.push(row);
      used += row.item.bytes;
    } else {
      const reason = knowledgeBudget === 0
        ? "no space left after the model plan"
        : `over the space left after the model plan (${formatBytes(knowledgeBudget)})`;
      deferred.push({ ...row, reason });
    }
  }
  const byIndex = (a: { index: number }, b: { index: number }) => a.index - b.index;
  selected.sort(byIndex);
  deferred.sort(byIndex);
  const selectedBytes = selected.reduce((sum, row) => sum + row.item.bytes, 0);
  const deferredBytes = deferred.reduce((sum, row) => sum + row.item.bytes, 0);
  const modelBytes = input.modelSelectedBytes;
  const ref = (row: { item: PackItem }, reason: string) => ({
    id: row.item.id,
    name: row.item.name,
    tier: row.item.tier,
    bytes: row.item.bytes,
    reason,
  });
  return {
    schema: PACK_PLAN_SCHEMA,
    tier,
    budget_bytes: input.budgetBytes,
    model_selected_bytes: modelBytes,
    model_preset: input.modelPreset ?? "",
    model_plan: input.modelPlan ?? "computed",
    knowledge_budget_bytes: knowledgeBudget,
    selected: selected.map((row) => ref(row, reasonFor(row.item, tier, mode))),
    deferred: deferred.map((row) => ref(row, row.reason)),
    replaced: [...replacedBy.entries()]
      .map(([id, by]) => ({ id, by }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    totals: {
      selected_bytes: selectedBytes,
      deferred_bytes: deferredBytes,
      combined_bytes: modelBytes + selectedBytes,
      free_bytes: input.budgetBytes - modelBytes - selectedBytes,
    },
    created_at: input.now ?? nowIso(),
  };
}

function reasonFor(item: PackItem, tier: PackTier, mode: "tier" | "ids"): string {
  if (mode === "ids") return "chosen individually";
  return item.tier === tier ? `included in ${tier}` : `kept from ${item.tier}`;
}

export type PackDiskStatus = "present" | "partial" | "queued" | "running" | "paused" | "failed";

export interface PackHolding {
  id: string;
  name: string;
  tier: PackTier;
  kind: PackKind;
  bytes: number;
  bytes_on_disk: number;
  status: PackDiskStatus;
  license: PackItem["license"];
  snapshot: string | null;
  targets: string[];
}

/** Disk and queue status for one pack. `missing` means it is not on disk and not in the queue. */
export function holdingStatus(input: {
  fileComplete: boolean;
  bytesOnDisk: number;
  jobs: ReadonlyArray<{ state: QueueJob["state"] }>;
}): PackDiskStatus | "missing" {
  const states = input.jobs.map((job) => job.state);
  if (input.fileComplete) return "present";
  if (states.includes("running")) return "running";
  if (states.includes("paused")) return "paused";
  if (states.includes("done") && input.bytesOnDisk > 0) return "present";
  if (input.bytesOnDisk > 0) return "partial";
  if (states.includes("queued")) return "queued";
  if (states.includes("failed") || states.includes("done")) return "failed";
  return "missing";
}

/** Packs that are on disk or have a queue job. Missing packs are omitted. */
export async function measurePackHoldings(root: string, items: readonly PackItem[], jobs: readonly QueueJob[]): Promise<PackHolding[]> {
  const holdings: PackHolding[] = [];
  for (const item of items) {
    const measured = await measureOnePack(root, item);
    const mine = jobs.filter((job) => job.pack_id === item.id);
    const status = holdingStatus({ fileComplete: measured.complete, bytesOnDisk: measured.bytes, jobs: mine });
    if (status === "missing") continue;
    holdings.push({
      id: item.id,
      name: item.name,
      tier: item.tier,
      kind: item.kind,
      bytes: item.bytes,
      bytes_on_disk: measured.bytes,
      status,
      license: item.license,
      snapshot: item.snapshot,
      targets: measured.targets,
    });
  }
  return holdings;
}

async function measureOnePack(root: string, item: PackItem): Promise<{ bytes: number; complete: boolean; targets: string[] }> {
  if (item.source.type === "http") {
    const files = packDownloadFiles(item);
    const dir = packRelativeDir(item);
    let bytes = 0;
    let complete = files.length > 0;
    const targets: string[] = [];
    for (const file of files) {
      const rel = `${dir}/${file.name}`;
      targets.push(rel);
      const abs = path.join(root, ...rel.split("/"));
      const size = await fileBytes(root, abs);
      if (size != null) {
        bytes += size;
        // An extract's catalog size is a plan estimate. The file is complete once it has a PMTiles header.
        if (item.source.extract) {
          if (size < 127) complete = false;
        } else if (size < file.bytes) complete = false;
      } else {
        complete = false;
        const partial = await fileBytes(root, `${abs}.partial`);
        if (partial != null) bytes += partial;
      }
    }
    return { bytes, complete, targets };
  }
  const targets = directoryTargets(item);
  let bytes = 0;
  let any = false;
  for (const rel of targets) {
    const found = await treeBytes(root, path.join(root, ...rel.split("/")));
    bytes += found;
    if (found > 0) any = true;
  }
  const complete = item.bytes > 0 && bytes >= item.bytes && any;
  return { bytes, complete, targets };
}

function directoryTargets(item: PackItem): string[] {
  if (item.source.type === "git") {
    return (item.source.git ?? []).map((repo) => `knowledge/git-mirror/${repo.name}`);
  }
  return [packRelativeDir(item)];
}

async function fileBytes(root: string, abs: string): Promise<number | null> {
  if (!insideRoot(root, abs)) return null;
  try {
    const info = await lstat(abs);
    if (!info.isFile()) return null;
    return info.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Bytes under `abs`, skipping symbolic links. Missing paths are zero. */
async function treeBytes(root: string, abs: string): Promise<number> {
  if (!insideRoot(root, abs)) return 0;
  let info;
  try {
    info = await lstat(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  if (info.isSymbolicLink()) return 0;
  if (info.isFile()) return info.size;
  if (!info.isDirectory()) return 0;
  let total = 0;
  const pending = [abs];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (!dir) break;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const child = path.join(dir, entry.name);
      if (!insideRoot(root, child) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) pending.push(child);
      else if (entry.isFile()) {
        try {
          total += (await lstat(child)).size;
        } catch {
          // An unreadable file stays out of the total.
        }
      }
    }
  }
  return total;
}

export function packSlug(id: string): string {
  const raw = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  if (!/^[\w.+-]+$/.test(raw)) throw new Error(`pack id is not a safe directory name: ${id}`);
  return raw;
}

/** Armory-relative directory for one pack. Forward slashes, no drive-letter colon. */
export function packRelativeDir(item: PackItem): string {
  return `knowledge/${item.kind}/${packSlug(item.id)}`;
}

export function pmtilesExtractArgv(url: string, dest: string, extract: PackExtract): string[] {
  const argv = ["pmtiles", "extract", url, dest];
  if (extract.minzoom != null) argv.push(`--minzoom=${extract.minzoom}`);
  if (extract.maxzoom != null) argv.push(`--maxzoom=${extract.maxzoom}`);
  if (extract.bbox) argv.push(`--bbox=${extract.bbox.join(",")}`);
  return argv;
}

export function packDownloadFiles(item: PackItem): PackFileList {
  if (item.source.type !== "http") return [];
  if (item.source.extract) {
    if (!item.source.url) throw new Error(`${item.id} extract has no source url`);
    return [{ name: item.source.extract.filename, url: item.source.url, bytes: item.bytes }];
  }
  if (item.source.files?.length) return item.source.files.map((file) => ({ ...file }));
  if (!item.source.url) throw new Error(`${item.id} has no url`);
  const name = fileName(item.source.url);
  return [{
    name,
    url: item.source.url,
    bytes: item.bytes,
    sha256_url: item.source.sha256_url,
    md5_url: item.source.md5_url,
  }];
}

type PackFileList = Array<{ name: string; url: string; bytes: number; sha256_url?: string; md5_url?: string }>;

let packJobCounter = 0;

/** Queue one job per file, or one rsync / dataset / git job. Already-queued targets are skipped. */
export function addPackJobs(queue: QueueFile, root: string, item: PackItem, now = nowIso()): QueueJob[] {
  const added: QueueJob[] = [];
  const push = (job: QueueJob) => {
    if (queue.jobs.some((existing) => existing.pack_id === item.id && existing.target === job.target && existing.state !== "failed")) {
      return;
    }
    queue.jobs.push(job);
    added.push(job);
  };
  if (item.source.type === "http" && item.source.extract) {
    const file = packDownloadFiles(item)[0];
    if (!file) throw new Error(`${item.id} extract has no output`);
    assertFileName(file.name);
    const abs = path.join(root, ...packRelativeDir(item).split("/"), file.name);
    if (!insideRoot(root, abs)) throw new Error(`target is outside the armory: ${file.name}`);
    const argv = pmtilesExtractArgv(file.url, abs, item.source.extract);
    push(baseJob(item, now, {
      kind: "extract",
      target: relForward(root, abs),
      bytes: file.bytes,
      commands: [
        shellJoin(argv, {}),
        "# range-read from the pinned archive; the whole file is not downloaded",
      ],
      argv: [argv],
      url: file.url,
      filename: file.name,
      suffix: file.name,
    }));
    return added;
  }
  if (item.source.type === "http") {
    for (const file of packDownloadFiles(item)) {
      assertFileName(file.name);
      const abs = path.join(root, ...packRelativeDir(item).split("/"), file.name);
      if (!insideRoot(root, abs)) throw new Error(`target is outside the armory: ${file.name}`);
      const target = relForward(root, abs);
      const commands = [shellJoin(["curl", "-L", "--continue-at", "-", "-o", abs, file.url], {})];
      if (file.sha256_url) commands.push(`# sha256 ${file.sha256_url}`);
      else if (file.md5_url) commands.push(`# md5 ${file.md5_url}`);
      push(baseJob(item, now, {
        kind: "http",
        target,
        bytes: file.bytes,
        commands,
        argv: [],
        url: file.url,
        filename: file.name,
        sha256_url: file.sha256_url,
        md5_url: file.md5_url,
        suffix: file.name,
      }));
    }
    return added;
  }
  if (item.source.type === "rsync") {
    const moduleName = item.source.rsync;
    if (!moduleName || /[\r\n\0]/.test(moduleName)) throw new Error(`${item.id} has no rsync module`);
    const abs = path.join(root, ...packRelativeDir(item).split("/"));
    if (!insideRoot(root, abs)) throw new Error(`target is outside the armory: ${item.id}`);
    const argv = ["rsync", "-avHS", "--timeout", "600", "--partial", moduleName, abs];
    push(baseJob(item, now, {
      kind: "rsync",
      target: relForward(root, abs),
      bytes: item.bytes,
      commands: [shellJoin(argv, {})],
      argv: [argv],
    }));
    return added;
  }
  if (item.source.type === "hf") {
    if (!item.source.repo || !item.source.revision) throw new Error(`${item.id} is missing a dataset repo or revision`);
    assertHfRepo(item.source.repo);
    const abs = path.join(root, ...packRelativeDir(item).split("/"));
    if (!insideRoot(root, abs)) throw new Error(`target is outside the armory: ${item.id}`);
    const argv = ["hf", "download", item.source.repo, "--repo-type", "dataset", "--revision", item.source.revision, "--local-dir", abs];
    for (const pattern of item.source.include ?? []) {
      if (/[\r\n\0]/.test(pattern)) throw new Error(`${item.id} has an unsafe include pattern`);
      argv.push("--include", pattern);
    }
    push(baseJob(item, now, {
      kind: "hf",
      target: relForward(root, abs),
      bytes: item.bytes,
      commands: [shellJoin(argv, {})],
      argv: [argv],
    }));
    return added;
  }
  if (item.source.type === "git") {
    const repos = item.source.git ?? [];
    if (repos.length === 0) throw new Error(`${item.id} has no git url`);
    for (const repo of repos) {
      assertSafeSegment("git name", repo.name);
      const abs = path.join(root, "knowledge", "git-mirror", repo.name);
      if (!insideRoot(root, abs)) throw new Error(`target is outside the armory: ${repo.name}`);
      const argv = ["git", "clone", "--mirror", repo.url, abs];
      push(baseJob(item, now, {
        kind: "git",
        target: relForward(root, abs),
        bytes: item.bytes,
        commands: [shellJoin(argv, {})],
        argv: [argv],
        suffix: repo.name,
      }));
    }
    return added;
  }
  throw new Error(`${item.id} has no download`);
}

/**
 * Queue one newer snapshot beside the files already in the pack directory.
 * The old file stays. A target that is already queued is skipped.
 */
export function addPackUpdateJob(
  queue: QueueFile,
  root: string,
  item: PackItem,
  file: { url: string; name: string; bytes: number | null; sha256_url?: string; md5_url?: string },
  now = nowIso(),
): QueueJob | null {
  assertFileName(file.name);
  const abs = path.join(root, ...packRelativeDir(item).split("/"), file.name);
  if (!insideRoot(root, abs)) throw new Error(`target is outside the armory: ${file.name}`);
  const target = relForward(root, abs);
  if (queue.jobs.some((existing) => existing.target === target && existing.state !== "failed")) return null;
  const commands = [shellJoin(["curl", "-L", "--continue-at", "-", "-o", abs, file.url], {})];
  if (file.sha256_url) commands.push(`# sha256 ${file.sha256_url}`);
  else if (file.md5_url) commands.push(`# md5 ${file.md5_url}`);
  const job = baseJob(item, now, {
    kind: "http",
    target,
    bytes: file.bytes ?? 0,
    commands,
    argv: [],
    url: file.url,
    filename: file.name,
    sha256_url: file.sha256_url,
    md5_url: file.md5_url,
    suffix: file.name,
  });
  if (file.bytes == null) job.bytes_expected = null;
  queue.jobs.push(job);
  return job;
}

export function rsyncPlatformError(platform: string): string | null {
  if (platform !== "win32") return null;
  return "rsync is not included with Windows. Use WSL for this job. The Kiwix Gutenberg ZIM is the HTTP download.";
}

function baseJob(item: PackItem, now: string, opts: {
  kind: QueueJob["kind"];
  target: string;
  bytes: number;
  commands: string[];
  argv: string[][];
  url?: string;
  filename?: string;
  sha256_url?: string;
  md5_url?: string;
  suffix?: string;
}): QueueJob {
  if (opts.target.includes(":")) throw new Error(`pack target contains a colon: ${opts.target}`);
  return {
    id: packJobId(packSlug(item.id), opts.suffix),
    catalog_id: null,
    pack_id: item.id,
    state: "queued",
    kind: opts.kind,
    bytes_expected: opts.bytes,
    bytes_downloaded: 0,
    target: opts.target,
    commands: opts.commands,
    argv: opts.argv,
    env: {},
    url: opts.url,
    filename: opts.filename,
    sha256_url: opts.sha256_url,
    md5_url: opts.md5_url,
    gated: Boolean(item.source.gated),
    last_output: null,
    error: null,
    attempts: 0,
    created_at: now,
    updated_at: now,
  };
}

function packJobId(slug: string, suffix?: string): string {
  const tail = [slug, suffix].filter(Boolean).join("-").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 48);
  return `job-pack-${++packJobCounter}-${tail}`;
}

function fileName(url: string): string {
  const name = url.split("/").pop() ?? "";
  assertFileName(name);
  return name;
}

function assertFileName(name: string): void {
  assertSafeSegment("pack file", name);
  if (name.includes("/") || name.includes("\\") || name.includes(":")) {
    throw new Error(`pack file name is not a single path segment: ${JSON.stringify(name)}`);
  }
}

function validatePackItem(item: PackItem): void {
  if (!item || typeof item.id !== "string" || !item.id.includes(":")) {
    throw new Error("pack item is missing an id");
  }
  if (!PACK_KINDS.has(item.kind)) throw new Error(`${item.id} has an unknown kind`);
  if (tierRank(item.tier) < 0) throw new Error(`${item.id} has an unknown tier`);
  if (!Array.isArray(item.use) || item.use.length === 0 || item.use.some((use) => !PACK_USES.has(use))) {
    throw new Error(`${item.id} has an unknown use`);
  }
  if (!item.source || !PACK_SOURCES.has(item.source.type)) throw new Error(`${item.id} has an unknown source`);
  if (!Number.isFinite(item.bytes) || item.bytes < 0) throw new Error(`${item.id} has a bad size`);
  if (typeof item.bytes_estimated !== "boolean") throw new Error(`${item.id} is missing bytes_estimated`);
  if (item.snapshot !== null && typeof item.snapshot !== "string") throw new Error(`${item.id} has a bad snapshot`);
  if (item.supersedes !== null && typeof item.supersedes !== "string") throw new Error(`${item.id} has a bad supersedes`);
  if (!item.license || typeof item.license.id !== "string" || typeof item.license.review !== "boolean") {
    throw new Error(`${item.id} is missing a license`);
  }
  const provenance = item.provenance;
  if (!provenance || typeof provenance.publisher !== "string" || typeof provenance.source_url !== "string" || !RESOLUTIONS.has(provenance.resolution)) {
    throw new Error(`${item.id} is missing provenance`);
  }
  if (!Array.isArray(item.serves) || typeof item.checked !== "string") throw new Error(`${item.id} is missing serves or checked`);
  validateSource(item.id, item.source);
  packSlug(item.id);
}

function validateExtract(id: string, source: PackSource): void {
  const extract = source.extract;
  if (!extract) return;
  if (!source.url) throw new Error(`${id} extract has no source url`);
  assertFileName(extract.filename);
  if (!extract.filename.endsWith(".pmtiles")) throw new Error(`${id} extract filename must end in .pmtiles`);
  for (const zoom of [extract.minzoom, extract.maxzoom]) {
    if (zoom == null) continue;
    if (!Number.isInteger(zoom) || zoom < 0 || zoom > 15) throw new Error(`${id} extract zoom is out of range`);
  }
  if (extract.minzoom != null && extract.maxzoom != null && extract.minzoom > extract.maxzoom) {
    throw new Error(`${id} extract minzoom is above maxzoom`);
  }
  const bbox = extract.bbox;
  if (!bbox) return;
  if (!Array.isArray(bbox) || bbox.length !== 4 || bbox.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
    throw new Error(`${id} extract bbox must be west, south, east, north`);
  }
  const [west, south, east, north] = bbox;
  if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north) {
    throw new Error(`${id} extract bbox is not a usable area`);
  }
}

function validateSource(id: string, source: PackSource): void {
  if (source.type === "http") {
    validateExtract(id, source);
    if (!source.url && !(source.files && source.files.length)) throw new Error(`${id} has no url`);
    if (source.url && !/^https?:\/\//.test(source.url)) throw new Error(`${id} url is not http(s)`);
    for (const file of source.files ?? []) {
      assertFileName(file.name);
      if (!file.url.startsWith("https://") && !file.url.startsWith("http://")) throw new Error(`${id} file ${file.name} is not an http url`);
      if (!Number.isFinite(file.bytes) || file.bytes < 0) throw new Error(`${id} file ${file.name} has a bad size`);
    }
  }
  if (source.type === "rsync" && !source.rsync) throw new Error(`${id} has no rsync module`);
  if (source.type === "hf") {
    if (!source.repo || !source.revision) throw new Error(`${id} is missing a dataset repo or revision`);
    assertHfRepo(source.repo);
  }
  if (source.type === "git") {
    if (!source.git?.length) throw new Error(`${id} has no git url`);
    for (const repo of source.git) assertSafeSegment("git name", repo.name);
  }
}

function assertSupersedes(items: PackItem[]): void {
  const ids = new Set(items.map((item) => item.id));
  for (const item of items) {
    if (item.supersedes && !ids.has(item.supersedes)) {
      throw new Error(`${item.id} supersedes unknown pack ${item.supersedes}`);
    }
  }
}

function diffPackFields(current: PacksFile, next: PacksFile): CatalogDiff {
  const a = new Map(current.items.map((item) => [item.id, item]));
  const b = new Map(next.items.map((item) => [item.id, item]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: CatalogDiff["changed"] = [];
  for (const id of b.keys()) if (!a.has(id)) added.push(id);
  for (const id of a.keys()) if (!b.has(id)) removed.push(id);
  for (const [id, before] of a) {
    const after = b.get(id);
    if (!after) continue;
    const fields: string[] = [];
    for (const field of DIFF_FIELDS) {
      if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) fields.push(field);
    }
    if (Boolean(before.source.gated) !== Boolean(after.source.gated)) fields.push("gated");
    if ((before.source.url ?? "") !== (after.source.url ?? "")) fields.push("url");
    if (fields.length) changed.push({ id, fields });
  }
  added.sort();
  removed.sort();
  changed.sort((x, y) => x.id.localeCompare(y.id));
  return { added, removed, changed };
}
