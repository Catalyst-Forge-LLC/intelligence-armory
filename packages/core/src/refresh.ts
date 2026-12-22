import { access } from "node:fs/promises";
import path from "node:path";
import { readQueue } from "./armory.js";
import { checkPacks, FRESHNESS_PACKS_FILE, queueFreshnessUpdates, type Fetcher, type FreshnessReport } from "./freshness.js";
import { nowIso, readJson, writeJson } from "./jsonfile.js";
import { packedAt, startKitQueue } from "./kit.js";
import { measurePackHoldings, packRelativeDir } from "./packs.js";
import { isQueueRunning, liveQueue, persistLiveQueue } from "./queue.js";
import { openPacksWithRegions } from "./regions.js";
import type { PackItem } from "./types.js";

/** Half a year. Most of the library is republished once or twice a year. */
export const REFRESH_AFTER_DAYS = 180;

export interface RefreshUpdate {
  id: string;
  name: string;
  /** Null when the publisher did not say. */
  bytes: number | null;
  have: string | null;
  newer: string | null;
}

export interface RefreshStatus {
  /** When a file was last added. Null while the armory is empty. */
  packed_at: string | null;
  checked_at: string | null;
  age_days: number | null;
  /** Time to look for newer copies. Worked out from dates here, with nothing sent anywhere. */
  due: boolean;
  updates: RefreshUpdate[];
}

function daysSince(value: string | null, now: string): number | null {
  if (!value) return null;
  const days = Math.floor((Date.parse(now) - Date.parse(value)) / 86_400_000);
  return Number.isFinite(days) ? Math.max(0, days) : null;
}

async function savedReport(root: string): Promise<FreshnessReport | null> {
  try {
    const report = await readJson<FreshnessReport>(path.join(root, FRESHNESS_PACKS_FILE));
    return report.schema === "ia.freshness/1" && report.online && Array.isArray(report.items) ? report : null;
  } catch {
    return null;
  }
}

async function heldPacks(root: string): Promise<PackItem[]> {
  const packs = await openPacksWithRegions(root);
  const queue = liveQueue(root) ?? await readQueue(root);
  const held = new Set((await measurePackHoldings(root, packs.items, queue.jobs)).filter((row) => row.status === "present").map((row) => row.id));
  return packs.items.filter((item) => held.has(item.id));
}

/** Newer files that are not already in the folder beside the copy they replace. */
async function pendingUpdates(root: string, items: readonly PackItem[], report: FreshnessReport | null): Promise<RefreshUpdate[]> {
  const out: RefreshUpdate[] = [];
  for (const hit of report?.items ?? []) {
    const item = items.find((row) => row.id === hit.id);
    if (!item || hit.status !== "outdated" || hit.updates.length === 0) continue;
    const missing = [];
    for (const update of hit.updates) {
      try {
        await access(path.join(root, ...packRelativeDir(item).split("/"), update.name));
      } catch {
        missing.push(update);
      }
    }
    if (missing.length === 0) continue;
    const sizes = missing.map((update) => update.bytes);
    out.push({
      id: item.id,
      name: item.name,
      bytes: sizes.some((size) => size == null) ? null : sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0),
      have: item.snapshot,
      newer: hit.upstream,
    });
  }
  return out;
}

export async function refreshStatus(root: string, now = nowIso()): Promise<RefreshStatus> {
  const packed = await packedAt(root);
  const report = await savedReport(root);
  const age = daysSince(packed, now);
  const sinceCheck = daysSince(report?.checked_at ?? null, now);
  return {
    packed_at: packed,
    checked_at: report?.checked_at ?? null,
    age_days: age,
    due: age !== null && Math.min(age, sinceCheck ?? Infinity) >= REFRESH_AFTER_DAYS,
    updates: report ? await pendingUpdates(root, await heldPacks(root), report) : [],
  };
}

/** Ask the publishers about the books and maps on this drive. The person pressed the button. */
export async function checkRefresh(root: string, opts: { fetch?: Fetcher; now?: string } = {}): Promise<RefreshStatus> {
  const items = await heldPacks(root);
  if (items.length === 0) return refreshStatus(root, opts.now);
  const report = await checkPacks(items, opts);
  if (!report.online) throw new Error("There’s no connection, so newer copies couldn’t be checked. What you have still works.");
  await writeJson(path.join(root, FRESHNESS_PACKS_FILE), report);
  return refreshStatus(root, opts.now);
}

/** Queue the newer copies beside the old ones and start. The old files stay. */
export async function applyRefresh(root: string, opts: { hold?: boolean } = {}): Promise<{ added: number }> {
  const report = await savedReport(root);
  if (!report) throw new Error("Check for newer copies first.");
  const queue = liveQueue(root) ?? await readQueue(root);
  const added = queueFreshnessUpdates(queue, root, await heldPacks(root), report).length;
  if (isQueueRunning(root)) await persistLiveQueue(root);
  else await writeJson(path.join(root, "queue.json"), queue);
  if (added > 0 && !opts.hold) await startKitQueue(root);
  return { added };
}
