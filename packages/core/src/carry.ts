import { createReadStream, createWriteStream } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { loadArmory, readLocal, readQueue } from "./armory.js";
import { heldModels } from "./ask-models.js";
import { mergeCatalog, readCatalog } from "./catalog.js";
import { thisComputer, type KitGroup } from "./kit.js";
import { writeAtomic, writeJson } from "./jsonfile.js";
import { measurePackHoldings, packRelativeDir } from "./packs.js";
import { carryPapers, papersSize } from "./papers.js";
import { insideRoot, manifestCompareKey } from "./paths.js";
import { liveQueue } from "./queue.js";
import { openPacksWithRegions } from "./regions.js";
import { openOrInit } from "./setup.js";
import { machineFrom, openTools, toolBinary } from "./tools.js";
import { appendManifest, parseManifest } from "./verify.js";

/**
 * "Take it": a working copy of this armory on another drive. The copy is an
 * ordinary armory, so the app opens it with nothing to convert. Each file is
 * hashed as it is read and again from the new drive. Nothing on either drive
 * is deleted, and a file that is already there and the same size is kept.
 */

const FAT_LIMIT = 4 * 1024 ** 3 - 1;
/** Left clear so the drive can still be used. */
const SPARE = 500_000_000;

export interface CarryItem {
  id: string;
  name: string;
  group: KitGroup;
  bytes: number;
  /** Memory a model wants, so the person can judge the other computer. */
  memory_gb: number | null;
}

interface CarrySource extends CarryItem {
  dir: string;
}

async function treeFiles(dir: string): Promise<Array<{ abs: string; size: number }>> {
  const out: Array<{ abs: string; size: number }> = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === ".cache" || entry.name.endsWith(".partial") || entry.name.endsWith(".tmp")) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await treeFiles(abs));
    else {
      // The Linux runner keeps its libraries behind links. Follow them, because most sticks cannot hold a link.
      const info = await stat(abs).catch(() => null);
      if (info?.isFile()) out.push({ abs, size: info.size });
    }
  }
  return out;
}

async function sources(root: string): Promise<CarrySource[]> {
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const packs = await openPacksWithRegions(root);
  const queue = liveQueue(root) ?? await readQueue(root);
  const out: CarrySource[] = [];
  const add = async (row: Omit<CarrySource, "bytes">) => {
    const bytes = (await treeFiles(row.dir)).reduce((sum, file) => sum + file.size, 0);
    if (bytes > 0) out.push({ ...row, bytes });
  };
  for (const tool of await openTools(root, machineFrom(await thisComputer()))) {
    if (await toolBinary(root, tool)) await add({ id: tool.catalog_id, name: tool.name, group: "program", memory_gb: null, dir: path.join(root, "runtimes", "bin", tool.dest) });
  }
  const dirs = new Set<string>();
  for (const { item, dir } of await heldModels(root, catalog)) {
    // Two sizes of one model share a folder.
    if (dirs.has(dir)) continue;
    dirs.add(dir);
    await add({ id: item.id, name: item.name, group: "model", memory_gb: Math.ceil(item.memory_gb.comfortable + 4), dir });
  }
  const byId = new Map(packs.items.map((item) => [item.id, item]));
  for (const row of await measurePackHoldings(root, packs.items, queue.jobs)) {
    const item = byId.get(row.id);
    if (!item || row.status !== "present" || item.source.type === "git") continue;
    await add({ id: item.id, name: item.name, group: item.kind === "pmtiles" || item.id.includes("osmnames") ? "map" : "book", memory_gb: null, dir: path.join(root, ...packRelativeDir(item).split("/")) });
  }
  return out;
}

export interface CarryPlan {
  folder: string;
  free_bytes: number | null;
  items: Array<CarryItem & { picked: boolean }>;
  picked_bytes: number;
  fits: boolean;
  /** The app goes along when this is the installed version. */
  with_app: boolean;
  /** The kind of computer that app runs on. */
  runs_on: "windows" | "mac" | "linux";
  /** The person's own papers. Copied only when they say so. */
  papers: { count: number; bytes: number; picked: boolean };
}

function thisSystem(): CarryPlan["runs_on"] {
  return process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : "linux";
}

