import { createHash } from "node:crypto";
import { mkdir, open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import type { DatabaseSync } from "node:sqlite";
import { importNodeSqlite } from "./node-sqlite.js";
import { findPack, openPacks, packRelativeDir } from "./packs.js";
import { listRuns, planRun, startTrackedRun } from "./run.js";
import type { PackItem } from "./types.js";

/**
 * Optional sqlite-vec index over pack leads.
 *
 * `ia index build` chunks downloaded packs, embeds each lead on loopback, and
 * stores the vector plus the citation. ZIM articles are read from the file
 * (libzim's directory and zstd/raw clusters). Docs and jsonl are read as text.
 * The embedder is the go-bag Qwen3-Embedding-0.6B GGUF via `llama-server
 * --embedding`, or an Ollama tag when that is the catalog runtime. A pack whose
 * sha256, embedder, and chunker version are unchanged is skipped. A build that
 * stops mid-pack resumes at the next chunk. Search uses the index only when
 * this file exists; otherwise it stays on kiwix and keyword hits.
 */

export const INDEX_SCHEMA = "ia.index/1" as const;
export const DEFAULT_EMBEDDER = "hf:Qwen/Qwen3-Embedding-0.6B-GGUF";
export const CHUNKER_VERSION = "lead-v1";
export const EMBED_PORT = 8091;

const LEAD_CHARS = 900;
const MIN_CHARS = 80;
const DEFAULT_MAX_CHUNKS = 1024;
const PRIOR_CHUNKS_PER_SEC = 4;
const DB_NAME = "indexes/semantic.sqlite";

export interface IndexPackStatus {
  pack_id: string;
  state: "ready" | "building" | "missing";
  sha256: string | null;
  current_sha256: string | null;
  chunks: number;
  embedded: number;
  bytes: number;
  stale: boolean;
  capped: boolean;
  updated_at: string | null;
}

export interface IndexStatus {
  schema: typeof INDEX_SCHEMA;
  path: string;
  embedder_id: string | null;
  chunker: string;
  dim: number | null;
  packs: IndexPackStatus[];
  estimated_bytes: number;
}

export interface IndexBuildPack {
  pack_id: string;
  action: "skip" | "build" | "resume";
  chunks: number;
  embedded: number;
  bytes: number;
  sha256: string;
  capped: boolean;
  estimated_index_bytes: number;
  estimated_seconds: number;
}

export interface IndexBuildReport {
  schema: typeof INDEX_SCHEMA;
  dry_run: boolean;
  embedder_id: string;
  chunker: typeof CHUNKER_VERSION;
  endpoint: string | null;
  started_embedder: boolean;
  packs: IndexBuildPack[];
}

export interface SemanticQueryHit {
  pack_id: string;
  title: string;
  snippet: string;
  citation: string;
  distance: number;
}

export interface SemanticQuery {
  enabled: boolean;
  stale: boolean;
  hits: SemanticQueryHit[];
  note: string | null;
}

interface ChunkDraft {
  title: string;
  text: string;
  citation: string;
}

interface BuildOptions {
  packs?: string[];
  embedder?: string;
  maxChunks?: number;
  dryRun?: boolean;
  rebuild?: boolean;
  /** Loopback embedding server. Tests pass a mock. Does not start llama-server. */
  endpoint?: string;
  fetch?: typeof fetch;
  port?: number | string;
  onProgress?: (line: string) => void;
}

interface QueryOptions {
  query: string;
  packs?: string[];
  limit: number;
  endpoint?: string;
  fetch?: typeof fetch;
  /** When false, do not start llama-server. Default true. */
  start?: boolean;
}

export async function semanticIndexStatus(root: string, packIds: string[] = []): Promise<IndexStatus> {
  const dim = await readDim(root);
  const embedder = await readMeta(root, "embedder_id");
  const packs = await packRows(root, packIds);
  const chunks = packs.reduce((sum, pack) => sum + pack.embedded, 0);
  return {
    schema: INDEX_SCHEMA,
    path: DB_NAME,
    embedder_id: embedder,
    chunker: CHUNKER_VERSION,
    dim,
    packs,
    estimated_bytes: chunks * (dim ?? 1024) * 4,
  };
}

export async function buildSemanticIndex(root: string, opts: BuildOptions = {}): Promise<IndexBuildReport> {
  const embedder = opts.embedder?.trim() || DEFAULT_EMBEDDER;
  const maxChunks = parseMaxChunks(opts.maxChunks);
  const ids = opts.packs ?? [];
  const { packs } = await openPacks(root);
  const chosen: PackItem[] = [];
  if (ids.length === 0) {
    for (const item of packs.items) {
      if (item.kind === "pmtiles") continue;
      if (await directoryHasPayload(path.join(root, ...packRelativeDir(item).split("/")))) chosen.push(item);
    }
  } else {
    for (const id of ids) {
      const item = findPack(packs, id);
      if (!item) throw new Error(`Unknown pack id ${id}`);
      if (item.kind === "pmtiles") throw new Error(`${id} is a map pack. ia index does not embed tiles.`);
      if (!(await directoryHasPayload(path.join(root, ...packRelativeDir(item).split("/"))))) {
        throw new Error(`not downloaded: ${id} has no files under ${packRelativeDir(item)}`);
      }
      chosen.push(item);
    }
  }
  if (chosen.length === 0) throw new Error("no downloaded packs to index");
  if (opts.rebuild && !opts.dryRun) await removeDatabase(root);

  const plans: IndexBuildPack[] = [];
  for (const item of chosen) {
    const sha256 = await hashPack(root, item);
    const existing = await readPackRow(root, item.id);
    const drafts = await collectChunks(root, item, maxChunks);
    const bytes = drafts.reduce((sum, chunk) => sum + chunk.text.length, 0);
    const same = existing
      && existing.sha256 === sha256
      && existing.embedder === embedder
      && existing.chunker === CHUNKER_VERSION
      && existing.chunks === drafts.length;
    let action: IndexBuildPack["action"] = "build";
    if (same && existing.state === "ready" && existing.embedded >= drafts.length && drafts.length > 0) action = "skip";
    else if (same && existing.embedded > 0 && existing.embedded < drafts.length) action = "resume";
    plans.push({
      pack_id: item.id,
      action,
      chunks: drafts.length,
      embedded: action === "skip" ? drafts.length : (action === "resume" ? existing?.embedded ?? 0 : 0),
      bytes,
      sha256,
      capped: drafts.length >= maxChunks,
      estimated_index_bytes: drafts.length * 1024 * 4 + bytes,
      estimated_seconds: Math.ceil(Math.max(0, drafts.length - (action === "resume" ? existing?.embedded ?? 0 : 0)) / PRIOR_CHUNKS_PER_SEC),
    });
  }

  if (opts.dryRun) {
    return {
      schema: INDEX_SCHEMA,
      dry_run: true,
      embedder_id: embedder,
      chunker: CHUNKER_VERSION,
      endpoint: null,
      started_embedder: false,
      packs: plans,
    };
  }

  const needsEmbed = plans.some((plan) => plan.action !== "skip");
  let endpoint: string | null = opts.endpoint ?? null;
  let started = false;
  let style: EmbedStyle = "openai";
  if (needsEmbed && !endpoint) {
    const server = await ensureEmbedder(root, embedder, opts.port);
    endpoint = server.endpoint;
    started = server.started;
    style = server.style;
  }
  if (needsEmbed && endpoint) assertLoopback(endpoint);

  const fetchImpl = opts.fetch ?? fetch;
  let rate = PRIOR_CHUNKS_PER_SEC;
  for (let i = 0; i < chosen.length; i += 1) {
    const item = chosen[i]!;
    const plan = plans[i]!;
    if (plan.action === "skip") {
      opts.onProgress?.(`${item.id} unchanged`);
      continue;
    }
    const drafts = await collectChunks(root, item, maxChunks);
    const done = await embedPack(root, item, plan, drafts, embedder, endpoint as string, style, fetchImpl, (embedded) => {
      const left = drafts.length - embedded;
      const eta = Math.ceil(left / Math.max(rate, 0.1));
      opts.onProgress?.(`${item.id}  ${embedded}/${drafts.length}  eta ${eta}s  index ~${formatMb(embedded * 1024 * 4 + plan.bytes)} MB`);
    }, (observed) => {
      rate = observed;
    });
    plan.embedded = done;
  }

  return {
    schema: INDEX_SCHEMA,
    dry_run: false,
    embedder_id: embedder,
    chunker: CHUNKER_VERSION,
    endpoint,
    started_embedder: started,
    packs: plans,
  };
}

export async function querySemantic(root: string, opts: QueryOptions): Promise<SemanticQuery> {
  const dbPath = databasePath(root);
  try {
    await stat(dbPath);
  } catch {
    return { enabled: false, stale: false, hits: [], note: null };
  }
  const embedder = await readMeta(root, "embedder_id");
  if (!embedder) return { enabled: false, stale: false, hits: [], note: null };
  const rows = await packRows(root, opts.packs ?? []);
  const ready = rows.filter((pack) => pack.embedded > 0);
  if (ready.length === 0) return { enabled: false, stale: false, hits: [], note: null };
  const stale = ready.some((pack) => pack.stale);
  let endpoint = opts.endpoint ?? null;
  let style: EmbedStyle = "openai";
  try {
    if (!endpoint) {
      if (opts.start === false) {
        return { enabled: true, stale, hits: [], note: "Semantic index is present and the embedding server is not running." };
      }
      const server = await ensureEmbedder(root, embedder, undefined);
      endpoint = server.endpoint;
      style = server.style;
    }
    assertLoopback(endpoint);
    const [vector] = await embedTexts(endpoint, style, null, [opts.query], opts.fetch ?? fetch);
    if (!vector) return { enabled: true, stale, hits: [], note: null };
    const hits = await nearest(root, vector, opts.limit, opts.packs ?? []);
    return { enabled: true, stale, hits, note: stale ? "Semantic index is stale. ia index build refreshes changed packs." : null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { enabled: true, stale, hits: [], note: `Semantic index was not queried: ${message}` };
  }
}

export function formatIndexStatus(status: IndexStatus): string {
  if (status.packs.length === 0) return "No semantic index";
  return status.packs
    .map((pack) => {
      const mark = pack.stale ? "stale" : pack.state;
      return `${mark}\t${pack.pack_id}\t${pack.embedded}/${pack.chunks} chunks\t${status.embedder_id ?? ""}`;
    })
    .join("\n");
}

export function formatIndexBuild(report: IndexBuildReport): string {
  const head = report.dry_run ? "dry-run" : `embedder ${report.embedder_id}`;
  const lines = [head];
  if (report.started_embedder && report.endpoint) lines.push(`Started embedding server at ${report.endpoint}`);
  for (const pack of report.packs) {
    lines.push(`${pack.action}\t${pack.pack_id}\t${pack.embedded}/${pack.chunks} chunks\t~${formatMb(pack.estimated_index_bytes)} MB\t~${pack.estimated_seconds}s`);
  }
  return lines.join("\n");
}

type EmbedStyle = "openai" | "ollama";

async function ensureEmbedder(
  root: string,
  embedder: string,
  port: number | string | undefined,
): Promise<{ endpoint: string; started: boolean; style: EmbedStyle }> {
  const runs = await listRuns(root);
  const running = runs.runs.find((run) => run.catalog_id === embedder && run.state === "running" && isLoopbackHost(run.host));
  if (running) {
    const endpoint = embedUrl(running.endpoint, running.runtime);
    const style: EmbedStyle = running.runtime === "ollama" ? "ollama" : "openai";
    await waitUntilReady(endpoint, style);
    return { endpoint, started: false, style };
  }
  const plan = await planRun(root, { catalogId: embedder, port: port ?? EMBED_PORT, runtime: undefined });
  const style: EmbedStyle = plan.runtime === "ollama" ? "ollama" : "openai";
  const argv = style === "openai" ? embeddingArgv(plan.argv) : plan.argv;
  const record = await startTrackedRun(root, {
    catalog_id: plan.catalog_id,
    model: plan.model,
    alias: plan.alias,
    runtime: plan.runtime,
    runtime_catalog_id: plan.runtime_catalog_id,
    binary: plan.binary,
    binary_absolute: plan.binary_absolute,
    argv,
    env: plan.env,
    host: plan.host,
    port: plan.port,
    endpoint: plan.endpoint,
    backend: plan.backend,
    kind: plan.kind,
    checked: plan.checked,
  });
  const endpoint = embedUrl(record.endpoint, record.runtime);
  await waitUntilReady(endpoint, style);
  return { endpoint, started: true, style };
}

/** llama-server chat argv plus the embedding switch. Pooling matches Qwen3-Embedding. */
export function embeddingArgv(chatArgv: readonly string[]): string[] {
  const binary = chatArgv[0] ?? "";
  const modelAt = chatArgv.indexOf("-m");
  const model = chatArgv[modelAt + 1];
  const portAt = chatArgv.indexOf("--port");
  const port = chatArgv[portAt + 1] ?? String(EMBED_PORT);
  if (!model) throw new Error("llama-server plan has no -m model");
  return [binary, "--embedding", "--pooling", "last", "--host", "127.0.0.1", "--port", port, "-m", model, "-c", "1024"];
}

async function waitUntilReady(endpoint: string, style: EmbedStyle): Promise<void> {
  const health = style === "ollama" ? endpoint.replace(/\/api\/embed$/, "/") : endpoint.replace(/\/v1\/embeddings$/, "/health");
  const deadline = Date.now() + 120_000;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(health, { signal: AbortSignal.timeout(2_000) });
      const text = await response.text();
      if (response.status === 200 && !/loading/i.test(text)) return;
      last = `${response.status} ${text.slice(0, 160)}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`embedding server did not finish loading: ${last}`);
}

function embedUrl(endpoint: string, runtime: string): string {
  if (runtime === "ollama") {
    const url = new URL(endpoint);
    return `http://${url.hostname}:${url.port}/api/embed`;
  }
  const base = endpoint.endsWith("/") ? endpoint.slice(0, -1) : endpoint;
  return base.endsWith("/v1") ? `${base}/embeddings` : `${base}/v1/embeddings`;
}

async function embedPack(
  root: string,
  item: PackItem,
  plan: IndexBuildPack,
  drafts: ChunkDraft[],
  embedder: string,
  endpoint: string,
  style: EmbedStyle,
  fetchImpl: typeof fetch,
  progress: (embedded: number) => void,
  onRate: (chunksPerSec: number) => void,
): Promise<number> {
  const db = await openDatabase(root);
  try {
    const resume = plan.action === "resume";
    if (!resume) {
      deletePack(db, item.id);
      const insert = db.prepare("INSERT INTO chunks (pack_id, idx, citation, title, text, embedded) VALUES (?, ?, ?, ?, ?, 0)");
      for (let idx = 0; idx < drafts.length; idx += 1) {
        const chunk = drafts[idx]!;
        insert.run(item.id, idx, chunk.citation, chunk.title, chunk.text);
      }
      upsertPack(db, item.id, plan.sha256, embedder, drafts.length, 0, plan.bytes, "building", plan.capped);
    }
    const pending = db.prepare(
      "SELECT id, idx, text FROM chunks WHERE pack_id = ? AND embedded = 0 ORDER BY idx",
    ).all(item.id) as Array<{ id: number | bigint; idx: number; text: string }>;
    const started = Date.now();
    let done = plan.embedded;
    for (const row of pending) {
      const [vector] = await embedTexts(endpoint, style, null, [row.text], fetchImpl);
      if (!vector) throw new Error("embedding server returned no vector");
      ensureVecTable(db, vector.length);
      db.prepare("DELETE FROM vec_chunks WHERE rowid = ?").run(BigInt(row.id));
      db.prepare("INSERT INTO vec_chunks(rowid, embedding) VALUES (?, ?)").run(BigInt(row.id), vectorBlob(vector));
      db.prepare("UPDATE chunks SET embedded = 1 WHERE id = ?").run(row.id);
      done += 1;
      upsertPack(db, item.id, plan.sha256, embedder, drafts.length, done, plan.bytes, done >= drafts.length ? "ready" : "building", plan.capped);
      const elapsed = (Date.now() - started) / 1000;
      if (elapsed > 0.2) onRate((done - plan.embedded) / elapsed);
      progress(done);
    }
    upsertPack(db, item.id, plan.sha256, embedder, drafts.length, done, plan.bytes, "ready", plan.capped);
    return done;
  } finally {
    db.close();
  }
}

async function embedTexts(
  endpoint: string,
  style: EmbedStyle,
  model: string | null,
  texts: string[],
  fetchImpl: typeof fetch,
): Promise<Float32Array[]> {
  assertLoopback(endpoint);
  const body = style === "ollama"
    ? { model: model ?? "embed", input: texts.length === 1 ? texts[0] : texts }
    : { input: texts.length === 1 ? texts[0] : texts };
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`embedding server returned ${response.status}: ${text.slice(0, 180)}`);
  }
  const parsed = JSON.parse(text) as {
    data?: Array<{ embedding?: number[] }>;
    embedding?: number[] | number[][];
    embeddings?: number[][];
  };
  const vectors: number[][] = [];
  if (Array.isArray(parsed.data)) {
    for (const row of parsed.data) if (row.embedding) vectors.push(row.embedding);
  } else if (Array.isArray(parsed.embeddings)) {
    vectors.push(...parsed.embeddings);
  } else if (Array.isArray(parsed.embedding) && typeof parsed.embedding[0] === "number") {
    vectors.push(parsed.embedding as number[]);
  } else if (Array.isArray(parsed.embedding)) {
    vectors.push(...(parsed.embedding as number[][]));
  }
  if (vectors.length !== texts.length) throw new Error(`embedding server returned ${vectors.length} vectors for ${texts.length} inputs`);
  return vectors.map((row) => normalize(Float32Array.from(row)));
}

