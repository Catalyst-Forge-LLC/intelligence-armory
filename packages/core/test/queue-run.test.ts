import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { handleApi } from "../src/api.js";
import { initArmory } from "../src/armory.js";
import { writeJson } from "../src/jsonfile.js";
import {
  defaultRunner,
  ensureOllamaListening,
  isQueueRunning,
  ollamaListenTarget,
  queueDone,
  startQueue,
  type QueueFile,
} from "../src/queue.js";
import type { QueueJob } from "../src/types.js";
import { appendManifest, parseManifest } from "../src/verify.js";

const WORKER = `
const fs = require("node:fs");
const path = require("node:path");
const mode = process.env.IA_MODE || "slow";
if (process.env.IA_PID_FILE) fs.writeFileSync(process.env.IA_PID_FILE, String(process.pid));
if (mode === "noise") {
  const out = Buffer.alloc(1024, 97);
  for (let i = 0; i < 256; i++) fs.writeSync(1, out);
  const err = Buffer.alloc(1024, 98);
  for (let i = 0; i < 256; i++) fs.writeSync(2, err);
  fs.writeSync(1, Buffer.from("\\nnoise-done\\n"));
  fs.writeSync(2, Buffer.from("\\nnoise-err-done\\n"));
  process.exit(0);
}
if (mode === "fail") {
  fs.writeSync(2, Buffer.from("reason: missing token\\n"));
  process.exit(2);
}
if (mode === "sleep") {
  setTimeout(() => process.exit(0), Number(process.env.IA_SLEEP_MS || "400"));
} else {
  const file = process.env.IA_PROGRESS_FILE;
  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(8192, 7));
  }
  setInterval(() => {
    process.stdout.write("tick\\n");
  }, 80);
}
`;

