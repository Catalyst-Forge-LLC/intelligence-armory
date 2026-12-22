import { openTags, trimChars } from "./html.js";
import { packDownloadFiles, snapshotToken, addPackUpdateJob } from "./packs.js";
import type { CatalogItem, PackItem, QueueFile, QueueJob } from "./types.js";
import { formatBytes } from "./units.js";

export const FRESHNESS_SCHEMA = "ia.freshness/1" as const;
export const FRESHNESS_PACKS_FILE = "logs/freshness-packs.json";
export const FRESHNESS_CATALOG_FILE = "logs/freshness-catalog.json";
export const KIWIX_OPDS = "https://opds.library.kiwix.org/catalog/v2/entries";
export const PROTOMAPS_BUILDS = "https://build-metadata.protomaps.dev/builds.json";

const BODY_LIMIT = 8_000_000;

export interface UpstreamBody {
  ok: boolean;
  status: number;
  url: string;
  body: string;
  headers: Record<string, string>;
  offline: boolean;
  error?: string;
}

export type Fetcher = (url: string, init?: { method?: "GET" | "HEAD" }) => Promise<UpstreamBody>;

export interface ListedFile {
  name: string;
  href: string;
  bytes: number | null;
  exact: boolean;
}

export interface OpdsEntry {
  name: string;
  href: string;
  filename: string;
  bytes: number | null;
  updated: string | null;
}

export interface FreshnessUpdate {
  url: string;
  name: string;
  bytes: number | null;
  exact: boolean;
  sha256_url?: string;
  md5_url?: string;
  snapshot: string;
}

export type FreshnessStatus = "current" | "outdated" | "unpinned" | "unknown" | "offline";

export interface FreshnessHit {
  id: string;
  name: string;
  kind: string;
  status: FreshnessStatus;
  snapshot: string | null;
  upstream: string | null;
  age_days: number | null;
  bytes: number;
  upstream_bytes: number | null;
  upstream_bytes_exact: boolean;
  delta_bytes: number | null;
  detail: string;
  updates: FreshnessUpdate[];
}

export interface FreshnessReport {
  schema: typeof FRESHNESS_SCHEMA;
  source: "packs" | "catalog";
  online: boolean;
  offline_reason: string | null;
  checked_at: string;
  items: FreshnessHit[];
  outdated: number;
}

