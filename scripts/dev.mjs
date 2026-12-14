#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, realpathSync, watch } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";

/** @type {Set<{ child: import("node:child_process").ChildProcess, group: boolean }>} */
const children = new Set();
let shuttingDown = false;
/** True while the API child is being replaced so its exit does not stop Vite. */
let replacingApi = false;
/** @type {{ child: import("node:child_process").ChildProcess, group: boolean } | null} */
let apiService = null;

/** TypeScript sources that compile into the API `pnpm dev` actually runs. */
export function isServerSource(filename) {
  if (!filename) return false;
  const base = filename.split(/[/\\]/).pop() ?? filename;
  return base.endsWith(".ts") && !base.endsWith(".d.ts");
}

/**
 * @param {string} host
 * @param {number | string} port
 */
export function formatOrigin(host, port) {
  const hostname = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${hostname}:${port}`;
}

/**
 * @param {string} name
 * @param {string | undefined} raw
 * @param {number} fallback
 */
export function parsePort(name, raw, fallback) {
  const value = raw === undefined ? String(fallback) : raw;
  if (!/^[0-9]+$/.test(value)) {
    throw new Error(`${name} must be a TCP port between 1 and 65535`);
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a TCP port between 1 and 65535`);
  }
  return port;
}

/**
 * IA_ROOT, otherwise the nearest armory.json above cwd, otherwise `<repo>/.ia-dev`.
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, repoRoot: string, exists: (file: string) => boolean }} options
 */
export function resolveDevRoot(options) {
  if (options.env.IA_ROOT) return path.resolve(options.env.IA_ROOT);
  let dir = path.resolve(options.cwd);
  for (;;) {
    if (options.exists(path.join(dir, "armory.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.join(path.resolve(options.repoRoot), ".ia-dev");
}

/**
 * @param {string} packageDir
 * @param {string} relativePath
 */
function packageBin(packageDir, relativePath) {
  const file = path.join(packageDir, "node_modules", relativePath);
  if (!existsSync(file)) {
    throw new Error(`Missing ${file}. Run pnpm install from the repo root.`);
  }
  return file;
}

/**
 * @param {{ child: import("node:child_process").ChildProcess, group: boolean }} record
 * @param {NodeJS.Signals} signal
 */
function killRecord(record, signal) {
  const { child, group } = record;
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (isWindows) {
    const result = spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    });
    if (result.error) {
      try {
        child.kill(signal);
      } catch {
        // already gone
      }
    }
    return;
  }
  if (group) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall through when the pid is not a process-group leader.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // already gone
  }
}

/**
 * @param {number} code
 */
async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const record of [...children]) killRecord(record, "SIGTERM");
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const alive = [...children].some((record) => record.child.exitCode === null && record.child.signalCode === null);
    if (!alive) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  for (const record of [...children]) {
    if (record.child.exitCode === null && record.child.signalCode === null) killRecord(record, "SIGKILL");
  }
  process.exit(code);
}

function requestStop() {
  void shutdown(0);
}

/**
 * @param {string} label
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string, env?: NodeJS.ProcessEnv }} options
 */
function run(label, command, args, options) {
  return new Promise((resolve, reject) => {
    if (shuttingDown) {
      reject(new Error("interrupted"));
      return;
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: "inherit",
      windowsHide: true,
    });
    const record = { child, group: false };
    children.add(record);
    const finish = (error) => {
      children.delete(record);
      if (error) reject(error);
      else resolve(undefined);
    };
    child.on("error", (error) => finish(error));
    child.on("exit", (code, signal) => {
      if (shuttingDown) {
        finish(new Error("interrupted"));
        return;
      }
      if (code === 0) finish();
      else finish(new Error(`${label} exited with ${signal ?? code}`));
    });
  });
}

/**
 * @param {string} name
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string, env?: NodeJS.ProcessEnv }} options
 * @param {{ restartable?: boolean }} behavior
 */
function spawnService(name, command, args, options, behavior = {}) {
  const group = !isWindows;
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ["ignore", "inherit", "inherit"],
    detached: group,
    windowsHide: true,
  });
  const record = { child, group };
  children.add(record);
  if (behavior.restartable) apiService = record;
  child.on("error", (error) => {
    process.stderr.write(`${name}: ${error.message}\n`);
    void shutdown(1);
  });
  child.on("exit", (code, signal) => {
    children.delete(record);
    if (apiService === record) apiService = null;
    if (shuttingDown || (behavior.restartable && replacingApi)) return;
    process.stderr.write(`${name} exited (${signal ?? code})\n`);
    void shutdown(code === 0 ? 0 : (code ?? 1));
  });
  return child;
}

/**
 * @param {{ child: import("node:child_process").ChildProcess, group: boolean }} record
 */
