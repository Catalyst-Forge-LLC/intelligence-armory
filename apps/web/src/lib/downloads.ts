/** Queue jobs as people think of them: one row per model, book, or program, however many files it takes. */

export interface QueueJob {
  id: string;
  catalog_id: string | null;
  pack_id?: string | null;
  state: string;
  bytes_expected: number | null;
  bytes_downloaded: number;
  target: string;
  gated?: boolean;
  error?: string | null;
  last_output?: string | null;
}

export interface Download {
  id: string;
  pack: boolean;
  state: "running" | "failed" | "paused" | "queued" | "done";
  files: number;
  filesDone: number;
  /** Null when no file has a known size. */
  expected: number | null;
  downloaded: number;
  target: string;
  gated: boolean;
  errors: string[];
  latest: string | null;
}

/** What is arriving first, then what needs a person, then what waits. */
const ORDER: Download["state"][] = ["running", "failed", "paused", "queued", "done"];

function stateOf(job: QueueJob): Download["state"] {
  if (job.state === "active") return "running";
  return (ORDER as string[]).includes(job.state) ? (job.state as Download["state"]) : "queued";
}

export function groupDownloads(jobs: readonly QueueJob[]): Download[] {
  const rows = new Map<string, Download>();
  for (const job of jobs) {
    const id = job.pack_id ?? job.catalog_id ?? job.id;
    const state = stateOf(job);
    const done = state === "done";
    const got = done ? Math.max(job.bytes_downloaded, job.bytes_expected ?? 0) : job.bytes_downloaded;
    const row = rows.get(id);
    if (!row) {
      rows.set(id, {
        id,
        pack: Boolean(job.pack_id),
        state,
        files: 1,
        filesDone: done ? 1 : 0,
        expected: job.bytes_expected,
        downloaded: got,
        target: job.target,
        gated: Boolean(job.gated),
        errors: job.error ? [job.error] : [],
        latest: state === "running" ? (job.last_output ?? null) : null,
      });
      continue;
    }
    row.files += 1;
    row.filesDone += done ? 1 : 0;
    row.expected = row.expected == null && job.bytes_expected == null ? null : (row.expected ?? 0) + (job.bytes_expected ?? 0);
    row.downloaded += got;
    row.gated ||= Boolean(job.gated);
    if (job.error && !row.errors.includes(job.error)) row.errors.push(job.error);
    if (state === "running" && job.last_output) row.latest = job.last_output;
    if (ORDER.indexOf(state) < ORDER.indexOf(row.state)) row.state = state;
  }
  return [...rows.values()].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
}

export function percentDone(row: Pick<Download, "expected" | "downloaded">): number | null {
  if (!row.expected || row.expected <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((row.downloaded / row.expected) * 100)));
}
