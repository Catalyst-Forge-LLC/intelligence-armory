import { createReadStream, existsSync, readdirSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Updates } from "./app.js";
import { addPaper, ask, authorize, deletePaper, listPapers, movePaper, openPaper, saveNote, parseFiles, parsePapers, type AskFile, type AskPaper, handleApi, isLoopback, isQueueRunning, listRuns, openOrInit, stopRuns, thisComputer, mapTilePlan, resolveMapTile, type ArmoryConfig } from "@ia/core";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  // The map draws in a module worker, which browsers refuse without a script type.
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".pbf": "application/x-protobuf",
  ".ico": "image/x-icon",
};

/** The folder of the installed app, which holds its own Node. Null when running from the repository. */
export function appHome(): string | null {
  const home = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  return existsSync(path.join(home, "web", "index.html")) && readdirSync(home).some((name) => /^node(?:\.exe|-[a-z0-9-]+)?$/.test(name)) ? home : null;
}

export function webDist(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const packaged = appHome();
  const candidates = [
    process.env.IA_WEB_DIST,
    packaged ? path.join(packaged, "web") : null,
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
  /** Called after the person moves to an armory on another drive. */
  onMove?: (root: string) => void | Promise<void>;
  /** Called on every request, so a windowed app can tell when nobody is looking. */
  onRequest?: () => void;
  /** Lets a newer version take over. Returns false to stay open. */
  onQuit?: () => boolean;
  /** The installed app can say when there is a newer version. */
  updates?: Updates;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    opts.onRequest?.();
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
  opts: Parameters<typeof startServer>[0],
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const denied = authorize(opts.config, opts.host, req.headers.authorization);
  if (denied && !isLoopback(opts.host)) {
    sendJson(res, 401, { error: denied });
    return;
  }
  if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/api/maps/tiles") {
    await sendMapTile(req, res, opts.root, url.searchParams.get("id") ?? "");
    return;
  }
  // A page on another site must not be able to start downloads or move the armory through this browser.
  if (req.method === "POST" && !sameOrigin(req)) {
    sendJson(res, 403, { error: "This request came from another site." });
    return;
  }
  if (url.pathname === "/api/papers" || url.pathname.startsWith("/api/papers/")) {
    // Never through handleApi, which other programs can also reach.
    if (!fromThisComputer(req)) sendJson(res, 403, { error: "Your papers can only be opened on the computer they’re kept on." });
    else await papers(req, res, opts.root, url);
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/app/quit") {
    if (!opts.onQuit || !fromThisComputer(req)) sendJson(res, 403, { error: "This can’t be closed from here." });
    else if (opts.onQuit()) sendJson(res, 200, { closing: true });
    else sendJson(res, 409, { error: "Something is still downloading." });
    return;
  }
  if (url.pathname === "/api/app/update") {
    if (!fromThisComputer(req)) sendJson(res, 403, { error: "This can only be changed on the computer the app is on." });
    else if (!opts.updates) sendJson(res, 200, { update: null });
    else if (req.method === "GET") sendJson(res, 200, { update: await opts.updates.status() });
    else {
      const body = (await readBody(req).catch(() => ({}))) as { on?: unknown; dismiss?: unknown };
      sendJson(res, 200, { update: await opts.updates.set({
        ...(typeof body.on === "boolean" ? { on: body.on } : {}),
        ...(typeof body.dismiss === "string" && /^\d+\.\d+\.\d+$/.test(body.dismiss) ? { dismiss: body.dismiss } : {}),
      }) });
    }
    return;
  }
  if (url.pathname.startsWith("/api/chats") && isLoopback(opts.host) && !fromThisComputer(req)) {
    sendJson(res, 403, { error: "This request came from another site." });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/ask") {
    await sendAnswer(req, res, opts.root);
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/armory/open") {
    await moveArmory(req, res, opts);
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
  let pathname: string;
  try {
    // The map's lettering lives in folders with spaces in their names.
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendJson(res, 400, { error: "bad address" });
    return;
  }
  await sendStatic(res, opts.dist, pathname);
}

/**
 * True for a page this app served to a browser on this computer. The address
 * check stops other devices. The host check stops a website that points its own
 * name at this computer.
 */
export function fromThisComputer(req: Pick<IncomingMessage, "headers" | "socket">): boolean {
  const from = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  if (!isLoopback(from)) return false;
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  try {
    return isLoopback(new URL(`http://${req.headers.host ?? ""}`).hostname.replace(/^\[|\]$/g, ""));
  } catch {
    return false;
  }
}

async function papers(req: IncomingMessage, res: ServerResponse, root: string, url: URL): Promise<void> {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  try {
    if (req.method === "GET" && url.pathname === "/api/papers") {
      sendJson(res, 200, await listPapers(root));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/papers/file") {
      const file = await openPaper(root, url.searchParams.get("id") ?? "");
      res.writeHead(200, file.headers);
      file.body.on("error", () => res.destroy());
      res.on("close", () => file.body.destroy());
      file.body.pipe(res);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/papers/add") {
      sendJson(res, 200, await addPaper(root, url.searchParams.get("shelf") ?? "", url.searchParams.get("name") ?? "", req));
      return;
    }
    if (req.method === "POST") {
      const body = (await readBody(req)) as Record<string, unknown>;
      if (url.pathname === "/api/papers/note") {
        sendJson(res, 200, await saveNote(root, text(body.shelf), text(body.title), text(body.text), text(body.id)));
        return;
      }
      if (url.pathname === "/api/papers/move") {
        sendJson(res, 200, await movePaper(root, text(body.id), { ...(typeof body.shelf === "string" ? { shelf: body.shelf } : {}), ...(typeof body.name === "string" ? { name: body.name } : {}) }));
        return;
      }
      if (url.pathname === "/api/papers/delete") {
        await deletePaper(root, text(body.id));
        sendJson(res, 200, { deleted: true });
        return;
      }
    }
    sendJson(res, 404, { error: "not found" });
  } catch (error) {
    if (res.headersSent) res.destroy();
    else sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
  }
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return req.headers["sec-fetch-site"] !== "cross-site";
  if (origin === "null") return false;
  try {
    const { host, hostname } = new URL(origin);
    // `pnpm dev` serves the page on another loopback port and forwards the call here.
    return host === req.headers.host || isLoopback(hostname);
  } catch {
    return false;
  }
}

/** One JSON object per line, so the page can show the answer as it is written. */
async function sendAnswer(req: IncomingMessage, res: ServerResponse, root: string): Promise<void> {
  let body: { question?: unknown; model?: unknown; history?: unknown; earlier?: unknown; books?: unknown; think?: unknown; files?: unknown; papers?: unknown };
  try {
    body = (await readBody(req)) as typeof body;
  } catch {
    sendJson(res, 400, { error: "Request body is not valid JSON" });
    return;
  }
  if (typeof body.question !== "string" || !body.question.trim()) {
    sendJson(res, 400, { error: "Type a question first." });
    return;
  }
  const history = (Array.isArray(body.history) ? body.history : [])
    .filter((turn): turn is { question: string; answer: string } => typeof turn?.question === "string" && typeof turn?.answer === "string")
    .slice(-8);
  let files: AskFile[];
  let kept: AskPaper[] | undefined;
  try {
    files = parseFiles(body.files);
    kept = parsePapers(body.papers);
  } catch (error) {
    sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    return;
  }
  const stop = new AbortController();
  res.on("close", () => stop.abort());
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" });
  const send = (event: unknown) => {
    if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(event)}\n`);
  };
  try {
    await ask(root, {
      question: body.question,
      model: typeof body.model === "string" && body.model ? body.model : undefined,
      history,
      earlier: (Array.isArray(body.earlier) ? body.earlier : []).filter((row): row is string => typeof row === "string").slice(-4).map((row) => row.slice(0, 2000)),
      books: body.books !== false,
      think: body.think === true,
      files,
      papers: kept,
      signal: stop.signal,
    }, send);
  } catch (error) {
    if (!stop.signal.aborted) send({ type: "error", error: error instanceof Error ? error.message : String(error) });
  }
  res.end();
}

/** Switch to the armory in `folder`, creating it when the folder is new. Files in the old one stay where they are. */
async function moveArmory(req: IncomingMessage, res: ServerResponse, opts: Parameters<typeof startServer>[0]): Promise<void> {
  const body = (await readBody(req).catch(() => ({}))) as { folder?: unknown };
  const folder = typeof body.folder === "string" ? body.folder.trim() : "";
  if (!folder || !path.isAbsolute(folder) || /[\r\n\0]/.test(folder)) {
    sendJson(res, 400, { error: "Choose a folder with its full address, such as D:\\IntelligenceArmory." });
    return;
  }
  const next = path.resolve(folder);
  if (next !== path.resolve(opts.root)) {
    if (isQueueRunning(opts.root)) {
      sendJson(res, 409, { error: "Something is still downloading. Pause it before you change drives." });
      return;
    }
    try {
      const opened = await openOrInit(next, { hardware: await thisComputer() });
      await stopRuns(opts.root).catch(() => undefined);
      opts.root = next;
      opts.config = opened.config;
      await opts.onMove?.(next);
    } catch (error) {
      sendJson(res, 400, { error: `That folder can’t be used. ${error instanceof Error ? error.message : String(error)}` });
      return;
    }
  }
  sendJson(res, 200, { armory: next, running: (await listRuns(next)).runs.filter((run) => run.state === "running").length });
}

/** Room for a long chat with pictures in it. */
const MAX_BODY = 64 * 1024 * 1024;

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += part.length;
    if (size > MAX_BODY) throw new Error("That is too much to send at once.");
    chunks.push(part);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  return JSON.parse(text) as unknown;
}

async function sendMapTile(req: IncomingMessage, res: ServerResponse, root: string, id: string): Promise<void> {
  if (!id) {
    sendJson(res, 400, { error: "pass id" });
    return;
  }
  let tile;
  try {
    tile = await resolveMapTile(root, id);
  } catch (error) {
    sendJson(res, 404, { error: error instanceof Error ? error.message : String(error) });
    return;
  }
  const range = typeof req.headers.range === "string" ? req.headers.range : undefined;
  const plan = mapTilePlan(tile.size, range);
  res.writeHead(plan.status, plan.headers);
  if (req.method === "HEAD" || plan.status === 416 || tile.size === 0) {
    res.end();
    return;
  }
  const stream = createReadStream(tile.abs, { start: plan.start, end: plan.end });
  stream.on("error", () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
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
  if (requestPath.includes("\0")) return null;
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
