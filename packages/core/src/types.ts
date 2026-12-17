/** Plain-file schemas for Intelligence Armory, version 1. */

export const CATALOG_SCHEMA = "ia.catalog/1" as const;
export const ARMORY_SCHEMA = "ia.armory/1" as const;
export const INVENTORY_SCHEMA = "ia.inventory/1" as const;
export const PLAN_SCHEMA = "ia.plan/1" as const;
export const QUEUE_SCHEMA = "ia.queue/1" as const;
export const LOCAL_CATALOG_SCHEMA = "ia.catalog.local/1" as const;
export const PACKS_SCHEMA = "ia.packs/1" as const;
export const LOCAL_PACKS_SCHEMA = "ia.packs.local/1" as const;
export const PACK_PLAN_SCHEMA = "ia.packs.plan/1" as const;

export type Kind = "model" | "runtime" | "repo" | "note";
export type Role = "master" | "run-copy" | "runtime" | "repo" | "note";
export type Tier = "T1" | "T2" | "T3" | "RT";
export type SourceType = "hf" | "ollama" | "git" | "release" | "pip" | "http" | "inventory-note";
export type PresetId = "12gb" | "24gb" | "64gb" | "128gb" | "unlimited";
export type MastersMode = "keep" | "drop";
export type SortMode = "default" | "largest" | "smallest";

export interface HfRepoSpec {
  repo: string;
  revision: string;
  include: string[];
  exclude: string[];
}

export interface GitSpec {
  url: string;
  name: string;
}

export interface ReleaseSpec {
  repo: string;
  tag: string;
  patterns: string[];
  dest: string;
}

/** One archive fetched over HTTP into runtimes/bin. */
export interface HttpArchiveFile {
  url: string;
  filename: string;
  bytes: number;
  sha256_url?: string;
  md5_url?: string;
}

export interface CatalogSource {
  type: SourceType;
  repo?: string;
  revision?: string;
  include?: string[];
  exclude?: string[];
  gated?: boolean;
  also?: HfRepoSpec[];
  tag?: string;
  git?: GitSpec[];
  releases?: ReleaseSpec[];
  pip?: string[];
  /** Directory name under runtimes/bin for `files`. */
  dest?: string;
  files?: HttpArchiveFile[];
  /** sha256 of the single file named in `include`, when the entry pins one GGUF. */
  sha256?: string;
}

export interface CatalogItem {
  id: string;
  name: string;
  family: string;
  kind: Kind;
  category: string;
  tier: Tier;
  recommended: boolean;
  /** 0 not held, 1 a related quant is held, 2 this file is already held. Informational. */
  held: 0 | 1 | 2;
  source: CatalogSource;
  format: string;
  quant: string | null;
  role: Role;
  bytes: number;
  bytes_estimated: boolean;
  params: { total_b: number | null; active_b: number | null; moe: boolean };
  memory_gb: { min: number; comfortable: number; smallest_gb?: number };
  runtimes: string[];
  license: { id: string; review: boolean };
  /** Presets that select this item when Tier 1 BF16 masters are kept and the disk budget is open. */
  presets: string[];
  alternatives: string[];
  notes: string;
  /** The item itself is a remote proxy with no local weights. */
  cloud_proxy: boolean;
  /** The Ollama tag for this family is cloud-only; archive the Hugging Face files instead. */
  ollama_cloud_proxy: boolean;
  checked: string;
  survey_id?: string;
}

export interface CatalogFile {
  schema: typeof CATALOG_SCHEMA;
  version: string;
  title?: string;
  items: CatalogItem[];
}

export interface LocalCatalog {
  schema: typeof LOCAL_CATALOG_SCHEMA;
  hidden: string[];
  overrides: Record<string, Partial<CatalogItem>>;
  items: CatalogItem[];
}

export type PackKind = "zim" | "docset" | "dataset" | "git-mirror" | "pmtiles" | "dump" | "doc-bundle";
export type PackTier = "K0" | "K1" | "K2" | "K3";
export type PackUse = "reference" | "rag" | "training" | "code" | "maps";
export type PackSourceType = "http" | "rsync" | "hf" | "git";
export type PackResolution = "directory" | "latest" | "pinned";

export interface PackFile {
  name: string;
  url: string;
  bytes: number;
  sha256_url?: string;
  md5_url?: string;
}

/** A `pmtiles extract` cut from `PackSource.url`. The queue range-reads; it does not download the whole archive. */
export interface PackExtract {
  /** Output filename. One path segment, ending in `.pmtiles`. */
  filename: string;
  /** Inclusive maximum zoom. */
  maxzoom?: number;
  /** Inclusive minimum zoom. */
  minzoom?: number;
  /** West, south, east, north in degrees. */
  bbox?: [number, number, number, number];
}