/** Programs, then one model that fits, then the smallest books first, so a small drive still gets breadth. */
export function choosePicks(items: readonly CarryItem[], room: number): string[] {
  const picks: string[] = [];
  let left = room;
  const take = (item: CarryItem): boolean => {
    if (item.bytes > left) return false;
    picks.push(item.id);
    left -= item.bytes;
    return true;
  };
  items.filter((item) => item.group === "program").forEach(take);
  // A model should not crowd out the library on a small drive.
  const models = items.filter((item) => item.group === "model").sort((a, b) => b.bytes - a.bytes);
  const first = models.find((item) => item.bytes <= left * 0.5) ?? models.at(-1);
  if (first) take(first);
  items.filter((item) => item.group === "book" || item.group === "map").sort((a, b) => a.bytes - b.bytes).forEach(take);
  models.filter((item) => item !== first).forEach(take);
  return picks;
}

async function roomIn(folder: string): Promise<number | null> {
  let current = path.resolve(folder);
  for (;;) {
    try {
      const stats = await statfs(current);
      return Number(stats.bavail) * Number(stats.bsize);
    } catch (error) {
      const parent = path.dirname(current);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === current) return null;
      current = parent;
    }
  }
}

function checkFolder(root: string, folder: string): string {
  if (!folder.trim() || !path.isAbsolute(folder) || /[\r\n\0]/.test(folder)) throw new Error("Choose a drive first.");
  const dest = path.resolve(folder);
  if (insideRoot(root, dest) || insideRoot(dest, root)) throw new Error("That’s where your armory already lives. Choose a different drive.");
  return dest;
}

export async function planCarry(root: string, folder: string, ids?: readonly string[], appDir = process.env.IA_APP_DIR, withPapers = false): Promise<CarryPlan> {
  const dest = checkFolder(root, folder);
  const all = await sources(root);
  const free = await roomIn(dest);
  // What is already in the copy does not need room again.
  const kept = (await Promise.all(all.map(async (item) => {
    const files = await treeFiles(path.join(dest, path.relative(root, item.dir)));
    return Math.min(item.bytes, files.reduce((sum, file) => sum + file.size, 0));
  }))).reduce((sum, bytes) => sum + bytes, 0);
  const app = appDir ? (await treeFiles(appDir)).reduce((sum, file) => sum + file.size, 0) : 0;
  const room = free === null ? Number.MAX_SAFE_INTEGER : Math.max(0, free + kept - SPARE - app);
  const picks = new Set(ids ?? choosePicks(all, room));
  const items = all.map(({ dir: _dir, ...item }) => ({ ...item, picked: picks.has(item.id) }));
  const papers = { ...await papersSize(root), picked: withPapers };
  const picked = items.filter((item) => item.picked).reduce((sum, item) => sum + item.bytes, 0) + (withPapers ? papers.bytes : 0);
  return { folder: dest, free_bytes: free, items, picked_bytes: picked, fits: picked <= room, with_app: Boolean(appDir), runs_on: thisSystem(), papers };
}

export interface CarryJob {
  state: "idle" | "running" | "done" | "failed" | "cancelled";
  folder: string;
  bytes: number;
  bytes_total: number;
  current: string | null;
  error: string | null;
  with_app: boolean;
  runs_on: CarryPlan["runs_on"];
}

const IDLE: CarryJob = { state: "idle", folder: "", bytes: 0, bytes_total: 0, current: null, error: null, with_app: false, runs_on: thisSystem() };
let job: CarryJob = IDLE;
let stopper: AbortController | null = null;
let working: Promise<void> = Promise.resolve();

export function carryJob(): CarryJob {
  return { ...job };
}

export function cancelCarry(): CarryJob {
  stopper?.abort();
  return carryJob();
}

/** Resolves when the copy in progress ends, however it ends. */
export function carryDone(): Promise<void> {
  return working;
}

