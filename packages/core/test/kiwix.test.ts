import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, truncate, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { initArmory } from "../src/armory.js";
import { loadBundledCatalog } from "../src/catalog.js";
import { commandsForItem } from "../src/commands.js";
import { hashFile } from "../src/download.js";
import {
  KIWIX_CATALOG_ID,
  KIWIX_HOST,
  listKiwix,
  planKiwix,
  scoreKiwixBinary,
  startKiwix,
  stopKiwix,
} from "../src/kiwix.js";
import type { RunRecord } from "../src/types.js";
import { decideHardware, makePlan, PRESETS } from "../src/plan.js";
import { addCatalogJob, emptyQueue } from "../src/queue.js";
import { formatManifest, type ManifestRow } from "../src/verify.js";
import { parseBytes } from "../src/units.js";
import net from "node:net";

const SERVE = `#!/usr/bin/env node
const fs = require("node:fs");
const net = require("node:net");
const args = process.argv.slice(2);
fs.writeFileSync(process.argv[1] + ".argv.json", JSON.stringify(args));
const flag = args.find((arg) => arg.startsWith("--port="));
if (!flag) process.exit(2);
const port = Number(flag.slice("--port=".length));
net.createServer().listen(port, "127.0.0.1");
`;

const MANAGE = `#!/usr/bin/env node
const fs = require("node:fs");
const [lib, action, ...zims] = process.argv.slice(2);
if (action !== "add") process.exit(2);
fs.writeFileSync(lib, zims.join("\\n") + "\\n");
`;

