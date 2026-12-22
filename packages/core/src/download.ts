import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export class DownloadPaused extends Error {
  readonly bytes: number;
  constructor(bytes: number) {
    super("download paused");
    this.name = "DownloadPaused";
    this.bytes = bytes;
  }
}

export interface DownloadResult {
  bytes: number;
  sha256: string;
  resumed: boolean;
}

/**
 * Download `url` to `dest`, resuming from `dest.partial` when the server
 * honors Range. An aborted signal leaves the partial file in place.
 */
export async function downloadFile(
  url: string,
  dest: string,
  opts: {
    signal?: AbortSignal;
    headers?: Record<string, string>;
    onProgress?: (downloaded: number, total: number | null) => void;
  } = {},
): Promise<DownloadResult> {
  await mkdir(path.dirname(dest), { recursive: true });
  const partial = `${dest}.partial`;
  let existing = 0;
  try {
    existing = (await stat(partial)).size;
  } catch {
    existing = 0;
  }
  const resumed = existing > 0;
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (existing > 0) headers.Range = `bytes=${existing}-`;

  const response = await fetchStream(url, headers, opts.signal);
  let start = existing;
  if (response.status === 200 && existing > 0) {
    start = 0;
  } else if (response.status === 206 || (response.status === 200 && existing === 0)) {
    start = response.status === 206 ? existing : 0;
  } else if (response.status === 416 && existing > 0) {
    response.stream.destroy();
    const sha256 = await hashFile(partial);
    await rename(partial, dest);
    return { bytes: existing, sha256, resumed: true };
  } else {
    response.stream.destroy();
    throw new Error(`Download failed for ${url}: HTTP ${response.status}`);
  }

  const totalHeader = response.headers["content-length"];
  const contentLength = totalHeader ? Number(totalHeader) : null;
  const total = contentLength == null ? null : start + contentLength;
  const flags = start > 0 ? "a" : "w";
  const out = createWriteStream(partial, { flags, start });
  let downloaded = start;
  try {
    for await (const chunk of response.stream) {
      if (opts.signal?.aborted) break;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      await writeChunk(out, buf);
      downloaded += buf.length;
      opts.onProgress?.(downloaded, total);
      if (opts.signal?.aborted) break;
    }
  } catch (error) {
    await closeStream(out);
    if (opts.signal?.aborted) throw new DownloadPaused(downloaded);
    throw error;
  }
  await closeStream(out);
  if (opts.signal?.aborted) throw new DownloadPaused(downloaded);
  const sha256 = await hashFile(partial);
  await rename(partial, dest);
  return { bytes: downloaded, sha256, resumed: resumed && start > 0 };
}

function writeChunk(stream: NodeJS.WritableStream, buf: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(buf, (error) => (error ? reject(error) : resolve()));
  });
}

function closeStream(stream: NodeJS.WritableStream): Promise<void> {
  return new Promise((resolve) => {
    stream.once("error", () => resolve());
    stream.end(() => resolve());
  });
}

interface StreamResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  stream: Readable;
}

const MAX_REDIRECTS = 8;

/** GitHub, Hugging Face, and the Kiwix mirrors all answer with a redirect. Credentials stay with the first host. */
async function fetchStream(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<StreamResponse> {
  let current = new URL(url);
  let sent = headers;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await requestStream(current, sent, signal);
    const location = response.headers.location;
    if (response.status < 300 || response.status >= 400 || response.status === 304 || typeof location !== "string") return response;
    response.stream.destroy();
    const next = new URL(location, current);
    if (next.protocol !== "https:" && next.protocol !== "http:") throw new Error(`Download failed for ${url}: redirected to ${next.protocol}`);
    if (current.protocol === "https:" && next.protocol !== "https:") throw new Error(`Download failed for ${url}: redirected from https to http`);
    if (next.host !== current.host) {
      sent = Object.fromEntries(Object.entries(sent).filter(([key]) => !/^(authorization|cookie)$/i.test(key)));
    }
    current = next;
  }
  throw new Error(`Download failed for ${url}: too many redirects`);
}

function requestStream(target: URL, headers: Record<string, string>, signal?: AbortSignal): Promise<StreamResponse> {
  const request = target.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(target, { method: "GET", headers }, (res) => {
      resolve({
        status: res.statusCode ?? 0,
        headers: res.headers as Record<string, string | string[] | undefined>,
        stream: res,
      });
    });
    req.on("error", reject);
    if (signal) {
      if (signal.aborted) {
        req.destroy();
        reject(new DownloadPaused(0));
        return;
      }
      signal.addEventListener("abort", () => req.destroy(), { once: true });
    }
    req.end();
  });
}

export async function hashFile(file: string, algorithm: "sha256" | "md5" = "sha256"): Promise<string> {
  const hash = createHash(algorithm);
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** First sha256 (64 hex) or md5 (32 hex) token in a publisher checksum file. */
export function publishedChecksumHex(text: string): string | null {
  const tokens = text.trim().toLowerCase().split(/\s+/);
  const sha256 = tokens.find((token) => /^[a-f0-9]{64}$/.test(token));
  if (sha256) return sha256;
  return tokens.find((token) => /^[a-f0-9]{32}$/.test(token)) ?? null;
}

/** Fetch a small text body, such as a `.sha256` or `.md5` sidecar. */
export async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetchStream(url, {}, signal);
  if (response.status !== 200) {
    response.stream.destroy();
    throw new Error(`Download failed for ${url}: HTTP ${response.status}`);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of response.stream) {
      if (signal?.aborted) throw new DownloadPaused(total);
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buf.length;
      if (total > 1_000_000) {
        response.stream.destroy();
        throw new Error(`checksum file at ${url} is larger than 1 MB`);
      }
      chunks.push(buf);
    }
  } catch (error) {
    if (signal?.aborted) throw new DownloadPaused(total);
    throw error;
  }
  if (signal?.aborted) throw new DownloadPaused(total);
  return Buffer.concat(chunks).toString("utf8");
}
