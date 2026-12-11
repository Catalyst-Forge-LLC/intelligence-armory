import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { authorize, handleApi, isLoopback, type ArmoryConfig } from "@ia/core";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function webDist(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.IA_WEB_DIST,
    path.resolve(here, "../../../apps/web/build"),
    path.resolve(here, "../../web/build"),
  ].filter((item): item is string => Boolean(item));
  return candidates[0] ?? null;
}

export async function startServer(opts: {
  root: string;
  config: ArmoryConfig;
  host: string;
  port: number;
  dist: string | null;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    try {
      await route(req, res, opts);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 500, { error: message });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : opts.port;
  return {
    url: `http://${opts.host}:${port}`,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function route(
  req: IncomingMessage,
  res: ServerResponse,
  opts: { root: string; config: ArmoryConfig; host: string; dist: string | null },
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const denied = authorize(opts.config, opts.host, req.headers.authorization);
  if (denied && !isLoopback(opts.host)) {
    sendJson(res, 401, { error: denied });
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    let payload: unknown = {};
    try {
      payload = await readBody(req);
    } catch {
      sendJson(res, 400, { error: "Request body is not valid JSON" });
      return;
    }
    const result = await handleApi(opts.root, req.method ?? "GET", url.pathname, url.searchParams, payload);
    sendJson(res, result.status, result.body);
    return;
  }
  if (!opts.dist) {
    sendJson(res, 404, { error: "not found" });
    return;
  }
  await sendStatic(res, opts.dist, url.pathname);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  return JSON.parse(text) as unknown;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(payload);
}

async function sendStatic(res: ServerResponse, dist: string, pathname: string): Promise<void> {
  const clean = pathname === "/" ? "/index.html" : pathname.replace(/\/$/, "");
  const candidates = [clean];
  if (!path.extname(clean)) {
    candidates.push(`${clean}.html`, `${clean}/index.html`);
  }
  for (const candidate of candidates) {
    const file = await resolveInside(dist, candidate);
    if (file) {
      await sendFile(res, file);
      return;
    }
  }
  if (!path.extname(pathname)) {
    const fallback = (await resolveInside(dist, "/200.html")) ?? (await resolveInside(dist, "/index.html"));
    if (fallback) {
      await sendFile(res, fallback);
      return;
    }
  }
  sendJson(res, 404, { error: "not found" });
}

async function resolveInside(dist: string, requestPath: string): Promise<string | null> {
  const abs = path.resolve(dist, `.${requestPath}`);
  const rel = path.relative(dist, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  try {
    const info = await stat(abs);
    if (!info.isFile()) return null;
    return abs;
  } catch {
    return null;
  }
}

async function sendFile(res: ServerResponse, file: string): Promise<void> {
  const body = await readFile(file);
  const type = TYPES[path.extname(file)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
  res.end(body);
}
