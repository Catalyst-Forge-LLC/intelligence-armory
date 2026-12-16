import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { openPacks, packRelativeDir, pmtilesExtractArgv } from "./packs.js";
import { insideRoot, relForward } from "./paths.js";
import type { DatabaseSync } from "node:sqlite";
import type { PackItem } from "./types.js";

export const OSM_ATTRIBUTION = "© OpenStreetMap contributors";
export const GEOCODER_REL = "knowledge/maps/geocoder.sqlite";

const TILE_HEADER_BYTES = 127;
const MAX_RANGE_BYTES = 32 * 1024 * 1024;

export interface MapArchive {
  id: string;
  name: string;
  path: string;
  bytes: number;
  /** Catalog size when this archive is a pack. Null for a file dropped in by hand. */
  bytes_catalog: number | null;
  present: boolean;
  tier: string | null;
  attribution: string;
  /** Same-origin URL. The viewer prefixes it with `pmtiles://`. */
  tile_url: string;
}

export interface MapIndexInfo {
  path: string;
  present: boolean;
  rows: number | null;
}

export interface MapsOverview {
  attribution: string;
  archives: MapArchive[];
  index: MapIndexInfo;
}

export interface MapHit {
  name: string;
  display: string;
  kind: string;
  lat: number;
  lon: number;
  street: string;
  city: string;
  country: string;
  osm_id: string;
}

export interface MapSearch {
  index: string | null;
  query: string;
  results: MapHit[];
  detail?: string;
}

export interface MapTilePlan {
  status: 200 | 206 | 416;
  start: number;
  end: number;
  headers: Record<string, string>;
}

interface PlaceRow {
  name: string;
  alt: string;
  display: string;
  street: string;
  city: string;
  country: string;
  housenumbers: string;
  kind: string;
  lat: number;
  lon: number;
  osm_id: string;
}

async function openDatabase(file: string, readOnly: boolean): Promise<DatabaseSync> {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    return new DatabaseSync(file, { readOnly });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("Cannot find module") || message.includes("node:sqlite") || message.includes("No such built-in module")) {
      throw new Error(`ia maps needs Node's built-in sqlite (Node 22.13 or newer). This runtime is ${process.version}.`);
    }
    throw error;
  }
}

export async function listMaps(root: string): Promise<MapsOverview> {
  const { packs } = await openPacks(root);
  const archives: MapArchive[] = [];
  const claimed = new Set<string>();
  for (const item of packs.items) {
    if (item.kind !== "pmtiles") continue;
    const rel = archiveRel(item);
    if (!rel) continue;
    const size = await fileSize(path.join(root, ...rel.split("/")));
    claimed.add(rel);
    archives.push({
      id: item.id,
      name: item.name,
      path: rel,
      bytes: size ?? item.bytes,
      bytes_catalog: item.bytes,
      present: size != null && size >= TILE_HEADER_BYTES,
      tier: item.tier,
      attribution: item.license.attribution?.trim() || OSM_ATTRIBUTION,
      tile_url: tileUrl(item.id),
    });
  }
  const extras: string[] = [];
  await walkPmtiles(path.join(root, "knowledge", "pmtiles"), root, extras);
  for (const abs of extras) {
    const rel = relForward(root, abs);
    if (claimed.has(rel)) continue;
    const size = await fileSize(abs);
    archives.push({
      id: rel,
      name: path.basename(rel),
      path: rel,
      bytes: size ?? 0,
      bytes_catalog: null,
      present: (size ?? 0) >= TILE_HEADER_BYTES,
      tier: null,
      attribution: OSM_ATTRIBUTION,
      tile_url: tileUrl(rel),
    });
  }
  return { attribution: OSM_ATTRIBUTION, archives, index: await indexInfo(root) };
}

