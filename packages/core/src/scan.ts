import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { nowIso } from "./jsonfile.js";
import { forward, pathsEqual } from "./paths.js";
import type { InventoryEntry, InventoryFile, OllamaStoreReport } from "./types.js";
import { INVENTORY_SCHEMA } from "./types.js";

const WEIGHT_EXT = new Set([".gguf", ".safetensors", ".nemo", ".pt", ".pth", ".bin", ".onnx"]);
const HASH_LIMIT = 4_000_000;
const SKIP_DIRS = new Set(["node_modules", ".git"]);

export interface OllamaEnvScopes {
  process: string | null;
  user: string | null;
  machine: string | null;
}

export interface OllamaServerInfo {
  host: string;
  models: string | null;
  reachable: boolean;
}

export interface ScanOptions {
  roots: string[];
  /** When set, do not probe the live machine. Tests pass this. */
  ollamaEnv?: OllamaEnvScopes;
  ollamaServer?: OllamaServerInfo | null;
  discover?: boolean;
  now?: string;
}

interface FileHit {
  realPath: string;
  displayPath: string;
  size: number;
  symlink: boolean;
  basename: string;
  sha256: string | null;
}

interface MutableEntry extends InventoryEntry {
  fingerprints: string[];
}

export function isAccessError(error: unknown): error is NodeJS.ErrnoException {
  return Boolean(error && typeof error === "object" && "code" in error && (error.code === "EACCES" || error.code === "EPERM"));
}

/** Tag `cloud`, a `-cloud` suffix, or a manifest that points at a remote host. */
export function isCloudProxyTag(model: string, tag: string, manifest: OllamaManifest): boolean {
  const full = `${model}:${tag}`.toLowerCase();
  if (tag.toLowerCase() === "cloud" || tag.toLowerCase().endsWith("-cloud")) return true;
  if (model.toLowerCase().endsWith("-cloud")) return true;
  if (full.includes("-cloud")) return true;
  if (manifest.remote_host || manifest.remote_model || manifest.remote) return true;
  const layers = manifest.layers ?? [];
  return layers.some((layer) => {
    const media = String(layer.mediaType ?? "");
    return media.includes("remote") || Boolean(layer.from);
  });
}

export interface OllamaMismatch {
  mismatch: boolean;
  served: string | null;
  configured: string | null;
  detail: string;
}

/**
 * The running server can use a different directory than OLLAMA_MODELS.
 * On a surveyed Windows machine the variable says E:\\models and the server uses C:\\Models.
 */
export function describeOllamaMismatch(env: OllamaEnvScopes, server: OllamaServerInfo | null, windows = process.platform === "win32"): OllamaMismatch {
  const configured = env.process ?? env.user ?? env.machine;
  const served = server?.models ?? null;
  if (!server?.reachable) {
    return {
      mismatch: false,
      served: null,
      configured,
      detail: configured
        ? `No running Ollama server detected. OLLAMA_MODELS is ${configured}.`
        : "No running Ollama server detected.",
    };
  }
  if (!served) {
    return {
      mismatch: false,
      served: null,
      configured,
      detail: `Ollama is reachable at ${server.host}, but its model directory could not be read.`,
    };
  }
  if (configured && !pathsEqual(configured, served, windows)) {
    return {
      mismatch: true,
      served,
      configured,
      detail: `OLLAMA_MODELS is ${configured}, but the running server is serving ${served}. Tags in the env store are not loaded.`,
    };
  }
  return {
    mismatch: false,
    served,
    configured,
    detail: `Running Ollama server at ${server.host} is serving ${served}.`,
  };
}

interface OllamaManifest {
  layers?: Array<{ mediaType?: string; digest?: string; size?: number; from?: string }>;
  config?: { digest?: string; size?: number; mediaType?: string };
  remote_host?: string;
  remote_model?: string;
  remote?: unknown;
}

