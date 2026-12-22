import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { trimChars } from "./html.js";
import { loadArmory } from "./armory.js";
import { publishedChecksumHex } from "./download.js";
import { writeJson } from "./jsonfile.js";
import { openPacks } from "./packs.js";
import type { MapRegion, MapRegionPbf, PackItem, PackTier, PacksFile } from "./types.js";

export const HOME_REGION_HINT =
  "No home region yet. Add one with `ia maps regions add <id>`, a path such as a country or a US state. From Practical up, the plan includes that area's street map and its source file.";

export const GEOFABRIK_REGIONS_SCHEMA = "ia.geofabrik-regions/1";

export interface GeofabrikRegion {
  /** Path id, for example `europe/luxembourg` or `north-america/us/rhode-island`. */
  id: string;
  name: string;
  parent: string | null;
  bbox: [number, number, number, number];
  crosses_antimeridian: boolean;
  /** Publisher `-latest` URL. The pin replaces this when the region is added. */
  pbf: string;
}

interface GeofabrikFile {
  schema: string;
  checked: string;
  source: string;
  regions: GeofabrikRegion[];
}

export interface HttpPinResponse {
  url: string;
  status: number;
  header(name: string): string | null;
  text(): Promise<string>;
}

export type PinGet = (url: string, headers?: Record<string, string>) => Promise<HttpPinResponse>;

let catalogCache: GeofabrikRegion[] | null = null;

export function geofabrikRegionsPath(): string {
  return fileURLToPath(new URL("../data/geofabrik-regions.json", import.meta.url));
}

export async function loadGeofabrikRegions(): Promise<GeofabrikRegion[]> {
  if (catalogCache) return catalogCache;
  const file = JSON.parse(await readFile(geofabrikRegionsPath(), "utf8")) as GeofabrikFile;
  if (file.schema !== GEOFABRIK_REGIONS_SCHEMA || !Array.isArray(file.regions)) {
    throw new Error("geofabrik-regions.json is not an ia.geofabrik-regions/1 document");
  }
  catalogCache = file.regions;
  return file.regions;
}

/** Best matches first. Empty query returns nothing. */
export async function searchGeofabrikRegions(query: string, limit = 12): Promise<GeofabrikRegion[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: Array<{ score: number; row: GeofabrikRegion }> = [];
  for (const row of await loadGeofabrikRegions()) {
    const id = row.id.toLowerCase();
    const name = row.name.toLowerCase();
    const leaf = id.split("/").pop() ?? id;
    let score = 0;
    if (id === q || leaf === q) score = 100;
    else if (name === q) score = 90;
    else if (name.startsWith(q) || leaf.startsWith(q)) score = 70;
    else if (id.includes(q) || name.includes(q)) score = 40;
    else continue;
    scored.push({ score, row });
  }
  scored.sort((a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id));
  const cap = Number.isFinite(limit) && limit > 0 ? Math.min(50, Math.floor(limit)) : 12;
  return scored.slice(0, cap).map((row) => row.row);
}

export async function resolveGeofabrikRegion(input: string): Promise<GeofabrikRegion> {
  const q = trimChars(input.trim(), "/");
  if (!q) throw new Error("Pass a Geofabrik region id, such as europe/france or north-america/us/ohio.");
  const rows = await loadGeofabrikRegions();
  const exact = rows.find((row) => row.id.toLowerCase() === q.toLowerCase());
  if (exact) return exact;
  const leaf = rows.filter((row) => (row.id.split("/").pop() ?? "").toLowerCase() === q.toLowerCase());
  if (leaf.length === 1) return leaf[0]!;
  if (leaf.length > 1) {
    throw new Error(`${input} matches more than one region: ${leaf.map((row) => row.id).join(", ")}. Pass the full id.`);
  }
  const names = rows.filter((row) => row.name.toLowerCase() === q.toLowerCase());
  if (names.length === 1) return names[0]!;
  if (names.length > 1) {
    throw new Error(`${input} matches more than one region: ${names.map((row) => row.id).join(", ")}. Pass the full id.`);
  }
  const hits = await searchGeofabrikRegions(q, 5);
  const hint = hits.length ? ` Did you mean ${hits.map((row) => row.id).join(", ")}?` : "";
  throw new Error(`Unknown Geofabrik region ${JSON.stringify(input)}.${hint}`);
}

export function mapRegions(config: { map_regions?: MapRegion[] }): MapRegion[] {
  return Array.isArray(config.map_regions) ? config.map_regions : [];
}

export async function listMapRegions(root: string): Promise<{ regions: MapRegion[]; suggestion: string | null }> {
  const config = await loadArmory(root);
  const regions = mapRegions(config);
  return { regions, suggestion: regions.length ? null : HOME_REGION_HINT };
}

