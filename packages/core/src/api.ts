import path from "node:path";
import { loadArmory, readLocal, readQueue } from "./armory.js";
import { diffCatalog, mergeCatalog, readCatalog } from "./catalog.js";
import { readJson, writeJson } from "./jsonfile.js";
import { findItem, fitReport, makePlan } from "./plan.js";
import { addCatalogJob, addFromPlan, dryRun, freeBytes, pauseQueue, resumeQueue, startQueue } from "./queue.js";
import { filterInventory, scan } from "./scan.js";
import { exportScript } from "./script.js";
import type { ArmoryConfig, InventoryFile, MastersMode, PlanFile, PresetId, SortMode } from "./types.js";
import { parseBytes } from "./units.js";
import { verifyArmory } from "./verify.js";

export interface ApiResult {
  status: number;
  body: unknown;
}

export async function handleApi(root: string, method: string, pathname: string, search: URLSearchParams, payload: unknown): Promise<ApiResult> {
  try {
    return await dispatch(root, method.toUpperCase(), pathname, search, payload);
  } catch (error) {
    return { status: 400, body: { error: error instanceof Error ? error.message : String(error) } };
  }
}

async function dispatch(root: string, method: string, pathname: string, search: URLSearchParams, payload: unknown): Promise<ApiResult> {
  if (method === "GET" && pathname === "/api/health") {
    return { status: 200, body: { ok: true, name: "Intelligence Armory", version: "1.0.0" } };
  }
  if (method === "GET" && pathname === "/api/armory") {
    return { status: 200, body: await loadArmory(root) };
  }
  if (method === "GET" && pathname === "/api/catalog") {
    return { status: 200, body: await merged(root) };
  }
  if (method === "GET" && pathname === "/api/inventory") {
    const inventory = await readOptional<InventoryFile>(path.join(root, "inventory.json"));
    if (!inventory) return { status: 200, body: null };
    return {
      status: 200,
      body: filterInventory(inventory, {
        flag: search.get("flag") ?? undefined,
        unreadable: search.get("unreadable") === "1",
      }),
    };
  }
  if (method === "POST" && pathname === "/api/scan") {
    const config = await loadArmory(root);
    const inventory = await scan({ roots: config.roots.scan });
    await writeJson(path.join(root, "inventory.json"), inventory);
    return { status: 200, body: inventory };
  }
  if (method === "GET" && pathname === "/api/plan") {
    const plan = await currentPlan(root, false);
    return { status: 200, body: { ...plan, free_bytes: await freeBytes(root) } };
  }
  if (method === "POST" && pathname === "/api/plan") {
    const body = asRecord(payload);
    const plan = await currentPlan(root, true, body);
    return { status: 200, body: { ...plan, free_bytes: await freeBytes(root) } };
  }
  if (method === "GET" && pathname === "/api/fit") {
    const gb = Number(search.get("gb") ?? "12");
    const catalog = await merged(root);
    const inventory = await readOptional<InventoryFile>(path.join(root, "inventory.json"));
    return { status: 200, body: fitReport(catalog, inventory, gb) };
  }
  if (method === "GET" && pathname === "/api/queue") {
    return { status: 200, body: await readQueue(root) };
  }
  if (method === "POST" && pathname === "/api/queue/add") {
    const body = asRecord(payload);
    const queue = await readQueue(root);
    const catalog = await merged(root);
    let added = 0;
    let planned = 0;
    if (body.from_plan) {
      const plan = await resolveQueuePlan(root);
      const ids = plan.selected.map((item) => item.id);
      added = addFromPlan(queue, root, catalog, ids).length;
      planned = ids.length;
    } else if (body.id) {
      const item = findItem(catalog, String(body.id));
      if (!item) return { status: 404, body: { error: `Unknown catalog id ${body.id}` } };
      addCatalogJob(queue, root, item);
      added = 1;
      planned = 1;
    } else {
      return { status: 400, body: { error: "pass id or from_plan" } };
    }
    await writeJson(path.join(root, "queue.json"), queue);
    return { status: 200, body: { ...queue, added, planned } };
  }
  if (method === "POST" && pathname === "/api/queue/start") {
    const body = asRecord(payload);
    const config = await loadArmory(root);
    const queue = await readQueue(root);
    if (body.dry_run) {
      const token = Boolean(process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN);
      return { status: 200, body: dryRun(root, queue, { freeBytes: null, reserveBytes: config.budget.reserve_bytes, hfToken: token }) };
    }
    if (body.confirm !== true) {
      return { status: 400, body: { error: "queue start downloads files. Pass confirm: true." } };
    }
    const token = Boolean(process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN);
    const result = await startQueue({ root, queue, reserveBytes: config.budget.reserve_bytes, hfToken: token });
    await writeJson(path.join(root, "queue.json"), queue);
    return { status: 200, body: { result, queue } };
  }
  if (method === "POST" && pathname === "/api/queue/pause") {
    const queue = await readQueue(root);
    pauseQueue(queue);
    await writeJson(path.join(root, "queue.json"), queue);
    return { status: 200, body: queue };
  }
  if (method === "POST" && pathname === "/api/queue/resume") {
    const queue = await readQueue(root);
    resumeQueue(queue);
    await writeJson(path.join(root, "queue.json"), queue);
    return { status: 200, body: queue };
  }
  if (method === "POST" && pathname === "/api/verify" || (method === "GET" && pathname === "/api/verify")) {
    if (method === "GET") {
      const last = await readOptional(path.join(root, "logs", "verify-last.json"));
      return { status: 200, body: last };
    }
    const report = await verifyArmory(root);
    return { status: 200, body: report };
  }
  if (method === "GET" && pathname === "/api/script") {
    const shell = search.get("shell") === "pwsh" ? "pwsh" : "bash";
    const catalog = await merged(root);
    const plan = await currentPlan(root, false);
    return { status: 200, body: { shell, script: exportScript(catalog, plan, shell) } };
  }
  if (method === "GET" && pathname === "/api/catalog/diff") {
    const catalog = await merged(root);
    return { status: 200, body: diffCatalog(catalog, catalog) };
  }
  return { status: 404, body: { error: `No route ${method} ${pathname}` } };
}


