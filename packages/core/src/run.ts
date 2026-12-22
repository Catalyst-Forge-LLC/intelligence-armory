import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { loadArmory, readLocal } from "./armory.js";
import { mergeCatalog, readCatalog } from "./catalog.js";
import { powershellJoin, shellJoin } from "./commands.js";
import { hashFile } from "./download.js";
import { nowIso, readJson, withFileLock, writeAtomic } from "./jsonfile.js";
import { armoryRelative, insideRoot, manifestCompareKey } from "./paths.js";
import { findItem } from "./plan.js";
import { ensureOllamaListening, ollamaListenTarget, QueuePaused, tcpOpen, waitForTcp } from "./queue.js";
import { isCloudProxyTag } from "./scan.js";
import type { CatalogFile, CatalogItem, CheckedFile, RunBackend, RunPlan, RunRecord, RunRuntime, RunsFile, VerifyCheck } from "./types.js";
import { RUNS_SCHEMA } from "./types.js";
import { parseManifest, type ManifestRow } from "./verify.js";

/** Weights at or under this size are re-hashed. Larger ones must match the recorded size. */
export const HASH_WEIGHT_MAX = 64 * 1024 * 1024;

const LLAMA_PORT = 8080;
const ENDPOINT_NOTE =
  "The process inherits the current environment. env lists only the variables ia sets. " +
  "The runtime binary is re-hashed against manifests/SHA256SUMS. " +
  "Weight files at or under 64 MB are re-hashed; larger weights must match the recorded size. ia verify re-hashes those.";

export interface RunOptions {
  catalogId: string;
  runtime?: string;
  alias?: string;
  port?: number | string;
  host?: string;
  file?: string;
  /** A companion file for pictures. Checked against the manifest like the model itself. llama.cpp only. */
  mmproj?: string;
  /** Added after the model flags. llama.cpp only. */
  extraArgs?: string[];
  dryRun?: boolean;
  /** When false, return once the process is spawned. The record stays `starting` until the port opens. */
  wait?: boolean;
  readyTimeoutMs?: number;
  platform?: NodeJS.Platform;
  arch?: string;
  signal?: AbortSignal;
  now?: string;
}

export function emptyRuns(): RunsFile {
  return { schema: RUNS_SCHEMA, runs: [] };
}

export function scoreRuntimeBinary(rel: string, runtime: RunRuntime, platform: NodeJS.Platform, arch: string): number {
  const normalized = rel.replace(/\\/g, "/").toLowerCase();
  const base = normalized.split("/").pop() ?? "";
  const expected = binaryName(runtime, platform);
  if (base !== expected) return -100;
  let score = 10;
  const win = normalized.includes("win");
  const mac = normalized.includes("macos") || normalized.includes("darwin");
  const linux = normalized.includes("ubuntu") || normalized.includes("linux");
  if (platform === "win32") {
    if (win) score += 5;
    if (normalized.includes("cuda")) score += 1;
    if (mac || linux) score -= 20;
  } else if (platform === "darwin") {
    if (mac) score += 5;
    if (arch === "arm64" && normalized.includes("arm64")) score += 2;
    if ((arch === "x64" || arch === "x86_64") && (normalized.includes("x64") || normalized.includes("x86_64"))) score += 1;
    if (win || linux) score -= 20;
  } else {
    if (linux) score += 5;
    if (win || mac) score -= 20;
  }
  score -= normalized.split("/").length * 0.01;
  return score;
}

export function llamaServerArgv(binary: string, modelFile: string, port: number, alias: string): string[] {
  return [binary, "--host", "127.0.0.1", "--port", String(port), "-m", modelFile, "--alias", alias];
}

export function ollamaServeArgv(binary: string): string[] {
  return [binary, "serve"];
}

export function ollamaServeEnv(modelsDir: string, port: number): Record<string, string> {
  return {
    OLLAMA_HOST: `127.0.0.1:${port}`,
    OLLAMA_MODELS: modelsDir,
  };
}

export function formatRunCommand(argv: string[], env: Record<string, string>, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return powershellJoin(argv, env).join("\n");
  return shellJoin(argv, env);
}

export function openaiBase(host: string, port: number): string {
  return `http://${host}:${port}/v1`;
}

