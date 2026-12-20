import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, rmSync, symlinkSync, writeSync } from "node:fs";
import { chmod, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { describeOllamaMismatch, isCloudProxyTag, scan } from "../src/scan.js";

const CSV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../fixtures/survey-inventory.csv");

function sparse(file: string, size: number, marker?: Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, "w");
  if (size > 0) ftruncateSync(fd, size);
  if (marker && size > 0) writeSync(fd, marker, 0, Math.min(marker.length, size), 0);
  closeSync(fd);
}

function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let cell = "";
  let row: string[] = [];
  let quote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quote = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') quote = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") cell += ch;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const header = rows[0] ?? [];
  return rows.slice(1).filter((line) => line.length > 1).map((line) => {
    const record: Record<string, string> = {};
    header.forEach((key, index) => {
      record[key] = line[index] ?? "";
    });
    return record;
  });
}

const ALIAS_OF: Record<string, string> = {
  "gemma4-finetuna2:latest": "gemma4:12b",
  "gemma4-finetuna:latest": "gemma4:e4b",
  "qwen3.5-finetuna:latest": "qwen3.5:9b",
  "llama3.2-tuned:latest": "llama3.2:1b",
  "tev1-ctx8192:latest": "tev1:latest",
};

function place(root: string, windowsPath: string): string {
  const norm = windowsPath.replace(/\\/g, "/").replace(/^([A-Za-z]):/, "$1");
  return path.join(root, ...norm.split("/"));
}

describe("ollama mismatch", () => {
  it("reports the env store and the running store separately", () => {
    const report = describeOllamaMismatch(
      { process: "E:\\models", user: null, machine: "E:\\models" },
      { host: "127.0.0.1:11434", models: "C:\\Models", reachable: true },
      true,
    );
    assert.equal(report.mismatch, true);
    assert.match(report.detail, /E:\\models/);
    assert.match(report.detail, /C:\\Models/);
  });

  it("flags -cloud tags and remote manifests", () => {
    assert.equal(isCloudProxyTag("deepseek-v4", "cloud", {}), true);
    assert.equal(isCloudProxyTag("kimi-k3", "latest", { remote_host: "https://ollama.com" }), true);
    assert.equal(isCloudProxyTag("gemma4", "12b", { layers: [{ digest: "sha256:abc", size: 10 }] }), false);
  });
});

