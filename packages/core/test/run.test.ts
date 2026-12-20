import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { initArmory } from "../src/armory.js";
import { hashFile } from "../src/download.js";
import { addEndpoint, listEndpoints, parseEndpointUrl, removeEndpoint } from "../src/endpoints.js";
import { handleApi } from "../src/api.js";
import {
  formatRunCommand,
  llamaServerArgv,
  ollamaServeArgv,
  ollamaServeEnv,
  planRun,
  scoreGguf,
  scoreRuntimeBinary,
  startRun,
  stopRuns,
  type RunRecord,
} from "../src/run.js";
import { formatManifest } from "../src/verify.js";

const LISTENER = `#!/bin/sh
exec node --input-type=commonjs - "$@" <<'JS'
const net = require("node:net");
function port() {
  const index = process.argv.indexOf("--port");
  if (index !== -1 && process.argv[index + 1]) return Number(process.argv[index + 1]);
  const host = process.env.OLLAMA_HOST || "";
  const match = /:(\\d+)\\s*$/.exec(host);
  return match ? Number(match[1]) : 0;
}
const listenPort = port();
if (!listenPort) process.exit(1);
const server = net.createServer((socket) => socket.end());
server.listen(listenPort, "127.0.0.1");
JS
`;

const GGUF = "hf:unsloth/Qwen4-35B-A3B-GGUF";
const OLLAMA = "ollama:gpt-oss:20b";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function armory(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "ia-run-"));
  await initArmory(root);
  return root;
}

async function writeRel(root: string, rel: string, body: string | Buffer): Promise<void> {
  const absolute = path.join(root, ...rel.split("/"));
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, body);
}

async function baseline(root: string, rels: string[]): Promise<void> {
  const rows = [];
  for (const rel of rels) {
    const absolute = path.join(root, ...rel.split("/"));
    const info = await stat(absolute);
    rows.push({ sha256: await hashFile(absolute), size: info.size, path: rel });
  }
  await writeFile(path.join(root, "manifests", "SHA256SUMS"), formatManifest(rows));
}

