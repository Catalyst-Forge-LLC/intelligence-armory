import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { access, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { initArmory, loadArmory, readQueue } from "../src/armory.js";
import { heldModels } from "../src/ask-models.js";
import { builtInCommand, hubMatch } from "../src/builtin-downloads.js";
import { carryDone, carryJob, choosePicks, planCarry, startCarry, type CarryItem } from "../src/carry.js";
import { loadBundledCatalog } from "../src/catalog.js";
import { downloadFile } from "../src/download.js";
import { hardwareFromProbe } from "../src/hardware.js";
import { readJson, writeJson } from "../src/jsonfile.js";
import { kitProgress, NEEDS, parseNeeds, pickModel, planKit, startKit } from "../src/kit.js";
import { loadBundledPacks } from "../src/packs.js";
import { applyRefresh, checkRefresh, refreshStatus } from "../src/refresh.js";
import { machineFrom, openTools, prepareTools, toolBinary, toolsFor, unpackArgv } from "../src/tools.js";
import type { PacksFile } from "../src/types.js";
import { appendManifestTree } from "../src/verify.js";

const gb = 1_000_000_000;
const computer = (ram: number, vram = 0, platform = "win32", arch = "x64") =>
  hardwareFromProbe({ platform, arch, cpuCount: 8, ramBytes: ram * gb, gpus: vram ? [{ name: "GPU", vramBytes: vram * gb }] : [] });
const sha = (body: string | Buffer) => createHash("sha256").update(body).digest("hex");
const there = (file: string) => access(file).then(() => true, () => false);

let root = "";
beforeEach(async () => {
  root = path.join(await mkdtemp(path.join(tmpdir(), "ia-simple-")), "armory");
  await initArmory(root);
});
afterEach(async () => {
  await rm(path.dirname(root), { recursive: true, force: true });
});

describe("downloads with nothing installed", () => {
  let server: Server;
  let base = "";
  const seen: Array<{ url: string; auth: string | undefined }> = [];
  const weights = "weights";
  before(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? "";
      seen.push({ url, auth: req.headers.authorization });
      if (url.startsWith("/api/models/org/repo/tree/")) {
        res.setHeader("content-type", "application/json");
        if (!url.includes("cursor")) {
          res.setHeader("link", `<${base}/api/models/org/repo/tree/main?cursor=2>; rel="next"`);
          res.end(JSON.stringify([{ type: "directory", path: "sub" }, { type: "file", path: "sub/model-Q4.gguf", size: 7, lfs: { oid: sha(weights), size: 7 } }, { type: "file", path: "other-Q8.gguf", size: 3 }]));
        } else res.end(JSON.stringify([{ type: "file", path: "bad-Q4.gguf", size: 7, lfs: { oid: sha("else"), size: 7 } }]));
      } else if (!url.startsWith("/cdn") && (url.includes("/resolve/") || url.includes("/releases/download/"))) {
        res.writeHead(302, { location: `/cdn${url}` }).end();
      } else if (url === "/away") {
        // Another name for the same server, so the host differs.
        res.writeHead(302, { location: `${base.replace("127.0.0.1", "localhost")}/cdn/x` }).end();
      } else if (url === "/loop") res.writeHead(302, { location: "/loop" }).end();
      else res.end(weights);
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(() => server.close());

  it("follows redirects and keeps the token at home", async () => {
    await downloadFile(`${base}/away`, path.join(root, "x"), { headers: { authorization: "Bearer secret" } });
    assert.equal(await readFile(path.join(root, "x"), "utf8"), weights);
    assert.equal(seen.find((row) => row.url === "/away")?.auth, "Bearer secret");
    assert.equal(seen.find((row) => row.url === "/cdn/x")?.auth, undefined);
    await assert.rejects(downloadFile(`${base}/loop`, path.join(root, "y")), /too many redirects/);
  });
  it("stands in for hf only when hf is missing", async () => {
    const dest = path.join(root, "weights", "hf", "org", "repo");
    const argv = ["hf", "download", "org/repo", "--revision", "main", "--local-dir", dest, "--include", "sub/*Q4*"];
    assert.equal(builtInCommand(argv, { installed: () => true }), null);
    assert.equal(await builtInCommand(argv, { installed: () => false, hub: base })?.(root), 0);
    assert.equal(await readFile(path.join(dest, "sub", "model-Q4.gguf"), "utf8"), weights);
    assert.equal(await there(path.join(dest, "other-Q8.gguf")), false);
  });
  it("refuses a file that does not match the publisher's checksum", async () => {
    const argv = ["hf", "download", "org/repo", "--local-dir", path.join(root, "weights", "hf"), "--include", "bad*"];
    await assert.rejects(builtInCommand(argv, { installed: () => false, hub: base })!(root), /arrived damaged/);
  });
  it("stands in for gh, and refuses to write outside the armory", async () => {
    const make = (dest: string) => builtInCommand(["gh", "release", "download", "v1", "-R", "o/r", "-D", dest, "-p", "a.zip"], { installed: () => false, github: base })!;
    await make(path.join(root, "runtimes", "bin", "t"))(root);
    assert.equal(await readFile(path.join(root, "runtimes", "bin", "t", "a.zip"), "utf8"), weights);
    await assert.rejects(make(path.join(root, "..", "out"))(root), /outside the armory/);
  });
  it("matches Hub patterns across folders", () => {
    assert.equal(hubMatch("UD-Q4_K_XL/*", "UD-Q4_K_XL/a-00001-of-2.gguf"), true);
    assert.equal(hubMatch("*Q4_K_M.gguf", "x/Q4_K_M.gguf"), true);
    assert.equal(hubMatch("a.gguf", "aXgguf"), false);
  });
});

describe("programs", () => {
  it("has the three programs for every common computer", async () => {
    const catalog = await loadBundledCatalog();
    for (const [platform, arch, nvidia] of [["win32", "x64", false], ["win32", "x64", true], ["win32", "arm64", false], ["darwin", "arm64", false], ["darwin", "x64", false], ["linux", "x64", false]] as const) {
      const tools = toolsFor(catalog, { platform, arch, nvidia });
      assert.deepEqual(tools.map((tool) => tool.id), ["runner", "reader", "maps"], `${platform} ${arch}`);
      assert.ok(tools.every((tool) => tool.archives.every((file) => file.url.startsWith("https://") && file.bytes > 0)));
    }
    assert.equal(toolsFor(catalog, { platform: "win32", arch: "x64", nvidia: true })[0]?.archives.length, 2);
  });
  it("uses the tar that ships with Windows", () => {
    assert.equal(unpackArgv("a.zip", "b", "win32", { SystemRoot: "C:\\Windows" })[0], "C:\\Windows\\System32\\tar.exe");
  });
  it("unpacks a download once and records it", { skip: process.platform === "win32" }, async () => {
    const tools = (await openTools(root, { platform: "linux", arch: "x64", nvidia: false })).filter((tool) => tool.id === "maps");
    const tool = tools[0]!;
    const dir = path.join(root, "runtimes", "bin", tool.dest);
    await mkdir(dir, { recursive: true });
    assert.deepEqual((await prepareTools(root, tools)).missing, ["maps"]);
    await writeFile(path.join(root, "pmtiles"), "#!/bin/sh\n");
    execFileSync("tar", ["-czf", path.join(dir, tool.archives[0]!.filename), "-C", root, "pmtiles"]);
    assert.deepEqual(await prepareTools(root, tools), { ready: ["maps"], missing: [], errors: [] });
    assert.ok(await toolBinary(root, tool));
    assert.match(await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8"), /runtimes\/bin\/pmtiles\/.*\/pmtiles/);
  });
  it("reports a broken download instead of throwing", async () => {
    const tools = (await openTools(root, machineFrom(computer(16)))).filter((tool) => tool.id === "maps");
    const dir = path.join(root, "runtimes", "bin", "pmtiles");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, tools[0]!.archives[0]!.filename), "nonsense");
    assert.equal((await prepareTools(root, tools)).errors.length, 1);
  });
});

describe("kit", () => {
  it("picks a model the computer can run", async () => {
    const { items } = await loadBundledCatalog();
    const pick = (...args: Parameters<typeof computer>) => pickModel(items, computer(...args))?.id;
    assert.equal(pick(8), "hf:Qwen/Qwen3-4B-GGUF");
    assert.equal(pick(4), "hf:unsloth/Llama-3.2-1B-Instruct-GGUF");
    assert.equal(pick(16), "hf:bartowski/Qwen2.5-7B-Instruct-GGUF");
    assert.equal(pick(32), "hf:unsloth/Qwen3.6-35B-A3B-GGUF");
    assert.equal(pick(32, 24), "hf:unsloth/Qwen3.8-27B-GGUF");
    assert.equal(pick(64), "hf:unsloth/Qwen4-35B-A3B-GGUF");
  });
  it("names only books that exist", async () => {
    for (const size of ["small", "full"] as const) {
      const plan = await planKit(root, { needs: [...NEEDS], size, hardware: computer(16), freeBytes: 10_000 * gb });
      assert.equal(plan.fits, true);
      assert.ok(plan.items.filter((item) => item.group === "book").length >= 12);
      assert.equal(plan.items.filter((item) => item.group === "model").length, 1);
    }
    assert.throws(() => parseNeeds(["nope"]));
  });
  it("queues once, and says no when it will not fit", async () => {
    const opts = { needs: parseNeeds(["care"]), size: "small" as const, hardware: computer(16), hold: true };
    await assert.rejects(startKit(root, { ...opts, freeBytes: 5 * gb }), /has 5\.0+ ?GB free/);
    assert.equal((await readQueue(root)).jobs.length, 0);
    const first = await startKit(root, { ...opts, freeBytes: 500 * gb });
    assert.ok(first.added >= 7);
    assert.equal((await startKit(root, { ...opts, freeBytes: 500 * gb })).added, 0);
  });
  it("sums up progress by item", async () => {
    await startKit(root, { needs: parseNeeds(["care"]), size: "small", hardware: computer(16), freeBytes: 500 * gb, hold: true });
    const queue = await readQueue(root);
    queue.jobs.forEach((job, index) => { job.state = index === 0 ? "failed" : "done"; job.error = index === 0 ? "x" : null; });
    const progress = kitProgress(queue, false, (id) => id);
    assert.equal(progress.failed.length, 1);
    assert.equal(progress.done, progress.total - 1);
  });
});

/** One small book and one small model, complete as far as the armory can tell. */
async function pack(): Promise<{ book: string; model: string }> {
  const packs = (await readJson<PacksFile>(path.join(root, "packs.json"))) ?? (await loadBundledPacks());
  const item = packs.items.find((row) => row.id === "zim:zimgit_water")!;
  item.bytes = 4;
  await writeJson(path.join(root, "packs.json"), packs);
  const book = path.join(root, "knowledge", "zim", "zimgit_water", item.source.url!.split("/").pop()!);
  const model = path.join(root, "weights", "hf", "Qwen", "Qwen3-4B-GGUF", "Qwen3-4B-Q4_K_M.gguf");
  for (const [file, body] of [[book, "book"], [model, "model"]] as const) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
  }
  await appendManifestTree(root, path.join(root, "knowledge"));
  await appendManifestTree(root, path.join(root, "weights"));
  return { book, model };
}

