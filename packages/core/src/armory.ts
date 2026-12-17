import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { emptyLocalCatalog, loadBundledCatalog } from "./catalog.js";
import { emptyLocalPacks, loadBundledPacks } from "./packs.js";
import { nowIso, readJson, writeJson } from "./jsonfile.js";
import { forward } from "./paths.js";
import type { ArmoryConfig, InventoryFile, LocalCatalog, PlanFile, QueueFile } from "./types.js";
import { ARMORY_SCHEMA, ENDPOINTS_SCHEMA, RUNS_SCHEMA } from "./types.js";
import { emptyQueue } from "./queue.js";

const DIRS = [
  "weights/hf",
  "weights/ollama",
  "weights/loose",
  "runtimes/repos",
  "runtimes/bin",
  "runtimes/wheels",
  "manifests",
  "logs",
  "knowledge/zim",
  "knowledge/docset",
  "knowledge/dataset",
  "knowledge/git-mirror",
  "knowledge/pmtiles",
  "knowledge/maps",
  "knowledge/dump",
  "knowledge/doc-bundle",
];

export function defaultConfig(root: string, scanRoots: string[] = []): ArmoryConfig {
  const armory = forward(path.resolve(root));
  return {
    schema: ARMORY_SCHEMA,
    name: "Intelligence Armory",
    roots: { armory, scan: scanRoots.map((item) => forward(path.resolve(item))) },
    hardware: {
      preset: "12gb",
      gpu_gb: 12,
      ram_gb: 64,
      note: "Edit freely; presets are ceilings, not detections.",
    },
    budget: { bytes: 5_000_000_000_000, reserve_bytes: 10_000_000_000 },
    masters: "keep",
    sort: "default",
    archive_ollama: { host: "127.0.0.1:11435", models: "weights/ollama" },
    catalogs: [{ url: "bundled:december-2026", trust: "bundled" }],
    server: { host: "127.0.0.1", port: 7788, token: null },
    map_regions: [],
  };
}

export async function initArmory(root: string, opts: { scanRoots?: string[]; force?: boolean } = {}): Promise<ArmoryConfig> {
  const resolved = path.resolve(root);
  const configPath = path.join(resolved, "armory.json");
  let exists = false;
  try {
    await access(configPath);
    exists = true;
  } catch {
    exists = false;
  }
  if (exists && !opts.force) {
    throw new Error(`armory.json already exists at ${configPath}. Refusing to overwrite it.`);
  }
  await mkdir(resolved, { recursive: true });
  for (const dir of DIRS) await mkdir(path.join(resolved, dir), { recursive: true });
  const config = defaultConfig(resolved, opts.scanRoots ?? []);
  await writeJson(configPath, config);
  const catalog = await loadBundledCatalog();
  await writeJson(path.join(resolved, "catalog.json"), catalog);
  await writeJson(path.join(resolved, "catalog.local.json"), emptyLocalCatalog());
  await writeJson(path.join(resolved, "packs.json"), await loadBundledPacks());
  await writeJson(path.join(resolved, "packs.local.json"), emptyLocalPacks());
  await writeJson(path.join(resolved, "inventory.json"), emptyInventory(config.roots.scan));
  await writeJson(path.join(resolved, "plan.json"), emptyPlan(resolved, config));
  await writeJson(path.join(resolved, "queue.json"), emptyQueue());
  await writeJson(path.join(resolved, "runs.json"), { schema: RUNS_SCHEMA, runs: [] });
  await writeJson(path.join(resolved, "endpoints.json"), { schema: ENDPOINTS_SCHEMA, endpoints: [] });
  await writeFile(path.join(resolved, "manifests", "SHA256SUMS"), "", "utf8");
  return config;
}

function emptyInventory(roots: string[]): InventoryFile {
  return {
    schema: "ia.inventory/1",
    scanned_at: nowIso(),
    roots,
    ollama: {
      env: { process: null, user: null, machine: null },
      server: null,
      mismatch: false,
      detail: "Not scanned yet.",
      stores: [],
    },
    totals: { unique_bytes: 0, logical_bytes: 0, entries: 0, unreadable: 0, duplicates: 0, cloud_proxies: 0 },
    unreadable: [],
    entries: [],
  };
}

function emptyPlan(root: string, config: ArmoryConfig): PlanFile {
  return {
    schema: "ia.plan/1",
    preset: config.hardware.preset,
    budget_bytes: config.budget.bytes,
    masters: config.masters,
    sort: config.sort,
    target_root: forward(root),
    selected: [],
    deferred: [],
    totals: { selected_bytes: 0, deferred_bytes: 0, already_held_bytes: 0 },
    preset_totals: { "12gb": 0, "24gb": 0, "64gb": 0, "128gb": 0, unlimited: 0 },
    created_at: nowIso(),
  };
}

export async function loadArmory(root: string): Promise<ArmoryConfig> {
  const config = await readJson<ArmoryConfig>(path.join(root, "armory.json"));
  if (config.schema !== ARMORY_SCHEMA) throw new Error("armory.json is not an ia.armory/1 document");
  return config;
}

export async function findArmoryRoot(start: string): Promise<string | null> {
  let dir = path.resolve(start);
  for (;;) {
    try {
      await access(path.join(dir, "armory.json"));
      return dir;
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }
}

export async function readLocal(root: string): Promise<LocalCatalog> {
  try {
    return await readJson<LocalCatalog>(path.join(root, "catalog.local.json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyLocalCatalog();
    throw error;
  }
}

export async function readQueue(root: string): Promise<QueueFile> {
  try {
    return await readJson<QueueFile>(path.join(root, "queue.json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyQueue();
    throw error;
  }
}