export async function fetchUpstream(url: string, init?: { method?: "GET" | "HEAD" }): Promise<UpstreamBody> {
  const method = init?.method ?? "GET";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const response = await fetch(url, {
      method,
      redirect: "follow",
      signal: ctrl.signal,
      headers: { "user-agent": "intelligence-armory", accept: "*/*" },
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    if (method === "HEAD") {
      return finish(response.ok, response.status, response.url, "", headers, response.ok ? undefined : `HTTP ${response.status}`);
    }
    const advertised = Number(headers["content-length"] ?? "0");
    if (Number.isFinite(advertised) && advertised > BODY_LIMIT) {
      return finish(false, response.status, response.url, "", headers, "response is too large to read without downloading the pack");
    }
    const body = await response.text();
    if (body.length > BODY_LIMIT) {
      return finish(false, response.status, response.url, "", headers, "response is too large to read without downloading the pack");
    }
    return finish(response.ok, response.status, response.url, body, headers, response.ok ? undefined : `HTTP ${response.status}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, status: 0, url, body: "", headers: {}, offline: true, error: message };
  } finally {
    clearTimeout(timer);
  }
}

function finish(ok: boolean, status: number, url: string, body: string, headers: Record<string, string>, error?: string): UpstreamBody {
  return { ok, status, url, body, headers, offline: false, error };
}

/** Days from a dated snapshot to `now`. Version numbers and git shas have no age. */
export function snapshotAgeDays(snapshot: string | null, nowIso: string): number | null {
  const key = snapshot ? dateKey(snapshot) : null;
  if (!key) return null;
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(key);
  if (!match) return null;
  const start = Date.UTC(Number(match[1]), Number(match[2]) - 1, match[3] ? Number(match[3]) : 1);
  const now = new Date(nowIso);
  if (Number.isNaN(now.getTime()) || Number.isNaN(start)) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((today - start) / 86_400_000);
}

/** Comparable date token: `2026-12`, `2026-12a`, `2026-12-07`, or null. */
export function dateKey(token: string): string | null {
  const trimmed = token.trim();
  if (/^\d{4}-\d{2}(?:-\d{2})?[a-z]?$/.test(trimmed)) return trimmed;
  if (/^\d{8}$/.test(trimmed)) return `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`;
  if (/^\d{6}$/.test(trimmed)) {
    const month = Number(trimmed.slice(2, 4));
    const day = Number(trimmed.slice(4, 6));
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return `20${trimmed.slice(0, 2)}-${trimmed.slice(2, 4)}-${trimmed.slice(4, 6)}`;
  }
  return null;
}

export function datedNameToken(name: string): string | null {
  const kiwix = snapshotToken(name);
  if (kiwix) return kiwix;
  const compact = /(?:^|[_-])(\d{8})(?:\.[^./]+)+$/.exec(name);
  if (compact?.[1]) return compact[1];
  const short = /(?:^|[_-])(\d{6})(?:\.[^./]+)+$/.exec(name);
  if (short?.[1] && dateKey(short[1])) return short[1];
  return null;
}

/** Negative when `left` is older. Null when the two tokens cannot be ordered. */
export function compareTokens(left: string, right: string): number | null {
  const ld = dateKey(left);
  const rd = dateKey(right);
  if (ld && rd) return ld < rd ? -1 : ld > rd ? 1 : 0;
  const lb = /^b(\d+)$/i.exec(left);
  const rb = /^b(\d+)$/i.exec(right);
  if (lb && rb) return Math.sign(Number(lb[1]) - Number(rb[1]));
  const ln = versionParts(left);
  const rn = versionParts(right);
  if (ln && rn) {
    const n = Math.max(ln.length, rn.length);
    for (let i = 0; i < n; i++) {
      const a = ln[i] ?? 0;
      const b = rn[i] ?? 0;
      if (a !== b) return Math.sign(a - b);
    }
    return 0;
  }
  return null;
}

export function parseHtmlListing(html: string): { files: ListedFile[]; versions: string[] } {
  const files: ListedFile[] = [];
  const versions: string[] = [];
  const close = /<\/a>/gi;
  let done = 0;
  for (const { tag, end } of openTags(html, "a")) {
    // One entry a line: what follows the link is its date and size.
    if (end <= done) continue;
    const raw = attr(tag, "href");
    if (!raw) continue;
    close.lastIndex = end;
    if (!close.exec(html)) break;
    const stop = html.indexOf("\n", close.lastIndex);
    done = stop < 0 ? html.length : stop;
    const tail = html.slice(close.lastIndex, done);
    const href = decodeHref(raw);
    if (!href || href.startsWith("?") || href.startsWith("mailto:")) continue;
    const base = href.split("/").filter(Boolean).pop() ?? "";
    if (!base || base === ".." || base === ".") continue;
    if (href.endsWith("/") || base.endsWith("/")) {
      const dir = base.replace(/\/$/, "");
      if (/^v\d+(?:\.\d+)*$/.test(dir)) versions.push(dir.slice(1));
      continue;
    }
    const size = parseSize(tail);
    files.push({ name: base, href, bytes: size?.bytes ?? null, exact: size?.exact ?? false });
  }
  return { files, versions };
}

export function parseOpds(xml: string): OpdsEntry[] {
  if (!/<entry\b/i.test(xml)) return [];
  const entries: OpdsEntry[] = [];
  for (const chunk of xml.split(/<entry(?=[\s>])/i).slice(1)) {
    const body = chunk.split(/<\/entry>/i)[0] ?? chunk;
    const link = [...openTags(body, "link")].find(({ tag }) => /acquisition|application\/x-zim/i.test(tag))?.tag;
    if (!link) continue;
    const href = attr(link, "href");
    if (!href) continue;
    const length = attr(link, "length");
    const bytes = length && /^\d+$/.test(length) ? Number(length) : null;
    entries.push({
      name: textOf(body, "name"),
      href,
      filename: zimFilename(href),
      bytes,
      updated: textOf(body, "updated") || null,
    });
  }
  return entries;
}

interface GoFile {
  name: string;
  bytes: number;
  sha256: string;
}

type UpstreamDoc =
  | { kind: "listing"; files: ListedFile[]; versions: string[] }
  | { kind: "opds"; entries: OpdsEntry[] }
  | { kind: "release"; tag: string; assets: Array<{ name: string; bytes: number; url: string }> }
  | { kind: "hf"; sha: string; modified: string | null; bytes: number | null }
  | { kind: "commit"; sha: string }
  | { kind: "go"; version: string; files: GoFile[] }
  | { kind: "builds"; files: ListedFile[] }
  | { kind: "rust"; version: string; url: string; sha256: string | null }
  | { kind: "unknown" };

function hasLink(html: string): boolean {
  for (const { tag } of openTags(html, "a")) if (/\shref=/i.test(tag)) return true;
  return false;
}

export function parseUpstream(body: string): UpstreamDoc {
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return parseJsonDoc(JSON.parse(trimmed) as unknown);
    } catch {
      return { kind: "unknown" };
    }
  }
  if (/<feed\b/i.test(trimmed) && (/opds/i.test(trimmed) || /<entry\b/i.test(trimmed))) {
    return { kind: "opds", entries: parseOpds(trimmed) };
  }
  const rust = parseRustChannel(trimmed);
  if (rust) return rust;
  if (hasLink(trimmed)) {
    const listing = parseHtmlListing(trimmed);
    return { kind: "listing", ...listing };
  }
  return { kind: "unknown" };
}

export async function checkPacks(items: readonly PackItem[], opts: { fetch?: Fetcher; now?: string } = {}): Promise<FreshnessReport> {
  const now = opts.now ?? new Date().toISOString();
  const fetcher = opts.fetch ?? fetchUpstream;
  const cache = new Map<string, Promise<UpstreamBody>>();
  const get = (url: string, method: "GET" | "HEAD" = "GET") => {
    const key = `${method} ${url}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const pending = fetcher(url, { method });
    cache.set(key, pending);
    return pending;
  };
  let sawOnline = false;
  let sawOffline = false;
  const rows: FreshnessHit[] = [];
  for (const item of items) {
    const hit = await checkPack(item, get, now);
    if (hit.status === "offline") sawOffline = true;
    else sawOnline = true;
    rows.push(hit);
  }
  return finishReport("packs", rows, now, sawOnline, sawOffline);
}

export async function checkCatalog(items: readonly CatalogItem[], opts: { fetch?: Fetcher; now?: string } = {}): Promise<FreshnessReport> {
  const now = opts.now ?? new Date().toISOString();
  const fetcher = opts.fetch ?? fetchUpstream;
  const cache = new Map<string, Promise<UpstreamBody>>();
  const get = (url: string) => {
    const hit = cache.get(url);
    if (hit) return hit;
    const pending = fetcher(url, { method: "GET" });
    cache.set(url, pending);
    return pending;
  };
  let sawOnline = false;
  let sawOffline = false;
  const rows: FreshnessHit[] = [];
  for (const item of items) {
    if (item.kind === "note" || item.cloud_proxy || item.source.type === "inventory-note") continue;
    const hit = await checkCatalogItem(item, get, now);
    if (!hit) continue;
    if (hit.status === "offline") sawOffline = true;
    else sawOnline = true;
    rows.push(hit);
  }
  return finishReport("catalog", rows, now, sawOnline, sawOffline);
}

export function queueFreshnessUpdates(queue: QueueFile, root: string, items: readonly PackItem[], report: FreshnessReport, now = report.checked_at): QueueJob[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const added: QueueJob[] = [];
  for (const hit of report.items) {
    if (hit.status !== "outdated") continue;
    const item = byId.get(hit.id);
    if (!item) continue;
    const held = new Set(packDownloadFiles(item).map((file) => file.name));
    for (const update of hit.updates) {
      if (held.has(update.name)) continue;
      const job = addPackUpdateJob(queue, root, item, update, now);
      if (job) added.push(job);
    }
  }
  return added;
}

export function formatFreshness(report: FreshnessReport): string {
  const lines: string[] = [];
  if (!report.online) {
    lines.push(report.offline_reason ?? "Offline. Upstream was not checked.");
    lines.push("No files were downloaded.");
    for (const item of report.items) {
      const age = item.age_days == null ? "" : `, ${item.age_days} days old`;
      lines.push(`  ${item.id}  snapshot ${item.snapshot ?? "none"}${age}`);
    }
    return `${lines.join("\n")}\n`;
  }
  const outdated = report.items.filter((item) => item.status === "outdated");
  const unpinned = report.items.filter((item) => item.status === "unpinned");
  const current = report.items.filter((item) => item.status === "current").length;
  lines.push(`${outdated.length} outdated, ${current} current, ${report.items.length} checked`);
  for (const item of [...outdated, ...unpinned, ...report.items.filter((row) => row.status === "unknown")]) {
    const age = item.age_days == null ? "" : `  ${item.age_days}d`;
    const delta = deltaText(item);
    lines.push(`  ${item.status.padEnd(9)}  ${item.id}  ${item.snapshot ?? "unpinned"}${item.upstream ? ` -> ${item.upstream}` : ""}${age}${delta}`);
    if (item.detail) lines.push(`             ${item.detail}`);
  }
  if (report.online) lines.push("No files were downloaded.");
  return `${lines.join("\n")}\n`;
}

async function checkPack(
  item: PackItem,
  get: (url: string, method?: "GET" | "HEAD") => Promise<UpstreamBody>,
  now: string,
): Promise<FreshnessHit> {
  const base = blank(item.id, item.name, "pack", item.snapshot, item.bytes, now);
  if (item.source.type === "hf" && item.source.repo) {
    return applyFetch(base, await get(`https://huggingface.co/api/datasets/${item.source.repo}`), (body) => fromHf(item, body, base));
  }
  if (item.source.type === "git") {
    return checkGit(item, get, base);
  }
  if (item.source.type === "rsync") {
    return { ...base, status: "unknown", detail: "An rsync mirror has no single snapshot to compare." };
  }
  if (item.source.directory) {
    const directory = item.source.directory;
    const response = await get(directory);
    if (response.offline) return offline(base, response.error);
    if (response.ok) {
      const doc = parseUpstream(response.body);
      let hit = fromDocument(item, doc, directory, base);
      const versionDir = /^(https?:\/\/.+\/)v(\d+(?:\.\d+)*)\/?$/.exec(directory);
      if (versionDir && item.snapshot && hit.status !== "outdated") {
        const parent = await get(versionDir[1] ?? directory);
        if (parent.offline) return offline(base, parent.error);
        if (parent.ok) {
          const listed = parseUpstream(parent.body);
          if (listed.kind === "listing") {
            const newer = newestVersion(listed.versions, item.snapshot);
            if (newer) {
              const name = (item.source.match ?? "").replaceAll(item.snapshot, newer);
              const url = `${versionDir[1]}v${newer}/${name}`;
              hit = {
                ...base,
                status: "outdated",
                upstream: newer,
                detail: `A newer ${newer} directory is listed. The ${item.snapshot} file stays.`,
                updates: name ? [{ url, name, bytes: null, exact: false, snapshot: newer }] : [],
              };
            }
          }
        }
      }
      if (hit.status === "outdated") return fillSizes(hit, get);
      if (hit.status === "current" || hit.status === "unpinned") return hit;
    }
  }
  const download = githubDownload(item.source.url ?? "");
  if (download && !item.source.extract) {
    return checkGithubDownload(item, download, get, base);
  }
  if (item.source.extract && item.source.url) {
    return checkProtomapsExtract(item, get, base);
  }
  if (isKiwix(item)) {
    const name = kiwixQuery(item);
    if (name) {
      const response = await get(`${KIWIX_OPDS}?count=5&name=${encodeURIComponent(name)}`);
      if (response.offline) return offline(base, response.error);
      if (response.ok) {
        const entries = parseOpds(response.body);
        const hit = fromOpds(item, entries, base);
        if (hit) return hit;
      }
    }
  }
  const url = item.source.url;
  if (url) {
    const head = await get(url, "HEAD");
    if (head.offline) return offline(base, head.error);
    if (head.ok) return fromHead(item, head, base);
    return { ...base, status: "unknown", detail: head.error ?? `HTTP ${head.status}` };
  }
  return { ...base, status: "unknown", detail: "No upstream URL to check." };
}

async function checkProtomapsExtract(
  item: PackItem,
  get: (url: string, method?: "GET" | "HEAD") => Promise<UpstreamBody>,
  base: FreshnessHit,
): Promise<FreshnessHit> {
  const pinned = datedNameToken(fileNameOf(item.source.url ?? "")) ?? item.snapshot ?? "";
  return applyFetch(base, await get(PROTOMAPS_BUILDS), (body) => {
    const doc = parseUpstream(body);
    if (doc.kind !== "builds") return { ...base, status: "unknown", detail: "Protomaps builds.json was not a build list." };
    const newest = newestDated(doc.files.map((file) => file.name));
    if (!newest || !pinned || !isNewer(pinned, newest)) {
      return { ...base, status: "current", upstream: newest, detail: "This extract is cut from the newest Protomaps build." };
    }
    return {
      ...base,
      status: "outdated",
      upstream: newest,
      updates: [],
      detail: `Protomaps build ${newest} is newer than ${pinned}. ia maps extract cuts this pack from that build. Not queued.`,
    };
  });
}

async function checkGithubDownload(
  item: PackItem,
  download: { slug: string; tag: string; asset: string },
  get: (url: string, method?: "GET" | "HEAD") => Promise<UpstreamBody>,
  base: FreshnessHit,
): Promise<FreshnessHit> {
  return applyFetch(base, await get(`https://api.github.com/repos/${download.slug}/releases/latest`), (body) => {
    const doc = parseUpstream(body);
    if (doc.kind !== "release") return { ...base, status: "unknown", detail: "The release response had no tag." };
    const order = compareTokens(download.tag, doc.tag);
    if (order === 0 || doc.tag === download.tag) {
      return { ...base, status: "current", upstream: doc.tag, detail: "The pinned GitHub release is still latest." };
    }
    if (order !== null && order > 0) {
      return { ...base, status: "current", upstream: doc.tag, detail: `${doc.tag} is not newer than ${download.tag}.` };
    }
    const asset = doc.assets.find((row) => row.name === download.asset);
    if (!asset) {
      return {
        ...base,
        status: "current",
        upstream: doc.tag,
        detail: `${doc.tag} does not publish ${download.asset}. The pin ${download.tag} remains.`,
      };
    }
    return {
      ...base,
      status: order === null ? "unknown" : "outdated",
      upstream: doc.tag,
      upstream_bytes: asset.bytes,
      upstream_bytes_exact: true,
      delta_bytes: asset.bytes - item.bytes,
      updates: [],
      detail: `Latest release is ${doc.tag}. The asset name is unchanged, so it was not queued.`,
    };
  });
}

async function checkGit(
  item: PackItem,
  get: (url: string, method?: "GET" | "HEAD") => Promise<UpstreamBody>,
  base: FreshnessHit,
): Promise<FreshnessHit> {
  const repo = item.source.git?.[0];
  const slug = githubSlug(repo?.url ?? "");
  if (!slug) return { ...base, status: "unknown", detail: "The git URL is not a GitHub repository." };
  return applyFetch(base, await get(`https://api.github.com/repos/${slug}/commits/HEAD`), (body) => {
    const doc = parseUpstream(body);
    if (doc.kind !== "commit") return { ...base, status: "unknown", detail: "The commit response had no sha." };
    const short = doc.sha.slice(0, 12);
    if (!item.snapshot) {
      return { ...base, status: "unpinned", upstream: short, detail: `No snapshot pin. Upstream HEAD is ${short}. The mirror still tracks the remote.` };
    }
    if (doc.sha.startsWith(item.snapshot) || item.snapshot.startsWith(doc.sha)) {
      return { ...base, status: "current", upstream: short, detail: "Upstream HEAD matches the pin." };
    }
    return { ...base, status: "outdated", upstream: short, detail: `Upstream HEAD is ${short}. Not queued; cloning it again would replace the mirror.` };
  });
}

async function checkCatalogItem(
  item: CatalogItem,
  get: (url: string) => Promise<UpstreamBody>,
  now: string,
): Promise<FreshnessHit | null> {
  const release = item.source.releases?.[0];
  const base = blank(item.id, item.name, item.kind, release?.tag ?? (item.source.revision === "main" ? null : item.source.revision ?? null), item.bytes, now);
  if (release?.repo && release.tag) {
    return applyFetch(base, await get(`https://api.github.com/repos/${release.repo}/releases/latest`), (body) => {
      const doc = parseUpstream(body);
      if (doc.kind !== "release") return { ...base, status: "unknown", detail: "The release response had no tag." };
      const order = compareTokens(release.tag, doc.tag);
      if (order === 0 || doc.tag === release.tag) return { ...base, status: "current", upstream: doc.tag, detail: "The catalog tag is the latest release." };
      if (order === null || order < 0) {
        const sized = doc.assets.filter((asset) => release.patterns.some((pattern) => asset.name === pattern || asset.name.includes(pattern.replace(/\*/g, ""))));
        const note = sized.length ? ` Matching asset sizes were left on the release; nothing was downloaded.` : "";
        return {
          ...base,
          status: order === null ? "unknown" : "outdated",
          upstream: doc.tag,
          detail: `Latest release is ${doc.tag}. The catalog pin is still ${release.tag}.${note} Not queued.`,
        };
      }
      return { ...base, status: "current", upstream: doc.tag, detail: `Latest release ${doc.tag} is not newer than ${release.tag}.` };
    });
  }
  if (item.source.type === "hf" && item.source.repo) {
    return applyFetch(base, await get(`https://huggingface.co/api/models/${item.source.repo}`), (body) => fromHfModel(item, body, base));
  }
  return null;
}

function fromHf(item: PackItem, body: string, base: FreshnessHit): FreshnessHit {
  const doc = parseUpstream(body);
  if (doc.kind !== "hf") return { ...base, status: "unknown", detail: "The Hub response had no revision." };
  return hfResult(item.source.revision ?? "", item.snapshot, item.checked, doc, base);
}

function fromHfModel(item: CatalogItem, body: string, base: FreshnessHit): FreshnessHit {
  const doc = parseUpstream(body);
  if (doc.kind !== "hf") return { ...base, status: "unknown", detail: "The Hub response had no revision." };
  return hfResult(item.source.revision ?? "", item.source.revision ?? null, item.checked, doc, base);
}

function hfResult(revision: string, snapshot: string | null, checked: string, doc: Extract<UpstreamDoc, { kind: "hf" }>, base: FreshnessHit): FreshnessHit {
  const short = doc.sha.slice(0, 12);
  const bytes = doc.bytes;
  const delta = bytes == null ? null : bytes - base.bytes;
  if (!revision || revision === "main") {
    const moved = Boolean(doc.modified && checked && doc.modified.slice(0, 10) > checked);
    return {
      ...base,
      status: moved ? "outdated" : "current",
      snapshot,
      upstream: short,
      upstream_bytes: bytes,
      upstream_bytes_exact: bytes != null,
      delta_bytes: moved ? delta : null,
      detail: moved
        ? `main moved on ${doc.modified?.slice(0, 10)}. The catalog revision is still main, checked ${checked}. Not queued.`
        : "Revision is main and the Hub date is not newer than checked.",
    };
  }
  if (doc.sha.startsWith(revision) || revision.startsWith(doc.sha)) {
    return { ...base, status: "current", upstream: short, upstream_bytes: bytes, upstream_bytes_exact: bytes != null, detail: "The pinned revision is the Hub sha." };
  }
  return {
    ...base,
    status: "outdated",
    upstream: short,
    upstream_bytes: bytes,
    upstream_bytes_exact: bytes != null,
    delta_bytes: delta,
    detail: `Hub sha ${short} is not the pin ${revision.slice(0, 12)}. Not queued; downloading it would replace this directory.`,
  };
}

function fromDocument(item: PackItem, doc: UpstreamDoc, directory: string, base: FreshnessHit): FreshnessHit {
  if (doc.kind === "builds") return fromFiles(item, doc.files, directory, base);
  if (doc.kind === "listing") return fromFiles(item, doc.files, directory, base);
  if (doc.kind === "opds") return fromOpds(item, doc.entries, base) ?? { ...base, status: "unknown", detail: "The OPDS feed had no matching ZIM." };
  if (doc.kind === "release") return fromRelease(item, doc.tag, doc.assets, base);
  if (doc.kind === "go") return fromGo(item, doc.version, doc.files, base);
  if (doc.kind === "rust") return fromRust(item, doc, base);
  if (doc.kind === "hf") return fromHf(item, JSON.stringify({ sha: doc.sha, usedStorage: doc.bytes, lastModified: doc.modified }), base);
  return { ...base, status: "unknown", detail: "The upstream page was not a listing, feed, or release." };
}

function fromFiles(item: PackItem, files: ListedFile[], directory: string, base: FreshnessHit): FreshnessHit {
  const updates = updatesFromListing(item, files, directory);
  if (updates.length === 0) {
    const present = files.some((file) => packDownloadFiles(item).some((current) => current.name === file.name));
    if (present || files.length === 0) {
      return { ...base, status: files.length ? "current" : "unknown", upstream: item.snapshot, detail: files.length ? "The pinned name is still the newest match." : "The listing had no files." };
    }
    return { ...base, status: "unknown", detail: "The listing did not include this pack or a newer snapshot." };
  }
  const newest = updates[updates.length - 1] ?? updates[0];
  return withUpdates(base, updates, newest?.snapshot ?? null, updates.length === 1
    ? "A newer snapshot is listed. The file already in the catalog stays until you queue the update."
    : `${updates.length} newer files are listed. The current files stay until you queue the update.`);
}

function fromOpds(item: PackItem, entries: OpdsEntry[], base: FreshnessHit): FreshnessHit | null {
  const current = packDownloadFiles(item);
  const updates: FreshnessUpdate[] = [];
  for (const file of current) {
    const stem = nameStem(file.name);
    const matches = entries.filter((entry) => entry.filename && (entry.filename === file.name || nameStem(entry.filename) === stem || (item.source.match && entry.filename.startsWith(item.source.match))));
    const newer = matches
      .map((entry) => ({ entry, token: datedNameToken(entry.filename) }))
      .filter((row) => row.token && isNewer(datedNameToken(file.name) ?? item.snapshot ?? "", row.token))
      .sort((a, b) => (compareTokens(a.token ?? "", b.token ?? "") ?? 0))
      .at(-1);
    if (!newer?.token) continue;
    const filename = newer.entry.filename.replace(/\.meta4$/, "");
    updates.push(makeUpdate(item, file, {
      name: filename,
      href: filename,
      bytes: newer.entry.bytes,
      exact: newer.entry.bytes != null,
    }, kiwixDownload(newer.entry.href, item)));
  }
  if (updates.length === 0) return entries.length ? { ...base, status: "current", upstream: item.snapshot, detail: "OPDS has no newer ZIM for this name." } : null;
  return withUpdates(base, updates, updates[0]?.snapshot ?? null, "OPDS lists a newer ZIM. The current file stays until you queue the update.");
}

function fromRelease(item: PackItem, tag: string, assets: Array<{ name: string; bytes: number; url: string }>, base: FreshnessHit): FreshnessHit {
  const order = item.snapshot ? compareTokens(item.snapshot, tag) : -1;
  if (order === 0) return { ...base, status: "current", upstream: tag, detail: "The pinned release is still latest." };
  if (order !== null && order > 0) return { ...base, status: "current", upstream: tag, detail: `Latest tag ${tag} is not newer than ${item.snapshot}.` };
  const asset = assets.find((row) => row.name.endsWith(".tar.xz"))
    ?? assets.find((row) => item.source.match && row.name.startsWith(item.source.match))
    ?? null;
  const updates: FreshnessUpdate[] = asset
    ? [{ url: asset.url, name: asset.name, bytes: asset.bytes, exact: true, snapshot: tag }]
    : [];
  return {
    ...withUpdates(base, updates, tag, order === null
      ? `Latest tag is ${tag}. It could not be ordered against ${item.snapshot ?? "the pin"}.`
      : `Latest release is ${tag}. The pinned file stays until you queue the update.`),
    status: order === null ? "unknown" : "outdated",
  };
}

function fromGo(item: PackItem, version: string, files: GoFile[], base: FreshnessHit): FreshnessHit {
  const order = item.snapshot ? compareTokens(item.snapshot, version) : -1;
  if (order === 0) return { ...base, status: "current", upstream: version, detail: "The pinned Go release is still the stable version." };
  if (order !== null && order > 0) return { ...base, status: "current", upstream: version, detail: `${version} is not newer than ${item.snapshot}.` };
  const file = files.find((row) => row.name.endsWith(".src.tar.gz")) ?? files.find((row) => item.source.match && row.name === item.source.match);
  const updates: FreshnessUpdate[] = file
    ? [{ url: `https://go.dev/dl/${file.name}`, name: file.name, bytes: file.bytes, exact: true, snapshot: version }]
    : [];
  return withUpdates(base, updates, version, `Stable Go is ${version}${file ? `, sha256 ${file.sha256}` : ""}. The pinned archive stays until you queue the update.`);
}

function fromRust(item: PackItem, doc: Extract<UpstreamDoc, { kind: "rust" }>, base: FreshnessHit): FreshnessHit {
  const order = item.snapshot ? compareTokens(item.snapshot, doc.version) : -1;
  if (order === 0) return { ...base, status: "current", upstream: doc.version, detail: "The pinned rust-docs build is the stable channel." };
  if (order !== null && order > 0) return { ...base, status: "current", upstream: doc.version, detail: `${doc.version} is not newer than ${item.snapshot}.` };
  const name = doc.url.split("/").pop() ?? "";
  return withUpdates(base, name ? [{
    url: doc.url,
    name,
    bytes: null,
    exact: false,
    snapshot: doc.version,
  }] : [], doc.version, `Stable rust-docs is ${doc.version}${doc.sha256 ? `, sha256 ${doc.sha256}` : ""}.`);
}

function fromHead(item: PackItem, head: UpstreamBody, base: FreshnessHit): FreshnessHit {
  const length = Number(head.headers["content-length"] ?? "");
  if (!Number.isFinite(length) || length <= 0) {
    return { ...base, status: head.ok ? "current" : "unknown", detail: head.ok ? "The URL responded. No Content-Length was published." : (head.error ?? "HEAD failed") };
  }
  if (length === item.bytes) return { ...base, status: "current", upstream_bytes: length, upstream_bytes_exact: true, detail: "Content-Length matches the catalog." };
  return {
    ...base,
    status: "outdated",
    upstream_bytes: length,
    upstream_bytes_exact: true,
    delta_bytes: length - item.bytes,
    detail: `The same URL now reports ${formatBytes(length)}. Not queued, because downloading it would replace the pinned file.`,
  };
}

function updatesFromListing(item: PackItem, files: ListedFile[], directory: string): FreshnessUpdate[] {
  const current = packDownloadFiles(item);
  const updates: FreshnessUpdate[] = [];
  for (const file of current) {
    const token = datedNameToken(file.name) ?? (item.snapshot && dateKey(item.snapshot) ? item.snapshot : null);
    const stem = nameStem(file.name);
    const candidates = files.filter((row) => row.name !== file.name && sameArtifact(file.name, row.name) && nameStem(row.name) === stem && datedNameToken(row.name));
    const newer = pickNewer(candidates, token);
    if (newer) updates.push(makeUpdate(item, file, newer, fileUrl(directory, newer.href || newer.name, file.url)));
    if (!newer && /latest/i.test(file.name)) {
      const alias = newerAlias(file.name, item.snapshot, files);
      if (alias) updates.push(makeUpdate(item, file, alias, fileUrl(directory, alias.href || alias.name, file.url)));
    }
  }
  const seen = new Set<string>();
  return updates.filter((update) => (seen.has(update.name) ? false : (seen.add(update.name), true)));
}

function newerAlias(name: string, snapshot: string | null, files: ListedFile[]): ListedFile | null {
  const at = name.toLowerCase().indexOf("latest");
  if (at < 0) return null;
  const prefix = name.slice(0, at);
  const suffix = name.slice(at + "latest".length);
  const candidates = files.filter((file) => file.name.startsWith(prefix) && file.name.endsWith(suffix) && sameArtifact(name, file.name) && datedNameToken(file.name));
  return pickNewer(candidates, snapshot && dateKey(snapshot) ? snapshot : null);
}

function pickNewer(files: ListedFile[], token: string | null): ListedFile | null {
  const ranked = files
    .map((file) => ({ file, token: datedNameToken(file.name) }))
    .filter((row) => row.token && (!token || isNewer(token, row.token)))
    .sort((a, b) => compareTokens(a.token ?? "", b.token ?? "") ?? 0);
  return ranked.at(-1)?.file ?? null;
}

function makeUpdate(item: PackItem, current: { name: string; url: string; sha256_url?: string; md5_url?: string }, file: ListedFile, url: string): FreshnessUpdate {
  const token = datedNameToken(file.name) ?? file.name;
  const update: FreshnessUpdate = {
    url,
    name: file.name,
    bytes: file.bytes,
    exact: file.exact,
    snapshot: token,
  };
  if (current.sha256_url && current.url && current.sha256_url === `${current.url}.sha256`) update.sha256_url = `${url}.sha256`;
  if (current.md5_url && current.url && (current.md5_url === `${current.url}.md5`)) update.md5_url = `${url}.md5`;
  if (!update.sha256_url && item.source.sha256_url && item.source.url && item.source.sha256_url === `${item.source.url}.sha256` && current.name === fileNameOf(item.source.url)) {
    update.sha256_url = `${url}.sha256`;
  }
  return update;
}

async function fillSizes(hit: FreshnessHit, get: (url: string, method?: "GET" | "HEAD") => Promise<UpstreamBody>): Promise<FreshnessHit> {
  const next = { ...hit, updates: hit.updates.map((update) => ({ ...update })) };
  for (const update of next.updates) {
    if (update.bytes != null) continue;
    const head = await get(update.url, "HEAD");
    if (!head.ok || head.offline) continue;
    const length = Number(head.headers["content-length"] ?? "");
    if (Number.isFinite(length) && length > 0) {
      update.bytes = length;
      update.exact = true;
    }
  }
  const known = next.updates.reduce((sum, update) => sum + (update.bytes ?? 0), 0);
  const exact = next.updates.length > 0 && next.updates.every((update) => update.exact && update.bytes != null);
  if (known > 0) {
    next.upstream_bytes = known;
    next.upstream_bytes_exact = exact;
    next.delta_bytes = exact ? known - next.bytes : null;
  }
  return next;
}

function withUpdates(base: FreshnessHit, updates: FreshnessUpdate[], upstream: string | null, detail: string): FreshnessHit {
  const exact = updates.length > 0 && updates.every((update) => update.exact && update.bytes != null);
  const upstreamBytes = updates.reduce((sum, update) => sum + (update.bytes ?? 0), 0);
  return {
    ...base,
    status: "outdated",
    upstream,
    updates,
    upstream_bytes: upstreamBytes > 0 ? upstreamBytes : null,
    upstream_bytes_exact: exact,
    delta_bytes: exact ? upstreamBytes - base.bytes : null,
    detail,
  };
}

function applyFetch(base: FreshnessHit, response: UpstreamBody, parse: (body: string) => FreshnessHit): FreshnessHit {
  if (response.offline) return offline(base, response.error);
  if (!response.ok) return { ...base, status: "unknown", detail: response.error ?? `HTTP ${response.status}` };
  return parse(response.body);
}

function offline(base: FreshnessHit, error?: string): FreshnessHit {
  const age = base.age_days == null ? "" : ` Local snapshot is ${base.age_days} days old.`;
  return { ...base, status: "offline", detail: `Offline. Upstream was not checked.${age}${error ? ` ${error}` : ""}`.trim() };
}

function blank(id: string, name: string, kind: string, snapshot: string | null, bytes: number, now: string): FreshnessHit {
  return {
    id,
    name,
    kind,
    status: "unknown",
    snapshot,
    upstream: null,
    age_days: snapshotAgeDays(snapshot, now),
    bytes,
    upstream_bytes: null,
    upstream_bytes_exact: false,
    delta_bytes: null,
    detail: "",
    updates: [],
  };
}

function finishReport(source: "packs" | "catalog", items: FreshnessHit[], now: string, sawOnline: boolean, sawOffline: boolean): FreshnessReport {
  const online = sawOnline || !sawOffline;
  return {
    schema: FRESHNESS_SCHEMA,
    source,
    online,
    offline_reason: online ? null : "Offline. Upstream was not checked. No files were downloaded.",
    checked_at: now,
    items,
    outdated: items.filter((item) => item.status === "outdated").length,
  };
}

function parseJsonDoc(value: unknown): UpstreamDoc {
  if (Array.isArray(value)) {
    const first = value[0] as Record<string, unknown> | undefined;
    if (first && typeof first.key === "string" && first.key.endsWith(".pmtiles")) {
      return {
        kind: "builds",
        files: value.map((row) => {
          const record = row as { key?: string; size?: number };
          return { name: String(record.key ?? ""), href: String(record.key ?? ""), bytes: typeof record.size === "number" ? record.size : null, exact: typeof record.size === "number" };
        }).filter((file) => file.name),
      };
    }
    if (first && typeof first.version === "string" && Array.isArray(first.files)) {
      const stable = value.find((row) => (row as { stable?: boolean }).stable === true) as { version: string; files: Array<{ filename?: string; size?: number; sha256?: string }> } | undefined;
      const chosen = stable ?? (first as { version: string; files: Array<{ filename?: string; size?: number; sha256?: string }> });
      return {
        kind: "go",
        version: chosen.version,
        files: chosen.files.map((file) => ({ name: String(file.filename ?? ""), bytes: Number(file.size ?? 0), sha256: String(file.sha256 ?? "") })).filter((file) => file.name),
      };
    }
    return { kind: "unknown" };
  }
  if (!value || typeof value !== "object") return { kind: "unknown" };
  const record = value as Record<string, unknown>;
  if (typeof record.tag_name === "string" && Array.isArray(record.assets)) {
    return {
      kind: "release",
      tag: record.tag_name,
      assets: record.assets.map((asset) => {
        const row = asset as { name?: string; size?: number; browser_download_url?: string };
        return { name: String(row.name ?? ""), bytes: Number(row.size ?? 0), url: String(row.browser_download_url ?? "") };
      }).filter((asset) => asset.name && asset.url),
    };
  }
  if (typeof record.sha === "string" && record.commit && typeof record.commit === "object") {
    return { kind: "commit", sha: record.sha };
  }
  if (typeof record.sha === "string" && (record.usedStorage != null || record.cardData || record.id || record.modelId || record.lastModified)) {
    return {
      kind: "hf",
      sha: record.sha,
      modified: typeof record.lastModified === "string" ? record.lastModified : null,
      bytes: typeof record.usedStorage === "number" ? record.usedStorage : null,
    };
  }
  return { kind: "unknown" };
}

/** One quoted value from one section of a TOML file. */
function tomlValue(body: string, section: string, key: string): string | null {
  const at = body.indexOf(section);
  if (at < 0) return null;
  const from = at + section.length;
  const next = body.indexOf("\n[", from);
  for (const line of body.slice(from, next < 0 ? undefined : next).split("\n")) {
    const eq = line.indexOf("=");
    if (eq < 0 || line.slice(0, eq).trim() !== key) continue;
    return line.slice(eq + 1).split("\"")[1] || null;
  }
  return null;
}

function parseRustChannel(body: string): Extract<UpstreamDoc, { kind: "rust" }> | null {
  if (!body.includes("[pkg.rust-docs]")) return null;
  const version = tomlValue(body, "[pkg.rust-docs]", "version")?.split(/\s/)[0] || null;
  const build = "[pkg.rust-docs.target.x86_64-unknown-linux-gnu]";
  const url = tomlValue(body, build, "xz_url");
  const sha256 = tomlValue(body, build, "xz_hash");
  if (!version || !url) return null;
  return { kind: "rust", version, url, sha256 };
}

function versionParts(value: string): number[] | null {
  const cleaned = value.trim().replace(/^go/, "").replace(/^v/i, "");
  if (!/^\d+(?:\.\d+){0,3}(?:[-+].*)?$/.test(cleaned)) return null;
  const core = cleaned.split(/[-+]/)[0] ?? "";
  const parts = core.split(".").map((part) => Number(part));
  if (parts.some((part) => !Number.isInteger(part))) return null;
  return parts;
}

function sameArtifact(current: string, candidate: string): boolean {
  const tail = current.endsWith(".tar.xz") || current.endsWith(".tar.gz") || current.endsWith(".tar.bz2")
    ? current.slice(current.lastIndexOf(".tar."))
    : current.slice(current.lastIndexOf("."));
  if (!tail || tail === current) return true;
  if (!candidate.endsWith(tail)) return false;
  return !candidate.endsWith(`${tail}.sha256`) && !candidate.endsWith(`${tail}.md5`) && !candidate.endsWith(`${tail}.meta4`);
}

function nameStem(name: string): string {
  const token = datedNameToken(name);
  if (!token) return name;
  const at = name.lastIndexOf(token);
  return at >= 0 ? name.slice(0, at) : name;
}

function isNewer(current: string, next: string): boolean {
  const order = compareTokens(current, next);
  return order !== null && order < 0;
}

function newestVersion(versions: string[], snapshot: string): string | null {
  const ranked = versions.filter((version) => isNewer(snapshot, version));
  ranked.sort((a, b) => compareTokens(a, b) ?? 0);
  return ranked.at(-1) ?? null;
}

function fileUrl(directory: string, href: string, currentUrl: string): string {
  const name = href.split("?")[0]?.split("/").pop() || href;
  if (/^https?:\/\//i.test(href) && !href.endsWith(".meta4") && href.includes("://") && name.includes(".")) {
    const host = new URL(currentUrl || directory).host;
    if (new URL(href).host === host) return href;
  }
  if (currentUrl) {
    const slash = currentUrl.lastIndexOf("/");
    if (slash >= 0) return `${currentUrl.slice(0, slash + 1)}${name}`;
  }
  return resolveUrl(directory, name);
}

function resolveUrl(directory: string, href: string): string {
  if (/^https?:\/\//i.test(href)) return href;
  try {
    return new URL(href, directory.endsWith("/") ? directory : `${directory}/`).href;
  } catch {
    return href;
  }
}

function kiwixDownload(href: string, item: PackItem): string {
  const filename = zimFilename(href);
  if (item.source.directory) return resolveUrl(item.source.directory, filename);
  const marker = "/zim/";
  const at = href.indexOf(marker);
  if (at >= 0) return `https://download.kiwix.org${href.slice(at).replace(/\.meta4$/, "")}`;
  return href.replace(/\.meta4$/, "");
}

function zimFilename(href: string): string {
  const base = href.split("?")[0]?.split("/").pop() ?? href;
  return decodeHref(base).replace(/\.meta4$/, "");
}

function isKiwix(item: PackItem): boolean {
  if (item.kind === "zim") return true;
  return [item.source.url, item.source.directory, item.provenance?.source_url].some((url) => {
    const host = url && URL.canParse(url) ? new URL(url).hostname : "";
    return host === "kiwix.org" || host.endsWith(".kiwix.org");
  });
}

function kiwixQuery(item: PackItem): string | null {
  const match = trimChars(item.source.match ?? "", "_", "end");
  if (match) return match;
  const name = packDownloadFiles(item)[0]?.name;
  if (!name) return null;
  return trimChars(nameStem(name), "_", "end") || null;
}

function fileNameOf(url: string): string {
  return url.split("/").pop() ?? url;
}

function decodeHref(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseSize(tail: string): { bytes: number; exact: boolean } | null {
  const suffix = /(\d{1,15}(?:\.\d{1,9})?)\s{0,4}([KMGT])(?:i?B)?$/i.exec(tail.trim());
  if (suffix) {
    const value = Number(suffix[1]);
    const unit = (suffix[2] ?? "").toUpperCase();
    const mult = unit === "K" ? 1e3 : unit === "M" ? 1e6 : unit === "G" ? 1e9 : 1e12;
    return { bytes: Math.round(value * mult), exact: false };
  }
  const bare = /(\d{5,16})$/.exec(tail.trim());
  if (!bare) return null;
  return { bytes: Number(bare[1]), exact: true };
}

function textOf(xml: string, tag: string): string {
  return new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, "i").exec(xml)?.[1]?.trim() ?? "";
}

function attr(tag: string, name: string): string {
  return new RegExp(`${name}="([^"]*)"`, "i").exec(tag)?.[1] ?? "";
}

function newestDated(names: string[]): string | null {
  const tokens = names.map((name) => datedNameToken(name)).filter((token): token is string => Boolean(token));
  tokens.sort((a, b) => compareTokens(a, b) ?? 0);
  return tokens.at(-1) ?? null;
}

function githubDownload(url: string): { slug: string; tag: string; asset: string } | null {
  const match = /github\.com\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/([^/?#]+)/.exec(url);
  if (!match?.[1] || !match[2] || !match[3] || !match[4]) return null;
  return { slug: `${match[1]}/${match[2]}`, tag: decodeHref(match[3]), asset: decodeHref(match[4]) };
}

function githubSlug(url: string): string | null {
  // `git@github.com:owner/name.git` is an address too.
  const full = url.startsWith("git@") ? `ssh://${url.replace(":", "/")}` : url;
  if (!URL.canParse(full)) return null;
  const { hostname, pathname } = new URL(full);
  if (hostname !== "github.com" && hostname !== "www.github.com") return null;
  const [owner, name, ...rest] = pathname.split("/").filter(Boolean);
  const repo = name?.endsWith(".git") ? name.slice(0, -4) : name;
  return owner && repo && rest.length === 0 ? `${owner}/${repo}` : null;
}

function deltaText(item: FreshnessHit): string {
  if (item.delta_bytes == null) {
    if (item.upstream_bytes == null) return "";
    const approx = item.upstream_bytes_exact ? "" : "~";
    return `  ${approx}${formatBytes(item.upstream_bytes)} upstream`;
  }
  const sign = item.delta_bytes > 0 ? "+" : "";
  return `  ${sign}${formatBytes(item.delta_bytes)}`;
}
