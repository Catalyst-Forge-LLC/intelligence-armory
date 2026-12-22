<script lang="ts">
  import { onMount } from "svelte";
  import Tabs from "$lib/Tabs.svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { formatBytes, formatShort } from "$lib/format";
  import { groupDownloads, percentDone, type Download } from "$lib/downloads";
  import { modelPurpose, packPurpose, programPurpose, shortName } from "$lib/purpose";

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

  interface Known {
    name: string;
    purpose: string;
  }

  let queue = $state<QueueFile | null>(null);
  let dry = $state<DryRun | null>(null);
  let error = $state("");
  let notice = $state("");
  let confirm = $state(false);
  let busyAction = $state("");
  let watching = $state(false);
  let loaded = $state(false);
  let catalogId = $state("");
  let known = $state<Record<string, Known>>({});
  let showAll = $state(false);
  let revision = 0;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  function jobsLive(file: QueueFile | null): boolean {
    return Boolean(file?.jobs.some((job) => job.state === "running" || job.state === "active"));
  }

  function planStatus(added: number, planned: number): string {
    if (planned === 0) return "Your plan has no models in it yet.";
    if (added === 0) {
      return planned === 1
        ? "Your planned file is already in the queue."
        : `All ${planned} files in your plan are already in the queue.`;
    }
    return added === 1 ? "Added 1 file from your plan." : `Added ${added} files from your plan.`;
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

  /** Names are a nicety. The queue still works from ids when the catalog cannot be read. */
  async function loadNames(): Promise<void> {
    const [catalog, packs] = await Promise.all([
      api<{ items: Array<{ id: string; name: string; kind: string; category: string; role: string; quant: string | null }> }>("/api/catalog"),
      api<{ items: Array<{ id: string; name: string; kind: string }> }>("/api/packs"),
    ]);
    const next: Record<string, Known> = {};
    for (const item of catalog.items) next[item.id] = { name: shortName(item.name), purpose: item.kind === "model" ? modelPurpose(item) : `${programPurpose(item)}.` };
    for (const item of packs.items) next[item.id] = { name: shortName(item.name), purpose: packPurpose(item) };
    known = next;
  }

  onMount(() => {
    void loadNames().catch(() => undefined);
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
    if (!id) throw new Error("Choose a model or book to add.");
    const body = await api<QueueAddResult>("/api/queue/add", { method: "POST", body: JSON.stringify({ id }) });
    queue = body;
    catalogId = "";
    notice = body.added === 1 ? "Added to the queue." : body.added === 0 ? "That’s already in the queue." : `Added ${body.added} files.`;
  }

  async function addPlan(): Promise<void> {
    const body = await api<QueueAddResult>("/api/queue/add", { method: "POST", body: JSON.stringify({ from_plan: true }) });
    queue = body;
    notice = planStatus(body.added, body.planned);
  }

  async function preview(): Promise<void> {
    dry = await api<DryRun>("/api/queue/start", { method: "POST", body: JSON.stringify({ dry_run: true }) });
    notice = dry.jobs.length ? "Dry run ready below. Nothing was downloaded." : "There’s nothing waiting to download.";
  }

  async function start(): Promise<void> {
    if (!confirm) throw new Error("Tick the box before starting.");
    const body = await api<StartBody>("/api/queue/start", { method: "POST", body: JSON.stringify({ confirm: true }) });
    queue = body.queue;
    watching = body.running;
    if (body.already_running) notice = "Already downloading.";
    else if (!body.running) notice = "Nothing is waiting to download.";
    else notice = "Downloading. You can leave this page.";
    watchIfNeeded();
  }

  async function pause(): Promise<void> {
    queue = await api<QueueFile>("/api/queue/pause", { method: "POST", body: "{}" });
    watching = jobsLive(queue);
    notice = "Paused. Files that were partly downloaded are kept.";
    watchIfNeeded();
  }

  async function resume(): Promise<void> {
    queue = await api<QueueFile>("/api/queue/resume", { method: "POST", body: "{}" });
    notice = "Ready. Tick the box and start when you want to continue.";
    watchIfNeeded();
  }

  let live = $derived(jobsLive(queue) || watching);
  let downloads = $derived(groupDownloads(queue?.jobs ?? []));
  let packed = $derived(downloads.filter((row) => row.state === "done"));
  let coming = $derived(downloads.filter((row) => row.state !== "done"));
  let largest = $derived(Math.max(1, ...coming.map((row) => row.expected ?? 0)));
  let total = $derived(downloads.reduce((sum, row) => sum + (row.expected ?? row.downloaded), 0));
  let arrived = $derived(downloads.reduce((sum, row) => sum + Math.min(row.downloaded, row.expected ?? row.downloaded), 0));

  let headline = $derived.by(() => {
    if (!loaded) return "Reading the queue";
    if (!queue?.jobs.length) return "Nothing to pack yet";
    if (coming.length === 0) return "Everything is packed";
    return `${formatShort(arrived)} of ${formatShort(total)} packed`;
  });

  function saying(row: Download): string {
    const pct = percentDone(row);
    if (row.state === "running") return pct == null ? "Downloading" : `${pct}% packed`;
    if (row.state === "failed") return "Stopped";
    if (row.state === "paused") return pct ? `Paused at ${pct}%` : "Paused";
    return live ? "Up next" : "Waiting to start";
  }

  function amount(row: Download): string {
    const size = row.downloaded > 0 ? `${formatShort(row.downloaded)} of ${formatShort(row.expected)}` : formatShort(row.expected);
    return row.files > 1 ? `${size}, ${row.filesDone} of ${row.files} files` : size;
  }
</script>

<Tabs label="Planner" tabs={[{ href: "/planner", label: "Plan" }, { href: "/queue", label: "Downloads" }]} />

<div class="head">
  <h1>{headline}</h1>
  <div class="actions">
    {#if live}
      <button class="btn primary" type="button" disabled={busyAction === "pause"} onclick={() => run("pause", pause)}>{busyAction === "pause" ? "Pausing…" : "Pause downloads"}</button>
    {:else if coming.some((row) => row.state === "paused" || row.state === "failed")}
      <button class="btn" type="button" disabled={busyAction === "resume"} onclick={() => run("resume", resume)}>{busyAction === "resume" ? "Getting ready…" : "Get these ready again"}</button>
    {/if}
  </div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if notice}<p class="notice" role="status">{notice}</p>{/if}

<section class="foam case" aria-label="Downloads">
  {#if loaded && coming.length > 0 && !live}
    <div class="go on-foam">
      <label class="check"><input type="checkbox" bind:checked={confirm} />Download these files into my armory</label>
      <button class="btn yellow" type="button" disabled={busyAction === "start" || !confirm} title={confirm ? "" : "Tick the box first"} onclick={() => run("start", start)}>{busyAction === "start" ? "Starting…" : "Start downloading"}</button>
    </div>
  {/if}

  {#each showAll ? coming : coming.slice(0, 12) as row (row.id)}
    {@const pct = percentDone(row)}
    {@const item = known[row.id]}
    <article class="job">
      <div class="lane">
        <div class="hole" style:width="{Math.max(4, ((row.expected ?? 0) / largest) * 100)}%">
          {#if pct != null && pct > 0}
            <div class="fill" style:width="calc({pct}% - 8px)" role="meter" aria-label="{item?.name ?? row.id}, downloaded" aria-valuemin="0" aria-valuemax="100" aria-valuenow={pct}></div>
          {/if}
          <div class="words">
            <b>{item?.name ?? row.id}</b>
            {#if item}<span>{item.purpose}</span>{/if}
          </div>
        </div>
      </div>
      <div class="side on-foam">
        <b>{saying(row)}</b>
        <span class="quiet">{amount(row)}</span>
        {#if row.gated && !row.errors.length}<span class="quiet">Needs a Hugging Face sign-in</span>{/if}
        {#each row.errors.slice(0, 2) as problem}<p class="wrong">{problem}</p>{/each}
        {#if row.latest}<CopyText text={row.latest} label="Copy the latest line from this download" />{/if}
      </div>
    </article>
  {/each}

  {#if loaded && coming.length === 0}
    <div class="pit empty rest">
      <div class="plate">
        <b class="plate-name">{packed.length ? "Nothing left to download" : "Choose what to pack"}</b>
        <span class="plate-note">{packed.length ? "Add more from Planner whenever you like." : "Planner sizes a list to this computer and drive. Add it here, then start when you’re ready."}</span>
        <a class="btn primary" href="/planner">Open Planner</a>
      </div>
    </div>
  {:else if !loaded}
    <p class="empty-note">Reading the queue…</p>
  {/if}

  {#if coming.length > 12}<div class="on-foam pager"><button class="btn small" type="button" onclick={() => (showAll = !showAll)}>{showAll ? "Show fewer" : `Show all ${coming.length}`}</button></div>{/if}
</section>

<div class="under">
  <p class="lede">Steel fills each cutout as the file arrives. Stop whenever you like. Files that were partly downloaded are kept.</p>
  <form class="row" onsubmit={(event) => { event.preventDefault(); void run("add", addOne); }}>
    <label class="field grow">Add something else
      <input type="text" list="known-ids" bind:value={catalogId} placeholder="hf:openai/gpt-oss-120b" autocomplete="off" />
    </label>
    <datalist id="known-ids">{#each Object.entries(known) as [id, item] (id)}<option value={id}>{item.name}</option>{/each}</datalist>
    <button class="btn" type="submit" disabled={busyAction === "add"}>{busyAction === "add" ? "Adding…" : "Add"}</button>
    <button class="btn" type="button" disabled={busyAction === "plan"} onclick={() => run("plan", addPlan)}>{busyAction === "plan" ? "Adding…" : "Add my model plan"}</button>
  </form>
</div>

{#if packed.length}
  <details class="more">
    <summary>Packed already, {packed.length}</summary>
    <ul class="lines inside">
      {#each packed as row (row.id)}
        <li><span class="name">{known[row.id]?.name ?? row.id}</span><span>{formatBytes(row.downloaded)}</span><CopyText text={row.target} label="Copy where it lives" /></li>
      {/each}
    </ul>
  </details>
{/if}

{#if coming.length}
  <details class="more">
    <summary>See the commands first</summary>
    <div class="inside">
      <p class="lede">A dry run lists the exact commands and checks. It doesn’t download anything.</p>
      <div class="row"><button class="btn small" type="button" disabled={busyAction === "dry"} onclick={() => run("dry", preview)}>{busyAction === "dry" ? "Checking…" : "Do a dry run"}</button></div>
      {#if dry?.jobs.length}
        <pre class="script">{dry.jobs.map((job) => [`# ${job.catalog_id ?? job.id}`, ...job.commands, ...job.preflight.map((line) => `# check: ${line}`)].join("\n")).join("\n\n")}</pre>
      {/if}
    </div>
  </details>
{/if}

<style>
  .go { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 24px; margin: 0 4px 14px; font-size: 18px; }
  .job { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 28px; padding: 8px 4px; }
  .lane { flex: 999 1 460px; min-width: 0; }
  .hole { position: relative; min-width: min(100%, 300px); min-height: 104px; border-radius: 11px; background: var(--yellow); box-shadow: var(--well); }
  .fill { position: absolute; left: 4px; top: 4px; bottom: 4px; border-radius: 7px; background: var(--steel); box-shadow: var(--steel-edge); transition: width 0.4s; }
  .words { position: relative; padding: 17px 22px; color: var(--ink); line-height: 1.2; }
  .words b { display: block; font-size: 24px; font-weight: 650; font-stretch: 82%; overflow-wrap: anywhere; }
  .words span { display: block; margin-top: 6px; font-stretch: 86%; }
  .side { flex: 1 1 230px; min-width: 0; max-width: 100%; display: flex; flex-direction: column; gap: 3px; }
  .side b { font-size: 20px; font-weight: 650; }
  .wrong { color: #ffc9c4; overflow-wrap: anywhere; }
  .rest .plate { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; min-height: 220px; padding: 26px 28px; }
  .rest .plate-name { font-size: 32px; }
  .rest .btn { margin-top: auto; }
  .under { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 20px 48px; margin-top: 30px; }
  .under .lede { flex: 1 1 320px; max-width: 52ch; }
  .under form { flex: 1 1 520px; }
</style>