const FAMILY_RULES: Array<[RegExp, string]> = [
  [/gemma-?4[-._: ]?12b/i, "gemma-4-12b-it"],
  [/gemma-?4[-._: ]?26b/i, "gemma-4-26b-a4b"],
  [/gemma-?4[-._: ]?e4b/i, "gemma-4-e4b"],
  [/gemma-?4[-._: ]?e2b/i, "gemma-4-e2b"],
  [/qwen3-embedding[-.: ]?0\.?6b/i, "qwen3-embedding-0.6b"],
  [/parakeet[^\n]{0,40}0\.6b/i, "parakeet-0.6b"],
  [/large-v3-turbo|faster-whisper-large-v3-turbo/i, "whisper-large-v3-turbo"],
  [/large-v3|faster-whisper-large-v3/i, "whisper-large-v3"],
  [/all-minilm-l6-v2/i, "all-minilm-l6-v2"],
  [/stories260k/i, "stories260k"],
  [/campplus/i, "campplus"],
];

export function inferFamily(label: string): string | null {
  for (const [pattern, family] of FAMILY_RULES) {
    if (pattern.test(label)) return family;
  }
  return null;
}

export async function scan(options: ScanOptions): Promise<InventoryFile> {
  const env = options.ollamaEnv ?? { process: process.env.OLLAMA_MODELS ?? null, user: null, machine: null };
  const server = options.ollamaServer === undefined ? null : options.ollamaServer;
  const mismatch = describeOllamaMismatch(env, server);
  const entries: MutableEntry[] = [];
  const unreadable: Array<{ path: string; code: string }> = [];
  const claimed = new Set<string>();
  const ctx: WalkCtx = { entries, unreadable, claimed, realBytes: new Map(), server };

  for (const root of options.roots) {
    await scanRoot(root, ctx);
  }

  markCrossDuplicates(entries);
  markOverlaps(entries);

  const stores = summarizeOllama(entries, server);
  const countable = entries.filter((entry) => entry.readable && !entry.flags.includes("cloud-proxy") && !entry.flags.includes("symlink-alias"));
  const unique = [...ctx.realBytes.values()].reduce((sum, size) => sum + size, 0);
  const logical = countable.reduce((sum, entry) => sum + (entry.logical_bytes ?? entry.bytes_on_disk ?? 0), 0);

  return {
    schema: INVENTORY_SCHEMA,
    scanned_at: options.now ?? nowIso(),
    roots: options.roots.map(forward),
    ollama: {
      env,
      server,
      mismatch: mismatch.mismatch,
      detail: mismatch.detail,
      stores,
    },
    totals: {
      unique_bytes: unique,
      logical_bytes: logical,
      entries: entries.length,
      unreadable: unreadable.length,
      duplicates: entries.filter((entry) => entry.flags.some((flag) => flag.startsWith("duplicate"))).length,
      cloud_proxies: entries.filter((entry) => entry.flags.includes("cloud-proxy")).length,
    },
    unreadable,
    entries: entries.map(({ fingerprints: _fingerprints, ...entry }) => entry),
  };
}

interface WalkCtx {
  entries: MutableEntry[];
  unreadable: Array<{ path: string; code: string }>;
  claimed: Set<string>;
  /** Real file path → size. Each blob is recorded once, even when many symlinks point at it. */
  realBytes: Map<string, number>;
  server: OllamaServerInfo | null;
}

function remember(ctx: WalkCtx, realPath: string, size: number): void {
  const key = path.resolve(realPath);
  if (!ctx.realBytes.has(key)) ctx.realBytes.set(key, size);
}

async function scanRoot(root: string, ctx: WalkCtx): Promise<void> {
  let info;
  try {
    info = await lstat(root);
  } catch (error) {
    if (isAccessError(error)) {
      ctx.unreadable.push({ path: forward(root), code: error.code ?? "EACCES" });
      return;
    }
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!info.isDirectory()) {
    if (isWeight(root)) await addLoose(root, ctx, "loose");
    return;
  }
  if (await isOllamaStore(root)) {
    await scanOllama(root, ctx);
    return;
  }
  if (await isHfHub(root)) {
    await scanHf(root, ctx);
    return;
  }
  if (isLmStudioPath(root)) {
    await walkLoose(root, ctx, "lmstudio");
    return;
  }
  let dirents;
  try {
    dirents = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (isAccessError(error)) {
      ctx.unreadable.push({ path: forward(root), code: error.code ?? "EACCES" });
      return;
    }
    throw error;
  }
  for (const ent of dirents) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const child = path.join(root, ent.name);
    if (ent.isSymbolicLink()) {
      if (isWeight(ent.name)) await addLoose(child, ctx, "loose");
      continue;
    }
    if (ent.isDirectory()) {
      await scanRoot(child, ctx);
      continue;
    }
    if (ent.isFile() && isWeight(ent.name)) await addLoose(child, ctx, "loose");
  }
}

