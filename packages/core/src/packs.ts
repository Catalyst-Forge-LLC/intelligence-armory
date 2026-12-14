import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { signCatalog, verifyCatalogSignature, type CatalogDiff, type SyncResult } from "./catalog.js";
import { shellJoin } from "./commands.js";
import { nowIso, writeJson } from "./jsonfile.js";
import { assertHfRepo, assertSafeSegment, insideRoot, relForward } from "./paths.js";
import type {
  LocalPacks,
  PackItem,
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
    tier: input.tier,
    budget_bytes: input.budgetBytes,
    model_selected_bytes: modelBytes,
    model_preset: input.modelPreset ?? "",
    model_plan: input.modelPlan ?? "computed",
    knowledge_budget_bytes: knowledgeBudget,
    selected: selected.map((row) => ref(row, row.item.tier === input.tier ? `included in ${input.tier}` : `kept from ${row.item.tier}`)),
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

export function packSlug(id: string): string {
  const raw = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  if (!/^[\w.+-]+$/.test(raw)) throw new Error(`pack id is not a safe directory name: ${id}`);
  return raw;
}

/** Armory-relative directory for one pack. Forward slashes, no drive-letter colon. */
export function packRelativeDir(item: PackItem): string {
  return `knowledge/${item.kind}/${packSlug(item.id)}`;
}

export function packDownloadFiles(item: PackItem): PackFileList {
  if (item.source.type !== "http") return [];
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

function validateSource(id: string, source: PackSource): void {
  if (source.type === "http") {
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
