import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadArmory, readLocal, readQueue } from "./armory.js";
import { diffCatalog, mergeCatalog, readCatalog } from "./catalog.js";
import { readJson, writeJson } from "./jsonfile.js";
import { findItem, fitReport, makePlan } from "./plan.js";
import { FRESHNESS_PACKS_FILE, type FreshnessHit, type FreshnessReport } from "./freshness.js";
import { licenseWarnings } from "./licenses.js";
import { addPackJobs, findPack, makePackPlan, measurePackHoldings, openPacks, PACK_TIERS, packDownloadFiles, parsePackTier, selectPacks } from "./packs.js";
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
import type { ArmoryConfig, InventoryFile, MastersMode, PackItem, PackPlanFile, PackTier, PackVerify, PlanFile, PresetId, QueueFile, QueueJob, SortMode, VerifyReport } from "./types.js";
import { listMaps, mapExtractPlan, searchMaps } from "./maps.js";
import { addMapRegion, listMapRegions, openPacksWithRegions, removeMapRegion, searchGeofabrikRegions } from "./regions.js";
import { parseUsbRecipe, planUsb } from "./usb.js";
import { cancelUsbJob, canBuildStick, confirmUsbWrite, listRemovableDrives, startUsbJob, usbJob, usbReadiness } from "./usb-host.js";
import { planBag, writeBag } from "./bag.js";
import { checkCatalog, checkPacks } from "./freshness.js";
import { buildLicenseReport, subjectFromCatalog, subjectsForRecipe } from "./licenses.js";
import { KIWIX_CATALOG_ID, listKiwix, planKiwix, startKiwix, stopKiwix } from "./kiwix.js";
import { buildSemanticIndex, semanticIndexStatus } from "./semantic-index.js";
import { searchPacks } from "./search.js";
import { checkFile, importPackFiles } from "./adopt.js";
import { formatBytes, parseBytes } from "./units.js";
import { askStatus, openBook } from "./ask.js";
import { armoryFolder, listDrives } from "./drives.js";
import { kitProgress, parseNeeds, planKit, startKit, startKitQueue, thisComputer, type KitOptions } from "./kit.js";
import { deleteAllChats, deleteChat, listChats, openChat, renameChat, saveChat } from "./chats.js";
import { APP_VERSION } from "./version.js";
import { cancelCarry, carryJob, planCarry, startCarry } from "./carry.js";
import { applyRefresh, checkRefresh, refreshStatus } from "./refresh.js";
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
    return { status: 200, body: { ok: true, name: "Intelligence Armory", version: APP_VERSION } };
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
    return { status: 200, body: await openPacksWithRegions(root) };
  }
  if ((method === "GET" || method === "POST") && pathname === "/api/packs/plan") {
    return packPlanResult(root, search, method === "POST" ? asRecord(payload) : {});
  }
  if (method === "GET" && pathname === "/api/packs/held") {
    const packs = await openPacksWithRegions(root);
    const queue = liveQueue(root) ?? await readQueue(root);
    const measured = await measurePackHoldings(root, packs.items, queue.jobs);
    const verified = await lastPackVerify(root);
    const freshness = await lastFreshness(root);
    const freshRows = new Map((freshness?.online ? freshness.items : []).map((row) => [row.id, row]));
    const items = measured.map((item) => ({
      ...item,
      status: item.status as string,
      verify: verifyView(verified.get(item.id)),
      limits: licenseWarnings(item.license.id),
      freshness: freshnessView(freshRows.get(item.id)),
    }));
    const seen = new Set(items.map((item) => item.id));
    for (const row of verified.values()) {
      if (seen.has(row.id)) continue;
      const catalog = packs.items.find((item) => item.id === row.id);
      if (!catalog) continue;
      items.push({
        id: catalog.id,
        name: catalog.name,
        tier: catalog.tier,
        kind: catalog.kind,
        bytes: catalog.bytes,
        bytes_on_disk: row.bytes,
        status: "missing",
        license: catalog.license,
        snapshot: catalog.snapshot,
        targets: [row.path],
        verify: verifyView(row),
        limits: licenseWarnings(catalog.license.id),
        freshness: freshnessView(freshRows.get(catalog.id)),
      });
    }
    const bytes = items.reduce((sum, item) => sum + item.bytes_on_disk, 0);
    return {
      status: 200,
      body: {
        items,
        totals: {
          bytes_on_disk: bytes,
          count: items.length,
          present: items.filter((item) => item.status === "present").length,
          partial: items.filter((item) => item.status === "partial").length,
        },
        freshness: freshness
          ? { checked_at: freshness.checked_at, online: freshness.online, offline_reason: freshness.offline_reason }
          : null,
      },
    };
  }
  if (method === "POST" && pathname === "/api/packs/queue") {
    return queuePacks(root, asRecord(payload));
  }
  if (method === "GET" && pathname === "/api/maps") {
    return { status: 200, body: await listMaps(root) };
  }
  if (method === "GET" && pathname === "/api/maps/search") {
    const limit = Number(search.get("limit") ?? "8");
    return { status: 200, body: await searchMaps(root, search.get("q") ?? "", limit) };
  }
  if (method === "GET" && pathname === "/api/maps/regions") {
    return { status: 200, body: await listMapRegions(root) };
  }
  if (method === "GET" && pathname === "/api/maps/regions/search") {
    const limit = Number(search.get("limit") ?? "12");
    const regions = await searchGeofabrikRegions(search.get("q") ?? "", limit);
    return { status: 200, body: { regions } };
  }
  if (method === "POST" && pathname === "/api/maps/regions/add") {
    const id = asRecord(payload).id;
    if (typeof id !== "string" || !id.trim()) return { status: 400, body: { error: "pass id" } };
    const region = await addMapRegion(root, id);
    return { status: 200, body: { region, ...(await listMapRegions(root)) } };
  }
  if (method === "GET" && pathname === "/api/usb/ready") {
    return { status: 200, body: await usbReadiness() };
  }
  if (pathname === "/api/usb/build" && method === "POST") {
    const body = asRecord(payload);
    return { status: 200, body: startUsbJob(root, { update: body.update === true, replan: body.replan === true }) };
  }
  if (pathname === "/api/usb/build" && method === "GET") {
    return { status: 200, body: usbJob() ?? { status: "idle", log: "", error: null } };
  }
  if (pathname === "/api/usb/build/cancel" && method === "POST") {
    return { status: 200, body: cancelUsbJob() ?? { status: "idle", log: "", error: null } };
  }
  if (method === "GET" && pathname === "/api/usb/drives") {
    return { status: 200, body: { drives: await listRemovableDrives() } };
  }
  if (method === "POST" && pathname === "/api/usb/write") {
    const body = asRecord(payload);
    const device = typeof body.device === "string" ? body.device : "";
    const typed = typeof body.typed === "string" ? body.typed : "";
    const result = await confirmUsbWrite(root, device, typed);
    return { status: result.ok ? 200 : 400, body: result };
  }
  if ((method === "GET" || method === "POST") && pathname === "/api/usb/plan") {
    if (method === "GET") {
      try {
        return { status: 200, body: parseUsbRecipe(JSON.parse(await readFile(path.join(root, "usb-recipe.json"), "utf8"))) };
      } catch {
        return { status: 200, body: { recipe: null } };
      }
    }
    return { status: 200, body: await planUsbRequest(root, asRecord(payload)) };
  }
  if (method === "POST" && pathname === "/api/search") {
    const query = asRecord(payload).q;
    if (typeof query !== "string" || !query.trim()) return { status: 400, body: { error: "pass q" } };
    const limit = Number(asRecord(payload).limit ?? 8);
    return {
      status: 200,
      body: await searchPacks(root, { query: query.trim(), limit, start: false, semantic: false }),
    };
  }
  if (method === "POST" && pathname === "/api/check") {
    const file = asRecord(payload).path;
    if (typeof file !== "string" || !file.trim()) return { status: 400, body: { error: "pass path" } };
    return { status: 200, body: await checkFile(file, { root, hash: true }) };
  }
  if (method === "POST" && pathname === "/api/packs/import") {
    const file = asRecord(payload).path;
    if (typeof file !== "string" || !file.trim()) return { status: 400, body: { error: "pass path" } };
    return { status: 200, body: await importPackFiles(root, file) };
  }
  if (method === "POST" && pathname === "/api/maps/regions/remove") {
    const id = asRecord(payload).id;
    if (typeof id !== "string" || !id.trim()) return { status: 400, body: { error: "pass id" } };
    const removed = await removeMapRegion(root, id);
    return { status: 200, body: { removed, ...(await listMapRegions(root)) } };
  }
  if (method === "POST" && pathname === "/api/bag/plan") {
    return { status: 200, body: await bagPlan(root, asRecord(payload)) };
  }
  if (method === "POST" && pathname === "/api/bag/write") {
    return { status: 200, body: await bagWrite(root, asRecord(payload)) };
  }
  if (method === "POST" && pathname === "/api/outdated") {
    const body = asRecord(payload);
    const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
    const packs = (await openPacks(root)).packs;
    if (body.confirm !== true) {
      return { status: 200, body: { catalog: null, packs: null, detail: "Press Check to ask the publishers. The pins stay until you change them." } };
    }
    const catalogReport = await checkCatalog(body.all === true ? catalog.items : catalog.items.slice(0, 8));
    const packReport = await checkPacks(packs.items.slice(0, 8));
    return { status: 200, body: { catalog: catalogReport, packs: packReport } };
  }
  if (method === "POST" && pathname === "/api/licenses") {
    const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
    const packs = await openPacksWithRegions(root, "K0");
    let subjects;
    let scope = "the first models in the catalog";
    try {
      const recipe = parseUsbRecipe(JSON.parse(await readFile(path.join(root, "usb-recipe.json"), "utf8")));
      subjects = subjectsForRecipe(catalog, packs, recipe);
      scope = "this stick";
    } catch {
      subjects = catalog.items.filter((item) => item.kind === "model").slice(0, 8).map(subjectFromCatalog);
    }
    return { status: 200, body: buildLicenseReport(subjects, subjects.length ? scope : "an empty catalog") };
  }
  if (method === "POST" && pathname === "/api/maps/extract") {
    const id = asRecord(payload).id;
    if (typeof id !== "string" || !id.trim()) return { status: 400, body: { error: "pass id" } };
    const { packs } = await openPacks(root);
    const item = findPack(packs, id);
    if (!item) return { status: 400, body: { error: `Unknown pack id ${id}` } };
    const plan = mapExtractPlan(root, item);
    return { status: 200, body: { argv: plan.argv.map((part) => part === plan.abs ? plan.target : part), target: plan.target } };
  }
  if (method === "GET" && pathname === "/api/index") {
    return { status: 200, body: await semanticIndexStatus(root) };
  }
  if (method === "POST" && pathname === "/api/index/build") {
    const body = asRecord(payload);
    return { status: 200, body: await buildSemanticIndex(root, { dryRun: body.dryRun !== false }) };
  }
  if (method === "GET" && pathname === "/api/kiwix") {
    return { status: 200, body: await listKiwix(root) };
  }
  if (method === "POST" && pathname === "/api/kiwix") {
    const action = asRecord(payload).action;
    if (action === "stop") return { status: 200, body: await stopKiwix(root) };
    if (action === "start") return { status: 200, body: await startKiwix(root) };
    return { status: 200, body: await planKiwix(root) };
  }
  if (method === "GET" && pathname === "/api/ask") {
    return { status: 200, body: await askStatus(root) };
  }
  if (method === "GET" && pathname === "/api/chats") {
    return { status: 200, body: { chats: await listChats(root, search.get("q") ?? "") } };
  }
  if (method === "POST" && pathname.startsWith("/api/chats/")) {
    const body = asRecord(payload);
    const id = typeof body.id === "string" ? body.id : "";
    if (pathname === "/api/chats/open") return { status: 200, body: await openChat(root, id) };
    if (pathname === "/api/chats/save") return { status: 200, body: await saveChat(root, payload) };
    if (pathname === "/api/chats/rename") return { status: 200, body: await renameChat(root, id, typeof body.title === "string" ? body.title : "") };
    if (pathname === "/api/chats/delete") {
      if (body.all === true) {
        if (body.confirm !== true) return { status: 400, body: { error: "This deletes every saved chat. Pass confirm: true." } };
        return { status: 200, body: { deleted: await deleteAllChats(root) } };
      }
      await deleteChat(root, id);
      return { status: 200, body: { deleted: 1 } };
    }
  }
  if (method === "POST" && pathname === "/api/library/open") {
    const id = asRecord(payload).id;
    if (typeof id !== "string" || !id.trim()) return { status: 400, body: { error: "pass id" } };
    return { status: 200, body: await openBook(root, id) };
  }
  if (method === "GET" && pathname === "/api/kit") {
    return { status: 200, body: await kitView(root) };
  }
  if (method === "POST" && pathname === "/api/kit/plan") {
    return { status: 200, body: await planKit(root, kitOptions(payload)) };
  }
  if (method === "POST" && pathname === "/api/kit/start") {
    if (asRecord(payload).confirm !== true) return { status: 400, body: { error: "This downloads files. Pass confirm: true." } };
    return { status: 202, body: await startKit(root, kitOptions(payload)) };
  }
  if (method === "POST" && pathname === "/api/kit/resume") {
    if (asRecord(payload).confirm !== true) return { status: 400, body: { error: "This downloads files. Pass confirm: true." } };
    await editQueue(root, (live) => resumeQueue(live));
    await startKitQueue(root);
    return { status: 202, body: { running: true } };
  }
  if (method === "GET" && pathname === "/api/kit/refresh") {
    return { status: 200, body: await refreshStatus(root) };
  }
  if (method === "POST" && pathname === "/api/kit/refresh/check") {
    if (asRecord(payload).confirm !== true) return { status: 400, body: { error: "This goes online. Pass confirm: true." } };
    return { status: 200, body: await checkRefresh(root) };
  }
  if (method === "POST" && pathname === "/api/kit/refresh/apply") {
    if (asRecord(payload).confirm !== true) return { status: 400, body: { error: "This downloads files. Pass confirm: true." } };
    return { status: 202, body: await applyRefresh(root) };
  }
  if (method === "GET" && pathname === "/api/carry") {
    return { status: 200, body: carryJob() };
  }
  if (method === "POST" && pathname.startsWith("/api/carry/")) {
    const body = asRecord(payload);
    if (pathname === "/api/carry/cancel") return { status: 200, body: cancelCarry() };
    const folder = typeof body.folder === "string" ? body.folder : "";
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : undefined;
    if (pathname === "/api/carry/plan") return { status: 200, body: await planCarry(root, folder, ids, undefined, body.papers === true) };
    if (pathname === "/api/carry/start") {
      if (body.confirm !== true) return { status: 400, body: { error: "This writes files. Pass confirm: true." } };
      return { status: 202, body: await startCarry(root, folder, ids ?? [], undefined, body.papers === true) };
    }
  }
  if (method === "POST" && pathname === "/api/armory/open") {
    // `ia serve` answers this itself, because it owns which armory is open.
    return { status: 400, body: { error: "Only the running app can switch armories." } };
  }
  if (pathname === "/api/papers" || pathname.startsWith("/api/papers/")) {
    // `ia serve` answers these itself, after checking that the request comes from this computer.
    return { status: 403, body: { error: "Only the running app can open your papers." } };
  }
  if (pathname === "/api/app/update") return { status: 403, body: { error: "Only the running app can say whether there is a newer version." } };
  if (method === "GET" && pathname === "/api/drives") {
    const drives = await listDrives();
    return { status: 200, body: { armory: path.resolve(root), can_build_stick: canBuildStick(), drives: drives.map((drive) => ({ ...drive, folder: armoryFolder(drive) })) } };
  }
  if (method === "GET" && pathname === "/api/connect") {
    const endpoints = await listEndpoints(root);
    return {
      status: 200,
      body: {
        endpoints,
        mcp: {
          mcpServers: {
            "intelligence-armory": {
              command: "pnpm",
              args: ["ia", "mcp"],
            },
          },
        },
      },
    };
  }
  return { status: 404, body: { error: `No route ${method} ${pathname}` } };
}

