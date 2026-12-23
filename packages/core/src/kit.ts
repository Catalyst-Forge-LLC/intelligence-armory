import path from "node:path";
import { stat } from "node:fs/promises";
import { loadArmory, readLocal, readQueue } from "./armory.js";
import { heldModels } from "./ask-models.js";
import { mergeCatalog, readCatalog } from "./catalog.js";
import { probeHardware, type HardwareReport } from "./hardware.js";
import { nowIso, writeJson } from "./jsonfile.js";
import { addPackJobs, findPack, measurePackHoldings } from "./packs.js";
import { addCatalogJob, beginBackgroundQueue, freeBytes, isQueueRunning, liveQueue, persistLiveQueue, queueDone } from "./queue.js";
import { openPacksWithRegions } from "./regions.js";
import { addToolJobs, machineFrom, openTools, prepareTools, toolBinary, type PreparedTools, type Tool } from "./tools.js";
import type { CatalogItem, PackItem, QueueFile, QueueJob } from "./types.js";
import { formatBytes } from "./units.js";

/**
 * The Simple path through the armory. A person says what they are preparing
 * for and how much room to use. This picks one model that suits the computer,
 * the books and maps, and the programs that open them.
 *
 * Nothing here is a second plan file. Everything lands in queue.json, so the
 * Advanced screens show exactly the same downloads.
 */

export const NEEDS = ["internet", "offgrid", "care", "learn", "work"] as const;
export type NeedId = (typeof NEEDS)[number];
export type KitSize = "small" | "full";

interface Need {
  small: string[];
  full: string[];
}

const NEED_PACKS: Record<NeedId, Need> = {
  internet: {
    small: ["zim:wikipedia_en_all_mini", "zim:wikivoyage_en_all_maxi"],
    full: ["zim:wikipedia_en_all_nopic", "zim:wikivoyage_en_all_maxi", "zim:wiktionary_en_all_nopic", "zim:libretexts"],
  },
  offgrid: {
    small: ["zim:ready_gov", "zim:zimgit_water", "zim:zimgit_food", "zim:usda_canning", "zim:zimgit_disaster", "zim:appropedia", "zim:lowtech_solar", "zim:energypedia", "zim:ifixit_en_all", "pmtiles:protomaps-world-z8", "dataset:osmnames-100k"],
    full: ["zim:ready_gov", "zim:zimgit_water", "zim:zimgit_food", "zim:usda_canning", "zim:zimgit_disaster", "zim:appropedia", "zim:lowtech_solar", "zim:energypedia", "zim:ifixit_en_all", "pmtiles:protomaps-world-z10", "dataset:osmnames-planet"],
  },
  care: {
    small: ["zim:medlineplus", "zim:nhs_medicines", "zim:mdwiki_en_all_maxi", "zim:wikipedia_en_medicine_nopic", "zim:wikivet", "zim:stackexchange_pets"],
    full: ["zim:medlineplus", "zim:nhs_medicines", "zim:mdwiki_en_all_maxi", "zim:wikipedia_en_medicine_nopic", "zim:wikivet", "zim:stackexchange_pets"],
  },
  learn: {
    small: ["zim:vikidia", "zim:phet", "zim:wikipedia_simple"],
    full: ["zim:vikidia", "zim:phet", "zim:wikipedia_simple", "zim:bookdash", "zim:crashcourse", "zim:libretexts"],
  },
  work: {
    small: ["zim:devdocs_en", "zim:mdn", "zim:python_docs"],
    full: ["zim:devdocs_en", "zim:mdn", "zim:python_docs", "zim:stackoverflow", "zim:stackexchange_superuser", "zim:stackexchange_serverfault"],
  },
};

/** Best first. The first one this computer can run comfortably is the pick. */
const MODEL_LADDER = [
  "hf:unsloth/Qwen4-35B-A3B-GGUF",
  "hf:unsloth/Qwen3.8-27B-GGUF",
  "hf:unsloth/Qwen3.6-35B-A3B-GGUF",
  "hf:bartowski/Qwen2.5-7B-Instruct-GGUF",
  "hf:Qwen/Qwen3-4B-GGUF",
  "hf:unsloth/Llama-3.2-1B-Instruct-GGUF",
] as const;

/** Room for the system and a browser beside the model. */
const HEADROOM = 4_000_000_000;
const LARGE = 10_000_000_000;

export function modelSuits(item: Pick<CatalogItem, "bytes" | "params">, hardware: Pick<HardwareReport, "os" | "arch" | "ram_bytes" | "gpus">): boolean {
  const need = item.bytes * 1.15;
  const vram = hardware.gpus.reduce((max, gpu) => Math.max(max, gpu.vram_bytes), 0);
  if (vram >= need + 1_000_000_000) return true;
  if (hardware.ram_bytes < need + HEADROOM) return false;
  // A large dense model on an ordinary processor answers too slowly to be useful.
  const shared = hardware.os === "darwin" && hardware.arch === "arm64";
  return item.bytes < LARGE || Boolean(item.params.moe) || shared;
}