async function nearest(root: string, vector: Float32Array, limit: number, packIds: string[]): Promise<SemanticQueryHit[]> {
  const db = await openDatabase(root);
  try {
    const dim = Number((db.prepare("SELECT value FROM meta WHERE key = 'dim'").get() as { value?: string } | undefined)?.value ?? 0);
    if (!dim || vector.length !== dim) return [];
    const rows = db.prepare(
      "SELECT rowid, distance FROM vec_chunks WHERE embedding MATCH ? AND k = ?",
    ).all(vectorBlob(vector), Math.min(100, Math.max(limit * 4, limit))) as Array<{ rowid: number | bigint; distance: number }>;
    const hits: SemanticQueryHit[] = [];
    const allowed = new Set(packIds);
    const chunk = db.prepare("SELECT pack_id, title, text, citation FROM chunks WHERE id = ?");
    for (const row of rows) {
      const found = chunk.get(row.rowid) as { pack_id: string; title: string; text: string; citation: string } | undefined;
      if (!found) continue;
      if (allowed.size > 0 && !allowed.has(found.pack_id)) continue;
      // Unit-length Qwen3 embeddings: a paraphrase is near 1.0 and an unrelated
      // sentence is near 1.25. 1.10 keeps the paraphrase and drops the rest.
      if (Number(row.distance) > 1.1) continue;
      hits.push({
        pack_id: found.pack_id,
        title: found.title,
        snippet: found.text.slice(0, 280),
        citation: found.citation,
        distance: Number(row.distance),
      });
      if (hits.length >= limit) break;
    }
    return hits;
  } finally {
    db.close();
  }
}

