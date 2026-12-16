import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  buildLicenseReport,
  checkCatalog,
  checkPacks,
  FRESHNESS_CATALOG_FILE,
  FRESHNESS_PACKS_FILE,
  formatFreshness,
  formatLicenseReport,
  loadArmory,
  makePackPlan,
  makePlan,
  measurePackHoldings,
  mergeCatalog,
  modelSelectionBytes,
  openPacks,
  parseBytes,
  parsePackTier,
  queueFreshnessUpdates,
  readCatalog,
  readLocal,
  readQueue,
  readUsbRecipe,
  subjectFromCatalog,
  subjectFromPack,
  writeJson,
  writeLicenseFiles,
  type CatalogItem,
  type FreshnessReport,
  type InventoryFile,
  type LicenseReport,
  type LicenseSubject,
  type MastersMode,
  type PackItem,
  type PlanFile,
  type PresetId,
  type SortMode,
} from "@ia/core";
import { flagString } from "./args.js";

export async function runLicenses(root: string, flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const scope = licenseScope(flags);
  const subjects = await subjectsFor(root, scope, flags);
  const label = scopeLabel(scope, flags);
  const report = buildLicenseReport(subjects, label);
  const wrote = flags.write === true ? await writeLicenseFiles(root, report) : [];
  const text = formatLicenseReport(report) + (wrote.length ? `Wrote ${wrote.join(" and ")} in ${root}\n` : "");
  emit(json, wrote.length ? { ...report, wrote } : report, text);
}

export async function runPacksOutdated(root: string, flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const opened = await openPacks(root);
  const report = await checkPacks(opened.packs.items);
  const kept = await saveFreshness(root, FRESHNESS_PACKS_FILE, report);
  const queued = flags.queue === true && report.online
    ? await queueUpdates(root, opened.packs.items, report)
    : [];
  emit(json, { ...report, wrote: kept, queued: queued.map((job) => ({ id: job.id, target: job.target, url: job.url ?? null })) }, freshnessText(report, kept, queued.length));
}

export async function runOutdated(root: string, flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const items = flags.all === true ? catalog.items : await catalogSelection(root, catalog.items);
  const report = await checkCatalog(items);
  const kept = await saveFreshness(root, FRESHNESS_CATALOG_FILE, report);
  const lines = [freshnessText(report, kept, 0).trimEnd()];
  if (flags.queue === true) lines.push("Model and runtime updates are not queued. The catalog pin stays until you change it.");
  emit(json, { ...report, wrote: kept, queued: [] }, `${lines.join("\n")}\n`);
}

type Scope = "armory" | "plan" | "usb" | "all";

function licenseScope(flags: Record<string, string | boolean>): Scope {
  const chosen = [flags.all === true, flags.usb === true, Boolean(flagString(flags, "tier") || flags["from-plan"] === true)].filter(Boolean);
  if (chosen.length > 1) throw new Error("Choose one of --all, --usb, or --tier/--from-plan");
  if (flags.all === true) return "all";
  if (flags.usb === true) return "usb";
  if (flagString(flags, "tier") || flags["from-plan"] === true) return "plan";
  return "armory";
}

function scopeLabel(scope: Scope, flags: Record<string, string | boolean>): string {
  if (scope === "all") return "full catalog";
  if (scope === "usb") return "usb recipe";
  if (scope === "plan") {
    const tier = flagString(flags, "tier");
    return tier ? `planned ${tier}` : "saved model plan";
  }
  return "armory";
}

async function subjectsFor(root: string, scope: Scope, flags: Record<string, string | boolean>): Promise<LicenseSubject[]> {
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const opened = await openPacks(root);
  if (scope === "all") {
    return [...opened.packs.items.map(subjectFromPack), ...catalog.items.map(subjectFromCatalog)];
  }
  if (scope === "usb") {
    const recipe = await readUsbRecipe(root);
    const subjects: LicenseSubject[] = [];
    for (const model of recipe.models) {
      const item = catalog.items.find((row) => row.id === model.id);
      if (item) subjects.push(subjectFromCatalog(item));
      else subjects.push(unknownSubject("model", model.id, model.name, model.bytes));
    }
    for (const pack of recipe.packs) {
      const item = opened.packs.items.find((row) => row.id === pack.id);
      if (item) subjects.push(subjectFromPack(item));
      else subjects.push(unknownSubject("pack", pack.id, pack.name, pack.bytes));
    }
    return subjects;
  }
  if (scope === "plan") {
    const subjects: LicenseSubject[] = [];
    const tier = flagString(flags, "tier");
    if (tier) {
      const plan = await plannedPacks(root, opened.packs.items, tier, flags);
      const ids = new Set(plan);
      subjects.push(...opened.packs.items.filter((item) => ids.has(item.id)).map(subjectFromPack));
    }
    if (tier || flags["from-plan"] === true) {
      const models = await modelPlanItems(root, catalog.items, flags["from-plan"] === true);
      subjects.push(...models.map(subjectFromCatalog));
    }
    return subjects;
  }
  const queue = await readQueue(root);
  const held = await measurePackHoldings(root, opened.packs.items, queue.jobs);
  const heldIds = new Set(held.filter((item) => item.status === "present" || item.status === "partial").map((item) => item.id));
  const subjects = opened.packs.items.filter((item) => heldIds.has(item.id)).map(subjectFromPack);
  try {
    const inventory = JSON.parse(await readFile(path.join(root, "inventory.json"), "utf8")) as InventoryFile;
    const ids = new Set(inventory.entries.map((entry) => entry.catalog_id).filter((id): id is string => Boolean(id)));
    subjects.push(...catalog.items.filter((item) => ids.has(item.id)).map(subjectFromCatalog));
  } catch {
    // No scan yet. The report is the packs on disk.
  }
  return subjects;
}