describe("held models", () => {
  it("counts only the file its row names", async () => {
    await pack();
    await mkdir(path.join(root, "weights", "hf", "unsloth", "Qwen4-35B-A3B-GGUF"), { recursive: true });
    await writeFile(path.join(root, "weights", "hf", "unsloth", "Qwen4-35B-A3B-GGUF", "mmproj-F16.gguf"), "x");
    assert.deepEqual((await heldModels(root, await loadBundledCatalog())).map((row) => row.item.id), ["hf:Qwen/Qwen3-4B-GGUF"]);
  });
});

describe("refresh", () => {
  it("waits half a year, works offline, and finds newer copies", async () => {
    assert.deepEqual([(await refreshStatus(root)).age_days, (await refreshStatus(root)).due], [null, false]);
    await pack();
    const later = new Date(Date.now() + 200 * 86_400_000).toISOString();
    assert.equal((await refreshStatus(root)).due, false);
    assert.equal((await refreshStatus(root, later)).due, true);
    await assert.rejects(applyRefresh(root), /Check for newer copies first/);
    await assert.rejects(checkRefresh(root, { fetch: async (url) => ({ ok: false, status: 0, url, body: "", headers: {}, offline: true, error: "x" }) }), /no connection/);
    const listing = '<a href="zimgit-water_en_2027-02.zim">zimgit-water_en_2027-02.zim</a> 01-Feb-2027 10:00  21M';
    const fetch = async (url: string) => ({ url, status: 200, ok: true, body: listing, headers: {}, offline: false });
    const status = await checkRefresh(root, { fetch, now: later });
    assert.deepEqual(status.updates.map((row) => row.id), ["zim:zimgit_water"]);
    assert.equal(status.due, false);
    assert.equal((await applyRefresh(root, { hold: true })).added, 1);
    await writeFile(path.join(root, "knowledge", "zim", "zimgit_water", "zimgit-water_en_2027-02.zim"), "new");
    assert.equal((await refreshStatus(root)).updates.length, 0);
  });
});

