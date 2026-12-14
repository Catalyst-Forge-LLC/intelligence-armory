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
export type SourceType = "hf" | "ollama" | "git" | "release" | "pip" | "inventory-note";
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
export type JobKind = "hf" | "ollama" | "git" | "release" | "pip" | "http" | "rsync";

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

export interface VerifyReport {
  schema: "ia.verify/1";
  checked_at: string;
  /** True when no recorded file is missing or changed. Extras and an empty manifest do not clear this. */
  ok: boolean;
  verdict: VerifyVerdict;
  checked: number;
  missing: VerifyIssue[];
  changed: VerifyIssue[];
  extra: VerifyIssue[];
  passed: number;
}

export interface ShellCommand {
  argv: string[];
  env: Record<string, string>;
  comment: string;
}