export async function planRun(root: string, opts: RunOptions): Promise<RunPlan> {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const host = (opts.host ?? "127.0.0.1").trim();
  assertLoopback(host);
  const catalog = await mergedCatalog(root);
  const item = findItem(catalog, opts.catalogId);
  if (!item) throw new Error(`Unknown catalog id ${opts.catalogId}`);
  if (item.kind !== "model") {
    throw new Error(`ia run starts a model. ${item.id} is a ${item.kind}. Pass a model id whose runtimes field lists llama.cpp or ollama.`);
  }
  if (item.cloud_proxy) throw new Error(`${item.id} is a cloud proxy. ia run does not start it.`);
  const runtime = await selectRuntime(root, catalog, item, opts, platform, arch, host);
  return runtime;
}

/** Fields shared by ia run and ia kiwix when a verified binary is spawned and recorded in runs.json. */
export interface TrackedRunInput {
  catalog_id: string;
  model: string;
  alias: string | null;
  runtime: RunRuntime;
  runtime_catalog_id: string;
  binary: string;
  binary_absolute: string;
  argv: string[];
  env: Record<string, string>;
  host: string;
  port: number;
  endpoint: string;
  backend: RunBackend;
  kind: string;
  checked: CheckedFile[];
  cwd?: string;
}

/**
 * Spawn `input.argv`, record it in runs.json, and wait until the port accepts connections.
 * ia run and ia kiwix both use this. The binary and the files in `checked` must already be verified.
 */
export async function startTrackedRun(
  root: string,
  input: TrackedRunInput,
  opts: { readyTimeoutMs?: number; signal?: AbortSignal; now?: string; wait?: boolean } = {},
): Promise<RunRecord> {
  assertLoopback(input.host);
  if (opts.signal?.aborted) throw new Error("aborted");
  await reconcileRuns(root);
  await assertNotActive(root, input);
  if (await tcpOpen(input.host, input.port, 250)) {
    throw new Error(`${input.host}:${input.port} is already accepting connections. ia run will not start a second server on that port. Pass --port, or ia run --stop the run that holds it.`);
  }
  const now = opts.now ?? nowIso();
  const id = runId(input.catalog_id, input.port);
  const logRel = `logs/runs/${id}.log`;
  const logAbs = path.join(root, ...logRel.split("/"));
  await mkdir(path.dirname(logAbs), { recursive: true });
  const record: RunRecord = {
    id,
    catalog_id: input.catalog_id,
    model: input.model,
    alias: input.alias,
    runtime: input.runtime,
    runtime_catalog_id: input.runtime_catalog_id,
    binary: input.binary,
    argv: input.argv,
    env: input.env,
    host: input.host,
    port: input.port,
    endpoint: input.endpoint,
    backend: input.backend,
    kind: input.kind,
    pid: null,
    state: "starting",
    started_at: now,
    stopped_at: null,
    error: null,
    log: logRel,
    checked: input.checked,
  };
  const launched = launch(input.argv, input.env, input.binary_absolute, input.cwd ?? root, logAbs);
  record.pid = launched.pid;
  try {
    await insertRun(root, record);
  } catch (error) {
    launched.kill();
    throw error;
  }
  const ready = waitUntilReady(root, record, launched, opts.readyTimeoutMs ?? 120_000, opts.signal);
  if (opts.wait === false) {
    void ready.catch(() => undefined);
    return { ...record };
  }
  return ready;
}

export async function startRun(root: string, opts: RunOptions): Promise<RunPlan | RunRecord> {
  const plan = await planRun(root, opts);
  if (opts.dryRun) return plan;
  return startTrackedRun(root, {
    catalog_id: plan.catalog_id,
    model: plan.model,
    alias: plan.alias,
    runtime: plan.runtime,
    runtime_catalog_id: plan.runtime_catalog_id,
    binary: plan.binary,
    binary_absolute: plan.binary_absolute,
    argv: plan.argv,
    env: plan.env,
    host: plan.host,
    port: plan.port,
    endpoint: plan.endpoint,
    backend: plan.backend,
    kind: plan.kind,
    checked: plan.checked,
  }, opts);
}

/** Re-hash a binary, or size-check a larger archived file, against manifests/SHA256SUMS. */
export async function requireArchived(root: string, absolute: string, mode: "binary" | "weight"): Promise<CheckedFile> {
  return assertArchived(root, absolute, await manifestMap(root), mode);
}