/** Tile bytes until `pmtiles extract --dry-run` is measured. 1.5× the PBF, marked estimated. */
export function estimateRegionTiles(pbfBytes: number): number {
  if (!Number.isFinite(pbfBytes) || pbfBytes < 0) return 0;
  return Math.round(pbfBytes * 1.5);
}

export async function pinGeofabrikPbf(latestUrl: string, get: PinGet = defaultPinGet): Promise<MapRegionPbf> {
  const ranged = await get(latestUrl, { Range: "bytes=0-0" });
  if (ranged.status !== 200 && ranged.status !== 206) {
    throw new Error(`Geofabrik PBF ${latestUrl} returned HTTP ${ranged.status}`);
  }
  const bytes = pbfSize(ranged, latestUrl);
  const finalUrl = ranged.url || latestUrl;
  if (!/-\d{6}\.osm\.pbf(?:\?|$)/.test(finalUrl)) {
    throw new Error(`Geofabrik did not redirect ${latestUrl} to a dated PBF (got ${finalUrl}).`);
  }
  const dated = finalUrl.split("?")[0]!;
  const md5Url = `${dated}.md5`;
  const md5Res = await get(md5Url);
  if (md5Res.status !== 200) throw new Error(`No md5 at ${md5Url} (HTTP ${md5Res.status})`);
  const md5 = publishedChecksumHex(await md5Res.text());
  if (!md5 || md5.length !== 32) throw new Error(`md5 file at ${md5Url} did not contain an md5`);
  return { url: dated, md5_url: md5Url, md5, bytes, snapshot: snapshotFromDated(dated) };
}

export async function addMapRegion(root: string, input: string, get?: PinGet): Promise<MapRegion> {
  const catalog = await resolveGeofabrikRegion(input);
  const config = await loadArmory(root);
  const regions = mapRegions(config);
  const existing = regions.find((row) => row.id === catalog.id);
  if (existing) return existing;
  const pin = await pinGeofabrikPbf(catalog.pbf, get);
  const opened = await openPacks(root);
  const base = basemapSource(opened.packs);
  const region: MapRegion = {
    id: catalog.id,
    name: catalog.name,
    parent: catalog.parent,
    bbox: catalog.bbox,
    crosses_antimeridian: catalog.crosses_antimeridian,
    pbf: pin,
    tiles: {
      bytes: estimateRegionTiles(pin.bytes),
      bytes_estimated: true,
      source_url: base.url,
      maxzoom: 15,
    },
    added_at: new Date().toISOString(),
  };
  config.map_regions = [...regions, region];
  await writeJson(path.join(root, "armory.json"), config);
  return region;
}

export async function removeMapRegion(root: string, input: string): Promise<MapRegion> {
  const config = await loadArmory(root);
  const regions = mapRegions(config);
  const resolved = await resolveRemovalId(input, regions);
  const index = regions.findIndex((row) => row.id === resolved);
  if (index < 0) throw new Error(`Region ${input} is not saved. ia maps regions list shows the ones in armory.json.`);
  const removed = regions[index]!;
  config.map_regions = regions.filter((row) => row.id !== resolved);
  await writeJson(path.join(root, "armory.json"), config);
  return removed;
}

/** Add any ids that are not already saved. Already-saved ids are left as pinned. */
export async function ensureMapRegions(root: string, ids: readonly string[], get?: PinGet): Promise<MapRegion[]> {
  const added: MapRegion[] = [];
  for (const id of ids) {
    added.push(await addMapRegion(root, id, get));
  }
  return added;
}

/**
 * Virtual packs for chosen regions. They are not in packs.json.
 * `tier` defaults to K1. A USB stick can pass its own tier so a small region can fit the go-bag.
 */
export function applyMapRegions(packs: PacksFile, regions: readonly MapRegion[] | undefined, tier: PackTier = "K1"): PacksFile {
  const list = regions ?? [];
  if (list.length === 0) return packs;
  const base = basemapSource(packs);
  const seen = new Set(packs.items.map((item) => item.id));
  const items = packs.items.slice();
  for (const region of list) {
    for (const item of regionPacks(region, base, tier)) {
      if (seen.has(item.id)) continue;
      items.push(item);
      seen.add(item.id);
    }
  }
  return { ...packs, items };
}

export async function openPacksWithRegions(root: string, tier?: PackTier): Promise<PacksFile> {
  const opened = await openPacks(root);
  const config = await loadArmory(root);
  return applyMapRegions(opened.packs, mapRegions(config), tier);
}

