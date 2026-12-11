import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

  it("queues the active preset from the empty plan written by init", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-q-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const added = await run(["queue", "add", "--from-plan", "--root", root, "--json"]);
      assert.equal(added.code, 0, added.err);
      const body = JSON.parse(added.out);
      assert.ok(Array.isArray(body.added));
      assert.ok(body.added.length > 0, added.out);
      assert.equal(body.planned, body.added.length);
      const plan = JSON.parse(await readFile(path.join(root, "plan.json"), "utf8"));
      assert.equal(plan.selected.length, body.added.length);
      const queue = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8"));
      assert.equal(queue.jobs.length, body.added.length);
      const again = await run(["queue", "add", "--from-plan", "--root", root]);
      assert.equal(again.code, 0, again.err);
      assert.match(again.out, /already in the queue/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