export interface PackSource {
  type: PackSourceType;
  url?: string;
  sha256_url?: string;
  md5_url?: string;
  /** Publisher directory the dated name was chosen from. */
  directory?: string;
  /** Filename prefix. `pickLatestName` keeps the greatest snapshot token. */
  match?: string;
  files?: PackFile[];
  /** rsync module, for example `gutenberg.pglaf.org::gutenberg`. */
  rsync?: string;
  repo?: string;
  revision?: string;
  include?: string[];
  gated?: boolean;
  git?: Array<{ url: string; name: string }>;
  /** When set, queue `pmtiles extract` instead of downloading `url` whole. */
  extract?: PackExtract;
}

export interface PackLicense {
  id: string;
  review: boolean;
  attribution?: string;
}

export interface PackProvenance {
  publisher: string;
  source_url: string;
  resolution: PackResolution;
  /** Publisher checksum that is not sha256 or md5, such as `blake3:<hex>`. */
  checksum?: string;
  note?: string;
}

export interface PackItem {
  id: string;
  kind: PackKind;
  name: string;
  tier: PackTier;
  use: PackUse[];
  source: PackSource;
  bytes: number;
  bytes_estimated: boolean;
  snapshot: string | null;
  /** Pack replaced when this one is selected. The chain is followed, so K2 drops both the K1 pack and the K0 pack it replaced. */
  supersedes: string | null;
  license: PackLicense;
  provenance: PackProvenance;
  serves: string[];
  notes?: string;
  checked: string;
}

export interface PacksFile {
  schema: typeof PACKS_SCHEMA;
  version: string;
  title?: string;
  items: PackItem[];
}

export interface LocalPacks {
  schema: typeof LOCAL_PACKS_SCHEMA;
  hidden: string[];
  overrides: Record<string, Partial<PackItem>>;
  items: PackItem[];
}

export interface PackPlanRef {
  id: string;
  name: string;
  tier: PackTier;
  bytes: number;
  reason: string;
}

export interface PackPlanFile {
  schema: typeof PACK_PLAN_SCHEMA;
  tier: PackTier;
  budget_bytes: number;
  model_selected_bytes: number;
  model_preset: string;
  model_plan: "saved" | "computed";
  /** Bytes left after the model plan. Packs are fit into this, not into the raw drive budget. */
  knowledge_budget_bytes: number;
  selected: PackPlanRef[];
  deferred: PackPlanRef[];
  replaced: Array<{ id: string; by: string }>;
  totals: {
    selected_bytes: number;
    deferred_bytes: number;
    combined_bytes: number;
    free_bytes: number;
  };
  created_at: string;
}

export interface ArmoryConfig {
  schema: typeof ARMORY_SCHEMA;
  name: string;
  roots: {
    armory: string;
    scan: string[];
  };
  hardware: {
    preset: PresetId;
    gpu_gb: number;
    ram_gb: number;
    note: string;
  };
  budget: { bytes: number; reserve_bytes: number };
  masters: MastersMode;
  sort: SortMode;
  archive_ollama: { host: string; models: string };
  catalogs: Array<{ url: string; trust: "bundled" | "pinned-key" | "unsigned"; public_key?: string }>;
  server: { host: string; port: number; token: string | null };
  /**
   * Home and travel regions. Empty until you add one.
   * Ids are Geofabrik paths, such as `europe/france` or `north-america/us/ohio`.
   * They are not part of the bundled tier.
   */
  map_regions?: MapRegion[];
}

/** Dated Geofabrik PBF pinned when a region was added. `-latest` is not stored. */
export interface MapRegionPbf {
  url: string;
  md5_url: string;
  md5: string;
  bytes: number;
  /** `YYYY-MM-DD` from the dated filename, such as `2026-12-15` for `261215`. */
  snapshot: string;
}

export interface MapRegionTiles {
  bytes: number;
  bytes_estimated: boolean;
  /** Pinned Protomaps build the full-zoom extract is cut from. */
  source_url: string;
  maxzoom: number;
}

/** One chosen region, stored in armory.json. */
export interface MapRegion {
  id: string;
  name: string;
  parent: string | null;
  /** West, south, east, north. */
  bbox: [number, number, number, number];
  crosses_antimeridian?: boolean;
  pbf: MapRegionPbf;
  tiles: MapRegionTiles;
  added_at: string;
}

export interface InventoryEntry {
  id: string;
  catalog_id: string | null;
  name: string;
  store: "ollama" | "huggingface" | "lmstudio" | "loose";
  store_root: string;
  served_by: { host: string; active: boolean } | null;
  path: string;
  aliases: string[];
  format: string;
  quant: string | null;
  bytes_on_disk: number | null;
  logical_bytes: number | null;
  shared_blob: boolean;
  symlink: boolean;
  readable: boolean;
  sha256: string | null;
  verified_at: string | null;
  family: string | null;
  flags: string[];
  error?: string;
}

