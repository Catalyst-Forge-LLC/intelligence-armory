<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import Picture from "$lib/Picture.svelte";
  import { formatLocalTime, formatShort, shortenMiddle } from "$lib/format";
  import { programPurpose, shortName } from "$lib/purpose";
  import {
    PAGE_SIZE,
    bannerExplanation,
    groupUntracked,
    pageCount,
    pageOf,
    recordedHash,
    selectIssues,
    statusLabel,
    verdictLabel,
    verdictOf,
    verdictTone,
    type Issue,
    type Report,
    type StatusFilter,
  } from "$lib/verify-view";

  interface Item {
    id: string;
    name: string;
    kind: string;
    bytes: number;
    notes: string;
    runtimes?: string[];
  }
  interface Job {
    catalog_id: string | null;
    state: string;
  }

  let items = $state<Item[]>([]);
  let startable = $state<Item[]>([]);
  let jobs = $state<Job[]>([]);
  let addNote = $state("");
  let checkOpen = $state(false);
  let showAll = $state(false);
  let report = $state<Report | null>(null);
  let error = $state("");
  let busy = $state<"" | "verify" | "baseline">("");
  let loaded = $state(false);
  let baselineOpen = $state(false);
  let baselineAck = $state(false);
  let filter = $state<StatusFilter>("all");
  let query = $state("");
  let problemPage = $state(0);
  let openGroups = $state<Record<string, boolean>>({});
  let groupPages = $state<Record<string, number>>({});

  onMount(() => {
    catalogId = new URLSearchParams(location.search).get("start") ?? "";
    void (async () => {
      try {
        const [catalog, queue] = await Promise.all([api<{ items: Item[] }>("/api/catalog"), api<{ jobs: Job[] }>("/api/queue")]);
        items = catalog.items.filter((item) => item.kind === "runtime" || item.kind === "repo");
        startable = catalog.items.filter((item) => item.kind === "model" && item.runtimes?.some((name) => name === "llama.cpp" || name === "ollama"));
        jobs = queue.jobs;
        report = await api<Report | null>("/api/verify");
        checkOpen = Boolean(report && (report.changed.length || report.missing.length));
        await refreshEndpoints();
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      } finally {
        loaded = true;
      }
    })();
    return () => stopPolling();
  });

  function verdict() {
    return report ? verdictOf(report) : "not_baselined";
  }

  function baselineIsPrimary(): boolean {
    const state = verdict();
    return !report || state === "not_baselined" || state === "untracked";
  }

  function onDiskCount(): number | null {
    if (!report) return null;
    return report.passed + report.extra.length;
  }

  function issueTone(status: string): string {
    if (status === "missing" || status === "changed") return "bad";
    if (status === "extra") return "warn";
    return "";
  }

  function openBaseline(): void {
    baselineAck = false;
    baselineOpen = true;
    error = "";
  }

  function cancelBaseline(): void {
    baselineOpen = false;
    baselineAck = false;
  }

  async function verify(): Promise<void> {
    busy = "verify";
    error = "";
    try {
      const next = await api<Report | null>("/api/verify", { method: "POST", body: "{}" });
      if (!next) throw new Error("Verify returned no report.");
      report = next;
      problemPage = 0;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = "";
    }
  }

  async function writeBaseline(): Promise<void> {
    if (!baselineAck) return;
    busy = "baseline";
    error = "";
    try {
      const next = await api<Report>("/api/verify/baseline", { method: "POST", body: JSON.stringify({ confirm: true }) });
      report = next;
      baselineOpen = false;
      baselineAck = false;
      problemPage = 0;
      openGroups = {};
      filter = "all";
      query = "";
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = "";
    }
  }

  function setFilter(next: StatusFilter): void {
    filter = next;
    problemPage = 0;
  }

  function onSearch(event: Event): void {
    query = (event.currentTarget as HTMLInputElement).value;
    problemPage = 0;
  }

  let selected = $derived(report ? selectIssues(report, filter, query) : []);
  let searching = $derived(query.trim().length > 0);
  let problems = $derived(selected.filter((issue) => issue.status === "changed" || issue.status === "missing"));
  let untracked = $derived(selected.filter((issue) => issue.status === "extra"));
  let groups = $derived(groupUntracked(untracked));
  let flat = $derived(searching || (filter !== "all" && filter !== "extra"));
  let flatRows = $derived(flat ? selected : problems);
  let flatPageCount = $derived(pageCount(flatRows.length));
  let flatVisible = $derived(pageOf(flatRows, problemPage));
  let showHash = $derived(selected.some((issue) => issue.status !== "extra" && Boolean(recordedHash(issue))));
  let columns = $derived(showHash ? 3 : 2);
  let when = $derived(report?.checked_at ? formatLocalTime(report.checked_at) : "");
  let tone = $derived(report ? verdictTone(verdictOf(report)) : "warn");

  interface RunRow {
    id: string;
    catalog_id: string;
    model: string;
    alias: string | null;
    runtime: string;
    kind: string;
    binary: string;
    endpoint: string;
    port: number;
    state: string;
    error: string | null;
    pid: number | null;
  }
  interface RegisteredRow {
    name: string;
    url: string;
    host: string;
    port: number;
    backend: string;
    kind: string;
    models: string[];
  }
  interface EndpointBody {
    endpoints: Array<{ name: string; source: string; url: string; models: string[]; kind: string; state?: string }>;
    runs: RunRow[];
    registered: RegisteredRow[];
    note: string;
  }

  let endpoints = $state<EndpointBody | null>(null);
  let catalogId = $state("");
  let runBusy = $state("");
  let runError = $state("");
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  function runsLive(body: EndpointBody | null): boolean {
    return Boolean(body?.runs.some((run) => run.state === "starting"));
  }

  function stopPolling(): void {
    if (!pollTimer) return;
    clearInterval(pollTimer);
    pollTimer = undefined;
  }

  function watchRuns(body: EndpointBody | null): void {
    if (runsLive(body)) {
      if (pollTimer) return;
      pollTimer = setInterval(() => {
        void refreshEndpoints().catch((err: unknown) => {
          runError = err instanceof Error ? err.message : String(err);
          stopPolling();
        });
      }, 1500);
      return;
    }
    stopPolling();
  }

  async function refreshEndpoints(): Promise<void> {
    const next = await api<EndpointBody>("/api/endpoints");
    endpoints = next;
    watchRuns(next);
  }

  /** Only the queue says whether a program was packed. Anything else is offered, not judged. */
  function packing(id: string): "here" | "coming" | "none" {
    const job = jobs.find((row) => row.catalog_id === id);
    if (!job) return "none";
    return job.state === "done" ? "here" : "coming";
  }

  async function addProgram(item: Item): Promise<void> {
    addNote = "";
    try {
      const body = await api<{ jobs: Job[] }>("/api/queue/add", { method: "POST", body: JSON.stringify({ id: item.id }) });
      jobs = body.jobs;
      addNote = `${item.name} is in the queue. Start it from Queue when you’re ready.`;
    } catch (err) {
      addNote = err instanceof Error ? err.message : String(err);
    }
  }

  function isLibrary(run: RunRow): boolean {
    return run.runtime === "kiwix" || run.kind === "kiwix";
  }

  let running = $derived((endpoints?.runs ?? []).filter((run) => run.state === "running" || run.state === "starting"));
  let stopped = $derived((endpoints?.runs ?? []).filter((run) => run.state !== "running" && run.state !== "starting"));
  let shelf = $derived([...items].sort((a, b) => {
    const order = { here: 0, coming: 1, none: 2 };
    return order[packing(a.id)] - order[packing(b.id)];
  }));
  let trouble = $derived(Boolean(report && (report.changed.length || report.missing.length)));

  const small = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
  let headline = $derived.by(() => {
    if (!loaded) return "Checking what’s running";
    if (running.length === 0) return "Nothing running yet";
    return `${small[running.length] ?? running.length} running on this computer`;
  });

  function stateWords(state: string): string {
    if (state === "failed") return "Didn’t start";
    if (state === "exited") return "Stopped by itself";
    if (state === "stopped") return "Stopped";
    return state;
  }

  /** The server explains every path it looked at. Say the next step first, and keep the rest. */
  function startProblem(message: string): string {
    if (/llama-server is not under|ollama is not under/.test(message)) return "The program that runs this model isn’t packed yet. Add llama.cpp or Ollama below, download it from Queue, then try again.";
    return message;
  }

  async function startCatalog(id: string, runtime?: string, alias?: string | null, port?: number): Promise<void> {
    const catalog_id = id.trim();
    if (!catalog_id) throw new Error("Choose a model to start.");
    runBusy = catalog_id;
    runError = "";
    try {
      await api("/api/runs/start", {
        method: "POST",
        body: JSON.stringify({
          catalog_id,
          runtime: runtime || undefined,
          alias: alias || undefined,
          port: port || undefined,
        }),
      });
      catalogId = "";
      await refreshEndpoints();
    } catch (err) {
      runError = startProblem(err instanceof Error ? err.message : String(err));
    } finally {
      runBusy = "";
    }
  }

  async function stopRun(id: string): Promise<void> {
    runBusy = id;
    runError = "";
    try {
      await api("/api/runs/stop", { method: "POST", body: JSON.stringify({ id }) });
      await refreshEndpoints();
    } catch (err) {
      runError = err instanceof Error ? err.message : String(err);
    } finally {
      runBusy = "";
    }
  }
