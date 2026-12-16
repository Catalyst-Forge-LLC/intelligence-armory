import { open, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { isKiwixPlan, listKiwix, startKiwix } from "./kiwix.js";
import { findPack, openPacks, packRelativeDir, parsePackTier } from "./packs.js";
import { armoryRelative, insideRoot } from "./paths.js";
import { querySemantic } from "./semantic-index.js";
import type { PackItem, PackTier } from "./types.js";

/**
 * Full-text search over downloaded knowledge packs.
 *
 * ZIMs go through kiwix-serve (kiwix-tools 3.8.2 / libkiwix). One request per
 * book, because a mixed-language library returns "confusion of tongues" and
 * the default `--searchLimit` does not make that safe:
 *   GET /search?pattern=...&content=<book>&format=xml&pageLength=N&start=0
 * `content` is the URL book name. libkiwix derives it from the file name
 * (`Book::getHumanReadableIdFromPath`): drop directories and a trailing
 * `.zim`, turn spaces into `_`, and turn `+` into `plus`.
 * `format=xml` is RSS. Each `<item>` has `<title>`, `<link>` (a `/content/`
 * path), and `<description>` (a snippet, with `<b>` around matched words).
 * The link, joined to the loopback endpoint, is the citation.
 *
 * kiwix-search in that same release prints titles only, with no path, so it
 * cannot cite. This module does not shell out to it.
 *
 * Other packs are a capped keyword scan of text, zip, and tar files under the
 * pack directory. Scores are comparable across the two sources: a kiwix hit
 * starts at 150 and drops by 5 per rank, a keyword title that contains the
 * whole query scores 120, and a body hit scores 30 to 70. Higher is better.
 * When indexes/semantic.sqlite exists, those hits are fused with the semantic
 * index (reciprocal rank). No index means this path is unchanged.
 */

export const SEARCH_SCHEMA = "ia.search/1" as const;
export const READ_SCHEMA = "ia.read/1" as const;
export const PACK_LIST_SCHEMA = "ia.packs.list/1" as const;

const KIWIX_TOP_SCORE = 150;
const KEYWORD_TITLE_PHRASE = 120;
const KEYWORD_TITLE = 80;
const KEYWORD_BODY_PHRASE = 60;
const KEYWORD_BODY = 30;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;
const MAX_TEXT_FILES = 400;
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const MAX_KEYWORD_HITS = 200;
const HITS_PER_FILE = 8;
const READ_BYTES = 2 * 1024 * 1024;
const READ_CHARS = 48_000;
const SNIPPET_CHARS = 280;
const FETCH_TIMEOUT_MS = 20_000;

const TEXT_EXT = new Set([
  ".txt", ".md", ".markdown", ".html", ".htm", ".xhtml", ".rst", ".org", ".adoc",
  ".csv", ".json", ".jsonl", ".ndjson", ".py", ".rs", ".go", ".ts", ".js", ".c",
  ".h", ".cc", ".hh", ".cpp", ".hpp", ".toml", ".yaml", ".yml", ".ini", ".cfg", ".tex",
]);

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "...",
  rsquo: "'",
  lsquo: "'",
  rdquo: "\"",
  ldquo: "\"",
};

export interface SearchLicense {
  id: string;
  review: boolean;
  attribution: string | null;
}

export interface SearchHit {
  title: string;
  snippet: string;
  pack_id: string;
  kind: string;
  license: SearchLicense;
  citation: string;
  score: number;
  source: "kiwix" | "keyword" | "semantic" | "hybrid";
}

export interface SearchReport {
  schema: typeof SEARCH_SCHEMA;
  query: string;
  limit: number;
  endpoint: string | null;
  /** True when this call started kiwix-serve because none was running. */
  started: boolean;
  results: SearchHit[];
  unserved: Array<{ pack_id: string; reason: string }>;
  notes: string[];
  kiwix_error: string | null;
  keyword_truncated: boolean;
  index: { enabled: boolean; stale: boolean; hits: number };
}

export interface ReadReport {
  schema: typeof READ_SCHEMA;
  citation: string;
  pack_id: string | null;
  title: string | null;
  text: string;
  truncated: boolean;
  license: SearchLicense | null;
}

export interface PackSummary {
  id: string;
  name: string;
  kind: string;
  tier: PackTier;
  bytes: number;
  license: SearchLicense;
  downloaded: boolean;
  path: string;
}

export interface SearchOptions {
  query: string;
  /** Pack ids. Empty searches every downloaded pack. */
  packs?: string[];
  limit?: number;
  /** Start kiwix-serve on 127.0.0.1 when ZIMs are on disk and no server is running. Default true. */
  start?: boolean;
  port?: number | string;
  /** Use this loopback Kiwix server instead of runs.json. Does not start one. */
  endpoint?: string;
  /** Use this loopback embedding server. Does not start llama-server. */
  embedEndpoint?: string;
  /** When false, ignore indexes/semantic.sqlite. Default true. */
  semantic?: boolean;
  fetch?: typeof fetch;
}

export interface ReadOptions {
  citation: string;
  fetch?: typeof fetch;
}

interface ZimTarget {
  item: PackItem;
  zims: string[];
}

