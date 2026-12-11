import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { handleApi } from "../src/api.js";
import { initArmory } from "../src/armory.js";
import { generateCatalogKeyPair, loadBundledCatalog, mergeCatalog, signCatalog, syncCatalog, verifyCatalogSignature } from "../src/catalog.js";
import { commandsForItem } from "../src/commands.js";
import { DownloadPaused, downloadFile } from "../src/download.js";
import { callMcpTool, handleMcpMessage } from "../src/mcp.js";
import { makePlan } from "../src/plan.js";
import { addCatalogJob, emptyQueue, preflight, startQueue } from "../src/queue.js";
import { exportScript } from "../src/script.js";
import { parseBytes } from "../src/units.js";
import { appendManifest, parseManifest, verifyArmory } from "../src/verify.js";

describe("commands and scripts", () => {
  it("uses a flat local-dir, an isolated Ollama port, and git mirrors", async () => {
    const catalog = await loadBundledCatalog();
    const root = "/armory";
    const gpt = catalog.items.find((item) => item.id === "hf:openai/gpt-oss-120b");
    const ollama = catalog.items.find((item) => item.id === "ollama:gpt-oss:20b");
    const git = catalog.items.find((item) => item.id === "git:ollama/ollama:src");
    assert.ok(gpt && ollama && git);
    const hf = commandsForItem(root, gpt);
    assert.equal(hf[0]?.argv[0], "hf");
    assert.equal(hf[0]?.argv.includes("--local-dir"), true);
    assert.equal(hf[0]?.argv.includes("--exclude"), true);
    assert.match(hf[0]?.argv.join(" ") ?? "", /weights\/hf\/openai\/gpt-oss-120b/);
    const pull = commandsForItem(root, ollama);
    assert.deepEqual(pull[0]?.argv, ["ollama", "serve"]);
    assert.equal(pull[0]?.env.OLLAMA_HOST, "127.0.0.1:11435");
    assert.match(pull[0]?.env.OLLAMA_MODELS ?? "", /weights\/ollama/);
    assert.deepEqual(pull[1]?.argv, ["ollama", "pull", "gpt-oss:20b"]);
    const clone = commandsForItem(root, git);
    assert.deepEqual(clone[0]?.argv.slice(0, 3), ["git", "clone", "--mirror"]);
    const plan = makePlan(catalog, { preset: "12gb", budgetBytes: parseBytes("5tb"), masters: "keep", targetRoot: root });
    const bash = exportScript(catalog, plan, "bash");
    const pwsh = exportScript(catalog, plan, "pwsh");
    assert.match(bash, /set -euo pipefail/);
    assert.match(bash, /--local-dir/);
    assert.match(bash, /11435/);
    assert.match(pwsh, /\$ErrorActionPreference = 'Stop'/);
    assert.match(pwsh, /OLLAMA_HOST/);
    assert.doesNotMatch(bash, /\| iex/);
  });
});

describe("catalog sync", () => {
  it("verifies a detached signature and leaves catalog.local.json alone", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-cat-"));
    await initArmory(root);
    const localPath = path.join(root, "catalog.local.json");
    const localBefore = await readFile(localPath, "utf8");
    const catalog = await loadBundledCatalog();
    const merged = mergeCatalog(catalog, {
      schema: "ia.catalog.local/1",
      hidden: ["hf:Lightricks/LTX-2.5"],
      overrides: { "hf:openai/gpt-oss-120b": { bytes: 1 } },
      items: [],
    });
    assert.equal(merged.items.some((item) => item.id === "hf:Lightricks/LTX-2.5"), false);
    assert.equal(merged.items.find((item) => item.id === "hf:openai/gpt-oss-120b")?.bytes, 1);

    const keys = generateCatalogKeyPair();
    const body = `${JSON.stringify(catalog)}\n`;
    const sig = signCatalog(Buffer.from(body), (await import("node:crypto")).createPrivateKey(keys.privateKeyPem));
    assert.equal(verifyCatalogSignature(Buffer.from(body), sig, keys.publicKeyPem), true);
    const tampered = body.replace("2026-12-11", "1999-01-01");
    const refused = await syncCatalog({
      current: catalog,
      nextText: tampered,
      signatureB64: sig,
      publicKeyPem: keys.publicKeyPem,
      trust: "pinned-key",
      accept: true,
    });
    assert.equal(refused.accepted, false);
    const preview = await syncCatalog({
      current: catalog,
      nextText: body,
      signatureB64: sig,
      publicKeyPem: keys.publicKeyPem,
      trust: "pinned-key",
      accept: false,
      destFile: path.join(root, "catalog.json"),
    });
    assert.equal(preview.wrote, false);
    assert.equal(await readFile(localPath, "utf8"), localBefore);
  });
});