describe("kiwix catalog entry", () => {
  it("archives kiwix-tools for Linux, macOS, and Windows without changing the 1.81 TB plan", async () => {
    const catalog = await loadBundledCatalog();
    const item = catalog.items.find((entry) => entry.id === KIWIX_CATALOG_ID);
    assert.ok(item);
    assert.equal(item.kind, "runtime");
    assert.equal(item.recommended, false);
    assert.deepEqual(item.presets, ["unlimited"]);
    assert.equal(item.bytes, 81_571_213);
    assert.equal(item.source.type, "http");
    assert.equal(item.source.dest, "kiwix-tools");
    const files = item.source.files ?? [];
    assert.deepEqual(files.map((file) => file.filename), [
      "kiwix-tools_linux-x86_64-3.8.2.tar.gz",
      "kiwix-tools_linux-aarch64-3.8.2.tar.gz",
      "kiwix-tools_macos-arm64-3.8.2.tar.gz",
      "kiwix-tools_macos-x86_64-3.8.2.tar.gz",
      "kiwix-tools_win-x86_64-3.8.1.zip",
    ]);
    assert.equal(files.reduce((sum, file) => sum + file.bytes, 0), item.bytes);
    assert.ok(files.every((file) => file.md5_url?.endsWith(".md5")));
    const chosen = PRESETS.filter((preset) => decideHardware(item, preset, "keep").state === "selected").map((preset) => preset.id);
    assert.deepEqual(item.presets, chosen);
    const plan = makePlan(catalog, { preset: "128gb", budgetBytes: parseBytes("5tb"), masters: "keep" });
    assert.equal(plan.totals.selected_bytes, 1_806_660_000_000);
    assert.equal(plan.selected.some((row) => row.id === KIWIX_CATALOG_ID), false);
    const unlimited = makePlan(catalog, { preset: "unlimited", budgetBytes: parseBytes("8tb"), masters: "keep" });
    assert.equal(unlimited.selected.some((row) => row.id === KIWIX_CATALOG_ID), true);

    const root = await mkdtemp(path.join(tmpdir(), "ia-kiwix-cat-"));
    try {
      const commands = commandsForItem(root, item);
      assert.equal(commands.length, 5);
      assert.deepEqual(commands[0]?.argv.slice(0, 5), ["curl", "-L", "--continue-at", "-", "-o"]);
      assert.match(commands[0]?.argv[5] ?? "", /runtimes[/\\]bin[/\\]kiwix-tools[/\\]kiwix-tools_linux-x86_64-3\.8\.2\.tar\.gz$/);
      const queue = emptyQueue();
      addCatalogJob(queue, root, item);
      assert.equal(queue.jobs.length, 5);
      assert.ok(queue.jobs.every((job) => job.kind === "http" && job.catalog_id === KIWIX_CATALOG_ID && job.argv.length === 0));
      assert.match(queue.jobs[0]?.target ?? "", /^runtimes\/bin\/kiwix-tools\//);
      assert.match(queue.jobs[4]?.md5_url ?? "", /win-x86_64-3\.8\.1\.zip\.md5$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("prefers the archive that matches this machine and does not launch a tarball", () => {
    const extracted = "runtimes/bin/kiwix-tools/kiwix-tools_linux-x86_64-3.8.2/kiwix-serve";
    const other = "runtimes/bin/kiwix-tools/kiwix-serve";
    const archive = "runtimes/bin/kiwix-tools/kiwix-tools_linux-x86_64-3.8.2.tar.gz";
    const windows = "runtimes/bin/kiwix-tools/kiwix-tools_win-x86_64-3.8.1/kiwix-serve.exe";
    assert.ok(scoreKiwixBinary(extracted, "serve", "linux", "x64") > scoreKiwixBinary(other, "serve", "linux", "x64"));
    assert.equal(scoreKiwixBinary(archive, "serve", "linux", "x64"), 0);
    assert.equal(scoreKiwixBinary(windows, "serve", "linux", "x64"), 0);
    assert.ok(scoreKiwixBinary(windows, "serve", "win32", "x64") > 0);
    assert.ok(scoreKiwixBinary("runtimes/bin/kiwix-tools/kiwix-tools_macos-arm64-3.8.2/kiwix-manage", "manage", "darwin", "arm64") > 0);
  });
});

describe("ia kiwix", () => {
  it("refuses any host other than 127.0.0.1", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-kiwix-host-"));
    try {
      await initArmory(root);
      await assert.rejects(planKiwix(root, { host: "0.0.0.0" }), /127\.0\.0\.1 only/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("plans a verified library, starts it, lists it, and stops it", async () => {
    if (process.platform === "win32") return;
    const root = await mkdtemp(path.join(tmpdir(), "ia-kiwix-run-"));
    const port = 41221;
    try {
      await initArmory(root);
      const mini = path.join(root, "knowledge", "zim", "wikipedia_en_all_mini", "mini.zim");
      const other = path.join(root, "knowledge", "zim", "wikivoyage_en_all_maxi", "voyage.zim");
      const binDir = path.join(root, "runtimes", "bin", "kiwix-tools", "kiwix-tools_linux-x86_64-3.8.2");
      await mkdir(path.dirname(mini), { recursive: true });
      await mkdir(path.dirname(other), { recursive: true });
      await mkdir(binDir, { recursive: true });
      await writeFile(mini, "mini-zim");
      await writeFile(other, "voyage-zim");
      await writeFile(path.join(root, "runtimes", "bin", "kiwix-tools", "kiwix-tools_linux-x86_64-3.8.2.tar.gz"), "not-a-binary");
      const serve = path.join(binDir, "kiwix-serve");
      const manage = path.join(binDir, "kiwix-manage");
      await writeFile(serve, SERVE);
      await writeFile(manage, MANAGE);
      await chmod(serve, 0o755);
      await chmod(manage, 0o755);
      await writeManifest(root, [serve, manage, mini, other]);
      await writeFile(path.join(root, "runs.json"), JSON.stringify({
        schema: "ia.runs/1",
        runs: [{ id: "run-llama-8080", runtime: "llama.cpp", kind: "llama-server", state: "stopped", host: "127.0.0.1", port: 8080, pid: null, endpoint: "http://127.0.0.1:8080/v1" }],
      }));

      await assert.rejects(planKiwix(root, { port, host: "10.0.0.8" }), /127\.0\.0\.1 only/);
      const preview = await planKiwix(root, { port, dryRun: true });
      assert.equal(preview.dry_run, true);
      assert.deepEqual(preview.argv.slice(1, 3), [`--address=${KIWIX_HOST}`, `--port=${port}`]);
      assert.equal(preview.argv[3], "--library");
      assert.match(preview.argv[4] ?? "", /logs[/\\]kiwix-library\.xml$/);
      assert.equal(preview.argv.includes("--daemon"), false);
      assert.equal(preview.manage_argv?.[2], "add");
      assert.equal(preview.zims.length, 2);
      assert.equal(await exists(path.join(root, "logs", "kiwix-library.xml")), false);

      const subset = await planKiwix(root, { port, packs: ["zim:wikipedia_en_all_mini"], library: false });
      assert.deepEqual(subset.zims, ["knowledge/zim/wikipedia_en_all_mini/mini.zim"]);
      assert.equal(subset.manage_argv, null);
      assert.equal(subset.argv.includes("--library"), false);
      assert.equal(subset.argv.at(-1)?.endsWith("mini.zim"), true);

      const started = await startKiwix(root, { port, packs: ["zim:wikipedia_en_all_mini"], timeoutMs: 5_000 });
      assert.equal("pid" in started, true);
      const run = started as RunRecord;
      assert.equal(run.state, "running");
      assert.equal(run.kind, "kiwix");
      assert.equal(run.backend, "kiwix");
      assert.equal(run.endpoint, `http://127.0.0.1:${port}/`);
      assert.equal(await listening(port), true);
      const argv = JSON.parse(await readFile(`${serve}.argv.json`, "utf8")) as string[];
      assert.deepEqual(argv.slice(0, 2), [`--address=${KIWIX_HOST}`, `--port=${port}`]);
      assert.equal(argv[2], "--library");
      const library = await readFile(path.join(root, "logs", "kiwix-library.xml"), "utf8");
      assert.match(library, /mini\.zim/);
      assert.doesNotMatch(library, /voyage\.zim/);
      const saved = JSON.parse(await readFile(path.join(root, "runs.json"), "utf8")) as { runs: Array<{ id: string; state: string }> };
      assert.equal(saved.runs.some((row) => row.id === "run-llama-8080" && row.state === "stopped"), true);
      const listed = await listKiwix(root);
      assert.equal(listed.runs.some((row) => row.id === run.id && row.state === "running"), true);
      await assert.rejects(startKiwix(root, { port: port + 1, timeoutMs: 1_000 }), /already running/);

      const stopped = await stopKiwix(root, run.id);
      assert.equal(stopped.stopped.length, 1);
      assert.equal(stopped.stopped[0]?.state, "stopped");
      await waitClosed(port);
      const after = await listKiwix(root);
      assert.equal(after.runs.find((row) => row.id === run.id)?.state, "stopped");
    } finally {
      await stopKiwix(root).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not start a binary that is missing, unverified, or the wrong size", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-kiwix-verify-"));
    try {
      await initArmory(root);
      const zim = path.join(root, "knowledge", "zim", "note.zim");
      await mkdir(path.dirname(zim), { recursive: true });
      await writeFile(zim, "zim");
      await assert.rejects(planKiwix(root, { library: false }), /not downloaded: kiwix-serve/);

      const binDir = path.join(root, "runtimes", "bin", "kiwix-tools");
      await mkdir(binDir, { recursive: true });
      const name = process.platform === "win32" ? "kiwix-serve.exe" : "kiwix-serve";
      const serve = path.join(binDir, name);
      await writeFile(serve, "binary");
      await assert.rejects(planKiwix(root, { library: false }), /not verified: .*kiwix-serve/);

      await writeManifest(root, [serve, zim], { [rel(root, serve)]: { sha256: "a".repeat(64), size: 6 } });
      await assert.rejects(planKiwix(root, { library: false }), /does not match manifests\/SHA256SUMS|is 6 bytes/);

      const big = path.join(root, "knowledge", "zim", "wide.zim");
      await writeFile(big, "");
      await truncate(big, 64 * 1024 * 1024 + 1);
      const info = await stat(big);
      const sha = await hashFile(serve);
      const serveInfo = await stat(serve);
      await writeManifest(root, [], {
        [rel(root, serve)]: { sha256: sha, size: serveInfo.size },
        [rel(root, big)]: { sha256: "b".repeat(64), size: info.size },
      });
      const sized = await planKiwix(root, { library: false, zims: [rel(root, big)] });
      assert.equal(sized.checked.find((row) => row.path.endsWith("wide.zim"))?.check, "size");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

function rel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join("/");
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function writeManifest(root: string, files: string[], overrides: Record<string, { sha256: string; size: number }> = {}): Promise<void> {
  const rows: ManifestRow[] = [];
  for (const file of files) {
    const sha256 = await hashFile(file);
    const info = await stat(file);
    rows.push({ sha256, size: info.size, path: rel(root, file) });
  }
  for (const [file, row] of Object.entries(overrides)) {
    const index = rows.findIndex((candidate) => candidate.path === file);
    const next = { sha256: row.sha256, size: row.size, path: file };
    if (index >= 0) rows[index] = next;
    else rows.push(next);
  }
  await writeFile(path.join(root, "manifests", "SHA256SUMS"), formatManifest(rows));
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (open: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

async function waitClosed(port: number): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (!(await listening(port))) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`port ${port} stayed open`);
}
