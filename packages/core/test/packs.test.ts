import assert from "node:assert/strict";
import { createHash, createPrivateKey } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { generateCatalogKeyPair, signCatalog } from "../src/catalog.js";
import { initArmory } from "../src/armory.js";
import { handleApi, modelSelectionBytes } from "../src/api.js";
import { publishedChecksumHex } from "../src/download.js";
import { emptyQueue, preflight, startQueue, type Runner } from "../src/queue.js";
import {
  addPackJobs,
  loadBundledPacks,
  makePackPlan,
  mergePacks,
  selectPacks,
  parsePacks,
  pickLatestName,
  withNewBooks,
  rsyncPlatformError,
  snapshotToken,
  syncPacks,
} from "../src/packs.js";
import { armoryRelative } from "../src/paths.js";
import { parseManifest } from "../src/verify.js";
import type { PackItem, PacksFile, PackTier } from "../src/types.js";

/** Seed totals from before the map packs, including the pinned doc bundles. */
const PRIOR_TIER = {
  K0: 35_765_496_710,
  K1: 447_160_507_644,
  K2: 1_619_248_361_603,
  K3: 4_411_578_093_781,
} as const;

function packBytes(packs: PacksFile, id: string): number {
  const item = packs.items.find((row) => row.id === id);
  if (!item) throw new Error(`missing ${id}`);
  return item.bytes;
}

function mapTierTotals(packs: PacksFile): Record<PackTier, number> {
  const z8 = packBytes(packs, "pmtiles:protomaps-world-z8");
  const z10 = packBytes(packs, "pmtiles:protomaps-world-z10");
  const places = packBytes(packs, "dataset:osmnames-100k");
  const gazetteer = packBytes(packs, "dataset:osmnames-planet");
  const doors = packBytes(packs, "dataset:osmnames-housenumbers");
  const keptAfterPlanet = gazetteer + doors;
  return {
    K0: PRIOR_TIER.K0 + z8 + places,
    K1: PRIOR_TIER.K1 + z10 + gazetteer + doors,
    K2: PRIOR_TIER.K2 + keptAfterPlanet,
    K3: PRIOR_TIER.K3 + keptAfterPlanet,
  };
}

const SURVIVAL = [
  "zim:mdwiki_en_all_maxi",
  "zim:wikipedia_en_medicine_nopic",
  "zim:medlineplus",
  "zim:ready_gov",
  "zim:ifixit_en_all",
  "zim:wikivoyage_en_all_maxi",
  "zim:appropedia",
  "zim:energypedia",
  "zim:zimgit_water",
  "zim:lowtech_solar",
];

const EIGHT_TB = 8_000_000_000_000;

function tiny(partial: Pick<PackItem, "id" | "tier" | "bytes"> & { supersedes?: string | null }): PackItem {
  return {
    id: partial.id,
    kind: "zim",
    name: partial.id,
    tier: partial.tier,
    use: ["reference"],
    source: { type: "http", url: `https://example.test/${partial.id}.zim` },
    bytes: partial.bytes,
    bytes_estimated: false,
    snapshot: null,
    supersedes: partial.supersedes ?? null,
    license: { id: "mit", review: false },
    provenance: { publisher: "test", source_url: "https://example.test/", resolution: "pinned" },
    serves: [],
    checked: "2026-12-14",
  };
}

