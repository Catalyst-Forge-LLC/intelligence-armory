import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { it } from "node:test";
import { chooseRoot, idleWatch, saveSettings, settingsFile, updateWatch, windowCommands } from "../dist/app.js";
import { fromThisComputer, startServer } from "../dist/serve.js";
import { APP_VERSION, initArmory, isOlder } from "@ia/core";

it("closes only when nobody is looking, and forgives sleep", () => {
  let now = 0;
  const watch = idleWatch({ idleMs: 600_000, now: () => now });
  const pass = (ms) => { let out = false; for (let t = 0; t < ms; t += 30_000) { now += 30_000; out = watch.tick(); } return out; };
  assert.equal(pass(540_000), false);
  watch.seen();
  assert.equal(pass(540_000), false);
  now += 8 * 3_600_000;
  assert.equal(watch.tick(), false, "waking up is not the same as closing");
  assert.equal(pass(660_000), true);
});

it("opens the saved armory, and reports one that is unplugged", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "ia-app-"));
  const saved = path.join(home, "drive");
  const fallback = path.join(home, "IntelligenceArmory");
  assert.deepEqual(await chooseRoot(undefined, home), { root: fallback, unplugged: null });
  assert.deepEqual(await chooseRoot(saved, home), { root: fallback, unplugged: saved });
  await mkdir(saved);
  await writeFile(path.join(saved, "armory.json"), "{}");
  assert.deepEqual(await chooseRoot(saved, home), { root: saved, unplugged: null });
  assert.match(settingsFile({ APPDATA: "C:\\Data" }, "win32"), /Intelligence Armory/);
  await rm(home, { recursive: true });
});

it("refuses other sites, moves armories, and streams answers", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "ia-serve-"));
  const root = path.join(home, "one");
  const config = await initArmory(root);
  let moved = "";
  const server = await startServer({ root, config, host: "127.0.0.1", port: 0, dist: null, onMove: (next) => { moved = next; } });
  const post = (url, body, headers = {}) => fetch(server.url + url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    for (const origin of ["https://evil.example", "null"]) assert.equal((await post("/api/armory/open", { folder: path.join(home, "x") }, { origin })).status, 403);
    assert.equal((await post("/api/armory/open", { folder: "relative" }, { origin: "http://127.0.0.1:5173" })).status, 400);
    const next = path.join(home, "two");
    assert.equal((await post("/api/armory/open", { folder: next }, { origin: server.url })).status, 200);
    assert.equal(moved, next);
    assert.equal((await (await fetch(`${server.url}/api/kit`)).json()).root, next);
    assert.equal((await post("/api/ask", { question: " " })).status, 400);
    const lines = (await (await post("/api/ask", { question: "How do I store water?", model: "nope" })).text()).trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(lines[0].type, "status");
    assert.ok(["done", "error"].includes(lines.at(-1).type));
  } finally {
    await server.close();
    await rm(home, { recursive: true, force: true });
  }
});

it("serves files with spaces in their address, and nothing outside", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "ia-static-"));
  const root = path.join(home, "armory");
  const dist = path.join(home, "web");
  const config = await initArmory(root);
  await mkdir(path.join(dist, "Noto Sans"), { recursive: true });
  await writeFile(path.join(dist, "Noto Sans", "0-255.pbf"), "glyphs");
  const server = await startServer({ root, config, host: "127.0.0.1", port: 0, dist });
  try {
    assert.equal(await (await fetch(`${server.url}/Noto%20Sans/0-255.pbf`)).text(), "glyphs");
    for (const bad of ["/..%2farmory%2farmory.json", "/%2e%2e%2farmory%2farmory.json", "/a%00.txt"]) assert.equal((await fetch(server.url + bad)).status, 404, bad);
    assert.equal((await fetch(`${server.url}/%zz`)).status, 400);
  } finally {
    await server.close();
    await rm(home, { recursive: true, force: true });
  }
});

it("keeps papers on this computer", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "ia-papers-"));
  const root = path.join(home, "armory");
  const config = await initArmory(root);
  const server = await startServer({ root, config, host: "127.0.0.1", port: 0, dist: null });
  const get = (url, headers) => new Promise((resolve, reject) => http.get(server.url + url, { headers }, (res) => { res.resume(); resolve(res.statusCode); }).on("error", reject));
  try {
    const add = (origin) => fetch(`${server.url}/api/papers/add?shelf=health&name=Card.pdf`, { method: "POST", headers: { "content-type": "application/octet-stream", origin }, body: "scan" });
    assert.equal((await add("https://evil.example")).status, 403);
    assert.equal((await (await add(server.url)).json()).id, "health/Card.pdf");
    const file = "/api/papers/file?id=health%2FCard.pdf";
    assert.equal(await (await fetch(server.url + file)).text(), "scan");
    for (const headers of [{ host: "evil.example" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) for (const url of ["/api/papers", file, "/api/chats"]) assert.equal(await get(url, headers), 403, url);
    const from = (remoteAddress) => fromThisComputer({ headers: { host: "127.0.0.1:7788" }, socket: { remoteAddress } });
    assert.deepEqual(["127.0.0.1", "::1", "::ffff:127.0.0.1", "192.168.1.20", undefined].map(from), [true, true, true, false, false]);
  } finally {
    await server.close();
    await rm(home, { recursive: true, force: true });
  }
});