export async function resolveMapTile(root: string, id: string): Promise<{ abs: string; rel: string; size: number }> {
  if (!id || id.includes("\0") || id.includes("..") || id.includes("\\")) {
    throw new Error("map tile id is not allowed");
  }
  const { packs } = await openPacks(root);
  const item = packs.items.find((pack) => pack.id === id);
  let rel: string | null = null;
  if (item) {
    if (item.kind !== "pmtiles") throw new Error(`${id} is not a pmtiles pack`);
    rel = archiveRel(item);
  } else if (id.startsWith("knowledge/pmtiles/") && id.endsWith(".pmtiles")) {
    rel = id;
  }
  if (!rel) throw new Error(`No map archive ${id}`);
  const abs = path.resolve(root, ...rel.split("/"));
  if (!insideRoot(root, abs) || !abs.endsWith(".pmtiles")) throw new Error("map tile path escapes the armory");
  const size = await fileSize(abs);
  if (size == null) throw new Error(`Map archive is not downloaded: ${rel}`);
  return { abs, rel, size };
}

/** Byte range for one PMTiles read. `end` is inclusive, matching HTTP and Node streams. */
export function mapTilePlan(size: number, rangeHeader: string | undefined): MapTilePlan {
  const common = {
    "accept-ranges": "bytes",
    "content-type": "application/octet-stream",
    "cache-control": "private, max-age=3600",
  };
  if (!rangeHeader) {
    return {
      status: 200,
      start: 0,
      end: Math.max(0, size - 1),
      headers: { ...common, "content-length": String(size) },
    };
  }
  const parsed = parseRange(rangeHeader, size);
  if (!parsed) {
    return {
      status: 416,
      start: 0,
      end: 0,
      headers: { ...common, "content-length": "0", "content-range": `bytes */${size}` },
    };
  }
  return {
    status: 206,
    start: parsed.start,
    end: parsed.end,
    headers: {
      ...common,
      "content-length": String(parsed.end - parsed.start + 1),
      "content-range": `bytes ${parsed.start}-${parsed.end}/${size}`,
    },
  };
}

export async function readMapTileBytes(abs: string, start: number, end: number): Promise<Buffer> {
  const length = end - start + 1;
  if (length <= 0 || length > MAX_RANGE_BYTES) throw new Error("map tile range is empty or too large");
  const handle = await open(abs, "r");
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, start);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export function mapExtractPlan(root: string, item: PackItem): { argv: string[]; abs: string; target: string } {
  const extract = item.source.extract;
  if (!extract || !item.source.url) throw new Error(`${item.id} is not a pmtiles extract`);
  const abs = path.join(root, ...packRelativeDir(item).split("/"), extract.filename);
  if (!insideRoot(root, abs)) throw new Error("extract target is outside the armory");
  return {
    argv: pmtilesExtractArgv(item.source.url, abs, extract),
    abs,
    target: relForward(root, abs),
  };
}

/** Turn a typed query into an FTS5 prefix query. Tokens are quoted; operators in the input are not commands. */
export function mapSearchQuery(raw: string): string {
  const terms = raw
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}]+/u)
    .map((term) => term.trim())
    .filter((term) => term.length > 0)
    .slice(0, 8);
  if (terms.length === 0) throw new Error("query is empty");
  return terms.map((term) => `"${term.replaceAll('"', "")}"*`).join(" AND ");
}

