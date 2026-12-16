import path from "node:path";
import { loadArmory, readLocal, readQueue } from "./armory.js";
import { diffCatalog, mergeCatalog, readCatalog } from "./catalog.js";
import { readJson, writeJson } from "./jsonfile.js";
import { findItem, fitReport, makePlan } from "./plan.js";
import { makePackPlan, openPacks, parsePackTier } from "./packs.js";
import {
  addCatalogJob,
  addFromPlan,
  beginBackgroundQueue,
  dryRun,
  freeBytes,
  liveQueue,
  markQueueStopped,
  pauseQueue,
  persistLiveQueue,
  resumeQueue,
} from "./queue.js";
import { addEndpoint, listEndpoints, removeEndpoint } from "./endpoints.js";
import { listRuns, startRun, stopRuns } from "./run.js";
import { filterInventory, scan } from "./scan.js";
import { exportScript } from "./script.js";
import type { ArmoryConfig, InventoryFile, MastersMode, PlanFile, PresetId, QueueFile, SortMode, VerifyReport } from "./types.js";
import { parseBytes } from "./units.js";
import { parseVerifyOptions, recordBaseline, verifyArmory, verifyVerdict } from "./verify.js";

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
    return { status: 200, body: liveQueue(root) ?? await readQueue(root) };
  }
  if (method === "POST" && pathname === "/api/queue/add") {
    const body = asRecord(payload);
    const catalog = await merged(root);
    if (!body.from_plan && !body.id) return { status: 400, body: { error: "pass id or from_plan" } };
    if (!body.from_plan) {
      const item = findItem(catalog, String(body.id));
      if (!item) return { status: 404, body: { error: `Unknown catalog id ${body.id}` } };
      let added = 0;
      const queue = await editQueue(root, (live) => {
        const before = live.jobs.length;
        addCatalogJob(live, root, item);
        added = live.jobs.length - before;
      });
      return { status: 200, body: { ...queue, added, planned: 1 } };
    }
    const plan = await resolveQueuePlan(root);
    const ids = plan.selected.map((item) => item.id);
    let added = 0;
    const queue = await editQueue(root, (live) => {
      added = addFromPlan(live, root, catalog, ids).length;
    });
    return { status: 200, body: { ...queue, added, planned: ids.length } };
  }
  if (method === "POST" && pathname === "/api/queue/start") {
    const body = asRecord(payload);
    const config = await loadArmory(root);
    const token = Boolean(process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN);
    if (body.dry_run) {
      const queue = liveQueue(root) ?? await readQueue(root);
      return { status: 200, body: dryRun(root, queue, { freeBytes: null, reserveBytes: config.budget.reserve_bytes, hfToken: token }) };
    }
    if (body.confirm !== true) {
      return { status: 400, body: { error: "queue start downloads files. Pass confirm: true." } };
    }
    const active = liveQueue(root);
    if (active) {
      return { status: 200, body: { running: true, already_running: true, queue: active } };
    }
    const queue = await readQueue(root);
    const runnable = queue.jobs.some((job) => job.state === "queued" || job.state === "paused");
    if (!runnable) {
      return { status: 200, body: { running: false, already_running: false, queue } };
    }
    const space = await freeBytes(root);
    const launched = beginBackgroundQueue({
      root,
      queue,
      reserveBytes: config.budget.reserve_bytes,
      hfToken: token,
      freeBytes: space,
    });
    return {
      status: launched.alreadyRunning ? 200 : 202,
      body: { running: true, already_running: launched.alreadyRunning, queue: launched.queue },
    };
  }
  if (method === "POST" && pathname === "/api/queue/pause") {
    const queue = await editQueue(root, (live) => {
      markQueueStopped(root);
      pauseQueue(live);
    });
    return { status: 200, body: queue };
  }
  if (method === "POST" && pathname === "/api/queue/resume") {
    const queue = await editQueue(root, (live) => {
      resumeQueue(live);
    });
    return { status: 200, body: queue };
  }
  if (method === "POST" && pathname === "/api/verify/baseline") {
    const body = (payload ?? {}) as { confirm?: boolean };
    if (body.confirm !== true) {
      return { status: 400, body: { error: "Recording a baseline rewrites manifests/SHA256SUMS. Pass confirm: true." } };
    }
    return { status: 200, body: await recordBaseline(root, parseVerifyOptions(payload)) };
  }
  if ((method === "POST" || method === "GET") && pathname === "/api/verify") {
    if (method === "GET") {
      const last = await readOptional<VerifyReport>(path.join(root, "logs", "verify-last.json"));
      return { status: 200, body: last ? { ...last, verdict: verifyVerdict(last) } : null };
    }
    const report = await verifyArmory(root, parseVerifyOptions(payload));
    return { status: 200, body: report };
  }
  if (method === "GET" && pathname === "/api/runs") {
    return { status: 200, body: await listRuns(root) };
  }
  if (method === "POST" && pathname === "/api/runs/start") {
    const body = asRecord(payload);
    const catalogId = body.catalog_id != null ? String(body.catalog_id).trim() : "";
    if (!catalogId) return { status: 400, body: { error: "pass catalog_id" } };
    const started = await startRun(root, {
      catalogId,
      runtime: body.runtime != null ? String(body.runtime) : undefined,
      alias: body.alias != null ? String(body.alias) : undefined,
      port: body.port != null ? Number(body.port) : undefined,
      file: body.file != null ? String(body.file) : undefined,
      dryRun: body.dry_run === true,
      wait: false,
    });
    if (body.dry_run === true) return { status: 200, body: started };
    const state = "state" in started ? started.state : "starting";
    return { status: state === "running" ? 200 : 202, body: started };
  }
  if (method === "POST" && pathname === "/api/runs/stop") {
    const body = asRecord(payload);
    const id = body.id != null ? String(body.id).trim() : "";
    return { status: 200, body: await stopRuns(root, id || undefined) };
  }
  if (method === "GET" && pathname === "/api/endpoints") {
    return { status: 200, body: await listEndpoints(root) };
  }
  if (method === "POST" && pathname === "/api/endpoints/add") {
    const body = asRecord(payload);
    const name = body.name != null ? String(body.name) : "";
    const url = body.url != null ? String(body.url) : "";
    if (!name || !url) return { status: 400, body: { error: "pass name and url" } };
    const added = await addEndpoint(root, {
      name,
      url,
      model: body.model != null ? String(body.model) : undefined,
      backend: body.backend != null ? String(body.backend) : undefined,
      kind: body.kind != null ? String(body.kind) : undefined,
    });
    return { status: 200, body: { added, ...(await listEndpoints(root)) } };
  }
  if (method === "POST" && pathname === "/api/endpoints/remove") {
    const body = asRecord(payload);
    const name = body.name != null ? String(body.name).trim() : "";
    if (!name) return { status: 400, body: { error: "pass name" } };
    const removed = await removeEndpoint(root, name);
    return { status: 200, body: { removed, ...(await listEndpoints(root)) } };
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
  if (method === "GET" && pathname === "/api/packs") {
    return { status: 200, body: (await openPacks(root)).packs };
  }
  if (method === "GET" && pathname === "/api/packs/plan") {
    const tier = parsePackTier(search.get("tier") ?? "K0");
    const { packs } = await openPacks(root);
    const config = await loadArmory(root);
    const budget = search.get("budget");
    const budgetBytes = budget ? parseBytes(budget) : config.budget.bytes;
    const model = await modelSelectionBytes(root);
    return {
      status: 200,
      body: makePackPlan(packs, {
        tier,
        budgetBytes,
        modelSelectedBytes: model.bytes,
        modelPreset: model.preset,
        modelPlan: model.source,
      }),
    };
  }
  return { status: 404, body: { error: `No route ${method} ${pathname}` } };
}

/** Saved plan.json selection, or the active preset computed in memory when that selection is empty. */
export async function modelSelectionBytes(root: string): Promise<{ bytes: number; source: "saved" | "computed"; preset: PresetId }> {
  const existing = await readOptional<PlanFile>(path.join(root, "plan.json"));
  if (existing && Array.isArray(existing.selected) && existing.selected.length > 0) {
    return { bytes: existing.totals.selected_bytes, source: "saved", preset: existing.preset };
  }
  const plan = await currentPlan(root, false);
  return { bytes: plan.totals.selected_bytes, source: "computed", preset: plan.preset };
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

async function editQueue(root: string, mutate: (queue: QueueFile) => void | Promise<void>): Promise<QueueFile> {
  const live = liveQueue(root);
  if (live) {
    await mutate(live);
    await persistLiveQueue(root);
    return live;
  }
  const queue = await readQueue(root);
  await mutate(queue);
  await writeJson(path.join(root, "queue.json"), queue);
  return queue;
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