function kitOptions(payload: unknown): KitOptions {
  const body = asRecord(payload);
  return { needs: parseNeeds(body.needs), size: body.size === "full" ? "full" : "small" };
}

async function kitView(root: string) {
  const catalog = await merged(root);
  const packs = await openPacksWithRegions(root);
  const names = new Map<string, string>([
    ...catalog.items.map((item): [string, string] => [item.id, item.name]),
    ...packs.items.map((item): [string, string] => [item.id, item.name]),
    ["tool:pmtiles", "Map tool"],
    [KIWIX_CATALOG_ID, "Library reader"],
    ["git:ggml-org/llama.cpp:bin", "Model runner"],
  ]);
  const live = liveQueue(root);
  const hardware = await thisComputer();
  return {
    root: path.resolve(root),
    free_bytes: await freeBytes(root),
    memory_bytes: hardware.ram_bytes,
    progress: kitProgress(live ?? await readQueue(root), live !== null, (id) => names.get(id) ?? id),
  };
}

async function packPlanResult(root: string, search: URLSearchParams, body: Record<string, unknown>): Promise<ApiResult> {
  const packs = await openPacksWithRegions(root);
  const config = await loadArmory(root);
  const budgetInput = body.budget ?? search.get("budget");
  const budgetBytes = budgetInput != null && budgetInput !== "" ? parseBytes(String(budgetInput)) : config.budget.bytes;
  const model = await modelSelectionBytes(root);
  const ids = explicitPackIds(search, body);
  const tier = parsePackTier(typeof body.tier === "string" ? body.tier : (search.get("tier") ?? "K0"));
  const plan = ids
    ? selectPacks(packs, {
      ids,
      budgetBytes,
      modelSelectedBytes: model.bytes,
      modelPreset: model.preset,
      modelPlan: model.source,
    })
    : makePackPlan(packs, {
      tier,
      budgetBytes,
      modelSelectedBytes: model.bytes,
      modelPreset: model.preset,
      modelPlan: model.source,
    });
  const tierTotals = {} as Record<PackTier, number>;
  for (const level of PACK_TIERS) {
    tierTotals[level] = makePackPlan(packs, {
      tier: level,
      budgetBytes: Number.MAX_SAFE_INTEGER,
      modelSelectedBytes: 0,
    }).totals.selected_bytes;
  }
  const queue = liveQueue(root) ?? await readQueue(root);
  const onDisk = await measurePackHoldings(root, packs.items, queue.jobs);
  const space = await selectionSpace(root, config.budget.reserve_bytes, packs.items, plan, onDisk);
  return {
    status: 200,
    body: {
      ...plan,
      selection: ids ? "ids" : "tier",
      tier_totals: tierTotals,
      disk_free_bytes: space.disk_free_bytes,
      reserve_bytes: space.reserve_bytes,
      space,
      on_disk: onDisk,
    },
  };
}