interface Budget {
  files: number;
  bytes: number;
  hits: SearchHit[];
  /** Stop walking. A single long file does not set this. */
  stop: boolean;
  /** A file or the walk was cut short. */
  truncated: boolean;
  perFile: number;
}

/** Book name kiwix-serve uses for `content=` and `/content/<name>/`. */
export function bookNameFromZim(filePath: string): string {
  const base = path.win32.basename(filePath.replace(/\\/g, "/"));
  return base.replace(/\.zim[a-z]*$/, "").replace(/ /g, "_").replace(/\+/g, "plus");
}

export function parseKiwixSearchXml(xml: string): Array<{ title: string; snippet: string; link: string }> {
  const hits = [];
  const items = xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const item of items) {
    const block = item[1] ?? "";
    const title = firstTag(block, "title");
    const link = firstTag(block, "link");
    if (!title || !link) continue;
    const description = firstTag(block, "description") ?? "";
    hits.push({
      title: collapse(toPlain(title)),
      snippet: collapse(toPlain(description)).slice(0, SNIPPET_CHARS),
      link: decodeEntities(link).trim(),
    });
  }
  return hits;
}

export async function searchPacks(root: string, opts: SearchOptions): Promise<SearchReport> {
  const query = opts.query.trim();
  const terms = queryTerms(query);
  if (terms.length === 0) throw new Error("ia search requires a query");
  const limit = parseLimit(opts.limit);
  const ids = opts.packs ?? [];
  const { packs } = await openPacks(root);
  const explicit = ids.length > 0;
  const chosen: PackItem[] = [];
  for (const id of ids) {
    const item = findPack(packs, id);
    if (!item) throw new Error(`Unknown pack id ${id}`);
    chosen.push(item);
  }
  const items = explicit ? chosen : packs.items;
  const notes: string[] = [];
  const zimTargets: ZimTarget[] = [];
  const keywordTargets: PackItem[] = [];
  for (const item of items) {
    if (item.kind === "pmtiles") {
      if (explicit) notes.push(`${item.id} is a map pack. ia search does not query tiles.`);
      continue;
    }
    const dir = packDir(root, item);
    const present = await packHasPayload(dir);
    if (!present) {
      if (explicit) throw new Error(`not downloaded: ${item.id} has no files under ${packRelativeDir(item)}`);
      continue;
    }
    const zims = item.kind === "zim" || item.serves.includes("kiwix-serve") ? await listZims(dir) : [];
    if (item.kind === "zim" || (item.serves.includes("kiwix-serve") && zims.length > 0)) {
      if (zims.length === 0) {
        if (explicit) throw new Error(`not downloaded: ${item.id} has no .zim file under ${packRelativeDir(item)}`);
        continue;
      }
      zimTargets.push({ item, zims });
      continue;
    }
    keywordTargets.push(item);
  }

  const budget: Budget = { files: 0, bytes: 0, hits: [], stop: false, truncated: false, perFile: 0 };
  for (const item of keywordTargets) {
    if (budget.stop) break;
    await scanPack(root, item, terms, budget);
  }

  const unserved: Array<{ pack_id: string; reason: string }> = [];
  let endpoint: string | null = null;
  let started = false;
  let kiwixError: string | null = null;
  if (zimTargets.length > 0) {
    const located = await locateKiwix(root, opts, zimTargets);
    endpoint = located.endpoint;
    started = located.started;
    kiwixError = located.error;
    if (!endpoint && opts.start === false) {
      for (const target of zimTargets) {
        unserved.push({ pack_id: target.item.id, reason: "no Kiwix server is running" });
      }
    }
    if (endpoint) {
      const fetchImpl = opts.fetch ?? fetch;
      for (const target of zimTargets) {
        for (const zim of target.zims) {
          const book = bookNameFromZim(zim);
          try {
            const found = await queryBook(fetchImpl, endpoint, book, query, limit);
            if (found.reason) {
              unserved.push({ pack_id: target.item.id, reason: found.reason });
              continue;
            }
            found.hits.forEach((hit, index) => {
              budget.hits.push({
                title: hit.title || book,
                snippet: hit.snippet,
                pack_id: target.item.id,
                kind: target.item.kind,
                license: licenseOf(target.item),
                citation: joinCitation(endpoint as string, hit.link),
                score: Math.max(10, KIWIX_TOP_SCORE - index * 5),
                source: "kiwix",
              });
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            unserved.push({ pack_id: target.item.id, reason: message });
          }
        }
      }
    }
  }

  if (kiwixError && explicit && zimTargets.length > 0 && keywordTargets.length === 0 && budget.hits.length === 0) {
    throw new Error(kiwixError);
  }

  const index = { enabled: false, stale: false, hits: 0 };
  if (opts.semantic !== false) {
    const semantic = await querySemantic(root, {
      query,
      packs: ids,
      limit,
      endpoint: opts.embedEndpoint,
      fetch: opts.fetch,
      start: !opts.embedEndpoint,
    });
    index.enabled = semantic.enabled;
    index.stale = semantic.stale;
    index.hits = semantic.hits.length;
    if (semantic.note) notes.push(semantic.note);
    if (semantic.hits.length > 0) {
      const semanticHits: SearchHit[] = semantic.hits.map((hit) => {
        const item = findPack(packs, hit.pack_id);
        return {
          title: hit.title,
          snippet: hit.snippet,
          pack_id: hit.pack_id,
          kind: item?.kind ?? "zim",
          license: item ? licenseOf(item) : { id: "unknown", review: true, attribution: null },
          citation: publicCitation(hit.citation, endpoint),
          score: 0,
          source: "semantic",
        };
      });
      budget.hits = fuseHits(budget.hits, semanticHits);
    }
  }

  const seen = new Set<string>();
  const results = budget.hits
    .sort((a, b) => b.score - a.score || (a.pack_id < b.pack_id ? -1 : a.pack_id > b.pack_id ? 1 : 0) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
    .filter((hit) => {
      if (seen.has(hit.citation)) return false;
      seen.add(hit.citation);
      return true;
    })
    .slice(0, limit);

  return {
    schema: SEARCH_SCHEMA,
    query,
    limit,
    endpoint,
    started,
    results,
    unserved,
    notes,
    kiwix_error: kiwixError,
    keyword_truncated: budget.truncated,
    index,
  };
}

export async function readCitation(root: string, opts: ReadOptions): Promise<ReadReport> {
  const citation = opts.citation.trim();
  if (!citation) throw new Error("ia read requires a citation");
  if (citation.startsWith("kiwix/")) {
    const parsed = parseKiwixCitation(citation);
    if (!parsed) throw new Error("citation is not a kiwix article");
    const running = (await listKiwix(root)).runs.find((run) => run.state === "running" && isLoopbackHost(run.host));
    let endpoint = running?.endpoint ?? null;
    if (!endpoint) {
      const started = await startKiwix(root, { packs: [parsed.packId] });
      if (isKiwixPlan(started)) throw new Error("kiwix-serve was not started");
      endpoint = started.endpoint;
    }
    return readCitation(root, { ...opts, citation: publicCitation(citation, endpoint) });
  }
  const { packs } = await openPacks(root);
  if (/^https?:\/\//i.test(citation)) {
    const fetched = await fetchLoopback(opts.fetch ?? fetch, citation, READ_BYTES);
    if (looksBinary(fetched.body)) throw new Error("citation is not text");
    const html = isHtml(fetched.contentType, fetched.body);
    const text = capText(html ? htmlToText(fetched.body) : collapseKeepBreaks(fetched.body));
    const book = bookFromContentUrl(fetched.url);
    const item = book ? await packForBook(root, packs.items, book) : null;
    return {
      schema: READ_SCHEMA,
      citation,
      pack_id: item?.id ?? null,
      title: html ? htmlTitle(fetched.body) : null,
      text: text.value,
      truncated: fetched.truncated || text.truncated,
      license: item ? licenseOf(item) : null,
    };
  }
  const hash = citation.indexOf("#");
  const spec = hash >= 0 ? citation.slice(0, hash) : citation;
  const fragment = hash >= 0 ? citation.slice(hash + 1) : "";
  const abs = path.isAbsolute(spec) ? path.resolve(spec) : path.resolve(root, spec);
  if (!insideRoot(root, abs)) throw new Error("citation is outside the armory");
  let real = abs;
  try {
    real = await realpath(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (!insideRoot(root, real)) throw new Error("citation is outside the armory");
  const rel = armoryRelative(root, real);
  if (!rel || !rel.startsWith("knowledge/")) throw new Error("citation is not under knowledge/");
  const item = packForRelative(packs.items, rel);
  const entry = fragmentValue(fragment, "entry");
  const line = fragmentValue(fragment, "line");
  const baseName = path.basename(real).toLowerCase();
  let raw: string;
  let truncated = false;
  if (entry) {
    raw = await readArchiveEntry(real, entry);
  } else if (baseName.endsWith(".tar.gz") || baseName.endsWith(".tgz") || baseName.endsWith(".tar") || baseName.endsWith(".zip")) {
    throw new Error("citation is an archive. Use the #entry= link from ia search.");
  } else if (baseName.endsWith(".gz")) {
    const info = await stat(real);
    if (info.size > MAX_ARCHIVE_BYTES) throw new Error("citation archive is larger than the search reader allows");
    const inflated = gunzip(await readExact(real, info.size), READ_BYTES);
    if (!inflated) throw new Error("citation archive could not be read");
    raw = inflated.toString("utf8");
    truncated = inflated.length >= READ_BYTES;
  } else {
    const head = await readHead(real, READ_BYTES);
    raw = head.text;
    truncated = head.truncated;
  }
  if (line) {
    const n = Number(line);
    if (!Number.isInteger(n) || n < 1) throw new Error("citation line is not a positive integer");
    const rows = raw.split(/\r?\n/);
    raw = rows[n - 1] ?? "";
    if (!raw) throw new Error(`citation line ${n} is past the end of the file`);
  }
  if (looksBinary(raw)) throw new Error("citation is not text");
  const html = isHtml(path.extname(entry || rel), raw);
  const text = capText(html ? htmlToText(raw) : (line ? raw.trim() : collapseKeepBreaks(raw)));
  return {
    schema: READ_SCHEMA,
    citation,
    pack_id: item?.id ?? null,
    title: html ? htmlTitle(raw) : null,
    text: text.value,
    truncated: truncated || text.truncated,
    license: item ? licenseOf(item) : null,
  };
}

export async function listPackSummaries(
  root: string,
  opts: { tier?: string; downloaded?: boolean } = {},
): Promise<{ schema: typeof PACK_LIST_SCHEMA; packs: PackSummary[] }> {
  const tier = opts.tier ? parsePackTier(opts.tier) : null;
  const { packs } = await openPacks(root);
  const rows: PackSummary[] = [];
  for (const item of packs.items) {
    if (tier && item.tier !== tier) continue;
    const downloaded = await packHasPayload(packDir(root, item));
    if (opts.downloaded === true && !downloaded) continue;
    if (opts.downloaded === false && downloaded) continue;
    rows.push({
      id: item.id,
      name: item.name,
      kind: item.kind,
      tier: item.tier,
      bytes: item.bytes,
      license: licenseOf(item),
      downloaded,
      path: packRelativeDir(item),
    });
  }
  return { schema: PACK_LIST_SCHEMA, packs: rows };
}

export function formatSearchReport(report: SearchReport): string {
  const lines: string[] = [];
  if (report.started && report.endpoint) lines.push(`Started kiwix-serve at ${report.endpoint}`);
  if (report.results.length === 0) lines.push(`No results for ${JSON.stringify(report.query)}`);
  report.results.forEach((hit, index) => {
    const attribution = hit.license.attribution ? ` · ${hit.license.attribution}` : "";
    lines.push(
      [
        `${index + 1}. ${hit.title}`,
        `   ${hit.snippet}`,
        `   ${hit.pack_id} · ${hit.license.id}${attribution}`,
        `   ${hit.citation}`,
      ].join("\n"),
    );
  });
  if (report.kiwix_error) lines.push(report.kiwix_error);
  for (const row of report.unserved) lines.push(`${row.pack_id}: ${row.reason}`);
  for (const note of report.notes) lines.push(note);
  if (report.keyword_truncated) lines.push("Keyword scan did not read every byte. It stops after 8 MB, 400 files, or 200 hits, and reads 256 KB of a file.");
  return lines.join("\n\n");
}

export function formatReadReport(report: ReadReport): string {
  const license = report.license
    ? `${report.license.id}${report.license.attribution ? ` · ${report.license.attribution}` : ""}`
    : "";
  const head = [report.title, report.pack_id, license].filter((line) => line).join("\n");
  return head ? `${head}\n\n${report.text}` : report.text;
}

async function locateKiwix(
  root: string,
  opts: SearchOptions,
  targets: ZimTarget[],
): Promise<{ endpoint: string | null; started: boolean; error: string | null }> {
  if (opts.endpoint) {
    assertLoopbackHttp(opts.endpoint);
    return { endpoint: opts.endpoint, started: false, error: null };
  }
  const running = (await listKiwix(root)).runs.find((run) => run.state === "running" && isLoopbackHost(run.host));
  if (running) return { endpoint: running.endpoint, started: false, error: null };
  if (opts.start === false) return { endpoint: null, started: false, error: null };
  try {
    const started = await startKiwix(root, {
      packs: targets.map((target) => target.item.id),
      port: opts.port,
    });
    if (isKiwixPlan(started)) throw new Error("kiwix-serve was not started");
    return { endpoint: started.endpoint, started: true, error: null };
  } catch (error) {
    return { endpoint: null, started: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function queryBook(
  fetchImpl: typeof fetch,
  endpoint: string,
  book: string,
  query: string,
  limit: number,
): Promise<{ hits: Array<{ title: string; snippet: string; link: string }>; reason: string | null }> {
  const base = endpoint.endsWith("/") ? endpoint : `${endpoint}/`;
  const url = new URL("search", base);
  url.searchParams.set("pattern", query);
  url.searchParams.set("content", book);
  url.searchParams.set("format", "xml");
  url.searchParams.set("pageLength", String(limit));
  url.searchParams.set("start", "0");
  const response = await fetchLoopback(fetchImpl, url.toString(), READ_BYTES);
  if (response.status === 400 || /no-such-book/i.test(response.body)) {
    return { hits: [], reason: `running Kiwix server has no book ${book}` };
  }
  if (response.status === 404 || /fulltext-search-unavailable/i.test(response.body)) {
    return { hits: [], reason: `${book} has no full-text index` };
  }
  if (response.status !== 200) {
    return { hits: [], reason: `kiwix-serve returned ${response.status} for ${book}` };
  }
  return { hits: parseKiwixSearchXml(response.body), reason: null };
}

async function scanPack(root: string, item: PackItem, terms: string[], budget: Budget): Promise<void> {
  const dir = packDir(root, item);
  const stack = [dir];
  while (stack.length > 0 && !budget.stop) {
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
    const dirs = [];
    for (const ent of names) {
      if (ent.name === ".git" || ent.name === "node_modules" || ent.name === ".cache" || ent.name === "__MACOSX") continue;
      if (ent.name.startsWith(".")) continue;
      const abs = path.join(current, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        dirs.push(abs);
        continue;
      }
      if (!ent.isFile() || budget.stop) continue;
      await scoreFile(root, item, abs, terms, budget);
    }
    for (let i = dirs.length - 1; i >= 0; i -= 1) {
      const next = dirs[i];
      if (next) stack.push(next);
    }
  }
}

async function scoreFile(root: string, item: PackItem, abs: string, terms: string[], budget: Budget): Promise<void> {
  const name = path.basename(abs);
  if (name.endsWith(".partial") || name.endsWith(".sha256") || name.endsWith(".md5") || name.endsWith(".zim")) return;
  const info = await stat(abs);
  if (!info.isFile()) return;
  budget.files += 1;
  if (budget.files > MAX_TEXT_FILES) {
    budget.truncated = true;
    budget.stop = true;
    return;
  }
  const rel = armoryRelative(root, abs);
  if (!rel) return;
  if (isArchiveName(name)) {
    if (info.size > MAX_ARCHIVE_BYTES) {
      budget.truncated = true;
      return;
    }
    const buf = await readExact(abs, info.size);
    await scoreArchive(item, rel, name, buf, terms, budget);
    return;
  }
  const ext = path.extname(name).toLowerCase();
  if (!TEXT_EXT.has(ext)) return;
  const head = await readHead(abs, MAX_FILE_BYTES);
  if (head.truncated) budget.truncated = true;
  if (looksBinary(head.text)) return;
  budget.perFile = 0;
  if (ext === ".jsonl" || ext === ".ndjson") scoreLines(item, rel, head.text, terms, budget);
  else scoreDocument(item, rel, documentTitle(name, ext, head.text), plainDocument(ext, head.text), terms, budget, null);
}

async function scoreArchive(
  item: PackItem,
  rel: string,
  name: string,
  buf: Buffer,
  terms: string[],
  budget: Budget,
): Promise<void> {
  const lower = name.toLowerCase();
  if (lower.endsWith(".zip")) {
    let entries;
    try {
      entries = listZip(buf);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (budget.stop) return;
      const entryName = safeEntryName(entry.name);
      const ext = entryName ? path.extname(entryName).toLowerCase() : "";
      if (!entryName || !TEXT_EXT.has(ext)) continue;
      const data = readZipData(buf, entry);
      if (!data) continue;
      const text = data.toString("utf8");
      if (looksBinary(text)) continue;
      budget.perFile = 0;
      const citation = `${rel}#entry=${encodeURIComponent(entryName)}`;
      scoreDocument(item, citation, documentTitle(entryName, ext, text), plainDocument(ext, text), terms, budget, citation);
    }
    return;
  }
  let tar = buf;
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    const inflated = gunzip(buf, MAX_ARCHIVE_BYTES);
    if (!inflated) {
      budget.truncated = true;
      return;
    }
    tar = inflated;
  } else if (lower.endsWith(".gz")) {
    const inflated = gunzip(buf, MAX_FILE_BYTES);
    if (!inflated) return;
    const inner = name.replace(/\.gz$/i, "");
    const text = inflated.toString("utf8");
    if (looksBinary(text)) return;
    scoreDocument(item, rel, documentTitle(inner, path.extname(inner), text), plainDocument(path.extname(inner), text), terms, budget, null);
    return;
  }
  for (const entry of listTar(tar)) {
    if (budget.stop) return;
    const entryName = safeEntryName(entry.name);
    const ext = entryName ? path.extname(entryName).toLowerCase() : "";
    if (!entryName || !TEXT_EXT.has(ext)) continue;
    const text = entry.data.toString("utf8");
    if (looksBinary(text)) continue;
    budget.perFile = 0;
    const citation = `${rel}#entry=${encodeURIComponent(entryName)}`;
    scoreDocument(item, citation, documentTitle(entryName, ext, text), plainDocument(ext, text), terms, budget, citation);
  }
}

function scoreLines(item: PackItem, rel: string, text: string, terms: string[], budget: Budget): void {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (budget.stop || budget.perFile >= HITS_PER_FILE) return;
    const line = lines[i] ?? "";
    if (!line.trim()) continue;
    let title = `${fileTitle(rel)} line ${i + 1}`;
    try {
      const parsed = JSON.parse(line) as { title?: unknown; name?: unknown; question?: unknown };
      const candidate = parsed.title ?? parsed.name ?? parsed.question;
      if (typeof candidate === "string" && candidate.trim()) title = candidate.trim();
    } catch {
      // A line that is not JSON is still searchable text.
    }
    scoreDocument(item, `${rel}#line=${i + 1}`, title, line, terms, budget, `${rel}#line=${i + 1}`);
  }
}

function scoreDocument(
  item: PackItem,
  rel: string,
  title: string,
  body: string,
  terms: string[],
  budget: Budget,
  citation: string | null,
): void {
  if (budget.stop || budget.perFile >= HITS_PER_FILE) return;
  const score = keywordScore(title, body, terms);
  if (score == null) return;
  const plain = collapse(body);
  budget.bytes += plain.length;
  if (budget.bytes > MAX_TEXT_BYTES) {
    budget.truncated = true;
    budget.stop = true;
    return;
  }
  budget.perFile += 1;
  budget.hits.push({
    title: collapse(title) || fileTitle(rel),
    snippet: snippetAround(plain, terms),
    pack_id: item.id,
    kind: item.kind,
    license: licenseOf(item),
    citation: citation ?? rel,
    score,
    source: "keyword",
  });
  if (budget.hits.length >= MAX_KEYWORD_HITS) {
    budget.truncated = true;
    budget.stop = true;
  }
}

function keywordScore(title: string, body: string, terms: string[]): number | null {
  const hayTitle = title.toLowerCase();
  const hay = `${hayTitle}\n${body.toLowerCase()}`;
  if (!terms.every((term) => hay.includes(term))) return null;
  const phrase = terms.join(" ");
  const titleHit = terms.every((term) => hayTitle.includes(term));
  let hits = 0;
  const bodyLower = body.toLowerCase();
  for (const term of terms) hits += countOf(bodyLower, term);
  const extra = Math.min(hits, 10);
  if (titleHit && hayTitle.includes(phrase)) return KEYWORD_TITLE_PHRASE + extra;
  if (titleHit) return KEYWORD_TITLE + extra;
  if (bodyLower.includes(phrase)) return KEYWORD_BODY_PHRASE + extra;
  return KEYWORD_BODY + extra;
}

function queryTerms(query: string): string[] {
  return query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((term) => term.length > 0);
}

function parseLimit(value: number | undefined): number {
  if (value == null) return DEFAULT_LIMIT;
  if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw new Error(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  }
  return value;
}

function publicCitation(citation: string, endpoint: string | null): string {
  const parsed = parseKiwixCitation(citation);
  if (!parsed || !endpoint) return citation;
  const base = endpoint.endsWith("/") ? endpoint.slice(0, -1) : endpoint;
  const article = parsed.article.split("/").map((part) => encodeURIComponent(part)).join("/");
  return `${base}/content/${encodeURIComponent(parsed.book)}/${article}`;
}

function parseKiwixCitation(citation: string): { packId: string; book: string; article: string } | null {
  if (!citation.startsWith("kiwix/")) return null;
  const body = citation.slice("kiwix/".length);
  const slash = body.indexOf("/");
  if (slash < 0) return null;
  const packId = body.slice(0, slash);
  const rest = body.slice(slash + 1);
  const bookSlash = rest.indexOf("/");
  if (!packId || bookSlash < 0) return null;
  return { packId, book: rest.slice(0, bookSlash), article: rest.slice(bookSlash + 1) };
}

/** Reciprocal rank fusion. Used only when the semantic index returned hits. */
function fuseHits(lexical: SearchHit[], semantic: SearchHit[]): SearchHit[] {
  const k = 60;
  const by = new Map<string, { hit: SearchHit; score: number }>();
  const add = (list: SearchHit[]) => {
    list.forEach((hit, index) => {
      const prev = by.get(hit.citation);
      const part = 1 / (k + index + 1);
      if (!prev) {
        by.set(hit.citation, { hit: { ...hit }, score: part });
        return;
      }
      prev.score += part;
      if (prev.hit.source !== hit.source) prev.hit.source = "hybrid";
      if (hit.snippet.length > prev.hit.snippet.length) prev.hit.snippet = hit.snippet;
    });
  };
  add(lexical);
  add(semantic);
  return [...by.values()].map((row) => ({ ...row.hit, score: Math.round(row.score * 1000) }));
}

function licenseOf(item: PackItem): SearchLicense {
  return {
    id: item.license.id,
    review: item.license.review,
    attribution: item.license.attribution ?? null,
  };
}

function packDir(root: string, item: PackItem): string {
  return path.join(root, ...packRelativeDir(item).split("/"));
}

async function packHasPayload(dir: string): Promise<boolean> {
  let names;
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  return names.some((ent) => {
    if (ent.name.startsWith(".")) return false;
    if (ent.name.endsWith(".partial") || ent.name.endsWith(".sha256") || ent.name.endsWith(".md5")) return false;
    return ent.isFile() || ent.isDirectory();
  });
}

async function listZims(dir: string): Promise<string[]> {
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
    for (const ent of names) {
      if (ent.name.endsWith(".partial") || ent.isSymbolicLink()) continue;
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) stack.push(abs);
      else if (ent.isFile() && ent.name.toLowerCase().endsWith(".zim")) out.push(abs);
    }
  }
  return out.sort();
}

async function packForBook(root: string, items: PackItem[], book: string): Promise<PackItem | null> {
  for (const item of items) {
    if (item.kind !== "zim" && !item.serves.includes("kiwix-serve")) continue;
    const zims = await listZims(packDir(root, item));
    if (zims.some((file) => bookNameFromZim(file) === book)) return item;
  }
  return null;
}

function packForRelative(items: readonly PackItem[], rel: string): PackItem | null {
  const norm = rel.replace(/\\/g, "/");
  let best: PackItem | null = null;
  let bestLen = -1;
  for (const item of items) {
    const dir = packRelativeDir(item);
    if (norm === dir || norm.startsWith(`${dir}/`)) {
      if (dir.length > bestLen) {
        best = item;
        bestLen = dir.length;
      }
    }
  }
  return best;
}

function joinCitation(endpoint: string, link: string): string {
  const trimmed = link.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    assertLoopbackHttp(trimmed);
    return trimmed;
  }
  const base = endpoint.endsWith("/") ? endpoint.slice(0, -1) : endpoint;
  assertLoopbackHttp(`${base}/`);
  return trimmed.startsWith("/") ? `${base}${trimmed}` : `${base}/${trimmed}`;
}

function bookFromContentUrl(url: URL): string | null {
  const parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  if (parts[0] === "content" && parts[1]) return parts[1];
  if (parts[0] && parts[0] !== "search" && parts[0] !== "catalog" && parts[0] !== "raw") return parts[0];
  return null;
}

interface Fetched {
  status: number;
  body: string;
  truncated: boolean;
  contentType: string;
  url: URL;
}

async function fetchLoopback(fetchImpl: typeof fetch, raw: string, maxBytes: number): Promise<Fetched> {
  let current = assertLoopbackHttp(raw);
  for (let hop = 0; hop < 3; hop += 1) {
    const response = await fetchImpl(current.toString(), {
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error("loopback server redirected without a location");
      current = assertLoopbackHttp(new URL(location, current).toString());
      continue;
    }
    const contentType = response.headers.get("content-type") ?? "";
    const read = await readResponse(response, maxBytes);
    return { status: response.status, body: read.text, truncated: read.truncated, contentType, url: current };
  }
  throw new Error("too many redirects");
}

function assertLoopbackHttp(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("citation is not a loopback URL or a knowledge path");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("citation URL must be http on loopback");
  }
  if (url.username || url.password) throw new Error("citation URL cannot carry credentials");
  if (!isLoopbackHost(url.hostname)) throw new Error(`citation stays on loopback. Refusing ${url.hostname}.`);
  return url;
}

function isLoopbackHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase();
  return name === "127.0.0.1" || name === "localhost" || name === "::1";
}

async function readResponse(response: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { text: "", truncated: false };
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  while (total < maxBytes) {
    const step = await reader.read();
    if (step.done) break;
    const buf = Buffer.from(step.value);
    if (total + buf.length > maxBytes) {
      chunks.push(buf.subarray(0, maxBytes - total));
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(buf);
    total += buf.length;
  }
  return { text: Buffer.concat(chunks).toString("utf8"), truncated };
}

async function readHead(file: string, max: number): Promise<{ text: string; truncated: boolean }> {
  const info = await stat(file);
  const len = Math.min(Number(info.size), max);
  const text = (await readExact(file, len)).toString("utf8");
  return { text, truncated: info.size > max };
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

async function readArchiveEntry(file: string, entryName: string): Promise<string> {
  const wanted = safeEntryName(entryName);
  if (!wanted) throw new Error("citation entry is not a safe path");
  const info = await stat(file);
  if (info.size > MAX_ARCHIVE_BYTES) throw new Error("citation archive is larger than the search reader allows");
  const buf = await readExact(file, info.size);
  const base = path.basename(file).toLowerCase();
  if (base.endsWith(".zip")) {
    const found = listZip(buf).find((entry) => safeEntryName(entry.name) === wanted);
    if (!found) throw new Error(`citation entry ${wanted} is not in the archive`);
    const data = readZipData(buf, found);
    if (!data) throw new Error(`citation entry ${wanted} could not be read`);
    return data.toString("utf8");
  }
  let tar = buf;
  if (base.endsWith(".gz") || base.endsWith(".tgz")) {
    const inflated = gunzip(buf, MAX_ARCHIVE_BYTES);
    if (!inflated) throw new Error("citation archive could not be read");
    if (base.endsWith(".tar.gz") || base.endsWith(".tgz")) tar = inflated;
    else return inflated.toString("utf8");
  }
  const found = listTar(tar).find((entry) => safeEntryName(entry.name) === wanted);
  if (!found) throw new Error(`citation entry ${wanted} is not in the archive`);
  return found.data.toString("utf8");
}

interface ZipEntry {
  name: string;
  method: number;
  compSize: number;
  uncompSize: number;
  localOffset: number;
  flags: number;
}

function listZip(buf: Buffer): ZipEntry[] {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error("not a zip");
  const count = buf.readUInt16LE(eocd + 10);
  let cursor = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count; n += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.toString("utf8", cursor + 46, cursor + 46 + nameLen);
    entries.push({ name, method, compSize, uncompSize, localOffset, flags });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipData(buf: Buffer, entry: ZipEntry): Buffer | null {
  if (entry.flags & 1) return null;
  if (entry.name.endsWith("/")) return null;
  if (entry.compSize === 0xffffffff || entry.uncompSize === 0xffffffff) return null;
  if (entry.uncompSize > MAX_FILE_BYTES) return null;
  if (entry.localOffset + 30 > buf.length) return null;
  const nameLen = buf.readUInt16LE(entry.localOffset + 26);
  const extraLen = buf.readUInt16LE(entry.localOffset + 28);
  const start = entry.localOffset + 30 + nameLen + extraLen;
  const slice = buf.subarray(start, start + entry.compSize);
  if (slice.length !== entry.compSize) return null;
  if (entry.method === 0) return slice;
  if (entry.method === 8) return inflate(slice, entry.uncompSize);
  return null;
}

function findEocd(buf: Buffer): number {
  const start = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= start; i -= 1) {
    if (buf.readUInt32LE(i) !== 0x06054b50) continue;
    const commentLen = buf.readUInt16LE(i + 20);
    if (i + 22 + commentLen === buf.length) return i;
  }
  return -1;
}

function listTar(buf: Buffer): Array<{ name: string; data: Buffer }> {
  const out: Array<{ name: string; data: Buffer }> = [];
  let cursor = 0;
  while (cursor + 512 <= buf.length) {
    const header = buf.subarray(cursor, cursor + 512);
    if (header.every((byte) => byte === 0)) break;
    const nameRaw = header.toString("utf8", 0, 100).replace(/\0.*$/s, "");
    const prefix = header.toString("utf8", 345, 500).replace(/\0.*$/s, "");
    const name = prefix ? `${prefix}/${nameRaw}` : nameRaw;
    const sizeText = header.toString("utf8", 124, 136).replace(/\0/g, "").trim();
    const size = Number.parseInt(sizeText || "0", 8);
    const type = header[156] ?? 0;
    cursor += 512;
    const data = buf.subarray(cursor, cursor + (Number.isFinite(size) ? size : 0));
    const step = Number.isFinite(size) ? Math.ceil(size / 512) * 512 : 0;
    cursor += step;
    if ((type === 0 || type === 48) && name && data.length === size && size <= MAX_FILE_BYTES) {
      out.push({ name, data });
    }
  }
  return out;
}

function inflate(data: Buffer, max: number): Buffer | null {
  try {
    return zlib.inflateRawSync(data, { maxOutputLength: max });
  } catch {
    return null;
  }
}

function gunzip(data: Buffer, max: number): Buffer | null {
  try {
    return zlib.gunzipSync(data, { maxOutputLength: max });
  } catch {
    return null;
  }
}

function isArchiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith(".zip") || lower.endsWith(".tar") || lower.endsWith(".tar.gz") || lower.endsWith(".tgz") || lower.endsWith(".gz");
}

function safeEntryName(name: string): string | null {
  const norm = name.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!norm || norm.includes("\0")) return null;
  const parts = norm.split("/");
  if (parts.some((part) => part === ".." || part === "." || part === "")) return null;
  return parts.join("/");
}

function fragmentValue(fragment: string, key: string): string | null {
  const params = new URLSearchParams(fragment);
  return params.get(key);
}

function documentTitle(name: string, ext: string, raw: string): string {
  const lower = ext.toLowerCase();
  if (lower === ".html" || lower === ".htm" || lower === ".xhtml") return htmlTitle(raw) || fileTitle(name);
  return fileTitle(name);
}

function fileTitle(name: string): string {
  const base = name.split("/").pop() ?? name;
  const stripped = base.replace(/\.[^.]+$/, "");
  return stripped.replace(/[_-]+/g, " ").trim() || base;
}

function plainDocument(ext: string, text: string): string {
  const lower = ext.toLowerCase();
  if (lower === ".html" || lower === ".htm" || lower === ".xhtml") return toPlain(text);
  return text;
}

function htmlTitle(html: string): string | null {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (title?.[1]) {
    const text = collapse(toPlain(title[1]));
    if (text) return text;
  }
  const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  if (heading?.[1]) {
    const text = collapse(toPlain(heading[1]));
    if (text) return text;
  }
  return null;
}

function isHtml(hint: string, body: string): boolean {
  const lower = hint.toLowerCase();
  if (lower.includes("html") || lower.endsWith(".html") || lower.endsWith(".htm") || lower.endsWith(".xhtml")) return true;
  return /^\s*<!doctype html/i.test(body) || /^\s*<html\b/i.test(body);
}

function htmlToText(value: string): string {
  const broken = value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article|header|footer|table|blockquote)>/gi, "\n");
  const plain = decodeEntities(broken.replace(/<[^>]+>/g, " "));
  const lines = plain.split(/\n/).map((line) => line.replace(/[ \t\f\v]+/g, " ").trim());
  const kept: string[] = [];
  for (const line of lines) {
    if (!line && kept[kept.length - 1] === "") continue;
    kept.push(line);
  }
  return kept.join("\n").trim();
}