it("knows which version it is, and closes for a newer one", async () => {
  for (const file of ["", "apps/web/", "packages/core/", "packages/cli/"]) assert.equal(JSON.parse(await readFile(new URL(`../../../${file}package.json`, import.meta.url), "utf8")).version, APP_VERSION, file);
  assert.deepEqual([["1.0.1", "1.0.2"], ["1.0.9", "1.0.10"], ["1.0.2", "1.0.2"], ["1.1.0", "1.0.9"], ["", "1.0.0"]].map(([a, b]) => isOlder(a, b)), [true, true, false, false, true]);
  const home = await mkdtemp(path.join(tmpdir(), "ia-quit-"));
  const root = path.join(home, "armory");
  const config = await initArmory(root);
  let answer = false;
  let asked = 0;
  const server = await startServer({ root, config, host: "127.0.0.1", port: 0, dist: null, onQuit: () => { asked += 1; return answer; } });
  const shared = await startServer({ root, config, host: "127.0.0.1", port: 0, dist: null });
  const quit = (url, origin) => fetch(`${url}/api/app/quit`, { method: "POST", headers: origin ? { origin } : {} }).then((res) => res.status);
  try {
    assert.equal(await quit(server.url, "https://evil.example"), 403);
    assert.equal(asked, 0);
    assert.equal(await quit(server.url), 409);
    answer = true;
    assert.equal(await quit(server.url), 200);
    assert.equal(await quit(shared.url), 403, "only the app closes, not a server someone set up");
  } finally {
    await Promise.all([server.close(), shared.close()]);
    await rm(home, { recursive: true, force: true });
  }
});

it("hears about a newer version, and can be told not to", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "ia-update-"));
  const root = path.join(home, "armory");
  const file = path.join(home, "settings.json");
  const config = await initArmory(root);
  await saveSettings(file, { root });
  let answer = null;
  let asked = 0;
  const updates = updateWatch(file, async () => { asked += 1; return answer; });
  const server = await startServer({ root, config, host: "127.0.0.1", port: 0, dist: null, updates });
  const source = await startServer({ root, config, host: "127.0.0.1", port: 0, dist: null });
  const send = async (body, headers = {}) => (await fetch(`${server.url}/api/app/update`, body ? { method: "POST", headers, body: JSON.stringify(body) } : {})).json();
  try {
    await updates.check();
    assert.equal((await send()).update.show, false, "no connection, no notice");
    answer = "99.0.0";
    await updates.check();
    await updates.check();
    assert.equal(asked, 2, "asked again after no answer, then not for a day");
    assert.deepEqual([(await send()).update.latest, (await send()).update.show], ["99.0.0", true]);
    assert.equal((await send({ dismiss: "99.0.0" })).update.show, false);
    assert.deepEqual([(await send({ on: false })).update.on, (await send()).update.latest], [false, null]);
    await updates.check();
    assert.equal(asked, 2, "off means no request");
    assert.match((await send({ on: true }, { origin: "https://evil.example" })).error, /another site/);
    assert.equal(JSON.parse(await readFile(file, "utf8")).root, root, "the armory's address is kept");
    assert.deepEqual(await (await fetch(`${source.url}/api/app/update`)).json(), { update: null });
  } finally {
    await Promise.all([server.close(), source.close()]);
    await rm(home, { recursive: true, force: true });
  }
});

it("opens a plain window when a browser can show one, and a tab when none can", () => {
  const url = "http://127.0.0.1:7788/";
  const ways = (platform, ...files) => windowCommands(url, platform, { PATH: "/usr/bin:relative:/snap/bin" }, "/home/me", (file) => files.includes(file)).map(([command, args]) => [command, ...args].join(" "));
  const look = `--app=${url} --window-size=1440,960`;
  assert.deepEqual(ways("linux"), [`xdg-open ${url}`]);
  assert.deepEqual(ways("linux", "/snap/bin/chromium", "relative/google-chrome"), [`/snap/bin/chromium ${look}`, `xdg-open ${url}`]);
  assert.deepEqual(ways("linux", "/home/me/.local/share/flatpak/exports/bin/com.brave.Browser")[0], `/home/me/.local/share/flatpak/exports/bin/com.brave.Browser ${look}`);
  assert.deepEqual(ways("darwin"), [`open ${url}`]);
  assert.deepEqual(ways("darwin", "/Applications/Microsoft Edge.app", "/home/me/Applications/Google Chrome.app"), [`open -na /home/me/Applications/Google Chrome.app --args ${look}`, `open ${url}`]);
  assert.match(ways("win32")[0], /start "" msedge --app=/);
});