describe("runtime selection", () => {
  it("picks the binary for this machine and builds a Windows argv", () => {
    const win = "runtimes/bin/llama.cpp/llama-b13146-bin-win-cuda-12.4-x64/llama-server.exe";
    const mac = "runtimes/bin/llama.cpp/llama-b13146-bin-macos-arm64/llama-server";
    const linux = "runtimes/bin/llama.cpp/llama-b13146-bin-ubuntu-x64/llama-server";
    assert.ok(scoreRuntimeBinary(win, "llama.cpp", "win32", "x64") > scoreRuntimeBinary(linux, "llama.cpp", "win32", "x64"));
    assert.ok(scoreRuntimeBinary(linux, "llama.cpp", "win32", "x64") < 0);
    assert.ok(scoreRuntimeBinary(mac, "llama.cpp", "darwin", "arm64") > scoreRuntimeBinary(win, "llama.cpp", "darwin", "arm64"));
    assert.ok(scoreRuntimeBinary(linux, "llama.cpp", "linux", "x64") > 0);
    assert.ok(scoreRuntimeBinary(mac, "llama.cpp", "linux", "x64") < 0);
    assert.equal(scoreRuntimeBinary("runtimes/bin/ollama/OllamaSetup.exe", "ollama", "win32", "x64"), -100);

    const binary = path.win32.join("D:/IntelligenceArmory", "runtimes", "bin", "llama.cpp", "win", "llama-server.exe");
    const model = path.win32.join("D:/IntelligenceArmory", "weights", "hf", "unsloth", "Qwen4-35B-A3B-GGUF", "UD-Q4_K_XL", "model.gguf");
    assert.deepEqual(llamaServerArgv(binary, model, 8080, "qwen4"), [
      "D:\\IntelligenceArmory\\runtimes\\bin\\llama.cpp\\win\\llama-server.exe",
      "--host",
      "127.0.0.1",
      "--port",
      "8080",
      "-m",
      "D:\\IntelligenceArmory\\weights\\hf\\unsloth\\Qwen4-35B-A3B-GGUF\\UD-Q4_K_XL\\model.gguf",
      "--alias",
      "qwen4",
    ]);
    const ollama = path.win32.join("D:/IntelligenceArmory", "runtimes", "bin", "ollama", "ollama.exe");
    const models = path.win32.join("D:/IntelligenceArmory", "weights", "ollama");
    assert.deepEqual(ollamaServeArgv(ollama), [ollama, "serve"]);
    assert.deepEqual(ollamaServeEnv(models, 11435), {
      OLLAMA_HOST: "127.0.0.1:11435",
      OLLAMA_MODELS: "D:\\IntelligenceArmory\\weights\\ollama",
    });
    const command = formatRunCommand(ollamaServeArgv(ollama), ollamaServeEnv(models, 11435), "win32");
    assert.match(command, /\$env:OLLAMA_HOST = '127\.0\.0\.1:11435'/);
    assert.match(command, /\$env:OLLAMA_MODELS = 'D:\\IntelligenceArmory\\weights\\ollama'/);
    assert.match(command, /& 'D:\\IntelligenceArmory\\runtimes\\bin\\ollama\\ollama\.exe' 'serve'/);
  });

  it("prefers the weight GGUF over mmproj", () => {
    const include = ["UD-Q4_K_XL/*", "mmproj-F16.gguf", "MTP/mtp-Qwen4-35B-A3B-Q8_0.gguf"];
    const weight = scoreGguf("UD-Q4_K_XL/model.gguf", include);
    assert.ok(weight > scoreGguf("mmproj-F16.gguf", include));
    assert.ok(weight > scoreGguf("MTP/mtp-Qwen4-35B-A3B-Q8_0.gguf", include));
    assert.ok(scoreGguf("mmproj-F16.gguf", include) < 0);
  });

  it("parses an oMLX URL the way ollanet stores an openai host", () => {
    const parsed = parseEndpointUrl("http://workstation.local:8000/v1", { kind: "omlx" });
    assert.equal(parsed.url, "http://workstation.local:8000/v1");
    assert.equal(parsed.host, "workstation.local");
    assert.equal(parsed.port, 8000);
    assert.equal(parsed.backend, "openai");
    assert.equal(parsed.kind, "omlx");
    assert.throws(() => parseEndpointUrl("http://workstation.local:8000/v1", { backend: "omlx" }), /openai backend/);
    assert.equal(parseEndpointUrl("http://127.0.0.1:11435").backend, "ollama");
  });
});