function explicitPackIds(search: URLSearchParams, body: Record<string, unknown>): string[] | undefined {
  if ("ids" in body) {
    if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== "string" || id.length === 0)) {
      throw new Error("ids must be a list of pack ids");
    }
    return body.ids as string[];
  }
  if (!search.has("ids")) return undefined;
  const raw = search.get("ids") ?? "";
  return raw.split(",").map((part) => part.trim()).filter((part) => part.length > 0);
}

interface SelectionSpace {
  need_bytes: number;
  reserve_bytes: number;
  disk_free_bytes: number | null;
  fits: boolean | null;
  shortfall_bytes: number;
}

async function selectionSpace(
  root: string,
  reserveBytes: number,
  items: PackItem[],
  plan: PackPlanFile,
  onDisk: Awaited<ReturnType<typeof measurePackHoldings>>,
): Promise<SelectionSpace> {
  const held = new Map(onDisk.map((row) => [row.id, row.bytes_on_disk]));
  const byId = new Map(items.map((item) => [item.id, item]));
  let need = 0;
  for (const row of plan.selected) {
    const item = byId.get(row.id);
    if (!item) continue;
    need += Math.max(0, item.bytes - (held.get(row.id) ?? 0));
  }
  const diskFree = await freeBytes(root);
  const reserve = Math.max(0, reserveBytes);
  if (diskFree == null) {
    return { need_bytes: need, reserve_bytes: reserve, disk_free_bytes: null, fits: null, shortfall_bytes: 0 };
  }
  const required = need === 0 ? 0 : need + reserve;
  const fits = diskFree >= required;
  return {
    need_bytes: need,
    reserve_bytes: reserve,
    disk_free_bytes: diskFree,
    fits,
    shortfall_bytes: fits ? 0 : required - diskFree,
  };
}

