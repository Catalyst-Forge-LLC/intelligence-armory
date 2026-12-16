import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadBundledCatalog } from "../src/catalog.js";
import { loadBundledPacks } from "../src/packs.js";
import {
  bagLaunchers,
  medicalCaveat,
  planBag,
  verifyBag,
  writeBag,
} from "../src/bag.js";
import { licenseReportForRecipe } from "../src/licenses.js";
import { planUsb } from "../src/usb.js";
import { resolvePayload } from "../src/usb-build.js";

const NOW = "2026-12-16T00:00:00.000Z";

async function inputs() {
  return { catalog: await loadBundledCatalog(), packs: await loadBundledPacks() };
}

describe("bag planner", () => {
  it("matches ia usb plan on a stick", async () => {
    const { catalog, packs } = await inputs();
    const bag = planBag({ stick: "16gb", catalog, packs, now: NOW });
    const usb = planUsb({ stick: "16gb", catalog, packs, now: NOW });
    assert.equal(bag.schema, "ia.bag/1");
    assert.equal(bag.target.kind, "stick");
    assert.equal(bag.recipe.base.id, "debian-live");
    assert.deepEqual(bag.recipe.models.map((model) => model.id), usb.models.map((model) => model.id));
    assert.deepEqual(bag.recipe.packs.map((pack) => pack.id), usb.packs.map((pack) => pack.id));
    assert.equal(bag.recipe.totals.used_bytes, usb.totals.used_bytes);
  });

  it("uses the payload reserve for a byte budget and keeps one small pack", async () => {
    const { catalog, packs } = await inputs();
    const bag = planBag({
      budget: "430mb",
      catalog,
      packs,
      maxModels: 0,
      modelFiles: [{ path: "weights/loose/pocket.gguf", bytes: 10, name: "pocket.gguf" }],
      now: NOW,
    });
    assert.equal(bag.target.kind, "budget");
    assert.equal(bag.recipe.base.id, "payload");
    assert.equal(bag.recipe.bootable, false);
    assert.deepEqual(bag.recipe.models.map((model) => model.id), ["file:weights/loose/pocket.gguf"]);
    assert.deepEqual(bag.recipe.packs.map((pack) => pack.id), ["doc-bundle:sqlite-doc"]);
  });

  it("names the medical caveat only for a medical pack", () => {
    assert.equal(medicalCaveat([{ id: "doc-bundle:sqlite-doc", name: "SQLite docs" }]), null);
    assert.match(medicalCaveat([{ id: "zim:wikipedia_en_medicine_nopic", name: "Medicine" }]) ?? "", /not current clinical guidance/);
  });
});

describe("bag copy", () => {
  it("copies a small selection, verifies it, and skips a second pass", async () => {
    const { catalog, packs } = await inputs();
    const root = await mkdtemp(path.join(tmpdir(), "ia-bag-src-"));
    const dest = await mkdtemp(path.join(tmpdir(), "ia-bag-dst-"));
    try {
      await plant(root);
      const plan = planBag({
        budget: "430mb",
        catalog,
        packs,
        maxModels: 0,
        modelFiles: [{ path: "weights/loose/pocket.gguf", bytes: 10, name: "pocket.gguf" }],
        now: NOW,
      });
      const wrote = await writeBag({ root, dest, plan, catalog, packs, now: NOW });
      assert.equal(wrote.verify?.ok, true);
      assert.equal(wrote.missing.length, 0);
      assert.ok(wrote.copied.includes("weights/loose/pocket.gguf"));
      assert.ok(wrote.copied.includes("NOTICE"));
      const report = licenseReportForRecipe(catalog, packs, wrote.plan.recipe);
      const notice = await readFile(path.join(dest, "NOTICE"), "utf8");
      const attribution = await readFile(path.join(dest, "ATTRIBUTION"), "utf8");
      assert.equal(notice, report.notice);
      assert.equal(attribution, report.attribution);
      assert.match(notice, /does not grant them/);
      assert.match(notice, /SQLite/);
      const sums = await readFile(path.join(dest, "SHA256SUMS"), "utf8");
      assert.match(sums, /weights\/loose\/pocket\.gguf/);
      assert.match(sums, /knowledge\/doc-bundle\/sqlite-doc\/sqlite-doc-3550000\.zip/);
      const start = await readFile(path.join(dest, "start.sh"), "utf8");
      assert.match(start, /127\.0\.0\.1/);
      assert.match(start, /pocket\.gguf/);
      assert.doesNotMatch(start, /'\$LLAMA'/);
      const saved = JSON.parse(await readFile(path.join(dest, "bag.json"), "utf8")) as { schema: string; recipe: { schema: string } };
      assert.equal(saved.schema, "ia.bag/1");
      assert.equal(saved.recipe.schema, "ia.usb.recipe/1");

      const fromBag = await resolvePayload(dest, wrote.plan.recipe);
      assert.deepEqual(fromBag.missing, []);
      assert.equal(fromBag.models.length, 1);
      assert.ok(fromBag.llamaDir);

      const again = await writeBag({ root, dest, plan, catalog, packs, now: NOW });
      assert.equal(again.copied.length, 0);
      assert.ok(again.skipped.includes("weights/loose/pocket.gguf"));
      assert.equal(again.verify?.ok, true);

      await writeFile(path.join(dest, "weights", "loose", "pocket.gguf"), "tampered-bytes");
      const failed = await verifyBag(dest, NOW);
      assert.equal(failed.ok, false);
      assert.deepEqual(failed.changed, ["weights/loose/pocket.gguf"]);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(dest, { recursive: true, force: true });
    }
  });

  it("refuses to copy the bag onto the armory root", async () => {
    const { catalog, packs } = await inputs();
    const root = await mkdtemp(path.join(tmpdir(), "ia-bag-root-"));
    try {
      await plant(root);
      const plan = planBag({
        budget: "430mb",
        catalog,
        packs,
        maxModels: 0,
        modelFiles: [{ path: "weights/loose/pocket.gguf", bytes: 10, name: "pocket.gguf" }],
        now: NOW,
      });
      await assert.rejects(() => writeBag({ root, dest: root, plan, catalog, packs, now: NOW }), /armory root/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("quotes the launcher paths and binds loopback", () => {
    const scripts = bagLaunchers({
      models: ["weights/loose/pocket.gguf"],
      zims: ["knowledge/zim/wiki/wiki.zim"],
      llama: "runtimes/bin/llama.cpp/llama-server",
      ollama: null,
      runtime: "llama.cpp",
    });
    assert.match(scripts["start.sh"], /--address=127\.0\.0\.1/);
    assert.match(scripts["start.sh"], /--port=8081/);
    assert.match(scripts["start.sh"], /'--port' '8080'/);
    assert.match(scripts["start.ps1"], /127\.0\.0\.1/);
    assert.match(scripts["start.sh"], /wiki\.zim/);
  });
});

async function plant(root: string): Promise<void> {
  const files = [
    ["weights/loose/pocket.gguf", "gguf-bytes"],
    ["runtimes/bin/llama.cpp/llama-server", "#!/bin/sh\necho llama\n"],
    ["knowledge/doc-bundle/sqlite-doc/sqlite-doc-3550000.zip", "sqlite-docs"],
  ];
  for (const [rel, body] of files) {
    const abs = path.join(root, ...rel.split("/"));
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, body);
  }
}
