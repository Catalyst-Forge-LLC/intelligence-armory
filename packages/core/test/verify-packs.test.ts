import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { handleApi } from "../src/api.js";
import { initArmory } from "../src/armory.js";
import { callMcpTool } from "../src/mcp.js";
import { addPackJobs, loadBundledPacks } from "../src/packs.js";
import { emptyQueue, startQueue, type Runner } from "../src/queue.js";
import type { PackVerify, VerifyReport } from "../src/types.js";
import {
  appendManifest,
  parseManifest,
  parseVerifyOptions,
  recordBaseline,
  recordPackDownload,
  sampleIncludes,
  verifyArmory,
} from "../src/verify.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

async function armory(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "ia-pack-verify-"));
}

async function put(root: string, rel: string, body: string): Promise<string> {
  const abs = path.join(root, ...rel.split("/"));
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, body);
  return abs;
}

function pack(report: VerifyReport, id: string): PackVerify {
  const row = report.packs.find((item) => item.id === id);
  assert.ok(row, `missing pack row ${id}`);
  return row;
}

describe("verify options", () => {
  it("rejects an unknown scope and combining quick with sample", () => {
    assert.equal(parseVerifyOptions({}).mode, "full");
    assert.equal(parseVerifyOptions({ quick: true }).mode, "quick");
    assert.deepEqual(parseVerifyOptions({ scope: "knowledge, weights" }).scope, ["knowledge", "weights"]);
    assert.throws(() => parseVerifyOptions({ scope: "models" }), /unknown verify scope/);
    assert.throws(() => parseVerifyOptions({ quick: true, sample: true }), /either quick or sample/);
  });

  it("picks the same large files every time and always hashes small ones", () => {
    const large = "knowledge/dump/gutenberg-main/etext/a.txt";
    assert.equal(sampleIncludes(large, 2_000_000), sampleIncludes(large, 2_000_000));
    assert.equal(sampleIncludes(large, 100), true);
    let hashed = "";
    let skipped = "";
    for (let i = 0; i < 256 && (!hashed || !skipped); i += 1) {
      const rel = `weights/loose/sample-${i}.bin`;
      if (sampleIncludes(rel, 2_000_000, { minBytes: 0 })) hashed = rel;
      else skipped = rel;
    }
    assert.ok(hashed);
    assert.ok(skipped);
  });
});

