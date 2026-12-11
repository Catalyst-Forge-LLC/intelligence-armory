import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/main.js");

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd: tmpdir() });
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

describe("ia cli", () => {
  it("prints JSON for plan and keeps stdout parseable", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const plan = await run(["plan", "--root", root, "--preset", "128gb", "--budget", "5tb", "--masters", "keep", "--json"]);
      assert.equal(plan.code, 0, plan.err);
      const body = JSON.parse(plan.out);
      assert.equal(body.schema, "ia.plan/1");
      assert.equal(body.totals.selected_bytes, 1_806_660_000_000);
      const fit = await run(["fit", "12", "--root", root, "--json"]);
      assert.equal(fit.code, 0, fit.err);
      const fitBody = JSON.parse(fit.out);
      assert.equal(fitBody.ceiling_gb, 10);
      const script = await run(["export-script", "--root", root, "--shell", "bash"]);
      assert.equal(script.code, 0, script.err);
      assert.match(script.out, /--local-dir/);
      assert.match(script.out, /11435/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
