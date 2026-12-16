import { access, statfs } from "node:fs/promises";
import path from "node:path";
import { initArmory, loadArmory, readLocal, readQueue } from "./armory.js";
import { mergeCatalog, readCatalog } from "./catalog.js";
import type { HardwareReport } from "./hardware.js";
import { nowIso, readJson, writeJson } from "./jsonfile.js";
import { makePlan } from "./plan.js";
import { addPackJobs, findPack, makePackPlan, openPacks, PACK_TIER_LABEL, PACK_TIERS } from "./packs.js";
import { addFromPlan } from "./queue.js";
import type { ArmoryConfig, InventoryFile, MastersMode, PackPlanFile, PackTier, PlanFile, PresetId } from "./types.js";
import { formatBytes } from "./units.js";

export interface DiskSpace {
  path: string;
  free_bytes: number | null;
  total_bytes: number | null;
}

export interface TierFit {
  tier: PackTier;
  label: string;
  selected_bytes: number;
  selected_count: number;
  deferred_count: number;
  combined_bytes: number;
  fits: boolean;
}

export interface SetupSuggestion {
  schema: "ia.setup/1";
  root: string;
  hardware: HardwareReport;
  disk: DiskSpace;
  reserve_bytes: number;
  /** Bytes the plan is allowed to fill. Free space minus reserve, and never above the armory budget. */
  budget_bytes: number;
  preset: PresetId;
  masters: MastersMode;
  model_bytes: number;
  model_count: number;
  model_ids: string[];
  /** Highest tier that fits. Null when even K0 does not. */
  recommended_tier: PackTier | null;
  /** Tier this suggestion would queue. An explicit tier stays here even when it does not fit. */
  tier: PackTier | null;
  packs_bytes: number;
  pack_count: number;
  pack_ids: string[];
  tiers: TierFit[];
  need_bytes: number;
  fits: boolean;
  why: string;
}

export interface SetupOptions {
  root: string;
  preset?: PresetId;
  tier?: PackTier;
  masters?: MastersMode;
  /** Planning cap. Combined with measured free space; it does not raise the cap above the disk. */
  budgetBytes?: number;
  /**
   * Free bytes on the target disk.
   * Omit to measure. `null` means the measure failed and the armory budget is used alone.
   */
  freeBytes?: number | null;
  hardware: HardwareReport;
  now?: string;
}

export interface SetupResult {
  suggestion: SetupSuggestion;
  queued: { models: number; packs: number } | null;
  /** Set when queueing was asked and the suggestion does not fit. Nothing was written. */
  refused: string | null;
}

/** Free and total bytes of `dir`, walking up to a directory that exists. */
export async function diskSpace(dir: string): Promise<DiskSpace> {
  let current = path.resolve(dir);
  for (;;) {
    try {
      const stats = await statfs(current);
      const block = Number(stats.bsize);
      return {
        path: current,
        free_bytes: Number(stats.bavail) * block,
        total_bytes: Number(stats.blocks) * block,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        return { path: current, free_bytes: null, total_bytes: null };
      }
      const parent = path.dirname(current);
      if (parent === current) return { path: current, free_bytes: null, total_bytes: null };
      current = parent;
    }
  }
}

/**
 * Create the armory when it is missing. An existing `armory.json` is left as it is.
 * On first create, the detected preset and the disk budget are stored.
 */
export async function openOrInit(
  root: string,
  opts: { scanRoots?: string[]; hardware?: HardwareReport; freeBytes?: number | null } = {},
): Promise<{ created: boolean; config: ArmoryConfig }> {
  const resolved = path.resolve(root);
  const configPath = path.join(resolved, "armory.json");
  let created = false;
  try {
    await access(configPath);
  } catch {
    await initArmory(resolved, { scanRoots: opts.scanRoots });
    created = true;
  }
  const config = await loadArmory(resolved);
  if (created && opts.hardware) {
    config.hardware.preset = opts.hardware.preset;
    config.hardware.ram_gb = Math.max(1, Math.round(opts.hardware.ram_bytes / 1e9));
    const vram = opts.hardware.gpus.reduce((max, gpu) => Math.max(max, gpu.vram_bytes), 0);
    config.hardware.gpu_gb = vram > 0 ? Math.max(1, Math.round(vram / 1e9)) : 0;
    config.hardware.note = opts.hardware.why;
    if (opts.freeBytes != null && opts.freeBytes >= 0) {
      const usable = Math.max(0, opts.freeBytes - config.budget.reserve_bytes);
      config.budget.bytes = Math.min(config.budget.bytes, usable);
    }
    await writeJson(configPath, config);
  }
  return { created, config };
}

