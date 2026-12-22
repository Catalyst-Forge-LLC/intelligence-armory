#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  addCatalogJob,
  addEndpoint,
  addFromPlan,
  addPackJobs,
  diffCatalog,
  diffPacks,
  dryRun,
  exportScript,
  filterInventory,
  findArmoryRoot,
  findItem,
  findPack,
  listEndpoints,
  listRuns,
  fitReport,
  formatBytes,
  formatKiwixPlan,
  formatKiwixRuns,
  formatIndexBuild,
  formatIndexStatus,
  formatReadReport,
  formatSearchReport,
  isKiwixPlan,
  handleMcpMessage,
  initArmory,
  resolveQueuePlan,
  listKiwix,
  loadArmory,
  makePlan,
  makePackPlan,
  mergeCatalog,
  modelSelectionBytes,
  openPacks,
  openPacksWithRegions,
  packDownloadFiles,
  PACK_TIER_LABEL,
  parsePacks,
  parseBytes,
  parseCatalog,
  parsePackTier,
  pauseQueue,
  queueStatus,
  readCatalog,
  readCitation,
  readLocal,
  readQueue,
  removeEndpoint,
  resumeQueue,
  assertNodeSqlite,
  buildSemanticIndex,
  scan,
  searchPacks,
  semanticIndexStatus,
  startKiwix,
  startQueue,
  startRun,
  stopKiwix,
  stopRuns,
  syncCatalog,
  syncPacks,
  parseVerifyOptions,
  recordBaseline,
  verifyArmory,
  verifySummary,
  writeJson,
  type EndpointList,
  type InventoryFile,
  type JsonRpc,
  type MastersMode,
  type PackItem,
  type PackPlanFile,
  type PlanFile,
  type PresetId,
  type QueueJob,
  type RunPlan,
  type RunRecord,
  type RunsFile,
  type SortMode,
} from "@ia/core";
import { flagString, parseArgs } from "./args.js";
import { runCheck, runImport, runSetup } from "./first-run.js";
import { runLicenses, runOutdated, runPacksOutdated } from "./reports.js";
import { runApp } from "./app.js";
import { startServer, webDist } from "./serve.js";
import { runBagCommand } from "./bag.js";
import { runMapsCommand, saveRegionsFromFlags, writeRegionHint } from "./maps-cmd.js";
import { runUsbCommand } from "./usb.js";

const HELP = `Intelligence Armory (ia) — local archive for open weights.

  ia init --root <dir> [--scan <path>]
  ia setup --root <dir> [--preset 128gb] [--tier K1] [--budget 8tb] [--ram 64gb] [--free 8tb] [--queue]
  ia scan --json [--roots a;b]
  ia inventory --json [--flag duplicate] [--unreadable]
  ia plan --preset 128gb --budget 5tb --masters keep --json
  ia fit <gb> --json
  ia catalog diff [--file feed.json]
  ia catalog sync --file feed.json [--sig file] [--public-key file] [--accept]
  ia packs list [--tier K0] [--json]
  ia packs plan --tier K0 [--budget 8tb] [--json]
  ia packs queue --tier K0 | <id> [--dry-run] [--json]
  ia packs outdated [--queue] [--json]
  ia packs import <path>
  ia packs sync --file feed.json [--sig file] [--public-key file] [--accept]
  ia outdated [--all] [--json]
  ia licenses [--tier K1 | --from-plan | --usb | --all] [--write] [--json]
  ia check <file>
  ia queue add <id> | ia queue add --from-plan
  ia queue status --json
  ia queue start [--dry-run]
  ia queue pause | ia queue resume
  ia verify --json [--failed] [--baseline] [--scope weights,runtimes,knowledge] [--quick] [--sample]
  ia run <catalog-id> [--runtime llama.cpp|ollama] [--alias name] [--port n] [--file path] [--dry-run]
  ia run --list [--json]
  ia run --stop [run-id|catalog-id]
  ia maps list
  ia maps search <query> [--limit n] [--json]
  ia maps index [--from path]
  ia maps extract <pack-id> [--dry-run]
  ia maps regions list|search <query>|add <id>|remove <id>
  ia plan --region <geofabrik-id>
  ia kiwix [--port 8080] [--pack id] [--zim path] [--dry-run]
  ia kiwix --list | ia kiwix status
  ia kiwix --stop [run-id]
  ia search <query> [--pack id;id] [--limit n] [--port n] [--no-start] [--no-index] [--json]
  ia read <citation> [--json]
  ia index status [--json]
  ia index build [--pack id;id] [--embedder id] [--max-chunks n] [--port n] [--dry-run] [--rebuild] [--json]
  ia endpoints [--json]
  ia endpoints add <name> <url> [--model name] [--kind omlx] [--backend openai|ollama]
  ia endpoints remove <name>
  ia export-script --shell bash|pwsh
  ia bag plan --tier K0 [--stick 16gb|32gb|64gb | --budget 500mb]
  ia bag --tier K0 --to <dir> [--stick 64gb | --budget 500mb] [--packs off] [--model-file path]
  ia bag verify --to <dir>
  ia usb plan --stick 16gb|32gb|64gb [--ram 32] [--runtime llama.cpp|ollama] [--base debian-live|mint-xfce|payload] [--packs K0|off]
  ia usb build [--dry-run] [--smoke] [--bag dir]
  ia usb update [--replan]
  ia usb write --device /dev/sdX --confirm
  ia serve --host 127.0.0.1 --port 7788 [--api-only]
  ia app [--root <dir>] [--port 7788] [--no-window] [--detach]
  ia mcp

Scans, plans, and verifies work offline. Only queue start downloads.
ia packs outdated and ia outdated are the commands that contact upstream.
ia licenses does not. --write adds NOTICE and ATTRIBUTION in the armory.
ia bag --to copies a selection into that directory. It does not delete.
ia run launches an archived llama-server or the archive Ollama on 127.0.0.1.
It does not chat and it does not bind any other host.
Downloads are written only inside the armory root. Nothing is deleted.
`;

