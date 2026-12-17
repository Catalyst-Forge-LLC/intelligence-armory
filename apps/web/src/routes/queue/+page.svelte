<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { formatBytes } from "$lib/format";
  import { Download, Inbox, ListPlus, Play } from "@lucide/svelte";

  interface Job {
    id: string;
    catalog_id: string | null;
    pack_id?: string | null;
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

  const STATE_ORDER = ["running", "paused", "failed", "queued", "done"] as const;

  let queue = $state<QueueFile | null>(null);
  let dry = $state<DryRun | null>(null);
  let error = $state("");
  let notice = $state("");
  let confirm = $state(false);
  let busyAction = $state("");
  let watching = $state(false);
  let loaded = $state(false);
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

  function tone(state: string): string {
    if (state === "active") return "running";
    if (state === "queued" || state === "running" || state === "paused" || state === "done" || state === "failed") return state;
    return "queued";
  }

  function stateLabel(state: string): string {
    const labels: Record<string, string> = {
      queued: "Queued",
      running: "Running",
      active: "Running",
      paused: "Paused",
      done: "Done",
      failed: "Failed",
    };
    return labels[state] ?? state;
  }

  function active(job: Job): boolean {
    return job.state === "running" || job.state === "active" || job.state === "paused";
  }

  function doneSize(job: Job): string {
    if (job.bytes_downloaded > 0) return formatBytes(job.bytes_downloaded);
    return formatBytes(job.bytes_expected);
  }

  function doneTitle(job: Job): string {
    if (job.bytes_expected == null) return `${formatBytes(job.bytes_downloaded)} downloaded`;
    return `${formatBytes(job.bytes_downloaded)} downloaded of ${formatBytes(job.bytes_expected)} expected`;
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
    void load()
      .catch((err: unknown) => {
        error = err instanceof Error ? err.message : String(err);
      })
      .finally(() => {
        loaded = true;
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
  let counts = $derived.by(() => {
    const tally = new Map<string, number>();
    for (const job of queue?.jobs ?? []) {
      const key = job.state === "active" ? "running" : job.state;
      tally.set(key, (tally.get(key) ?? 0) + 1);
    }
    return tally;
  });
  let countOrder = $derived.by(() => {
    const known = STATE_ORDER.filter((state) => (counts.get(state) ?? 0) > 0);
    const extra = [...counts.keys()].filter((state) => !STATE_ORDER.includes(state as (typeof STATE_ORDER)[number]));
    return [...known, ...extra];
  });
</script>

<div class="page-head">
  <div>
    <h1><Download size={22} strokeWidth={1.75} aria-hidden="true" /> Queue & downloads</h1>
    <p class="lede">Downloads land only inside the armory root. This page follows each running job until it finishes.</p>
  </div>
  {#if live}
    <span class="badge running" title="Reloads the queue every 1.5 seconds while a job is running">
      <span class="dot" aria-hidden="true"></span>
      Live
    </span>
  {/if}
</div>

<ul class="facts">
  <li><strong>Hugging Face</strong> <span><span class="mono">--local-dir</span> writes real files, not a symlink cache.</span></li>
  <li><strong>Ollama</strong> <span>Pulls use a separate server on 127.0.0.1:11435.</span></li>
  <li><strong>Safety</strong> <span>Nothing here deletes a model. Nothing downloads until you confirm and start.</span></li>
</ul>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if notice}<p class="notice" role="status">{notice}</p>{/if}

<div class="toolbar">
  <section class="panel" aria-labelledby="add-heading">
    <h2 id="add-heading" class="group-label"><ListPlus size={14} strokeWidth={1.75} aria-hidden="true" /> Add to the queue</h2>
    <form class="group-actions" onsubmit={(event) => { event.preventDefault(); void run("add", addOne); }}>
      <label class="field grow">Catalog id
        <input type="text" bind:value={catalogId} placeholder="hf:openai/gpt-oss-120b" />
      </label>
      <button class="btn" type="submit" disabled={busyAction === "add"}>{busyAction === "add" ? "Adding…" : "Add"}</button>
      <button class="btn" type="button" disabled={busyAction === "plan"} onclick={() => run("plan", addPlan)}>{busyAction === "plan" ? "Adding…" : "Add from plan"}</button>
    </form>
  </section>

  <section class="panel run" aria-labelledby="run-heading">
    <h2 id="run-heading" class="group-label"><Download size={14} strokeWidth={1.75} aria-hidden="true" /> Download</h2>
    <div class="run-row">
      <div class="group-actions">
        <button class="btn" type="button" disabled={busyAction === "dry"} onclick={() => run("dry", preview)}>{busyAction === "dry" ? "Checking…" : "Dry run"}</button>
        <button class="btn" type="button" disabled={busyAction === "pause"} onclick={() => run("pause", pause)}>{busyAction === "pause" ? "Pausing…" : "Pause"}</button>
        <button class="btn" type="button" disabled={busyAction === "resume"} onclick={() => run("resume", resume)}>{busyAction === "resume" ? "Resuming…" : "Resume"}</button>
      </div>
      <div class="commit">
        <label class="check">
          <input type="checkbox" bind:checked={confirm} />
          I want these files written into the armory
        </label>
        <button
          class="btn primary"
          type="button"
          disabled={busyAction === "start" || !confirm}
          title={confirm ? "Write queued files into the armory" : "Tick the box before starting"}
          onclick={() => run("start", start)}
        ><Play size={16} strokeWidth={1.75} aria-hidden="true" />{busyAction === "start" ? "Starting…" : "Start"}</button>
      </div>
    </div>
    <p class="hint">Start is the only action that writes files. It stays off until the box is checked. Dry run, pause, and resume do not download.</p>
  </section>
</div>

{#if dry}
  <section class="dry" aria-label="Dry run commands">
    <h2 class="group-label">Dry run · nothing downloaded</h2>
    <pre class="script">{dry.jobs.map((job) => [`# ${job.catalog_id ?? job.id}`, ...job.commands, ...job.preflight.map((line) => `# preflight: ${line}`)].join("\n")).join("\n\n")}</pre>
  </section>
{/if}

{#if !loaded}
  <p class="empty-panel">Reading the queue…</p>
{:else if (queue?.jobs.length ?? 0) === 0}
  <p class="empty-panel"><Inbox size={18} strokeWidth={1.75} aria-hidden="true" /> The queue is empty. Add a catalog id, the current model plan, or knowledge packs from the Planner. Nothing downloads until you confirm and start.</p>
{:else}
  <p class="queue-meta">
    <span><b>{queue?.jobs.length}</b> {queue?.jobs.length === 1 ? "job" : "jobs"}</span>
    {#each countOrder as state (state)}
      <span>{stateLabel(state)} <b>{counts.get(state)}</b></span>
    {/each}
    {#if live}<span>Refreshing every 1.5s</span>{/if}
  </p>
  <div class="table-wrap">
    <table class="jobs">
      <caption class="sr-only">Download jobs</caption>
      <colgroup>
        <col class="c-job" />
        <col class="c-state" />
        <col class="c-progress" />
        <col class="c-target" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Job</th>
          <th scope="col">State</th>
          <th scope="col">Progress</th>
          <th scope="col">Target</th>
        </tr>
      </thead>
      <tbody>
        {#each queue?.jobs ?? [] as job (job.id)}
          <tr class:running={job.state === "running" || job.state === "active"} class:paused={job.state === "paused"} class:failed={job.state === "failed"}>
            <td class="cell-job">
              <CopyText text={job.pack_id ?? job.catalog_id ?? job.id} label={job.pack_id ? "Copy pack id" : "Copy catalog id"} prominent />
              <div class="job-meta">
                <span>{job.kind}</span>
                {#if job.pack_id}<span>knowledge pack</span>{/if}
                {#if job.gated}<span class="badge warn">Gated</span>{/if}
              </div>
              {#if job.error}<div class="job-error">{job.error}</div>{/if}
            </td>
            <td class="cell-state">
              <span class="badge {tone(job.state)}">
                {#if tone(job.state) === "running"}<span class="dot" aria-hidden="true"></span>{/if}
                {stateLabel(job.state)}
              </span>
            </td>
            <td class="cell-progress">
              <span class="field-label">Progress</span>
              {#if job.state === "done"}
                <div class="progress-quiet" title={doneTitle(job)}>{doneSize(job)}</div>
              {:else if job.state === "queued"}
                <div class="progress-quiet">{job.bytes_expected != null ? `Expected ${formatBytes(job.bytes_expected)}` : "Size unknown"}</div>
              {:else if job.state === "failed"}
                <div class="progress-quiet">
                  {job.bytes_downloaded > 0 ? `${formatBytes(job.bytes_downloaded)} of ${formatBytes(job.bytes_expected)}` : "No bytes kept"}
                </div>
              {:else}
                <div class="progress-readout">
                  <span>{formatBytes(job.bytes_downloaded)} / {formatBytes(job.bytes_expected)}</span>
                  {#if percent(job) != null}<span class="pct">{percent(job)}%</span>{/if}
                </div>
                {#if percent(job) != null}
                  <div class="bar job" role="meter" aria-label="Download progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent(job)}>
                    <span style="width: {percent(job)}%"></span>
                  </div>
                {:else if active(job)}
                  <div class="bar job indeterminate" aria-hidden="true"><span></span></div>
                {/if}
                {#if job.last_output && active(job)}
                  <div class="logline">
                    <span class="log-k">Latest</span>
                    <CopyText text={job.last_output} label="Copy latest log line" />
                  </div>
                {/if}
              {/if}
            </td>
            <td class="cell-target">
              <span class="field-label">Target</span>
              <CopyText text={job.target} label="Copy target path" />
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