export async function searchMaps(root: string, query: string, limit = 8): Promise<MapSearch> {
  const info = await indexInfo(root);
  const trimmed = query.trim();
  if (!info.present) {
    return {
      index: null,
      query: trimmed,
      results: [],
      detail: "No geocoder index. Download an OSMNames pack and run `ia maps index`.",
    };
  }
  if (!trimmed) return { index: GEOCODER_REL, query, results: [], detail: "Pass q." };
  let match: string;
  try {
    match = mapSearchQuery(trimmed);
  } catch (error) {
    return { index: GEOCODER_REL, query: trimmed, results: [], detail: error instanceof Error ? error.message : String(error) };
  }
  const db = await openDatabase(path.join(root, GEOCODER_REL), true);
  try {
    const rows = db.prepare(
      `SELECT name, display, kind, lat, lon, street, city, country, osm_id
       FROM places WHERE places MATCH ? ORDER BY rank LIMIT ?`,
    ).all(match, clampLimit(limit)) as Array<Record<string, string | number | bigint | null>>;
    return { index: GEOCODER_REL, query: trimmed, results: rows.map(toHit) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { index: GEOCODER_REL, query: trimmed, results: [], detail: message };
  } finally {
    db.close();
  }
}

export async function indexMapPlaces(root: string, files: string[] = []): Promise<{ rows: number; path: string; sources: string[] }> {
  const sources = files.length
    ? files.map((file) => assertInside(root, path.isAbsolute(file) ? file : path.resolve(root, file)))
    : await discoverSources(root);
  if (sources.length === 0) {
    throw new Error("No OSMNames file to index. Download dataset:osmnames-100k, or pass --from a TSV inside the armory.");
  }
  const dest = path.join(root, ...GEOCODER_REL.split("/"));
  const building = `${dest}.building`;
  await mkdir(path.dirname(dest), { recursive: true });
  await rm(building, { force: true });
  const db = await openDatabase(building, false);
  let rows = 0;
  try {
    db.exec(`
      CREATE VIRTUAL TABLE places USING fts5(
        name, alt, display, street, city, country, housenumbers,
        kind UNINDEXED, lat UNINDEXED, lon UNINDEXED, osm_id UNINDEXED,
        tokenize = "unicode61 remove_diacritics 2"
      );
      CREATE TABLE geocoder_meta (key TEXT PRIMARY KEY, value TEXT);
    `);
    const insert = db.prepare(
      `INSERT INTO places (name, alt, display, street, city, country, housenumbers, kind, lat, lon, osm_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    db.exec("BEGIN");
    try {
      for (const source of sources) {
        rows += await readPlaces(source, (place) => {
          insert.run(
            place.name, place.alt, place.display, place.street, place.city, place.country,
            place.housenumbers, place.kind, place.lat, place.lon, place.osm_id,
          );
        });
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (rows === 0) throw new Error("the place file had no usable rows");
    const meta = db.prepare("INSERT INTO geocoder_meta (key, value) VALUES (?, ?)");
    meta.run("schema", "ia.geocoder/1");
    meta.run("rows", String(rows));
    meta.run("sources", sources.map((file) => relForward(root, file)).join("\n"));
    meta.run("built_at", new Date().toISOString());
  } catch (error) {
    db.close();
    await rm(building, { force: true });
    throw error;
  }
  db.close();
  await rename(building, dest);
  return { rows, path: GEOCODER_REL, sources: sources.map((file) => relForward(root, file)) };
}

export async function indexInfo(root: string): Promise<MapIndexInfo> {
  const abs = path.join(root, ...GEOCODER_REL.split("/"));
  if (await fileSize(abs) == null) return { path: GEOCODER_REL, present: false, rows: null };
  try {
    const db = await openDatabase(abs, true);
    try {
      const row = db.prepare("SELECT value FROM geocoder_meta WHERE key = ?").get("rows") as { value?: string } | undefined;
      const rows = row?.value != null ? Number(row.value) : null;
      return { path: GEOCODER_REL, present: true, rows: Number.isFinite(rows) ? rows : null };
    } finally {
      db.close();
    }
  } catch {
    return { path: GEOCODER_REL, present: true, rows: null };
  }
}

function tileUrl(id: string): string {
  return `/api/maps/tiles?id=${encodeURIComponent(id)}`;
}

function archiveRel(item: PackItem): string | null {
  if (item.source.extract?.filename) return `${packRelativeDir(item)}/${item.source.extract.filename}`;
  if (item.source.type !== "http" || !item.source.url) return null;
  const name = item.source.url.split("/").pop();
  if (!name || name.includes("..")) return null;
  return `${packRelativeDir(item)}/${name}`;
}

async function discoverSources(root: string): Promise<string[]> {
  const { packs } = await openPacks(root);
  const found: string[] = [];
  for (const item of packs.items) {
    if (!item.id.startsWith("dataset:osmnames-")) continue;
    const name = item.source.url?.split("/").pop();
    if (!name) continue;
    const abs = path.join(root, ...packRelativeDir(item).split("/"), name);
    if (await fileSize(abs) != null) found.push(abs);
  }
  return found;
}

function assertInside(root: string, file: string): string {
  const abs = path.resolve(file);
  if (!insideRoot(root, abs)) throw new Error(`index source is outside the armory: ${file}`);
  return abs;
}

async function fileSize(abs: string): Promise<number | null> {
  try {
    const info = await stat(abs);
    if (!info.isFile()) return null;
    return info.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function walkPmtiles(dir: string, root: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const abs = path.join(dir, entry.name);
    if (!insideRoot(root, abs)) continue;
    if (entry.isDirectory()) await walkPmtiles(abs, root, out);
    else if (entry.isFile() && entry.name.endsWith(".pmtiles")) out.push(abs);
  }
}

function parseRange(header: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)/.exec(header.trim());
  if (!match || size <= 0) return null;
  const startText = match[1] ?? "";
  const endText = match[2] ?? "";
  if (startText === "" && endText === "") return null;
  let start: number;
  let end: number;
  if (startText === "") {
    const suffix = Number(endText);
    if (!Number.isInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startText);
    if (!Number.isInteger(start) || start < 0 || start >= size) return null;
    end = endText === "" ? size - 1 : Number(endText);
    if (!Number.isInteger(end) || end < start) return null;
    end = Math.min(end, size - 1);
  }
  if (end - start + 1 > MAX_RANGE_BYTES) return null;
  return { start, end };
}

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 8;
  return Math.min(50, Math.floor(limit));
}

function toHit(row: Record<string, string | number | bigint | null>): MapHit {
  const text = (key: string) => {
    const value = row[key];
    if (value == null) return "";
    return String(value);
  };
  const num = (key: string) => {
    const value = Number(row[key]);
    return Number.isFinite(value) ? value : 0;
  };
  return {
    name: text("name"),
    display: text("display") || text("name"),
    kind: text("kind"),
    lat: num("lat"),
    lon: num("lon"),
    street: text("street"),
    city: text("city"),
    country: text("country"),
    osm_id: text("osm_id"),
  };
}

async function readPlaces(file: string, onRow: (row: PlaceRow) => void): Promise<number> {
  const raw = createReadStream(file);
  const input = file.endsWith(".gz") ? raw.pipe(createGunzip()) : raw;
  const lines = createInterface({ input, crlfDelay: Infinity });
  let header: Map<string, number> | null = null;
  let delimiter = "\t";
  let count = 0;
  for await (const line of lines) {
    if (!line.trim()) continue;
    if (!header) {
      delimiter = line.includes("\t") ? "\t" : ",";
      header = new Map(line.split(delimiter).map((name, index) => [name.trim().toLowerCase(), index]));
      if (!header.has("lat") && !header.has("latitude")) throw new Error(`${path.basename(file)} has no lat column`);
      if (!header.has("lon") && !header.has("lng") && !header.has("longitude")) {
        throw new Error(`${path.basename(file)} has no lon column`);
      }
      continue;
    }
    const place = placeFrom(header, line.split(delimiter));
    if (!place) continue;
    onRow(place);
    count += 1;
  }
  return count;
}

function placeFrom(header: Map<string, number>, cols: string[]): PlaceRow | null {
  const lat = Number(col(header, cols, ["lat", "latitude"]));
  const lon = Number(col(header, cols, ["lon", "lng", "longitude"]));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const name = clip(col(header, cols, ["name"]));
  const street = clip(col(header, cols, ["street"]));
  const city = clip(col(header, cols, ["city"]));
  const country = clip(col(header, cols, ["country"]));
  const display = clip(col(header, cols, ["display_name", "display"])) || joinDisplay([name, street, city, country]);
  const housenumbers = clip(col(header, cols, ["housenumbers", "housenumber"]));
  if (!name && !street && !display && !housenumbers) return null;
  const klass = col(header, cols, ["class"]);
  const type = col(header, cols, ["type"]);
  const kind = clip([klass, type].filter(Boolean).join("=") || klass || type, 80);
  return {
    name: name || street || display,
    alt: clip(col(header, cols, ["alternative_names", "alt_names"])),
    display,
    street,
    city,
    country,
    housenumbers,
    kind,
    lat,
    lon,
    osm_id: clip(col(header, cols, ["osm_id"]), 40),
  };
}

function col(header: Map<string, number>, cols: string[], names: string[]): string {
  for (const name of names) {
    const index = header.get(name);
    if (index == null) continue;
    const value = cols[index]?.trim() ?? "";
    if (value) return value;
  }
  return "";
}

function clip(value: string, max = 2000): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max) : clean;
}

function joinDisplay(parts: string[]): string {
  return parts.filter(Boolean).join(", ");
}
