import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { initArmory } from "../src/armory.js";
import { handleApi } from "../src/api.js";
import { callMcpTool } from "../src/mcp.js";
import {
  GEOCODER_REL,
  indexMapPlaces,
  listMaps,
  mapSearchQuery,
  mapTilePlan,
  readMapTileBytes,
  resolveMapTile,
  searchMaps,
} from "../src/maps.js";
import { addPackJobs, loadBundledPacks } from "../src/packs.js";
import { emptyQueue } from "../src/queue.js";

const PLACES = [
  "name\tlat\tlon\tstreet\tcity\tcountry\tdisplay_name\thousenumbers\tclass\ttype\tosm_id\talternative_names",
  "Paris\t48.8566\t2.3522\t\tParis\tFrance\tParis, France\t\tplace\tcity\t1\t",
  "10\t51.5034\t-0.1276\tDowning Street\tLondon\tUnited Kingdom\t10, Downing Street, London\t10\tbuilding\thouse\t2\t",
  "Zürich\t47.3769\t8.5417\t\tZürich\tSwitzerland\tZürich, Switzerland\t\tplace\tcity\t3\tZurich",
].join("\n") + "\n";

describe("offline maps", () => {
  it("builds an FTS index and finds a place, an address, and a spelling without the accent", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-maps-"));
    await initArmory(root);
    const source = path.join(root, "knowledge", "maps", "places.tsv");
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(source, PLACES);
    const indexed = await indexMapPlaces(root, [source]);
    assert.equal(indexed.rows, 3);
    assert.equal(indexed.path, GEOCODER_REL);
    const paris = await searchMaps(root, "paris", 5);
    assert.equal(paris.results[0]?.name, "Paris");
    assert.equal(paris.results[0]?.lat, 48.8566);
    const door = await searchMaps(root, "10 downing", 5);
    assert.equal(door.results.length, 1);
    assert.match(door.results[0]?.display ?? "", /Downing Street/);
    const zurich = await searchMaps(root, "zurich", 5);
    assert.equal(zurich.results[0]?.name, "Zürich");
    assert.equal(mapSearchQuery("paris* :delete"), '"paris"* AND "delete"*');
    const tool = await callMcpTool(root, "ia_maps_search", { q: "london", limit: 2 });
    assert.equal(tool.isError, undefined);
    const body = JSON.parse(tool.content[0]?.text ?? "{}") as { results: Array<{ city: string }> };
    assert.equal(body.results[0]?.city, "London");
  });

  it("refuses a search until the index exists and rejects an index file outside the armory", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-maps-empty-"));
    await initArmory(root);
    const missing = await searchMaps(root, "paris");
    assert.equal(missing.index, null);
    assert.match(missing.detail ?? "", /ia maps index/);
    const outside = path.join(tmpdir(), "not-the-armory.tsv");
    await writeFile(outside, PLACES);
    await assert.rejects(() => indexMapPlaces(root, [outside]), /outside the armory/);
  });

  it("serves a byte range from a local PMTiles file and rejects path escape", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-maps-tile-"));
    await initArmory(root);
    const rel = "knowledge/pmtiles/protomaps-world-z8/world-z8.pmtiles";
    const abs = path.join(root, ...rel.split("/"));
    await mkdir(path.dirname(abs), { recursive: true });
    const payload = Buffer.from("0123456789".repeat(30));
    await writeFile(abs, payload);
    const tile = await resolveMapTile(root, "pmtiles:protomaps-world-z8");
    assert.equal(tile.rel, rel);
    assert.equal(tile.size, payload.length);
    const partial = mapTilePlan(tile.size, "bytes=2-6");
    assert.equal(partial.status, 206);
    assert.equal(partial.headers["content-range"], `bytes 2-6/${payload.length}`);
    assert.equal((await readMapTileBytes(tile.abs, partial.start, partial.end)).toString(), "23456");
    const tail = mapTilePlan(tile.size, "bytes=-4");
    assert.equal(tail.status, 206);
    assert.equal(tail.start, payload.length - 4);
    const whole = mapTilePlan(tile.size, undefined);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers["accept-ranges"], "bytes");
    assert.equal(mapTilePlan(tile.size, "bytes=999-1000").status, 416);
    await assert.rejects(() => resolveMapTile(root, "../armory.json"), /not allowed/);
    await assert.rejects(() => resolveMapTile(root, "knowledge/pmtiles/../../armory.json"), /not allowed/);
    const listed = await listMaps(root);
    const world = listed.archives.find((archive) => archive.id === "pmtiles:protomaps-world-z8");
    assert.equal(world?.present, true);
    assert.equal(world?.tile_url, "/api/maps/tiles?id=pmtiles%3Aprotomaps-world-z8");
    assert.match(listed.attribution, /OpenStreetMap/);
    const api = await handleApi(root, "GET", "/api/maps", new URLSearchParams(), {});
    assert.equal(api.status, 200);
    const search = await handleApi(root, "GET", "/api/maps/search", new URLSearchParams("q=paris"), {});
    assert.equal(search.status, 200);
    assert.equal((search.body as { index: string | null }).index, null);
  });

  it("queues a range-read extract of the pinned build instead of the whole planet", async () => {
    const packs = await loadBundledPacks();
    const world = packs.items.find((item) => item.id === "pmtiles:protomaps-world-z8");
    assert.equal(world?.bytes, 566227011);
    assert.equal(world?.bytes_estimated, false);
    assert.equal(world?.license.id, "odbl-1.0");
    assert.equal(world?.license.attribution, "OpenStreetMap contributors");
    const root = await mkdtemp(path.join(tmpdir(), "ia-maps-q-"));
    const jobs = addPackJobs(emptyQueue(), root, world!, "2026-12-16T00:00:00.000Z");
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]?.kind, "extract");
    assert.equal(jobs[0]?.target, "knowledge/pmtiles/protomaps-world-z8/world-z8.pmtiles");
    const argv = jobs[0]?.argv[0] ?? [];
    assert.deepEqual(argv.slice(0, 3), ["pmtiles", "extract", "https://build.protomaps.com/20261214.pmtiles"]);
    assert.equal(argv.includes("--maxzoom=8"), true);
    assert.equal(argv.some((arg) => arg.includes("20261214.pmtiles") && arg.startsWith("--")), false);
    const lux = packs.items.find((item) => item.id === "dump:geofabrik-luxembourg");
    assert.equal(lux?.source.url, "https://download.geofabrik.de/europe/luxembourg/luxembourg-261215.osm.pbf");
    assert.match(lux?.source.md5_url ?? "", /luxembourg-261215\.osm\.pbf\.md5$/);
    assert.equal(lux?.bytes, 48163925);
    const detail = packs.items.find((item) => item.id === "pmtiles:protomaps-world-z10");
    assert.equal(detail?.supersedes, "pmtiles:protomaps-world-z8");
    assert.equal(detail?.bytes_estimated, true);
    const planet = packs.items.find((item) => item.id === "pmtiles:protomaps-planet");
    assert.equal(planet?.supersedes, "pmtiles:protomaps-world-z10");
  });

  it("keeps the map style on local glyphs and sprites", async () => {
    const style = await readFile(path.resolve(import.meta.dirname, "../../../apps/web/src/lib/map-style.ts"), "utf8");
    const page = await readFile(path.resolve(import.meta.dirname, "../../../apps/web/src/routes/maps/+page.svelte"), "utf8");
    assert.match(style, /\/map-assets\/fonts\/\{fontstack\}\/\{range\}\.pbf/);
    assert.match(style, /\/map-assets\/sprites\/v4\//);
    assert.doesNotMatch(style, /protomaps\.github\.io|unpkg\.com|cdn\.jsdelivr|fonts\.openmaptiles/);
    assert.doesNotMatch(page, /protomaps\.github\.io|unpkg\.com|cdn\.jsdelivr/);
    assert.match(page, /OpenStreetMap/);
  });
});