async function plannedPacks(root: string, items: PackItem[], tier: string, flags: Record<string, string | boolean>): Promise<string[]> {
  const config = await loadArmory(root);
  const budget = flagString(flags, "budget");
  const model = await modelSelectionBytes(root);
  const plan = makePackPlan({ schema: "ia.packs/1", version: "armory", items }, {
    tier: parsePackTier(tier),
    budgetBytes: budget ? parseBytes(budget) : config.budget.bytes,
    modelSelectedBytes: model.bytes,
    modelPreset: model.preset,
    modelPlan: model.source,
  });
  return plan.selected.map((row) => row.id);
}

async function modelPlanItems(root: string, items: CatalogItem[], required: boolean): Promise<CatalogItem[]> {
  let plan: PlanFile | null = null;
  try {
    plan = JSON.parse(await readFile(path.join(root, "plan.json"), "utf8")) as PlanFile;
  } catch {
    plan = null;
  }
  if (!plan || !Array.isArray(plan.selected) || plan.selected.length === 0) {
    if (required) throw new Error("No saved plan. Run ia plan first, or pass --tier.");
    plan = await computedPlan(root);
  }
  const ids = new Set(plan.selected.map((row) => row.id));
  return items.filter((item) => ids.has(item.id));
}

async function catalogSelection(root: string, items: CatalogItem[]): Promise<CatalogItem[]> {
  const runtimes = items.filter((item) => item.kind === "runtime" || item.kind === "repo");
  let models: CatalogItem[] = [];
  try {
    models = await modelPlanItems(root, items, false);
  } catch {
    models = [];
  }
  const ids = new Set<string>();
  return [...models, ...runtimes].filter((item) => (ids.has(item.id) ? false : (ids.add(item.id), true)));
}

async function computedPlan(root: string): Promise<PlanFile> {
  const config = await loadArmory(root);
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  let held = 0;
  try {
    const inventory = JSON.parse(await readFile(path.join(root, "inventory.json"), "utf8")) as InventoryFile;
    held = inventory.totals.unique_bytes;
  } catch {
    held = 0;
  }
  return makePlan(catalog, {
    preset: config.hardware.preset as PresetId,
    masters: config.masters as MastersMode,
    sort: config.sort as SortMode,
    budgetBytes: config.budget.bytes,
    targetRoot: root,
    alreadyHeldBytes: held,
  });
}

async function queueUpdates(root: string, items: PackItem[], report: FreshnessReport) {
  const queue = await readQueue(root);
  const added = queueFreshnessUpdates(queue, root, items, report);
  if (added.length) await writeJson(path.join(root, "queue.json"), queue);
  return added;
}

async function saveFreshness(root: string, relative: string, report: FreshnessReport): Promise<boolean> {
  const dest = path.join(root, relative);
  if (!report.online) {
    try {
      const previous = JSON.parse(await readFile(dest, "utf8")) as FreshnessReport;
      if (previous.online) return false;
    } catch {
      // No earlier online report.
    }
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await writeJson(dest, report);
  return true;
}

function freshnessText(report: FreshnessReport, wrote: boolean, queued: number): string {
  const lines = [formatFreshness(report).trimEnd()];
  if (!wrote && !report.online) lines.push("Kept the previous upstream check.");
  if (queued) lines.push(`Queued ${queued} ${queued === 1 ? "update" : "updates"}. The previous files stay. ia queue start downloads them.`);
  else if (report.online && report.outdated > 0 && report.source === "packs") lines.push("Nothing was queued. Pass --queue to add the new snapshots.");
  return `${lines.join("\n")}\n`;
}

function unknownSubject(kind: "model" | "pack", id: string, name: string, bytes: number): LicenseSubject {
  return { kind, id, name, license_id: "unknown", review: true, attribution: "", bytes, source_url: "", snapshot: null };
}

function emit(json: boolean, value: unknown, text: string): void {
  if (json) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  else process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}
