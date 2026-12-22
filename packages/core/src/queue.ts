import { spawn, type ChildProcess } from "node:child_process";
import { lstat, mkdir, readdir } from "node:fs/promises";
import { statfs } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { Readable } from "node:stream";
import { commandsForItem, shellJoin, targetForItem } from "./commands.js";
import { DownloadPaused, downloadFile, fetchText, hashFile, publishedChecksumHex } from "./download.js";
import { nowIso, writeJson } from "./jsonfile.js";
import { rsyncPlatformError } from "./packs.js";
import { insideRoot, relForward } from "./paths.js";
import type { CatalogFile, CatalogItem, QueueFile, QueueJob } from "./types.js";
import { QUEUE_SCHEMA } from "./types.js";
import { builtInCommand } from "./builtin-downloads.js";
import { appendManifest, appendManifestTree, recordPackDownload } from "./verify.js";

export function emptyQueue(): QueueFile {
  return { schema: QUEUE_SCHEMA, concurrency: 2, jobs: [] };
}

export async function freeBytes(dir: string): Promise<number | null> {
  try {
    const stats = await statfs(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

export function preflight(
  root: string,
  job: QueueJob,
  opts: { freeBytes: number | null; reserveBytes: number; hfToken: boolean },
): string[] {
  const errors: string[] = [];
  if (!insideRoot(root, job.target)) errors.push(`target is outside the armory: ${job.target}`);
  if (job.gated && !opts.hfToken) {
    errors.push("gated repo: run `hf auth login` and accept the license on Hugging Face before this download can succeed");
  }
  const rsyncError = job.kind === "rsync" ? rsyncPlatformError(process.platform) : null;
  if (rsyncError) errors.push(rsyncError);
  if (opts.freeBytes != null && job.bytes_expected != null && job.bytes_expected > 0) {
    const need = job.bytes_expected + opts.reserveBytes;
    if (opts.freeBytes < need) {
      errors.push(`not enough free space for ${job.catalog_id ?? job.id}: have ${opts.freeBytes} bytes, need ${need} including reserve`);
    }
  }
  return errors;
}

let jobCounter = 0;

export function addCatalogJob(queue: QueueFile, root: string, item: CatalogItem, now = nowIso()): QueueJob {
  if (item.kind === "note" || item.source.type === "inventory-note") {
    throw new Error(`${item.id} is an inventory note, not a download`);
  }
  if (item.source.files?.length) {
    const jobs = catalogFileJobs(root, item, now);
    for (const job of jobs) queue.jobs.push(job);
    const first = jobs[0];
    if (!first) throw new Error(`${item.id} has no download`);
    return first;
  }
  const commands = commandsForItem(root, item);
  const targetAbs = targetForItem(root, item);
  const job: QueueJob = {
    id: `job-${++jobCounter}-${item.id.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 48)}`,
    catalog_id: item.id,
    state: "queued",
    kind: kindOf(item),
    bytes_expected: item.bytes,
    bytes_downloaded: 0,
    target: relForward(root, targetAbs),
    commands: commands.map((command) => shellJoin(command.argv, command.env)),
    argv: commands.map((command) => command.argv),
    env: Object.assign({}, ...commands.map((command) => command.env)),
    gated: Boolean(item.source.gated),
    last_output: null,
    error: null,
    attempts: 0,
    created_at: now,
    updated_at: now,
  };
  queue.jobs.push(job);
  return job;
}

export function addHttpJob(queue: QueueFile, root: string, opts: { url: string; filename: string; bytes?: number; now?: string }): QueueJob {
  const abs = path.join(root, "weights", "loose", opts.filename);
  if (!insideRoot(root, abs)) throw new Error(`target is outside the armory: ${opts.filename}`);
  const now = opts.now ?? nowIso();
  const job: QueueJob = {
    id: `job-http-${++jobCounter}`,
    catalog_id: null,
    state: "queued",
    kind: "http",
    bytes_expected: opts.bytes ?? null,
    bytes_downloaded: 0,
    target: relForward(root, abs),
    commands: [`curl -L --continue-at - -o ${abs} ${opts.url}`],
    argv: [],
    env: {},
    url: opts.url,
    filename: opts.filename,
    gated: false,
    last_output: null,
    error: null,
    attempts: 0,
    created_at: now,
    updated_at: now,
  };
  queue.jobs.push(job);
  return job;
}

function catalogFileJobs(root: string, item: CatalogItem, now: string): QueueJob[] {
  const commands = commandsForItem(root, item);
  const files = item.source.files ?? [];
  return commands.map((command, index) => {
    const file = files[index];
    if (!file) throw new Error(`${item.id} is missing archive metadata`);
    const output = command.argv[command.argv.indexOf("-o") + 1];
    if (!output) throw new Error(`${item.id} is missing an output path`);
    return {
      id: `job-${++jobCounter}-${file.filename.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 48)}`,
      catalog_id: item.id,
      state: "queued" as const,
      kind: "http" as const,
      bytes_expected: file.bytes,
      bytes_downloaded: 0,
      target: relForward(root, output),
      commands: [shellJoin(command.argv, command.env)],
      argv: [],
      env: {},
      url: file.url,
      filename: file.filename,
      sha256_url: file.sha256_url,
      md5_url: file.md5_url,
      gated: false,
      last_output: null,
      error: null,
      attempts: 0,
      created_at: now,
      updated_at: now,
    };
  });
}

/** Pause changes `job.state` while a command is in flight. Re-read it so that stays visible. */
function currentState(job: QueueJob): QueueJob["state"] {
  return job.state;
}

function kindOf(item: CatalogItem): QueueJob["kind"] {
  if (item.source.type === "ollama") return "ollama";
  if (item.source.type === "hf") return "hf";
  if (item.source.type === "pip") return "pip";
  if (item.source.releases?.length && !item.source.git?.length) return "release";
  if (item.source.git?.length) return "git";
  return "http";
}

export interface DryRun {
  jobs: Array<{ id: string; catalog_id: string | null; commands: string[]; preflight: string[] }>;
}

export function dryRun(root: string, queue: QueueFile, opts: { freeBytes: number | null; reserveBytes: number; hfToken: boolean }): DryRun {
  const jobs = queue.jobs
    .filter((job) => job.state === "queued" || job.state === "paused" || job.state === "failed")
    .map((job) => ({
      id: job.id,
      catalog_id: job.catalog_id,
      commands: job.commands,
      preflight: preflight(root, job, opts),
    }));
  return { jobs };
}

export interface SpawnObserver {
  signal?: AbortSignal;
  onOutput?: (stream: "stdout" | "stderr", line: string) => void;
  onChild?: (child: ChildProcess) => void;
}

export interface Runner {
  spawn(argv: string[], env: Record<string, string>, cwd: string, observer?: SpawnObserver): Promise<number>;
  download: typeof downloadFile;
  /** Sidecar checksum fetch. Defaults to a real HTTP GET. */
  fetchText?: (url: string, signal?: AbortSignal) => Promise<string>;
}

/** Pause asked the active command to stop. Partial files stay on disk. */
export class QueuePaused extends Error {
  constructor() {
    super("queue paused");
    this.name = "QueuePaused";
  }
}

interface RunningSlot {
  abort: AbortController;
  kill: (() => void) | null;
}

const running = new Map<string, RunningSlot>();

interface QueueSession {
  queue: QueueFile;
  persist: () => Promise<void>;
  stopped: boolean;
  done: Promise<void>;
}

const sessions = new Map<string, QueueSession>();

export function liveQueue(root: string): QueueFile | null {
  return sessions.get(path.resolve(root))?.queue ?? null;
}

export function isQueueRunning(root: string): boolean {
  return sessions.has(path.resolve(root));
}

/** Resolves when the in-process run for `root` finishes. Already idle roots resolve immediately. */
export function queueDone(root: string): Promise<void> {
  return sessions.get(path.resolve(root))?.done ?? Promise.resolve();
}

export function markQueueStopped(root: string): void {
  const session = sessions.get(path.resolve(root));
  if (session) session.stopped = true;
}

export async function persistLiveQueue(root: string): Promise<boolean> {
  const session = sessions.get(path.resolve(root));
  if (!session) return false;
  await session.persist();
  return true;
}

export interface BackgroundStart {
  alreadyRunning: boolean;
  queue: QueueFile;
}

/**
 * Start `queue` without waiting for downloads to finish.
 * A second call for the same root joins the run already in progress.
 */
export function beginBackgroundQueue(opts: {
  root: string;
  queue: QueueFile;
  reserveBytes: number;
  hfToken: boolean;
  freeBytes?: number | null;
  runner?: Runner;
  concurrency?: number;
}): BackgroundStart {
  const key = path.resolve(opts.root);
  const existing = sessions.get(key);
  if (existing) return { alreadyRunning: true, queue: existing.queue };
  const queue = opts.queue;
  const file = path.join(key, "queue.json");
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const session: QueueSession = {
    queue,
    persist: () => writeJson(file, queue),
    stopped: false,
    done,
  };
  sessions.set(key, session);
  void startQueue({
    ...opts,
    root: key,
    queue,
    onUpdate: () => session.persist(),
    shouldStop: () => session.stopped,
  })
    .catch(() => undefined)
    .finally(() => {
      void session.persist().catch(() => undefined).finally(() => {
        if (sessions.get(key) === session) sessions.delete(key);
        resolveDone();
      });
    });
  return { alreadyRunning: false, queue };
}

interface LaunchedServe {
  kill?: () => void;
  error?: () => Error | null;
}

export function ollamaListenTarget(env: Record<string, string>): { host: string; port: number } {
  const raw = (env.OLLAMA_HOST || "127.0.0.1:11435").trim();
  const cleaned = raw.replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, "");
  if (cleaned.startsWith("[")) {
    const match = /^\[([^\]]+)\]:(\d+)$/.exec(cleaned);
    if (match?.[1] && match[2]) return { host: match[1], port: Number(match[2]) };
  }
  const index = cleaned.lastIndexOf(":");
  if (index > 0 && /^\d+$/.test(cleaned.slice(index + 1))) {
    return { host: cleaned.slice(0, index), port: Number(cleaned.slice(index + 1)) };
  }
  return { host: cleaned || "127.0.0.1", port: 11435 };
}

export function tcpOpen(host: string, port: number, timeoutMs = 200): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export async function waitForTcp(
  host: string,
  port: number,
  timeoutMs: number,
  failFast?: () => Error | null,
): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    const failure = failFast?.() ?? null;
    if (failure) throw failure;
    const slice = Math.min(200, Math.max(40, deadline - Date.now()));
    if (await tcpOpen(host, port, slice)) return true;
    if (Date.now() >= deadline) {
      const late = failFast?.() ?? null;
      if (late) throw late;
      return false;
    }
    await delay(80);
  }
}