export interface OllamaStoreReport {
  root: string;
  served: boolean;
  unique_bytes: number;
  tags: number;
  studio_links: string[];
}

export interface InventoryFile {
  schema: typeof INVENTORY_SCHEMA;
  scanned_at: string;
  roots: string[];
  ollama: {
    env: { process: string | null; user: string | null; machine: string | null };
    server: { host: string; models: string | null; reachable: boolean } | null;
    mismatch: boolean;
    detail: string;
    stores: OllamaStoreReport[];
  };
  totals: {
    unique_bytes: number;
    logical_bytes: number;
    entries: number;
    unreadable: number;
    duplicates: number;
    cloud_proxies: number;
  };
  unreadable: Array<{ path: string; code: string }>;
  entries: InventoryEntry[];
}

export interface PlanRef {
  id: string;
  reason: string;
}

export interface PlanFile {
  schema: typeof PLAN_SCHEMA;
  preset: PresetId;
  budget_bytes: number;
  masters: MastersMode;
  sort: SortMode;
  target_root: string;
  selected: PlanRef[];
  deferred: PlanRef[];
  totals: {
    selected_bytes: number;
    deferred_bytes: number;
    already_held_bytes: number;
  };
  preset_totals: Record<PresetId, number>;
  created_at: string;
}

export type JobState = "queued" | "running" | "paused" | "done" | "failed";
export type JobKind = "hf" | "ollama" | "git" | "release" | "pip" | "http" | "rsync" | "extract";

export interface QueueJob {
  id: string;
  catalog_id: string | null;
  state: JobState;
  kind: JobKind;
  bytes_expected: number | null;
  bytes_downloaded: number;
  /** Armory-relative forward-slash path. */
  target: string;
  /** Reviewable shell lines. The runner spawns argv. Windows uses a shell only so `.cmd` shims resolve. */
  commands: string[];
  argv: string[][];
  env: Record<string, string>;
  url?: string;
  filename?: string;
  /** Set when the job came from packs.json. Model jobs leave this empty. */
  pack_id?: string | null;
  sha256_url?: string;
  md5_url?: string;
  gated: boolean;
  /** Latest non-empty stdout or stderr line from the active command. */
  last_output?: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
}

export interface QueueFile {
  schema: typeof QUEUE_SCHEMA;
  concurrency: number;
  jobs: QueueJob[];
}

export interface VerifyIssue {
  path: string;
  status: "missing" | "changed" | "extra" | "ok";
  expected_sha256?: string;
  actual_sha256?: string;
  expected_size?: number;
  actual_size?: number;
}

/**
 * Honest result of a verify pass.
 * `clean` requires recorded checksums that all match.
 * An empty manifest is `not_baselined`, even when files on disk are listed as extra.
 * Extras alone, with a real baseline, are `untracked`.
 */
export type VerifyVerdict = "not_baselined" | "clean" | "changed" | "missing" | "untracked";

export type VerifyMode = "full" | "quick" | "sample";

/**
 * Per downloaded pack. Packs that were never started are omitted.
 * `trust_on_first_download` matches the manifest and is not a failure:
 * the publisher did not provide a sha256 or md5.
 */
export type PackVerifyStatus =
  | "verified"
  | "trust_on_first_download"
  | "changed"
  | "missing"
  | "partial"
  | "unverified";

export type PackVerifyTrust = "publisher" | "first-download";

export interface PackVerify {
  id: string;
  kind: PackKind;
  /** Armory-relative directory for the pack. */
  path: string;
  status: PackVerifyStatus;
  /** `publisher` when a .sha256 or .md5 sidecar exists. `first-download` when the manifest hash is our own. */
  trust: PackVerifyTrust;
  files: number;
  bytes: number;
  /** `.partial`, `.tmp`, and `.incomplete` files under the pack. They are not hashed. */
  partial: number;
  /** Publisher checksum that is not sha256 or md5, such as Protomaps BLAKE3. Not compared. */
  published_checksum?: string;
  detail: string;
}

export interface VerifyReport {
  schema: "ia.verify/1";
  checked_at: string;
  /** True when no recorded file is missing or changed. Extras, partials, and an empty manifest do not clear this. */
  ok: boolean;
  verdict: VerifyVerdict;
  /** `full` re-hashes. `quick` compares sizes. `sample` re-hashes small files and a fraction of the rest. */
  mode: VerifyMode;
  /** Top-level directories walked. Default is weights, runtimes, and knowledge. */
  scope: string[];
  checked: number;
  /** Files whose bytes were read. Quick mode leaves this at 0. */
  hashed: number;
  missing: VerifyIssue[];
  changed: VerifyIssue[];
  extra: VerifyIssue[];
  passed: number;
  /** Downloaded knowledge packs. The same array is returned by `ia verify --json` and `ia_verify`. */
  packs: PackVerify[];
}

