import type { CatalogFile, CatalogItem, InventoryFile, MastersMode, PlanFile, PresetId, SortMode } from "./types.js";
import { PLAN_SCHEMA } from "./types.js";
import { formatBytes } from "./units.js";
import { nowIso } from "./jsonfile.js";

export interface Preset {
  id: PresetId;
  label: string;
  /** Installed GPU or unified memory. Null for the archive preset. */
  ramGb: number | null;
  /** Usable weight ceiling after the OS and KV cache. */
  ceilingGb: number | null;
  /**
   * 128 GB Practical keeps recommended files up to twice installed memory
   * (video models and FP8 MoE weights that need some offload) and still
   * defers anything larger, such as frontier models whose smallest quant
   * is hundreds of gigabytes.
   */
  practical: boolean;
}

export const PRESETS: readonly Preset[] = [
  { id: "12gb", label: "12 GB GPU", ramGb: 12, ceilingGb: 10, practical: false },
  { id: "24gb", label: "24 GB GPU", ramGb: 24, ceilingGb: 22, practical: false },
  { id: "64gb", label: "64 GB unified", ramGb: 64, ceilingGb: 50, practical: false },
  { id: "128gb", label: "128 GB Practical", ramGb: 128, ceilingGb: 112, practical: true },
  { id: "unlimited", label: "Unlimited / Archive", ramGb: null, ceilingGb: null, practical: false },
] as const;

export function presetById(id: string): Preset {
  const found = PRESETS.find((preset) => preset.id === id);
  if (!found) throw new Error(`Unknown preset ${JSON.stringify(id)}. Use one of: ${PRESETS.map((p) => p.id).join(", ")}`);
  return found;
}

export interface Decision {
  state: "selected" | "deferred";
  reason: string;
}

function isT1Master(item: CatalogItem): boolean {
  return item.tier === "T1" && item.role === "master";
}

/**
 * Hardware decision only. Disk budget is applied afterwards so a tight disk
 * never hides the reason a model was already too large to run.
 */
export function decideHardware(item: CatalogItem, preset: Preset, masters: MastersMode): Decision {
  if (item.cloud_proxy) return { state: "deferred", reason: "cloud proxy; no local weights" };
  if (item.kind === "note" || item.source.type === "inventory-note") {
    return { state: "deferred", reason: "inventory note; not a download" };
  }
  if (preset.id === "unlimited") return { state: "selected", reason: "archive preset keeps every downloadable item" };
  if (!item.recommended) return { state: "deferred", reason: "not in the practical selection" };
  if (item.kind !== "model") return { state: "selected", reason: "runtime or source repo" };
  if (preset.ceilingGb != null && item.memory_gb.min <= preset.ceilingGb) {
    return { state: "selected", reason: `fits the ${preset.ceilingGb} GB ceiling` };
  }
  if (isT1Master(item) && masters === "keep") {
    return { state: "selected", reason: "Tier 1 BF16 master kept" };
  }
  if (preset.practical && preset.ramGb != null && item.bytes <= preset.ramGb * 2 * 1_000_000_000) {
    if (isT1Master(item) && masters !== "keep") {
      return { state: "deferred", reason: `Tier 1 BF16 master is above the ${preset.ceilingGb} GB ceiling` };
    }
    return { state: "selected", reason: `within the ${preset.ramGb * 2} GB practical limit` };
  }
  if (isT1Master(item) && masters !== "keep") {
    return { state: "deferred", reason: `Tier 1 BF16 master is above the ${preset.ceilingGb} GB ceiling` };
  }
  return { state: "deferred", reason: sizeReason(item, preset) };
}

function sizeReason(item: CatalogItem, preset: Preset): string {
  const smallest = item.memory_gb.smallest_gb;
  if (smallest != null && preset.ramGb != null && smallest > preset.ramGb) {
    const fileTb = item.bytes / 1e12;
    const quantTb = smallest / 1000;
    if (fileTb >= 1 || quantTb >= 1) {
      return `${fileTb.toFixed(2)} TB; Q4 still ~${quantTb.toFixed(1)} TB, beyond ${preset.ramGb} GB`;
    }
    return `smallest realistic copy is ${smallest} GB, beyond ${preset.ramGb} GB`;
  }
  return `${formatBytes(item.bytes)} above the ${preset.ceilingGb} GB run ceiling`;
}

export interface PlanInput {
  preset: PresetId;
  budgetBytes: number;
  masters: MastersMode;
  sort?: SortMode;
  targetRoot?: string;
  alreadyHeldBytes?: number;
  now?: string;
}

interface Row {
  item: CatalogItem;
  index: number;
  reason: string;
}

function priority(item: CatalogItem): number {
  if (item.kind !== "model") return 0;
  if (isT1Master(item)) return 1;
  return 2;
}