describe("pack catalog", () => {
  it("shows an older armory the books added since, and leaves its own entries alone", () => {
    const old = { schema: "ia.packs/1" as const, version: "2026-12-14", items: [tiny({ id: "zim:a", tier: "K0", bytes: 1 })] };
    const now = { schema: "ia.packs/1" as const, version: "2026-12-22", items: [tiny({ id: "zim:a", tier: "K0", bytes: 9 }), tiny({ id: "zim:b", tier: "K0", bytes: 2 })] };
    assert.deepEqual(withNewBooks(old, now).items.map((item) => [item.id, item.bytes]), [["zim:a", 1], ["zim:b", 2]]);
    assert.equal(withNewBooks(now, old), now);
  });

  it("rejects a document that is not ia.packs/1", () => {
    assert.throws(() => parsePacks('{"schema":"ia.catalog/1","version":"x","items":[]}'), /ia\.packs\/1/);
  });

  it("picks the newest dated filename, including rebuild letters", () => {
    assert.equal(snapshotToken("wikipedia_en_all_nopic_2026-06.zim"), "2026-06");
    assert.equal(snapshotToken("owasp.org_en_wstg_2026-12a.zim"), "2026-12a");
    const names = [
      "wikipedia_en_all_nopic_2026-03.zim",
      "wikipedia_en_all_nopic_2026-06.zim",
      "wikipedia_en_all_nopic_2026-06.zim.sha256",
    ];
    assert.equal(pickLatestName(names, "wikipedia_en_all_nopic_"), "wikipedia_en_all_nopic_2026-06.zim");
    assert.equal(
      pickLatestName(["owasp.org_en_wstg_2026-12.zim", "owasp.org_en_wstg_2026-12a.zim", "owasp.org_en_wstg_2026-12b.zim"], "owasp.org_en_wstg_"),
      "owasp.org_en_wstg_2026-12b.zim",
    );
  });

  it("loads the bundled seed and keeps K0 as a go-bag", async () => {
    const packs = await loadBundledPacks();
    assert.equal(packs.schema, "ia.packs/1");
    assert.equal(packs.version, "2026-12-22");
    const ids = new Set(packs.items.map((item) => item.id));
    for (const id of SURVIVAL) {
      assert.equal(ids.has(id), true, id);
      assert.equal(packs.items.find((item) => item.id === id)?.tier, "K0");
    }
    const nopic = packs.items.find((item) => item.id === "zim:wikipedia_en_all_nopic");
    assert.equal(nopic?.source.url?.endsWith("wikipedia_en_all_nopic_2026-06.zim"), true);
    assert.equal(nopic?.source.sha256_url?.endsWith(".zim.sha256"), true);
    assert.equal(nopic?.supersedes, "zim:wikipedia_en_all_mini");
    assert.equal(nopic?.license.attribution, "Wikipedia contributors");
    assert.equal(nopic?.provenance.resolution, "directory");
    const water = packs.items.find((item) => item.id === "zim:zimgit_water");
    assert.match(water?.source.url ?? "", /zimgit-water_en_2024-08\.zim$/);
    const osm = packs.items.find((item) => item.id === "dump:osm-planet");
    assert.equal(osm?.source.url, "https://planet.openstreetmap.org/pbf/planet-latest.osm.pbf");
    assert.equal(osm?.source.md5_url?.endsWith(".md5"), true);
    const rsync = packs.items.find((item) => item.id === "dump:gutenberg-main");
    assert.equal(rsync?.source.rsync, "gutenberg.pglaf.org::gutenberg");
    const stack = packs.items.find((item) => item.id === "dataset:the-stack-v2-dedup");
    assert.equal(stack?.source.gated, true);
    assert.equal(stack?.license.review, true);
    const ifixit = packs.items.find((item) => item.id === "zim:ifixit_en_all");
    assert.equal(ifixit?.license.id, "cc-by-nc-sa-3.0");
    assert.equal(ifixit?.license.review, false);
    for (const id of ["doc-bundle:rust-docs", "doc-bundle:postgresql-docs", "doc-bundle:zeal"]) {
      const pack = packs.items.find((item) => item.id === id);
      assert.equal(pack?.tier, "K0", id);
      assert.equal(pack?.provenance.resolution, "pinned", id);
      assert.equal(pack?.snapshot == null, false, id);
    }
    const go = packs.items.find((item) => item.id === "doc-bundle:go-src");
    assert.equal(go?.tier, "K1");
    assert.equal(go?.snapshot, "go1.27.5");
    assert.equal(go?.provenance.resolution, "pinned");
    for (const item of packs.items) {
      const maps = item.use.includes("maps") || item.id.startsWith("dump:geofabrik") || item.id.startsWith("pmtiles:") || item.id === "dump:osm-planet";
      if (!maps) continue;
      assert.equal(item.license.id, "odbl-1.0", item.id);
      assert.match(item.license.attribution ?? "", /OpenStreetMap/, item.id);
      assert.equal(item.license.review, false, item.id);
    }
    for (const item of packs.items) {
      assert.equal(item.provenance.publisher.length > 0, true, item.id);
      assert.equal(item.license.id.length > 0, true, item.id);
    }
  });

  it("hides and overrides through packs.local.json without dropping the chain check on the base file", async () => {
    const packs = await loadBundledPacks();
    const merged = mergePacks(packs, {
      schema: "ia.packs.local/1",
      hidden: ["zim:lowtech_solar"],
      overrides: { "zim:zimgit_water": { bytes: 42 } },
      items: [],
    });
    assert.equal(merged.items.some((item) => item.id === "zim:lowtech_solar"), false);
    assert.equal(merged.items.find((item) => item.id === "zim:zimgit_water")?.bytes, 42);
    assert.equal(merged.items.find((item) => item.id === "zim:zimgit_water")?.source.url, packs.items.find((item) => item.id === "zim:zimgit_water")?.source.url);
  });

  it("verifies a detached signature and does not write packs.local.json", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-packs-sync-"));
    await initArmory(root);
    const localPath = path.join(root, "packs.local.json");
    const localBefore = await readFile(localPath, "utf8");
    const packs = await loadBundledPacks();
    const keys = generateCatalogKeyPair();
    const body = `${JSON.stringify(packs)}\n`;
    const sig = signCatalog(Buffer.from(body), createPrivateKey(keys.privateKeyPem));
    const refused = await syncPacks({
      current: packs,
      nextText: body.replace("2026-12-14", "1999-01-01"),
      signatureB64: sig,
      publicKeyPem: keys.publicKeyPem,
      trust: "pinned-key",
      accept: true,
      destFile: path.join(root, "packs.json"),
    });
    assert.equal(refused.accepted, false);
    assert.match(refused.reason, /signature/);
    const preview = await syncPacks({
      current: packs,
      nextText: body,
      signatureB64: sig,
      publicKeyPem: keys.publicKeyPem,
      trust: "pinned-key",
      accept: false,
      destFile: path.join(root, "packs.json"),
    });
    assert.equal(preview.wrote, false);
    assert.equal(await readFile(localPath, "utf8"), localBefore);
  });
});