describe("ia run", () => {
  it("fails clearly when the runtime or the model is not downloaded or verified", async () => {
    const root = await armory();
    try {
      const runs = JSON.parse(await readFile(path.join(root, "runs.json"), "utf8")) as { schema: string; runs: unknown[] };
      const endpoints = JSON.parse(await readFile(path.join(root, "endpoints.json"), "utf8")) as { schema: string };
      assert.equal(runs.schema, "ia.runs/1");
      assert.deepEqual(runs.runs, []);
      assert.equal(endpoints.schema, "ia.endpoints/1");

      await assert.rejects(planRun(root, { catalogId: GGUF }), /not downloaded: llama-server is not under runtimes\/bin\/llama\.cpp/);
      await assert.rejects(planRun(root, { catalogId: GGUF }), /git:ggml-org\/llama\.cpp:bin/);
      await assert.rejects(planRun(root, { catalogId: GGUF, host: "0.0.0.0" }), /loopback only/);
      await assert.rejects(planRun(root, { catalogId: "hf:unsloth/Qwen4-35B-A3B-MLX-4bit" }), /does not launch|lists mlx-lm/);
      await assert.rejects(planRun(root, { catalogId: GGUF, runtime: "vllm" }), /does not list runtime vllm/);

      await writeRel(root, "runtimes/bin/llama.cpp/llama-b13146-bin-win-cuda-12.4-x64.zip", "zip");
      await assert.rejects(planRun(root, { catalogId: GGUF, platform: "win32" }), /llama-server\.exe/);
      await assert.rejects(planRun(root, { catalogId: GGUF, platform: "win32" }), /llama-b13146-bin-win-cuda-12\.4-x64\.zip/);

      const gguf = "weights/hf/unsloth/Qwen4-35B-A3B-GGUF/UD-Q4_K_XL/model.gguf";
      await writeRel(root, gguf, "GGUF-weight");
      const linuxBin = "runtimes/bin/llama.cpp/llama-b13146-bin-ubuntu-x64/llama-server";
      await writeRel(root, linuxBin, LISTENER);
      await assert.rejects(planRun(root, { catalogId: GGUF }), /not verified: runtimes\/bin\/llama\.cpp\/llama-b13146-bin-ubuntu-x64\/llama-server/);

      await baseline(root, [gguf, linuxBin]);
      const absolute = path.join(root, ...gguf.split("/"));
      await writeFile(absolute, "GGUF-weight-changed");
      await assert.rejects(planRun(root, { catalogId: GGUF }), /not verified:/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("prints the archived llama-server argv and skips mmproj", async () => {
    const root = await armory();
    try {
      const weight = "weights/hf/unsloth/Qwen4-35B-A3B-GGUF/UD-Q4_K_XL/model.gguf";
      const mmproj = "weights/hf/unsloth/Qwen4-35B-A3B-GGUF/mmproj-F16.gguf";
      const ubuntu = "runtimes/bin/llama.cpp/llama-b13146-bin-ubuntu-x64/llama-server";
      const macos = "runtimes/bin/llama.cpp/llama-b13146-bin-macos-arm64/llama-server";
      const win = "runtimes/bin/llama.cpp/llama-b13146-bin-win-cuda-12.4-x64/llama-server.exe";
      await writeRel(root, weight, "GGUF-weight");
      await writeRel(root, mmproj, "mmproj");
      await writeRel(root, ubuntu, LISTENER);
      await writeRel(root, macos, LISTENER);
      await writeRel(root, win, LISTENER);
      await chmod(path.join(root, ...ubuntu.split("/")), 0o755);
      await baseline(root, [weight, mmproj, ubuntu, macos, win]);

      const plan = await planRun(root, { catalogId: GGUF, alias: "qwen4" });
      assert.equal(plan.runtime, "llama.cpp");
      assert.equal(plan.runtime_catalog_id, "git:ggml-org/llama.cpp:bin");
      assert.equal(plan.binary, ubuntu);
      assert.equal(plan.endpoint, "http://127.0.0.1:8080/v1");
      assert.equal(plan.model, "qwen4");
      assert.equal(plan.argv[0], plan.binary_absolute);
      assert.ok(plan.argv.includes("--alias"));
      assert.ok(plan.argv.includes("qwen4"));
      assert.ok(plan.argv.some((arg) => arg.endsWith("model.gguf")));
      assert.equal(plan.argv.some((arg) => arg.includes("mmproj")), false);
      assert.equal(plan.env && Object.keys(plan.env).length, 0);
      assert.match(plan.command, /llama-server/);
      assert.equal(plan.checked.some((row) => row.path === ubuntu && row.check === "sha256"), true);
      const dry = await startRun(root, { catalogId: GGUF, alias: "qwen4", dryRun: true });
      assert.equal("dry_run" in dry && dry.dry_run, true);
      const stored = JSON.parse(await readFile(path.join(root, "runs.json"), "utf8")) as { runs: unknown[] };
      assert.deepEqual(stored.runs, []);

      const windows = await planRun(root, { catalogId: GGUF, alias: "qwen4", platform: "win32", arch: "x64" });
      assert.equal(windows.binary, win);
      assert.match(windows.command, /^& '/);
      assert.match(windows.command, /llama-server\.exe/);
      assert.doesNotMatch(windows.command, /\$env:/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("starts llama-server on loopback, records it, and stops it", async () => {
    const root = await armory();
    const port = await freePort();
    try {
      const weight = "weights/hf/unsloth/Qwen4-35B-A3B-GGUF/UD-Q4_K_XL/model.gguf";
      const ubuntu = "runtimes/bin/llama.cpp/llama-b13146-bin-ubuntu-x64/llama-server";
      await writeRel(root, weight, "GGUF-weight");
      await writeRel(root, ubuntu, LISTENER);
      await chmod(path.join(root, ...ubuntu.split("/")), 0o755);
      await baseline(root, [weight, ubuntu]);

      const started = await startRun(root, {
        catalogId: GGUF,
        alias: "local-qwen",
        port,
        readyTimeoutMs: 5_000,
      });
      assert.equal("state" in started && started.state, "running");
      const run = started as RunRecord;
      assert.equal(run.endpoint, `http://127.0.0.1:${port}/v1`);
      assert.equal(run.binary, ubuntu);
      assert.equal(run.pid != null && run.pid > 0, true);
      assert.equal(await tcp(run.host, run.port), true);
      await assert.rejects(startRun(root, { catalogId: GGUF, port, readyTimeoutMs: 1_000 }), /already running/);

      await addEndpoint(root, {
        name: "workstation",
        url: "http://workstation.local:8000/v1",
        model: "qwen4",
        kind: "omlx",
      });
      const listed = await listEndpoints(root);
      const local = listed.endpoints.find((endpoint) => endpoint.source === "run");
      const remote = listed.endpoints.find((endpoint) => endpoint.name === "workstation");
      assert.ok(local);
      assert.equal(local?.url, `http://127.0.0.1:${port}/v1`);
      assert.equal(local?.backend, "openai");
      assert.equal(local?.kind, "llama-server");
      assert.equal(remote?.backend, "openai");
      assert.equal(remote?.kind, "omlx");
      assert.equal(remote?.host, "workstation.local");
      assert.deepEqual(listed.ollanet.aliases.qwen4, { machine: "workstation", model: "qwen4" });
      assert.equal(listed.ollanet.aliases["local-qwen"]?.model, "local-qwen");
      assert.equal(listed.ollanet.hosts.some((host) => host.backend === "openai" && host.port === 8000 && host.name === "workstation"), true);
      assert.match(listed.note, /ollanet does not read this file/);

      const stopped = await stopRuns(root, run.id);
      assert.equal(stopped.stopped.length, 1);
      assert.equal(stopped.stopped[0]?.state, "stopped");
      await waitClosed(run.host, run.port);
      const after = await listEndpoints(root);
      assert.equal(after.endpoints.some((endpoint) => endpoint.source === "run"), false);
      assert.equal(after.registered.length, 1);
    } finally {
      await stopRuns(root).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("starts the archive Ollama binary and refuses a cloud proxy", async () => {
    const root = await armory();
    const port = await freePort();
    try {
      const binary = "runtimes/bin/ollama/ollama";
      const installer = "runtimes/bin/ollama/OllamaSetup.exe";
      const manifest = "weights/ollama/manifests/registry.ollama.ai/library/gpt-oss/20b";
      const blob = "weights/ollama/blobs/sha256-bbbb";
      const config = "weights/ollama/blobs/sha256-aaaa";
      await writeRel(root, binary, LISTENER);
      await chmod(path.join(root, ...binary.split("/")), 0o755);
      await writeRel(root, installer, "installer");
      await writeRel(root, blob, "blob");
      await writeRel(root, config, "hello");
      await writeRel(
        root,
        manifest,
        JSON.stringify({
          layers: [{ mediaType: "application/vnd.ollama.image.model", digest: "sha256:bbbb", size: 4 }],
          config: { digest: "sha256:aaaa", size: 5 },
        }),
      );
      await baseline(root, [binary, installer, manifest, blob, config]);

      const plan = await planRun(root, { catalogId: OLLAMA, runtime: "ollama", port, alias: "qwen4" });
      assert.equal(plan.runtime, "ollama");
      assert.equal(plan.runtime_catalog_id, "git:ollama/ollama:bin");
      assert.equal(plan.binary, binary);
      assert.deepEqual(plan.argv, [plan.binary_absolute, "serve"]);
      assert.equal(plan.env.OLLAMA_HOST, `127.0.0.1:${port}`);
      assert.equal(plan.env.OLLAMA_MODELS, path.join(root, "weights", "ollama"));
      assert.equal(plan.model, "gpt-oss:20b");
      assert.equal(plan.endpoint, `http://127.0.0.1:${port}/v1`);
      assert.equal(plan.backend, "ollama");

      const started = (await startRun(root, { catalogId: OLLAMA, runtime: "ollama", port, alias: "qwen4", readyTimeoutMs: 5_000 })) as RunRecord;
      assert.equal(started.state, "running");
      assert.equal(await tcp(started.host, started.port), true);
      const view = await listEndpoints(root);
      const row = view.endpoints.find((endpoint) => endpoint.catalog_id === OLLAMA);
      assert.equal(row?.backend, "ollama");
      assert.equal(view.ollanet.aliases.qwen4?.model, "gpt-oss:20b");
      assert.equal(view.ollanet.hosts.find((host) => host.port === port)?.backend, "ollama");
      await stopRuns(root, started.id);

      const cloud = "weights/ollama/manifests/registry.ollama.ai/library/gpt-oss/20b";
      await writeRel(root, cloud, JSON.stringify({ remote_host: "https://ollama.com", layers: [] }));
      await baseline(root, [binary, installer, cloud]);
      await assert.rejects(planRun(root, { catalogId: OLLAMA, runtime: "ollama", port }), /cloud proxy/);
    } finally {
      await stopRuns(root).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("registers and removes a remote endpoint through the API", async () => {
    const root = await armory();
    try {
      const added = await handleApi(root, "POST", "/api/endpoints/add", new URLSearchParams(), {
        name: "workstation",
        url: "http://workstation.local:8000/v1",
        model: "qwen4",
        kind: "omlx",
      });
      assert.equal(added.status, 200);
      const body = added.body as { ollanet: { hosts: Array<{ name: string; backend: string; port: number }>; aliases: Record<string, { machine: string; model: string }> } };
      assert.equal(body.ollanet.hosts[0]?.name, "workstation");
      assert.equal(body.ollanet.hosts[0]?.backend, "openai");
      assert.equal(body.ollanet.hosts[0]?.port, 8000);
      assert.deepEqual(body.ollanet.aliases.qwen4, { machine: "workstation", model: "qwen4" });
      await assert.rejects(
        addEndpoint(root, { name: "workstation", url: "http://workstation.local:8000/v1" }),
        /already registered/,
      );
      const removed = await removeEndpoint(root, "workstation");
      assert.equal(removed.name, "workstation");
      const list = await handleApi(root, "GET", "/api/endpoints", new URLSearchParams(), {});
      assert.equal(list.status, 200);
      const empty = list.body as { endpoints: unknown[]; registered: unknown[] };
      assert.deepEqual(empty.registered, []);
      const missing = await handleApi(root, "POST", "/api/runs/start", new URLSearchParams(), {});
      assert.equal(missing.status, 400);
      assert.match(JSON.stringify(missing.body), /catalog_id/);

      await writeFile(
        path.join(root, "runs.json"),
        `${JSON.stringify({
          schema: "ia.runs/1",
          runs: [{
            id: "run-kiwix-8080",
            catalog_id: "http:kiwix.org/kiwix-tools",
            model: "wikipedia.zim",
            alias: null,
            runtime: "kiwix",
            runtime_catalog_id: "http:kiwix.org/kiwix-tools",
            binary: "runtimes/bin/kiwix-tools/kiwix-serve",
            argv: [],
            env: {},
            host: "127.0.0.1",
            port: 8080,
            endpoint: "http://127.0.0.1:8080/",
            backend: "kiwix",
            kind: "kiwix",
            pid: process.pid,
            state: "running",
            started_at: "2026-12-16T00:00:00.000Z",
            stopped_at: null,
            error: null,
            log: "logs/kiwix-8080.log",
            checked: [],
          }],
        }, null, 2)}\n`,
      );
      const withKiwix = await listEndpoints(root);
      const kiwix = withKiwix.endpoints.find((endpoint) => endpoint.kind === "kiwix");
      assert.equal(kiwix?.backend, "kiwix");
      assert.equal(kiwix?.runtime, "kiwix");
      assert.equal(kiwix?.url, "http://127.0.0.1:8080/");
      assert.equal(withKiwix.ollanet.hosts.some((host) => host.port === 8080), false);
      assert.equal(withKiwix.runs.find((run) => run.id === "run-kiwix-8080")?.state, "running");
      assert.match(withKiwix.note, /kind kiwix/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

function tcp(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(300, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function waitClosed(host: string, port: number): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (!(await tcp(host, port))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${host}:${port} is still accepting connections`);
}