async function collectChunks(root: string, item: PackItem, maxChunks: number): Promise<ChunkDraft[]> {
  const dir = path.join(root, ...packRelativeDir(item).split("/"));
  const zims = await listFiles(dir, (name) => name.toLowerCase().endsWith(".zim"));
  const chunks: ChunkDraft[] = [];
  if (item.kind === "zim" || zims.length > 0) {
    for (const zim of zims) {
      const book = bookNameFromZim(zim);
      for (const article of await readZimArticles(zim)) {
        if (chunks.length >= maxChunks) return chunks;
        const text = lead(htmlToText(article.html));
        if (text.length < MIN_CHARS) continue;
        chunks.push({
          title: article.title || book,
          text,
          citation: `kiwix/${item.id}/${book}/${article.url}`,
        });
      }
    }
    return chunks;
  }
  const files = await listFiles(dir, (name) => TEXT_EXT.has(path.extname(name).toLowerCase()) || name.toLowerCase().endsWith(".zip") || name.toLowerCase().endsWith(".jsonl") || name.toLowerCase().endsWith(".ndjson"));
  for (const file of files) {
    if (chunks.length >= maxChunks) break;
    const rel = path.relative(root, file).split(path.sep).join("/");
    const ext = path.extname(file).toLowerCase();
    if (ext === ".jsonl" || ext === ".ndjson") {
      const raw = await readHead(file, 1024 * 1024);
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length && chunks.length < maxChunks; i += 1) {
        const line = lines[i]?.trim();
        if (!line) continue;
        let title = `${path.basename(file)} line ${i + 1}`;
        let text = line;
        try {
          const parsed = JSON.parse(line) as { title?: unknown; text?: unknown; content?: unknown };
          if (typeof parsed.title === "string" && parsed.title.trim()) title = parsed.title.trim();
          if (typeof parsed.text === "string") text = parsed.text;
          else if (typeof parsed.content === "string") text = parsed.content;
        } catch {
          // The line is still text.
        }
        const leadText = lead(text);
        if (leadText.length < MIN_CHARS) continue;
        chunks.push({ title, text: leadText, citation: `${rel}#line=${i + 1}` });
      }
      continue;
    }
    if (ext === ".zip") {
      const info = await stat(file);
      if (info.size > 32 * 1024 * 1024) continue;
      const buf = await readExact(file, info.size);
      for (const entry of listZipText(buf)) {
        if (chunks.length >= maxChunks) break;
        const text = lead(entry.ext === ".html" || entry.ext === ".htm" ? htmlToText(entry.text) : entry.text);
        if (text.length < MIN_CHARS) continue;
        chunks.push({
          title: entry.title,
          text,
          citation: `${rel}#entry=${encodeURIComponent(entry.name)}`,
        });
      }
      continue;
    }
    const raw = await readHead(file, 256 * 1024);
    const text = lead(ext === ".html" || ext === ".htm" ? htmlToText(raw) : raw);
    if (text.length < MIN_CHARS) continue;
    const title = ext === ".html" || ext === ".htm" ? htmlTitle(raw) || fileTitle(file) : fileTitle(file);
    chunks.push({ title, text, citation: rel });
  }
  return chunks;
}

