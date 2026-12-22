import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { apiFailureMessage } from "../../../apps/web/src/lib/api-error.ts";
import { initArmory } from "../src/armory.js";
import { handleApi } from "../src/api.js";

const webSrc = path.resolve(import.meta.dirname, "../../../apps/web/src");

interface ClientCall {
  method: string;
  pathname: string;
}

/** Paths the web UI passes to `api()`. Mirrors `ia serve`, which forwards every `/api/` request to `handleApi`. */
export async function clientApiCalls(dir: string): Promise<ClientCall[]> {
  const files: string[] = [];
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(abs);
      else if (entry.name.endsWith(".ts") || entry.name.endsWith(".svelte")) files.push(abs);
    }
  };
  await walk(dir);
  const found = new Map<string, ClientCall>();
  const call = /api(?:<[^>\n]*>)?\(\s*(["'`])(\/api\/[^"'`?\s]+)/g;
  for (const file of files) {
    const text = await readFile(file, "utf8");
    for (const match of text.matchAll(call)) {
      const index = match.index ?? 0;
      const after = text.slice(index + match[0].length);
      // The options belong to this call only if they come before the statement ends.
      const end = after.search(/;\s*\n|\.then\(/);
      const slice = after.slice(0, end === -1 ? 400 : end);
      const method = /method:\s*["']POST["']/.test(slice) ? "POST" : "GET";
      const pathname = match[2] ?? "";
      found.set(`${method} ${pathname}`, { method, pathname });
    }
  }
  return [...found.values()].sort((a, b) => `${a.method} ${a.pathname}`.localeCompare(`${b.method} ${b.pathname}`));
}

/** Same `/api` dispatch `ia serve` uses: JSON body in, `handleApi` out. No second route table. */
async function serveApi(root: string): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    try {
      await dispatch(root, req, res);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: message }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function dispatch(root: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8");
  const payload = text.trim() ? JSON.parse(text) as unknown : {};
  const result = await handleApi(root, req.method ?? "GET", url.pathname, url.searchParams, payload);
  res.writeHead(result.status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(result.body));
}

describe("web API routes", () => {
  it("explains a missing route as a stale server", () => {
    const message = apiFailureMessage("No route POST /api/verify/baseline", 404, "Not Found");
    assert.match(message, /No route POST \/api\/verify\/baseline/);
    assert.match(message, /The Armory server is older than this page\. Restart pnpm dev \/ ia serve\./);
    assert.equal(apiFailureMessage("pass id or from_plan", 400, "Bad Request"), "pass id or from_plan");
    assert.equal(apiFailureMessage(undefined, 500, "Error"), "500 Error");
  });

  it("registers every route the web client calls, including baseline over HTTP", async () => {
    const calls = await clientApiCalls(webSrc);
    assert.ok(calls.some((call) => call.method === "POST" && call.pathname === "/api/verify/baseline"));
    assert.ok(calls.some((call) => call.method === "GET" && call.pathname === "/api/verify"));
    assert.ok(calls.some((call) => call.method === "POST" && call.pathname === "/api/queue/start"));

    const root = await mkdtemp(path.join(tmpdir(), "ia-routes-"));
    const server = await serveApi(root);
    try {
      await initArmory(root);
      const file = path.join(root, "runtimes", "bin", "llama.cpp", "keep.bin");
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "kept");
      for (const call of calls) {
        const response = await fetch(`${server.url}${call.pathname}`, {
          method: call.method,
          headers: { "content-type": "application/json" },
          body: call.method === "GET" ? undefined : "{}",
        });
        const body = await response.json() as { error?: string } | null;
        const error = body && typeof body === "object" ? body.error : undefined;
        assert.equal(/^No route\b/.test(error ?? ""), false, `${call.method} ${call.pathname} -> ${error ?? response.status}`);
      }
      const recorded = await fetch(`${server.url}/api/verify/baseline`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      assert.equal(recorded.status, 200);
      const sums = await readFile(path.join(root, "manifests", "SHA256SUMS"), "utf8");
      assert.match(sums, /runtimes\/bin\/llama\.cpp\/keep\.bin/);
    } finally {
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