export async function listRuns(root: string): Promise<RunsFile> {
  return reconcileRuns(root);
}

export async function stopRuns(root: string, id?: string): Promise<{ stopped: RunRecord[] }> {
  const file = await reconcileRuns(root);
  const matches = file.runs.filter((run) => {
    if (run.state !== "running" && run.state !== "starting") return false;
    if (!id) return true;
    return run.id === id || run.catalog_id === id;
  });
  if (id && matches.length === 0) {
    const known = file.runs.some((run) => run.id === id || run.catalog_id === id);
    if (!known) throw new Error(`No run ${id}`);
    return { stopped: [] };
  }
  const stopped: RunRecord[] = [];
  for (const run of matches) {
    if (run.pid) await stopPid(run.pid);
    const next = await updateRun(root, run.id, (row) => {
      row.state = "stopped";
      row.stopped_at = nowIso();
      row.error = null;
    });
    if (next) stopped.push(next);
  }
  return { stopped };
}

export async function readRuns(root: string): Promise<RunsFile> {
  return readRunsFile(root);
}

function binaryName(runtime: RunRuntime, platform: NodeJS.Platform): string {
  const exe = platform === "win32";
  if (runtime === "llama.cpp") return exe ? "llama-server.exe" : "llama-server";
  if (runtime === "kiwix") return exe ? "kiwix-serve.exe" : "kiwix-serve";
  return exe ? "ollama.exe" : "ollama";
}

function assertLoopback(host: string): void {
  const folded = host.toLowerCase();
  if (folded !== "127.0.0.1" && folded !== "localhost" && folded !== "::1" && folded !== "[::1]") {
    throw new Error(`ia run binds loopback only. Refusing host ${host}.`);
  }
}

function launchKind(name: string): RunRuntime | null {
  const folded = name.trim().toLowerCase();
  if (folded === "llama.cpp" || folded === "llama-cpp" || folded === "llamacpp") return "llama.cpp";
  if (folded === "ollama") return "ollama";
  return null;
}

