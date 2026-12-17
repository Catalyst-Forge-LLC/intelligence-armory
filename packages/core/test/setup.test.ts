import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { checkFile, importPackFiles, parseChecksumLines } from "../src/adopt.js";
import { initArmory } from "../src/armory.js";
import { hardwareFromProbe, presetForMemory } from "../src/hardware.js";
import { commitSetup, suggestSetup } from "../src/setup.js";
import { parseManifest, verifyArmory } from "../src/verify.js";
import type { HardwareReport, PackItem, PacksFile } from "../src/types.js";

const GB = 1_000_000_000;

function hardware(ramBytes: number): HardwareReport {
  return hardwareFromProbe({ platform: "linux", arch: "x64", cpuCount: 4, ramBytes, gpus: [] });
}

function pack(partial: Pick<PackItem, "id" | "kind" | "bytes" | "source"> & { estimated?: boolean; name?: string }): PackItem {
  return {
    id: partial.id,
    kind: partial.kind,
    name: partial.name ?? partial.id,
    tier: "K0",
    use: ["reference"],
    source: partial.source,
    bytes: partial.bytes,
    bytes_estimated: partial.estimated ?? false,
    snapshot: null,
    supersedes: null,
    license: { id: "mit", review: false },
    provenance: { publisher: "test", source_url: "https://example.test/", resolution: "pinned" },
    serves: [],
    checked: "2026-12-16",
  };
}

function packsFile(items: PackItem[]): PacksFile {
  return { schema: "ia.packs/1", version: "test", items };
}

describe("hardware preset", () => {
  it("picks the largest preset at or under installed memory", () => {
    assert.equal(presetForMemory(12 * GB - 1).preset, "12gb");
    assert.equal(presetForMemory(12 * GB - 1).below_smallest, true);
    assert.equal(presetForMemory(12 * GB).preset, "12gb");
    assert.equal(presetForMemory(24 * GB).preset, "24gb");
    assert.equal(presetForMemory(64 * GB).preset, "64gb");
    assert.equal(presetForMemory(128 * GB).preset, "128gb");
    assert.equal(presetForMemory(24 * GB - 1).preset, "12gb");
  });

  it("uses dedicated GPU memory when it is not the same as RAM", () => {
    const discrete = hardwareFromProbe({
      platform: "linux",
      arch: "x64",
      cpuCount: 8,
      ramBytes: 128 * GB,
      gpus: [{ name: "Test GPU", vramBytes: 24 * GB }],
    });
    assert.equal(discrete.preset, "24gb");
    assert.equal(discrete.memory_source, "vram");
    const unified = hardwareFromProbe({
      platform: "darwin",
      arch: "arm64",
      cpuCount: 8,
      ramBytes: 64 * GB,
      gpus: [{ name: "Integrated", vramBytes: 64 * GB }],
    });
    assert.equal(unified.preset, "64gb");
    assert.equal(unified.memory_source, "ram");
  });
});