async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const json = flags.json === true;
  const command = positionals[0] ?? "help";
  if (flags.help || command === "help" || command === "--help") {
    process.stdout.write(HELP);
    return;
  }
  try {
    await run(command, positionals.slice(1), flags, json);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (json) process.stdout.write(`${JSON.stringify({ error: message }, null, 2)}\n`);
    else process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

async function run(command: string, args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  if (command === "init") {
    const root = flagString(flags, "root") ?? args[0];
    if (!root) throw new Error("ia init requires --root <dir>");
    const scanRoots = splitList(flagString(flags, "scan"));
    const config = await initArmory(root, { scanRoots, force: flags.force === true });
    emit(json, config, `Initialized ${config.roots.armory}`);
    return;
  }
  if (command === "mcp") {
    await mcpStdio(await resolveRoot(flags));
    return;
  }
  if (command === "app") {
    await runApp(flags);
    return;
  }
  if (command === "serve") {
    await serve(await resolveRoot(flags), flags);
    return;
  }
  if (command === "setup") {
    const code = await runSetup(args, flags, json);
    if (code) process.exitCode = code;
    return;
  }
  if (command === "bag") {
    const code = await runBagCommand(args, flags, json);
    if (code) process.exitCode = code;
    return;
  }
  if (command === "check") {
    const code = await runCheck(args[0], flags, json);
    if (code) process.exitCode = code;
    return;
  }

  const root = await resolveRoot(flags);
  if (command === "usb") {
    const code = await runUsbCommand(root, args, flags, json);
    if (code) process.exitCode = code;
    return;
  }
  if (command === "scan") {
    const roots = splitList(flagString(flags, "roots"));
    const config = await loadArmory(root);
    const inventory = await scan({ roots: roots.length ? roots : config.roots.scan });
    await writeJson(path.join(root, "inventory.json"), inventory);
    emit(json, inventory, inventory.ollama.detail);
    return;
  }
  if (command === "inventory") {
    const inventory = JSON.parse(await readFile(path.join(root, "inventory.json"), "utf8")) as InventoryFile;
    const filtered = filterInventory(inventory, {
      flag: flagString(flags, "flag"),
      unreadable: flags.unreadable === true,
    });
    emit(json, filtered, `${filtered.entries.length} entries, ${filtered.totals.unique_bytes} unique bytes`);
    return;
  }
  if (command === "plan") {
    await saveRegionsFromFlags(root, flags);
    const plan = await buildPlan(root, flags);
    await writeJson(path.join(root, "plan.json"), plan);
    await writeRegionHint(root);
    emit(json, plan, `Selected ${plan.totals.selected_bytes} bytes for ${plan.preset}`);
    return;
  }
  if (command === "fit") {
    const gb = Number(args[0] ?? flagString(flags, "gb"));
    if (!Number.isFinite(gb)) throw new Error("ia fit <gb>");
    const catalog = await openCatalog(root);
    let inventory: InventoryFile | null = null;
    try {
      inventory = JSON.parse(await readFile(path.join(root, "inventory.json"), "utf8")) as InventoryFile;
    } catch {
      inventory = null;
    }
    const report = fitReport(catalog, inventory, gb);
    emit(json, report, `${report.catalog.length} catalog items fit under ${report.ceiling_gb} GB`);
    return;
  }
  if (command === "catalog") {
    await catalogCommand(root, args[0] ?? "diff", flags, json);
    return;
  }
  if (command === "packs") {
    await packsCommand(root, args[0] ?? "list", args.slice(1), flags, json);
    return;
  }
  if (command === "outdated") {
    await runOutdated(root, flags, json);
    return;
  }
  if (command === "licenses") {
    await runLicenses(root, flags, json);
    return;
  }
  if (command === "queue") {
    const code = await queueCommand(root, args[0] ?? "status", args.slice(1), flags, json);
    if (code) process.exitCode = code;
    return;
  }
  if (command === "run") {
    await runCommand(root, args, flags, json);
    return;
  }
  if (command === "maps") {
    assertNodeSqlite();
    await runMapsCommand(root, args, flags, json);
    return;
  }
  if (command === "kiwix") {
    await kiwixCommand(root, args, flags, json);
    return;
  }
  if (command === "search") {
    await searchCommand(root, args, flags, json);
    return;
  }
  if (command === "index") {
    assertNodeSqlite();
    await indexCommand(root, args, flags, json);
    return;
  }
  if (command === "read") {
    await readCommand(root, args, flags, json);
    return;
  }
  if (command === "endpoints") {
    await endpointsCommand(root, args, flags, json);
    return;
  }
  if (command === "verify") {
    if (flags.scope === true) throw new Error("ia verify --scope expects weights, runtimes, or knowledge");
    const opts = parseVerifyOptions({
      scope: flagString(flags, "scope"),
      quick: flags.quick === true,
      sample: flags.sample === true,
    });
    const report = flags.baseline === true ? await recordBaseline(root, opts) : await verifyArmory(root, opts);
    const body = flags.failed
      ? {
          ...report,
          extra: [],
          packs: report.packs.filter((pack) => pack.status !== "verified" && pack.status !== "trust_on_first_download"),
        }
      : report;
    emit(json, body, verifySummary(report));
    if (!report.ok) process.exitCode = 3;
    return;
  }
  if (command === "export-script") {
    const shell = flagString(flags, "shell") === "pwsh" ? "pwsh" : "bash";
    const catalog = await openCatalog(root);
    const plan = await readPlanOrBuild(root, flags);
    const script = exportScript(catalog, plan, shell);
    if (json) process.stdout.write(`${JSON.stringify({ shell, script }, null, 2)}\n`);
    else process.stdout.write(script);
    return;
  }
  throw new Error(`Unknown command ${command}\n\n${HELP}`);
}

async function kiwixCommand(root: string, args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const sub = args[0];
  const listing = flags.list === true || sub === "list" || sub === "status";
  const stopping = flags.stop === true || sub === "stop";
  if (listing && stopping) throw new Error("ia kiwix --list and --stop are separate commands");
  if (listing) {
    const runs = await listKiwix(root);
    emit(json, runs, formatKiwixRuns(runs.runs));
    return;
  }
  if (stopping) {
    const id = sub === "stop" ? args[1] : args.find((arg) => arg !== "kiwix");
    const result = await stopKiwix(root, id);
    const text = result.stopped.length
      ? result.stopped.map((run) => `Stopped ${run.id}`).join("\n")
      : "No running Kiwix server";
    emit(json, result, text);
    return;
  }
  const result = await startKiwix(root, {
    port: flagString(flags, "port"),
    host: flagString(flags, "host"),
    packs: splitList(flagString(flags, "pack")),
    zims: splitList(flagString(flags, "zim")),
    library: flags["no-library"] === true ? false : undefined,
    dryRun: flags["dry-run"] === true,
  });
  if (isKiwixPlan(result)) {
    emit(json, result, formatKiwixPlan(result));
    return;
  }
  emit(
    json,
    result,
    [`Started ${result.id}`, `endpoint: ${result.endpoint}`, `pid: ${result.pid ?? ""}`, `binary: ${result.binary}`].join("\n"),
  );
}

async function searchCommand(root: string, args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const query = args.join(" ").trim();
  if (!query) throw new Error("ia search requires a query");
  const limitText = flagString(flags, "limit");
  const report = await searchPacks(root, {
    query,
    packs: splitList(flagString(flags, "pack")),
    limit: limitText == null ? undefined : Number(limitText),
    start: flags["no-start"] !== true,
    semantic: flags["no-index"] !== true,
    port: flagString(flags, "port"),
  });
  emit(json, report, formatSearchReport(report));
}

async function indexCommand(root: string, args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const sub = args[0] ?? "status";
  if (sub === "status") {
    const status = await semanticIndexStatus(root, splitList(flagString(flags, "pack")));
    emit(json, status, formatIndexStatus(status));
    return;
  }
  if (sub !== "build") throw new Error("ia index status, or ia index build");
  const maxText = flagString(flags, "max-chunks");
  const report = await buildSemanticIndex(root, {
    packs: splitList(flagString(flags, "pack")),
    embedder: flagString(flags, "embedder"),
    maxChunks: maxText == null ? undefined : Number(maxText),
    dryRun: flags["dry-run"] === true,
    rebuild: flags.rebuild === true,
    port: flagString(flags, "port"),
    onProgress: (line) => process.stderr.write(`${line}\n`),
  });
  emit(json, report, formatIndexBuild(report));
}

async function readCommand(root: string, args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const citation = args.join(" ").trim();
  if (!citation) throw new Error("ia read requires a citation");
  const report = await readCitation(root, { citation });
  emit(json, report, formatReadReport(report));
}

async function buildPlan(root: string, flags: Record<string, string | boolean>): Promise<PlanFile> {
  const config = await loadArmory(root);
  const preset = (flagString(flags, "preset") ?? config.hardware.preset) as PresetId;
  const masters = (flagString(flags, "masters") ?? config.masters) as MastersMode;
  const sort = (flagString(flags, "sort") ?? config.sort) as SortMode;
  const budget = flagString(flags, "budget");
  const budgetBytes = budget ? parseBytes(budget) : config.budget.bytes;
  let held = 0;
  try {
    const inventory = JSON.parse(await readFile(path.join(root, "inventory.json"), "utf8")) as InventoryFile;
    held = inventory.totals.unique_bytes;
  } catch {
    held = 0;
  }
  return makePlan(await openCatalog(root), {
    preset,
    masters,
    sort,
    budgetBytes,
    targetRoot: root,
    alreadyHeldBytes: held,
  });
}

async function readPlanOrBuild(root: string, flags: Record<string, string | boolean>): Promise<PlanFile> {
  try {
    return JSON.parse(await readFile(path.join(root, "plan.json"), "utf8")) as PlanFile;
  } catch {
    return buildPlan(root, flags);
  }
}

async function catalogCommand(root: string, sub: string, flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const current = await openCatalog(root);
  const file = flagString(flags, "file");
  if (sub === "diff") {
    const next = file ? parseCatalog(await readFile(file, "utf8")) : current;
    const diff = diffCatalog(current, next);
    emit(json, diff, `${diff.added.length} added, ${diff.removed.length} removed, ${diff.changed.length} changed`);
    return;
  }
  if (sub === "sync") {
    if (!file) throw new Error("ia catalog sync requires --file <catalog.json>");
    const nextText = await readFile(file, "utf8");
    const signature = flagString(flags, "sig") ? await readFile(flagString(flags, "sig")!, "utf8") : null;
    const publicKey = flagString(flags, "public-key") ? await readFile(flagString(flags, "public-key")!, "utf8") : null;
    const config = await loadArmory(root);
    const trust = publicKey ? "pinned-key" : (config.catalogs[0]?.trust ?? "unsigned");
    const result = await syncCatalog({
      current,
      nextText,
      signatureB64: signature?.trim() ?? null,
      publicKeyPem: publicKey,
      trust: trust === "bundled" && publicKey ? "pinned-key" : trust,
      accept: flags.accept === true,
      destFile: flags.accept === true ? path.join(root, "catalog.json") : undefined,
    });
    emit(json, result, result.reason);
    if (!result.accepted && trust === "pinned-key" && result.reason.includes("signature")) process.exitCode = 1;
    return;
  }
  throw new Error("ia catalog expects sync or diff");
}

async function packsCommand(root: string, sub: string, args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  if (sub === "list" || sub === "plan" || sub === "queue") await saveRegionsFromFlags(root, flags);
  const opened = await openPacks(root);
  const visible = sub === "list" || sub === "plan" || sub === "queue" ? await openPacksWithRegions(root) : opened.packs;
  if (sub === "import") {
    const code = await runImport(root, args[0] ?? flagString(flags, "file"), json);
    if (code) process.exitCode = code;
    return;
  }
  if (sub === "list") {
    const tier = flagString(flags, "tier");
    const items = tier ? visible.items.filter((item) => item.tier === parsePackTier(tier)) : visible.items;
    const body = { schema: opened.packs.schema, version: opened.packs.version, source: opened.source, tier: tier ? parsePackTier(tier) : null, items };
    emit(json, body, formatPackList(items, opened.source));
    return;
  }
  if (sub === "plan") {
    const requested = flagString(flags, "tier") ?? args[0];
    if (!requested) throw new Error("ia packs plan requires --tier K0");
    const tier = parsePackTier(requested);
    const plan = await buildPackPlan(root, visible, tier, flags);
    await writeRegionHint(root);
    emit(json, plan, formatPackPlan(plan));
    return;
  }
  if (sub === "queue") {
    const tierFlag = flagString(flags, "tier");
    const id = args[0];
    if (!tierFlag && !id) throw new Error("ia packs queue --tier K0, or ia packs queue <pack-id>");
    if (tierFlag && id) throw new Error("Pass a tier or a pack id, not both");
    const config = await loadArmory(root);
    let chosen: PackItem[] = [];
    let deferred = 0;
    let plan: PackPlanFile | null = null;
    if (tierFlag) {
      plan = await buildPackPlan(root, visible, parsePackTier(tierFlag), flags);
      const ids = new Set(plan.selected.map((row) => row.id));
      chosen = visible.items.filter((item) => ids.has(item.id));
      deferred = plan.deferred.length;
    } else {
      const item = findPack(visible, id!);
      if (!item) throw new Error(`Unknown pack id ${id}`);
      chosen = [item];
    }
    const queue = await readQueue(root);
    const added: QueueJob[] = [];
    let skipped = 0;
    for (const item of chosen) {
      const expect = item.source.type === "http"
        ? packDownloadFiles(item).length
        : item.source.type === "git"
          ? (item.source.git?.length ?? 0)
          : 1;
      const jobs = addPackJobs(queue, root, item);
      skipped += expect - jobs.length;
      added.push(...jobs);
    }
    const preview = added.flatMap((job) => job.commands);
    if (flags["dry-run"] === true) {
      const token = Boolean(process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN);
      const queued = { ...queue, jobs: added };
      const checked = dryRun(root, queued, { freeBytes: null, reserveBytes: config.budget.reserve_bytes, hfToken: token });
      const lines = [...preview];
      for (const job of checked.jobs) {
        for (const error of job.preflight) lines.push(`# ${error}`);
      }
      emit(json, { added: added.map(jobView), deferred, plan, dry_run: checked }, lines.length ? lines.join("\n") : "Nothing new to queue");
      return;
    }
    await writeJson(path.join(root, "queue.json"), queue);
    const summary = `Queued ${added.length} ${added.length === 1 ? "job" : "jobs"}` +
      (skipped ? `, ${skipped} already queued` : "") +
      (deferred ? `, ${deferred} packs left out of the tier by the disk budget` : "");
    emit(json, { added: added.map(jobView), deferred, plan, queue: queueStatus(queue) }, summary);
    return;
  }
  if (sub === "diff" || sub === "sync") {
    await packsSyncCommand(root, sub, opened.packs, flags, json);
    return;
  }
  if (sub === "outdated") {
    await runPacksOutdated(root, flags, json);
    return;
  }
  throw new Error("ia packs expects list, plan, queue, outdated, import, diff, or sync");
}

async function buildPackPlan(root: string, packs: Awaited<ReturnType<typeof openPacks>>["packs"], tier: ReturnType<typeof parsePackTier>, flags: Record<string, string | boolean>): Promise<PackPlanFile> {
  const config = await loadArmory(root);
  const budget = flagString(flags, "budget");
  const budgetBytes = budget ? parseBytes(budget) : config.budget.bytes;
  const model = await modelSelectionBytes(root);
  return makePackPlan(packs, {
    tier,
    budgetBytes,
    modelSelectedBytes: model.bytes,
    modelPreset: model.preset,
    modelPlan: model.source,
  });
}

async function packsSyncCommand(root: string, sub: string, current: Awaited<ReturnType<typeof openPacks>>["packs"], flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const file = flagString(flags, "file");
  if (sub === "diff") {
    const next = file ? parsePacks(await readFile(file, "utf8")) : current;
    const diff = diffPacks(current, next);
    emit(json, diff, `${diff.added.length} added, ${diff.removed.length} removed, ${diff.changed.length} changed`);
    return;
  }
  if (!file) throw new Error("ia packs sync requires --file <packs.json>");
  const nextText = await readFile(file, "utf8");
  const signature = flagString(flags, "sig") ? await readFile(flagString(flags, "sig")!, "utf8") : null;
  const publicKey = flagString(flags, "public-key") ? await readFile(flagString(flags, "public-key")!, "utf8") : null;
  const config = await loadArmory(root);
  const trust = publicKey ? "pinned-key" : (config.catalogs[0]?.trust ?? "unsigned");
  const result = await syncPacks({
    current,
    nextText,
    signatureB64: signature?.trim() ?? null,
    publicKeyPem: publicKey,
    trust: trust === "bundled" && publicKey ? "pinned-key" : trust,
    accept: flags.accept === true,
    destFile: flags.accept === true ? path.join(root, "packs.json") : undefined,
  });
  emit(json, result, result.reason);
  if (!result.accepted && trust === "pinned-key" && result.reason.includes("signature")) process.exitCode = 1;
}

function jobView(job: QueueJob): { id: string; pack_id: string | null; target: string; kind: string; commands: string[] } {
  return { id: job.id, pack_id: job.pack_id ?? null, target: job.target, kind: job.kind, commands: job.commands };
}

function formatPackList(items: PackItem[], source: "armory" | "bundled"): string {
  const lines = items.map((item) => `${item.tier}  ${formatBytes(item.bytes).padStart(12)}  ${item.id}  ${item.name}`);
  const total = items.reduce((sum, item) => sum + item.bytes, 0);
  lines.push(`${items.length} packs, ${formatBytes(total)}`);
  if (source === "bundled") lines.push("Using the bundled packs catalog. ia init copies packs.json into the armory.");
  return `${lines.join("\n")}\n`;
}

function formatPackPlan(plan: PackPlanFile): string {
  const lines = [`${plan.tier} ${PACK_TIER_LABEL[plan.tier]}`];
  for (const row of plan.selected) lines.push(`  ${formatBytes(row.bytes).padStart(12)}  ${row.tier}  ${row.id}  ${row.name}`);
  if (plan.replaced.length) {
    lines.push(`Replaced: ${plan.replaced.map((row) => `${row.id} (${row.by})`).join(", ")}`);
  }
  lines.push(`Knowledge ${formatBytes(plan.totals.selected_bytes)} across ${plan.selected.length} packs`);
  if (plan.deferred.length) lines.push(`Deferred ${formatBytes(plan.totals.deferred_bytes)} (${plan.deferred.length} over the space left)`);
  const origin = plan.model_plan === "saved" ? "saved" : "computed";
  lines.push(
    `With the model plan (${formatBytes(plan.model_selected_bytes)}, ${plan.model_preset}, ${origin}): ${formatBytes(plan.totals.combined_bytes)} of ${formatBytes(plan.budget_bytes)}, ${formatBytes(plan.totals.free_bytes)} free`,
  );
  return `${lines.join("\n")}\n`;
}

async function queueCommand(root: string, sub: string, args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<number> {
  const queue = await readQueue(root);
  const catalog = await openCatalog(root);
  if (sub === "add") {
    if (flags["from-plan"] === true) {
      const plan = await resolveQueuePlan(root);
      const added = addFromPlan(queue, root, catalog, plan.selected.map((item) => item.id));
      await writeJson(path.join(root, "queue.json"), queue);
      const planned = plan.selected.length;
      emit(
        json,
        { added: added.map((job) => job.id), planned, queue: queueStatus(queue) },
        fromPlanSummary(added.length, planned),
      );
      return 0;
    }
    const id = args[0] ?? flagString(flags, "id");
    if (!id) throw new Error("ia queue add <catalog-id>");
    const item = findItem(catalog, id);
    if (!item) throw new Error(`Unknown catalog id ${id}`);
    const before = queue.jobs.length;
    const job = addCatalogJob(queue, root, item);
    const addedJobs = queue.jobs.slice(before);
    await writeJson(path.join(root, "queue.json"), queue);
    const summary = addedJobs.length === 1 ? `Queued ${job.id}` : `Queued ${addedJobs.length} jobs for ${item.id}`;
    emit(json, addedJobs.length === 1 ? job : { added: addedJobs, queue: queueStatus(queue) }, summary);
    return 0;
  }
  if (sub === "list" || sub === "status") {
    const status = queueStatus(queue);
    emit(json, status, `${queue.jobs.length} jobs`);
    return 0;
  }
  if (sub === "pause") {
    pauseQueue(queue);
    await writeJson(path.join(root, "queue.json"), queue);
    emit(json, queueStatus(queue), "Paused");
    return 0;
  }
  if (sub === "resume") {
    resumeQueue(queue);
    await writeJson(path.join(root, "queue.json"), queue);
    emit(json, queueStatus(queue), "Resumed");
    return 0;
  }
  if (sub === "start") {
    const config = await loadArmory(root);
    const token = Boolean(process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN);
    if (flags["dry-run"] === true) {
      const preview = dryRun(root, queue, { freeBytes: null, reserveBytes: config.budget.reserve_bytes, hfToken: token });
      emit(json, preview, preview.jobs.map((job) => job.commands.join("\n")).join("\n"));
      return 0;
    }
    const queueFile = path.join(root, "queue.json");
    const onSignal = () => {
      pauseQueue(queue);
      void writeJson(queueFile, queue).finally(() => {
        process.exit(130);
      });
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    try {
      const result = await startQueue({
        root,
        queue,
        reserveBytes: config.budget.reserve_bytes,
        hfToken: token,
        onUpdate: () => writeJson(queueFile, queue),
      });
      await writeJson(queueFile, queue);
      emit(json, result, `Started ${result.started.length}, skipped ${result.skipped.length}, failed ${result.failed.length}`);
      if (result.skipped.length && result.started.length === 0) return 4;
      return 0;
    } finally {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  }
  throw new Error("ia queue expects add, list, status, start, pause, or resume");
}

async function runCommand(root: string, args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  if (flags.list === true) {
    const runs = await listRuns(root);
    emit(json, runs, formatRuns(runs));
    return;
  }
  if (flags.stop === true) {
    const id = args[0] ?? flagString(flags, "id");
    const result = await stopRuns(root, id);
    const text = result.stopped.length
      ? result.stopped.map((run) => `Stopped ${run.id}`).join("\n")
      : "No running processes";
    emit(json, result, text);
    return;
  }
  const catalogId = args[0] ?? flagString(flags, "id");
  if (!catalogId) throw new Error("ia run <catalog-id> [--dry-run]\n       ia run --list\n       ia run --stop [id]");
  const host = flagString(flags, "host");
  const started = await startRun(root, {
    catalogId,
    runtime: flagString(flags, "runtime"),
    alias: flagString(flags, "alias"),
    port: flagString(flags, "port"),
    host,
    file: flagString(flags, "file"),
    dryRun: flags["dry-run"] === true,
    wait: true,
    signal: abortOnSignal(),
  });
  if (isPlan(started)) {
    emit(json, started, formatPlan(started));
    return;
  }
  emit(json, started, formatStarted(started));
}

function abortOnSignal(): AbortSignal {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return controller.signal;
}

function isPlan(value: RunPlan | RunRecord): value is RunPlan {
  return "dry_run" in value && value.dry_run === true;
}

function formatPlan(plan: RunPlan): string {
  const checked = plan.checked.map((row) => `  ${row.check}  ${row.path}`).join("\n");
  return [
    `runtime: ${plan.runtime}`,
    `binary: ${plan.binary}`,
    `catalog runtime: ${plan.runtime_catalog_id}`,
    `endpoint: ${plan.endpoint}`,
    `model: ${plan.model}`,
    "checked:",
    checked,
    "",
    plan.command,
  ].join("\n");
}

function formatStarted(run: RunRecord): string {
  return [
    `Started ${run.id}`,
    `binary: ${run.binary}`,
    `endpoint: ${run.endpoint}`,
    `pid: ${run.pid ?? ""}`,
  ].join("\n");
}

function formatRuns(file: RunsFile): string {
  if (file.runs.length === 0) return "No runs";
  return file.runs
    .map((run) => `${run.state}\t${run.id}\t${run.endpoint}\t${run.catalog_id}\t${run.binary}`)
    .join("\n");
}

async function endpointsCommand(root: string, args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<void> {
  const sub = args[0] ?? "list";
  if (sub === "add") {
    const name = args[1] ?? flagString(flags, "name");
    const url = args[2] ?? flagString(flags, "url");
    if (!name || !url) throw new Error("ia endpoints add <name> <url> [--model name] [--kind omlx]");
    await addEndpoint(root, {
      name,
      url,
      model: flagString(flags, "model"),
      backend: flagString(flags, "backend"),
      kind: flagString(flags, "kind"),
    });
    const list = await listEndpoints(root);
    emit(json, list, formatEndpoints(list));
    return;
  }
  if (sub === "remove" || sub === "rm") {
    const name = args[1] ?? flagString(flags, "name");
    if (!name) throw new Error("ia endpoints remove <name>");
    await removeEndpoint(root, name);
    const list = await listEndpoints(root);
    emit(json, list, formatEndpoints(list));
    return;
  }
  if (sub !== "list") throw new Error("ia endpoints expects list, add, or remove");
  const list = await listEndpoints(root);
  emit(json, list, formatEndpoints(list));
}

function formatEndpoints(list: EndpointList): string {
  const rows = list.endpoints.length
    ? list.endpoints
        .map((endpoint) => {
          const models = endpoint.models.join(", ") || "-";
          return `${endpoint.source}\t${endpoint.name}\t${endpoint.backend}\t${endpoint.url}\t${models}\t${endpoint.kind}`;
        })
        .join("\n")
    : "No endpoints";
  return `${rows}\n\n${list.note}`;
}

async function serve(root: string, flags: Record<string, string | boolean>): Promise<void> {
  const config = await loadArmory(root);
  const host = flagString(flags, "host") ?? config.server.host ?? "127.0.0.1";
  const port = Number(flagString(flags, "port") ?? config.server.port ?? 7788);
  const token = flagString(flags, "token") ?? config.server.token;
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && !token) {
    throw new Error("Refusing to bind beyond localhost without --token");
  }
  config.server.host = host;
  config.server.port = port;
  if (token) config.server.token = token;
  await writeJson(path.join(root, "armory.json"), config);
  const apiOnly = flags["api-only"] === true || flags["api-only"] === "true";
  let dist: string | null = null;
  if (!apiOnly) {
    dist = webDist();
    if (!dist) throw new Error("Web UI build was not found. Run pnpm --filter @ia/web run build and set IA_WEB_DIST if needed.");
    try {
      await readFile(path.join(dist, "index.html"));
    } catch {
      throw new Error(`Web UI is not built at ${dist}. Run pnpm --filter @ia/web run build.`);
    }
  }
  const running = await startServer({ root, config, host, port, dist });
  process.stderr.write(`Intelligence Armory listening on ${running.url}\n`);
  await new Promise(() => {});
}

async function mcpStdio(root: string): Promise<void> {
  const stdin = process.stdin;
  let buffer = Buffer.alloc(0);
  stdin.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = buffer.subarray(0, headerEnd).toString("utf8");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match?.[1]) return;
      const length = Number(match[1]);
      const start = headerEnd + 4;
      if (buffer.length < start + length) return;
      const body = buffer.subarray(start, start + length).toString("utf8");
      buffer = buffer.subarray(start + length);
      void handleFrame(root, body);
    }
  });
  await new Promise(() => {});
}

