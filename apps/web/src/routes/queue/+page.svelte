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
  }
  interface QueueFile {
    concurrency: number;
    jobs: Job[];
  }
  interface DryRun {
    jobs: Array<{ id: string; catalog_id: string | null; commands: string[]; preflight: string[] }>;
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
  let busy = $state(false);
  let catalogId = $state("");
  let revision = 0;

  function planStatus(added: number, planned: number): string {
    if (planned === 0) return "No items selected in the current plan.";
    if (added === 0) {
      return planned === 1
        ? "All 1 planned item is already in the queue."
        : `All ${planned} planned items are already in the queue.`;
    }
    return added === 1 ? "Added 1 job from the current plan." : `Added ${added} jobs from the current plan.`;
  }

  async function load(): Promise<void> {
    const ticket = revision;
    const next = await api<QueueFile>("/api/queue");
    if (ticket === revision) queue = next;
  }

  onMount(async () => {
    try {
      await load();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  });

  async function addOne(): Promise<void> {
    revision += 1;
    error = "";
    notice = "";
    const id = catalogId.trim();
    if (!id) {
      error = "Enter a catalog id.";
      return;
    }
    try {
      const body = await api<QueueAddResult>("/api/queue/add", { method: "POST", body: JSON.stringify({ id }) });
      queue = body;
      catalogId = "";
      notice = body.added === 1 ? "Added 1 job." : `Added ${body.added} jobs.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function addPlan(): Promise<void> {
    revision += 1;
    error = "";
    notice = "";
    try {
      const body = await api<QueueAddResult>("/api/queue/add", { method: "POST", body: JSON.stringify({ from_plan: true }) });
      queue = body;
      notice = planStatus(body.added, body.planned);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function preview(): Promise<void> {
    error = "";
    try {
      dry = await api<DryRun>("/api/queue/start", { method: "POST", body: JSON.stringify({ dry_run: true }) });
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function start(): Promise<void> {
    if (!confirm) {
      error = "Tick confirm before starting. Start is the only action that downloads.";
      return;
    }
    revision += 1;
    busy = true;
    error = "";
    try {
      const body = await api<{ queue: QueueFile }>("/api/queue/start", { method: "POST", body: JSON.stringify({ confirm: true }) });
      queue = body.queue;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  async function pause(): Promise<void> {
    revision += 1;
    queue = await api<QueueFile>("/api/queue/pause", { method: "POST", body: "{}" });
  }
  async function resume(): Promise<void> {
    revision += 1;
    queue = await api<QueueFile>("/api/queue/resume", { method: "POST", body: "{}" });
  }
</script>

<div class="page-head">
  <div>
    <h1>Queue & downloads</h1>
    <p class="lede">Jobs land only inside the armory root. Hugging Face downloads use <span class="mono">--local-dir</span> so the files are real, not a symlink cache. Ollama pulls go to a separate server on 127.0.0.1:11435.</p>
  </div>
</div>

{#if error}<p class="error">{error}</p>{/if}

<div class="controls">
  <label class="field">Catalog id
    <input type="text" bind:value={catalogId} placeholder="hf:openai/gpt-oss-120b" />
  </label>
  <button class="btn" onclick={addOne}>Add</button>
  <button class="btn" onclick={addPlan}>Add from plan</button>
  <button class="btn" onclick={preview}>Dry run</button>
  <button class="btn" onclick={pause}>Pause</button>
  <button class="btn" onclick={resume}>Resume</button>
</div>
{#if notice}<p class="notice" role="status">{notice}</p>{/if}
<div class="controls">
  <label class="check"><input type="checkbox" bind:checked={confirm} /> confirm: I want these files written into the armory</label>
  <button class="btn primary" disabled={busy || !confirm} onclick={start}>{busy ? "Working…" : "Start"}</button>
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
        <tr>
          <td>
            <div class="mono">{job.catalog_id ?? job.id}</div>
            <div class="path">{job.kind}{job.gated ? " · gated" : ""}</div>
            {#if job.error}<div class="error">{job.error}</div>{/if}
          </td>
          <td class="mono">{job.state}</td>
          <td class="num">{formatBytes(job.bytes_downloaded)} / {formatBytes(job.bytes_expected)}</td>
          <td class="path">{job.target}</td>
        </tr>
      {:else}
        <tr><td colspan="4" class="empty">The queue is empty. Add a catalog id or the current plan. Nothing downloads until you confirm and start.</td></tr>
      {/each}
    </tbody>
  </table>
</div>