describe("pack planner", () => {
  it("follows supersedes and spends only the bytes left after models", () => {
    const items = [
      tiny({ id: "zim:mini", tier: "K0", bytes: 10, supersedes: null }),
      tiny({ id: "zim:nopic", tier: "K1", bytes: 20, supersedes: "zim:mini" }),
      tiny({ id: "zim:maxi", tier: "K2", bytes: 40, supersedes: "zim:nopic" }),
      tiny({ id: "zim:water", tier: "K0", bytes: 1 }),
    ];
    const packs = { schema: "ia.packs/1" as const, version: "test", items };
    const k0 = makePackPlan(packs, { tier: "K0", budgetBytes: 100, modelSelectedBytes: 0, now: "2026-12-14T00:00:00.000Z" });
    assert.deepEqual(k0.selected.map((row) => row.id), ["zim:mini", "zim:water"]);
    const k1 = makePackPlan(packs, { tier: "K1", budgetBytes: 100, modelSelectedBytes: 0, now: "2026-12-14T00:00:00.000Z" });
    assert.deepEqual(k1.selected.map((row) => row.id), ["zim:nopic", "zim:water"]);
    assert.deepEqual(k1.replaced, [{ id: "zim:mini", by: "zim:nopic" }]);
    const k2 = makePackPlan(packs, { tier: "K2", budgetBytes: 100, modelSelectedBytes: 0, now: "2026-12-14T00:00:00.000Z" });
    assert.deepEqual(k2.selected.map((row) => row.id), ["zim:maxi", "zim:water"]);
    assert.equal(k2.replaced.some((row) => row.id === "zim:mini"), true);
    assert.equal(k2.replaced.some((row) => row.id === "zim:nopic"), true);
    const tight = makePackPlan(packs, { tier: "K0", budgetBytes: 50, modelSelectedBytes: 45, now: "2026-12-14T00:00:00.000Z" });
    assert.deepEqual(tight.selected.map((row) => row.id), ["zim:water"]);
    assert.equal(tight.deferred.some((row) => row.id === "zim:mini"), true);
    assert.equal(tight.knowledge_budget_bytes, 5);
    assert.equal(tight.totals.combined_bytes, 46);
    assert.equal(tight.totals.free_bytes, 4);
  });

  it("keeps the survival go-bag inside K0 and nets replacements in later tiers", async () => {
    const packs = await loadBundledPacks();
    const open = { tier: "K0" as PackTier, budgetBytes: EIGHT_TB, modelSelectedBytes: 0, modelPlan: "computed" as const, modelPreset: "128gb" };
    const k0 = makePackPlan(packs, open);
    const totals = mapTierTotals(packs);
    assert.equal(k0.totals.selected_bytes, totals.K0);
    assert.ok(k0.totals.selected_bytes < 64_000_000_000);
    assert.equal(k0.deferred.length, 0);
    for (const id of SURVIVAL) assert.equal(k0.selected.some((row) => row.id === id), true, id);
    assert.equal(k0.selected.some((row) => row.id === "zim:stackoverflow"), false);
    assert.equal(k0.selected.some((row) => row.id === "pmtiles:protomaps-world-z8"), true);
    assert.equal(k0.selected.some((row) => row.id === "pmtiles:protomaps-world-z10"), false);
    const k1 = makePackPlan(packs, { ...open, tier: "K1" });
    assert.equal(k1.totals.selected_bytes, totals.K1);
    assert.equal(k1.selected.some((row) => row.id === "zim:wikipedia_en_all_nopic"), true);
    assert.equal(k1.selected.some((row) => row.id === "zim:wikipedia_en_all_mini"), false);
    assert.equal(k1.selected.some((row) => row.id === "zim:ifixit_en_all"), true);
    assert.equal(k1.selected.some((row) => row.id === "pmtiles:protomaps-world-z10"), true);
    assert.equal(k1.selected.some((row) => row.id === "pmtiles:protomaps-world-z8"), false);
    assert.equal(k1.selected.some((row) => row.id === "dataset:osmnames-100k"), false);
    assert.equal(k1.selected.some((row) => row.id === "dataset:osmnames-housenumbers"), true);
    const k2 = makePackPlan(packs, { ...open, tier: "K2" });
    assert.equal(k2.totals.selected_bytes, totals.K2);
    assert.equal(k2.selected.some((row) => row.id === "zim:wikipedia_en_all_maxi"), true);
    assert.equal(k2.selected.some((row) => row.id === "zim:wikipedia_en_all_nopic"), false);
    assert.equal(k2.selected.some((row) => row.id === "dataset:fineweb-edu-100bt"), true);
    assert.equal(k2.selected.some((row) => row.id === "dataset:fineweb-edu-10bt"), false);
    assert.equal(k2.selected.some((row) => row.id === "pmtiles:protomaps-planet"), true);
    assert.equal(k2.selected.some((row) => row.id === "pmtiles:protomaps-world-z10"), false);
    assert.equal(k2.selected.some((row) => row.id === "pmtiles:protomaps-world-z8"), false);
    const k3 = makePackPlan(packs, { ...open, tier: "K3" });
    assert.equal(k3.totals.selected_bytes, totals.K3);
    assert.equal(k3.selected.some((row) => row.id === "dump:gutenberg-main"), true);
    assert.equal(k3.selected.some((row) => row.id === "zim:gutenberg_en_all"), true);
    assert.equal(k3.selected.some((row) => row.id === "dataset:fineweb-edu-350bt"), true);
    assert.equal(k3.selected.some((row) => row.id === "dataset:fineweb-edu-100bt"), false);
    const withModels = makePackPlan(packs, { ...open, modelSelectedBytes: 1_806_660_000_000, modelPlan: "saved" });
    assert.equal(withModels.totals.selected_bytes, k0.totals.selected_bytes);
    assert.equal(withModels.totals.combined_bytes, 1_806_660_000_000 + k0.totals.selected_bytes);
    assert.equal(withModels.totals.free_bytes, EIGHT_TB - withModels.totals.combined_bytes);
    assert.ok(withModels.totals.free_bytes > 0);
    const full = makePackPlan(packs, { tier: "K3", budgetBytes: EIGHT_TB, modelSelectedBytes: 1_806_660_000_000 });
    assert.equal(full.deferred.length, 0);
    assert.ok(full.totals.combined_bytes < EIGHT_TB);
  });
});