async function queuePacks(root: string, body: Record<string, unknown>): Promise<ApiResult> {
  const ids = "ids" in body ? explicitPackIds(new URLSearchParams(), body) : undefined;
  const tierRaw = typeof body.tier === "string" ? body.tier : undefined;
  if (!ids && !tierRaw) return { status: 400, body: { error: "pass tier or ids" } };
  const dryRunOnly = body.dry_run === true;
  const packs = await openPacksWithRegions(root);
  const config = await loadArmory(root);
  const budgetBytes = body.budget != null && body.budget !== "" ? parseBytes(String(body.budget)) : config.budget.bytes;
  const model = await modelSelectionBytes(root);
  const plan = ids
    ? selectPacks(packs, { ids, budgetBytes, modelSelectedBytes: model.bytes, modelPreset: model.preset, modelPlan: model.source })
    : makePackPlan(packs, {
      tier: parsePackTier(tierRaw ?? "K0"),
      budgetBytes,
      modelSelectedBytes: model.bytes,
      modelPreset: model.preset,
      modelPlan: model.source,
    });
  const chosen = plan.selected.flatMap((row) => {
    const item = packs.items.find((pack) => pack.id === row.id);
    return item ? [item] : [];
  });
  const queueNow = liveQueue(root) ?? await readQueue(root);
  const onDisk = await measurePackHoldings(root, packs.items, queueNow.jobs);
  const space = await selectionSpace(root, config.budget.reserve_bytes, packs.items, plan, onDisk);
  if (chosen.length === 0) {
    return {
      status: 200,
      body: { added: 0, skipped: 0, deferred: plan.deferred.length, planned: 0, jobs: [], space, dry_run: dryRunOnly },
    };
  }
  if (!dryRunOnly && space.fits === false) {
    return {
      status: 409,
      body: {
        error: `Not enough free space for this knowledge selection. The drive has ${formatBytes(space.disk_free_bytes ?? 0)} free and this selection still needs ${formatBytes(space.need_bytes)} plus a ${formatBytes(space.reserve_bytes)} reserve.`,
        space,
      },
    };
  }
  const added: QueueJob[] = [];
  let skipped = 0;
  const enqueue = (queue: QueueFile) => {
    for (const item of chosen) {
      const jobs = addPackJobs(queue, root, item);
      skipped += Math.max(0, packJobCount(item) - jobs.length);
      added.push(...jobs);
    }
  };
  if (dryRunOnly) enqueue({ ...queueNow, jobs: [...queueNow.jobs] });
  else await editQueue(root, enqueue);
  return {
    status: 200,
    body: {
      added: added.length,
      skipped,
      deferred: plan.deferred.length,
      planned: chosen.length,
      jobs: added.map((job) => ({
        id: job.id,
        pack_id: job.pack_id ?? null,
        target: job.target,
        kind: job.kind,
        commands: job.commands,
      })),
      space,
      dry_run: dryRunOnly,
    },
  };
}