describe("scanner", () => {
  it("reproduces the surveyed 155.6 GB inventory and the awkward edges", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-survey-"));
    const locked: string[] = [];
    try {
      const rows = parseCsv(readFileSync(CSV, "utf8"));
      assert.equal(rows.length, 42);
      const digestOf = new Map<string, { digest: string; size: number }>();
      let expected = 0;

      for (const row of rows) {
        const size = Number(row.size_bytes);
        const model = row.model;
        const target = place(root, row.path);
        if (row.source.startsWith("Ollama")) {
          const primary = ALIAS_OF[model] ?? model;
          let info = digestOf.get(primary);
          if (!info) {
            info = { digest: `sha256:${createHash("sha256").update(primary).digest("hex")}`, size };
            digestOf.set(primary, info);
          }
          if (!ALIAS_OF[model]) {
            const store = target.slice(0, target.indexOf(`${path.sep}manifests`));
            const blob = path.join(store, "blobs", info.digest.replace(":", "-"));
            sparse(blob, info.size);
            expected += info.size;
          }
          mkdirSync(path.dirname(target), { recursive: true });
          const used = digestOf.get(primary)!;
          writeFile(target, JSON.stringify({
            layers: [{ mediaType: "application/vnd.ollama.image.model", digest: used.digest, size: used.size }],
          }));
          continue;
        }
        if (row.path.includes("huggingface")) {
          const repo = target;
          if (model.includes("gemma-4-12b-it-GGUF")) writeGemmaDup(repo, size);
          else if (model.startsWith("sentence-transformers/")) writeTwinSnapshots(repo, size);
          else if ((row.notes ?? "").includes("symlink")) writeLinked(repo, size, model.includes("Qwen3-1.7B"));
          else if ((row.notes ?? "").includes("stories260K")) {
            sparse(path.join(repo, "snapshots", "main", "stories260K.gguf"), size, Buffer.from("stories260K-duplicate"));
          } else {
            const ext = (row.format_quant ?? "").includes("GGUF") ? ".gguf" : (row.format_quant ?? "").includes(".pt") ? ".pt" : ".bin";
            sparse(path.join(repo, "snapshots", "main", `weights${ext}`), size, Buffer.from(model));
          }
          expected += size;
          continue;
        }
        if (row.path.endsWith("checkpoints")) {
          sparse(path.join(target, "campplus_cn_common.bin"), 28_036_335, Buffer.from("campplus-same"));
          sparse(path.join(target, "rest.bin"), size - 28_036_335);
          expected += size;
          continue;
        }
        const stories = path.basename(target).includes("stories260K");
        const ext = path.extname(target).toLowerCase();
        const marker = Buffer.from(stories ? "stories260K-duplicate" : target);
        if (ext === ".gguf" || ext === ".safetensors" || ext === ".pt" || ext === ".pth" || ext === ".bin" || ext === ".nemo" || ext === ".onnx") {
          sparse(target, size, marker);
        } else {
          sparse(path.join(target, "model.safetensors"), size, marker);
        }
        expected += size;
      }
      const dupRepo = path.join(root, "E", "cache", "huggingface", "hub", "models--dup--snap");
      const dupBlob = path.join(dupRepo, "blobs", "same");
      sparse(dupBlob, 64, Buffer.from("dup-snap"));
      for (const snap of ["one", "two"]) {
        const dir = path.join(dupRepo, "snapshots", snap);
        mkdirSync(dir, { recursive: true });
        symlinkSync(path.relative(dir, dupBlob), path.join(dir, "weights.bin"));
      }
      expected += 64;

      const active = path.join(root, "C", "Models");
      const cloudDir = path.join(active, "manifests", "registry.ollama.ai", "library", "deepseek-v4");
      mkdirSync(cloudDir, { recursive: true });
      writeFile(path.join(cloudDir, "cloud"), JSON.stringify({
        remote_host: "https://ollama.com",
        layers: [{ mediaType: "application/vnd.ollama.image.model.remote", digest: "sha256:cloudblob", size: 128, from: "https://ollama.com" }],
      }));
      sparse(path.join(active, "blobs", "sha256-cloudblob"), 128);
      const idleStore = path.join(root, "E", "models");
      const linkDir = path.join(idleStore, ".studio_links");
      mkdirSync(linkDir, { recursive: true });
      const nimbleBlob = path.join(idleStore, "blobs", `sha256-${createHash("sha256").update("nimble:latest").digest("hex")}`);
      symlinkSync(path.relative(linkDir, nimbleBlob), path.join(linkDir, "nimble.gguf"));

      const brokenRepo = path.join(root, "E", "cache", "huggingface", "hub", "models--test--broken");
      const brokenSnap = path.join(brokenRepo, "snapshots", "main");
      mkdirSync(brokenSnap, { recursive: true });
      symlinkSync("../blobs/missing-blob", path.join(brokenSnap, "missing.gguf"));

      const lockedDir = path.join(root, "E", "cache", "huggingface", "hub", "models--locked--secret");
      mkdirSync(lockedDir, { recursive: true });
      await chmod(lockedDir, 0);
      locked.push(lockedDir);

      const lm = path.join(root, "home", ".lmstudio", "models", "publisher", "moondream");
      sparse(path.join(lm, "moondream.gguf"), 100, Buffer.from("lmstudio"));
      expected += 100;

      const inventory = await scan({
        roots: [root],
        ollamaEnv: { process: path.join(idleStore), user: null, machine: path.join(idleStore) },
        ollamaServer: { host: "127.0.0.1:11434", models: active, reachable: true },
      });

      assert.equal(inventory.totals.unique_bytes, expected);
      assert.equal((inventory.totals.unique_bytes / 1e9).toFixed(1), "155.6");
      assert.equal(inventory.ollama.mismatch, true);
      assert.match(inventory.ollama.detail, /not loaded/);
      const served = inventory.ollama.stores.find((store) => store.served);
      const idle = inventory.ollama.stores.find((store) => !store.served);
      assert.ok(served);
      assert.ok(idle);
      assert.equal(inventory.totals.cloud_proxies >= 1, true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("cloud-proxy")), true);
      assert.equal(inventory.unreadable.some((item) => item.path.includes("locked")), true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("broken-symlink")), true);
      const gemma = inventory.entries.find((entry) => entry.name === "gemma4:12b");
      assert.ok(gemma);
      assert.equal(gemma.shared_blob, true);
      assert.equal(gemma.aliases.includes("gemma4-finetuna2:latest"), true);
      assert.equal(gemma.served_by?.active, true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("duplicate-file")), true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("duplicate-snapshot")), true);
      assert.equal(inventory.entries.some((entry) => entry.flags.some((flag) => flag.startsWith("duplicate:"))), true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("format-overlap:gemma-4-12b-it")), true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("format-overlap:qwen3-embedding-0.6b")), true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("format-overlap:whisper-large-v3")), true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("format-overlap:parakeet-0.6b")), true);
      assert.equal(inventory.entries.some((entry) => entry.store === "lmstudio"), true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("dataset")), true);
      assert.equal(inventory.entries.some((entry) => entry.flags.includes("symlink-alias") && entry.name === "nimble.gguf"), true);
      const qwen = inventory.entries.find((entry) => entry.name === "Qwen/Qwen3-1.7B");
      assert.equal(qwen?.symlink, true);
      assert.equal(qwen?.bytes_on_disk, 4_079_434_577);
    } finally {
      for (const dir of locked) {
        await chmod(dir, 0o755).catch(() => {});
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function writeFile(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, "w");
  writeSync(fd, text);
  closeSync(fd);
}

function writeLinked(repo: string, size: number, nested: boolean): void {
  const blob = path.join(repo, "blobs", "weights");
  sparse(blob, size, Buffer.from(path.basename(repo)));
  if (!nested) {
    const snap = path.join(repo, "snapshots", "main");
    mkdirSync(snap, { recursive: true });
    symlinkSync(path.relative(snap, blob), path.join(snap, "model.safetensors"));
    return;
  }
  const indirect = path.join(repo, "indirect");
  mkdirSync(indirect, { recursive: true });
  symlinkSync(path.relative(indirect, blob), path.join(indirect, "model.safetensors"));
  const snap = path.join(repo, "snapshots", "main");
  mkdirSync(snap, { recursive: true });
  symlinkSync(path.relative(snap, indirect), path.join(snap, "nested"));
}

function writeTwinSnapshots(repo: string, size: number): void {
  const first = Math.floor(size / 2);
  const second = size - first;
  for (const [name, bytes] of [["a", first], ["b", second]] as const) {
    sparse(path.join(repo, "snapshots", name, "model.safetensors"), bytes, Buffer.from(`minilm-${name}`));
  }
}

function writeGemmaDup(repo: string, size: number): void {
  const q4 = 7_370_000_000;
  const q5 = 8_610_000_000;
  const rest = size - q4 - q5 - q5;
  if (rest < 0) throw new Error(`gemma row is smaller than the known parts: ${size}`);
  sparse(path.join(repo, "snapshots", "s1", "gemma-4-12b-it-UD-Q4_K_XL.gguf"), q4);
  sparse(path.join(repo, "snapshots", "s1", "gemma-4-12b-it-UD-Q5_K_XL.gguf"), q5);
  sparse(path.join(repo, "snapshots", "s2", "gemma-4-12b-it-UD-Q5_K_XL.gguf"), q5);
  sparse(path.join(repo, "snapshots", "s1", "mmproj-and-mtp.bin"), rest);
}