async function selectRuntime(
  root: string,
  catalog: CatalogFile,
  item: CatalogItem,
  opts: RunOptions,
  platform: NodeJS.Platform,
  arch: string,
  host: string,
): Promise<RunPlan> {
  const requested = opts.runtime?.trim();
  if (requested) {
    const hit = item.runtimes.find((name) => name.toLowerCase() === requested.toLowerCase());
    if (!hit) {
      throw new Error(`${item.id} does not list runtime ${requested}. It lists ${item.runtimes.join(", ") || "none"}.`);
    }
    const kind = launchKind(hit);
    if (!kind) throw new Error(`ia run starts llama-server or the archive Ollama. It does not launch ${hit}.`);
    return planOne(root, catalog, item, kind, opts, platform, arch, host);
  }
  const kinds: RunRuntime[] = [];
  for (const name of item.runtimes) {
    const kind = launchKind(name);
    if (kind && !kinds.includes(kind)) kinds.push(kind);
  }
  if (kinds.length === 0) {
    const listed = item.runtimes.join(", ") || "no runtimes";
    throw new Error(`ia run starts llama-server or the archive Ollama on loopback. ${item.id} lists ${listed}.`);
  }
  const errors: string[] = [];
  for (const kind of kinds) {
    try {
      return await planOne(root, catalog, item, kind, opts, platform, arch, host);
    } catch (error) {
      errors.push(`${kind}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Could not plan a run for ${item.id}.\n${errors.join("\n")}`);
}

async function planOne(
  root: string,
  catalog: CatalogFile,
  item: CatalogItem,
  runtime: RunRuntime,
  opts: RunOptions,
  platform: NodeJS.Platform,
  arch: string,
  host: string,
): Promise<RunPlan> {
  const runtimeItem = findRuntimeItem(catalog, runtime);
  const located = await findBinary(root, runtime, runtimeItem, platform, arch);
  const manifest = await manifestMap(root);
  const checked: CheckedFile[] = [await assertArchived(root, located.absolute, manifest, "binary")];
  const cwd = path.resolve(root);
  if (runtime === "llama.cpp") {
    const modelFile = await resolveGguf(root, item, opts.file);
    const weight = await assertArchived(root, modelFile.absolute, manifest, "weight");
    checked.push(weight);
    for (const extra of modelFile.siblings) {
      checked.push(await assertArchived(root, extra, manifest, "weight"));
    }
    const port = parsePort(opts.port, LLAMA_PORT);
    const alias = (opts.alias?.trim() || item.family || item.id).trim();
    if (opts.mmproj) checked.push(await assertArchived(root, opts.mmproj, manifest, "weight"));
    const argv = [
      ...llamaServerArgv(located.absolute, modelFile.absolute, port, alias),
      ...(opts.mmproj ? ["--mmproj", opts.mmproj] : []),
      ...(opts.extraArgs ?? []),
    ];
    return finishPlan({
      item,
      runtime,
      runtimeCatalogId: located.catalogId,
      binary: located.relative,
      binaryAbsolute: located.absolute,
      argv,
      env: {},
      cwd,
      host,
      port,
      model: alias,
      alias,
      backend: "openai",
      kind: "llama-server",
      checked,
      platform,
    });
  }
  const tag = item.source.tag?.trim();
  if (item.source.type !== "ollama" || !tag) {
    throw new Error(`the archive Ollama serves a tag already in weights/ollama. ${item.id} is not an Ollama catalog item. Use --runtime llama.cpp for a GGUF.`);
  }
  const store = await ollamaStore(root);
  const modelFiles = await resolveOllamaTag(store, tag);
  for (const file of modelFiles) checked.push(await assertArchived(root, file, manifest, "weight"));
  const config = await loadArmory(root);
  const archive = ollamaListenTarget({ OLLAMA_HOST: config.archive_ollama?.host || "127.0.0.1:11435" });
  if (opts.port == null && !isLoopbackHost(archive.host)) {
    throw new Error(`archive_ollama.host is ${config.archive_ollama.host}. ia run binds loopback only.`);
  }
  const port = parsePort(opts.port, archive.port);
  const env = ollamaServeEnv(store, port);
  const argv = ollamaServeArgv(located.absolute);
  const alias = opts.alias?.trim() || null;
  return finishPlan({
    item,
    runtime,
    runtimeCatalogId: located.catalogId,
    binary: located.relative,
    binaryAbsolute: located.absolute,
    argv,
    env,
    cwd,
    host,
    port,
    model: tag,
    alias,
    backend: "ollama",
    kind: "ollama",
    checked,
    platform,
  });
}

function finishPlan(input: {
  item: CatalogItem;
  runtime: RunRuntime;
  runtimeCatalogId: string;
  binary: string;
  binaryAbsolute: string;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  host: string;
  port: number;
  model: string;
  alias: string | null;
  backend: RunPlan["backend"];
  kind: string;
  checked: CheckedFile[];
  platform: NodeJS.Platform;
}): RunPlan {
  return {
    dry_run: true,
    catalog_id: input.item.id,
    model: input.model,
    alias: input.alias,
    runtime: input.runtime,
    runtime_catalog_id: input.runtimeCatalogId,
    binary: input.binary,
    binary_absolute: input.binaryAbsolute,
    argv: input.argv,
    env: input.env,
    cwd: input.cwd,
    host: input.host,
    port: input.port,
    endpoint: openaiBase(input.host, input.port),
    backend: input.backend,
    kind: input.kind,
    command: formatRunCommand(input.argv, input.env, input.platform),
    checked: input.checked,
    note: ENDPOINT_NOTE,
  };
}

function findRuntimeItem(catalog: CatalogFile, runtime: RunRuntime): CatalogItem | undefined {
  const id = runtime === "llama.cpp" ? "git:ggml-org/llama.cpp:bin" : "git:ollama/ollama:bin";
  return catalog.items.find((item) => item.id === id);
}

interface LocatedBinary {
  absolute: string;
  relative: string;
  catalogId: string;
}

async function findBinary(
  root: string,
  runtime: RunRuntime,
  runtimeItem: CatalogItem | undefined,
  platform: NodeJS.Platform,
  arch: string,
): Promise<LocatedBinary> {
  const dest = runtimeItem?.source.releases?.find((release) => release.dest)?.dest ?? (runtime === "llama.cpp" ? "llama.cpp" : "ollama");
  const catalogId = runtimeItem?.id ?? (runtime === "llama.cpp" ? "git:ggml-org/llama.cpp:bin" : "git:ollama/ollama:bin");
  const dir = path.join(root, "runtimes", "bin", dest);
  const expected = binaryName(runtime, platform);
  const files = await walkNames(dir, root);
  const candidates = files.filter((file) => {
    const base = file.relative.split("/").pop()?.toLowerCase() ?? "";
    return base === "llama-server" || base === "llama-server.exe" || base === "ollama" || base === "ollama.exe";
  });
  const ranked = candidates
    .map((file) => ({ ...file, score: scoreRuntimeBinary(file.relative, runtime, platform, arch) }))
    .filter((file) => file.score > -100)
    .sort((a, b) => b.score - a.score || a.relative.localeCompare(b.relative));
  const match = ranked.find((file) => file.score >= 0);
  if (!match) {
    const archives = files
      .map((file) => file.relative)
      .filter((rel) => isArchive(rel.split("/").pop() ?? ""));
    const wrong = ranked.filter((file) => file.score < 0).map((file) => file.relative);
    const lines = [
      `not downloaded: ${expected} is not under runtimes/bin/${dest}.`,
      `Catalog runtime: ${catalogId}. ia run uses that copy, not a binary on PATH.`,
    ];
    if (archives.length) lines.push(`Archives on disk (extract the build for this machine): ${archives.join(", ")}`);
    if (wrong.length) lines.push(`Found a binary for another platform: ${wrong.join(", ")}`);
    throw new Error(lines.join("\n"));
  }
  return { absolute: match.absolute, relative: match.relative, catalogId };
}

function isArchive(name: string): boolean {
  const folded = name.toLowerCase();
  return (
    folded.endsWith(".zip") ||
    folded.endsWith(".tar.gz") ||
    folded.endsWith(".tgz") ||
    folded.endsWith(".7z") ||
    folded.endsWith(".dmg") ||
    folded.endsWith(".msi") ||
    folded.endsWith(".appimage") ||
    folded === "ollamasetup.exe"
  );
}

interface WalkedFile {
  absolute: string;
  relative: string;
}

async function walkNames(dir: string, root: string, depth = 0): Promise<WalkedFile[]> {
  if (depth > 6) return [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const out: WalkedFile[] = [];
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      out.push(...(await walkNames(absolute, root, depth + 1)));
      continue;
    }
    if (!entry.isFile()) continue;
    const relative = armoryRelative(root, absolute);
    if (relative) out.push({ absolute, relative });
  }
  return out;
}

interface ResolvedGguf {
  absolute: string;
  siblings: string[];
}

async function resolveGguf(root: string, item: CatalogItem, file: string | undefined): Promise<ResolvedGguf> {
  if (file?.trim()) {
    const absolute = resolveInside(root, file.trim());
    if (!absolute.toLowerCase().endsWith(".gguf")) throw new Error(`--file must be a .gguf inside the armory: ${file}`);
    return { absolute, siblings: await splitSiblings(absolute) };
  }
  if (item.source.type === "ollama") {
    throw new Error(`llama-server needs a GGUF file. ${item.id} is an Ollama tag (${item.source.tag ?? item.id}). Use --runtime ollama, or pass --file with a GGUF inside the armory.`);
  }
  if (item.source.type !== "hf" || !item.source.repo) {
    throw new Error(`llama-server needs a GGUF file. ${item.id} has no Hugging Face repo and no --file.`);
  }
  const [org, name] = item.source.repo.split("/") as [string, string];
  const dir = path.join(root, "weights", "hf", org, name);
  const files = await walkNames(dir, root);
  const include = item.source.include ?? [];
  const repoRel = armoryRelative(root, dir) ?? "";
  const scored = files
    .filter((entry) => entry.relative.toLowerCase().endsWith(".gguf"))
    .map((entry) => {
      const rel = entry.relative.startsWith(`${repoRel}/`) ? entry.relative.slice(repoRel.length + 1) : entry.relative;
      return { ...entry, rel, score: scoreGguf(rel, include) };
    })
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
  if (scored.length === 0) {
    throw new Error(`not downloaded: no GGUF under weights/hf/${org}/${name}. Download ${item.id} and record a baseline before ia run.`);
  }
  const best = scored[0]!;
  const ties = scored.filter((entry) => entry.score === best.score);
  if (ties.length > 1) {
    const sizes = await Promise.all(ties.map(async (entry) => ({ entry, size: (await stat(entry.absolute)).size })));
    sizes.sort((a, b) => b.size - a.size || a.entry.rel.localeCompare(b.entry.rel));
    if (sizes[0] && sizes[1] && sizes[0].size === sizes[1].size) {
      throw new Error(`More than one GGUF matches ${item.id}: ${ties.map((entry) => entry.rel).join(", ")}. Pass --file.`);
    }
    const chosen = sizes[0]!.entry;
    return { absolute: chosen.absolute, siblings: await splitSiblings(chosen.absolute) };
  }
  return { absolute: best.absolute, siblings: await splitSiblings(best.absolute) };
}

export function scoreGguf(rel: string, include: string[]): number {
  const norm = rel.replace(/\\/g, "/");
  const base = norm.split("/").pop()?.toLowerCase() ?? "";
  if (!base.endsWith(".gguf")) return -100;
  let score = 0;
  if (include.length === 0 || include.some((pattern) => globMatch(pattern, norm))) score += 10;
  else score -= 5;
  if (base.includes("mmproj")) score -= 30;
  if (base.includes("mtp-") || base.startsWith("mtp") || norm.toLowerCase().includes("/mtp/")) score -= 30;
  const shard = /-(\d+)-of-(\d+)\.gguf$/i.exec(base);
  if (shard?.[1]) {
    const index = Number(shard[1]);
    if (index === 1) score += 4;
    else score -= 10;
  }
  return score;
}

function globMatch(pattern: string, rel: string): boolean {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${source}$`, "i").test(rel.replace(/\\/g, "/"));
}

async function splitSiblings(file: string): Promise<string[]> {
  const base = path.basename(file);
  const match = /^(.*)-(\d+)-of-(\d+)\.gguf$/i.exec(base);
  if (!match?.[1] || !match[3]) return [];
  const total = Number(match[3]);
  const width = match[2]?.length ?? 0;
  const siblings: string[] = [];
  for (let index = 1; index <= total; index += 1) {
    const name = `${match[1]}-${String(index).padStart(width, "0")}-of-${match[3]}.gguf`;
    if (name.toLowerCase() === base.toLowerCase()) continue;
    siblings.push(path.join(path.dirname(file), name));
  }
  return siblings;
}

async function ollamaStore(root: string): Promise<string> {
  const config = await loadArmory(root);
  const configured = config.archive_ollama?.models || "weights/ollama";
  return resolveInside(root, configured);
}

async function resolveOllamaTag(store: string, tag: string): Promise<string[]> {
  const split = tag.indexOf(":");
  if (split <= 0 || split === tag.length - 1) throw new Error(`not an Ollama tag: ${tag}`);
  const model = tag.slice(0, split);
  const version = tag.slice(split + 1);
  const registry = path.join(store, "manifests", "registry.ollama.ai");
  const candidates = [path.join(registry, "library", ...model.split("/"), version), path.join(registry, ...model.split("/"), version)];
  let manifestPath: string | null = null;
  for (const candidate of candidates) {
    try {
      const info = await stat(candidate);
      if (info.isFile()) {
        manifestPath = candidate;
        break;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (!manifestPath) {
    throw new Error(`not downloaded: Ollama tag ${tag} is not in ${store}. Expected manifests/registry.ollama.ai/library/${model}/${version}.`);
  }
  let manifest: { layers?: Array<{ mediaType?: string; digest?: string; size?: number; from?: string }>; config?: { digest?: string }; remote_host?: string; remote_model?: string; remote?: unknown };
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8")) as typeof manifest;
  } catch {
    throw new Error(`not downloaded: Ollama manifest for ${tag} is not valid JSON.`);
  }
  if (isCloudProxyTag(model, version, manifest)) {
    throw new Error(`${tag} is a cloud proxy. ia run does not start it.`);
  }
  const files = [manifestPath];
  const digests = new Set<string>();
  for (const layer of manifest.layers ?? []) {
    if (layer.digest) digests.add(layer.digest);
  }
  if (manifest.config?.digest) digests.add(manifest.config.digest);
  for (const digest of digests) {
    const blob = path.join(store, "blobs", digest.replace(":", "-"));
    try {
      const info = await stat(blob);
      if (!info.isFile()) throw new Error(`not downloaded: blob ${digest} for ${tag} is not a file.`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(`not downloaded: blob ${digest} for ${tag} is missing from weights/ollama/blobs.`);
      }
      throw error;
    }
    files.push(blob);
  }
  return files;
}

async function manifestMap(root: string): Promise<Map<string, ManifestRow>> {
  const file = path.join(root, "manifests", "SHA256SUMS");
  let text = "";
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const map = new Map<string, ManifestRow>();
  if (!text.trim()) return map;
  for (const row of parseManifest(text)) map.set(manifestCompareKey(row.path), row);
  return map;
}

async function assertArchived(
  root: string,
  absolute: string,
  map: Map<string, ManifestRow>,
  mode: "binary" | "weight",
): Promise<CheckedFile> {
  const rel = armoryRelative(root, absolute);
  if (!rel) throw new Error(`not downloaded: ${absolute} is outside the armory`);
  let info;
  try {
    info = await stat(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`not downloaded: ${rel} is not on disk`);
    throw error;
  }
  if (!info.isFile()) throw new Error(`not downloaded: ${rel} is not a file`);
  const row = map.get(manifestCompareKey(rel));
  if (!row) {
    throw new Error(`not verified: ${rel} has no row in manifests/SHA256SUMS. Run ia verify --baseline before starting it.`);
  }
  if (row.size != null && info.size !== row.size) {
    throw new Error(`not verified: ${rel} is ${info.size} bytes; manifests/SHA256SUMS records ${row.size}.`);
  }
  const hashIt = mode === "binary" || info.size <= HASH_WEIGHT_MAX;
  if (!hashIt) return { path: rel, check: "size" };
  const actual = await hashFile(absolute);
  if (actual !== row.sha256) throw new Error(`not verified: ${rel} sha256 does not match manifests/SHA256SUMS.`);
  return { path: rel, check: "sha256" };
}

function resolveInside(root: string, value: string): string {
  const absolute = path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, value);
  if (!insideRoot(root, absolute)) throw new Error(`path is outside the armory: ${value}`);
  return absolute;
}

function parsePort(value: number | string | undefined, fallback: number): number {
  if (value == null || value === "") return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`port must be an integer from 1 to 65535`);
  return port;
}

function isLoopbackHost(host: string): boolean {
  const folded = host.toLowerCase();
  return folded === "127.0.0.1" || folded === "localhost" || folded === "::1" || folded === "[::1]";
}

function runId(catalogId: string, port: number): string {
  const slug = catalogId.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 48);
  return `run-${slug || "model"}-${port}`;
}

interface Launched {
  pid: number;
  kill: () => void;
  error: () => Error | null;
}

function launch(argv: string[], env: Record<string, string>, binary: string, cwd: string, logAbs: string): Launched {
  const fd = openSync(logAbs, "a");
  let child: ChildProcess;
  let spawnError: Error | null = null;
  try {
    child = spawn(argv[0] ?? binary, argv.slice(1), {
      cwd,
      env: { ...process.env, ...env },
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
  } finally {
    closeSync(fd);
  }
  child.once("error", (error) => {
    spawnError = error;
  });
  child.unref();
  const pid = child.pid;
  if (!pid) throw new Error(`failed to start ${binary}`);
  return {
    pid,
    kill: () => killPid(pid),
    error: () => spawnError,
  };
}

async function waitUntilReady(root: string, record: RunRecord, launched: Launched, timeoutMs: number, signal?: AbortSignal): Promise<RunRecord> {
  // queue.ts delays are unref'd so a download cannot pin the process. This wait has to.
  const keepAlive = setInterval(() => {}, 1_000);
  try {
    if (record.runtime === "ollama") {
      await ensureOllamaListening({
        env: record.env,
        signal,
        probeTimeoutMs: 200,
        readyTimeoutMs: timeoutMs,
        launch: () => ({ kill: launched.kill, error: launched.error }),
      });
    } else {
      const ready = await waitForTcp(record.host, record.port, timeoutMs, () => {
        if (signal?.aborted) return new Error("aborted");
        return launched.error();
      });
      if (!ready) {
        const detail = await logTail(path.join(root, ...record.log.split("/")));
        const label = record.runtime === "kiwix" ? "kiwix-serve" : "llama-server";
        throw new Error(detail ? `${label} is not accepting connections on ${record.host}:${record.port}: ${detail}` : `${label} is not accepting connections on ${record.host}:${record.port}`);
      }
    }
    const updated = await updateRun(root, record.id, (run) => {
      run.state = "running";
      run.pid = launched.pid;
      run.error = null;
    });
    return updated ?? { ...record, state: "running", pid: launched.pid };
  } catch (error) {
    launched.kill();
    const aborted = signal?.aborted || error instanceof QueuePaused;
    const message = aborted ? "aborted" : error instanceof Error ? error.message : String(error);
    await updateRun(root, record.id, (run) => {
      run.state = "failed";
      run.stopped_at = nowIso();
      run.error = message;
      run.pid = launched.pid;
    });
    throw error;
  } finally {
    clearInterval(keepAlive);
  }
}

async function logTail(file: string): Promise<string> {
  try {
    const text = await readFile(file, "utf8");
    const line = text.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
    return line.slice(-300);
  } catch {
    return "";
  }
}

async function assertNotActive(root: string, plan: { catalog_id: string; host: string; port: number }): Promise<void> {
  const file = await readRunsFile(root);
  const same = file.runs.find((run) => run.catalog_id === plan.catalog_id && (run.state === "running" || run.state === "starting"));
  if (same) {
    throw new Error(`already running: ${same.id} at ${same.endpoint}. ia run --stop ${same.id} stops it.`);
  }
  const port = file.runs.find((run) => run.port === plan.port && run.host === plan.host && (run.state === "running" || run.state === "starting"));
  if (port) throw new Error(`port ${plan.port} is already used by ${port.id}. Pass --port.`);
}

export async function stopPid(pid: number): Promise<void> {
  killPid(pid);
  const deadline = Date.now() + 1_500;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (process.platform === "win32") return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* already exited */
  }
}

export function killPid(pid: number): void {
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    killer.unref();
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already exited */
    }
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function runsPath(root: string): string {
  return path.join(root, "runs.json");
}

function serialize(file: RunsFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

async function readRunsFile(root: string): Promise<RunsFile> {
  try {
    const file = await readJson<RunsFile>(runsPath(root));
    if (file.schema !== RUNS_SCHEMA || !Array.isArray(file.runs)) throw new Error("runs.json is not an ia.runs/1 document");
    return file;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyRuns();
    throw error;
  }
}

async function reconcileRuns(root: string): Promise<RunsFile> {
  const dest = runsPath(root);
  return withFileLock(dest, async () => {
    const file = await readRunsFile(root);
    let dirty = false;
    for (const run of file.runs) {
      if (run.state !== "running" && run.state !== "starting") continue;
      const alive = run.pid != null && pidAlive(run.pid);
      if (!alive) {
        run.state = "exited";
        run.stopped_at = nowIso();
        if (!run.error) run.error = "process is no longer running";
        dirty = true;
        continue;
      }
      if (run.state === "starting") {
        try {
          if (await tcpOpen(run.host, run.port, 200)) {
            run.state = "running";
            run.error = null;
            dirty = true;
          }
        } catch {
          /* leave it starting */
        }
      }
    }
    if (dirty) await writeAtomic(dest, serialize(file));
    return file;
  });
}

async function insertRun(root: string, run: RunRecord): Promise<void> {
  const dest = runsPath(root);
  await withFileLock(dest, async () => {
    const file = await readRunsFile(root);
    const other = file.runs.find((row) => row.id !== run.id && row.catalog_id === run.catalog_id && (row.state === "running" || row.state === "starting"));
    if (other) throw new Error(`already running: ${other.id} at ${other.endpoint}. ia run --stop ${other.id} stops it.`);
    const index = file.runs.findIndex((row) => row.id === run.id);
    if (index >= 0) file.runs[index] = run;
    else file.runs.push(run);
    await writeAtomic(dest, serialize(file));
  });
}

async function updateRun(root: string, id: string, patch: (run: RunRecord) => void): Promise<RunRecord | null> {
  const dest = runsPath(root);
  return withFileLock(dest, async () => {
    const file = await readRunsFile(root);
    const run = file.runs.find((row) => row.id === id);
    if (!run) return null;
    patch(run);
    await writeAtomic(dest, serialize(file));
    return structuredClone(run);
  });
}

async function mergedCatalog(root: string): Promise<CatalogFile> {
  return mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
}