/**
 * Resolve once the archive Ollama port accepts TCP connections.
 * If something is already listening, `launch` is not called.
 */
export async function ensureOllamaListening(opts: {
  env: Record<string, string>;
  signal?: AbortSignal;
  probeTimeoutMs?: number;
  readyTimeoutMs?: number;
  launch?: () => LaunchedServe | void;
}): Promise<void> {
  const target = ollamaListenTarget(opts.env);
  if (opts.signal?.aborted) throw new QueuePaused();
  if (await waitForTcp(target.host, target.port, opts.probeTimeoutMs ?? 300)) return;
  if (opts.signal?.aborted) throw new QueuePaused();
  const handle = opts.launch?.() ?? {};
  try {
    const ready = await waitForTcp(target.host, target.port, opts.readyTimeoutMs ?? 8_000, () => {
      if (opts.signal?.aborted) return new QueuePaused();
      return handle.error?.() ?? null;
    });
    if (opts.signal?.aborted) throw new QueuePaused();
    if (!ready) {
      throw new Error(`ollama serve is not accepting connections on ${target.host}:${target.port}`);
    }
  } catch (error) {
    try {
      handle.kill?.();
    } catch {
      /* already gone */
    }
    throw error;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function spawnCommand(argv: string[], options: Parameters<typeof spawn>[2]): ChildProcess {
  const file = argv[0] ?? "";
  const args = argv.slice(1);
  return spawn(file, args, {
    ...options,
    windowsHide: true,
    // npm global tools on Windows are `.cmd` shims. CreateProcess will not run them unless the shell resolves PATHEXT.
    shell: process.platform === "win32",
  });
}

/** SIGTERM on POSIX. `taskkill /T /F` on Windows so the child tree stops and partial files stay. */
export function killProcessTree(child: ChildProcess, detached = false): void {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.unref();
    return;
  }
  if (detached) {
    try {
      process.kill(-pid, "SIGTERM");
      return;
    } catch {
      /* not a process-group leader */
    }
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    /* already exited */
  }
}

function clipLine(line: string): string {
  const text = line.trim();
  if (text.length <= 500) return text;
  return text.slice(-500);
}

function collectStream(stream: Readable | null, onLine: (line: string) => void): () => void {
  if (!stream) return () => {};
  let buf = "";
  const emit = (line: string) => {
    const text = clipLine(line);
    if (text) onLine(text);
  };
  const flush = () => {
    if (buf.trim()) emit(buf);
    buf = "";
  };
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buf += chunk;
    if (buf.length > 2_000_000) buf = buf.slice(-16_384);
    const parts = buf.split(/\r\n|\n|\r/);
    buf = parts.pop() ?? "";
    for (const part of parts) emit(part);
  });
  stream.on("end", flush);
  return flush;
}

