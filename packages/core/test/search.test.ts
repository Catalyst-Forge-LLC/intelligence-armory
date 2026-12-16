import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { initArmory } from "../src/armory.js";
import { hashFile } from "../src/download.js";
import { callMcpTool, handleMcpMessage } from "../src/mcp.js";
import { bookNameFromZim, parseKiwixSearchXml, readCitation, searchPacks, type SearchReport } from "../src/search.js";
import { stopKiwix } from "../src/kiwix.js";
import { formatManifest, type ManifestRow } from "../src/verify.js";

describe("kiwix search parsing", () => {
  it("reads the RSS item and ignores the nested book title", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <item>
    <title>Genius &amp; Soul</title>
    <link>/content/ray/A/Genius_%2B_Soul</link>
    <description>Jazz &amp; <b>soul</b> from the big band.</description>
    <book><title>Ray Charles</title></book>
    <wordCount>242</wordCount>
  </item>
</channel></rss>`;
    const hits = parseKiwixSearchXml(xml);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.title, "Genius & Soul");
    assert.equal(hits[0]?.snippet, "Jazz & soul from the big band.");
    assert.equal(hits[0]?.link, "/content/ray/A/Genius_%2B_Soul");
  });

  it("derives the kiwix book name from the file name", () => {
    assert.equal(bookNameFromZim("/packs/my file+notes.zim"), "my_fileplusnotes");
    assert.equal(bookNameFromZim("wikipedia_en_all_mini_2026-09.zim"), "wikipedia_en_all_mini_2026-09");
  });
});

describe("keyword search", () => {
  it("ranks a title match above a body match and cites the pack license", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-search-text-"));
    try {
      await initArmory(root);
      const dir = path.join(root, "knowledge", "doc-bundle", "sqlite-doc");
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "notes.txt"), "A solar still in the yard makes drinking water from sunlight.\n");
      await writeFile(path.join(dir, "solar-still.md"), "# other\n\nThis page is named for the query.\n");
      const report = await searchPacks(root, { query: "solar still", start: false });
      assert.equal(report.schema, "ia.search/1");
      assert.equal(report.started, false);
      assert.equal(report.results.length >= 2, true);
      const title = report.results.find((hit) => hit.citation.endsWith("solar-still.md"));
      const body = report.results.find((hit) => hit.citation.endsWith("notes.txt"));
      assert.ok(title);
      assert.ok(body);
      assert.ok(title.score > body.score);
      assert.equal(title.pack_id, "doc-bundle:sqlite-doc");
      assert.equal(title.license.id, "public-domain");
      assert.equal(title.license.attribution, "SQLite");
      assert.equal(title.source, "keyword");
      const article = await readCitation(root, { citation: body.citation });
      assert.match(article.text, /drinking water/);
      assert.equal(article.pack_id, "doc-bundle:sqlite-doc");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("cites a deflated zip entry, a tar entry, and a jsonl line", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-search-archive-"));
    try {
      await initArmory(root);
      const docs = path.join(root, "knowledge", "doc-bundle", "sqlite-doc");
      const data = path.join(root, "knowledge", "dataset", "fineweb-edu-10bt");
      await mkdir(docs, { recursive: true });
      await mkdir(data, { recursive: true });
      const html = Buffer.from("<html><head><title>Solar still</title><script>evil()</script></head><body><p>A basin still.</p></body></html>");
      await writeFile(path.join(docs, "docs.zip"), makeZip([{ name: "water/solar.html", data: html, deflate: true }]));
      await writeFile(path.join(docs, "guides.tar"), makeTar("guides/basin.txt", Buffer.from("The basin still sits in the sun.\n")));
      await writeFile(
        path.join(data, "rows.jsonl"),
        `${JSON.stringify({ title: "Unrelated", text: "no match here" })}\n${JSON.stringify({ title: "Solar still", text: "Dataset row about a basin still." })}\n`,
      );
      const report = await searchPacks(root, { query: "basin still", packs: ["doc-bundle:sqlite-doc", "dataset:fineweb-edu-10bt"], start: false });
      const zip = report.results.find((hit) => hit.citation.includes("#entry="));
      const tar = report.results.find((hit) => hit.citation.includes("guides.tar#entry="));
      const row = report.results.find((hit) => hit.citation.includes("#line="));
      assert.ok(zip);
      assert.ok(tar);
      assert.ok(row);
      assert.equal(zip.pack_id, "doc-bundle:sqlite-doc");
      assert.equal(row.pack_id, "dataset:fineweb-edu-10bt");
      assert.equal(row.license.id, "odc-by");
      assert.equal(row.license.attribution, "Dataset authors");
      assert.match(row.citation, /#line=2$/);
      const fromZip = await readCitation(root, { citation: zip.citation });
      assert.equal(fromZip.title, "Solar still");
      assert.match(fromZip.text, /basin still/);
      assert.doesNotMatch(fromZip.text, /evil/);
      const fromLine = await readCitation(root, { citation: row.citation });
      assert.match(fromLine.text, /Dataset row/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses citations that leave loopback or the knowledge tree", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-search-refuse-"));
    try {
      await initArmory(root);
      await assert.rejects(readCitation(root, { citation: "http://example.com/article" }), /loopback/);
      await assert.rejects(readCitation(root, { citation: "knowledge/../../etc/passwd" }), /outside the armory|not under knowledge/);
      await assert.rejects(readCitation(root, { citation: "catalog.json" }), /not under knowledge/);
      await assert.rejects(searchPacks(root, { query: "solar", packs: ["missing:nope"] }), /Unknown pack id/);
      await assert.rejects(searchPacks(root, { query: "***" }), /requires a query/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reports an unserved ZIM when start is off and skips map packs", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-search-nostart-"));
    try {
      await initArmory(root);
      const zim = path.join(root, "knowledge", "zim", "wikipedia_en_all_mini", "mini.zim");
      const map = path.join(root, "knowledge", "pmtiles", "protomaps-planet", "planet.pmtiles");
      const doc = path.join(root, "knowledge", "doc-bundle", "sqlite-doc", "solar-still.md");
      await mkdir(path.dirname(zim), { recursive: true });
      await mkdir(path.dirname(map), { recursive: true });
      await mkdir(path.dirname(doc), { recursive: true });
      await writeFile(zim, "not-a-real-zim");
      await writeFile(map, "tiles");
      await writeFile(doc, "A solar still.\n");
      const report = await searchPacks(root, { query: "solar still", start: false });
      assert.equal(report.started, false);
      assert.equal(report.results.some((hit) => hit.pack_id === "doc-bundle:sqlite-doc"), true);
      assert.equal(report.unserved.some((row) => row.pack_id === "zim:wikipedia_en_all_mini"), true);
      assert.equal(report.results.some((hit) => hit.pack_id === "pmtiles:protomaps-planet"), false);
      const onlyMap = await searchPacks(root, { query: "solar still", packs: ["pmtiles:protomaps-planet"], start: false });
      assert.match(onlyMap.notes.join("\n"), /map pack/);
      await assert.rejects(
        searchPacks(root, { query: "solar still", packs: ["zim:wikipedia_en_all_mini"], start: true }),
        /not downloaded: kiwix-serve/,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("kiwix server search", { concurrency: 1 }, () => {
  it("uses a running loopback server and will not follow a redirect off the machine", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-search-http-"));
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/search") {
        const book = url.searchParams.get("content") ?? "book";
        assert.equal(url.searchParams.get("format"), "xml");
        const pattern = url.searchParams.get("pattern") ?? "";
        res.setHeader("content-type", "application/rss+xml");
        res.end(`<?xml version="1.0"?><rss><channel>
          <item><title>Solar still</title><link>/content/${book}/A/Solar_still</link><description>A <b>${escapeXml(pattern)}</b> makes water.</description><book><title>Wikipedia</title></book></item>
          <item><title>Distillation</title><link>/content/${book}/A/Distillation</link><description>Heating a liquid.</description></item>
        </channel></rss>`);
        return;
      }
      if (url.pathname === "/away") {
        res.writeHead(302, { location: "https://example.com/secret" });
        res.end();
        return;
      }
      if (url.pathname.startsWith("/content/")) {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end("<!DOCTYPE html><html><head><title>Solar still</title><script>evil()</script></head><body><p>A solar still distills water with sunlight.</p></body></html>");
        return;
      }
      res.statusCode = 404;
      res.end("no");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const endpoint = `http://127.0.0.1:${port}/`;
    try {
      await initArmory(root);
      const zim = path.join(root, "knowledge", "zim", "wikipedia_en_all_mini", "mini.zim");
      const doc = path.join(root, "knowledge", "doc-bundle", "sqlite-doc", "solar-still.md");
      await mkdir(path.dirname(zim), { recursive: true });
      await mkdir(path.dirname(doc), { recursive: true });
      await writeFile(zim, "zim");
      await writeFile(doc, "solar still in the file name\n");
      const report = await searchPacks(root, { query: "solar still", endpoint, start: false });
      assert.equal(report.started, false);
      assert.equal(report.endpoint, endpoint);
      assert.equal(report.results[0]?.source, "kiwix");
      assert.equal(report.results[0]?.title, "Solar still");
      assert.equal(report.results[0]?.pack_id, "zim:wikipedia_en_all_mini");
      assert.equal(report.results[0]?.license.id, "cc-by-sa-4.0");
      assert.equal(report.results[0]?.license.attribution, "Wikipedia contributors");
      assert.equal(report.results[0]?.citation, `${endpoint.slice(0, -1)}/content/mini/A/Solar_still`);
      assert.match(report.results[0]?.snippet ?? "", /solar still/);
      assert.ok((report.results[0]?.score ?? 0) > (report.results.find((hit) => hit.source === "keyword")?.score ?? 0));
      const article = await readCitation(root, { citation: report.results[0]?.citation ?? "" });
      assert.equal(article.title, "Solar still");
      assert.match(article.text, /distills water/);
      assert.doesNotMatch(article.text, /evil/);
      assert.equal(article.pack_id, "zim:wikipedia_en_all_mini");
      await assert.rejects(readCitation(root, { citation: `${endpoint}away` }), /loopback/);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await rm(root, { recursive: true, force: true });
    }
  });

  it("starts the archived kiwix-serve when none is running", async () => {
    if (process.platform === "win32") return;
    const root = await mkdtemp(path.join(tmpdir(), "ia-search-start-"));
    const port = await freePort();
    try {
      await initArmory(root);
      const zim = path.join(root, "knowledge", "zim", "wikipedia_en_all_mini", "mini.zim");
      const binDir = path.join(root, "runtimes", "bin", "kiwix-tools", "kiwix-tools_linux-x86_64-3.8.2");
      await mkdir(path.dirname(zim), { recursive: true });
      await mkdir(binDir, { recursive: true });
      await writeFile(zim, "mini-zim");
      const serve = path.join(binDir, "kiwix-serve");
      const manage = path.join(binDir, "kiwix-manage");
      await writeFile(serve, SERVE);
      await writeFile(manage, MANAGE);
      await chmod(serve, 0o755);
      await chmod(manage, 0o755);
      await writeManifest(root, [serve, manage, zim]);
      const report = await searchPacks(root, { query: "solar still", packs: ["zim:wikipedia_en_all_mini"], port, limit: 5 });
      assert.equal(report.started, true);
      assert.equal(report.endpoint, `http://127.0.0.1:${port}/`);
      assert.equal(report.results[0]?.citation, `http://127.0.0.1:${port}/content/mini/A/Solar_still`);
      assert.equal(report.results[0]?.license.attribution, "Wikipedia contributors");
      const argv = JSON.parse(await readFile(`${serve}.argv.json`, "utf8")) as string[];
      assert.equal(argv[0], "--address=127.0.0.1");
      const article = await readCitation(root, { citation: report.results[0]?.citation ?? "" });
      assert.match(article.text, /distills water/);
    } finally {
      await stopKiwix(root).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("mcp search tools", () => {
  it("lists ia_search and returns the same citation as the library", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-search-mcp-"));
    try {
      await initArmory(root);
      const doc = path.join(root, "knowledge", "doc-bundle", "sqlite-doc", "solar-still.md");
      await mkdir(path.dirname(doc), { recursive: true });
      await writeFile(doc, "A solar still makes drinking water.\n");
      const listed = await handleMcpMessage(root, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      const names = ((listed?.result as { tools: Array<{ name: string }> }).tools).map((tool) => tool.name);
      assert.equal(names.includes("ia_search"), true);
      assert.equal(names.includes("ia_read"), true);
      assert.equal(names.includes("ia_packs"), true);
      const found = await callMcpTool(root, "ia_search", { query: "drinking water", pack: "doc-bundle:sqlite-doc", start: false });
      assert.equal(found.isError, undefined);
      const report = JSON.parse(found.content[0]?.text ?? "{}") as SearchReport;
      assert.equal(report.results[0]?.pack_id, "doc-bundle:sqlite-doc");
      const article = await callMcpTool(root, "ia_read", { citation: report.results[0]?.citation });
      assert.match(article.content[0]?.text ?? "", /drinking water/);
      const packs = await callMcpTool(root, "ia_packs", { downloaded: true });
      const body = JSON.parse(packs.content[0]?.text ?? "{}") as { schema: string; packs: Array<{ id: string }> };
      assert.equal(body.schema, "ia.packs.list/1");
      assert.equal(body.packs.some((item) => item.id === "doc-bundle:sqlite-doc"), true);
      assert.equal(body.packs.some((item) => item.id === "zim:wikipedia_en_all_mini"), false);
      const missing = await callMcpTool(root, "ia_search", { query: "" });
      assert.equal(missing.isError, true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

const SERVE = `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const args = process.argv.slice(2);
fs.writeFileSync(process.argv[1] + ".argv.json", JSON.stringify(args));
const flag = args.find((arg) => arg.startsWith("--port="));
if (!flag) process.exit(2);
const port = Number(flag.slice("--port=".length));
http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/search") {
    const book = url.searchParams.get("content") || "book";
    res.setHeader("content-type", "application/rss+xml");
    res.end('<rss><channel><item><title>Solar still</title><link>/content/' + book + '/A/Solar_still</link><description>A solar still makes water.</description></item></channel></rss>');
    return;
  }
  if (url.pathname.indexOf("/content/") === 0) {
    res.setHeader("content-type", "text/html");
    res.end("<html><head><title>Solar still</title></head><body><p>A solar still distills water.</p></body></html>");
    return;
  }
  res.statusCode = 404;
  res.end("no");
}).listen(port, "127.0.0.1");
`;

const MANAGE = `#!/usr/bin/env node
const fs = require("node:fs");
const [lib, action, ...zims] = process.argv.slice(2);
if (action !== "add") process.exit(2);
fs.writeFileSync(lib, zims.join("\\n") + "\\n");
`;

function escapeXml(value: string): string {
  return value.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char] ?? char);
}

function makeZip(entries: Array<{ name: string; data: Buffer; deflate?: boolean }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = entry.deflate ? zlib.deflateRawSync(entry.data) : entry.data;
    const method = entry.deflate ? 8 : 0;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    locals.push(local, data);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, eocd]);
}

function makeTar(name: string, data: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, Math.min(name.length, 100));
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("        ", 148, 8);
  header[156] = 48;
  header.write("ustar\0", 257);
  header.write("00", 263);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, pad, Buffer.alloc(1024)]);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function writeManifest(root: string, files: string[]): Promise<void> {
  const rows: ManifestRow[] = [];
  for (const file of files) {
    rows.push({ sha256: await hashFile(file), size: (await stat(file)).size, path: path.relative(root, file).split(path.sep).join("/") });
  }
  await writeFile(path.join(root, "manifests", "SHA256SUMS"), formatManifest(rows));
}