function toPlain(value: string): string {
  const stripped = value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(stripped);
}

function firstTag(block: string, tag: string): string | null {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block);
  return match?.[1] ?? null;
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return all;
      return String.fromCodePoint(code);
    }
    return ENTITIES[body] ?? all;
  });
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function collapseKeepBreaks(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function capText(value: string): { value: string; truncated: boolean } {
  if (value.length <= READ_CHARS) return { value, truncated: false };
  return { value: value.slice(0, READ_CHARS), truncated: true };
}

function snippetAround(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  let at = -1;
  for (const term of terms) {
    const found = lower.indexOf(term);
    if (found >= 0 && (at < 0 || found < at)) at = found;
  }
  if (at < 0) return text.slice(0, SNIPPET_CHARS);
  const start = Math.max(0, at - 80);
  const raw = text.slice(start, start + SNIPPET_CHARS);
  const prefix = start > 0 ? "..." : "";
  const suffix = start + SNIPPET_CHARS < text.length ? "..." : "";
  return `${prefix}${raw}${suffix}`;
}

function countOf(hay: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  while (from <= hay.length) {
    const found = hay.indexOf(needle, from);
    if (found < 0) break;
    count += 1;
    from = found + needle.length;
  }
  return count;
}

function looksBinary(text: string): boolean {
  const head = text.slice(0, 1000);
  for (let i = 0; i < head.length; i += 1) {
    if (head.charCodeAt(i) === 0) return true;
  }
  return false;
}