export function defaultRunner(): Runner {
  return {
    download: downloadFile,
    fetchText,
    spawn(argv, env, cwd, observer) {
      const serve = argv[0] === "ollama" && argv[1] === "serve";
      if (serve) {
        return ensureOllamaListening({
          env,
          signal: observer?.signal,
          launch: () => {
            const child = spawnCommand(argv, {
              cwd,
              env: { ...process.env, ...env },
              stdio: "ignore",
              detached: true,
            });
            observer?.onChild?.(child);
            child.unref();
            let spawnError: Error | null = null;
            child.once("error", (error: NodeJS.ErrnoException) => {
              spawnError = error.code === "ENOENT"
                ? new Error("Command not found: ollama. Install it, or use --dry-run to review the command.")
                : error;
            });
            return {
              kill: () => killProcessTree(child, true),
              error: () => spawnError,
            };
          },
        }).then(() => 0);
      }
      const builtIn = builtInCommand(argv);
      if (builtIn) return builtIn(cwd, observer);
      return new Promise((resolve, reject) => {
        const child = spawnCommand(argv, {
          cwd,
          env: { ...process.env, ...env },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          fn();
        };
        const stop = () => killProcessTree(child, false);
        observer?.onChild?.(child);
        if (observer?.signal?.aborted) {
          stop();
          finish(() => reject(new QueuePaused()));
          return;
        }
        observer?.signal?.addEventListener("abort", stop, { once: true });
        const flushOut = collectStream(child.stdout, (line) => observer?.onOutput?.("stdout", line));
        const flushErr = collectStream(child.stderr, (line) => observer?.onOutput?.("stderr", line));
        child.once("error", (error: NodeJS.ErrnoException) => {
          const wrapped = error.code === "ENOENT"
            ? new Error(`Command not found: ${argv[0]}. Install it, or use --dry-run to review the command.`)
            : error;
          finish(() => reject(observer?.signal?.aborted ? new QueuePaused() : wrapped));
        });
        child.once("close", (code) => {
          flushOut();
          flushErr();
          if (observer?.signal?.aborted) finish(() => reject(new QueuePaused()));
          else finish(() => resolve(code ?? 1));
        });
      });
    },
  };
}

/** Pause queued and running jobs. Running downloads keep their partial files. */
export function pauseQueue(queue: QueueFile, now = nowIso()): void {
  for (const job of queue.jobs) {
    if (job.state === "queued" || job.state === "running" || job.state === "failed") {
      const slot = running.get(job.id);
      slot?.abort.abort();
      try {
        slot?.kill?.();
      } catch {
        /* already exited */
      }
      job.state = "paused";
      job.updated_at = now;
    }
  }
}

export function resumeQueue(queue: QueueFile, now = nowIso()): void {
  for (const job of queue.jobs) {
    if (job.state === "paused" || job.state === "failed") {
      job.state = "queued";
      job.error = null;
      job.updated_at = now;
    }
  }
}

export async function startQueue(opts: {
  root: string;
  queue: QueueFile;
  reserveBytes: number;
  hfToken: boolean;
  freeBytes?: number | null;
  runner?: Runner;
  concurrency?: number;
  now?: string;
  onUpdate?: () => void | Promise<void>;
  shouldStop?: () => boolean;
}): Promise<{ started: string[]; skipped: Array<{ id: string; errors: string[] }>; failed: string[] }> {
  const runner = opts.runner ?? defaultRunner();
  const space = opts.freeBytes === undefined ? await freeBytes(opts.root) : opts.freeBytes;
  const started: string[] = [];
  const skipped: Array<{ id: string; errors: string[] }> = [];
  const failed: string[] = [];
  const ready = opts.queue.jobs.filter((job) => job.state === "queued" || job.state === "paused");
  const limit = opts.concurrency ?? opts.queue.concurrency ?? 2;
  let cursor = 0;
  let progressTimer: NodeJS.Timeout | null = null;

  const notify = async (immediate: boolean): Promise<void> => {
    if (!opts.onUpdate) return;
    if (!immediate) {
      if (progressTimer) return;
      progressTimer = setTimeout(() => {
        progressTimer = null;
        void Promise.resolve(opts.onUpdate?.()).catch(() => undefined);
      }, 400);
      progressTimer.unref?.();
      return;
    }
    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = null;
    }
    try {
      await opts.onUpdate();
    } catch {
      /* the next state change writes again */
    }
  };

  async function worker(): Promise<void> {
    for (;;) {
      if (opts.shouldStop?.()) return;
      const index = cursor++;
      const job = ready[index];
      if (!job) return;
      if (opts.shouldStop?.()) return;
      const errors = preflight(opts.root, job, { freeBytes: space, reserveBytes: opts.reserveBytes, hfToken: opts.hfToken });
      if (errors.length) {
        skipped.push({ id: job.id, errors });
        job.state = "failed";
        job.error = errors.join("; ");
        job.updated_at = opts.now ?? nowIso();
        await notify(true);
        continue;
      }
      job.state = "running";
      job.attempts += 1;
      job.error = null;
      job.updated_at = opts.now ?? nowIso();
      started.push(job.id);
      await notify(true);
      if (opts.shouldStop?.() || currentState(job) === "paused") {
        job.state = "paused";
        job.updated_at = opts.now ?? nowIso();
        await notify(true);
        continue;
      }
      try {
        await runJob(opts.root, job, runner, () => {
          void notify(false);
        });
        if (currentState(job) === "paused" || opts.shouldStop?.()) {
          job.state = "paused";
          job.error = null;
        } else {
          job.state = "done";
          job.error = null;
          if (job.bytes_downloaded <= 0) job.bytes_downloaded = job.bytes_expected ?? job.bytes_downloaded;
        }
      } catch (error) {
        if (currentState(job) === "paused" || error instanceof DownloadPaused || error instanceof QueuePaused) {
          job.state = "paused";
          if (error instanceof DownloadPaused) job.bytes_downloaded = Math.max(job.bytes_downloaded, error.bytes);
          job.error = null;
        } else {
          job.state = "failed";
          job.error = error instanceof Error ? error.message : String(error);
          failed.push(job.id);
        }
      }
      job.updated_at = opts.now ?? nowIso();
      await notify(true);
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(limit, ready.length) || 0 }, () => worker()));
  } finally {
    if (progressTimer) clearTimeout(progressTimer);
    await notify(true);
  }
  return { started, skipped, failed };
}