export function pickModel(items: readonly CatalogItem[], hardware: HardwareReport): CatalogItem | null {
  const ladder = MODEL_LADDER.flatMap((id) => items.find((item) => item.id === id) ?? []);
  return ladder.find((item) => modelSuits(item, hardware)) ?? ladder.at(-1) ?? null;
}

export type KitGroup = "model" | "book" | "map" | "program";

export interface KitItem {
  id: string;
  name: string;
  group: KitGroup;
  bytes: number;
  have: boolean;
}

export interface KitPlan {
  needs: NeedId[];
  size: KitSize;
  items: KitItem[];
  total_bytes: number;
  need_bytes: number;
  free_bytes: number | null;
  reserve_bytes: number;
  fits: boolean;
  /** Downloads added on the Advanced screens that start at the same time. */
  waiting: { count: number; bytes: number };
}

export function parseNeeds(value: unknown): NeedId[] {
  if (!Array.isArray(value)) return [...NEEDS];
  const picked = NEEDS.filter((need) => value.includes(need));
  if (picked.length !== new Set(value).size) throw new Error(`needs must be any of ${NEEDS.join(", ")}`);
  return picked;
}

export function kitPackIds(needs: readonly NeedId[], size: KitSize): string[] {
  return [...new Set(needs.flatMap((need) => NEED_PACKS[need][size]))];
}

interface Resolved {
  plan: KitPlan;
  model: CatalogItem | null;
  packs: PackItem[];
  tools: Tool[];
  queue: QueueFile;
}

export interface KitOptions {
  needs: NeedId[];
  size: KitSize;
  hardware?: HardwareReport;
  /** Omit to measure. */
  freeBytes?: number | null;
}

let probed: Promise<HardwareReport> | null = null;
export function thisComputer(): Promise<HardwareReport> {
  probed ??= probeHardware();
  return probed;
}

async function resolveKit(root: string, opts: KitOptions): Promise<Resolved> {
  const config = await loadArmory(root);
  const hardware = opts.hardware ?? await thisComputer();
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const packsFile = await openPacksWithRegions(root);
  const queue = liveQueue(root) ?? await readQueue(root);
  const held = await heldModels(root, catalog);
  // A model already here that suits the computer is as good as the pick. Do not fetch a second one.
  const kept = MODEL_LADDER.map((id) => held.find((row) => row.item.id === id)?.item).find((item) => item && modelSuits(item, hardware));
  const model = kept ?? pickModel(catalog.items, hardware);
  const wanted = new Set(kitPackIds(opts.needs, opts.size));
  if (opts.needs.includes("offgrid")) {
    // Places the person saved come along with the world map.
    for (const item of packsFile.items) if (item.kind === "pmtiles" && item.id.includes("region-")) wanted.add(item.id);
  }
  const packs = [...wanted].flatMap((id) => findPack(packsFile, id) ?? []);
  const holdings = new Map((await measurePackHoldings(root, packs, queue.jobs)).map((row) => [row.id, row]));
  const tools = await openTools(root, machineFrom(hardware));
  const items: KitItem[] = [];
  let remaining = 0;
  const add = (item: KitItem, onDisk = 0): void => {
    items.push(item);
    if (!item.have) remaining += Math.max(0, item.bytes - onDisk);
  };
  if (model) add({ id: model.id, name: model.name, group: "model", bytes: model.bytes, have: held.some((row) => row.item.id === model.id) });
  for (const pack of packs) {
    const row = holdings.get(pack.id);
    add({ id: pack.id, name: pack.name, group: pack.kind === "pmtiles" || pack.id.includes("osmnames") ? "map" : "book", bytes: pack.bytes, have: row?.status === "present" }, row?.bytes_on_disk ?? 0);
  }
  for (const tool of tools) {
    add({ id: tool.catalog_id, name: tool.name, group: "program", bytes: tool.archives.reduce((sum, file) => sum + file.bytes, 0), have: (await toolBinary(root, tool)) !== null });
  }
  const ours = new Set(items.map((item) => item.id));
  const others = queue.jobs.filter((job) => (job.state === "queued" || job.state === "paused") && !ours.has(job.pack_id ?? job.catalog_id ?? job.id));
  const waiting = { count: new Set(others.map((job) => job.pack_id ?? job.catalog_id ?? job.id)).size, bytes: others.reduce((sum, job) => sum + Math.max(0, (job.bytes_expected ?? 0) - job.bytes_downloaded), 0) };
  const free = opts.freeBytes === undefined ? await freeBytes(root) : opts.freeBytes;
  const reserve = Math.max(0, config.budget.reserve_bytes);
  const fits = remaining === 0 || free === null || free >= remaining + waiting.bytes + reserve;
  return {
    plan: {
      needs: opts.needs,
      size: opts.size,
      items,
      total_bytes: items.reduce((sum, item) => sum + item.bytes, 0),
      need_bytes: remaining,
      free_bytes: free,
      reserve_bytes: reserve,
      fits,
      waiting,
    },
    model,
    packs,
    tools,
    queue,
  };
}