export async function startCarry(root: string, folder: string, ids: readonly string[], appDir = process.env.IA_APP_DIR, withPapers = false): Promise<CarryJob> {
  if (job.state === "running") throw new Error("A copy is already running.");
  const plan = await planCarry(root, folder, ids, appDir, withPapers);
  if (plan.picked_bytes === 0) throw new Error("Pick something to copy first.");
  if (!plan.fits) throw new Error("That’s more than this drive has room for. Take something out.");
  if (carryJob().state === "running") throw new Error("A copy is already running.");
  stopper = new AbortController();
  const signal = stopper.signal;
  job = { state: "running", folder: plan.folder, bytes: 0, bytes_total: plan.picked_bytes, current: null, error: null, with_app: plan.with_app, runs_on: plan.runs_on };
  const picked = (await sources(root)).filter((item) => ids.includes(item.id));
  working = copyAll(path.resolve(root), plan.folder, picked, appDir, withPapers, signal).then(
    () => { job = { ...job, state: "done", bytes: job.bytes_total, current: null }; },
    (error: unknown) => {
      job = signal.aborted
        ? { ...job, state: "cancelled", current: null }
        : { ...job, state: "failed", error: explain(error), current: null };
    },
  );
  return carryJob();
}

class TooBig extends Error {}

function explain(error: unknown): string {
  if (error instanceof TooBig) return error.message;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC") return "The drive is full. Take something out and try again. Files already copied will be kept.";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "The drive can’t be written to. Check that it isn’t locked or read-only.";
  if (code === "ENOENT" || code === "EIO" || code === "ENXIO") return "The drive stopped answering. Plug it in again, then start the copy again. It carries on where it stopped.";
  return error instanceof Error ? error.message : String(error);
}

async function recorded(root: string): Promise<Map<string, string>> {
  try {
    return new Map(parseManifest(await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8")).map((row) => [manifestCompareKey(row.path), row.sha256]));
  } catch {
    return new Map();
  }
}

async function copyAll(root: string, dest: string, items: readonly CarrySource[], appDir: string | undefined, withPapers: boolean, signal: AbortSignal): Promise<void> {
  await openOrInit(dest);
  // The copy knows the same models, books, and saved places.
  for (const name of ["catalog.json", "catalog.local.json", "packs.json", "packs.local.json"]) {
    const body = await readFile(path.join(root, name), "utf8").catch(() => null);
    if (body !== null) await writeAtomic(path.join(dest, name), body);
  }
  const from = await loadArmory(root);
  const to = await loadArmory(dest);
  await writeJson(path.join(dest, "armory.json"), { ...to, map_regions: from.map_regions });
  const sums = await recorded(root);
  const done = await recorded(dest);
  for (const item of items) {
    const files = await treeFiles(item.dir);
    const placed: string[] = [];
    for (const file of files) {
      if (signal.aborted) throw new Error("stopped");
      const rel = path.relative(root, file.abs).replace(/\\/g, "/");
      const target = path.join(dest, ...rel.split("/"));
      if (!insideRoot(dest, target)) throw new Error(`${rel} is outside the copy`);
      job = { ...job, current: item.name };
      const size = await stat(target).then((info) => info.size, () => null);
      if (size === file.size && done.has(manifestCompareKey(rel))) {
        job = { ...job, bytes: job.bytes + file.size };
        continue;
      }
      const hash = await copyFile(file, target, signal);
      const expected = sums.get(manifestCompareKey(rel));
      if (expected && expected !== hash) throw new Error(`${item.name} is damaged on this computer, so it wasn’t copied. Download it again.`);
      if (await hashOf(target, signal) !== hash) throw new Error(`${item.name} didn’t copy cleanly. The drive may be failing. Try another one.`);
      placed.push(target);
    }
    if (placed.length > 0) await appendManifest(dest, placed.map((absolute) => ({ absolute, trust: "first-download" as const })));
  }
  if (withPapers) {
    job = { ...job, current: "Your papers" };
    await carryPapers(root, dest, signal, (bytes) => { job = { ...job, bytes: job.bytes + bytes }; });
  }
  if (appDir) await placeApp(appDir, dest);
}

async function copyFile(file: { abs: string; size: number }, target: string, signal: AbortSignal): Promise<string> {
  await mkdir(path.dirname(target), { recursive: true });
  const partial = `${target}.partial`;
  const hash = createHash("sha256");
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, next) {
      hash.update(chunk);
      job = { ...job, bytes: job.bytes + chunk.length };
      next(null, chunk);
    },
  });
  try {
    const mode = (await stat(file.abs)).mode;
    await pipeline(createReadStream(file.abs, { highWaterMark: 1 << 20 }), meter, createWriteStream(partial, { mode, highWaterMark: 1 << 20 }), { signal });
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    const code = (error as NodeJS.ErrnoException).code;
    if (file.size > FAT_LIMIT && (code === "EFBIG" || code === "ENOSPC" || code === "EINVAL")) {
      throw new TooBig("This drive is formatted in a way that can’t hold files over 4 GB. Reformat it as exFAT, which erases it, or use another drive.");
    }
    throw error;
  }
  await rename(partial, target);
  return hash.digest("hex");
}

