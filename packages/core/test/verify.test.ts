import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { initArmory } from "../src/armory.js";
import { handleApi } from "../src/api.js";
import { armoryRelative, firstArmoryRelative, manifestCompareKey } from "../src/paths.js";
import { formatManifest, parseManifest, recordBaseline, verifyArmory, verifyVerdict } from "../src/verify.js";
import type { VerifyReport } from "../src/types.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("verify verdict", () => {
  it("treats an empty manifest as not baselined, even when every file is extra", () => {
    assert.equal(verifyVerdict({ checked: 0, passed: 0, missing: [], changed: [], extra: Array(2843) }), "not_baselined");
    assert.equal(verifyVerdict({ checked: 0, passed: 0, missing: [], changed: [], extra: [] }), "not_baselined");
  });

  it("is clean only when recorded files exist and all match", () => {
    assert.equal(verifyVerdict({ checked: 4, passed: 4, missing: [], changed: [], extra: [] }), "clean");
  });

  it("prefers changed over missing and untracked", () => {
    assert.equal(
      verifyVerdict({ checked: 3, passed: 1, missing: [{}], changed: [{}], extra: [{}] }),
      "changed",
    );
  });

  it("is missing when recorded files are gone and nothing changed", () => {
    assert.equal(verifyVerdict({ checked: 2, passed: 1, missing: [{}], changed: [], extra: [] }), "missing");
  });

  it("is untracked when the baseline matches and other files have no checksum", () => {
    assert.equal(verifyVerdict({ checked: 2, passed: 2, missing: [], changed: [], extra: [{}, {}] }), "untracked");
  });
});

describe("armory path normalization", () => {
  const root = "Z:\\IntelligenceArmory";

  it("folds Windows separators, drive case, dot prefixes, and absolute paths onto one relative key", () => {
    const disk = "Z:\\IntelligenceArmory\\runtimes\\bin\\llama.cpp\\llama-cli.exe";
    const forms = [
      disk,
      "Z:/IntelligenceArmory/runtimes/bin/llama.cpp/llama-cli.exe",
      "z:\\intelligencearmory\\runtimes\\bin\\llama.cpp\\llama-cli.exe",
      "\\\\?\\Z:\\IntelligenceArmory\\runtimes\\bin\\llama.cpp\\llama-cli.exe",
      "runtimes\\bin\\llama.cpp\\llama-cli.exe",
      "./runtimes/bin/llama.cpp/llama-cli.exe",
      "runtimes/bin/llama.cpp/llama-cli.exe",
    ];
    const keys = forms.map((form) => manifestCompareKey(armoryRelative(root, form, true) ?? "", true));
    assert.equal(keys.every((key) => key === "runtimes/bin/llama.cpp/llama-cli.exe"), true);
    assert.equal(armoryRelative("z:/IntelligenceArmory", disk, true), "runtimes/bin/llama.cpp/llama-cli.exe");
  });

  it("treats a mapped Z: drive and the UNC path of the same share as one tree", () => {
    const roots = ["Z:\\IntelligenceArmory", "\\\\server\\share\\IntelligenceArmory"];
    const fromDrive = firstArmoryRelative(roots, "Z:\\IntelligenceArmory\\runtimes\\bin\\adf\\model.bin", true);
    const fromUnc = firstArmoryRelative(roots, "\\\\?\\UNC\\server\\share\\IntelligenceArmory\\runtimes\\bin\\adf\\model.bin", true);
    assert.equal(fromDrive, "runtimes/bin/adf/model.bin");
    assert.equal(fromUnc, "runtimes/bin/adf/model.bin");
    assert.equal(manifestCompareKey(fromDrive ?? "", true), manifestCompareKey(fromUnc ?? "", true));
  });

  it("does not accept a different drive or a parent escape", () => {
    assert.equal(armoryRelative(root, "C:\\IntelligenceArmory\\runtimes\\a.bin", true), null);
    assert.equal(armoryRelative(root, "Z:\\Elsewhere\\runtimes\\a.bin", true), null);
    assert.equal(armoryRelative(root, "..\\outside.bin", true), null);
    assert.equal(armoryRelative("/armory", "/armory/weights/hf/org/model.safetensors", false), "weights/hf/org/model.safetensors");
    assert.equal(armoryRelative("/armory", "/tmp/outside.bin", false), null);
  });

  it("matches checksum lines that use backslashes or an absolute path", () => {
    const posixRoot = "/armory";
    const relative = armoryRelative(posixRoot, "weights\\loose\\blob.bin", false);
    const absolute = armoryRelative(posixRoot, "/armory/weights/loose/blob.bin", false);
    const prefixed = armoryRelative(posixRoot, "./weights/loose/blob.bin", false);
    assert.equal(relative, "weights/loose/blob.bin");
    assert.equal(absolute, relative);
    assert.equal(prefixed, relative);
    assert.equal(manifestCompareKey(relative ?? "", false), manifestCompareKey(absolute ?? "", false));
  });
});