async function isOllamaStore(dir: string): Promise<boolean> {
  try {
    const manifests = await stat(path.join(dir, "manifests"));
    const blobs = await stat(path.join(dir, "blobs"));
    return manifests.isDirectory() && blobs.isDirectory();
  } catch (error) {
    if (isAccessError(error)) return false;
    return false;
  }
}

async function isHfHub(dir: string): Promise<boolean> {
  try {
    const names = await readdir(dir);
    return names.some((name) => name.startsWith("models--") || name.startsWith("datasets--"));
  } catch (error) {
    if (isAccessError(error)) return false;
    return false;
  }
}

function isLmStudioPath(dir: string): boolean {
  const norm = forward(dir).toLowerCase();
  return norm.includes("/.lmstudio/") || norm.includes("/.lmstudio") || norm.includes("/lm-studio/") || norm.endsWith("/lm-studio") || norm.includes("/lmstudio/");
}

function isWeight(name: string): boolean {
  return WEIGHT_EXT.has(path.extname(name).toLowerCase());
}

async function scanOllama(store: string, ctx: WalkCtx): Promise<void> {
  ctx.claimed.add(path.resolve(store));
  const registry = path.join(store, "manifests", "registry.ollama.ai");
  let manifestFiles: string[] = [];
  try {
    manifestFiles = await walkFiles(registry, ctx, new Set());
  } catch (error) {
    if (isAccessError(error)) {
      ctx.unreadable.push({ path: forward(registry), code: error.code ?? "EACCES" });
      return;
    }
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  interface TagInfo {
    model: string;
    tag: string;
    label: string;
    manifest: OllamaManifest;
    cloud: boolean;
    manifestPath: string;
  }
  const tags: TagInfo[] = [];
  for (const file of manifestFiles) {
    const rel = path.relative(registry, file);
    if (rel.startsWith("..")) continue;
    const parts = rel.split(path.sep).filter(Boolean);
    if (parts.length < 2) continue;
    const tag = parts[parts.length - 1] ?? "";
    let model = parts.slice(0, -1).join("/");
    if (model === "library" || model.startsWith("library/")) model = model.replace(/^library\//, "");
    let manifest: OllamaManifest;
    try {
      manifest = JSON.parse(await readFile(file, "utf8")) as OllamaManifest;
    } catch {
      ctx.entries.push(baseEntry({
        id: `inv:ollama:${forward(store)}:${model}:${tag}`,
        name: `${model}:${tag}`,
        store: "ollama",
        storeRoot: store,
        filePath: file,
        flags: ["corrupt-manifest"],
        readable: false,
        error: "manifest is not valid JSON",
      }));
      continue;
    }
    tags.push({
      model,
      tag,
      label: `${model}:${tag}`,
      manifest,
      cloud: isCloudProxyTag(model, tag, manifest),
      manifestPath: file,
    });
  }

  const groups = new Map<string, TagInfo[]>();
  const clouds: TagInfo[] = [];
  for (const tag of tags) {
    if (tag.cloud) {
      clouds.push(tag);
      continue;
    }
    const digest = weightsDigest(tag.manifest) ?? `solo:${tag.label}`;
    const list = groups.get(digest) ?? [];
    list.push(tag);
    groups.set(digest, list);
  }

  const active = Boolean(ctx.server?.models && pathsEqual(ctx.server.models, store));
  const servedBy = ctx.server ? { host: ctx.server.host, active } : null;

  for (const tag of clouds) {
    ctx.entries.push(baseEntry({
      id: `inv:ollama:${forward(store)}:${tag.label}`,
      name: tag.label,
      store: "ollama",
      storeRoot: store,
      filePath: tag.manifestPath,
      flags: ["cloud-proxy"],
      readable: true,
      bytes: 0,
      logical: 0,
      servedBy,
      format: "cloud",
    }));
  }

  for (const group of groups.values()) {
    const primary = pickPrimary(group);
    const digests = new Map<string, number>();
    let logical = 0;
    for (const tag of group) {
      logical += layerSum(tag.manifest);
      for (const layer of layersOf(tag.manifest)) {
        if (!layer.digest) continue;
        digests.set(layer.digest, layer.size ?? digests.get(layer.digest) ?? 0);
      }
    }
    let bytes = 0;
    let weightsPath = primary.manifestPath;
    const missing: string[] = [];
    for (const [digest, size] of digests) {
      const blob = blobPath(store, digest);
      try {
        const st = await stat(blob);
        bytes += st.size;
        remember(ctx, blob, st.size);
        if (st.size >= size) weightsPath = blob;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") missing.push(digest);
        else if (isAccessError(error)) {
          ctx.unreadable.push({ path: forward(blob), code: error.code ?? "EACCES" });
        } else throw error;
      }
    }
    const aliases = group.map((tag) => tag.label);
    const flags: string[] = [];
    if (missing.length) flags.push("missing-blob");
    const entry = baseEntry({
      id: `inv:ollama:${forward(store)}:${primary.label}`,
      name: primary.label,
      store: "ollama",
      storeRoot: store,
      filePath: weightsPath,
      flags,
      readable: true,
      bytes,
      logical,
      servedBy,
      aliases,
      shared: aliases.length > 1,
      format: "gguf",
    });
    ctx.entries.push(entry);
  }

  await recordStudioLinks(store, ctx);
}

function layersOf(manifest: OllamaManifest): Array<{ digest?: string; size?: number }> {
  const layers = [...(manifest.layers ?? [])];
  if (manifest.config?.digest) layers.push(manifest.config);
  return layers;
}

function layerSum(manifest: OllamaManifest): number {
  return layersOf(manifest).reduce((sum, layer) => sum + (layer.size ?? 0), 0);
}

function weightsDigest(manifest: OllamaManifest): string | null {
  let best: { digest: string; size: number } | null = null;
  for (const layer of manifest.layers ?? []) {
    if (!layer.digest) continue;
    const size = layer.size ?? 0;
    if (!best || size > best.size) best = { digest: layer.digest, size };
  }
  return best?.digest ?? null;
}

function pickPrimary<T extends TagInfoLike>(group: T[]): T {
  const ranked = [...group].sort((a, b) => scoreTag(a.label) - scoreTag(b.label) || a.label.localeCompare(b.label));
  return ranked[0] ?? group[0]!;
}

interface TagInfoLike {
  label: string;
}

function scoreTag(label: string): number {
  const lower = label.toLowerCase();
  if (lower.includes("finetune") || lower.includes("finetuna") || lower.includes("tuned") || lower.includes("ctx")) return 1;
  return 0;
}

function blobPath(store: string, digest: string): string {
  const name = digest.replace(":", "-");
  return path.join(store, "blobs", name);
}

async function recordStudioLinks(store: string, ctx: WalkCtx): Promise<void> {
  const dir = path.join(store, ".studio_links");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    if (isAccessError(error)) {
      ctx.unreadable.push({ path: forward(dir), code: error.code ?? "EACCES" });
      return;
    }
    throw error;
  }
  for (const name of names) {
    const link = path.join(dir, name);
    let target = "";
    try {
      target = await realpath(link);
    } catch {
      ctx.entries.push(baseEntry({
        id: `inv:ollama:${forward(store)}:studio:${name}`,
        name,
        store: "ollama",
        storeRoot: store,
        filePath: link,
        flags: ["broken-symlink", "symlink-alias"],
        readable: true,
        bytes: 0,
        symlink: true,
        format: "gguf",
      }));
      continue;
    }
    ctx.entries.push(baseEntry({
      id: `inv:ollama:${forward(store)}:studio:${name}`,
      name,
      store: "ollama",
      storeRoot: store,
      filePath: target,
      flags: ["symlink-alias"],
      readable: true,
      bytes: 0,
      logical: 0,
      symlink: true,
      format: "gguf",
    }));
  }
}

async function scanHf(hub: string, ctx: WalkCtx): Promise<void> {
  ctx.claimed.add(path.resolve(hub));
  let names: string[];
  try {
    names = await readdir(hub);
  } catch (error) {
    if (isAccessError(error)) {
      ctx.unreadable.push({ path: forward(hub), code: error.code ?? "EACCES" });
      return;
    }
    throw error;
  }
  for (const name of names) {
    const repoDir = path.join(hub, name);
    if (!name.startsWith("models--") && !name.startsWith("datasets--")) continue;
    let st;
    try {
      st = await lstat(repoDir);
    } catch (error) {
      if (isAccessError(error)) {
        ctx.unreadable.push({ path: forward(repoDir), code: error.code ?? "EACCES" });
        continue;
      }
      throw error;
    }
    if (!st.isDirectory() && !st.isSymbolicLink()) continue;
    await scanHfRepo(repoDir, name, ctx);
  }
}

async function scanHfRepo(repoDir: string, dirname: string, ctx: WalkCtx): Promise<void> {
  const dataset = dirname.startsWith("datasets--");
  const repo = decodeHfDir(dirname);
  let snapNames: string[] = [];
  try {
    snapNames = await readdir(path.join(repoDir, "snapshots"));
  } catch (error) {
    if (isAccessError(error)) {
      ctx.unreadable.push({ path: forward(path.join(repoDir, "snapshots")), code: error.code ?? "EACCES" });
      return;
    }
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const hits: FileHit[] = [];
  const broken: string[] = [];
  const snapSigs: string[] = [];
  for (const snap of snapNames) {
    const snapDir = path.join(repoDir, "snapshots", snap);
    const files = await walkFiles(snapDir, ctx, new Set());
    const sigParts: string[] = [];
    for (const file of files) {
      const resolved = await resolveFile(file);
      if (resolved.broken || !resolved.realPath) {
        broken.push(forward(file));
        continue;
      }
      const st = await stat(resolved.realPath);
      if (!st.isFile()) continue;
      const base = path.basename(file);
      const sha = st.size <= HASH_LIMIT ? await hashFile(resolved.realPath) : null;
      hits.push({
        realPath: path.resolve(resolved.realPath),
        displayPath: file,
        size: st.size,
        symlink: resolved.symlink,
        basename: base,
        sha256: sha,
      });
      sigParts.push(`${base}:${st.size}`);
    }
    sigParts.sort();
    snapSigs.push(sigParts.join("|"));
  }

  const unique = new Map<string, FileHit>();
  for (const hit of hits) {
    if (!unique.has(hit.realPath)) unique.set(hit.realPath, hit);
  }
  const flags: string[] = [];
  if (dataset) flags.push("dataset");
  if (broken.length) flags.push("broken-symlink");
  if (snapNames.length >= 2 && new Set(snapSigs).size < snapSigs.length) flags.push("duplicate-snapshot");
  const nameSize = new Map<string, number>();
  for (const hit of unique.values()) {
    const key = `${hit.basename}:${hit.size}`;
    nameSize.set(key, (nameSize.get(key) ?? 0) + 1);
  }
  if ([...nameSize.values()].some((count) => count > 1)) flags.push("duplicate-file");

  let bytes = 0;
  for (const hit of unique.values()) {
    remember(ctx, hit.realPath, hit.size);
    bytes += hit.size;
  }
  const entry = baseEntry({
    id: `inv:hf:${repo}`,
    name: repo,
    store: "huggingface",
    storeRoot: path.dirname(repoDir),
    filePath: repoDir,
    flags,
    readable: true,
    bytes,
    logical: bytes,
    format: guessFormat([...unique.values()].map((hit) => hit.basename).join(" ")),
    symlink: [...unique.values()].some((hit) => hit.symlink),
  });
  for (const hit of unique.values()) {
    entry.fingerprints.push(`path:${hit.realPath}`);
    entry.fingerprints.push(fingerprint(hit));
  }
  if (broken.length) entry.error = `broken symlinks: ${broken.join(", ")}`;
  ctx.entries.push(entry);
}

function decodeHfDir(dirname: string): string {
  const rest = dirname.replace(/^models--/, "").replace(/^datasets--/, "");
  const split = rest.indexOf("--");
  if (split === -1) return rest;
  return `${rest.slice(0, split)}/${rest.slice(split + 2)}`;
}

async function walkLoose(dir: string, ctx: WalkCtx, store: "lmstudio" | "loose"): Promise<void> {
  const files = await walkFiles(dir, ctx, new Set());
  for (const file of files) {
    if (!isWeight(file)) continue;
    await addLoose(file, ctx, store);
  }
}

async function addLoose(file: string, ctx: WalkCtx, store: "lmstudio" | "loose"): Promise<void> {
  const resolved = await resolveFile(file);
  if (resolved.broken || !resolved.realPath) {
    ctx.entries.push(baseEntry({
      id: `inv:${store}:${forward(file)}`,
      name: path.basename(file),
      store,
      storeRoot: path.dirname(file),
      filePath: file,
      flags: ["broken-symlink"],
      readable: true,
      bytes: 0,
      symlink: true,
      format: guessFormat(file),
    }));
    return;
  }
  const real = path.resolve(resolved.realPath);
  const st = await stat(real);
  if (!st.isFile()) return;
  const sha = st.size <= HASH_LIMIT ? await hashFile(real) : null;
  const prior = ctx.entries.find((candidate) => candidate.fingerprints.includes(`path:${real}`));
  const alias = Boolean(resolved.symlink && prior);
  if (!alias) remember(ctx, real, st.size);
  const entry = baseEntry({
    id: `inv:${store}:${forward(file)}`,
    name: path.basename(file),
    store,
    storeRoot: path.dirname(file),
    filePath: resolved.symlink ? real : file,
    flags: alias ? ["symlink-alias"] : [],
    readable: true,
    bytes: alias ? 0 : st.size,
    logical: alias ? 0 : st.size,
    symlink: resolved.symlink,
    format: guessFormat(file),
    sha256: sha,
  });
  entry.fingerprints.push(`path:${real}`);
  entry.fingerprints.push(fingerprint({
    realPath: real,
    displayPath: file,
    size: st.size,
    symlink: resolved.symlink,
    basename: path.basename(file),
    sha256: sha,
  }));
  if (alias && prior && !prior.aliases.includes(path.basename(file))) prior.aliases.push(path.basename(file));
  ctx.entries.push(entry);
}

async function walkFiles(dir: string, ctx: WalkCtx, visited: Set<string>): Promise<string[]> {
  let marker = dir;
  try {
    marker = await realpath(dir);
  } catch (error) {
    if (isAccessError(error)) {
      ctx.unreadable.push({ path: forward(dir), code: error.code ?? "EACCES" });
      return [];
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP") return [];
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
  if (visited.has(marker)) return [];
  visited.add(marker);
  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isAccessError(error)) {
      ctx.unreadable.push({ path: forward(dir), code: error.code ?? "EACCES" });
      return [];
    }
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const out: string[] = [];
  for (const ent of dirents) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const child = path.join(dir, ent.name);
    if (ent.isSymbolicLink()) {
      let st;
      try {
        st = await stat(child);
      } catch {
        out.push(child);
        continue;
      }
      if (st.isDirectory()) out.push(...(await walkFiles(child, ctx, visited)));
      else out.push(child);
      continue;
    }
    if (ent.isDirectory()) out.push(...(await walkFiles(child, ctx, visited)));
    else if (ent.isFile()) out.push(child);
  }
  return out;
}

async function resolveFile(file: string): Promise<{ realPath: string | null; symlink: boolean; broken: boolean }> {
  let lst;
  try {
    lst = await lstat(file);
  } catch (error) {
    if (isAccessError(error)) throw error;
    return { realPath: null, symlink: false, broken: true };
  }
  if (!lst.isSymbolicLink()) return { realPath: file, symlink: false, broken: false };
  try {
    const target = await readlink(file);
    void target;
    const real = await realpath(file);
    const st = await stat(real);
    if (!st.isFile()) return { realPath: null, symlink: true, broken: true };
    return { realPath: real, symlink: true, broken: false };
  } catch {
    return { realPath: null, symlink: true, broken: true };
  }
}

async function hashFile(file: string): Promise<string> {
  const data = await readFile(file);
  return createHash("sha256").update(data).digest("hex");
}

function fingerprint(hit: FileHit): string {
  if (hit.sha256) return `sha:${hit.sha256}`;
  return `name:${hit.basename}:${hit.size}`;
}

function guessFormat(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes(".gguf")) return "gguf";
  if (lower.includes(".safetensors")) return "safetensors";
  if (lower.includes(".nemo")) return "nemo";
  if (lower.includes(".pt") || lower.includes(".pth")) return "pytorch";
  if (lower.includes(".onnx")) return "onnx";
  if (lower.includes(".bin")) return "bin";
  return "unknown";
}

function markCrossDuplicates(entries: MutableEntry[]): void {
  const groups = new Map<string, MutableEntry[]>();
  for (const entry of entries) {
    if (!entry.readable || entry.flags.includes("cloud-proxy") || entry.flags.includes("symlink-alias")) continue;
    for (const fp of entry.fingerprints) {
      if (fp.startsWith("path:")) continue;
      const list = groups.get(fp) ?? [];
      if (!list.includes(entry)) list.push(entry);
      groups.set(fp, list);
    }
  }
  for (const [fp, group] of groups) {
    if (group.length < 2) continue;
    const key = fp.replace(/^sha:/, "").replace(/^name:/, "").slice(0, 18);
    for (const entry of group) {
      const flag = `duplicate:${key}`;
      if (!entry.flags.includes(flag)) entry.flags.push(flag);
    }
  }
}

function markOverlaps(entries: MutableEntry[]): void {
  const families = new Map<string, MutableEntry[]>();
  for (const entry of entries) {
    if (entry.flags.includes("cloud-proxy")) continue;
    const family = inferFamily(`${entry.name} ${entry.path}`);
    entry.family = family;
    if (!family) continue;
    const list = families.get(family) ?? [];
    list.push(entry);
    families.set(family, list);
  }
  for (const [family, group] of families) {
    const packs = new Set(group.filter((entry) => !entry.flags.includes("symlink-alias")).map((entry) => `${entry.store}:${entry.format}`));
    if (packs.size < 2) continue;
    for (const entry of group) {
      const flag = `format-overlap:${family}`;
      if (!entry.flags.includes(flag)) entry.flags.push(flag);
    }
  }
}

function summarizeOllama(entries: MutableEntry[], server: OllamaServerInfo | null): OllamaStoreReport[] {
  const byRoot = new Map<string, MutableEntry[]>();
  for (const entry of entries) {
    if (entry.store !== "ollama") continue;
    const list = byRoot.get(entry.store_root) ?? [];
    list.push(entry);
    byRoot.set(entry.store_root, list);
  }
  return [...byRoot.entries()].map(([root, list]) => ({
    root: forward(root),
    served: Boolean(server?.models && pathsEqual(server.models, root)),
    unique_bytes: list
      .filter((entry) => !entry.flags.includes("cloud-proxy") && !entry.flags.includes("symlink-alias"))
      .reduce((sum, entry) => sum + (entry.bytes_on_disk ?? 0), 0),
    tags: list.filter((entry) => !entry.flags.includes("symlink-alias")).reduce((sum, entry) => sum + Math.max(1, entry.aliases.length), 0),
    studio_links: list.filter((entry) => entry.flags.includes("symlink-alias")).map((entry) => entry.name),
  }));
}

function baseEntry(input: {
  id: string;
  name: string;
  store: InventoryEntry["store"];
  storeRoot: string;
  filePath: string;
  flags: string[];
  readable: boolean;
  bytes?: number | null;
  logical?: number | null;
  servedBy?: InventoryEntry["served_by"];
  aliases?: string[];
  shared?: boolean;
  symlink?: boolean;
  format?: string;
  quant?: string | null;
  sha256?: string | null;
  error?: string;
}): MutableEntry {
  return {
    id: input.id,
    catalog_id: null,
    name: input.name,
    store: input.store,
    store_root: forward(input.storeRoot),
    served_by: input.servedBy ?? null,
    path: forward(input.filePath),
    aliases: input.aliases ?? [],
    format: input.format ?? "unknown",
    quant: input.quant ?? null,
    bytes_on_disk: input.bytes ?? null,
    logical_bytes: input.logical ?? input.bytes ?? null,
    shared_blob: input.shared ?? false,
    symlink: input.symlink ?? false,
    readable: input.readable,
    sha256: input.sha256 ?? null,
    verified_at: null,
    family: null,
    flags: input.flags,
    error: input.error,
    fingerprints: [],
  };
}

export function filterInventory(inventory: InventoryFile, opts: { flag?: string; unreadable?: boolean }): InventoryFile {
  let entries = inventory.entries;
  if (opts.flag) {
    const needle = opts.flag.toLowerCase();
    entries = entries.filter((entry) => entry.flags.some((flag) => flag.toLowerCase().includes(needle)));
  }
  if (opts.unreadable) {
    entries = entries.filter((entry) => entry.readable === false || entry.flags.includes("broken-symlink"));
  }
  return { ...inventory, entries };
}