async function lastPackVerify(root: string): Promise<Map<string, PackVerify>> {
  const last = await readOptional<{ packs?: PackVerify[] }>(path.join(root, "logs", "verify-last.json"));
  const rows = Array.isArray(last?.packs) ? last.packs : [];
  return new Map(rows.filter((row) => row && typeof row.id === "string").map((row) => [row.id, row]));
}

async function lastFreshness(root: string): Promise<FreshnessReport | null> {
  const saved = await readOptional<FreshnessReport>(path.join(root, FRESHNESS_PACKS_FILE));
  if (!saved || saved.schema !== "ia.freshness/1" || !Array.isArray(saved.items)) return null;
  return saved;
}

function freshnessView(row: FreshnessHit | undefined): { status: string; upstream: string | null; age_days: number | null; delta_bytes: number | null; detail: string } | null {
  if (!row || row.status === "current") return null;
  return {
    status: row.status,
    upstream: row.upstream,
    age_days: row.age_days,
    delta_bytes: row.delta_bytes,
    detail: row.detail,
  };
}

function verifyView(row: PackVerify | undefined): { status: string; detail: string; trust: string } | null {
  if (!row || typeof row.status !== "string") return null;
  return { status: row.status, detail: typeof row.detail === "string" ? row.detail : "", trust: typeof row.trust === "string" ? row.trust : "" };
}

