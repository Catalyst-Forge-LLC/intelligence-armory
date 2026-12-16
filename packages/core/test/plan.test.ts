import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadBundledCatalog } from "../src/catalog.js";
import { decideHardware, fitReport, makePlan, PRESETS, presetById } from "../src/plan.js";
import { formatBytes, parseBytes } from "../src/units.js";
import { pathsEqual } from "../src/paths.js";

const BUDGET = parseBytes("5tb");

describe("units and paths", () => {
  it("parses decimal sizes", () => {
    assert.equal(parseBytes("5tb"), 5_000_000_000_000);
    assert.equal(parseBytes("12 GB"), 12_000_000_000);
    assert.equal(formatBytes(1_806_660_000_000), "1.81 TB");
  });

  it("treats Windows Ollama paths as the same store", () => {
    assert.equal(pathsEqual("C:\\Models", "C:/Models", true), true);
    assert.equal(pathsEqual("C:\\Models", "Z:\\models", true), false);
  });
});

describe("planner", () => {
  it("reproduces the 128 GB Practical selection near 1.81 TB", async () => {
    const catalog = await loadBundledCatalog();
    assert.equal(catalog.items.length, 141);
    const plan = makePlan(catalog, { preset: "128gb", budgetBytes: BUDGET, masters: "keep", targetRoot: "/armory" });
    assert.equal(plan.totals.selected_bytes, 1_806_660_000_000);
    assert.equal(plan.selected.some((row) => row.id === "hf:Qwen/Qwen3-0.6B-GGUF"), false);
    assert.equal(formatBytes(plan.totals.selected_bytes), "1.81 TB");
    assert.equal(plan.preset_totals["128gb"], 1_806_660_000_000);
    const selected = new Set(plan.selected.map((row) => row.id));
    assert.equal(selected.has("hf:Qwen/Qwen4-35B-A3B"), true);
    assert.equal(selected.has("hf:openai/gpt-oss-120b"), true);
    assert.equal(selected.has("hf:Lightricks/LTX-2.5"), true);
    assert.equal(selected.has("hf:Qwen/Qwen3.8-Flash-Next-FP8"), true);
    assert.equal(selected.has("hf:moonshotai/Kimi-K3.1-Pro"), false);
    assert.equal(selected.has("hf:deepseek-ai/DeepSeek-V4-Pro-0813"), false);
    assert.equal(selected.has("hf:deepseek-ai/DeepSeek-V4.1-Flash-1017"), false);
    const kimi = plan.deferred.find((row) => row.id === "hf:moonshotai/Kimi-K3.1-Pro");
    assert.equal(kimi?.reason, "1.56 TB; Q4 still ~1.5 TB, beyond 128 GB");
    const ltx = plan.selected.find((row) => row.id === "hf:Lightricks/LTX-2.5");
    assert.match(ltx?.reason ?? "", /practical/i);
  });

  it("drops the Tier 1 master that sits above the 112 GB ceiling", async () => {
    const catalog = await loadBundledCatalog();
    const plan = makePlan(catalog, { preset: "128gb", budgetBytes: BUDGET, masters: "drop" });
    assert.equal(plan.totals.selected_bytes, 1_692_960_000_000);
    assert.equal(plan.selected.some((row) => row.id === "hf:Qwen/Qwen4-35B-A3B"), false);
  });

  it("keeps stored preset membership in step with the masters-keep rule", async () => {
    const catalog = await loadBundledCatalog();
    for (const item of catalog.items) {
      const chosen = PRESETS.filter((preset) => decideHardware(item, preset, "keep").state === "selected").map((preset) => preset.id);
      assert.deepEqual(item.presets, chosen, item.id);
    }
  });

  it("does not put a 39 GB quant on the 12 GB preset", async () => {
    const catalog = await loadBundledCatalog();
    const plan = makePlan(catalog, { preset: "12gb", budgetBytes: BUDGET, masters: "drop" });
    assert.equal(plan.selected.some((row) => row.id === "hf:unsloth/Qwen4-35B-A3B-GGUF"), false);
    assert.equal(plan.selected.some((row) => row.id === "hf:google/embeddinggemma-2"), true);
  });

  it("defers items past the disk budget and sorts by size without changing the total", async () => {
    const catalog = await loadBundledCatalog();
    const tight = makePlan(catalog, { preset: "unlimited", budgetBytes: parseBytes("20gb"), masters: "keep" });
    assert.ok(tight.totals.selected_bytes <= parseBytes("20gb"));
    assert.ok(tight.deferred.some((row) => row.reason.includes("disk budget")));
    const sorted = makePlan(catalog, { preset: "128gb", budgetBytes: BUDGET, masters: "keep", sort: "largest" });
    assert.equal(sorted.totals.selected_bytes, 1_806_660_000_000);
    const sizes = sorted.selected.map((row) => catalog.items.find((item) => item.id === row.id)!.bytes);
    const ordered = [...sizes].sort((a, b) => b - a);
    assert.deepEqual(sizes, ordered);
  });

  it("fits 12 GB at the 10 GB ceiling and skips cloud proxies", async () => {
    const catalog = await loadBundledCatalog();
    const report = fitReport(catalog, null, 12);
    assert.equal(report.ceiling_gb, 10);
    assert.equal(report.catalog.some((item) => item.id === "hf:google/embeddinggemma-2"), true);
    assert.equal(report.catalog.some((item) => item.memory_gb > 10), false);
    assert.equal(presetById("128gb").label, "128 GB Practical");
  });

  it("flags gated repos and license review", async () => {
    const catalog = await loadBundledCatalog();
    const flux = catalog.items.find((item) => item.id === "hf:black-forest-labs/flux-3-image-klein");
    const kimi = catalog.items.find((item) => item.id === "hf:moonshotai/Kimi-K3.1-Pro");
    assert.equal(flux?.source.gated, true);
    assert.deepEqual(kimi?.license, { id: "other", review: true });
    assert.equal(catalog.items.find((item) => item.id === "hf:deepseek-ai/DeepSeek-V4-Pro-0813")?.ollama_cloud_proxy, true);
    assert.equal(catalog.items.find((item) => item.id === "hf:unsloth/gemma-3-1b-it-GGUF")?.license.review, true);
    assert.equal(catalog.items.find((item) => item.id === "hf:unsloth/Llama-3.2-1B-Instruct-GGUF")?.license.review, true);
    assert.equal(catalog.items.find((item) => item.id === "hf:Qwen/Qwen3-4B-GGUF")?.license.review, false);
  });
});