</script>

<div class="head">
  <h1>{headline}</h1>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if trouble}<p class="banner bad" role="alert">Some files in the armory are damaged or missing. <a href="#check">See which ones</a></p>{/if}

{#if loaded}
  <section class="foam case">
    {#if running.length}
      <div class="plates wide">
        {#each running as run (run.id)}
          <div class="pit">
            <div class="plate live">
              <div class="art"><Picture kind={isLibrary(run) ? "library" : "models"} size="120px" /></div>
              <b class="plate-name">{isLibrary(run) ? "The library" : run.model}</b>
              <span class="plate-note">{run.state === "starting" ? "Starting. A large model can take a minute." : isLibrary(run) ? "Read and search the books you keep" : `Answering now, with ${run.runtime}`}</span>
              <div class="live-foot">
                <CopyText text={run.endpoint} label="Copy address" prominent />
                {#if isLibrary(run) && run.state === "running"}<a class="btn primary small" href={run.endpoint} target="_blank" rel="noreferrer">Open</a>{/if}
                <button class="btn small" type="button" disabled={runBusy !== ""} onclick={() => stopRun(run.id)}>{runBusy === run.id ? "Stopping…" : "Stop"}</button>
              </div>
            </div>
          </div>
        {/each}
      </div>
    {/if}

    <form class="starter" class:first={running.length === 0} onsubmit={(event) => { event.preventDefault(); void startCatalog(catalogId); }}>
      <label class="field grow">{running.length ? "Start another model" : "Start a model"}
        <input type="text" list="startable" bind:value={catalogId} placeholder="Choose one you’ve packed" autocomplete="off" />
      </label>
      <datalist id="startable">{#each startable as item (item.id)}<option value={item.id}>{item.name}</option>{/each}</datalist>
      <button class="btn yellow" type="submit" disabled={runBusy !== "" || catalogId.trim() === ""}>{runBusy === catalogId.trim() && catalogId.trim() ? "Starting…" : "Start"}</button>
    </form>
    {#if runError}<p class="banner bad after" role="alert">{runError}</p>{/if}

    {#if stopped.length}
      <h2 class="tray-name apart">Used before</h2>
      <ul class="lines on-foam">
        {#each stopped as run (run.id)}
          <li>
            <span><b>{isLibrary(run) ? "The library" : run.model}</b> <span class="quiet">{stateWords(run.state)}{run.error ? `. ${run.error}` : ""}</span></span>
            {#if !isLibrary(run)}<button class="btn small" type="button" disabled={runBusy !== ""} onclick={() => startCatalog(run.catalog_id, run.runtime, run.alias, run.port)}>{runBusy === run.catalog_id ? "Starting…" : "Start again"}</button>{/if}
          </li>
        {/each}
      </ul>
    {/if}

    <h2 class="tray-name apart">Programs you can keep</h2>
    {#if addNote}<p class="notice after" role="status">{addNote}</p>{/if}
    <div class="plates">
      {#each showAll ? shelf : shelf.slice(0, 8) as item (item.id)}
        {@const have = packing(item.id)}
        <div class="pit" class:empty={have === "coming"} class:bare={have === "none"}>
          <div class="plate tool">
            <span><b class="plate-name" title={item.name}>{shortName(item.name)}</b><span class="plate-note">{programPurpose(item)}</span></span>
            <span class="tool-foot"><span class="plate-size">{formatShort(item.bytes)}{have === "coming" ? ", in the queue" : ""}</span>
              {#if have === "none"}<button class="btn small" type="button" aria-label="Add {item.name} to the queue" onclick={() => void addProgram(item)}>Add</button>{/if}
            </span>
          </div>
        </div>
      {/each}
    </div>
    {#if shelf.length > 8}<div class="on-foam pager"><button class="btn small" type="button" onclick={() => (showAll = !showAll)}>{showAll ? "Show fewer" : `Show all ${shelf.length}`}</button></div>{/if}
  </section>

  <div class="columns section">
    <div>
      <h2>Use them from the app you like</h2>
      <p class="lede">Copy an address into Open WebUI, LM Studio, Unsloth or any other OpenAI-compatible app. Chat stays there, and the model stays here.</p>
    </div>
    <div>
      <h2>Other computers on your network</h2>
      {#if endpoints?.registered.length}
        <ul class="lines">
          {#each endpoints.registered as endpoint (endpoint.name)}
            <li><span><b>{endpoint.name}</b>{endpoint.models.length ? ` runs ${endpoint.models.join(", ")}` : ""}</span><CopyText text={endpoint.url} label="Copy address" /></li>
          {/each}
        </ul>
      {:else}
        <p class="lede">None saved. To list a model server on another machine, run <code>ia endpoints add</code>.</p>
      {/if}
    </div>
  </div>

  <details class="more" id="check" bind:open={checkOpen}>
    <summary>Check that files are intact</summary>
    <div class="inside">
      {#if report}
        <p class="banner {tone} flat" role="status">
          <strong>{verdictLabel(verdictOf(report))}.</strong>
          {bannerExplanation(report)}
          {#if report.checked_at}Checked <time datetime={report.checked_at} title={report.checked_at}>{when}</time>.{/if}
        </p>
      {:else}
        <p class="lede">Record your files once. After that, a check tells you if any have been damaged or gone missing.</p>
      {/if}
      {#if baselineOpen}
        <div class="banner flat">
          <p>
            This records {onDiskCount() == null ? "every file" : `${onDiskCount()?.toLocaleString()} ${onDiskCount() === 1 ? "file" : "files"}`} in the armory as it is now, and replaces the earlier record. Files stay where they are.
          </p>
          <label class="check"><input type="checkbox" bind:checked={baselineAck} />These files are the ones I want to keep</label>
          <div class="row">
            <button class="btn primary small" type="button" disabled={!baselineAck || busy === "baseline"} onclick={writeBaseline}>{busy === "baseline" ? "Recording…" : "Record them"}</button>
            <button class="btn small" type="button" disabled={busy === "baseline"} onclick={cancelBaseline}>Cancel</button>
          </div>
        </div>
      {:else}
        <div class="row">
          <button class="btn small" class:primary={!baselineIsPrimary()} type="button" disabled={busy !== ""} onclick={verify}>{busy === "verify" ? "Checking every file…" : "Check now"}</button>
          <button class="btn small" class:primary={baselineIsPrimary()} type="button" disabled={busy !== ""} onclick={openBaseline}>{verdict() === "not_baselined" ? "Record my files" : "Record them again"}</button>
        </div>
      {/if}
      {#if report && (report.missing.length || report.changed.length || report.extra.length)}
        <div class="chips">
          <button class="chip" type="button" class:on={filter === "all"} aria-pressed={filter === "all"} onclick={() => setFilter("all")}>All</button>
          <button class="chip" type="button" class:on={filter === "changed"} aria-pressed={filter === "changed"} onclick={() => setFilter("changed")}>Changed {report.changed.length.toLocaleString()}</button>
          <button class="chip" type="button" class:on={filter === "missing"} aria-pressed={filter === "missing"} onclick={() => setFilter("missing")}>Missing {report.missing.length.toLocaleString()}</button>
          <button class="chip" type="button" class:on={filter === "extra"} aria-pressed={filter === "extra"} onclick={() => setFilter("extra")}>Not recorded {report.extra.length.toLocaleString()}</button>
          <input type="search" aria-label="Filter by folder" value={query} placeholder="Filter by folder" oninput={onSearch} />
        </div>
        <div class="table-wrap">
          <table class="data">
            <caption class="sr-only">Files that need a look</caption>
            <thead><tr><th scope="col" style="width: 9rem">State</th><th scope="col">File</th>{#if showHash}<th scope="col" style="width: 13rem">Fingerprint</th>{/if}</tr></thead>
            <tbody>
              {#each flatVisible as issue (issue.status + issue.path)}{@render fileRow(issue)}{/each}
              {#if !flat}
                {#each groups as group (group.key)}
                  <tr>
                    <td>Not recorded</td>
                    <td colspan={columns - 1}>
                      <button class="toggle" type="button" aria-expanded={openGroups[group.key] === true} onclick={() => (openGroups[group.key] = !openGroups[group.key])}>
                        <span aria-hidden="true">{openGroups[group.key] ? "▾" : "▸"}</span><span class="mono">{group.key}</span><span class="quiet">{group.files.length.toLocaleString()} {group.files.length === 1 ? "file" : "files"}</span>
                      </button>
                    </td>
                  </tr>
                  {#if openGroups[group.key]}
                    {#each pageOf(group.files, groupPages[group.key] ?? 0) as issue (issue.path)}{@render fileRow(issue)}{/each}
                    {#if group.files.length > PAGE_SIZE}
                      <tr><td colspan={columns}>{@render pager(group.files.length, groupPages[group.key] ?? 0, (next) => (groupPages[group.key] = next))}</td></tr>
                    {/if}
                  {/if}
                {/each}
              {/if}
              {#if flatVisible.length === 0 && (flat || groups.length === 0)}
                <tr><td colspan={columns} class="empty-note">No files match this filter.</td></tr>
              {/if}
            </tbody>
          </table>
        </div>
        {#if flatRows.length > PAGE_SIZE}{@render pager(flatRows.length, Math.min(problemPage, flatPageCount - 1), (next) => (problemPage = next))}{/if}
      {/if}
    </div>
  </details>
{/if}

{#snippet fileRow(issue: Issue)}
  {@const hash = recordedHash(issue)}
  <tr>
    <td><span class="state {issueTone(issue.status)}">{issue.status === "extra" ? "Not recorded" : statusLabel(issue.status)}</span></td>
    <td><CopyText text={issue.path} label="Copy path" /></td>
    {#if showHash}<td>{#if hash}<CopyText text={hash} display={shortenMiddle(hash)} label="Copy fingerprint" />{:else}None{/if}</td>{/if}
  </tr>
{/snippet}

{#snippet pager(total: number, page: number, setPage: (next: number) => void)}
  {@const pages = pageCount(total)}
  {@const safe = Math.min(page, pages - 1)}
  <div class="pager">
    <button class="btn small" type="button" disabled={safe === 0} onclick={() => setPage(safe - 1)}>Previous</button>
    <span>{(safe * PAGE_SIZE + 1).toLocaleString()} to {Math.min(total, (safe + 1) * PAGE_SIZE).toLocaleString()} of {total.toLocaleString()}</span>
    <button class="btn small" type="button" disabled={safe >= pages - 1} onclick={() => setPage(safe + 1)}>Next</button>
  </div>
{/snippet}

<style>
  .live { display: flex; flex-direction: column; min-height: 210px; padding: 20px 22px; }
  .live .plate-name { max-width: calc(100% - 130px); font-size: 29px; }
  .live .plate-note { max-width: calc(100% - 130px); }
  .art { position: absolute; right: 16px; top: 12px; }
  .live-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: auto; padding-top: 24px; }
  .live-foot > :global(.copy-line) { flex: 1 1 220px; }
  .starter { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; margin: 22px 5px 0; }
  .starter.first { margin-top: 2px; font-size: 19px; }
  .starter .btn { min-width: 130px; }
  .apart { margin-top: 30px; }
  .after { margin: 14px 5px; }
  .flat { margin: 0; }
  .tool { display: flex; flex-direction: column; justify-content: space-between; gap: 14px; min-height: 138px; }
  .tool-foot { display: flex; align-items: center; justify-content: space-between; min-height: 40px; }
  .bare { background: none; box-shadow: inset 0 0 0 1px #5b6872; }
  .bare .plate { background: none; box-shadow: none; color: var(--on-foam); }
  .bare .btn { border-color: #98a8b4 !important; color: #fff !important; }
</style>