const TEXT_EXT = new Set([".txt", ".md", ".markdown", ".html", ".htm", ".rst"]);

async function hashPack(root: string, item: PackItem): Promise<string> {
  const dir = path.join(root, ...packRelativeDir(item).split("/"));
  const files = await listFiles(dir, () => true);
  const hash = createHash("sha256");
  hash.update(CHUNKER_VERSION);
  hash.update("\0");
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    hash.update(rel);
    hash.update("\0");
    hash.update(await sha256File(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  const handle = await open(file, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let pos = 0;
    while (true) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      hash.update(buf.subarray(0, bytesRead));
      pos += bytesRead;
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

interface ZimArticle {
  url: string;
  title: string;
  html: string;
}

async function readZimArticles(file: string): Promise<ZimArticle[]> {
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    const buf = Buffer.alloc(info.size);
    await handle.read(buf, 0, buf.length, 0);
    if (buf.toString("utf8", 0, 4) !== "ZIM\u0004") throw new Error(`not a ZIM file: ${file}`);
    const major = buf.readUInt16LE(4);
    if (major !== 5 && major !== 6) throw new Error(`unsupported ZIM version ${major} in ${path.basename(file)}`);
    const articleCount = buf.readUInt32LE(24);
    const clusterCount = buf.readUInt32LE(28);
    const urlPtrPos = Number(buf.readBigUInt64LE(32));
    const clusterPtrPos = Number(buf.readBigUInt64LE(48));
    const mimePos = Number(buf.readBigUInt64LE(56));
    const mimes: string[] = [];
    let cursor = mimePos;
    while (cursor < urlPtrPos && mimes.length < 64) {
      const end = buf.indexOf(0, cursor);
      if (end <= cursor) break;
      mimes.push(buf.toString("utf8", cursor, end));
      cursor = end + 1;
    }
    const htmlMime = mimes.indexOf("text/html");
    const clusters: number[] = [];
    for (let i = 0; i < clusterCount; i += 1) clusters.push(Number(buf.readBigUInt64LE(clusterPtrPos + i * 8)));
    clusters.push(clusterPtrPos);
    const cache = new Map<number, Buffer[]>();
    const articles: ZimArticle[] = [];
    for (let i = 0; i < articleCount; i += 1) {
      const off = Number(buf.readBigUInt64LE(urlPtrPos + i * 8));
      const mime = buf.readUInt16LE(off);
      if (mime === 0xffff || mime !== htmlMime) continue;
      const param = buf[off + 2] ?? 0;
      const cluster = buf.readUInt32LE(off + 8);
      const blobNo = buf.readUInt32LE(off + 12);
      const urlStart = off + 16 + param;
      const urlEnd = buf.indexOf(0, urlStart);
      if (urlEnd < 0 || cluster >= clusterCount) continue;
      const url = buf.toString("utf8", urlStart, urlEnd);
      const titleEnd = buf.indexOf(0, urlEnd + 1);
      const dirTitle = titleEnd > urlEnd ? buf.toString("utf8", urlEnd + 1, titleEnd) : "";
      let blobs = cache.get(cluster);
      if (!blobs) {
        blobs = inflateCluster(buf, clusters[cluster] ?? 0, clusters[cluster + 1] ?? clusters[cluster] ?? 0);
        cache.set(cluster, blobs);
      }
      const blob = blobs[blobNo];
      if (!blob || blob.length === 0) continue;
      const html = blob.toString("utf8");
      articles.push({ url, title: htmlTitle(html) || dirTitle || url, html });
    }
    return articles;
  } finally {
    await handle.close();
  }
}

function inflateCluster(file: Buffer, start: number, end: number): Buffer[] {
  if (end <= start + 1) return [];
  const info = file[start] ?? 0;
  const comp = info & 0x0f;
  const extended = (info & 0x10) !== 0;
  const raw = file.subarray(start + 1, end);
  let data: Buffer;
  if (comp === 5) data = zlib.zstdDecompressSync(raw);
  else if (comp === 1 || comp === 0) data = raw;
  else return [];
  const width = extended ? 8 : 4;
  const offsets: number[] = [];
  let cursor = 0;
  while (cursor + width <= data.length && offsets.length < 100000) {
    const off = extended ? Number(data.readBigUInt64LE(cursor)) : data.readUInt32LE(cursor);
    offsets.push(off);
    cursor += width;
    if (offsets[0] === cursor) break;
  }
  const blobs: Buffer[] = [];
  for (let i = 0; i < offsets.length - 1; i += 1) {
    const from = offsets[i] ?? 0;
    const to = offsets[i + 1] ?? from;
    if (to < from || to > data.length) continue;
    blobs.push(data.subarray(from, to));
  }
  return blobs;
}

function bookNameFromZim(filePath: string): string {
  const base = path.win32.basename(filePath.replace(/\\/g, "/"));
  return base.replace(/\.zim[a-z]*$/, "").replace(/ /g, "_").replace(/\+/g, "plus");
}

function lead(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, LEAD_CHARS);
}

function databasePath(root: string): string {
  return path.join(root, ...DB_NAME.split("/"));
}

async function openDatabase(root: string): Promise<DatabaseSync> {
  await mkdir(path.dirname(databasePath(root)), { recursive: true });
  const { DatabaseSync } = await importNodeSqlite();
  const sqliteVec = await import("sqlite-vec");
  const db = new DatabaseSync(databasePath(root), { allowExtension: true });
  sqliteVec.load(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS packs (
      pack_id TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      embedder TEXT NOT NULL,
      chunker TEXT NOT NULL,
      chunks INTEGER NOT NULL,
      embedded INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      state TEXT NOT NULL,
      capped INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY,
      pack_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      citation TEXT NOT NULL,
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      embedded INTEGER NOT NULL DEFAULT 0,
      UNIQUE(pack_id, idx)
    );
  `);
  return db;
}

function ensureVecTable(db: DatabaseSync, dim: number): void {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'dim'").get() as { value?: string } | undefined;
  if (!row?.value) {
    db.exec(`CREATE VIRTUAL TABLE vec_chunks USING vec0(embedding float[${dim}])`);
    db.prepare("INSERT INTO meta (key, value) VALUES ('dim', ?)").run(String(dim));
    return;
  }
  if (Number(row.value) !== dim) {
    throw new Error(`semantic index dimension is ${row.value}; this embedder returned ${dim}. ia index build --rebuild starts a new file.`);
  }
}

function deletePack(db: DatabaseSync, packId: string): void {
  const ids = db.prepare("SELECT id FROM chunks WHERE pack_id = ?").all(packId) as Array<{ id: number | bigint }>;
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'vec_chunks'").get();
  if (exists) {
    const drop = db.prepare("DELETE FROM vec_chunks WHERE rowid = ?");
    for (const row of ids) drop.run(BigInt(row.id));
  }
  db.prepare("DELETE FROM chunks WHERE pack_id = ?").run(packId);
  db.prepare("DELETE FROM packs WHERE pack_id = ?").run(packId);
}

function upsertPack(
  db: DatabaseSync,
  packId: string,
  sha256: string,
  embedder: string,
  chunks: number,
  embedded: number,
  bytes: number,
  state: "building" | "ready",
  capped: boolean,
): void {
  db.prepare(`
    INSERT INTO packs (pack_id, sha256, embedder, chunker, chunks, embedded, bytes, state, capped, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(pack_id) DO UPDATE SET
      sha256 = excluded.sha256,
      embedder = excluded.embedder,
      chunker = excluded.chunker,
      chunks = excluded.chunks,
      embedded = excluded.embedded,
      bytes = excluded.bytes,
      state = excluded.state,
      capped = excluded.capped,
      updated_at = excluded.updated_at
  `).run(packId, sha256, embedder, CHUNKER_VERSION, chunks, embedded, bytes, state, capped ? 1 : 0, new Date().toISOString());
  db.prepare("INSERT INTO meta (key, value) VALUES ('embedder_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(embedder);
}

async function removeDatabase(root: string): Promise<void> {
  const { rm } = await import("node:fs/promises");
  await rm(databasePath(root), { force: true });
  await rm(`${databasePath(root)}-wal`, { force: true });
  await rm(`${databasePath(root)}-shm`, { force: true });
}

interface StoredPack {
  sha256: string;
  embedder: string;
  chunker: string;
  state: string;
  embedded: number;
  chunks: number;
}

async function readPackRow(root: string, packId: string): Promise<StoredPack | null> {
  try {
    await stat(databasePath(root));
  } catch {
    return null;
  }
  const db = await openDatabase(root);
  try {
    const row = db.prepare("SELECT sha256, embedder, chunker, state, embedded, chunks FROM packs WHERE pack_id = ?").get(packId) as StoredPack | undefined;
    return row ?? null;
  } finally {
    db.close();
  }
}

async function readMeta(root: string, key: string): Promise<string | null> {
  try {
    await stat(databasePath(root));
  } catch {
    return null;
  }
  const db = await openDatabase(root);
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value?: string } | undefined;
    return row?.value ?? null;
  } finally {
    db.close();
  }
}

async function readDim(root: string): Promise<number | null> {
  const value = await readMeta(root, "dim");
  return value ? Number(value) : null;
}

async function packRows(root: string, packIds: string[]): Promise<IndexPackStatus[]> {
  let stored: Array<StoredPack & { pack_id: string; bytes: number; capped: number; updated_at: string }> = [];
  try {
    await stat(databasePath(root));
    const db = await openDatabase(root);
    try {
      stored = db.prepare("SELECT pack_id, sha256, embedder, chunker, state, embedded, chunks, bytes, capped, updated_at FROM packs").all() as unknown as typeof stored;
    } finally {
      db.close();
    }
  } catch {
    stored = [];
  }
  const { packs } = await openPacks(root);
  const wanted = new Set(packIds);
  const out: IndexPackStatus[] = [];
  for (const row of stored) {
    if (wanted.size > 0 && !wanted.has(row.pack_id)) continue;
    const item = findPack(packs, row.pack_id);
    let current: string | null = null;
    if (item) {
      try {
        current = await hashPack(root, item);
      } catch {
        current = null;
      }
    }
    out.push({
      pack_id: row.pack_id,
      state: row.state === "ready" ? "ready" : "building",
      sha256: row.sha256,
      current_sha256: current,
      chunks: row.chunks,
      embedded: row.embedded,
      bytes: row.bytes,
      stale: current != null && current !== row.sha256,
      capped: row.capped === 1,
      updated_at: row.updated_at,
    });
  }
  return out;
}

function normalize(values: Float32Array): Float32Array {
  let sum = 0;
  for (const value of values) sum += value * value;
  const norm = Math.sqrt(sum) || 1;
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) out[i] = (values[i] ?? 0) / norm;
  return out;
}

function vectorBlob(values: Float32Array): Buffer {
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength);
}

function parseMaxChunks(value: number | undefined): number {
  if (value == null) return DEFAULT_MAX_CHUNKS;
  if (!Number.isInteger(value) || value < 1 || value > 20000) throw new Error("max-chunks must be an integer from 1 to 20000");
  return value;
}

function assertLoopback(raw: string): void {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("embedding server must be http on loopback");
  if (!isLoopbackHost(url.hostname)) throw new Error(`embedding stays on loopback. Refusing ${url.hostname}.`);
}

function isLoopbackHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase();
  return name === "127.0.0.1" || name === "localhost" || name === "::1";
}

async function directoryHasPayload(dir: string): Promise<boolean> {
  try {
    const names = await readdir(dir);
    return names.some((name) => !name.startsWith(".") && !name.endsWith(".partial"));
  } catch {
    return false;
  }
}

async function listFiles(dir: string, accept: (name: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let names;
    try {
      names = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of names) {
      if (ent.name.startsWith(".") || ent.name === "node_modules" || ent.isSymbolicLink()) continue;
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) stack.push(abs);
      else if (ent.isFile() && accept(ent.name)) out.push(abs);
    }
  }
  return out.sort();
}

async function readHead(file: string, max: number): Promise<string> {
  const info = await stat(file);
  return (await readExact(file, Math.min(info.size, max))).toString("utf8");
}

async function readExact(file: string, len: number): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buf = Buffer.alloc(len);
    await handle.read(buf, 0, len, 0);
    return buf;
  } finally {
    await handle.close();
  }
}

function listZipText(buf: Buffer): Array<{ name: string; ext: string; title: string; text: string }> {
  const eocd = findEocd(buf);
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let cursor = buf.readUInt32LE(eocd + 16);
  const out: Array<{ name: string; ext: string; title: string; text: string }> = [];
  for (let n = 0; n < count; n += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.toString("utf8", cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;
    const ext = path.extname(name).toLowerCase();
    if (!TEXT_EXT.has(ext) || name.includes("..")) continue;
    if (localOffset + 30 > buf.length) continue;
    const localName = buf.readUInt16LE(localOffset + 26);
    const localExtra = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localName + localExtra;
    const slice = buf.subarray(start, start + compSize);
    let data: Buffer | null = null;
    if (method === 0) data = slice;
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(slice);
      } catch {
        data = null;
      }
    }
    if (!data) continue;
    const text = data.toString("utf8");
    out.push({ name, ext, title: htmlTitle(text) || fileTitle(name), text });
  }
  return out;
}

function findEocd(buf: Buffer): number {
  const start = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= start; i -= 1) {
    if (buf.readUInt32LE(i) !== 0x06054b50) continue;
    if (i + 22 + buf.readUInt16LE(i + 20) === buf.length) return i;
  }
  return -1;
}

function fileTitle(name: string): string {
  const base = name.split("/").pop() ?? name;
  return base.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || base;
}

function htmlTitle(html: string): string | null {
  const match = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match?.[1]) return null;
  const text = htmlToText(match[1]);
  return text || null;
}

function htmlToText(value: string): string {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}