describe("pack queue", () => {
  it("queues http, rsync, and dataset jobs under knowledge/ and stays inside a Windows root", async () => {
    const packs = await loadBundledPacks();
    const root = await mkdtemp(path.join(tmpdir(), "ia-pack-q-"));
    const queue = emptyQueue();
    const ifixit = packs.items.find((item) => item.id === "zim:ifixit_en_all")!;
    const httpJobs = addPackJobs(queue, root, ifixit, "2026-12-14T00:00:00.000Z");
    assert.equal(httpJobs.length, 1);
    const http = httpJobs[0]!;
    assert.equal(http.kind, "http");
    assert.equal(http.catalog_id, null);
    assert.equal(http.pack_id, "zim:ifixit_en_all");
    assert.equal(http.target.includes(":"), false);
    assert.equal(http.target.includes("\\"), false);
    assert.match(http.target, /^knowledge\/zim\/ifixit_en_all\/ifixit_en_all_2026-12\.zim$/);
    assert.match(http.commands[0] ?? "", /curl/);
    assert.match(http.commands[0] ?? "", /--continue-at/);
    assert.match(http.commands[1] ?? "", /sha256/);
    assert.equal(
      armoryRelative("D:/IntelligenceArmory", `D:/IntelligenceArmory/${http.target}`, true),
      http.target,
    );
    const mirror = packs.items.find((item) => item.id === "dump:gutenberg-main")!;
    const rsyncJobs = addPackJobs(queue, root, mirror, "2026-12-14T00:00:00.000Z");
    assert.equal(rsyncJobs[0]?.kind, "rsync");
    assert.match(rsyncJobs[0]?.target ?? "", /^knowledge\/dump\/gutenberg-main$/);
    assert.deepEqual(rsyncJobs[0]?.argv[0]?.slice(0, 6), ["rsync", "-avHS", "--timeout", "600", "--partial", "gutenberg.pglaf.org::gutenberg"]);
    assert.match(rsyncPlatformError("win32") ?? "", /WSL/);
    assert.equal(rsyncPlatformError("linux"), null);
    const win = preflight(root, { ...rsyncJobs[0]!, target: rsyncJobs[0]!.target }, { freeBytes: null, reserveBytes: 0, hfToken: false });
    if (process.platform === "win32") assert.match(win.join(" "), /WSL/);
    else assert.equal(win.some((line) => line.includes("WSL")), false);
    const fineweb = packs.items.find((item) => item.id === "dataset:fineweb-edu-10bt")!;
    const hf = addPackJobs(queue, root, fineweb, "2026-12-14T00:00:00.000Z");
    assert.equal(hf[0]?.kind, "hf");
    assert.equal(hf[0]?.argv[0]?.includes("--repo-type"), true);
    assert.equal(hf[0]?.argv[0]?.includes("dataset"), true);
    assert.match(hf[0]?.target ?? "", /^knowledge\/dataset\/fineweb-edu-10bt$/);
    const again = addPackJobs(queue, root, ifixit, "2026-12-14T00:00:00.000Z");
    assert.equal(again.length, 0);
  });

  it("checks a published sha256 or md5 before recording the manifest", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-pack-sum-"));
    await initArmory(root);
    const body = Buffer.from("pack-bytes");
    const sha256 = createHash("sha256").update(body).digest("hex");
    const md5 = createHash("md5").update(body).digest("hex");
    const packs = await loadBundledPacks();
    const queue = emptyQueue();
    const repair = addPackJobs(queue, root, packs.items.find((item) => item.id === "zim:ifixit_en_all")!)[0]!;
    const docs = addPackJobs(queue, root, packs.items.find((item) => item.id === "doc-bundle:python-3.15-html")!)[0]!;
    const medicine = addPackJobs(queue, root, packs.items.find((item) => item.id === "zim:medlineplus")!)[0]!;
    repair.sha256_url = "https://example.test/repair.sha256";
    repair.md5_url = undefined;
    medicine.sha256_url = undefined;
    medicine.md5_url = "https://example.test/med.md5";
    assert.equal(docs.sha256_url, undefined);
    let fetched = 0;
    const runner: Runner = {
      download: async (_url, dest) => {
        await writeFile(dest, body);
        return { bytes: body.length, sha256, resumed: false };
      },
      fetchText: async (url) => {
        fetched += 1;
        if (url.endsWith(".md5")) return `${md5}  file.zim\n`;
        return `${"ab".repeat(32)}  file.zim\n`;
      },
      spawn: async () => 0,
    };
    const failed = await startQueue({
      root,
      queue: { schema: "ia.queue/1", concurrency: 1, jobs: [repair] },
      reserveBytes: 0,
      hfToken: true,
      freeBytes: EIGHT_TB,
      runner,
    });
    assert.deepEqual(failed.failed, [repair.id]);
    assert.match(repair.error ?? "", /checksum mismatch/);
    const sumsAfterFail = parseManifest(await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8"));
    assert.equal(sumsAfterFail.some((row) => row.path === repair.target), false);

    runner.fetchText = async (url) => {
      fetched += 1;
      if (url.endsWith(".md5")) return `MD5 (file) = ${md5}\n`;
      return `${sha256}  file.zim\n`;
    };
    const ok = await startQueue({
      root,
      queue: { schema: "ia.queue/1", concurrency: 1, jobs: [docs, medicine] },
      reserveBytes: 0,
      hfToken: true,
      freeBytes: EIGHT_TB,
      runner,
    });
    assert.deepEqual(ok.failed, []);
    assert.equal(docs.state, "done");
    assert.equal(medicine.state, "done");
    const sums = parseManifest(await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8"));
    assert.equal(sums.some((row) => row.path === docs.target), true);
    assert.equal(sums.some((row) => row.path === medicine.target), true);
    assert.ok(fetched >= 2);
    assert.equal(publishedChecksumHex(`${sha256}  name.zim\n`), sha256);
    assert.equal(publishedChecksumHex(`MD5 (file) = ${md5}\n`), md5);
  });

  it("lists packs and a tier plan over the API", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-pack-api-"));
    await initArmory(root);
    const listed = await handleApi(root, "GET", "/api/packs", new URLSearchParams(), {});
    assert.equal(listed.status, 200);
    const body = listed.body as { schema: string; items: Array<{ id: string }> };
    assert.equal(body.schema, "ia.packs/1");
    assert.equal(body.items.some((item) => item.id === "zim:ready_gov"), true);
    const plan = await handleApi(root, "GET", "/api/packs/plan", new URLSearchParams("tier=K0"), {});
    assert.equal(plan.status, 200);
    const planned = plan.body as { schema: string; tier: string; totals: { selected_bytes: number }; model_plan: string };
    assert.equal(planned.schema, "ia.packs.plan/1");
    assert.equal(planned.tier, "K0");
    assert.equal(planned.totals.selected_bytes, mapTierTotals(await loadBundledPacks()).K0);
    assert.equal(planned.model_plan, "computed");
    const model = await modelSelectionBytes(root);
    assert.equal(model.source, "computed");
    const knowledge = await readdir(path.join(root, "knowledge"));
    assert.equal(knowledge.includes("zim"), true);
    assert.equal(knowledge.includes("dump"), true);
  });
});

