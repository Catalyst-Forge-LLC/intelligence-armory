import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/main.js");

function cliEnv() {
  const env = { ...process.env };
  delete env.IA_ROOT;
  return env;
}

function run(args, cwd = tmpdir()) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd, env: cliEnv() });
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
  it("suggests a plan, refuses a queue that does not fit, and checks an imported file", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-setup-"));
    const incoming = await mkdtemp(path.join(tmpdir(), "ia-cli-incoming-"));
    try {
      const suggested = await run([
        "setup", "--root", root, "--preset", "12gb", "--tier", "K0", "--masters", "drop",
        "--budget", "1kb", "--free", "1kb", "--ram", "16gb", "--json",
      ]);
      assert.equal(suggested.code, 0, suggested.err);
      const suggestion = JSON.parse(suggested.out);
      assert.equal(suggestion.schema, "ia.setup/1");
      assert.equal(suggestion.fits, false);
      assert.equal(suggestion.tier, "K0");
      assert.equal(suggestion.created, true);
      assert.equal(suggestion.queued, null);
      const refused = await run([
        "setup", "--root", root, "--preset", "12gb", "--tier", "K0", "--masters", "drop",
        "--budget", "1kb", "--free", "1kb", "--ram", "16gb", "--queue", "--json",
      ]);
      assert.equal(refused.code, 1, refused.err);
      const refusal = JSON.parse(refused.out);
      assert.equal(refusal.fits, false);
      assert.ok(refusal.refused);
      const queue = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8"));
      assert.equal(queue.jobs.length, 0);

      const bytes = Buffer.from("hello");
      await writeFile(path.join(root, "packs.json"), JSON.stringify({
        schema: "ia.packs/1",
        version: "test",
        items: [{
          id: "zim:water",
          kind: "zim",
          name: "Water",
          tier: "K0",
          use: ["reference"],
          source: { type: "http", url: "https://example.test/water.zim" },
          bytes: bytes.length,
          bytes_estimated: false,
          snapshot: null,
          supersedes: null,
          license: { id: "mit", review: false },
          provenance: { publisher: "test", source_url: "https://example.test/", resolution: "pinned" },
          serves: [],
          checked: "2026-12-16",
        }],
      }));
      const source = path.join(incoming, "water.zim");
      await writeFile(source, bytes);
      const imported = await run(["packs", "import", source, "--root", root, "--json"]);
      assert.equal(imported.code, 0, imported.err);
      const body = JSON.parse(imported.out);
      assert.equal(body.schema, "ia.import/1");
      assert.equal(body.imported.length, 1);
      assert.equal(body.imported[0].path, "knowledge/zim/water/water.zim");
      assert.equal(await readFile(path.join(root, "knowledge/zim/water/water.zim"), "utf8"), "hello");
      const checked = await run(["check", path.join(root, "knowledge/zim/water/water.zim"), "--root", root, "--json"]);
      assert.equal(checked.code, 0, checked.err);
      const file = JSON.parse(checked.out);
      assert.equal(file.verdict, "trust_on_first_download");
      assert.equal(file.pack_status, "trust_on_first_download");
      assert.equal(file.pack_trust, "first-download");
      assert.equal(file.pack_id, "zim:water");
      assert.equal(file.verified, true);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(incoming, { recursive: true, force: true });
    }
  });

  it("plans K0 against the model budget and queues a pack without downloading", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-packs-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const plan = await run(["packs", "plan", "--tier", "K0", "--budget", "8tb", "--root", root, "--json"]);
      assert.equal(plan.code, 0, plan.err);
      const body = JSON.parse(plan.out);
      assert.equal(body.schema, "ia.packs.plan/1");
      assert.equal(body.tier, "K0");
      assert.equal(body.totals.selected_bytes, 37118514455);
      assert.equal(body.selected.some((row) => row.id === "zim:ifixit_en_all"), true);
      assert.equal(body.selected.some((row) => row.id === "zim:ready_gov"), true);
      assert.equal(body.totals.combined_bytes, body.model_selected_bytes + body.totals.selected_bytes);
      assert.ok(body.totals.combined_bytes < body.budget_bytes);
      const preview = await run(["packs", "queue", "--tier", "K0", "--dry-run", "--root", root]);
      assert.equal(preview.code, 0, preview.err);
      assert.match(preview.out, /knowledge\/zim\//);
      assert.match(preview.out, /--continue-at/);
      const untouched = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8"));
      assert.equal(untouched.jobs.length, 0);
      const queued = await run(["packs", "queue", "zim:zimgit_water", "--root", root, "--json"]);
      assert.equal(queued.code, 0, queued.err);
      const added = JSON.parse(queued.out);
      assert.equal(added.added.length, 1);
      assert.match(added.added[0].target, /^knowledge\/zim\/zimgit_water\//);
      const saved = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8"));
      assert.equal(saved.jobs.length, 1);
      assert.equal(saved.jobs[0].kind, "http");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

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

  it("refuses to start kiwix when the binary is not in the armory", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-kiwix-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const preview = await run(["kiwix", "--dry-run", "--root", root, "--json"]);
      assert.equal(preview.code, 1, preview.out);
      const body = JSON.parse(preview.out);
      assert.match(body.error, /not downloaded: no \.zim files under knowledge\//);
      const listed = await run(["kiwix", "--list", "--root", root, "--json"]);
      assert.equal(listed.code, 0, listed.err);
      const runs = JSON.parse(listed.out);
      assert.equal(runs.schema, "ia.runs/1");
      assert.deepEqual(runs.runs, []);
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

  it("queue start waits and keeps the command's stderr on the failed job", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-fail-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const script = path.join(root, "fail.cjs");
      await writeFile(script, 'const fs = require("node:fs"); fs.writeSync(2, "reason: missing token\\n"); process.exit(2);\n');
      const queue = {
        schema: "ia.queue/1",
        concurrency: 1,
        jobs: [{
          id: "job-fail",
          catalog_id: null,
          state: "queued",
          kind: "git",
          bytes_expected: null,
          bytes_downloaded: 0,
          target: "weights/loose",
          commands: [],
          argv: [[process.execPath, script]],
          env: {},
          gated: false,
          error: null,
          attempts: 0,
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z",
        }],
      };
      await writeFile(path.join(root, "queue.json"), JSON.stringify(queue));
      const started = Date.now();
      const result = await run(["queue", "start", "--root", root, "--json"]);
      assert.equal(result.code, 0, result.err + result.out);
      assert.ok(Date.now() - started < 8_000);
      const saved = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8"));
      assert.equal(saved.jobs[0].state, "failed");
      assert.match(saved.jobs[0].error, /reason: missing token/);
      assert.match(saved.jobs[0].error, /exited 2/);
      const body = JSON.parse(result.out);
      assert.deepEqual(body.failed, ["job-fail"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps --root after a leading -- forwarded by pnpm", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "ia-cli-"));
    try {
      const init = await run(["--", "init", "--root", "armory-root"], parent);
      assert.equal(init.code, 0, init.err);
      assert.equal(existsSync(path.join(parent, "armory-root", "armory.json")), true);
      assert.equal(existsSync(path.join(parent, "--root")), false);
      const config = JSON.parse(await readFile(path.join(parent, "armory-root", "armory.json"), "utf8"));
      assert.equal(config.roots.armory, path.resolve(parent, "armory-root").replace(/\\/g, "/"));
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("serve without an armory root exits instead of hanging", async () => {
    const result = await run(["serve", "--api-only", "--port", "0"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /No armory.json found/);
  });

  it("serves /api without a web build when --api-only is set", { timeout: 20_000 }, async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-"));
    /** @type {import("node:child_process").ChildProcess | undefined} */
    let child;
    let err = "";
    let settled = false;
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      child = spawn(process.execPath, [bin, "serve", "--api-only", "--root", root, "--host", "127.0.0.1", "--port", "0"], {
        cwd: root,
        env: cliEnv(),
        stdio: ["ignore", "ignore", "pipe"],
      });
      const url = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error(`timed out waiting for ia serve\n${err}`));
        }, 15000);
        child.stderr.on("data", (chunk) => {
          err += chunk.toString();
          const match = /listening on (http:\/\/\S+)/.exec(err);
          if (!match || settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(match[1]);
        });
        child.on("error", (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(error);
        });
        child.on("exit", (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error(`serve exited ${code}\n${err}`));
        });
      });
      const health = await fetch(`${url}/api/health`);
      assert.equal(health.status, 200);
      const body = await health.json();
      assert.equal(body.ok, true);
      const page = await fetch(`${url}/`);
      assert.equal(page.status, 404);
      await page.json();
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await once(child, "exit");
      }
      await rm(root, { recursive: true, force: true });
    }
  });

  it("registers an endpoint and refuses to run a model that is not downloaded", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-run-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const added = await run([
        "endpoints",
        "add",
        "workstation",
        "http://workstation.local:8000/v1",
        "--model",
        "qwen4",
        "--kind",
        "omlx",
        "--json",
        "--root",
        root,
      ]);
      assert.equal(added.code, 0, added.err);
      const body = JSON.parse(added.out);
      assert.equal(body.schema, "ia.endpoints/1");
      assert.equal(body.ollanet.hosts[0].host, "workstation.local");
      assert.equal(body.ollanet.hosts[0].port, 8000);
      assert.equal(body.ollanet.hosts[0].backend, "openai");
      assert.deepEqual(body.ollanet.aliases.qwen4, { machine: "workstation", model: "qwen4" });
      assert.equal(body.registered[0].kind, "omlx");
      const listed = await run(["endpoints", "--json", "--root", root]);
      assert.equal(listed.code, 0, listed.err);
      assert.equal(JSON.parse(listed.out).endpoints[0].name, "workstation");
      const dry = await run(["run", "hf:unsloth/Qwen4-35B-A3B-GGUF", "--dry-run", "--root", root]);
      assert.equal(dry.code, 1);
      assert.match(`${dry.err}${dry.out}`, /not downloaded/);
      assert.match(`${dry.err}${dry.out}`, /runtimes\/bin\/llama\.cpp/);
      const off = await run(["run", "hf:unsloth/Qwen4-35B-A3B-GGUF", "--host", "10.0.0.1", "--root", root]);
      assert.equal(off.code, 1);
      assert.match(`${off.err}${off.out}`, /loopback only/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("baselines a knowledge pack and reports trust-on-first-download", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-verify-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const rel = path.join(root, "knowledge", "pmtiles", "protomaps-planet", "20261214.pmtiles");
      await mkdir(path.dirname(rel), { recursive: true });
      await writeFile(rel, "pmap");
      const baselined = await run(["verify", "--baseline", "--json", "--root", root]);
      assert.equal(baselined.code, 0, baselined.err);
      const report = JSON.parse(baselined.out);
      assert.equal(report.verdict, "clean");
      const row = report.packs.find((item) => item.id === "pmtiles:protomaps-planet");
      assert.equal(row.status, "trust_on_first_download");
      assert.match(row.published_checksum, /^blake3:/);
      await writeFile(rel, "XXXX");
      const quick = await run(["verify", "--quick", "--json", "--root", root]);
      assert.equal(quick.code, 0, quick.err);
      assert.equal(JSON.parse(quick.out).verdict, "clean");
      const full = await run(["verify", "--json", "--root", root]);
      assert.equal(full.code, 3, full.out);
      const failed = JSON.parse(full.out);
      assert.equal(failed.verdict, "changed");
      assert.equal(failed.packs.find((item) => item.id === "pmtiles:protomaps-planet").status, "changed");
      const both = await run(["verify", "--quick", "--sample", "--root", root]);
      assert.equal(both.code, 1);
      assert.match(both.err, /either quick or sample/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("searches with json and does not start kiwix when asked not to", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-search-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const doc = path.join(root, "knowledge", "doc-bundle", "sqlite-doc", "solar-still.md");
      await mkdir(path.dirname(doc), { recursive: true });
      await writeFile(doc, "# Solar still\n\nA basin still makes drinking water.\n");
      const found = await run(["search", "drinking water", "--root", root, "--no-start", "--json"]);
      assert.equal(found.code, 0, found.err);
      const report = JSON.parse(found.out);
      assert.equal(report.schema, "ia.search/1");
      assert.equal(report.started, false);
      assert.equal(report.results[0].pack_id, "doc-bundle:sqlite-doc");
      assert.equal(report.results[0].license.id, "public-domain");
      assert.match(report.results[0].citation, /solar-still\.md$/);
      const quoted = await run(["read", report.results[0].citation, "--root", root, "--json"]);
      assert.equal(quoted.code, 0, quoted.err);
      const article = JSON.parse(quoted.out);
      assert.equal(article.schema, "ia.read/1");
      assert.match(article.text, /drinking water/);
      const refused = await run(["read", "http://example.com/article", "--root", root, "--json"]);
      assert.equal(refused.code, 1);
      assert.match(refused.out, /loopback/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("writes a license notice for a planned tier without using the network", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cli-licenses-"));
    try {
      const init = await run(["init", "--root", root]);
      assert.equal(init.code, 0, init.err);
      const report = await run(["licenses", "--tier", "K0", "--json", "--root", root]);
      assert.equal(report.code, 0, report.err);
      const body = JSON.parse(report.out);
      assert.equal(body.schema, "ia.licenses/1");
      assert.equal(body.scope, "planned K0");
      const ifixit = body.items.find((item) => item.id === "zim:ifixit_en_all");
      assert.equal(ifixit.license_id, "cc-by-nc-sa-3.0");
      assert.equal(ifixit.review, false);
      assert.ok(body.flags.some((flag) => flag.limit === "non-commercial" && flag.ids.includes("zim:ifixit_en_all")));
      assert.match(body.notice, /NOTICE/);
      const written = await run(["licenses", "--tier", "K0", "--write", "--root", root]);
      assert.equal(written.code, 0, written.err);
      assert.match(written.out, /non-commercial/);
      assert.match(await readFile(path.join(root, "NOTICE"), "utf8"), /iFixit/);
      assert.match(await readFile(path.join(root, "ATTRIBUTION"), "utf8"), /Wikipedia contributors/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