function job(id: string, script: string, env: Record<string, string>, target = "weights/loose"): QueueJob {
  return {
    id,
    catalog_id: null,
    state: "queued",
    kind: "git",
    bytes_expected: 8192,
    bytes_downloaded: 0,
    target,
    commands: [],
    argv: [[process.execPath, script]],
    env,
    gated: false,
    last_output: null,
    error: null,
    attempts: 0,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

async function waitFor(check: () => Promise<boolean> | boolean, ms = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error("timed out waiting for queue condition");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("queue runner", () => {
  it("drains noisy stdout and stderr and records why a command failed", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-noise-"));
    await initArmory(root);
    const script = path.join(root, "worker.cjs");
    await writeFile(script, WORKER);
    const queue: QueueFile = {
      schema: "ia.queue/1",
      concurrency: 2,
      jobs: [
        job("noise-a", script, { IA_MODE: "noise" }),
        job("noise-b", script, { IA_MODE: "noise" }),
        job("fail", script, { IA_MODE: "fail" }),
      ],
    };
    const started = Date.now();
    const result = await startQueue({
      root,
      queue,
      reserveBytes: 0,
      hfToken: true,
      freeBytes: 10_000_000_000_000,
      onUpdate: () => writeJson(path.join(root, "queue.json"), queue),
    });
    assert.ok(Date.now() - started < 8_000, "noisy children should exit once their pipes are drained");
    assert.deepEqual(result.failed, ["fail"]);
    for (const id of ["noise-a", "noise-b"]) {
      const done = queue.jobs.find((entry) => entry.id === id);
      assert.equal(done?.state, "done");
      assert.match(done?.last_output ?? "", /noise-/);
    }
    const failed = queue.jobs.find((entry) => entry.id === "fail");
    assert.equal(failed?.state, "failed");
    assert.match(failed?.error ?? "", /exited 2/);
    assert.match(failed?.error ?? "", /reason: missing token/);
    assert.match(failed?.last_output ?? "", /reason: missing token/);
    const saved = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as QueueFile;
    assert.equal(saved.jobs.find((entry) => entry.id === "fail")?.state, "failed");
  });

  it("waits for a command to finish when startQueue is awaited", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-sleep-"));
    await initArmory(root);
    const script = path.join(root, "worker.cjs");
    await writeFile(script, WORKER);
    const queue: QueueFile = {
      schema: "ia.queue/1",
      concurrency: 1,
      jobs: [job("sleep", script, { IA_MODE: "sleep", IA_SLEEP_MS: "350" })],
    };
    const started = Date.now();
    await startQueue({ root, queue, reserveBytes: 0, hfToken: true, freeBytes: 10_000_000_000_000 });
    assert.ok(Date.now() - started >= 300);
    assert.equal(queue.jobs[0]?.state, "done");
  });

  it("starts in the background, publishes live progress, and pause stops the child", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-live-"));
    await initArmory(root);
    const config = JSON.parse(await readFile(path.join(root, "armory.json"), "utf8")) as { budget: { reserve_bytes: number } };
    config.budget.reserve_bytes = 0;
    await writeJson(path.join(root, "armory.json"), config);
    const script = path.join(root, "worker.cjs");
    await writeFile(script, WORKER);
    const progress = path.join(root, "weights", "loose", "progress.bin");
    const pidFile = path.join(root, "logs", "child.pid");
    const queue: QueueFile = {
      schema: "ia.queue/1",
      concurrency: 1,
      jobs: [job("slow", script, { IA_MODE: "slow", IA_PROGRESS_FILE: progress, IA_PID_FILE: pidFile })],
    };
    await writeJson(path.join(root, "queue.json"), queue);
    let pid = 0;
    try {
      const started = Date.now();
      const response = await handleApi(root, "POST", "/api/queue/start", new URLSearchParams(), { confirm: true });
      assert.ok(Date.now() - started < 1_500, "queue start must return before the download finishes");
      assert.equal(response.status, 202);
      const body = response.body as { running: boolean; already_running: boolean; queue: QueueFile };
      assert.equal(body.running, true);
      assert.equal(body.already_running, false);
      assert.equal(body.queue.jobs[0]?.state, "running");

      await waitFor(async () => {
        const live = await handleApi(root, "GET", "/api/queue", new URLSearchParams(), {});
        const current = (live.body as QueueFile).jobs[0];
        const text = await readFile(path.join(root, "queue.json"), "utf8");
        const disk = JSON.parse(text) as QueueFile;
        assert.equal(Array.isArray(disk.jobs), true);
        return Boolean(current && current.state === "running" && (current.last_output ?? "").includes("tick") && current.bytes_downloaded >= 8192);
      });

      const again = await handleApi(root, "POST", "/api/queue/start", new URLSearchParams(), { confirm: true });
      assert.equal(again.status, 200);
      assert.equal((again.body as { already_running: boolean }).already_running, true);
      assert.equal(isQueueRunning(root), true);

      pid = Number(await readFile(pidFile, "utf8"));
      assert.equal(alive(pid), true);
      const paused = await handleApi(root, "POST", "/api/queue/pause", new URLSearchParams(), {});
      assert.equal(paused.status, 200);
      assert.equal((paused.body as QueueFile).jobs[0]?.state, "paused");
      await waitFor(() => !alive(pid));
      const partial = await readFile(progress);
      assert.ok(partial.length >= 8192);
      await queueDone(root);
      assert.equal(isQueueRunning(root), false);
      const after = JSON.parse(await readFile(path.join(root, "queue.json"), "utf8")) as QueueFile;
      assert.equal(after.jobs[0]?.state, "paused");
      assert.equal(after.jobs[0]?.error, null);
    } finally {
      try {
        await handleApi(root, "POST", "/api/queue/pause", new URLSearchParams(), {});
      } catch {
        /* already paused */
      }
      if (pid && alive(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      }
      await queueDone(root);
    }
  });

  it("reports a missing downloader instead of exiting with an empty error", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-missing-"));
    const missing = path.join(root, "hf");
    await assert.rejects(
      defaultRunner().spawn([missing, "download", "org/model"], {}, root),
      /Command not found: .*hf/,
    );
  });

  it("waits for the archive Ollama port and does not spawn when it is already up", async () => {
    assert.deepEqual(ollamaListenTarget({ OLLAMA_HOST: "http://127.0.0.1:11435" }), { host: "127.0.0.1", port: 11435 });
    const ready = net.createServer();
    await new Promise<void>((resolve) => ready.listen(0, "127.0.0.1", () => resolve()));
    const readyPort = (ready.address() as net.AddressInfo).port;
    let launched = false;
    try {
      await ensureOllamaListening({
        env: { OLLAMA_HOST: `127.0.0.1:${readyPort}` },
        probeTimeoutMs: 400,
        launch: () => {
          launched = true;
        },
      });
      assert.equal(launched, false);

      const hold = net.createServer();
      await new Promise<void>((resolve) => hold.listen(0, "127.0.0.1", () => resolve()));
      const coldPort = (hold.address() as net.AddressInfo).port;
      await new Promise<void>((resolve) => hold.close(() => resolve()));
      const servers: net.Server[] = [];
      await ensureOllamaListening({
        env: { OLLAMA_HOST: `127.0.0.1:${coldPort}` },
        probeTimeoutMs: 150,
        readyTimeoutMs: 2_000,
        launch: () => {
          launched = true;
          const server = net.createServer();
          servers.push(server);
          server.listen(coldPort, "127.0.0.1");
        },
      });
      assert.equal(launched, true);
      for (const server of servers) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }

      await assert.rejects(
        ensureOllamaListening({
          env: { OLLAMA_HOST: "127.0.0.1:9" },
          probeTimeoutMs: 80,
          readyTimeoutMs: 300,
          launch: () => ({
            error: () => new Error("Command not found: ollama. Install it, or use --dry-run to review the command."),
          }),
        }),
        /Command not found: ollama/,
      );
    } finally {
      await new Promise<void>((resolve) => ready.close(() => resolve()));
    }
  });

  it("keeps queue.json and the manifest valid when writes overlap", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-lock-"));
    await initArmory(root);
    const file = path.join(root, "queue.json");
    const value = { n: 0, items: [] as number[] };
    await Promise.all(Array.from({ length: 20 }, (_item, index) => {
      value.n = index;
      value.items.push(index);
      return writeJson(file, value);
    }));
    const parsed = JSON.parse(await readFile(file, "utf8")) as { n: number; items: number[] };
    assert.equal(parsed.n, 19);
    assert.equal(parsed.items.length, 20);

    const files: string[] = [];
    for (let index = 0; index < 6; index++) {
      const target = path.join(root, "weights", "loose", `part-${index}.bin`);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(`part-${index}`));
      files.push(target);
    }
    await Promise.all(files.map((target) => appendManifest(root, [{ absolute: target }])));
    const rows = parseManifest(await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8"));
    assert.equal(rows.length, files.length);
    assert.equal(new Set(rows.map((row) => row.path)).size, files.length);
  });
});