describe("queue, download, verify", () => {
  it("rejects a target outside the armory and resumes an interrupted download", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-q-"));
    await initArmory(root);
    const queue = emptyQueue();
    const outside = { ...queue.jobs[0] };
    void outside;
    const bad = {
      id: "bad",
      catalog_id: null,
      state: "queued" as const,
      kind: "http" as const,
      bytes_expected: 10,
      bytes_downloaded: 0,
      target: "../outside.bin",
      commands: [],
      argv: [],
      env: {},
      gated: false,
      error: null,
      attempts: 0,
      created_at: "",
      updated_at: "",
    };
    assert.ok(preflight(root, bad, { freeBytes: 1_000_000, reserveBytes: 0, hfToken: false }).some((error) => error.includes("outside")));
    const gated = { ...bad, target: "weights/loose/x.bin", gated: true, id: "gated" };
    assert.match(preflight(root, gated, { freeBytes: null, reserveBytes: 0, hfToken: false }).join(" "), /gated/);

    const payload = Buffer.alloc(300_000);
    for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
    const expectedHash = createHash("sha256").update(payload).digest("hex");
    const server = createServer((req, res) => {
      const total = payload.length;
      let start = 0;
      const range = req.headers.range;
      if (range) {
        const match = /bytes=(\d+)-/.exec(range);
        start = Number(match?.[1] ?? 0);
        res.writeHead(206, {
          "content-type": "application/octet-stream",
          "content-range": `bytes ${start}-${total - 1}/${total}`,
          "content-length": String(total - start),
          "accept-ranges": "bytes",
        });
      } else {
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(total),
          "accept-ranges": "bytes",
        });
      }
      res.end(payload.subarray(start));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const dest = path.join(root, "weights", "loose", "blob.bin");
    const partial = `${dest}.partial`;
    await writeFile(partial, payload.subarray(0, 80_000));
    const resumed = await downloadFile(`http://127.0.0.1:${port}/blob.bin`, dest);
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.bytes, payload.length);
    assert.equal(resumed.sha256, expectedHash);
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      downloadFile(`http://127.0.0.1:${port}/blob.bin`, path.join(root, "weights", "loose", "other.bin"), { signal: aborted.signal }),
      (error: unknown) => error instanceof DownloadPaused,
    );
    server.close();

    const jobQueue = emptyQueue();
    const catalog = await loadBundledCatalog();
    const item = catalog.items.find((entry) => entry.id === "git:ggml-org/whisper.cpp");
    assert.ok(item);
    const spawned: string[][] = [];
    addCatalogJob(jobQueue, root, item);
    const result = await startQueue({
      root,
      queue: jobQueue,
      reserveBytes: 0,
      hfToken: true,
      freeBytes: 10_000_000_000_000,
      runner: {
        download: downloadFile,
        spawn: async (argv) => {
          spawned.push(argv);
          return 0;
        },
      },
    });
    assert.equal(result.failed.length, 0);
    assert.ok(spawned.some((argv) => argv[0] === "git" && argv[1] === "clone" && argv[2] === "--mirror"));
    const whisper = jobQueue.jobs.find((job) => job.catalog_id === "git:ggml-org/whisper.cpp");
    assert.equal(whisper?.state, "done");

    await appendManifest(root, [{ absolute: dest }]);
    const ok = await verifyArmory(root);
    assert.equal(ok.ok, true);
    assert.equal(ok.missing.length, 0);
    await writeFile(dest, Buffer.from("tampered"));
    const changed = await verifyArmory(root);
    assert.equal(changed.ok, false);
    assert.equal(changed.changed.length, 1);
    assert.equal(changed.changed[0]?.actual_sha256 === expectedHash, false);
    const sums = parseManifest(await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8"));
    assert.equal(sums[0]?.sha256, expectedHash);
  });
});