/** Drop hardware-selected items that do not fit, keeping runtimes and masters first. */
export function applyBudget(rows: Row[], budgetBytes: number): { selected: Row[]; deferred: Row[] } {
  const ordered = [...rows].sort((a, b) => priority(a.item) - priority(b.item) || a.index - b.index);
  const selected: Row[] = [];
  const deferred: Row[] = [];
  let used = 0;
  for (const row of ordered) {
    if (row.item.bytes === 0 || used + row.item.bytes <= budgetBytes) {
      selected.push(row);
      used += row.item.bytes;
    } else {
      deferred.push({ ...row, reason: `over the disk budget (${formatBytes(budgetBytes)})` });
    }
  }
  const byIndex = (a: Row, b: Row) => a.index - b.index;
  selected.sort(byIndex);
  deferred.sort(byIndex);
  return { selected, deferred };
}

export function makePlan(catalog: CatalogFile, input: PlanInput): PlanFile {
  const preset = presetById(input.preset);
  const masters = input.masters;
  const sort = input.sort ?? "default";
  const hardwareSelected: Row[] = [];
  const hardwareDeferred: Row[] = [];
  catalog.items.forEach((item, index) => {
    const decision = decideHardware(item, preset, masters);
    const row = { item, index, reason: decision.reason };
    if (decision.state === "selected") hardwareSelected.push(row);
    else hardwareDeferred.push(row);
  });
  const budgeted = applyBudget(hardwareSelected, input.budgetBytes);
  const deferred = [...hardwareDeferred, ...budgeted.deferred];
  const selected = budgeted.selected;

  const preset_totals = {} as Record<PresetId, number>;
  for (const candidate of PRESETS) {
    const picked: Row[] = [];
    catalog.items.forEach((item, index) => {
      const decision = decideHardware(item, candidate, masters);
      if (decision.state === "selected") picked.push({ item, index, reason: decision.reason });
    });
    preset_totals[candidate.id] = applyBudget(picked, input.budgetBytes).selected.reduce((sum, row) => sum + row.item.bytes, 0);
  }

  const orderedSelected = sortRows(selected, sort);
  const orderedDeferred = sortRows(deferred, sort);

  return {
    schema: PLAN_SCHEMA,
    preset: preset.id,
    budget_bytes: input.budgetBytes,
    masters,
    sort,
    target_root: input.targetRoot ?? "",
    selected: orderedSelected.map((row) => ({ id: row.item.id, reason: row.reason })),
    deferred: orderedDeferred.map((row) => ({ id: row.item.id, reason: row.reason })),
    totals: {
      selected_bytes: selected.reduce((sum, row) => sum + row.item.bytes, 0),
      deferred_bytes: deferred.reduce((sum, row) => sum + row.item.bytes, 0),
      already_held_bytes: input.alreadyHeldBytes ?? 0,
    },
    preset_totals,
    created_at: input.now ?? nowIso(),
  };
}

function sortRows(rows: Row[], sort: SortMode): Row[] {
  const copy = [...rows];
  if (sort === "largest") copy.sort((a, b) => b.item.bytes - a.item.bytes || a.index - b.index);
  else if (sort === "smallest") copy.sort((a, b) => a.item.bytes - b.item.bytes || a.index - b.index);
  else copy.sort((a, b) => a.index - b.index);
  return copy;
}

export function ceilingForGb(gb: number): number {
  const known = PRESETS.find((preset) => preset.ramGb === gb);
  if (known?.ceilingGb != null) return known.ceilingGb;
  return Math.round(gb * 0.85);
}

export interface FitReport {
  gb: number;
  ceiling_gb: number;
  held: Array<{ id: string; name: string; bytes: number | null; store: string }>;
  catalog: Array<{ id: string; name: string; bytes: number; memory_gb: number; kind: string }>;
}

/** Which held files and catalog items run in `gb` of memory. Cloud proxies are excluded. */
export function fitReport(catalog: CatalogFile, inventory: InventoryFile | null, gb: number): FitReport {
  const ceiling = ceilingForGb(gb);
  const held = (inventory?.entries ?? [])
    .filter((entry) => entry.readable && entry.bytes_on_disk != null && !entry.flags.includes("cloud-proxy"))
    .filter((entry) => (entry.bytes_on_disk ?? 0) <= ceiling * 1e9)
    .map((entry) => ({ id: entry.id, name: entry.name, bytes: entry.bytes_on_disk, store: entry.store }));
  const catalogHits = catalog.items
    .filter((item) => item.kind !== "note" && !item.cloud_proxy && item.memory_gb.min <= ceiling)
    .map((item) => ({
      id: item.id,
      name: item.name,
      bytes: item.bytes,
      memory_gb: item.memory_gb.min,
      kind: item.kind,
    }));
  return { gb, ceiling_gb: ceiling, held, catalog: catalogHits };
}

export function findItem(catalog: CatalogFile, id: string): CatalogItem | undefined {
  return catalog.items.find((item) => item.id === id);
}