async function merged(root: string) {
  const base = await readCatalog(path.join(root, "catalog.json"));
  const local = await readLocal(root);
  return mergeCatalog(base, local);
}

/**
 * Plan to queue. `ia init` writes `plan.json` with `selected: []` and never
 * fills it in; `GET /api/plan` only computes that selection in memory.
 * When the file is missing or still empty, compute the active preset and
 * store it so the queue matches what the planner shows.
 */
export async function resolveQueuePlan(root: string): Promise<PlanFile> {
  const existing = await readOptional<PlanFile>(path.join(root, "plan.json"));
  if (existing && Array.isArray(existing.selected) && existing.selected.length > 0) return existing;
  return currentPlan(root, true);
}

async function currentPlan(root: string, write: boolean, patch: Record<string, unknown> = {}): Promise<PlanFile> {
  const config = await loadArmory(root);
  const existing = await readOptional<PlanFile>(path.join(root, "plan.json"));
  const preset = (patch.preset as PresetId) || existing?.preset || config.hardware.preset;
  const masters = ((patch.masters as MastersMode) || existing?.masters || config.masters) as MastersMode;
  const sort = ((patch.sort as SortMode) || existing?.sort || config.sort) as SortMode;
  const budgetBytes = patch.budget != null ? parseBytes(String(patch.budget)) : (existing?.budget_bytes ?? config.budget.bytes);
  const inventory = await readOptional<InventoryFile>(path.join(root, "inventory.json"));
  const plan = makePlan(await merged(root), {
    preset,
    masters,
    sort,
    budgetBytes,
    targetRoot: root,
    alreadyHeldBytes: inventory?.totals.unique_bytes ?? 0,
  });
  if (write) {
    await writeJson(path.join(root, "plan.json"), plan);
    config.hardware.preset = preset;
    config.masters = masters;
    config.sort = sort;
    config.budget.bytes = budgetBytes;
    await writeJson(path.join(root, "armory.json"), config);
  }
  return plan;
}

async function readOptional<T>(file: string): Promise<T | null> {
  try {
    return await readJson<T>(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function asRecord(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return {};
  return payload as Record<string, unknown>;
}

export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

export function authorize(config: ArmoryConfig, host: string, header: string | undefined): string | null {
  if (isLoopback(host)) return null;
  if (!config.server.token) return "a token is required when binding beyond localhost";
  const expected = `Bearer ${config.server.token}`;
  if (header !== expected) return "missing or wrong bearer token";
  return null;
}