describe("ia setup", () => {
  it("suggests the highest tier that fits and refuses to queue a tier that does not", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-setup-"));
    try {
      await initArmory(root);
      const machine = hardware(64 * GB);
      const open = await suggestSetup({
        root,
        hardware: machine,
        preset: "12gb",
        masters: "drop",
        budgetBytes: 8_000 * GB,
        freeBytes: 8_000 * GB,
      });
      assert.equal(open.schema, "ia.setup/1");
      assert.equal(open.preset, "12gb");
      const fitting = open.tiers.filter((tier) => tier.fits);
      assert.ok(fitting.length > 0);
      assert.equal(open.recommended_tier, fitting.at(-1)?.tier);
      assert.equal(open.fits, true);
      assert.equal(open.tier, open.recommended_tier);

      const tight = await suggestSetup({
        root,
        hardware: machine,
        preset: "12gb",
        tier: "K0",
        masters: "drop",
        budgetBytes: 8_000 * GB,
        freeBytes: 1000,
      });
      assert.equal(tight.fits, false);
      assert.match(tight.why, /K0 does not fit/);
      assert.match(tight.why, /1.00 KB free/);

      const refused = await commitSetup({
        root,
        hardware: machine,
        preset: "12gb",
        tier: "K0",
        masters: "drop",
        budgetBytes: 1000,
        freeBytes: 1000,
      });
      assert.ok(refused.refused);
      const queue = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as { jobs: unknown[] };
      assert.equal(queue.jobs.length, 0);
      const plan = JSON.parse(await readFile(path.join(root, "plan.json"), "utf8")) as { selected: unknown[] };
      assert.equal(plan.selected.length, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("queues the model plan and the knowledge tier without downloading", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-setup-queue-"));
    try {
      await initArmory(root);
      const result = await commitSetup({
        root,
        hardware: hardware(16 * GB),
        preset: "12gb",
        tier: "K0",
        masters: "drop",
        budgetBytes: 8_000 * GB,
        freeBytes: 8_000 * GB,
      });
      assert.equal(result.refused, null);
      assert.equal(result.suggestion.fits, true);
      assert.equal(result.suggestion.tier, "K0");
      assert.ok(result.queued);
      assert.ok((result.queued?.packs ?? 0) > 0);
      const queue = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as { jobs: Array<{ target: string; state: string }> };
      assert.ok(queue.jobs.some((job) => job.target.startsWith("knowledge/") && job.state === "queued"));
      const plan = JSON.parse(await readFile(path.join(root, "plan.json"), "utf8")) as { preset: string; selected: unknown[] };
      assert.equal(plan.preset, "12gb");
      assert.ok(plan.selected.length > 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("ia packs import and ia check", () => {
  it("adopts a matching file, rejects a bad checksum, and tells you what the file is", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-import-"));
    const incoming = await mkdtemp(path.join(tmpdir(), "ia-incoming-"));
    try {
      await initArmory(root);
      const body = Buffer.from("hello");
      const sha = createHash("sha256").update(body).digest("hex");
      await writeFile(path.join(root, "packs.json"), JSON.stringify(packsFile([
        pack({
          id: "zim:water",
          kind: "zim",
          bytes: body.length,
          source: { type: "http", url: "https://example.test/water.zim", sha256_url: "https://example.test/water.zim.sha256" },
        }),
        pack({
          id: "zim:guide",
          kind: "zim",
          bytes: 4,
          source: { type: "http", url: "https://example.test/guide.zim" },
        }),
        pack({
          id: "dataset:notes",
          kind: "dataset",
          bytes: 11,
          estimated: true,
          source: { type: "hf", repo: "example/notes", revision: "main" },
        }),
      ])));

      const good = path.join(incoming, "water.zim");
      const bad = path.join(incoming, "guide.zim");
      const stranger = path.join(incoming, "unmatched-library.zip");
      const notes = path.join(incoming, "knowledge", "dataset", "notes", "train.bin");
      await writeFile(good, body);
      await writeFile(`${good}.sha256`, `${sha}  water.zim\n`);
      await writeFile(bad, "bad!");
      await writeFile(`${bad}.sha256`, `${"a".repeat(64)}  guide.zim\n`);
      await writeFile(stranger, "not a zim");
      await mkdir(path.dirname(notes), { recursive: true });
      await writeFile(notes, "train-bytes");

      const report = await importPackFiles(root, incoming);
      assert.equal(report.imported.length, 2);
      const water = report.imported.find((item) => item.pack_id === "zim:water");
      const dataset = report.imported.find((item) => item.pack_id === "dataset:notes");
      assert.ok(water);
      assert.equal(water?.match, "name+size+checksum");
      assert.equal(water?.sha256, sha);
      assert.equal(water?.copied, true);
      assert.equal(water?.path, "knowledge/zim/water/water.zim");
      assert.equal(await readFile(path.join(root, water?.path ?? ""), "utf8"), "hello");
      assert.equal(await readFile(good, "utf8"), "hello");
      assert.ok(dataset);
      assert.equal(dataset?.match, "layout");
      assert.equal(dataset?.path, "knowledge/dataset/notes/train.bin");
      assert.equal(report.rejected.length, 1);
      assert.match(report.rejected[0]?.reason ?? "", /checksum mismatch/);
      assert.equal(await readFile(bad, "utf8"), "bad!");
      await assert.rejects(readFile(path.join(root, "knowledge", "zim", "guide", "guide.zim")));
      assert.equal(report.unmatched.length, 1);
      assert.match(report.unmatched[0]?.source ?? "", /unmatched-library\.zip/);

      const manifestText = await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8");
      assert.match(manifestText, /# publisher-checked knowledge\/zim\/water\/water\.zim/);
      assert.match(manifestText, /# trust-on-first-download knowledge\/dataset\/notes\/train\.bin/);
      const manifest = parseManifest(manifestText);
      assert.equal(manifest.find((row) => row.path === "knowledge/zim/water/water.zim")?.sha256, sha);
      const verified = await verifyArmory(root, { scope: ["knowledge"] });
      assert.equal(verified.ok, true);
      assert.equal(verified.verdict, "clean");
      assert.equal(verified.packs.find((item) => item.id === "zim:water")?.status, "verified");
      assert.equal(verified.packs.find((item) => item.id === "zim:water")?.trust, "publisher");
      assert.equal(verified.packs.find((item) => item.id === "dataset:notes")?.status, "trust_on_first_download");
      assert.equal(verified.packs.find((item) => item.id === "dataset:notes")?.trust, "first-download");
      const queue = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as { jobs: Array<{ target: string; state: string; last_output: string }> };
      const job = queue.jobs.find((item) => item.target === "knowledge/zim/water/water.zim");
      assert.equal(job?.state, "done");
      assert.match(job?.last_output ?? "", /imported from/);

      const again = await importPackFiles(root, good);
      assert.equal(again.imported.length, 1);
      assert.equal(again.imported[0]?.copied, false);
      const queueAgain = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as { jobs: unknown[] };
      assert.equal(queueAgain.jobs.length, queue.jobs.length);

      const checked = await checkFile(path.join(root, "knowledge", "zim", "water", "water.zim"), { root });
      assert.equal(checked.verdict, "verified");
      assert.equal(checked.pack_status, "verified");
      assert.equal(checked.pack_trust, "publisher");
      assert.equal(checked.verified, true);
      assert.equal(checked.asset, "pack");
      assert.equal(checked.pack_id, "zim:water");
      assert.equal(checked.expected_sha256, sha);
      assert.equal(checked.actual_sha256, sha);
      const notesCheck = await checkFile(path.join(root, "knowledge", "dataset", "notes", "train.bin"), { root });
      assert.equal(notesCheck.verdict, "trust_on_first_download");
      assert.equal(notesCheck.pack_status, "trust_on_first_download");
      assert.equal(notesCheck.pack_trust, "first-download");
      assert.equal(notesCheck.verified, true);

      const unknown = await checkFile(stranger, { root });
      assert.equal(unknown.verdict, "unknown");
      assert.equal(unknown.verified, null);
      assert.equal(unknown.pack_id, null);

      await writeFile(path.join(incoming, "water-short.zim"), "hi");
      await writeFile(path.join(root, "packs.json"), JSON.stringify(packsFile([
        pack({
          id: "zim:water",
          kind: "zim",
          bytes: body.length,
          source: { type: "http", url: "https://example.test/water-short.zim" },
        }),
      ])));
      const sized = await checkFile(path.join(incoming, "water-short.zim"), { root });
      assert.equal(sized.verdict, "mismatch");
      assert.equal(sized.verified, false);
      assert.equal(sized.pack_id, "zim:water");
      assert.equal(sized.expected_size, body.length);

      const model = path.join(incoming, "Qwen3.6-35B-A3B-UD-Q4_K_XL.gguf");
      await writeFile(model, "nope");
      const modelCheck = await checkFile(model, { root });
      assert.equal(modelCheck.asset, "model");
      assert.equal(modelCheck.catalog_id, "hf:unsloth/Qwen3.6-35B-A3B-GGUF");
      assert.equal(modelCheck.verdict, "mismatch");
      assert.equal(modelCheck.expected_size, 22_400_000_000);

      const runtime = path.join(incoming, "llama-b13146-bin-ubuntu-x64.tar.gz");
      await writeFile(runtime, "rt");
      const runtimeCheck = await checkFile(runtime, { root });
      assert.equal(runtimeCheck.asset, "runtime");
      assert.equal(runtimeCheck.catalog_id, "git:ggml-org/llama.cpp:bin");
      assert.equal(runtimeCheck.verdict, "unchecked");
      assert.equal(runtimeCheck.verified, null);

      const missing = await checkFile(path.join(incoming, "missing.zim"), { root });
      assert.equal(missing.verdict, "missing");
      assert.equal(missing.verified, false);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(incoming, { recursive: true, force: true });
    }
  });

  it("leaves an existing different file in place", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-import-clash-"));
    const incoming = await mkdtemp(path.join(tmpdir(), "ia-incoming-clash-"));
    try {
      await initArmory(root);
      await writeFile(path.join(root, "packs.json"), JSON.stringify(packsFile([
        pack({
          id: "zim:water",
          kind: "zim",
          bytes: 5,
          source: { type: "http", url: "https://example.test/water.zim" },
        }),
      ])));
      const dest = path.join(root, "knowledge", "zim", "water", "water.zim");
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, "hellp");
      const source = path.join(incoming, "water.zim");
      await writeFile(source, "hello");
      const report = await importPackFiles(root, source);
      assert.equal(report.imported.length, 0);
      assert.equal(report.rejected.length, 1);
      assert.match(report.rejected[0]?.reason ?? "", /different file/);
      assert.equal(await readFile(dest, "utf8"), "hellp");
      assert.equal(await readFile(source, "utf8"), "hello");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(incoming, { recursive: true, force: true });
    }
  });

  it("reads publisher checksum lines", () => {
    const rows = parseChecksumLines("abc\n" + `${"ab".repeat(32)}  water.zim\n` + `${"cd".repeat(32)}  5  knowledge/zim/water/water.zim\n`);
    assert.equal(rows.length, 2);
    assert.equal(rows.find((row) => row.path === "water.zim")?.sha256, "ab".repeat(32));
    assert.equal(rows.find((row) => row.path === "knowledge/zim/water/water.zim")?.sha256, "cd".repeat(32));
  });
});
