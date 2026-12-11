<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import { formatBytes } from "$lib/format";

  interface Job {
    id: string;
    catalog_id: string | null;
    state: string;
    kind: string;
    bytes_expected: number | null;
    bytes_downloaded: number;
    target: string;
    commands: string[];
    error: string | null;
    gated: boolean;
    last_output?: string | null;
  }
  interface QueueFile {
    concurrency: number;
    jobs: Job[];
  }
  interface DryRun {
    jobs: Array<{ id: string; catalog_id: string | null; commands: string[]; preflight: string[] }>;
  }
  interface StartBody {
    running: boolean;
    already_running?: boolean;
    queue: QueueFile;
  }
  interface QueueAddResult extends QueueFile {
    added: number;
    planned: number;
  }

  let queue = $state<QueueFile | null>(null);
  let dry = $state<DryRun | null>(null);
  let error = $state("");
  let notice = $state("");
  let confirm = $state(false);
  let busyAction = $state("");
  let watching = $state(false);
  let catalogId = $state("");
  let revision = 0;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  function jobsLive(file: QueueFile | null): boolean {
    return Boolean(file?.jobs.some((job) => job.state === "running" || job.state === "active"));
  }

  function percent(job: Job): number | null {
    if (job.bytes_expected == null || job.bytes_expected <= 0) return null;
    return Math.max(0, Math.min(100, Math.round((job.bytes_downloaded / job.bytes_expected) * 100)));
  }

  function planStatus(added: number, planned: number): string {
    if (planned === 0) return "No items selected in the current plan.";
    if (added === 0) {
      return planned === 1
        ? "All 1 planned item is already in the queue."
        : `All ${planned} planned items are already in the queue.`;
    }
    return added === 1 ? "Added 1 job from the current plan." : `Added ${added} jobs from the current plan.`;
  }

  function startPolling(): void {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      void refresh();
    }, 1500);
  }

  function stopPolling(): void {
    if (!pollTimer) return;
    clearInterval(pollTimer);
    pollTimer = undefined;
  }

  function watchIfNeeded(): void {
    if (watching || jobsLive(queue)) startPolling();
    else stopPolling();
  }

  async function refresh(): Promise<void> {
    const ticket = revision;
    try {
      const next = await api<QueueFile>("/api/queue");
      if (ticket !== revision) return;
      queue = next;
      if (!jobsLive(next)) {
        watching = false;
        stopPolling();
      }
    } catch (err) {
      if (ticket !== revision) return;
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function load(): Promise<void> {
    const ticket = revision;
    const next = await api<QueueFile>("/api/queue");
    if (ticket !== revision) return;
    queue = next;
    watchIfNeeded();
  }

  onMount(() => {
    void load().catch((err: unknown) => {
      error = err instanceof Error ? err.message : String(err);
    });
    return () => stopPolling();
  });

  async function run(name: string, fn: () => Promise<void>): Promise<void> {
    if (busyAction) return;
    busyAction = name;
    revision += 1;
    error = "";
    notice = "";
    try {
      await fn();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      if (busyAction === name) busyAction = "";
    }
  }

  async function addOne(): Promise<void> {
    const id = catalogId.trim();
    if (!id) throw new Error("Enter a catalog id.");
    const body = await api<QueueAddResult>("/api/queue/add", { method: "POST", body: JSON.stringify({ id }) });
    queue = body;
    catalogId = "";
    notice = body.added === 1 ? "Added 1 job." : `Added ${body.added} jobs.`;
  }

  async function addPlan(): Promise<void> {
    const body = await api<QueueAddResult>("/api/queue/add", { method: "POST", body: JSON.stringify({ from_plan: true }) });
    queue = body;
    notice = planStatus(body.added, body.planned);
  }

  async function preview(): Promise<void> {
    dry = await api<DryRun>("/api/queue/start", { method: "POST", body: JSON.stringify({ dry_run: true }) });
    notice = dry.jobs.length ? "Dry run ready. Nothing was downloaded." : "Dry run: no queued, paused, or failed jobs.";
  }

  async function start(): Promise<void> {
    if (!confirm) throw new Error("Tick confirm before starting. Start is the only action that downloads.");
    const body = await api<StartBody>("/api/queue/start", { method: "POST", body: JSON.stringify({ confirm: true }) });
    queue = body.queue;
    watching = body.running;
    if (body.already_running) notice = "Queue is already running.";
    else if (!body.running) notice = "No queued jobs to start.";
    else notice = "Queue started. Progress updates while jobs run.";
    watchIfNeeded();
  }

  async function pause(): Promise<void> {
    queue = await api<QueueFile>("/api/queue/pause", { method: "POST", body: "{}" });
    watching = jobsLive(queue);
    notice = "Paused. Partial files were kept.";
    watchIfNeeded();
  }

  async function resume(): Promise<void> {
    queue = await api<QueueFile>("/api/queue/resume", { method: "POST", body: "{}" });
    notice = "Paused and failed jobs are queued again. Start to continue.";
    watchIfNeeded();
  }

  let live = $derived(jobsLive(queue) || watching);
</script>

<div class="page-head">
  <div>
    <h1>Queue & downloads</h1>
    <p class="lede">Jobs land only inside the armory root. Hugging Face downloads use <span class="mono">--local-dir</span> so the files are real, not a symlink cache. Ollama pulls go to a separate server on 127.0.0.1:11435. Start returns immediately and this page follows each job until it finishes.</p>
  </div>
  {#if live}<span class="chip on">Running</span>{/if}
</div>

{#if error}<p class="error">{error}</p>{/if}
{#if notice}<p class="notice" role="status">{notice}</p>{/if}

<div class="controls">
  <label class="field">Catalog id
    <input type="text" bind:value={catalogId} placeholder="hf:openai/gpt-oss-120b" />
  </label>
  <button class="btn" disabled={busyAction === "add"} onclick={() => run("add", addOne)}>{busyAction === "add" ? "Adding…" : "Add"}</button>
  <button class="btn" disabled={busyAction === "plan"} onclick={() => run("plan", addPlan)}>{busyAction === "plan" ? "Adding…" : "Add from plan"}</button>
  <button class="btn" disabled={busyAction === "dry"} onclick={() => run("dry", preview)}>{busyAction === "dry" ? "Checking…" : "Dry run"}</button>
  <button class="btn" disabled={busyAction === "pause"} onclick={() => run("pause", pause)}>{busyAction === "pause" ? "Pausing…" : "Pause"}</button>
  <button class="btn" disabled={busyAction === "resume"} onclick={() => run("resume", resume)}>{busyAction === "resume" ? "Resuming…" : "Resume"}</button>
</div>
<div class="controls">
  <label class="check"><input type="checkbox" bind:checked={confirm} /> confirm: I want these files written into the armory</label>
  <button class="btn primary" disabled={busyAction === "start" || !confirm} onclick={() => run("start", start)}>{busyAction === "start" ? "Starting…" : "Start"}</button>
</div>

{#if dry}
  <pre class="script">{dry.jobs.map((job) => [`# ${job.catalog_id ?? job.id}`, ...job.commands, ...job.preflight.map((line) => `# preflight: ${line}`)].join("\n")).join("\n\n")}</pre>
{/if}

<div class="table-wrap">
  <table>
    <thead>
      <tr><th>Job</th><th>State</th><th>Progress</th><th>Target</th></tr>
    </thead>
    <tbody>
      {#each queue?.jobs ?? [] as job (job.id)}
        <tr class:running={job.state === "running" || job.state === "active"}>
          <td>
            <div class="mono">{job.catalog_id ?? job.id}</div>
            <div class="path">{job.kind}{job.gated ? " · gated" : ""}</div>
            {#if job.error}<div class="error">{job.error}</div>{/if}
          </td>
          <td class="mono">{job.state}</td>
          <td>
            <div class="num">{formatBytes(job.bytes_downloaded)} / {formatBytes(job.bytes_expected)}{#if percent(job) != null} · {percent(job)}%{/if}</div>
            {#if percent(job) != null}
              <div class="bar job" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent(job)}>
                <span style="width: {percent(job)}%"></span>
              </div>
            {:else if job.state === "running" || job.state === "active"}
              <div class="bar job indeterminate" aria-hidden="true"><span></span></div>
            {/if}
            {#if job.last_output}<div class="path logline">{job.last_output}</div>{/if}
          </td>
          <td class="path">{job.target}</td>
        </tr>
      {:else}
        <tr><td colspan="4" class="empty">The queue is empty. Add a catalog id or the current plan. Nothing downloads until you confirm and start.</td></tr>
      {/each}
    </tbody>
  </table>
</div>
