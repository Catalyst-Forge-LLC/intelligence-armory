import { spawn } from "node:child_process";
import { access, mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { readLocal } from "./armory.js";
import { mergeCatalog, readCatalog } from "./catalog.js";
import type { HardwareReport } from "./hardware.js";
import { nowIso } from "./jsonfile.js";
import { KIWIX_CATALOG_ID } from "./kiwix.js";
import { assertSafeSegment, insideRoot, relForward } from "./paths.js";
import type { CatalogFile, QueueFile, QueueJob } from "./types.js";
import { appendManifestTree } from "./verify.js";

/**
 * The few programs the armory runs itself: a model runner, the library reader,
 * and the map cutter. Each is one archive for this machine, unpacked beside
 * the download and recorded in manifests/SHA256SUMS, so `ia run` and
 * `ia kiwix` accept it without a separate baseline.
 */

const LLAMA_CATALOG_ID = "git:ggml-org/llama.cpp:bin";
export const PMTILES_VERSION = "1.31.2";

export type ToolId = "runner" | "reader" | "maps";

export interface ToolArchive {
  url: string;
  filename: string;
  bytes: number;
  md5_url?: string;
}

export interface Tool {
  id: ToolId;
  catalog_id: string;
  name: string;
  /** Folder under runtimes/bin. */
  dest: string;
  /** Folder the archives unpack into, under `dest`. */
  folder: string;
  binary: string;
  archives: ToolArchive[];
}

export interface Machine {
  platform: string;
  arch: string;
  nvidia: boolean;
}

export function machineFrom(hardware: Pick<HardwareReport, "os" | "arch" | "gpus">): Machine {
  return { platform: hardware.os, arch: hardware.arch, nvidia: hardware.gpus.length > 0 };
}

const stem = (name: string) => name.replace(/\.(zip|tar\.gz|tgz)$/i, "");

/** Sizes were read from the release on 2026-12-21. They only feed the progress bar. */
function runnerArchives(tag: string, machine: Machine): Array<{ name: string; bytes: number }> {
  const { platform, arch } = machine;
  if (platform === "win32") {
    if (arch === "arm64") return [{ name: `llama-${tag}-bin-win-cpu-arm64.zip`, bytes: 13_677_341 }];
    if (machine.nvidia) {
      return [
        { name: `llama-${tag}-bin-win-cuda-12.4-x64.zip`, bytes: 377_601_578 },
        { name: "cudart-llama-bin-win-cuda-12.4-x64.zip", bytes: 391_443_627 },
      ];
    }
    return [{ name: `llama-${tag}-bin-win-vulkan-x64.zip`, bytes: 38_788_427 }];
  }
  if (platform === "darwin") {
    return arch === "arm64"
      ? [{ name: `llama-${tag}-bin-macos-arm64.tar.gz`, bytes: 17_276_688 }]
      : [{ name: `llama-${tag}-bin-macos-x64.tar.gz`, bytes: 12_859_943 }];
  }
  if (platform === "linux" && arch === "x64") return [{ name: `llama-${tag}-bin-ubuntu-x64.tar.gz`, bytes: 23_896_132 }];
  return [];
}

function readerToken(machine: Machine): string {
  const cpu = machine.arch === "arm64" ? (machine.platform === "darwin" ? "arm64" : "aarch64") : "x86_64";
  // Windows on Arm runs the x86-64 build.
  if (machine.platform === "win32") return "win-x86_64";
  return `${machine.platform === "darwin" ? "macos" : "linux"}-${cpu}`;
}

function mapsArchive(machine: Machine): { name: string; bytes: number } | null {
  const cpu = machine.arch === "arm64" ? "arm64" : "x86_64";
  if (machine.platform === "win32") return { name: `go-pmtiles_${PMTILES_VERSION}_Windows_${cpu}.zip`, bytes: 17_842_310 };
  if (machine.platform === "darwin") return { name: `go-pmtiles-${PMTILES_VERSION}_Darwin_${cpu}.zip`, bytes: 17_842_310 };
  if (machine.platform === "linux") return { name: `go-pmtiles_${PMTILES_VERSION}_Linux_${cpu}.tar.gz`, bytes: 17_444_324 };
  return null;
}

export function mapsTool(machine: Machine): Tool | null {
  const archive = mapsArchive(machine);
  if (!archive) return null;
  return {
    id: "maps",
    catalog_id: "tool:pmtiles",
    name: "Map tool",
    dest: "pmtiles",
    folder: stem(archive.name),
    binary: machine.platform === "win32" ? "pmtiles.exe" : "pmtiles",
    archives: [{
      url: `https://github.com/protomaps/go-pmtiles/releases/download/v${PMTILES_VERSION}/${archive.name}`,
      filename: archive.name,
      bytes: archive.bytes,
    }],
  };
}

/** The tools this machine can use. One with no build for it is left out. */
export function toolsFor(catalog: CatalogFile, machine: Machine): Tool[] {
  const tools: Tool[] = [];
  const exe = machine.platform === "win32" ? ".exe" : "";
  const release = catalog.items.find((item) => item.id === LLAMA_CATALOG_ID)?.source.releases?.[0];
  if (release) {
    const archives = runnerArchives(release.tag, machine);
    const first = archives[0];
    if (first) {
      tools.push({
        id: "runner",
        catalog_id: LLAMA_CATALOG_ID,
        name: "Model runner",
        dest: release.dest,
        folder: stem(first.name),
        binary: `llama-server${exe}`,
        archives: archives.map((row) => ({
          url: `https://github.com/${release.repo}/releases/download/${release.tag}/${row.name}`,
          filename: row.name,
          bytes: row.bytes,
        })),
      });
    }
  }
  const reader = catalog.items.find((item) => item.id === KIWIX_CATALOG_ID)?.source;
  const file = reader?.files?.find((row) => row.filename.includes(`_${readerToken(machine)}-`));
  if (reader && file) {
    tools.push({
      id: "reader",
      catalog_id: KIWIX_CATALOG_ID,
      name: "Library reader",
      dest: reader.dest ?? "kiwix-tools",
      folder: stem(file.filename),
      binary: `kiwix-serve${exe}`,
      archives: [{ url: file.url, filename: file.filename, bytes: file.bytes, md5_url: file.md5_url }],
    });
  }
  const maps = mapsTool(machine);
  if (maps) tools.push(maps);
  return tools;
}

export async function openTools(root: string, machine: Machine): Promise<Tool[]> {
  return toolsFor(mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root)), machine);
}

