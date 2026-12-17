import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { initArmory } from "../src/armory.js";
import { addPackJobs } from "../src/packs.js";
import { makePackPlan } from "../src/packs.js";
import { emptyQueue } from "../src/queue.js";
import {
  addMapRegion,
  listMapRegions,
  openPacksWithRegions,
  removeMapRegion,
  resolveGeofabrikRegion,
  searchGeofabrikRegions,
  type PinGet,
} from "../src/regions.js";

const LATEST = "https://download.geofabrik.de/europe/luxembourg/luxembourg-latest.osm.pbf";
const DATED = "https://download.geofabrik.de/europe/luxembourg/luxembourg-261215.osm.pbf";

const pinGet: PinGet = async (url) => {
  if (url === LATEST) {
    return {
      url: DATED,
      status: 206,
      header: (name) => (name === "content-range" ? "bytes 0-0/48163925" : null),
      text: async () => "",
    };
  }
  if (url === `${DATED}.md5`) {
    return {
      url,
      status: 200,
      header: () => null,
      text: async () => "5e5dff46cecc702ac32a2f443adce98b  luxembourg-261215.osm.pbf\n",
    };
  }
  throw new Error(`unexpected ${url}`);
};

describe("chosen map regions", () => {
  it("resolves Geofabrik path ids and refuses an ambiguous name", async () => {
    const lux = await resolveGeofabrikRegion("europe/luxembourg");
    assert.equal(lux.name, "Luxembourg");
    assert.equal(lux.bbox.length, 4);
    const state = await resolveGeofabrikRegion("rhode-island");
    assert.equal(state.id, "north-america/us/rhode-island");
    const hits = await searchGeofabrikRegions("ohio");
    assert.equal(hits[0]?.id, "north-america/us/ohio");
    await assert.rejects(() => resolveGeofabrikRegion("georgia"), /europe\/georgia/);
  });

  it("pins a dated Luxembourg PBF as a fixture and keeps it out of K0", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-region-"));
    await initArmory(root);
    const region = await addMapRegion(root, "luxembourg", pinGet);
    assert.equal(region.id, "europe/luxembourg");
    assert.equal(region.pbf.url, DATED);
    assert.equal(region.pbf.md5, "5e5dff46cecc702ac32a2f443adce98b");
    assert.equal(region.pbf.bytes, 48163925);
    assert.equal(region.pbf.snapshot, "2026-12-15");
    assert.equal(region.tiles.bytes_estimated, true);
    assert.equal(region.tiles.bytes, Math.round(48163925 * 1.5));
    const again = await addMapRegion(root, "europe/luxembourg", pinGet);
    assert.equal(again.added_at, region.added_at);

    const packs = await openPacksWithRegions(root);
    const tiles = packs.items.find((item) => item.id === "pmtiles:region-europe--luxembourg");
    const dump = packs.items.find((item) => item.id === "dump:region-europe--luxembourg");
    assert.equal(tiles?.tier, "K1");
    assert.equal(tiles?.source.extract?.maxzoom, 15);
    assert.deepEqual(tiles?.source.extract?.bbox, region.bbox);
    assert.equal(dump?.source.url, DATED);
    assert.match(dump?.source.md5_url ?? "", /\.md5$/);
    const open = { budgetBytes: 9e15, modelSelectedBytes: 0, now: "2026-12-17T00:00:00.000Z" };
    const k0 = makePackPlan(packs, { ...open, tier: "K0" });
    assert.equal(k0.selected.some((row) => row.id.startsWith("pmtiles:region-")), false);
    const k1 = makePackPlan(packs, { ...open, tier: "K1" });
    assert.equal(k1.selected.some((row) => row.id === "pmtiles:region-europe--luxembourg"), true);
    assert.equal(k1.selected.some((row) => row.id === "dump:region-europe--luxembourg"), true);
    const jobs = addPackJobs(emptyQueue(), root, tiles!, "2026-12-17T00:00:00.000Z");
    assert.equal(jobs[0]?.kind, "extract");
    const argv = jobs[0]?.argv[0]?.join(" ") ?? "";
    assert.match(argv, /--maxzoom=15/);
    assert.match(argv, /--bbox=5\.733,49\.446,6\.532,50\.185/);
    assert.match(argv, /20261214\.pmtiles/);

    const removed = await removeMapRegion(root, "luxembourg");
    assert.equal(removed.id, "europe/luxembourg");
    const left = await listMapRegions(root);
    assert.equal(left.regions.length, 0);
    assert.match(left.suggestion ?? "", /No home region yet/);
  });
});