async function hashOf(file: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file, { highWaterMark: 1 << 20 }), hash, { signal });
  return hash.digest("hex");
}

/** The installed app's launcher. Copied to the top of a drive, it opens the app and armory beside it. */
export const APP_LAUNCHER = "Intelligence Armory.exe";
const PORTABLE_APP = "IntelligenceArmoryApp";

const UNIX_LAUNCHER = (folder: string) => `#!/bin/sh
# Opens the armory on this drive. Nothing is installed.
here=$(cd "$(dirname "$0")" && pwd)
app="$here/${PORTABLE_APP}"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) node="$app/node-darwin-arm64" ;;
  Darwin-x86_64) node="$app/node-darwin-x64" ;;
  Linux-aarch64) node="$app/node-linux-arm64" ;;
  Linux-x86_64) node="$app/node-linux-x64" ;;
  *) node= ;;
esac
if [ ! -f "$node" ]; then
  echo "This drive was made on a different kind of computer."
  echo "Install Intelligence Armory here from intelligencearmory.com, then choose this drive in Pack."
  printf "Press Return to close. "
  read -r _
  exit 1
fi
if [ ! -x "$node" ]; then
  # Some drives can't mark a file as a program. Run a copy from this computer.
  copy="\${XDG_CACHE_HOME:-$HOME/.cache}/intelligence-armory"
  mkdir -p "$copy"
  cmp -s "$node" "$copy/node" || { cp "$node" "$copy/node.new" && chmod +x "$copy/node.new" && mv "$copy/node.new" "$copy/node"; }
  node="$copy/node"
fi
exec "$node" "$app/app/dist/main.js" app --detach --root "$here/${folder}"
`;

/** The program is named for its chip, so one drive can carry it for several kinds of computer. */
async function placeUnixApp(appDir: string, portable: string, dest: string): Promise<void> {
  const mine = `node-${process.platform}-${process.arch}`;
  const extras = new Set(["node", "install.sh", "intelligence-armory", "intelligence-armory.desktop", "README.txt"]);
  await cp(appDir, portable, { recursive: true, force: true, filter: (source) => path.dirname(source) !== path.resolve(appDir) || !extras.has(path.basename(source)) });
  const plain = path.join(appDir, "node");
  if (await stat(plain).catch(() => null)) await cp(plain, path.join(portable, mine), { force: true });
  const file = path.join(path.dirname(dest), `Open Intelligence Armory.${process.platform === "darwin" ? "command" : "sh"}`);
  await writeFile(file, UNIX_LAUNCHER(path.basename(dest).replace(/(["\\$`])/g, "\\$1")), "utf8");
  await chmod(file, 0o755).catch(() => undefined);
}

/** Beside the armory: the program, and one file to double-click. */
async function placeApp(appDir: string, dest: string): Promise<void> {
  const home = path.dirname(dest);
  job = { ...job, current: "The app" };
  const portable = path.join(home, PORTABLE_APP);
  if (process.platform !== "win32") {
    await placeUnixApp(appDir, portable, dest);
    return;
  }
  await cp(appDir, portable, { recursive: true, force: true, filter: (source) => !/[\\/]uninstall\.exe$/i.test(source) });
  const launcher = await readFile(path.join(appDir, APP_LAUNCHER)).catch(() => null);
  if (launcher && path.basename(dest) === "IntelligenceArmory") {
    await writeFile(path.join(home, "Open Intelligence Armory.exe"), launcher);
    return;
  }
  await writeFile(path.join(home, "Open Intelligence Armory.cmd"), [
    "@echo off",
    "rem Opens the armory on this drive. Nothing is installed.",
    `start "" /min "%~dp0${PORTABLE_APP}\\node.exe" "%~dp0${PORTABLE_APP}\\app\\dist\\main.js" app --root "%~dp0${path.basename(dest)}"`,
    "",
  ].join("\r\n"), "utf8");
}
