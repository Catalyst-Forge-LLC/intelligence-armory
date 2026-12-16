import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

describe("ia usb", () => {
  it("plans a 16 GB stick to a recipe and does not write an image", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-usb-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const plan = await run(["usb", "plan", "--stick", "16gb", "--root", root, "--json"]);
      assert.equal(plan.code, 0, plan.err);
      const body = JSON.parse(plan.out);
      assert.equal(body.schema, "ia.usb.recipe/1");
      assert.equal(body.stick, "16gb");
      assert.equal(body.models.length, 3);
      assert.equal(body.models[0].id, "hf:bartowski/Qwen2.5-7B-Instruct-GGUF");
      assert.ok(body.totals.used_bytes <= body.stick_bytes);
      const saved = JSON.parse(await readFile(path.join(root, "usb-recipe.json"), "utf8"));
      assert.equal(saved.schema, "ia.usb.recipe/1");
      const dry = await run(["usb", "build", "--dry-run", "--root", root]);
      assert.equal(dry.code, 0, dry.err);
      assert.match(dry.out, /Dry run/);
      const write = await run(["usb", "write", "--device", "/dev/sdb", "--root", root]);
      assert.equal(write.code, 1);
      assert.match(write.err, /--confirm/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