describe("planner knowledge selection", () => {
  it("fits an explicit list and drops a pack replaced by another chosen pack", () => {
    const items = [
      tiny({ id: "zim:mini", tier: "K0", bytes: 10, supersedes: null }),
      tiny({ id: "zim:nopic", tier: "K1", bytes: 20, supersedes: "zim:mini" }),
      tiny({ id: "zim:water", tier: "K0", bytes: 1 }),
    ];
    const packs = { schema: "ia.packs/1" as const, version: "test", items };
    const tier = makePackPlan(packs, { tier: "K0", budgetBytes: 100, modelSelectedBytes: 0, now: "2026-12-14T00:00:00.000Z" });
    assert.equal(tier.selected.find((row) => row.id === "zim:mini")?.reason, "included in K0");
    const chosen = selectPacks(packs, {
      ids: ["zim:mini", "zim:nopic", "zim:water", "zim:water"],
      budgetBytes: 100,
      modelSelectedBytes: 0,
      now: "2026-12-14T00:00:00.000Z",
    });
    assert.deepEqual(chosen.selected.map((row) => row.id), ["zim:nopic", "zim:water"]);
    assert.equal(chosen.replaced.some((row) => row.id === "zim:mini" && row.by === "zim:nopic"), true);
    assert.equal(chosen.selected[0]?.reason, "chosen individually");
    const tight = selectPacks(packs, { ids: ["zim:nopic", "zim:water"], budgetBytes: 15, modelSelectedBytes: 0, now: "2026-12-14T00:00:00.000Z" });
    assert.deepEqual(tight.selected.map((row) => row.id), ["zim:water"]);
    assert.equal(tight.deferred.some((row) => row.id === "zim:nopic"), true);
    assert.throws(() => selectPacks(packs, { ids: ["zim:missing"], budgetBytes: 10, modelSelectedBytes: 0 }), /Unknown pack id/);
  });

  it("shows K3 plus the practical model plan on an 8 TB budget, then queues and lists a pack", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-pack-ui-"));
    await initArmory(root);
    const model = await handleApi(root, "POST", "/api/plan", new URLSearchParams(), {
      preset: "128gb",
      masters: "keep",
      sort: "default",
      budget: "8tb",
    });
    assert.equal(model.status, 200);
    const modelBody = model.body as { totals: { selected_bytes: number }; budget_bytes: number };
    assert.equal(modelBody.totals.selected_bytes, 1_806_660_000_000);
    assert.equal(modelBody.budget_bytes, EIGHT_TB);

    const plan = await handleApi(root, "GET", "/api/packs/plan", new URLSearchParams("tier=K3&budget=8tb"), {});
    assert.equal(plan.status, 200);
    const body = plan.body as {
      selection: string;
      tier: string;
      deferred: unknown[];
      model_selected_bytes: number;
      totals: { selected_bytes: number; combined_bytes: number; free_bytes: number };
      tier_totals: Record<string, number>;
      space: { fits: boolean | null; reserve_bytes: number };
    };
    assert.equal(body.selection, "tier");
    assert.equal(body.tier, "K3");
    assert.equal(body.deferred.length, 0);
    assert.equal(body.model_selected_bytes, 1_806_660_000_000);
    const tiers = mapTierTotals(await loadBundledPacks());
    assert.equal(body.totals.selected_bytes, tiers.K3);
    assert.equal(body.totals.combined_bytes, 1_806_660_000_000 + tiers.K3);
    assert.equal(body.totals.free_bytes, EIGHT_TB - body.totals.combined_bytes);
    assert.ok(body.totals.free_bytes > 0);
    assert.equal(body.tier_totals.K0, tiers.K0);
    assert.equal(body.tier_totals.K1, tiers.K1);
    assert.equal(body.tier_totals.K2, tiers.K2);
    assert.equal(body.tier_totals.K3, tiers.K3);
    assert.equal(body.space.reserve_bytes, 10_000_000_000);

    const custom = await handleApi(root, "POST", "/api/packs/plan", new URLSearchParams(), {
      ids: ["zim:ifixit_en_all"],
      budget: "8tb",
    });
    assert.equal(custom.status, 200);
    const customBody = custom.body as { selection: string; selected: Array<{ id: string }> };
    assert.equal(customBody.selection, "ids");
    assert.deepEqual(customBody.selected.map((row) => row.id), ["zim:ifixit_en_all"]);

    const configPath = path.join(root, "armory.json");
    const config = JSON.parse(await readFile(configPath, "utf8")) as { budget: { reserve_bytes: number } };
    config.budget.reserve_bytes = 9_000_000_000_000_000;
    await writeFile(configPath, JSON.stringify(config));
    const blocked = await handleApi(root, "POST", "/api/packs/queue", new URLSearchParams(), { tier: "K0" });
    assert.equal(blocked.status, 409);
    assert.match((blocked.body as { error: string }).error, /Not enough free space/);
    const untouched = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as { jobs: unknown[] };
    assert.equal(untouched.jobs.length, 0);

    config.budget.reserve_bytes = 0;
    await writeFile(configPath, JSON.stringify(config));
    await writeFile(path.join(root, "packs.local.json"), JSON.stringify({
      schema: "ia.packs.local/1",
      hidden: [],
      overrides: { "zim:ifixit_en_all": { bytes: 4 } },
      items: [],
    }));

    const preview = await handleApi(root, "POST", "/api/packs/queue", new URLSearchParams(), {
      ids: ["zim:ifixit_en_all"],
      dry_run: true,
    });
    assert.equal(preview.status, 200);
    const previewBody = preview.body as { added: number; dry_run: boolean; jobs: Array<{ pack_id: string; commands: string[] }> };
    assert.equal(previewBody.dry_run, true);
    assert.equal(previewBody.added, 1);
    assert.equal(previewBody.jobs[0]?.pack_id, "zim:ifixit_en_all");
    assert.match(previewBody.jobs[0]?.commands[0] ?? "", /curl/);
    assert.equal((JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as { jobs: unknown[] }).jobs.length, 0);

    const queued = await handleApi(root, "POST", "/api/packs/queue", new URLSearchParams(), { ids: ["zim:ifixit_en_all"] });
    assert.equal(queued.status, 200);
    assert.equal((queued.body as { added: number }).added, 1);
    const written = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as { jobs: Array<{ pack_id: string; target: string }> };
    assert.equal(written.jobs[0]?.pack_id, "zim:ifixit_en_all");
    assert.match(written.jobs[0]?.target ?? "", /^knowledge\/zim\/ifixit_en_all\/ifixit_en_all_2026-12\.zim$/);

    const heldQueued = await handleApi(root, "GET", "/api/packs/held", new URLSearchParams(), {});
    const queuedItem = (heldQueued.body as { items: Array<{ id: string; status: string; license: { id: string; review: boolean }; bytes_on_disk: number }> }).items.find((item) => item.id === "zim:ifixit_en_all");
    assert.equal(queuedItem?.status, "queued");
    assert.equal(queuedItem?.license.id, "cc-by-nc-sa-3.0");
    assert.equal(queuedItem?.license.review, false);
    assert.equal(queuedItem?.bytes_on_disk, 0);

    const dest = path.join(root, written.jobs[0]?.target ?? "");
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, "ab");
    const partial = await handleApi(root, "GET", "/api/packs/held", new URLSearchParams(), {});
    const partialItem = (partial.body as { items: Array<{ id: string; status: string; bytes_on_disk: number }> }).items.find((item) => item.id === "zim:ifixit_en_all");
    assert.equal(partialItem?.status, "partial");
    assert.equal(partialItem?.bytes_on_disk, 2);

    await writeFile(dest, "abcd");
    const present = await handleApi(root, "GET", "/api/packs/held", new URLSearchParams(), {});
    const presentBody = present.body as { items: Array<{ id: string; status: string; bytes_on_disk: number }>; totals: { present: number; bytes_on_disk: number } };
    const presentItem = presentBody.items.find((item) => item.id === "zim:ifixit_en_all");
    assert.equal(presentItem?.status, "present");
    assert.equal(presentItem?.bytes_on_disk, 4);
    assert.equal((presentItem as { verify: unknown }).verify, null);
    assert.equal(presentBody.totals.present, 1);
    await writeFile(path.join(root, "logs", "verify-last.json"), JSON.stringify({
      packs: [{
        id: "zim:ifixit_en_all",
        kind: "zim",
        path: "knowledge/zim/ifixit_en_all",
        status: "verified",
        trust: "publisher",
        files: 1,
        bytes: 4,
        partial: 0,
        detail: "checksum matches",
      }],
    }));
    const reported = await handleApi(root, "GET", "/api/packs/held", new URLSearchParams(), {});
    const reportedItem = (reported.body as { items: Array<{ id: string; verify: { status: string; detail: string } | null }> }).items.find((item) => item.id === "zim:ifixit_en_all");
    assert.equal(reportedItem?.verify?.status, "verified");
    assert.equal(reportedItem?.verify?.detail, "checksum matches");

    const again = await handleApi(root, "POST", "/api/packs/queue", new URLSearchParams(), { ids: ["zim:ifixit_en_all"] });
    assert.equal((again.body as { added: number; skipped: number }).added, 0);
    assert.equal((again.body as { skipped: number }).skipped, 1);
    assert.equal((await handleApi(root, "POST", "/api/packs/queue", new URLSearchParams(), {})).status, 400);
  });
});
