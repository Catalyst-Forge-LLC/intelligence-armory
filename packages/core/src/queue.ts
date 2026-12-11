import { spawn } from "node:child_process";
import { statfs } from "node:fs/promises";
import path from "node:path";
import { commandsForItem, shellJoin, targetForItem } from "./commands.js";
import { DownloadPaused, downloadFile } from "./download.js";
import { nowIso } from "./jsonfile.js";
import { insideRoot, relForward } from "./paths.js";
import type { CatalogFile, CatalogItem, QueueFile, QueueJob } from "./types.js";
import { QUEUE_SCHEMA } from "./types.js";
import { appendManifest } from "./verify.js";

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
    error: null,
    attempts: 0,
    created_at: now,
    updated_at: now,
  };
  queue.jobs.push(job);
  return job;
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

export interface Runner {
  spawn(argv: string[], env: Record<string, string>, cwd: string): Promise<number>;
  download: typeof downloadFile;
}

export function defaultRunner(): Runner {
  return {
    download: downloadFile,
    spawn(argv, env, cwd) {
      const serve = argv[0] === "ollama" && argv[1] === "serve";
      return new Promise((resolve, reject) => {
        const child = spawn(argv[0] ?? "", argv.slice(1), {
          cwd,
          env: { ...process.env, ...env },
          stdio: serve ? "ignore" : ["ignore", "pipe", "pipe"],
          detached: serve,
        });
        if (serve) {
          child.unref();
          resolve(0);
          return;
        }
        child.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") reject(new Error(`Command not found: ${argv[0]}. Install it, or use --dry-run to review the command.`));
          else reject(error);
        });
        child.on("close", (code) => resolve(code ?? 1));
      });
    },
  };
}

const running = new Map<string, AbortController>();

/** Pause queued and running jobs. Running HTTP downloads keep their partial file. */
export function pauseQueue(queue: QueueFile, now = nowIso()): void {
  for (const job of queue.jobs) {
    if (job.state === "queued" || job.state === "running" || job.state === "failed") {
      running.get(job.id)?.abort();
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
}): Promise<{ started: string[]; skipped: Array<{ id: string; errors: string[] }>; failed: string[] }> {
  const runner = opts.runner ?? defaultRunner();
  const space = opts.freeBytes === undefined ? await freeBytes(opts.root) : opts.freeBytes;
  const started: string[] = [];
  const skipped: Array<{ id: string; errors: string[] }> = [];
  const failed: string[] = [];
  const ready = opts.queue.jobs.filter((job) => job.state === "queued" || job.state === "paused");
  const limit = opts.concurrency ?? opts.queue.concurrency ?? 2;
  let cursor = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const index = cursor++;
      const job = ready[index];
      if (!job) return;
      const errors = preflight(opts.root, job, { freeBytes: space, reserveBytes: opts.reserveBytes, hfToken: opts.hfToken });
      if (errors.length) {
        skipped.push({ id: job.id, errors });
        job.state = "failed";
        job.error = errors.join("; ");
        job.updated_at = opts.now ?? nowIso();
        continue;
      }
      job.state = "running";
      job.attempts += 1;
      job.updated_at = opts.now ?? nowIso();
      started.push(job.id);
      try {
        await runJob(opts.root, job, runner);
        job.state = "done";
        job.error = null;
      } catch (error) {
        if (error instanceof DownloadPaused) {
          job.state = "paused";
          job.bytes_downloaded = error.bytes;
          job.error = null;
        } else {
          job.state = "failed";
          job.error = error instanceof Error ? error.message : String(error);
          failed.push(job.id);
        }
      }
      job.updated_at = opts.now ?? nowIso();
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, ready.length) || 0 }, () => worker()));
  return { started, skipped, failed };
}

async function runJob(root: string, job: QueueJob, runner: Runner): Promise<void> {
  if (job.kind === "http") {
    if (!job.url) throw new Error("http job is missing a url");
    const dest = path.join(root, job.target);
    const controller = new AbortController();
    running.set(job.id, controller);
    try {
      const result = await runner.download(job.url, dest, {
        signal: controller.signal,
        onProgress: (n) => {
          job.bytes_downloaded = n;
        },
      });
      job.bytes_downloaded = result.bytes;
      await appendManifest(root, [{ absolute: dest }]);
    } finally {
      running.delete(job.id);
    }
    return;
  }
  if (job.argv.length === 0) throw new Error(`job ${job.id} has no command`);
  for (const argv of job.argv) {
    // Per-command env is merged onto the job. `ollama serve` is detached by the default runner.
    const code = await runner.spawn(argv, job.env, root);
    if (code !== 0) throw new Error(`${argv.join(" ")} exited ${code}`);
  }
  job.bytes_downloaded = job.bytes_expected ?? job.bytes_downloaded;
}

export function queueStatus(queue: QueueFile): {
  counts: Record<string, number>;
  jobs: Array<Pick<QueueJob, "id" | "catalog_id" | "state" | "kind" | "bytes_expected" | "bytes_downloaded" | "error" | "target">>;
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
    added.push(addCatalogJob(queue, root, item));
  }
  return added;
}