/** Suggest a model preset and a knowledge tier. Does not write the plan or the queue. */
export async function suggestSetup(opts: SetupOptions): Promise<SetupSuggestion> {
  const built = await buildSuggestion(opts);
  return built.suggestion;
}

/**
 * Queue the suggestion when it fits. A plan that does not fit is not written:
 * the answer names the bytes needed and the bytes free.
 */
export async function commitSetup(opts: SetupOptions): Promise<SetupResult> {
  const built = await buildSuggestion(opts);
  if (!built.suggestion.fits || !built.suggestion.tier) {
    return { suggestion: built.suggestion, queued: null, refused: built.suggestion.why };
  }
  await writeJson(path.join(built.root, "plan.json"), built.plan);
  const queue = await readQueue(built.root);
  const modelJobs = addFromPlan(queue, built.root, built.catalog, built.suggestion.model_ids);
  let packJobs = 0;
  for (const id of built.suggestion.pack_ids) {
    const item = findPack(built.packs, id);
    if (!item) throw new Error(`Unknown pack id ${id}`);
    packJobs += addPackJobs(queue, built.root, item).length;
  }
  await writeJson(path.join(built.root, "queue.json"), queue);
  return {
    suggestion: built.suggestion,
    queued: { models: modelJobs.length, packs: packJobs },
    refused: null,
  };
}

export function formatSetup(suggestion: SetupSuggestion, opts: { queued?: { models: number; packs: number } | null; refused?: string | null } = {}): string {
  const lines = [
    `Armory: ${suggestion.root}`,
    `Hardware: ${suggestion.hardware.os} ${suggestion.hardware.arch}, ${suggestion.hardware.cpu_count} CPUs, ${formatBytes(suggestion.hardware.ram_bytes)} RAM.`,
    suggestion.hardware.why,
  ];
  if (suggestion.disk.free_bytes == null) lines.push("Free space could not be read. The armory budget is the cap.");
  else lines.push(`Disk: ${formatBytes(suggestion.disk.free_bytes)} free at ${suggestion.disk.path}.`);
  lines.push(
    `Model plan: ${suggestion.preset}, ${formatBytes(suggestion.model_bytes)} across ${suggestion.model_count} items, masters ${suggestion.masters}.`,
  );
  for (const tier of suggestion.tiers) {
    const mark = tier.fits ? "fits" : `${tier.deferred_count} left out`;
    lines.push(`  ${tier.tier} ${tier.label}: ${formatBytes(tier.selected_bytes)} knowledge, ${formatBytes(tier.combined_bytes)} with models (${mark})`);
  }
  if (suggestion.fits && suggestion.tier) {
    lines.push(suggestion.why);
    if (opts.queued) {
      lines.push(`Queued ${opts.queued.models} model jobs and ${opts.queued.packs} pack jobs. Nothing is downloaded until ia queue start.`);
    } else if (!opts.refused) {
      lines.push("Nothing queued. Pass --queue to add these jobs.");
    }
  } else {
    lines.push(opts.refused ?? suggestion.why);
  }
  return `${lines.join("\n")}\n`;
}

