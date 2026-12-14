import assert from "node:assert/strict";
import { createHash, createPrivateKey } from "node:crypto";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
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
  parsePacks,
  pickLatestName,
  rsyncPlatformError,
  snapshotToken,
  syncPacks,
} from "../src/packs.js";
import { armoryRelative } from "../src/paths.js";
import { parseManifest } from "../src/verify.js";
import type { PackItem, PackTier } from "../src/types.js";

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
    assert.equal(packs.version, "2026-12-14");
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
    assert.equal(k0.totals.selected_bytes, 35_591_417_338);
    assert.ok(k0.totals.selected_bytes < 64_000_000_000);
    assert.equal(k0.deferred.length, 0);
    for (const id of SURVIVAL) assert.equal(k0.selected.some((row) => row.id === id), true, id);
    assert.equal(k0.selected.some((row) => row.id === "zim:stackoverflow"), false);
    const k1 = makePackPlan(packs, { ...open, tier: "K1" });
    assert.equal(k1.totals.selected_bytes, 447_038_243_792);
    assert.equal(k1.selected.some((row) => row.id === "zim:wikipedia_en_all_nopic"), true);
    assert.equal(k1.selected.some((row) => row.id === "zim:wikipedia_en_all_mini"), false);
    assert.equal(k1.selected.some((row) => row.id === "zim:ifixit_en_all"), true);
    const k2 = makePackPlan(packs, { ...open, tier: "K2" });
    assert.equal(k2.totals.selected_bytes, 1_619_126_097_751);
    assert.equal(k2.selected.some((row) => row.id === "zim:wikipedia_en_all_maxi"), true);
    assert.equal(k2.selected.some((row) => row.id === "zim:wikipedia_en_all_nopic"), false);
    assert.equal(k2.selected.some((row) => row.id === "dataset:fineweb-edu-100bt"), true);
    assert.equal(k2.selected.some((row) => row.id === "dataset:fineweb-edu-10bt"), false);
    const k3 = makePackPlan(packs, { ...open, tier: "K3" });
    assert.equal(k3.totals.selected_bytes, 4_411_455_829_929);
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
      armoryRelative("S:/IntelligenceArmory", `S:/IntelligenceArmory/${http.target}`, true),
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
    assert.equal(planned.totals.selected_bytes, 35_591_417_338);
    assert.equal(planned.model_plan, "computed");
    const model = await modelSelectionBytes(root);
    assert.equal(model.source, "computed");
    const knowledge = await readdir(path.join(root, "knowledge"));
    assert.equal(knowledge.includes("zim"), true);
    assert.equal(knowledge.includes("dump"), true);
  });
});