function packJobCount(item: PackItem): number {
  if (item.source.type === "http") return packDownloadFiles(item).length;
  if (item.source.type === "git") return item.source.git?.length ?? 0;
  return 1;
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

async function bagPlan(root: string, body: Record<string, unknown>) {
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const tier = body.packs === "off" ? "off" : (typeof body.packs === "string" ? parsePackTier(body.packs) : "K0");
  const packs = await openPacksWithRegions(root, tier === "off" ? "K0" : tier);
  const stick = typeof body.stick === "string" ? body.stick : undefined;
  const budget = typeof body.budget === "string" ? body.budget : undefined;
  return planBag({
    catalog,
    packs,
    stick,
    budget: stick ? undefined : (budget ?? "16gb"),
    tier,
  });
}

async function bagWrite(root: string, body: Record<string, unknown>) {
  const dest = typeof body.to === "string" ? body.to : "";
  if (!dest.trim()) throw new Error("pass to");
  const plan = await bagPlan(root, body);
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const packs = await openPacksWithRegions(root, "K0");
  return writeBag({ root, dest, plan, catalog, packs, dryRun: body.dryRun !== false });
}

async function planUsbRequest(root: string, body: Record<string, unknown>) {
  const stick = typeof body.stick === "string" && body.stick.trim() ? body.stick.trim() : "32gb";
  const ram = body.ram != null && body.ram !== "" ? Number(body.ram) : undefined;
  const packsRaw = typeof body.packs === "string" ? body.packs : "K0";
  const packTier = packsRaw === "off" ? "off" : parsePackTier(packsRaw);
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const opened = packTier === "off" ? await openPacks(root) : { packs: await openPacksWithRegions(root, packTier) };
  const ids = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const base = body.base === "mint-xfce" || body.base === "payload" ? body.base : "debian-live";
  const recipe = planUsb({
    stick,
    ramGb: Number.isFinite(ram) ? ram : undefined,
    runtime: body.runtime === "ollama" ? "ollama" : "llama.cpp",
    base,
    packTier,
    catalog,
    packs: opened.packs,
    modelIds: ids(body.addModels),
    omitModelIds: ids(body.omitModels),
    omitPackIds: ids(body.omitPacks),
  });
  await writeJson(path.join(root, "usb-recipe.json"), recipe);
  return recipe;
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