function toolDir(root: string, tool: Tool): string {
  assertSafeSegment("tool folder", tool.dest);
  return path.join(root, "runtimes", "bin", tool.dest);
}

/** The unpacked program for this machine, or null. */
export async function toolBinary(root: string, tool: Tool): Promise<string | null> {
  return findNamed(path.join(toolDir(root, tool), tool.folder), tool.binary);
}

async function findNamed(dir: string, name: string, depth = 0): Promise<string | null> {
  if (depth > 4) return null;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) if (entry.isFile() && entry.name === name) return path.join(dir, entry.name);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const hit = await findNamed(path.join(dir, entry.name), name, depth + 1);
    if (hit) return hit;
  }
  return null;
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** Queue the archives this machine still needs. Ones already queued or on disk are skipped. */
export async function addToolJobs(queue: QueueFile, root: string, tools: readonly Tool[], now = nowIso()): Promise<QueueJob[]> {
  const added: QueueJob[] = [];
  for (const tool of tools) {
    if (await toolBinary(root, tool)) continue;
    for (const archive of tool.archives) {
      assertSafeSegment("archive file", archive.filename);
      const abs = path.join(toolDir(root, tool), archive.filename);
      if (!insideRoot(root, abs)) throw new Error(`archive file escapes the armory: ${archive.filename}`);
      if (await exists(abs)) continue;
      const target = relForward(root, abs);
      if (queue.jobs.some((job) => job.target === target && job.state !== "failed" && job.state !== "done")) continue;
      const job: QueueJob = {
        id: `job-tool-${tool.id}-${archive.filename.replace(/[^a-z0-9]+/gi, "-")}`,
        catalog_id: tool.catalog_id,
        state: "queued",
        kind: "http",
        bytes_expected: archive.bytes,
        bytes_downloaded: 0,
        target,
        commands: [`curl -L --continue-at - -o ${abs} ${archive.url}`],
        argv: [],
        env: {},
        url: archive.url,
        filename: archive.filename,
        md5_url: archive.md5_url,
        gated: false,
        last_output: null,
        error: null,
        attempts: 0,
        created_at: now,
        updated_at: now,
      };
      queue.jobs = queue.jobs.filter((old) => old.id !== job.id);
      queue.jobs.push(job);
      added.push(job);
    }
  }
  return added;
}

export interface PreparedTools {
  ready: ToolId[];
  missing: ToolId[];
  errors: string[];
}

const preparing = new Map<string, Promise<PreparedTools>>();

/** Unpack what has been downloaded. Safe to call again: a tool that is already unpacked is left alone. */
export function prepareTools(root: string, tools: readonly Tool[]): Promise<PreparedTools> {
  const key = path.resolve(root);
  const previous = preparing.get(key) ?? Promise.resolve(null);
  const next = previous.catch(() => null).then(() => unpackAll(key, tools));
  preparing.set(key, next);
  void next.catch(() => undefined).finally(() => {
    if (preparing.get(key) === next) preparing.delete(key);
  });
  return next;
}

async function unpackAll(root: string, tools: readonly Tool[]): Promise<PreparedTools> {
  const out: PreparedTools = { ready: [], missing: [], errors: [] };
  for (const tool of tools) {
    if (await toolBinary(root, tool)) {
      out.ready.push(tool.id);
      continue;
    }
    const dir = toolDir(root, tool);
    const files = tool.archives.map((archive) => path.join(dir, archive.filename));
    if (!(await Promise.all(files.map(exists))).every(Boolean)) {
      out.missing.push(tool.id);
      continue;
    }
    const folder = path.join(dir, tool.folder);
    try {
      await mkdir(folder, { recursive: true });
      // Windows needs the graphics libraries beside the program, so every archive of one tool shares a folder.
      for (const file of files) await unpack(file, folder);
      if (!(await toolBinary(root, tool))) throw new Error(`${tool.binary} was not in the download`);
      await appendManifestTree(root, folder);
      out.ready.push(tool.id);
    } catch (error) {
      out.missing.push(tool.id);
      out.errors.push(`${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return out;
}

/** Windows 10 and macOS ship bsdtar, which reads zip as well. Linux builds are all tar.gz. */
export function unpackArgv(archive: string, folder: string, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  const tar = platform === "win32" ? path.win32.join(env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  return [tar, "-xf", archive, "-C", folder];
}

export async function unpack(archive: string, folder: string): Promise<void> {
  await stat(archive);
  const [command, ...args] = unpackArgv(archive, folder) as [string, ...string[]];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let detail = "";
    child.stderr.on("data", (chunk: Buffer) => {
      detail = (detail + chunk.toString("utf8")).slice(-600);
    });
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`could not unpack ${path.basename(archive)}: ${detail.trim() || `tar exited ${code}`}`))));
  });
}
