import { accessSync, constants } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { downloadFile } from "./download.js";
import { PROTOMAPS_BUILDS } from "./freshness.js";
import { insideRoot } from "./paths.js";
import type { SpawnObserver } from "./queue.js";
import { mapsTool, toolBinary, unpack } from "./tools.js";
import { appendManifestTree } from "./verify.js";

/**
 * Stand-ins for `hf download`, `gh release download`, and `pmtiles`, used only
 * when that program is not installed. They read the same argument list the
 * queue shows, write to the same place, and resume the same way.
 */

const HUB = "https://huggingface.co";
const GITHUB = "https://github.com";
const LIST_TIMEOUT_MS = 60_000;

export type BuiltIn = (root: string, observer?: SpawnObserver) => Promise<number>;

export interface BuiltInOptions {
  hub?: string;
  github?: string;
  /** Pretend about PATH in tests. */
  installed?: (name: string) => boolean;
}

export function onPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): boolean {
  const extensions = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      try {
        accessSync(path.join(dir, `${name}${extension.toLowerCase()}`), platform === "win32" ? constants.F_OK : constants.X_OK);
        return true;
      } catch {
        /* keep looking */
      }
    }
  }
  return false;
}

export function builtInCommand(argv: readonly string[], opts: BuiltInOptions = {}): BuiltIn | null {
  const installed = opts.installed ?? onPath;
  const [name, first, second] = argv;
  if (!name || installed(name)) return null;
  if (name === "hf" && first === "download") return (root, observer) => hubDownload(root, parseHub(argv), observer, opts.hub ?? HUB);
  if (name === "gh" && first === "release" && second === "download") {
    const request = parseRelease(argv);
    // A pattern needs GitHub's file list. Plain names are the download address.
    if (request.names.some((row) => /[*?[]/.test(row))) return null;
    return (root, observer) => releaseDownload(root, request, observer, opts.github ?? GITHUB);
  }
  if (name === "pmtiles") return (root, observer) => mapCut(root, argv.slice(1), observer);
  return null;
}

interface HubRequest {
  repo: string;
  dataset: boolean;
  revision: string;
  dest: string;
  include: string[];
  exclude: string[];
}

export function parseHub(argv: readonly string[]): HubRequest {
  const out: HubRequest = { repo: argv[2] ?? "", dataset: false, revision: "main", dest: "", include: [], exclude: [] };
  for (let index = 3; index < argv.length; index += 2) {
    const value = argv[index + 1] ?? "";
    if (argv[index] === "--revision") out.revision = value;
    else if (argv[index] === "--local-dir") out.dest = value;
    else if (argv[index] === "--include") out.include.push(value);
    else if (argv[index] === "--exclude") out.exclude.push(value);
    else if (argv[index] === "--repo-type") out.dataset = value === "dataset";
  }
  if (!out.repo || !out.dest) throw new Error("hf download needs a repo and --local-dir");
  return out;
}

/** The Hub matches patterns against the whole path, so `*` crosses folders. */
export function hubMatch(pattern: string, file: string): boolean {
  const source = (pattern.endsWith("/") ? `${pattern}*` : pattern)
    .replace(/[.+^${}()|\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${source}$`).test(file);
}

interface HubFile {
  path: string;
  size: number;
  sha256: string | null;
}

async function hubFiles(hub: string, request: HubRequest, headers: Record<string, string>, signal?: AbortSignal): Promise<HubFile[]> {
  const kind = request.dataset ? "datasets" : "models";
  let next: string | null = `${hub}/api/${kind}/${request.repo}/tree/${encodeURIComponent(request.revision)}?recursive=true`;
  const files: HubFile[] = [];
  while (next) {
    const timeout = AbortSignal.timeout(LIST_TIMEOUT_MS);
    const response: Response = await fetch(next, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (response.status === 401 || response.status === 403) {
      throw new Error(`${request.repo} asks you to accept its terms on Hugging Face first. Then set HF_TOKEN and try again.`);
    }
    if (!response.ok) throw new Error(`Hugging Face answered ${response.status} for ${request.repo}`);
    const rows = (await response.json()) as Array<{ type?: string; path?: string; size?: number; lfs?: { oid?: string; size?: number } }>;
    for (const row of rows) {
      if (row.type !== "file" || !row.path) continue;
      const oid = row.lfs?.oid?.replace(/^sha256:/, "") ?? "";
      files.push({ path: row.path, size: row.lfs?.size ?? row.size ?? 0, sha256: /^[a-f0-9]{64}$/i.test(oid) ? oid.toLowerCase() : null });
    }
    const link: string = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1] ?? "";
    next = link ? new URL(link, next).toString() : null;
  }
  return files;
}

async function hubDownload(root: string, request: HubRequest, observer: SpawnObserver | undefined, hub: string): Promise<number> {
  const token = process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN;
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const all = await hubFiles(hub, request, headers, observer?.signal);
  const wanted = all.filter((file) =>
    (request.include.length === 0 || request.include.some((pattern) => hubMatch(pattern, file.path)))
    && !request.exclude.some((pattern) => hubMatch(pattern, file.path)));
  if (wanted.length === 0) throw new Error(`${request.repo} has no file that matches this selection`);
  const prefix = request.dataset ? `${hub}/datasets` : hub;
  for (const [index, file] of wanted.entries()) {
    const dest = path.resolve(request.dest, ...file.path.split("/"));
    if (!insideRoot(root, dest) || !insideRoot(request.dest, dest)) throw new Error(`file is outside the armory: ${file.path}`);
    observer?.onOutput?.("stdout", `${file.path} (${index + 1} of ${wanted.length})`);
    if (await sizeOf(dest) === file.size) continue;
    const address = `${prefix}/${request.repo}/resolve/${encodeURIComponent(request.revision)}/${file.path.split("/").map(encodeURIComponent).join("/")}`;
    const result = await downloadFile(address, dest, { headers, signal: observer?.signal });
    if (file.sha256 && result.sha256 !== file.sha256) throw new Error(`${file.path} arrived damaged. Start the download again.`);
  }
  return 0;
}

interface ReleaseRequest {
  repo: string;
  tag: string;
  dest: string;
  names: string[];
}

export function parseRelease(argv: readonly string[]): ReleaseRequest {
  const out: ReleaseRequest = { repo: "", tag: argv[3] ?? "", dest: "", names: [] };
  for (let index = 4; index < argv.length; index += 2) {
    const value = argv[index + 1] ?? "";
    if (argv[index] === "-R") out.repo = value;
    else if (argv[index] === "-D") out.dest = value;
    else if (argv[index] === "-p") out.names.push(value);
  }
  return out;
}

async function releaseDownload(root: string, request: ReleaseRequest, observer: SpawnObserver | undefined, github: string): Promise<number> {
  for (const [index, name] of request.names.entries()) {
    const dest = path.resolve(request.dest, name);
    if (!insideRoot(root, dest)) throw new Error(`file is outside the armory: ${name}`);
    observer?.onOutput?.("stdout", `${name} (${index + 1} of ${request.names.length})`);
    if (await sizeOf(dest) !== null) continue;
    await downloadFile(`${github}/${request.repo}/releases/download/${encodeURIComponent(request.tag)}/${encodeURIComponent(name)}`, dest, { signal: observer?.signal });
  }
  return 0;
}

let fetchingMapTool: Promise<string> | null = null;

async function mapToolBinary(root: string, observer?: SpawnObserver): Promise<string> {
  const tool = mapsTool({ platform: process.platform, arch: process.arch, nvidia: false });
  const archive = tool?.archives[0];
  if (!tool || !archive) throw new Error("There is no map tool for this kind of computer.");
  const held = await toolBinary(root, tool);
  if (held) return held;
  const dir = path.join(root, "runtimes", "bin", tool.dest);
  const file = path.join(dir, archive.filename);
  observer?.onOutput?.("stdout", "Getting the map tool");
  if (await sizeOf(file) === null) await downloadFile(archive.url, file, { signal: observer?.signal });
  const folder = path.join(dir, tool.folder);
  await mkdir(folder, { recursive: true });
  await unpack(file, folder);
  await appendManifestTree(root, folder);
  const ready = await toolBinary(root, tool);
  if (!ready) throw new Error("The map tool download did not hold the program.");
  return ready;
}

async function mapCut(root: string, args: string[], observer?: SpawnObserver): Promise<number> {
  // Two maps can start together. They share one copy of the tool.
  fetchingMapTool ??= mapToolBinary(root, observer).finally(() => { fetchingMapTool = null; });
  const binary = await fetchingMapTool;
  const code = await runMapTool(root, binary, args, observer);
  if (code === 0 || observer?.signal?.aborted) return code;
  // Protomaps retires old daily builds. The newest one covers the same area.
  const at = args.findIndex((arg) => /^https:\/\/build\.protomaps\.com\/\d{8}\.pmtiles$/.test(arg));
  const newest = at >= 0 && (await isGone(args[at] ?? "")) ? await newestBuild() : null;
  if (!newest) return code;
  observer?.onOutput?.("stdout", "That map build is retired. Using the newest one");
  return runMapTool(root, binary, args.map((arg, index) => (index === at ? `https://build.protomaps.com/${newest}` : arg)), observer);
}

async function isGone(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(20_000) });
    return response.status === 404 || response.status === 410;
  } catch {
    return false;
  }
}

async function newestBuild(): Promise<string | null> {
  try {
    const response = await fetch(PROTOMAPS_BUILDS, { signal: AbortSignal.timeout(20_000) });
    const rows = (await response.json()) as Array<{ key?: string }>;
    return rows.map((row) => row.key ?? "").filter((key) => /^\d{8}\.pmtiles$/.test(key)).sort().at(-1) ?? null;
  } catch {
    return null;
  }
}

function runMapTool(root: string, binary: string, args: string[], observer?: SpawnObserver): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    observer?.onChild?.(child);
    observer?.signal?.addEventListener("abort", () => child.kill(), { once: true });
    child.stdout.on("data", (chunk: Buffer) => observer?.onOutput?.("stdout", chunk.toString("utf8").trim()));
    child.stderr.on("data", (chunk: Buffer) => observer?.onOutput?.("stderr", chunk.toString("utf8").trim()));
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
}

async function sizeOf(file: string): Promise<number | null> {
  try {
    const info = await stat(file);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}