export interface ShellCommand {
  argv: string[];
  env: Record<string, string>;
  comment: string;
}

export const RUNS_SCHEMA = "ia.runs/1" as const;
export const ENDPOINTS_SCHEMA = "ia.endpoints/1" as const;

export type RunState = "starting" | "running" | "stopped" | "exited" | "failed";
export type RunRuntime = "llama.cpp" | "ollama" | "kiwix";
export type EndpointBackend = "openai" | "ollama";
/** Chat backends ollanet accepts, plus `kiwix` for a ZIM server in runs.json. */
export type RunBackend = EndpointBackend | "kiwix";
export type VerifyCheck = "sha256" | "size";

/** One launched runtime. The binary path is relative to the armory. argv[0] is absolute. */
export interface RunRecord {
  id: string;
  catalog_id: string;
  /** Model id the server expects. An Ollama tag, or the llama-server alias. */
  model: string;
  /** Short ollanet alias when it differs from `model`, or the same name when it is a valid alias. */
  alias: string | null;
  runtime: RunRuntime;
  runtime_catalog_id: string;
  /** Armory-relative forward-slash path of the binary that was executed. */
  binary: string;
  argv: string[];
  /** Variables ia sets. The process also inherits the parent environment. */
  env: Record<string, string>;
  host: string;
  port: number;
  /** OpenAI-compatible base, including /v1. */
  endpoint: string;
  backend: RunBackend;
  kind: string;
  pid: number | null;
  state: RunState;
  started_at: string;
  stopped_at: string | null;
  error: string | null;
  /** Armory-relative log path. */
  log: string;
  checked: Array<{ path: string; check: VerifyCheck }>;
}

export interface RunsFile {
  schema: typeof RUNS_SCHEMA;
  runs: RunRecord[];
}

/** A remote server recorded with `ia endpoints add`. Not a process ia started. */
export interface RegisteredEndpoint {
  name: string;
  /** OpenAI-compatible base for openai backends (…/v1), or the Ollama origin. */
  url: string;
  host: string;
  port: number;
  /** How ollanet should talk to it. oMLX is `openai`, not a separate backend. */
  backend: EndpointBackend;
  /** What the server is: omlx, llama-server, ollama, lm-studio, openai. */
  kind: string;
  models: string[];
  added_at: string;
}

export interface EndpointsFile {
  schema: typeof ENDPOINTS_SCHEMA;
  endpoints: RegisteredEndpoint[];
}

/**
 * One row of `ia endpoints --json`, local run or registered remote.
 * `backend` may be `kiwix` for a row another command wrote into runs.json.
 * That row is listed and omitted from `ollanet`.
 */
export interface EndpointView {
  name: string;
  source: "run" | "registered";
  url: string;
  host: string;
  port: number;
  /** `openai` or `ollama` for ollanet. `kiwix` is listed and not a chat backend. */
  backend: string;
  kind: string;
  models: string[];
  alias: string | null;
  run_id?: string;
  catalog_id?: string;
  state?: RunState;
  binary?: string;
  runtime?: string;
}

/**
 * Drop-in fragment for ollanet's config.json.
 * ollanet does not read runs.json. Paste `hosts` and `aliases` into its config.
 * `backend: "openai"` is how ollanet reaches oMLX, llama-server, vLLM, and LM Studio.
 */
export interface OllanetFragment {
  hosts: Array<{ name: string; host: string; port: number; backend: EndpointBackend }>;
  aliases: Record<string, { machine: string; model: string }>;
}

export interface EndpointList {
  schema: typeof ENDPOINTS_SCHEMA;
  endpoints: EndpointView[];
  ollanet: OllanetFragment;
  /** Every local run, including stopped ones. */
  runs: RunRecord[];
  registered: RegisteredEndpoint[];
  note: string;
}

export interface CheckedFile {
  path: string;
  check: VerifyCheck;
}

/** Exact launch ia would perform. Nothing is spawned. */
export interface RunPlan {
  dry_run: true;
  catalog_id: string;
  model: string;
  alias: string | null;
  runtime: RunRuntime;
  runtime_catalog_id: string;
  /** Armory-relative forward-slash path. */
  binary: string;
  binary_absolute: string;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  host: string;
  port: number;
  endpoint: string;
  backend: EndpointBackend;
  kind: string;
  /** Shell line for this platform: bash, or PowerShell on Windows. */
  command: string;
  checked: CheckedFile[];
  note: string;
}