describe("mcp and api", () => {
  it("refuses queue start without confirm and serves the practical plan", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-mcp-"));
    await initArmory(root);
    const denied = await callMcpTool(root, "ia_queue_start", { dry_run: true });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0]?.text ?? "", /confirm: true/);
    const listed = await handleMcpMessage(root, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const tools = (listed?.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    assert.equal(tools.includes("ia_queue_start"), true);
    assert.equal(tools.includes("ia_scan"), true);
    const allowed = await callMcpTool(root, "ia_queue_start", { confirm: true, dry_run: true });
    assert.equal(allowed.isError, undefined);
    const plan = await callMcpTool(root, "ia_plan", { preset: "128gb", budget: "5tb", masters: "keep" });
    const body = JSON.parse(plan.content[0]?.text ?? "{}") as { totals: { selected_bytes: number } };
    assert.equal(body.totals.selected_bytes, 1_806_660_000_000);

    const httpPlan = await handleApi(root, "GET", "/api/plan", new URLSearchParams(), {});
    assert.equal(httpPlan.status, 200);
    const json = httpPlan.body as { totals: { selected_bytes: number }; preset_totals: { "128gb": number } };
    assert.equal(json.preset_totals["128gb"], 1_806_660_000_000);
    const health = await handleApi(root, "GET", "/api/health", new URLSearchParams(), {});
    assert.equal((health.body as { ok: boolean }).ok, true);
  });

  it("queues the active preset when plan.json is still the empty init file", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-from-plan-"));
    await initArmory(root);
    const placeholder = JSON.parse(await readFile(path.join(root, "plan.json"), "utf8")) as { selected: unknown[] };
    assert.equal(placeholder.selected.length, 0);

    const result = await handleApi(root, "POST", "/api/queue/add", new URLSearchParams(), { from_plan: true });
    assert.equal(result.status, 200);
    const body = result.body as {
      added: number;
      planned: number;
      jobs: Array<{ catalog_id: string | null; state: string }>;
    };
    assert.ok(body.planned > 0);
    assert.equal(body.added, body.planned);
    assert.equal(body.jobs.length, body.planned);
    assert.ok(body.jobs.every((job) => job.state === "queued"));

    const queue = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as {
      jobs: Array<{ catalog_id: string | null }>;
      added?: number;
      planned?: number;
    };
    assert.equal(queue.added, undefined);
    assert.equal(queue.planned, undefined);
    assert.deepEqual(
      queue.jobs.map((job) => job.catalog_id),
      body.jobs.map((job) => job.catalog_id),
    );

    const plan = JSON.parse(await readFile(path.join(root, "plan.json"), "utf8")) as {
      preset: string;
      selected: Array<{ id: string }>;
    };
    assert.equal(plan.preset, "12gb");
    assert.deepEqual(
      plan.selected.map((item) => item.id),
      queue.jobs.map((job) => job.catalog_id),
    );

    const again = await handleApi(root, "POST", "/api/queue/add", new URLSearchParams(), { from_plan: true });
    assert.equal(again.status, 200);
    const againBody = again.body as { added: number; planned: number; jobs: unknown[] };
    assert.equal(againBody.added, 0);
    assert.equal(againBody.planned, body.planned);
    assert.equal(againBody.jobs.length, body.planned);
    const queueAgain = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as { jobs: unknown[] };
    assert.equal(queueAgain.jobs.length, body.planned);
  });

  it("computes a plan when plan.json is missing and keeps an explicit selection", async () => {
    const missingRoot = await mkdtemp(path.join(tmpdir(), "ia-from-plan-missing-"));
    await initArmory(missingRoot);
    await rm(path.join(missingRoot, "plan.json"));
    const missing = await handleApi(missingRoot, "POST", "/api/queue/add", new URLSearchParams(), { from_plan: true });
    assert.equal(missing.status, 200);
    const missingQueue = JSON.parse(await readFile(path.join(missingRoot, "queue.json"), "utf8")) as { jobs: unknown[] };
    const missingPlan = JSON.parse(await readFile(path.join(missingRoot, "plan.json"), "utf8")) as { selected: unknown[] };
    assert.ok(missingQueue.jobs.length > 0);
    assert.equal(missingPlan.selected.length, missingQueue.jobs.length);

    const savedRoot = await mkdtemp(path.join(tmpdir(), "ia-from-plan-saved-"));
    await initArmory(savedRoot);
    const posted = await handleApi(savedRoot, "POST", "/api/plan", new URLSearchParams(), {
      preset: "12gb",
      budget: "5tb",
      masters: "keep",
    });
    assert.equal(posted.status, 200);
    const full = JSON.parse(await readFile(path.join(savedRoot, "plan.json"), "utf8")) as { selected: Array<{ id: string }> };
    assert.ok(full.selected.length > 1);
    const only = full.selected[0];
    assert.ok(only);
    full.selected = [only];
    await writeFile(path.join(savedRoot, "plan.json"), `${JSON.stringify(full, null, 2)}\n`);
    const kept = await handleApi(savedRoot, "POST", "/api/queue/add", new URLSearchParams(), { from_plan: true });
    const keptBody = kept.body as { added: number; planned: number; jobs: Array<{ catalog_id: string | null }> };
    assert.equal(keptBody.planned, 1);
    assert.equal(keptBody.added, 1);
    assert.equal(keptBody.jobs[0]?.catalog_id, only.id);
    const still = JSON.parse(await readFile(path.join(savedRoot, "plan.json"), "utf8")) as { selected: unknown[] };
    assert.equal(still.selected.length, 1);
  });
});
