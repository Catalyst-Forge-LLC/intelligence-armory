import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { initArmory } from "../src/armory.js";
import { callMcpTool } from "../src/mcp.js";
import { searchPacks } from "../src/search.js";
import { buildSemanticIndex, semanticIndexStatus } from "../src/semantic-index.js";

const BASIN = "A basin still purifies seawater with sunshine. The basin holds the water while the cover collects the condensate. ".repeat(2);
const MANUAL = "Solar still manual for operators who already know the device name. ".repeat(2);

function embed(text: string): number[] {
  const folded = text.toLowerCase();
  const water = /water|seawater|brine|potable|distill|still|purif/.test(folded) ? 1 : 0;
  const sun = /sun|daylight|sunshine|solar/.test(folded) ? 1 : 0;
  const salt = /salt|brine|desalin/.test(folded) ? 1 : 0;
  return [water, sun, salt, 0, 0, 0, 0, 0.05];
}

describe("semantic index", { concurrency: 1 }, () => {
  it("finds a lead the keyword scan misses, skips an unchanged pack, and resumes", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ia-index-"));
    const calls = { n: 0, failAfter: null as number | null };
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method !== "POST" || url.pathname !== "/v1/embeddings") {
        res.statusCode = 404;
        res.end("no");
        return;
      }
      const raw = await new Promise<string>((resolve) => {
        const parts: Buffer[] = [];
        req.on("data", (chunk: Buffer) => parts.push(chunk));
        req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
      });
      const body = JSON.parse(raw) as { input?: string | string[] };
      const inputs = Array.isArray(body.input) ? body.input : [body.input ?? ""];
      if (calls.failAfter != null && calls.n >= calls.failAfter) {
        res.statusCode = 500;
        res.end("fail");
        return;
      }
      calls.n += inputs.length;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: inputs.map((text) => ({ embedding: embed(text) })) }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const endpoint = `http://127.0.0.1:${port}/v1/embeddings`;
    try {
      await initArmory(root);
      const dir = path.join(root, "knowledge", "doc-bundle", "sqlite-doc");
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "a-basin.md"), BASIN);
      await writeFile(path.join(dir, "b-manual.md"), MANUAL);
      const query = "making potable liquid from brine using daylight";
      const before = await searchPacks(root, { query, packs: ["doc-bundle:sqlite-doc"], start: false, semantic: true });
      assert.equal(before.results.length, 0);
      assert.equal(before.index.enabled, false);

      const preview = await buildSemanticIndex(root, {
        packs: ["doc-bundle:sqlite-doc"],
        endpoint,
        dryRun: true,
      });
      assert.equal(preview.dry_run, true);
      assert.equal(preview.packs[0]?.action, "build");
      assert.equal(preview.packs[0]?.chunks, 2);
      assert.equal(await fileExists(path.join(root, "indexes", "semantic.sqlite")), false);

      calls.failAfter = 1;
      await assert.rejects(
        buildSemanticIndex(root, { packs: ["doc-bundle:sqlite-doc"], endpoint }),
        /embedding server returned 500/,
      );
      const partial = await semanticIndexStatus(root);
      assert.equal(partial.packs[0]?.state, "building");
      assert.equal(partial.packs[0]?.embedded, 1);

      calls.failAfter = null;
      const again = await buildSemanticIndex(root, { packs: ["doc-bundle:sqlite-doc"], endpoint });
      assert.equal(again.packs[0]?.action, "resume");
      assert.equal(again.packs[0]?.embedded, 2);
      const afterResume = calls.n;
      const skipped = await buildSemanticIndex(root, { packs: ["doc-bundle:sqlite-doc"], endpoint });
      assert.equal(skipped.packs[0]?.action, "skip");
      assert.equal(calls.n, afterResume);

      const found = await searchPacks(root, {
        query,
        packs: ["doc-bundle:sqlite-doc"],
        start: false,
        embedEndpoint: endpoint,
      });
      assert.equal(found.index.enabled, true);
      assert.equal(found.results[0]?.source, "semantic");
      assert.equal(found.results[0]?.pack_id, "doc-bundle:sqlite-doc");
      assert.equal(found.results[0]?.license.id, "public-domain");
      assert.match(found.results[0]?.citation ?? "", /a-basin\.md$/);
      assert.match(found.results[0]?.snippet ?? "", /basin still/);

      const keyword = await searchPacks(root, {
        query: "solar still",
        packs: ["doc-bundle:sqlite-doc"],
        start: false,
        embedEndpoint: endpoint,
      });
      const sources = keyword.results.map((hit) => hit.source);
      assert.equal(sources.includes("keyword") || sources.includes("hybrid"), true);
      assert.equal(sources.includes("semantic") || sources.includes("hybrid"), true);

      await writeFile(path.join(dir, "a-basin.md"), `${BASIN} extra sentence about the same still.`);
      const stale = await semanticIndexStatus(root);
      assert.equal(stale.packs[0]?.stale, true);
      await assert.rejects(
        buildSemanticIndex(root, { endpoint: "http://example.com/v1/embeddings", packs: ["doc-bundle:sqlite-doc"] }),
        /loopback/,
      );
      const mcp = await callMcpTool(root, "ia_index_status", {});
      assert.match(mcp.content[0]?.text ?? "", /ia.index\/1/);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await rm(root, { recursive: true, force: true });
    }
  });
});

async function fileExists(file: string): Promise<boolean> {
  try {
    await readFile(file);
    return true;
  } catch {
    return false;
  }
}