describe("verify against SHA256SUMS", () => {
  it("reports an empty manifest as not baselined, then a baseline, a change, a missing file, and an untracked file", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-verify-"));
    try {
      await initArmory(root);
      const file = path.join(root, "runtimes", "bin", "llama.cpp", "llama-cli.exe");
      const body = "runtime-bytes";
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, body);
      const empty = await verifyArmory(root, { now: "2026-12-14T04:06:28.188Z" });
      assert.equal(empty.checked, 0);
      assert.equal(empty.passed, 0);
      assert.equal(empty.verdict, "not_baselined");
      assert.equal(empty.ok, true);
      assert.equal(empty.extra.length, 1);
      assert.equal(empty.extra[0]?.path, "runtimes/bin/llama.cpp/llama-cli.exe");
      assert.equal(empty.extra[0]?.actual_sha256, undefined);

      const baselined = await recordBaseline(root, { now: "2026-12-14T04:10:00.000Z" });
      assert.equal(baselined.verdict, "clean");
      assert.equal(baselined.passed, 1);
      assert.equal(baselined.checked, 1);
      assert.equal(baselined.extra.length, 0);
      const sums = parseManifest(await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8"));
      assert.equal(sums[0]?.path, "runtimes/bin/llama.cpp/llama-cli.exe");
      assert.equal(sums[0]?.sha256, sha(body));

      await writeFile(file, "tampered");
      const changed = await verifyArmory(root);
      assert.equal(changed.verdict, "changed");
      assert.equal(changed.ok, false);
      assert.equal(changed.changed.length, 1);
      assert.equal(changed.changed[0]?.path, "runtimes/bin/llama.cpp/llama-cli.exe");
      assert.notEqual(changed.changed[0]?.actual_sha256, sha(body));

      await recordBaseline(root);
      const sibling = path.join(root, "runtimes", "bin", "comfyui", "extra.bin");
      await mkdir(path.dirname(sibling), { recursive: true });
      await writeFile(sibling, "untracked");
      const untracked = await verifyArmory(root);
      assert.equal(untracked.verdict, "untracked");
      assert.equal(untracked.ok, true);
      assert.equal(untracked.passed, 1);
      assert.equal(untracked.extra.length, 1);

      await rm(file);
      const missing = await verifyArmory(root);
      assert.equal(missing.verdict, "missing");
      assert.equal(missing.missing.length, 1);
      assert.equal(missing.missing[0]?.path, "runtimes/bin/llama.cpp/llama-cli.exe");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("matches a manifest written with a dot prefix, backslashes, or an absolute path", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-verify-path-"));
    try {
      await initArmory(root);
      const rel = "weights/loose/blob.bin";
      const abs = path.join(root, rel);
      const body = "weight";
      await writeFile(abs, body);
      const row = { sha256: sha(body), size: Buffer.byteLength(body), path: rel };
      await writeFile(path.join(root, "manifests", "SHA256SUMS"), formatManifest([{ ...row, path: `./${rel}` }]));
      const dotted = await verifyArmory(root);
      assert.equal(dotted.verdict, "clean");
      assert.equal(dotted.extra.length, 0);

      await writeFile(path.join(root, "manifests", "SHA256SUMS"), formatManifest([{ ...row, path: rel.replaceAll("/", "\\") }]));
      const slashed = await verifyArmory(root);
      assert.equal(slashed.verdict, "clean");
      assert.equal(slashed.missing.length, 0);
      assert.equal(slashed.extra.length, 0);

      await writeFile(path.join(root, "manifests", "SHA256SUMS"), formatManifest([{ ...row, path: abs }]));
      const absolute = await verifyArmory(root);
      assert.equal(absolute.verdict, "clean");
      assert.equal(absolute.passed, 1);
      assert.equal(absolute.extra.length, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses to rewrite SHA256SUMS unless confirm is true", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-verify-api-"));
    try {
      await initArmory(root);
      const kept = path.join(root, "runtimes", "bin", "adf", "keep.bin");
      await mkdir(path.dirname(kept), { recursive: true });
      await writeFile(kept, "kept");
      const denied = await handleApi(root, "POST", "/api/verify/baseline", new URLSearchParams(), {});
      assert.equal(denied.status, 400);
      const stillEmpty = await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8");
      assert.equal(stillEmpty, "");
      const allowed = await handleApi(root, "POST", "/api/verify/baseline", new URLSearchParams(), { confirm: true });
      assert.equal(allowed.status, 200);
      const report = allowed.body as VerifyReport;
      assert.equal(report.verdict, "clean");
      assert.equal(report.passed, 1);
      const listed = await handleApi(root, "GET", "/api/verify", new URLSearchParams(), {});
      assert.equal((listed.body as VerifyReport).verdict, "clean");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