export function regionPackIds(regionId: string): { tiles: string; pbf: string } {
  const slug = regionId.replace(/\//g, "--");
  return { tiles: `pmtiles:region-${slug}`, pbf: `dump:region-${slug}` };
}

function regionPacks(region: MapRegion, base: { url: string; snapshot: string }, tier: PackTier): PackItem[] {
  const ids = regionPackIds(region.id);
  const leaf = region.id.split("/").pop() ?? region.id;
  const envelope = region.crosses_antimeridian
    ? " The bounding box crosses the antimeridian, so the extract is that envelope."
    : "";
  const tiles: PackItem = {
    id: ids.tiles,
    kind: "pmtiles",
    name: `Protomaps ${region.name}, zoom 0–${region.tiles.maxzoom}`,
    tier,
    use: ["maps"],
    source: {
      type: "http",
      url: region.tiles.source_url || base.url,
      extract: {
        filename: `${leaf}.pmtiles`,
        maxzoom: region.tiles.maxzoom,
        bbox: region.bbox,
      },
    },
    bytes: region.tiles.bytes,
    bytes_estimated: region.tiles.bytes_estimated,
    snapshot: base.snapshot,
    supersedes: null,
    license: { id: "odbl-1.0", review: false, attribution: "OpenStreetMap contributors" },
    provenance: {
      publisher: "Protomaps",
      source_url: "https://maps.protomaps.com/builds/",
      resolution: "pinned",
      note: `Chosen region ${region.id}. Cut from ${region.tiles.source_url || base.url} with pmtiles extract --maxzoom=${region.tiles.maxzoom} and the region bbox. Tile bytes are estimated at 1.5× the PBF (${region.tiles.bytes} bytes) until an extract is measured.${envelope}`,
    },
    serves: ["pmtiles"],
    notes: `Home or travel region ${region.name} (${region.id}). Not part of the bundled tier. OpenStreetMap attribution is required.`,
    checked: region.added_at.slice(0, 10),
  };
  const dump: PackItem = {
    id: ids.pbf,
    kind: "dump",
    name: `Geofabrik ${region.name} PBF`,
    tier,
    use: ["maps"],
    source: {
      type: "http",
      url: region.pbf.url,
      md5_url: region.pbf.md5_url,
    },
    bytes: region.pbf.bytes,
    bytes_estimated: false,
    snapshot: region.pbf.snapshot,
    supersedes: null,
    license: { id: "odbl-1.0", review: false, attribution: "OpenStreetMap contributors" },
    provenance: {
      publisher: "Geofabrik",
      source_url: region.pbf.url,
      resolution: "pinned",
      note: `Chosen region ${region.id}. Dated file pinned when the region was added. md5 ${region.pbf.md5}. -latest is not the URL.`,
    },
    serves: [],
    notes: `Raw OpenStreetMap extract for ${region.name}, not a basemap. The viewable tiles are ${ids.tiles}.`,
    checked: region.added_at.slice(0, 10),
  };
  return [tiles, dump];
}

function basemapSource(packs: PacksFile): { url: string; snapshot: string } {
  const world = packs.items.find((item) => item.id === "pmtiles:protomaps-world-z8")
    ?? packs.items.find((item) => item.id === "pmtiles:protomaps-planet");
  return {
    url: world?.source.url ?? "https://build.protomaps.com/20261214.pmtiles",
    snapshot: world?.snapshot ?? "20261214",
  };
}

async function resolveRemovalId(input: string, regions: MapRegion[]): Promise<string> {
  const q = input.trim().toLowerCase();
  const saved = regions.find((row) => row.id.toLowerCase() === q || row.name.toLowerCase() === q);
  if (saved) return saved.id;
  try {
    const catalog = await resolveGeofabrikRegion(input);
    return catalog.id;
  } catch {
    return input.trim();
  }
}

function pbfSize(res: HttpPinResponse, latestUrl: string): number {
  const range = res.header("content-range");
  const match = range ? /\/(\d+)\s*$/.exec(range) : null;
  if (match) return Number(match[1]);
  const len = Number(res.header("content-length") ?? "");
  if (Number.isFinite(len) && len > 1) return len;
  throw new Error(`Geofabrik did not report the size of ${latestUrl}`);
}

function snapshotFromDated(url: string): string {
  const match = /-(\d{2})(\d{2})(\d{2})\.osm\.pbf$/.exec(url);
  if (!match) return url;
  return `20${match[1]}-${match[2]}-${match[3]}`;
}

async function defaultPinGet(url: string, headers?: Record<string, string>): Promise<HttpPinResponse> {
  const res = await fetch(url, { headers, redirect: "follow" });
  const len = Number(res.headers.get("content-length") ?? "0");
  const range = res.headers.get("content-range");
  if (!range && len > 8192) await res.body?.cancel();
  return {
    url: res.url,
    status: res.status,
    header: (name) => res.headers.get(name),
    text: async () => {
      if (!range && len > 8192) throw new Error(`Refusing to read ${url}; expected a small checksum or a byte range.`);
      return res.text();
    },
  };
}