async function verifyPublishedChecksum(
  job: QueueJob,
  dest: string,
  sha256: string,
  runner: Runner,
  signal: AbortSignal,
): Promise<void> {
  const url = job.sha256_url || job.md5_url;
  if (!url) return;
  const body = await (runner.fetchText ?? fetchText)(url, signal);
  const expected = publishedChecksumHex(body);
  if (!expected) throw new Error(`checksum file at ${url} did not contain a sha256 or md5`);
  const actual = expected.length === 64 ? sha256.toLowerCase() : await hashFile(dest, "md5");
  if (actual !== expected) {
    throw new Error(`checksum mismatch for ${job.target}: expected ${expected}, got ${actual}`);
  }
}

async function runJob(root: string, job: QueueJob, runner: Runner, note: () => void): Promise<void> {
  const slot: RunningSlot = { abort: new AbortController(), kill: null };
  running.set(job.id, slot);
  let stderrTail: string[] = [];
  const remember = (stream: "stdout" | "stderr", line: string) => {
    job.last_output = line;
    job.updated_at = nowIso();
    if (stream === "stderr") {
      stderrTail.push(line);
      if (stderrTail.length > 12) stderrTail = stderrTail.slice(-12);
    }
    note();
  };
  try {
    await mkdir(path.dirname(path.join(root, job.target)), { recursive: true });
    if (job.kind === "http") {
      if (!job.url) throw new Error("http job is missing a url");
      const dest = path.join(root, job.target);
      const result = await runner.download(job.url, dest, {
        signal: slot.abort.signal,
        onProgress: (n) => {
          job.bytes_downloaded = n;
          job.updated_at = nowIso();
          note();
        },
      });
      job.bytes_downloaded = result.bytes;
      await verifyPublishedChecksum(job, dest, result.sha256, runner, slot.abort.signal);
      await appendManifest(root, [{
        absolute: dest,
        trust: job.pack_id ? (job.sha256_url || job.md5_url ? "publisher" : "first-download") : undefined,
      }]);
      return;
    }
    if (job.argv.length === 0) throw new Error(`job ${job.id} has no command`);
    let sampling = false;
    let lastSample = 0;
    const sampleNow = async (force: boolean): Promise<void> => {
      const now = Date.now();
      if (!force && (sampling || (now - lastSample < 300 && job.bytes_downloaded > 0))) return;
      sampling = true;
      lastSample = now;
      try {
        const bytes = await measureTarget(root, job.target);
        if (bytes > job.bytes_downloaded) {
          job.bytes_downloaded = bytes;
          job.updated_at = nowIso();
          note();
        }
      } catch {
        /* the command may not have created the target yet */
      } finally {
        sampling = false;
      }
    };
    const timer = setInterval(() => {
      void sampleNow(false);
    }, 1000);
    void sampleNow(true);
    try {
      for (const argv of job.argv) {
        if (slot.abort.signal.aborted || currentState(job) === "paused") throw new QueuePaused();
        stderrTail = [];
        const code = await runner.spawn(argv, job.env, root, {
          signal: slot.abort.signal,
          onOutput: (stream, line) => {
            remember(stream, line);
            void sampleNow(false);
          },
          onChild: (child) => {
            slot.kill = () => killProcessTree(child, argv[0] === "ollama" && argv[1] === "serve");
          },
        });
        await sampleNow(true);
        if (slot.abort.signal.aborted || currentState(job) === "paused") throw new QueuePaused();
        if (code !== 0) {
          const detail = stderrTail.join(" | ").slice(-1500);
          throw new Error(detail ? `${argv.join(" ")} exited ${code}: ${detail}` : `${argv.join(" ")} exited ${code}`);
        }
      }
    } finally {
      clearInterval(timer);
      await sampleNow(true);
    }
    if (job.pack_id) await recordPackDownload(root, job.target);
    else if (job.kind === "hf") await appendManifestTree(root, path.join(root, job.target));
  } finally {
    running.delete(job.id);
  }
}

