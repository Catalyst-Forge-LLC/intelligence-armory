import { spawn } from "node:child_process";
import { readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { shellJoin } from "./commands.js";
import { findPack, openPacks, packRelativeDir } from "./packs.js";
import { armoryRelative, insideRoot } from "./paths.js";
import { listRuns, requireArchived, startTrackedRun, stopRuns } from "./run.js";
import type { CheckedFile, RunRecord } from "./types.js";
import { RUNS_SCHEMA } from "./types.js";

/**
 * Flags checked against kiwix-tools 3.8.2 (tag 3.8.2, 2026-03-02).
 *
 * kiwix-serve usage in src/server/kiwix-serve.cpp:
 *   kiwix-serve [options] ZIMPATH ...
 *   kiwix-serve [options] (-l | --library) LIBRARYPATH
 *   --address= defaults to `all` (every interface). Loopback has to be passed.
 *   --port= defaults to 80.
 *   --library is a flag; the library path is the following argument, not --library=PATH.
 *
 * kiwix-manage usage in src/manager/kiwix-manage.cpp:
 *   kiwix-manage LIBRARYPATH add ZIMPATH ...
 *   The library file is created when it does not exist yet.
 *
 * The process is recorded with startTrackedRun, the same runs.json tracker `ia run` uses.
 * `kind` and `backend` are `kiwix`. ia endpoints lists that row and leaves it out of ollanet.hosts.
 */

export const KIWIX_CATALOG_ID = "http:kiwix.org/kiwix-tools";
export const KIWIX_PORT = 8080;
export const KIWIX_HOST = "127.0.0.1";

const LIBRARY_REL = "logs/kiwix-library.xml";

export interface KiwixOptions {
  port?: number | string;
  host?: string;
  /** Pack ids, for example `zim:wikipedia_en_all_nopic`. */
  packs?: string[];
  /** ZIM paths inside the armory. Absolute, or relative to the armory root. */
  zims?: string[];
  /** Write logs/kiwix-library.xml with kiwix-manage and pass --library. Default true. */
  library?: boolean;
  dryRun?: boolean;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  arch?: string;
}

export interface KiwixPlan {
  dry_run: true;
  catalog_id: typeof KIWIX_CATALOG_ID;
  runtime_catalog_id: typeof KIWIX_CATALOG_ID;
  binary: string;
  binary_absolute: string;
  manage: string | null;
  manage_absolute: string | null;
  argv: string[];
  manage_argv: string[] | null;
  library: string | null;
  zims: string[];
  host: typeof KIWIX_HOST;
  port: number;
  endpoint: string;
  command: string;
  manage_command: string | null;
  checked: CheckedFile[];
}


export function scoreKiwixBinary(rel: string, role: "serve" | "manage", platform: NodeJS.Platform, arch: string): number {
  const name = rel.split("/").pop() ?? "";
  if (name !== binaryFileName(role, platform)) return 0;
  let score = 10;
  const token = platformToken(platform, arch);
  if (token && rel.toLowerCase().includes(token)) score += 50;
  return score;
}

/** Argv after the binary. Address is never left at kiwix-serve's default of `all`. */
export function kiwixServeArgs(port: number, library: string | null, zims: string[]): string[] {
  const args = [`--address=${KIWIX_HOST}`, `--port=${port}`];
  if (library) args.push("--library", library);
  else args.push(...zims);
  return args;
}

export function kiwixManageArgs(library: string, zims: string[]): string[] {
  return [library, "add", ...zims];
}

export function isKiwixPlan(value: KiwixPlan | RunRecord): value is KiwixPlan {
  return "dry_run" in value;
}

export async function planKiwix(root: string, opts: KiwixOptions = {}): Promise<KiwixPlan> {
  const host = opts.host ?? KIWIX_HOST;
  if (host !== KIWIX_HOST) {
    throw new Error(`kiwix-serve listens on ${KIWIX_HOST} only`);
  }
  const port = parsePort(opts.port, KIWIX_PORT);
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  const useLibrary = opts.library !== false;
  const zims = await selectZims(root, opts);
  const serve = await findBinary(root, "serve", platform, arch);
  const manage = useLibrary ? await findBinary(root, "manage", platform, arch) : null;
  const checked: CheckedFile[] = [];
  checked.push(await requireArchived(root, serve.absolute, "binary"));
  if (manage) checked.push(await requireArchived(root, manage.absolute, "binary"));
  for (const zim of zims) checked.push(await requireArchived(root, zim, "weight"));
  const libraryAbs = useLibrary ? path.join(root, ...LIBRARY_REL.split("/")) : null;
  const zimRel = zims.map((file) => mustRelative(root, file));
  const serveArgs = kiwixServeArgs(port, libraryAbs, zims);
  const manageArgs = libraryAbs ? kiwixManageArgs(libraryAbs, zims) : null;
  const endpoint = `http://${KIWIX_HOST}:${port}/`;
  return {
    dry_run: true,
    catalog_id: KIWIX_CATALOG_ID,
    runtime_catalog_id: KIWIX_CATALOG_ID,
    binary: serve.relative,
    binary_absolute: serve.absolute,
    manage: manage?.relative ?? null,
    manage_absolute: manage?.absolute ?? null,
    argv: [serve.absolute, ...serveArgs],
    manage_argv: manage && manageArgs ? [manage.absolute, ...manageArgs] : null,
    library: libraryAbs ? LIBRARY_REL : null,
    zims: zimRel,
    host: KIWIX_HOST,
    port,
    endpoint,
    command: shellJoin([serve.absolute, ...serveArgs], {}),
    manage_command: manage && manageArgs ? shellJoin([manage.absolute, ...manageArgs], {}) : null,
    checked,
  };
}

export async function startKiwix(root: string, opts: KiwixOptions = {}): Promise<KiwixPlan | RunRecord> {
  const plan = await planKiwix(root, opts);
  if (opts.dryRun) return plan;
  if (plan.manage_argv && plan.library) {
    await rm(path.join(root, ...plan.library.split("/")), { force: true });
    await runManage(plan.manage_argv, root);
  }
  const model = plan.zims.length === 1 ? (plan.zims[0]?.split("/").pop() ?? "kiwix") : `${plan.zims.length} zims`;
  return startTrackedRun(root, {
    catalog_id: plan.catalog_id,
    model,
    alias: null,
    runtime: "kiwix",
    runtime_catalog_id: plan.runtime_catalog_id,
    binary: plan.binary,
    binary_absolute: plan.binary_absolute,
    argv: plan.argv,
    env: {},
    host: plan.host,
    port: plan.port,
    endpoint: plan.endpoint,
    backend: "kiwix",
    kind: "kiwix",
    checked: plan.checked,
  }, { readyTimeoutMs: opts.timeoutMs ?? 15_000 });
}

export async function listKiwix(root: string): Promise<{ schema: typeof RUNS_SCHEMA; runs: RunRecord[] }> {
  const file = await listRuns(root);
  return { schema: file.schema, runs: file.runs.filter(isKiwixRun) };
}

export async function stopKiwix(root: string, id?: string): Promise<{ stopped: RunRecord[] }> {
  const file = await listRuns(root);
  const running = file.runs.filter((run) => isKiwixRun(run) && (run.state === "running" || run.state === "starting"));
  const targets = id ? running.filter((run) => run.id === id || run.catalog_id === id) : running;
  if (targets.length === 0) {
    if (id) {
      const other = file.runs.find((run) => run.id === id || run.catalog_id === id);
      if (other && !isKiwixRun(other)) {
        throw new Error(`ia kiwix --stop only stops Kiwix. ${id} is ${other.runtime}.`);
      }
      throw new Error(`No running Kiwix server ${id}`);
    }
    return { stopped: [] };
  }
  const stopped: RunRecord[] = [];
  for (const run of targets) {
    const result = await stopRuns(root, run.id);
    stopped.push(...result.stopped);
  }
  return { stopped };
}

function isKiwixRun(run: RunRecord): boolean {
  return run.runtime === "kiwix" || run.kind === "kiwix";
}

export function formatKiwixPlan(plan: KiwixPlan): string {
  const lines = [
    "dry-run",
    `binary: ${plan.binary}`,
    `endpoint: ${plan.endpoint}`,
    `zims: ${plan.zims.length}`,
    ...plan.zims.map((zim) => `  ${zim}`),
  ];
  if (plan.manage_command) lines.push(plan.manage_command);
  lines.push(plan.command);
  return lines.join("\n");
}

export function formatKiwixRuns(runs: readonly RunRecord[]): string {
  if (runs.length === 0) return "No Kiwix server";
  return runs
    .map((run) => `${run.state}\t${run.id}\t${run.endpoint}\tpid ${run.pid ?? ""}\t${run.model}`)
    .join("\n");
}

function binaryFileName(role: "serve" | "manage", platform: NodeJS.Platform): string {
  const base = role === "serve" ? "kiwix-serve" : "kiwix-manage";
  return platform === "win32" ? `${base}.exe` : base;
}

function platformToken(platform: NodeJS.Platform, arch: string): string {
  if (platform === "linux" && arch === "x64") return "linux-x86_64";
  if (platform === "linux" && arch === "arm64") return "linux-aarch64";
  if (platform === "darwin" && arch === "arm64") return "macos-arm64";
  if (platform === "darwin" && arch === "x64") return "macos-x86_64";
  if (platform === "win32" && arch === "x64") return "win-x86_64";
  return "";
}

async function selectZims(root: string, opts: KiwixOptions): Promise<string[]> {
  if (opts.zims?.length && opts.packs?.length) {
    throw new Error("Pass --pack or --zim, not both");
  }
  if (opts.zims?.length) {
    const files: string[] = [];
    for (const value of opts.zims) {
      const abs = await resolveInside(root, value);
      if (!abs.toLowerCase().endsWith(".zim")) throw new Error(`not a ZIM file: ${value}`);
      files.push(abs);
    }
    return files;
  }
  if (opts.packs?.length) {
    const { packs } = await openPacks(root);
    const files: string[] = [];
    for (const id of opts.packs) {
      const item = findPack(packs, id);
      if (!item) throw new Error(`Unknown pack id ${id}`);
      if (!item.serves.includes("kiwix-serve")) throw new Error(`${id} is not served by kiwix-serve`);
      const dir = path.join(root, ...packRelativeDir(item).split("/"));
      const found = await walkZims(dir);
      if (found.length === 0) {
        throw new Error(`not downloaded: ${id} has no .zim file under ${packRelativeDir(item)}`);
      }
      files.push(...found);
    }
    return files;
  }
  const found = await walkZims(path.join(root, "knowledge"));
  if (found.length === 0) throw new Error("not downloaded: no .zim files under knowledge/");
  return found;
}

async function walkZims(dir: string): Promise<string[]> {
  const out: string[] = [];
  await walk(dir, out);
  return out.sort();
}

async function walk(dir: string, out: string[]): Promise<void> {
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const ent of names) {
    if (ent.name.endsWith(".partial") || ent.name.endsWith(".tmp")) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(abs, out);
    else if (ent.isFile() && ent.name.toLowerCase().endsWith(".zim")) out.push(abs);
  }
}