async function waitForExit(record) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (record.child.exitCode !== null || record.child.signalCode !== null) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  killRecord(record, "SIGKILL");
  const forced = Date.now() + 2000;
  while (Date.now() < forced) {
    if (record.child.exitCode !== null || record.child.signalCode !== null) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * @param {string} url
 * @param {import("node:child_process").ChildProcess} child
 */
async function waitForHttp(url, child) {
  const deadline = Date.now() + 30_000;
  let lastError = "not up";
  while (Date.now() < deadline) {
    if (shuttingDown) throw new Error("interrupted");
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`API server exited before ${url} was ready`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) {
        await response.body?.cancel();
        return;
      }
      await response.body?.cancel();
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      if (shuttingDown) throw new Error("interrupted");
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${url} (${lastError})`);
}

async function main() {
  process.on("SIGINT", requestStop);
  process.on("SIGTERM", requestStop);
  if (isWindows) process.on("SIGBREAK", requestStop);
  else process.on("SIGHUP", requestStop);

  const host = process.env.IA_HOST || "127.0.0.1";
  const port = parsePort("IA_PORT", process.env.IA_PORT, 7788);
  const webHost = process.env.IA_WEB_HOST || "127.0.0.1";
  const webPort = parsePort("IA_WEB_PORT", process.env.IA_WEB_PORT, 5173);
  const origin = process.env.IA_API_ORIGIN?.replace(/\/$/, "") || formatOrigin(host, port);
  const env = {
    ...process.env,
    IA_HOST: host,
    IA_PORT: String(port),
    IA_WEB_HOST: webHost,
    IA_WEB_PORT: String(webPort),
    IA_API_ORIGIN: origin,
  };

  const tsc = packageBin(path.join(repoRoot, "packages/core"), path.join("typescript", "bin", "tsc"));
  const tscCli = packageBin(path.join(repoRoot, "packages/cli"), path.join("typescript", "bin", "tsc"));
  const buildServer = async () => {
    process.stderr.write("Building @ia/core and @ia/cli\n");
    await run("build @ia/core", process.execPath, [tsc, "-p", path.join(repoRoot, "packages/core", "tsconfig.json")], {
      cwd: repoRoot,
      env,
    });
    await run("build @ia/cli", process.execPath, [tscCli, "-p", path.join(repoRoot, "packages/cli", "tsconfig.json")], {
      cwd: repoRoot,
      env,
    });
  };
  await buildServer();
  if (shuttingDown) return;

  const armoryRoot = resolveDevRoot({
    cwd: process.cwd(),
    env: process.env,
    repoRoot,
    exists: (file) => existsSync(file),
  });
  const cli = path.join(repoRoot, "packages", "cli", "dist", "main.js");
  if (!existsSync(path.join(armoryRoot, "armory.json"))) {
    process.stderr.write(`No armory.json found. Initializing a dev armory at ${armoryRoot}\n`);
    await run("ia init", process.execPath, [cli, "init", "--root", armoryRoot], { cwd: repoRoot, env });
  }
  if (shuttingDown) return;

  const webOrigin = formatOrigin(webHost, webPort);
  process.stderr.write(`Intelligence Armory dev\n  armory  ${armoryRoot}\n  api     ${origin}\n  web     ${webOrigin}\n`);

  const webDir = path.join(repoRoot, "apps", "web");
  const svelteKit = packageBin(webDir, path.join("@sveltejs", "kit", "svelte-kit.js"));
  await run("svelte-kit sync", process.execPath, [svelteKit, "sync"], { cwd: webDir, env });
  if (shuttingDown) return;

  const apiArgs = [
    cli,
    "serve",
    "--api-only",
    "--host",
    host,
    "--port",
    String(port),
    "--root",
    armoryRoot,
  ];
  const startApi = () => spawnService("api", process.execPath, apiArgs, { cwd: repoRoot, env }, { restartable: true });
  let api = startApi();
  await waitForHttp(`${origin}/api/health`, api);
  if (shuttingDown) return;

  const vite = packageBin(webDir, path.join("vite", "bin", "vite.js"));
  spawnService("web", process.execPath, [
    vite,
    "dev",
    "--host",
    webHost,
    "--port",
    String(webPort),
    "--strictPort",
  ], { cwd: webDir, env });

  let reloadTimer;
  let rebuilding = false;
  let reloadQueued = false;
  const reloadApi = async () => {
    if (shuttingDown) return;
    if (rebuilding) {
      reloadQueued = true;
      return;
    }
    rebuilding = true;
    try {
      await buildServer();
      if (shuttingDown) return;
      const previous = apiService;
      replacingApi = true;
      if (previous) {
        killRecord(previous, "SIGTERM");
        await waitForExit(previous);
      }
      replacingApi = false;
      if (shuttingDown) return;
      process.stderr.write("Restarting API\n");
      api = startApi();
      await waitForHttp(`${origin}/api/health`, api);
      process.stderr.write("API restarted\n");
    } catch (error) {
      replacingApi = false;
      if (!shuttingDown) {
        process.stderr.write(`API reload failed: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    } finally {
      rebuilding = false;
      if (reloadQueued && !shuttingDown) {
        reloadQueued = false;
        void reloadApi();
      }
    }
  };
  const scheduleReload = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      void reloadApi();
    }, 300);
  };
  for (const dir of [path.join(repoRoot, "packages", "core", "src"), path.join(repoRoot, "packages", "cli", "src")]) {
    try {
      watch(dir, { recursive: true }, (_event, filename) => {
        const name = filename == null ? "" : String(filename);
        if (!isServerSource(name)) return;
        process.stderr.write(`API source changed (${name}). Rebuilding.\n`);
        scheduleReload();
      });
    } catch (error) {
      process.stderr.write(`Not watching ${dir}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const self = realpathSync(fileURLToPath(import.meta.url));
    const given = realpathSync(path.resolve(entry));
    if (isWindows) return self.toLowerCase() === given.toLowerCase();
    return self === given;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().catch((error) => {
    if (shuttingDown) return;
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    void shutdown(1);
  });
}
