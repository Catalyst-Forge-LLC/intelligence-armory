import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/main.js");

function run(args, cwd = tmpdir()) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      cwd,
      env: (() => {
        const env = { ...process.env };
        delete env.IA_ROOT;
        return env;
      })(),
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

describe("ia bag", () => {
  it("copies a small bag and lets ia usb build read it", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-bag-cli-"));
    const dest = await mkdtemp(path.join(tmpdir(), "ia-bag-out-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      await plant(root);
      const plan = await run(["bag", "plan", "--stick", "16gb", "--root", root, "--json"]);
      assert.equal(plan.code, 0, plan.err);
      const planned = JSON.parse(plan.out);
      assert.equal(planned.schema, "ia.bag/1");
      assert.equal(planned.recipe.models[0].id, "hf:bartowski/Qwen2.5-7B-Instruct-GGUF");

      const copy = await run([
        "bag",
        "--tier", "K0",
        "--budget", "430mb",
        "--models", "0",
        "--model-file", "weights/loose/pocket.gguf",
        "--to", dest,
        "--root", root,
        "--json",
      ]);
      assert.equal(copy.code, 0, copy.err);
      const body = JSON.parse(copy.out);
      assert.equal(body.verify.ok, true);
      assert.equal(body.plan.recipe.packs[0].id, "doc-bundle:sqlite-doc");
      const notice = await readFile(path.join(dest, "NOTICE"), "utf8");
      assert.match(notice, /SQLite/);
      const sums = await readFile(path.join(dest, "SHA256SUMS"), "utf8");
      assert.match(sums, /pocket\.gguf/);

      const again = await run(["bag", "--budget", "430mb", "--models", "0", "--model-file", "weights/loose/pocket.gguf", "--to", dest, "--root", root]);
      assert.equal(again.code, 0, again.err);
      assert.match(again.out, /already matched/);

      const verified = await run(["bag", "verify", "--to", dest]);
      assert.equal(verified.code, 0, verified.err);
      assert.match(verified.out, /Verified/);

      const usb = await run(["usb", "build", "--bag", dest, "--dry-run", "--root", root]);
      assert.equal(usb.code, 0, usb.err);
      assert.match(usb.out, /Dry run/);
      assert.match(usb.out, /models 1/);

      await writeFile(path.join(dest, "weights", "loose", "pocket.gguf"), "tampered");
      const bad = await run(["bag", "verify", "--to", dest]);
      assert.equal(bad.code, 3);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(dest, { recursive: true, force: true });
    }
  });
});

async function plant(root) {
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