async function measureTarget(root: string, rel: string): Promise<number> {
  const abs = path.resolve(root, rel);
  if (!insideRoot(root, abs)) return 0;
  return sizeTree(root, abs);
}

async function sizeTree(root: string, abs: string): Promise<number> {
  let info;
  try {
    info = await lstat(abs);
  } catch {
    return 0;
  }
  if (info.isSymbolicLink()) return 0;
  if (info.isFile()) return info.size;
  if (!info.isDirectory()) return 0;
  let names: string[];
  try {
    names = await readdir(abs);
  } catch {
    return 0;
  }
  let total = 0;
  for (const name of names) {
    const child = path.join(abs, name);
    if (!insideRoot(root, child)) continue;
    total += await sizeTree(root, child);
  }
  return total;
}

export function queueStatus(queue: QueueFile): {
  counts: Record<string, number>;
  jobs: Array<Pick<QueueJob, "id" | "catalog_id" | "state" | "kind" | "bytes_expected" | "bytes_downloaded" | "error" | "target"> & { last_output: string | null }>;
} {
  const counts: Record<string, number> = {};
  for (const job of queue.jobs) counts[job.state] = (counts[job.state] ?? 0) + 1;
  return {
    counts,
    jobs: queue.jobs.map((job) => ({
      id: job.id,
      catalog_id: job.catalog_id,
      state: job.state,
      kind: job.kind,
      bytes_expected: job.bytes_expected,
      bytes_downloaded: job.bytes_downloaded,
      last_output: job.last_output ?? null,
      error: job.error,
      target: job.target,
    })),
  };
}

export function addFromPlan(queue: QueueFile, root: string, catalog: CatalogFile, ids: string[]): QueueJob[] {
  const added: QueueJob[] = [];
  for (const id of ids) {
    if (queue.jobs.some((job) => job.catalog_id === id && job.state !== "failed")) continue;
    const item = catalog.items.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`Unknown catalog id ${id}`);
    const before = queue.jobs.length;
    addCatalogJob(queue, root, item);
    added.push(...queue.jobs.slice(before));
  }
  return added;
}