async function buildSuggestion(opts: SetupOptions): Promise<{
  root: string;
  suggestion: SetupSuggestion;
  plan: PlanFile;
  catalog: Awaited<ReturnType<typeof openCatalog>>;
  packs: Awaited<ReturnType<typeof openPacks>>["packs"];
}> {
  const root = path.resolve(opts.root);
  const config = await loadArmory(root);
  const measured = opts.freeBytes === undefined ? await diskSpace(root) : { path: root, free_bytes: opts.freeBytes, total_bytes: null };
  const reserve = config.budget.reserve_bytes;
  const free = measured.free_bytes;
  const usable = free == null ? null : Math.max(0, free - reserve);
  const cap = opts.budgetBytes ?? config.budget.bytes;
  const budget = usable == null ? cap : Math.min(cap, usable);
  const preset = opts.preset ?? opts.hardware.preset;
  const masters = opts.masters ?? config.masters;
  let held = 0;
  try {
    const inventory = await readJson<InventoryFile>(path.join(root, "inventory.json"));
    held = inventory.totals?.unique_bytes ?? 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const catalog = await openCatalog(root);
  const plan = makePlan(catalog, {
    preset,
    masters,
    sort: config.sort,
    budgetBytes: budget,
    targetRoot: root,
    alreadyHeldBytes: held,
    now: opts.now ?? nowIso(),
  });
  const opened = await openPacks(root);
  const tiers: TierFit[] = [];
  const plans = new Map<PackTier, PackPlanFile>();
  for (const tier of PACK_TIERS) {
    const packPlan = makePackPlan(opened.packs, {
      tier,
      budgetBytes: budget,
      modelSelectedBytes: plan.totals.selected_bytes,
      modelPreset: preset,
      modelPlan: "computed",
      now: opts.now ?? plan.created_at,
    });
    plans.set(tier, packPlan);
    const fits = packPlan.deferred.length === 0 && packPlan.selected.length > 0 && packPlan.totals.combined_bytes + reserve <= (free ?? budget + reserve);
    tiers.push({
      tier,
      label: PACK_TIER_LABEL[tier],
      selected_bytes: packPlan.totals.selected_bytes,
      selected_count: packPlan.selected.length,
      deferred_count: packPlan.deferred.length,
      combined_bytes: packPlan.totals.combined_bytes,
      fits,
    });
  }
  const recommended = [...tiers].reverse().find((tier) => tier.fits)?.tier ?? null;
  const chosen = opts.tier ?? recommended;
  const chosenFit = chosen ? tiers.find((tier) => tier.tier === chosen) ?? null : null;
  const chosenPlan = chosen ? plans.get(chosen) ?? null : null;
  const fits = Boolean(chosenFit?.fits && chosenPlan);
  const packsBytes = chosenPlan?.totals.selected_bytes ?? 0;
  const need = (chosenPlan?.totals.combined_bytes ?? plan.totals.selected_bytes) + reserve;
  const diskText = free == null
    ? "Free space was not measured."
    : `${formatBytes(free)} free, ${formatBytes(reserve)} held back.`;
  let why: string;
  if (!chosen) {
    why = `No knowledge tier fits in ${formatBytes(budget)} after the model plan. ${diskText}`;
  } else if (!fits) {
    const instead = recommended ? ` ${recommended} fits.` : "";
    why = `${chosen} does not fit in ${formatBytes(budget)} (${chosenFit?.deferred_count ?? 0} packs left out).${instead} ${diskText}`;
  } else {
    why = `${preset} and ${chosen} fit: ${formatBytes(need - reserve)} plus ${formatBytes(reserve)} reserve. ${diskText}`;
  }
  const suggestion: SetupSuggestion = {
    schema: "ia.setup/1",
    root,
    hardware: opts.hardware,
    disk: measured,
    reserve_bytes: reserve,
    budget_bytes: budget,
    preset,
    masters,
    model_bytes: plan.totals.selected_bytes,
    model_count: plan.selected.length,
    model_ids: plan.selected.map((item) => item.id),
    recommended_tier: recommended,
    tier: chosen,
    packs_bytes: packsBytes,
    pack_count: chosenPlan?.selected.length ?? 0,
    pack_ids: chosenPlan?.selected.map((item) => item.id) ?? [],
    tiers,
    need_bytes: need,
    fits,
    why,
  };
  return { root, suggestion, plan, catalog, packs: opened.packs };
}

async function openCatalog(root: string) {
  return mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
}