export async function planKit(root: string, opts: KitOptions): Promise<KitPlan> {
  return (await resolveKit(root, opts)).plan;
}

export interface KitStart {
  started: boolean;
  added: number;
  plan: KitPlan;
}

/** Queue what is missing and start. The caller has already asked the person. */
export async function startKit(root: string, opts: KitOptions & { hold?: boolean }): Promise<KitStart> {
  const resolved = await resolveKit(root, opts);
  const { plan, model, packs, tools, queue } = resolved;
  if (!plan.fits) {
    throw new Error(`This needs ${formatBytes(plan.need_bytes + plan.waiting.bytes)} and the drive has ${formatBytes(plan.free_bytes ?? 0)} free. ${formatBytes(plan.reserve_bytes)} of that is kept clear. Choose the smaller kit, or a bigger drive.`);
  }
  const have = new Set(plan.items.filter((item) => item.have).map((item) => item.id));
  const now = nowIso();
  const added: QueueJob[] = [];
  // Programs first. They are small, and the rest is no use without them.
  added.push(...await addToolJobs(queue, root, tools, now));
  if (model && !have.has(model.id) && !queue.jobs.some((job) => job.catalog_id === model.id && job.state !== "failed" && job.state !== "done")) {
    queue.jobs = queue.jobs.filter((job) => job.catalog_id !== model.id);
    added.push(addCatalogJob(queue, root, model, now));
  }
  for (const pack of packs) if (!have.has(pack.id)) added.push(...addPackJobs(queue, root, pack, now));
  if (isQueueRunning(root)) await persistLiveQueue(root);
  else await writeJson(path.join(root, "queue.json"), queue);
  if (opts.hold) return { started: false, added: added.length, plan };
  await startKitQueue(root);
  return { started: true, added: added.length, plan };
}

/** Start or restart the queue, then unpack the programs when it finishes. */
export async function startKitQueue(root: string): Promise<void> {
  const config = await loadArmory(root);
  if (!isQueueRunning(root)) {
    beginBackgroundQueue({
      root,
      queue: await readQueue(root),
      reserveBytes: config.budget.reserve_bytes,
      hfToken: Boolean(process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN),
      freeBytes: await freeBytes(root),
    });
  }
  void queueDone(root).then(() => prepareKitTools(root)).catch(() => undefined);
}

export async function prepareKitTools(root: string, hardware?: HardwareReport): Promise<PreparedTools> {
  return prepareTools(root, await openTools(root, machineFrom(hardware ?? await thisComputer())));
}

export interface KitProgress {
  running: boolean;
  /** One entry per model, book, or program. */
  total: number;
  done: number;
  bytes: number;
  bytes_total: number;
  current: string[];
  paused: number;
  failed: Array<{ id: string; name: string; error: string }>;
}

export function kitProgress(queue: QueueFile, running: boolean, nameOf: (id: string) => string): KitProgress {
  const groups = new Map<string, QueueJob[]>();
  for (const job of queue.jobs) {
    const id = job.pack_id ?? job.catalog_id ?? job.id;
    groups.set(id, [...(groups.get(id) ?? []), job]);
  }
  const out: KitProgress = { running, total: groups.size, done: 0, bytes: 0, bytes_total: 0, current: [], paused: 0, failed: [] };
  for (const [id, jobs] of groups) {
    for (const job of jobs) {
      const expected = Math.max(job.bytes_expected ?? 0, job.bytes_downloaded);
      out.bytes_total += expected;
      out.bytes += job.state === "done" ? expected : job.bytes_downloaded;
    }
    if (jobs.every((job) => job.state === "done")) out.done += 1;
    else if (jobs.some((job) => job.state === "running")) out.current.push(nameOf(id));
    if (jobs.some((job) => job.state === "paused")) out.paused += 1;
    const bad = jobs.find((job) => job.state === "failed");
    if (bad) out.failed.push({ id, name: nameOf(id), error: bad.error ?? "It stopped without saying why." });
  }
  return out;
}

export async function packedAt(root: string): Promise<string | null> {
  try {
    const info = await stat(path.join(root, "manifests", "SHA256SUMS"));
    return info.size > 0 ? info.mtime.toISOString() : null;
  } catch {
    return null;
  }
}