interface Located {
  absolute: string;
  relative: string;
}

async function findBinary(root: string, role: "serve" | "manage", platform: NodeJS.Platform, arch: string): Promise<Located> {
  const base = path.join(root, "runtimes", "bin");
  const files = await walkFiles(root, base);
  let best: { score: number; file: Located } | null = null;
  let archives = 0;
  for (const file of files) {
    if (isArchive(file.relative)) {
      archives += 1;
      continue;
    }
    const score = scoreKiwixBinary(file.relative, role, platform, arch);
    if (score <= 0) continue;
    if (!best || score > best.score) best = { score, file };
  }
  if (!best) {
    const name = binaryFileName(role, platform);
    const hint = archives
      ? ` Archives under runtimes/bin are not launched; extract the one for this machine.`
      : ` Queue ${KIWIX_CATALOG_ID} and extract the archive for this machine.`;
    throw new Error(`not downloaded: ${name} is not under runtimes/bin.${hint}`);
  }
  return best.file;
}

function isArchive(rel: string): boolean {
  const lower = rel.toLowerCase();
  return lower.endsWith(".tar.gz") || lower.endsWith(".tgz") || lower.endsWith(".zip") || lower.endsWith(".7z") || lower.endsWith(".xz");
}

async function walkFiles(root: string, dir: string, depth = 0): Promise<Located[]> {
  if (depth > 8) return [];
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const out: Located[] = [];
  for (const ent of names) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...await walkFiles(root, abs, depth + 1));
    else if (ent.isFile()) {
      const rel = armoryRelative(root, abs);
      if (!rel) continue;
      out.push({ absolute: abs, relative: rel });
    }
  }
  return out;
}

function mustRelative(root: string, absolute: string): string {
  const rel = armoryRelative(root, absolute);
  if (!rel) throw new Error(`not downloaded: ${absolute} is outside the armory`);
  return rel;
}

async function resolveInside(root: string, value: string): Promise<string> {
  const absolute = path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, value);
  if (!insideRoot(root, absolute)) throw new Error(`path is outside the armory: ${value}`);
  let real = absolute;
  try {
    real = await realpath(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (!insideRoot(root, real)) throw new Error(`path is outside the armory: ${value}`);
  return real;
}

function parsePort(value: number | string | undefined, fallback: number): number {
  if (value == null || value === "") return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be an integer from 1 to 65535");
  return port;
}

function runManage(argv: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0] ?? "", argv.slice(1), { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let err = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString("utf8")).slice(-4000);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(err.trim() ? `kiwix-manage exited ${code}: ${err.trim()}` : `kiwix-manage exited ${code}`));
    });
  });
}

