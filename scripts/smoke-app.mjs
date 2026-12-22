#!/usr/bin/env node
/**
 * Starts a finished app the way a person would, on a clean home folder, and
 * checks that it works: pages, plan, papers, the search add-on, and closing.
 *
 *   node scripts/smoke-app.mjs <launcher> [node binary beside it]
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const launcher = path.resolve(process.argv[2] ?? "");
const resources = path.resolve(process.argv[3] ?? path.dirname(launcher));
const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const home = await mkdtemp(path.join(os.tmpdir(), "ia smoke "));
const base = "http://127.0.0.1:7788";
const env = { ...process.env, HOME: home, IA_SETTINGS: path.join(home, "settings", "settings.json") };
delete env.IA_ROOT;
const health = () => fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json(), () => null);
const wait = async (test, what, seconds = 60) => {
  for (let n = 0; n < seconds * 4; n += 1) {
    if (await test()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const log = await readFile(path.join(home, "settings", "app.log"), "utf8").catch(() => "no log");
  throw new Error(`${what} took too long.\n${log}`);
};
assert.equal(await health(), null, "something is already using port 7788");
const begun = Date.now();
const launch = () => {
  const out = spawnSync(launcher, ["--no-window"], { env, encoding: "utf8", timeout: 60_000 });
  assert.equal(out.status, 0, out.stderr || String(out.error));
};
try {
  launch();
  await wait(async () => (await health())?.ok, "Starting");
  console.log(`started in ${((Date.now() - begun) / 1000).toFixed(1)} s`);
  assert.equal((await health()).version, version);
  for (const page of ["/ask", "/pack", "/papers", "/take"]) {
    const html = await (await fetch(base + page)).text();
    assert.match(html, /<html/, page);
    const script = /(?:src|href)="([^"]+\.js)"/.exec(html)?.[1];
    if (script) assert.equal((await fetch(new URL(script, base + page))).status, 200, script);
  }
  const post = (url, body) => fetch(base + url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const plan = await (await post("/api/kit/plan", { needs: ["care"], size: "small" })).json();
  const groups = plan.items.map((item) => item.group);
  assert.ok(groups.includes("model") && groups.includes("book"), JSON.stringify(groups));
  assert.equal(groups.filter((group) => group === "program").length, 3, "a runner, a reader and a map tool for this computer");
  assert.equal((await fetch(`${base}/api/papers/add?shelf=pets&name=Vet.txt`, { method: "POST", body: "555 0100" })).status, 200);
  assert.equal(await (await fetch(`${base}/api/papers/file?id=pets%2FVet.txt`)).text(), "555 0100");
  assert.ok((await (await fetch(`${base}/api/drives`)).json()).drives.length > 0);
  // Opening it again must reach the same app, not start a second.
  launch();
  assert.equal(await fetch("http://127.0.0.1:7789/api/health").then(() => "second copy", () => "none"), "none");
  const node = path.join(resources, "node");
  const vec = spawnSync(node, ["-e", "const {DatabaseSync}=require('node:sqlite');import('sqlite-vec').then((v)=>{const d=new DatabaseSync(':memory:',{allowExtension:true});v.load(d);console.log(d.prepare('select vec_version() v').get().v)})"], { cwd: path.join(resources, "app"), encoding: "utf8" });
  assert.match(vec.stdout, /^v\d/, vec.stderr);
  assert.equal((await post("/api/app/quit", {})).status, 200);
  await wait(async () => !(await health()), "Closing", 15);
  console.log(`ok: ${version} on ${os.platform()} ${spawnSync(node, ["-p", "process.arch"], { encoding: "utf8" }).stdout.trim()}, search add-on ${vec.stdout.trim()}`);
} finally {
  await fetch(`${base}/api/app/quit`, { method: "POST" }).catch(() => undefined);
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
