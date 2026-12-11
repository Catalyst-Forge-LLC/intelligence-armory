#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  addCatalogJob,
  addFromPlan,
  diffCatalog,
  dryRun,
  exportScript,
  filterInventory,
  findArmoryRoot,
  findItem,
  fitReport,
  handleMcpMessage,
  initArmory,
  resolveQueuePlan,
  loadArmory,
  makePlan,
  mergeCatalog,
  parseBytes,
  parseCatalog,
  pauseQueue,
  queueStatus,
  readCatalog,
  readLocal,
  readQueue,
  resumeQueue,
  scan,
  startQueue,
  syncCatalog,
  verifyArmory,
  writeJson,
  type InventoryFile,
  type JsonRpc,
  type MastersMode,
  type PlanFile,
  type PresetId,
  type SortMode,
} from "@ia/core";
import { flagString, parseArgs } from "./args.js";
import { startServer, webDist } from "./serve.js";

const HELP = `Intelligence Armory (ia) — local archive for open weights.

  ia init --root <dir> [--scan <path>]
  ia scan --json [--roots a;b]
  ia inventory --json [--flag duplicate] [--unreadable]
  ia plan --preset 128gb --budget 5tb --masters keep --json
  ia fit <gb> --json
  ia catalog diff [--file feed.json]
  ia catalog sync --file feed.json [--sig file] [--public-key file] [--accept]
  ia queue add <id> | ia queue add --from-plan
  ia queue status --json
  ia queue start [--dry-run]
  ia queue pause | ia queue resume
  ia verify --json [--failed]
  ia export-script --shell bash|pwsh
  ia serve --host 127.0.0.1 --port 7788 [--api-only]
  ia mcp

Scans, plans, and verifies work offline. Only queue start downloads.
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
  if (command === "serve") {
    await serve(await resolveRoot(flags), flags);
    return;
  }

  const root = await resolveRoot(flags);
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
    const plan = await buildPlan(root, flags);
    await writeJson(path.join(root, "plan.json"), plan);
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
  if (command === "queue") {
    const code = await queueCommand(root, args[0] ?? "status", args.slice(1), flags, json);
    if (code) process.exitCode = code;
    return;
  }
  if (command === "verify") {
    const report = await verifyArmory(root);
    const body = flags.failed
      ? { ...report, passed: report.passed, missing: report.missing, changed: report.changed, extra: [] }
      : report;
    emit(json, body, report.ok ? `Verified ${report.passed} files` : `Verify failed: ${report.missing.length} missing, ${report.changed.length} changed`);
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
    const job = addCatalogJob(queue, root, item);
    await writeJson(path.join(root, "queue.json"), queue);
    emit(json, job, `Queued ${job.id}`);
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