async function handleFrame(root: string, body: string): Promise<void> {
  let message: JsonRpc;
  try {
    message = JSON.parse(body) as JsonRpc;
  } catch {
    writeFrame({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  const response = await handleMcpMessage(root, message);
  if (response) writeFrame(response);
}

function writeFrame(message: unknown): void {
  const json = JSON.stringify(message);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
}

async function openCatalog(root: string) {
  return mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
}

async function resolveRoot(flags: Record<string, string | boolean>): Promise<string> {
  const explicit = flagString(flags, "root") ?? process.env.IA_ROOT;
  if (explicit) return path.resolve(explicit);
  const found = await findArmoryRoot(process.cwd());
  if (!found) throw new Error("No armory.json found. Run `ia init --root <dir>`.");
  return found;
}

function splitList(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(/[;]/).map((item) => item.trim()).filter(Boolean);
}

function fromPlanSummary(added: number, planned: number): string {
  if (planned === 0) return "No items selected in the current plan";
  if (added === 0) {
    return planned === 1
      ? "All 1 planned item is already in the queue"
      : `All ${planned} planned items are already in the queue`;
  }
  return `Queued ${added} ${added === 1 ? "job" : "jobs"}`;
}

function emit(json: boolean, value: unknown, text: string): void {
  if (json) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  else process.stdout.write(`${text}\n`);
}

void main();