describe("knowledge packs in the checksum manifest", () => {
  it("baselines packs with weights, and a re-hash catches same-size corruption", async () => {
    const root = await armory();
    try {
      await initArmory(root);
      const runtime = "runtimes/bin/llama.cpp/llama-cli.exe";
      const pm = "knowledge/pmtiles/protomaps-planet/20261214.pmtiles";
      const repair = "knowledge/zim/ifixit_en_all/ifixit_en_all_2026-12.zim";
      await put(root, runtime, "runtime");
      await put(root, pm, "pmap");
      await put(root, repair, "zim");
      const before = await verifyArmory(root, { now: "2026-12-16T00:00:00.000Z" });
      assert.equal(before.verdict, "not_baselined");
      assert.equal(before.ok, true);
      assert.equal(before.scope.includes("knowledge"), true);
      assert.equal(pack(before, "pmtiles:protomaps-planet").status, "unverified");
      assert.equal(pack(before, "zim:ifixit_en_all").status, "unverified");
      assert.equal(before.packs.some((row) => row.id === "zim:wikipedia_en_all_mini"), false);

      const baselined = await recordBaseline(root, { now: "2026-12-16T00:01:00.000Z" });
      assert.equal(baselined.verdict, "clean");
      assert.equal(baselined.passed, 3);
      assert.equal(pack(baselined, "pmtiles:protomaps-planet").status, "trust_on_first_download");
      assert.equal(pack(baselined, "pmtiles:protomaps-planet").trust, "first-download");
      assert.match(pack(baselined, "pmtiles:protomaps-planet").published_checksum ?? "", /^blake3:/);
      assert.match(pack(baselined, "pmtiles:protomaps-planet").detail, /not compared/);
      assert.equal(pack(baselined, "zim:ifixit_en_all").status, "verified");
      assert.equal(pack(baselined, "zim:ifixit_en_all").trust, "publisher");
      const text = await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8");
      assert.match(text, new RegExp(`# trust-on-first-download ${pm}`));
      assert.equal(text.includes("publisher-checked"), false);
      const rows = parseManifest(text);
      assert.equal(rows.find((row) => row.path === pm)?.sha256, sha("pmap"));
      assert.equal(rows.find((row) => row.path === runtime)?.sha256, sha("runtime"));

      await put(root, pm, "XXXX");
      const quick = await verifyArmory(root, { mode: "quick" });
      assert.equal(quick.verdict, "clean");
      assert.equal(quick.hashed, 0);
      assert.equal(quick.ok, true);
      assert.equal(pack(quick, "pmtiles:protomaps-planet").status, "trust_on_first_download");

      const full = await verifyArmory(root, { mode: "full" });
      assert.equal(full.verdict, "changed");
      assert.equal(full.ok, false);
      assert.equal(full.changed[0]?.path, pm);
      assert.equal(full.changed[0]?.actual_sha256, sha("XXXX"));
      assert.equal(pack(full, "pmtiles:protomaps-planet").status, "changed");

      await rm(path.join(root, ...repair.split("/")));
      const missing = await verifyArmory(root);
      assert.equal(missing.verdict, "changed");
      assert.equal(pack(missing, "zim:ifixit_en_all").status, "missing");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports a partial download and an incomplete multi-file pack without failing the armory", async () => {
    const root = await armory();
    try {
      await initArmory(root);
      await put(root, "knowledge/zim/ifixit_en_all/ifixit_en_all_2026-12.zim.partial", "half");
      const partial = await verifyArmory(root);
      assert.equal(partial.ok, true);
      assert.equal(partial.extra.length, 0);
      assert.equal(partial.packs.length, 1);
      assert.equal(pack(partial, "zim:ifixit_en_all").status, "partial");
      assert.equal(pack(partial, "zim:ifixit_en_all").partial, 1);
      assert.equal(pack(partial, "zim:ifixit_en_all").files, 0);

      await rm(root, { recursive: true, force: true });
      await initArmory(root);
      const packs = await loadBundledPacks();
      const devdocs = packs.items.find((item) => item.id === "zim:devdocs_en");
      assert.ok(devdocs?.source.files && devdocs.source.files.length > 1);
      await put(root, `knowledge/zim/devdocs_en/${devdocs.source.files[0]!.name}`, "one-doc");
      const incomplete = await verifyArmory(root);
      const row = pack(incomplete, "zim:devdocs_en");
      assert.equal(row.status, "partial");
      assert.match(row.detail, new RegExp(`1 of ${devdocs.source.files.length} files`));
      assert.equal(incomplete.ok, true);
      assert.equal(incomplete.packs.length, 1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("records a Gutenberg tree per file and skips cache and partial files in a dataset", async () => {
    const root = await armory();
    try {
      await initArmory(root);
      const book = "knowledge/dump/gutenberg-main/etext/Pride and Prejudice.txt";
      const other = "knowledge/dump/gutenberg-main/etext/2.txt";
      await put(root, book, "pride");
      await put(root, other, "two");
      await put(root, "knowledge/dump/gutenberg-main/etext/2.txt.partial", "cut");
      await put(root, "knowledge/dataset/fineweb-edu-10bt/sample/10BT/shard.parquet", "rows");
      await put(root, "knowledge/dataset/fineweb-edu-10bt/.cache/huggingface/blob", "cache");
      await recordPackDownload(root, "knowledge/dump/gutenberg-main");
      await recordPackDownload(root, "knowledge/dataset/fineweb-edu-10bt");
      await assert.rejects(recordPackDownload(root, "knowledge/dump/missing-pack"), /missing/);

      const text = await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8");
      const rows = parseManifest(text);
      assert.deepEqual(rows.map((row) => row.path).sort(), [book, other, "knowledge/dataset/fineweb-edu-10bt/sample/10BT/shard.parquet"].sort());
      assert.match(text, /# trust-on-first-download knowledge\/dump\/gutenberg-main\/etext\/Pride and Prejudice\.txt/);
      assert.equal(text.includes(".cache"), false);
      assert.equal(text.includes(".partial"), false);

      const clean = await verifyArmory(root);
      assert.equal(clean.verdict, "clean");
      assert.equal(pack(clean, "dump:gutenberg-main").status, "partial");
      assert.equal(pack(clean, "dump:gutenberg-main").files, 2);
      assert.equal(pack(clean, "dataset:fineweb-edu-10bt").status, "trust_on_first_download");
      assert.equal(clean.extra.some((issue) => issue.path.includes(".cache")), false);

      await rm(path.join(root, "knowledge/dump/gutenberg-main/etext/2.txt.partial"));
      await put(root, book, "prid");
      const changed = await verifyArmory(root);
      assert.equal(changed.verdict, "changed");
      assert.equal(changed.changed[0]?.path, book);
      assert.equal(pack(changed, "dump:gutenberg-main").status, "changed");
      const trusted = await verifyArmory(root, { mode: "quick" });
      assert.equal(trusted.verdict, "changed");
      assert.equal(pack(trusted, "dataset:fineweb-edu-10bt").status, "trust_on_first_download");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("size-checks in quick mode and hashes a stable sample", async () => {
    const root = await armory();
    try {
      await initArmory(root);
      let hashed = "";
      let skipped = "";
      for (let i = 0; i < 256 && (!hashed || !skipped); i += 1) {
        const rel = `weights/loose/sample-${i}.bin`;
        if (sampleIncludes(rel, 2_000_000, { minBytes: 0 })) hashed = rel;
        else skipped = rel;
      }
      await put(root, hashed, "aaaa");
      await put(root, skipped, "aaaa");
      await recordBaseline(root);
      await put(root, hashed, "bbbb");
      await put(root, skipped, "bbbb");
      const sample = await verifyArmory(root, { mode: "sample", sampleMinBytes: 0 });
      assert.equal(sample.mode, "sample");
      assert.equal(sample.hashed, 1);
      assert.equal(sample.verdict, "changed");
      assert.deepEqual(sample.changed.map((issue) => issue.path), [hashed]);
      assert.equal(sample.passed, 1);
      const quick = await verifyArmory(root, { mode: "quick" });
      assert.equal(quick.verdict, "clean");
      assert.equal(quick.hashed, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("limits a baseline to one tree and still checks the manifest rows it keeps", async () => {
    const root = await armory();
    try {
      await initArmory(root);
      const runtime = "runtimes/bin/keep.bin";
      const pm = "knowledge/pmtiles/protomaps-planet/20261214.pmtiles";
      await put(root, runtime, "keep");
      await put(root, pm, "pmap");
      await recordBaseline(root);
      await put(root, "knowledge/pmtiles/protomaps-planet/extra.pmtiles", "more");
      await recordBaseline(root, { scope: ["knowledge"] });
      const text = await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8");
      const rows = parseManifest(text);
      assert.equal(rows.some((row) => row.path === runtime && row.sha256 === sha("keep")), true);
      assert.equal(rows.some((row) => row.path.endsWith("extra.pmtiles")), true);

      await put(root, "weights/loose/new.bin", "new");
      const knowledgeOnly = await verifyArmory(root, { scope: ["knowledge"] });
      assert.equal(knowledgeOnly.packs.length > 0, true);
      assert.equal(knowledgeOnly.extra.some((issue) => issue.path.startsWith("weights/")), false);
      assert.equal(knowledgeOnly.extra.some((issue) => issue.path.startsWith("runtimes/")), false);
      const weightsOnly = await verifyArmory(root, { scope: ["weights"] });
      assert.equal(weightsOnly.packs.length, 0);
      assert.equal(weightsOnly.extra.some((issue) => issue.path.startsWith("knowledge/")), false);
      assert.equal(weightsOnly.missing.some((issue) => issue.path === runtime), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("verifies an imported pack and a kiwix-tools binary from the same manifest", async () => {
    const root = await armory();
    try {
      await initArmory(root);
      const pm = "knowledge/pmtiles/protomaps-planet/20261214.pmtiles";
      const bin = "runtimes/bin/kiwix-tools/kiwix-serve";
      const pmAbs = await put(root, pm, "pmap");
      await put(root, bin, "kiwix-serve!!");
      await appendManifest(root, [{ absolute: pmAbs }]);
      const imported = await verifyArmory(root);
      assert.equal(pack(imported, "pmtiles:protomaps-planet").status, "trust_on_first_download");
      assert.equal(imported.extra.some((issue) => issue.path === bin), true);
      const baselined = await recordBaseline(root);
      assert.equal(baselined.verdict, "clean");
      const rows = parseManifest(await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8"));
      assert.equal(rows.find((row) => row.path === pm)?.sha256, sha("pmap"));
      assert.equal(rows.find((row) => row.path === bin)?.sha256, sha("kiwix-serve!!"));
      await put(root, bin, "kiwix-tamper!");
      const changed = await verifyArmory(root);
      assert.equal(changed.verdict, "changed");
      assert.equal(changed.changed[0]?.path, bin);
      assert.equal(changed.changed[0]?.actual_sha256, sha("kiwix-tamper!"));
      assert.equal(pack(changed, "pmtiles:protomaps-planet").status, "trust_on_first_download");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not mark a loose weight download as a pack trust line", async () => {
    const root = await armory();
    try {
      await initArmory(root);
      const rel = "weights/loose/blob.bin";
      const abs = await put(root, rel, "weight");
      await appendManifest(root, [{ absolute: abs }]);
      const text = await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8");
      assert.equal(text.includes("#"), false);
      assert.equal(parseManifest(text)[0]?.path, rel);
      const report = await verifyArmory(root);
      assert.equal(report.verdict, "clean");
      assert.equal(report.packs.length, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("pack downloads record checksums", () => {
  it("trusts Protomaps on download and writes one row per dataset file", async () => {
    const root = await armory();
    try {
      await initArmory(root);
      const packs = await loadBundledPacks();
      const queue = emptyQueue();
      const proto = addPackJobs(queue, root, packs.items.find((item) => item.id === "pmtiles:protomaps-planet")!)[0]!;
      const repair = addPackJobs(queue, root, packs.items.find((item) => item.id === "zim:ifixit_en_all")!)[0]!;
      const fine = addPackJobs(queue, root, packs.items.find((item) => item.id === "dataset:fineweb-edu-10bt")!)[0]!;
      for (const job of [proto, repair, fine]) job.bytes_expected = 8;
      const protoBody = "pmap";
      const zimBody = "zim-bytes";
      const zimSha = sha(zimBody);
      const runner: Runner = {
        download: async (url, dest) => {
          const body = url.includes("protomaps") ? protoBody : zimBody;
          await mkdir(path.dirname(dest), { recursive: true });
          await writeFile(dest, body);
          return { bytes: Buffer.byteLength(body), sha256: sha(body), resumed: false };
        },
        fetchText: async () => `${zimSha}  ifixit.zim\n`,
        spawn: async () => {
          const dir = path.join(root, ...fine.target.split("/"));
          await mkdir(path.join(dir, "sample", "10BT"), { recursive: true });
          await mkdir(path.join(dir, ".cache", "huggingface"), { recursive: true });
          await writeFile(path.join(dir, "sample", "10BT", "shard.parquet"), "rows");
          await writeFile(path.join(dir, ".cache", "huggingface", "blob"), "cache");
          await writeFile(path.join(dir, "sample", "10BT", "shard.parquet.incomplete"), "cut");
          return 0;
        },
      };
      const result = await startQueue({
        root,
        queue,
        reserveBytes: 0,
        hfToken: true,
        freeBytes: null,
        concurrency: 1,
        runner,
      });
      assert.deepEqual(result.failed, []);
      const text = await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8");
      assert.match(text, /# trust-on-first-download knowledge\/pmtiles\/protomaps-planet\//);
      assert.match(text, /# publisher-checked knowledge\/zim\/ifixit_en_all\//);
      assert.match(text, /# trust-on-first-download knowledge\/dataset\/fineweb-edu-10bt\/sample\/10BT\/shard\.parquet/);
      assert.equal(text.includes(".cache"), false);
      assert.equal(text.includes(".incomplete"), false);
      const report = await verifyArmory(root);
      assert.equal(report.ok, true);
      assert.equal(report.verdict, "clean");
      assert.equal(pack(report, "pmtiles:protomaps-planet").status, "trust_on_first_download");
      assert.equal(pack(report, "zim:ifixit_en_all").status, "verified");
      const dataset = pack(report, "dataset:fineweb-edu-10bt");
      assert.equal(dataset.status, "partial");
      assert.equal(dataset.trust, "first-download");
      assert.equal(dataset.files, 1);
      assert.equal(dataset.partial, 1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("verify API and MCP include pack rows", () => {
  it("returns pack status from ia_verify and from POST /api/verify", async () => {
    const root = await armory();
    try {
      await initArmory(root);
      await put(root, "knowledge/pmtiles/protomaps-planet/20261214.pmtiles", "pmap");
      const denied = await handleApi(root, "POST", "/api/verify", new URLSearchParams(), { quick: true, sample: true });
      assert.equal(denied.status, 400);
      const recorded = await handleApi(root, "POST", "/api/verify/baseline", new URLSearchParams(), { confirm: true });
      assert.equal(recorded.status, 200);
      const body = recorded.body as VerifyReport;
      assert.equal(pack(body, "pmtiles:protomaps-planet").status, "trust_on_first_download");
      const mcp = await callMcpTool(root, "ia_verify", { quick: true });
      assert.equal(mcp.isError, undefined);
      const quick = JSON.parse(mcp.content[0]?.text ?? "{}") as VerifyReport;
      assert.equal(quick.mode, "quick");
      assert.equal(pack(quick, "pmtiles:protomaps-planet").status, "trust_on_first_download");
      const both = await callMcpTool(root, "ia_verify", { quick: true, sample: true });
      assert.equal(both.isError, true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