describe("take it", () => {
  const row = (id: string, group: CarryItem["group"], bytes: number): CarryItem => ({ id, name: id, group, bytes, memory_gb: null });
  it("fits breadth onto a small drive", () => {
    const items = [row("big model", "model", 40), row("small model", "model", 10), row("a", "book", 5), row("b", "book", 60), row("c", "map", 3), row("tool", "program", 1)];
    assert.deepEqual(choosePicks(items, 30), ["tool", "small model", "c", "a"]);
    assert.equal(choosePicks(items, 1000).length, items.length);
  });
  it("copies an armory that opens, keeps what is there, and carries on", async () => {
    await pack();
    const dest = path.join(path.dirname(root), "stick", "IntelligenceArmory");
    const app = path.join(path.dirname(root), "app");
    await mkdir(path.join(app, "app"), { recursive: true });
    await writeFile(path.join(app, "app", "main.js"), "//");
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(path.join(path.dirname(dest), "mine.txt"), "mine");
    await mkdir(path.join(root, "papers", "Health"), { recursive: true });
    await writeFile(path.join(root, "papers", "Health", "Card.pdf"), "private");
    const plan = await planCarry(root, dest, undefined, app);
    assert.deepEqual(plan.papers, { count: 1, bytes: 7, picked: false });
    const ids = plan.items.filter((item) => item.picked).map((item) => item.id);
    assert.deepEqual(ids.sort(), ["hf:Qwen/Qwen3-4B-GGUF", "zim:zimgit_water"]);
    await startCarry(root, dest, ids, app);
    await carryDone();
    assert.deepEqual([carryJob().state, carryJob().error], ["done", null]);
    assert.equal((await loadArmory(dest)).schema, (await loadArmory(root)).schema);
    assert.equal((await heldModels(dest, await loadBundledCatalog())).length, 1);
    assert.equal(await readFile(path.join(path.dirname(dest), "mine.txt"), "utf8"), "mine");
    const way = { win32: "cmd", darwin: "command" }[process.platform as string] ?? "sh";
    const opener = path.join(path.dirname(dest), `Open Intelligence Armory.${way}`);
    assert.ok(await there(opener));
    if (way !== "cmd") assert.ok(((await stat(opener)).mode & 0o100) > 0, "it can be started");
    const copied = path.join(dest, "weights", "hf", "Qwen", "Qwen3-4B-GGUF", "Qwen3-4B-Q4_K_M.gguf");
    await utimes(copied, 1000, 1000);
    const card = path.join(dest, "papers", "Health", "Card.pdf");
    await assert.rejects(readFile(card), "papers stay home unless asked for");
    await startCarry(root, dest, ids, app, true);
    await carryDone();
    assert.equal(await readFile(card, "utf8"), "private");
    assert.equal((await stat(copied)).mtimeMs, 1_000_000, "a finished file is not copied again");
  });
  it("will not spread a damaged file", async () => {
    const { model } = await pack();
    await writeFile(model, "mudel");
    const dest = path.join(path.dirname(root), "stick2");
    await startCarry(root, dest, ["hf:Qwen/Qwen3-4B-GGUF"], undefined);
    await carryDone();
    assert.equal(carryJob().state, "failed");
    assert.match(carryJob().error ?? "", /damaged on this computer/);
  });
  it("refuses the armory's own folder", async () => {
    await assert.rejects(planCarry(root, path.join(root, "copy")), /already lives/);
  });
});
