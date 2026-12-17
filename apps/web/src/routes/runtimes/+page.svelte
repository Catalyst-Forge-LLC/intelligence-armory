<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { formatBytes, formatLocalTime, shortenMiddle } from "$lib/format";
  import { Cpu, Inbox, ShieldCheck } from "@lucide/svelte";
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
    source: { type: string; git?: Array<{ url: string }>; pip?: string[] };
  }

  let items = $state<Item[]>([]);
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
    void (async () => {
      try {
        const catalog = await api<{ items: Item[] }>("/api/catalog");
        items = catalog.items.filter((item) => item.kind === "runtime" || item.kind === "repo");
        report = await api<Report | null>("/api/verify");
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

  function stateTone(state: string): string {
    if (state === "running" || state === "starting") return "running";
    if (state === "failed" || state === "exited") return "bad";
    if (state === "stopped") return "warn";
    return "";
  }

  async function startCatalog(id: string, runtime?: string, alias?: string | null, port?: number): Promise<void> {
    const catalog_id = id.trim();
    if (!catalog_id) throw new Error("Enter a catalog id.");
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
      runError = err instanceof Error ? err.message : String(err);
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

<div class="page-head">
  <div>
    <h1><Cpu size={22} strokeWidth={1.75} aria-hidden="true" /> Runtimes & verification</h1>
    <p class="lede">Engines, mirrors, binaries, and wheels archived next to the weights. Verification re-hashes <span class="mono">manifests/SHA256SUMS</span>. Clean means every recorded file matches. An empty manifest is not a baseline. A mismatch keeps the file.</p>
  </div>
  <div class="page-actions">
    {#if baselineIsPrimary()}
      <button class="btn primary" type="button" disabled={busy !== ""} onclick={openBaseline}><ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />{busy === "baseline" ? "Recording…" : "Record baseline"}</button>
      <button class="btn" type="button" disabled={busy !== ""} onclick={verify}>{busy === "verify" ? "Hashing…" : "Verify armory"}</button>
    {:else}
      <button class="btn primary" type="button" disabled={busy !== ""} onclick={verify}><ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />{busy === "verify" ? "Hashing…" : "Verify armory"}</button>
      <button class="btn" type="button" disabled={busy !== ""} onclick={openBaseline}>{busy === "baseline" ? "Recording…" : verdict() === "clean" ? "Update baseline" : "Record a new baseline"}</button>
    {/if}
  </div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}

{#if loaded}
  <section class="panel run endpoints">
    <h2 class="group-label">Endpoints</h2>
    <p class="hint">Loopback runs and registered OpenAI-compatible servers. <span class="mono">ia endpoints --json</span> is the list ollanet can paste into its config. This page does not chat.</p>
    <form class="controls" onsubmit={(event) => { event.preventDefault(); void startCatalog(catalogId); }}>
      <label class="field grow">Catalog id
        <input type="text" bind:value={catalogId} placeholder="hf:unsloth/Qwen4-35B-A3B-GGUF" autocomplete="off" />
      </label>
      <button class="btn primary" type="submit" disabled={runBusy !== "" || catalogId.trim() === ""}>{runBusy === catalogId.trim() && catalogId.trim() ? "Starting…" : "Start"}</button>
    </form>
    {#if runError}<p class="banner bad" role="alert">{runError}</p>{/if}
    {#if endpoints && (endpoints.runs.length > 0 || endpoints.registered.length > 0)}
      <div class="table-wrap">
        <table class="data endpoints-table">
          <caption class="sr-only">Running and registered endpoints</caption>
          <colgroup>
            <col class="c-name" />
            <col class="c-where" />
            <col class="c-state" />
            <col class="c-act" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Server</th>
              <th scope="col">Endpoint</th>
              <th scope="col">State</th>
              <th scope="col"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {#each endpoints.runs as run (run.id)}
              <tr>
                <td>
                  <div>{run.model}</div>
                  <div class="meta" title={run.binary}>{run.runtime} · {run.binary}</div>
                  {#if run.error}<div class="meta">{run.error}</div>{/if}
                </td>
                <td><CopyText text={run.endpoint} label="Copy endpoint" /></td>
                <td><span class="badge {stateTone(run.state)}">{#if run.state === "running" || run.state === "starting"}<span class="dot" aria-hidden="true"></span>{/if}{run.state}</span></td>
                <td>
                  {#if run.state === "running" || run.state === "starting"}
                    <button class="btn" type="button" disabled={runBusy !== ""} onclick={() => stopRun(run.id)}>{runBusy === run.id ? "Stopping…" : "Stop"}</button>
                  {:else if run.runtime === "kiwix" || run.kind === "kiwix"}
                    <span class="path">kiwix</span>
                  {:else}
                    <button class="btn" type="button" disabled={runBusy !== ""} onclick={() => startCatalog(run.catalog_id, run.runtime, run.alias, run.port)}>{runBusy === run.catalog_id ? "Starting…" : "Start"}</button>
                  {/if}
                </td>
              </tr>
            {/each}
            {#each endpoints.registered as endpoint (endpoint.name)}
              <tr>
                <td>
                  <div>{endpoint.name}</div>
                  <div class="meta">{endpoint.kind} · {endpoint.models.join(", ") || "no model alias"}</div>
                </td>
                <td><CopyText text={endpoint.url} label="Copy endpoint" /></td>
                <td><span class="badge">registered</span></td>
                <td><span class="path">remote</span></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {:else if endpoints}
      <p class="empty-panel"><Inbox size={18} strokeWidth={1.75} aria-hidden="true" /> No running or registered endpoints. Start a catalog id, or record a remote server with <span class="mono">ia endpoints add &lt;name&gt; &lt;url&gt;</span>.</p>
    {/if}
  </section>
{/if}

{#if baselineOpen}
  <div class="banner warn">
    <p>
      {#if onDiskCount() == null}
        This writes <span class="mono">manifests/SHA256SUMS</span> for the files currently under weights/ and runtimes/.
      {:else}
        This writes <span class="mono">manifests/SHA256SUMS</span> for {onDiskCount()?.toLocaleString()} {onDiskCount() === 1 ? "file" : "files"} currently under weights/ and runtimes/.
      {/if}
      Checksums for those paths are replaced. Files are not deleted or moved.
    </p>
    <label class="check"><input type="checkbox" bind:checked={baselineAck} /> I want to record this baseline</label>
    <div class="controls">
      <button class="btn primary" type="button" disabled={!baselineAck || busy === "baseline"} onclick={writeBaseline}>{busy === "baseline" ? "Recording…" : "Write checksums"}</button>
      <button class="btn" type="button" disabled={busy === "baseline"} onclick={cancelBaseline}>Cancel</button>
    </div>
  </div>
{/if}

{#if !loaded}
  <p class="empty-panel">Loading runtimes…</p>
{:else}
  {#if report}
    <p class="banner {tone}" role="status">
      <strong class="verdict {verdictOf(report)}">{verdictLabel(verdictOf(report))}</strong>
      {bannerExplanation(report)}
      {#if report.checked_at}
        Checked <time datetime={report.checked_at} title={report.checked_at}>{when}</time>.
      {/if}
    </p>

    <section class="stats">
      <div class="stat">
        <div class="k">Matched</div>
        <div class="v" class:ok={report.passed > 0 && report.changed.length === 0 && report.missing.length === 0}>{report.passed.toLocaleString()}</div>
        <p class="hint">Files whose bytes match the recorded checksum.</p>
      </div>
      <div class="stat">
        <div class="k">Changed</div>
        <div class="v" class:bad={report.changed.length > 0}>{report.changed.length.toLocaleString()}</div>
        <p class="hint">Recorded files whose bytes no longer match.</p>
      </div>
      <div class="stat">
        <div class="k">Missing</div>
        <div class="v" class:bad={report.missing.length > 0}>{report.missing.length.toLocaleString()}</div>
        <p class="hint">Recorded files that are not on disk anymore.</p>
      </div>
      <div class="stat">
        <div class="k">Untracked</div>
        <div class="v" class:warn={report.extra.length > 0}>{report.extra.length.toLocaleString()}</div>
        <p class="hint">Files on disk that have no checksum yet.</p>
      </div>
    </section>

    {#if report.missing.length || report.changed.length || report.extra.length}
      <div class="filters">
        <button class="chip" type="button" class:on={filter === "all"} aria-pressed={filter === "all"} onclick={() => setFilter("all")}>All</button>
        <button class="chip" type="button" class:on={filter === "changed"} aria-pressed={filter === "changed"} onclick={() => setFilter("changed")}>Changed {report.changed.length.toLocaleString()}</button>
        <button class="chip" type="button" class:on={filter === "missing"} aria-pressed={filter === "missing"} onclick={() => setFilter("missing")}>Missing {report.missing.length.toLocaleString()}</button>
        <button class="chip" type="button" class:on={filter === "extra"} aria-pressed={filter === "extra"} onclick={() => setFilter("extra")}>Untracked {report.extra.length.toLocaleString()}</button>
        <label class="field grow">Path
          <input type="search" value={query} placeholder="runtimes/bin/llama.cpp" oninput={onSearch} />
        </label>
      </div>

      <div class="table-wrap follow">
        <table class="data verify">
          <caption class="sr-only">Verification problems</caption>
          <colgroup>
            <col class="c-status" />
            <col class="c-path" />
            {#if showHash}<col class="c-hash" />{/if}
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Status</th>
              <th scope="col">Path</th>
              {#if showHash}<th scope="col">Hash</th>{/if}
            </tr>
          </thead>
          <tbody>
            {#each flatVisible as issue (issue.status + issue.path)}
              {@render fileRow(issue)}
            {/each}
            {#if !flat}
              {#each groups as group (group.key)}
                <tr>
                  <td colspan={columns}>
                    <button class="group" type="button" aria-expanded={openGroups[group.key] === true} onclick={() => (openGroups[group.key] = !openGroups[group.key])}>
                      <span class="caret">{openGroups[group.key] ? "▾" : "▸"}</span>
                      <span class="mono">{group.key}</span>
                      <span class="path">{group.files.length.toLocaleString()} {group.files.length === 1 ? "file" : "files"}</span>
                    </button>
                  </td>
                </tr>
                {#if openGroups[group.key]}
                  {#each pageOf(group.files, groupPages[group.key] ?? 0) as issue (issue.path)}
                    {@render fileRow(issue)}
                  {/each}
                  {#if group.files.length > PAGE_SIZE}
                    <tr>
                      <td colspan={columns}>
                        {@render pager(group.files.length, groupPages[group.key] ?? 0, (next) => (groupPages[group.key] = next))}
                      </td>
                    </tr>
                  {/if}
                {/if}
              {/each}
            {/if}
            {#if flatVisible.length === 0 && (flat || groups.length === 0)}
              <tr><td colspan={columns} class="empty">No paths match this filter.</td></tr>
            {/if}
          </tbody>
        </table>
      </div>
      {#if flatRows.length > PAGE_SIZE}
        <div class="pager">{@render pager(flatRows.length, Math.min(problemPage, flatPageCount - 1), (next) => (problemPage = next))}</div>
      {/if}
    {:else}
      <p class="empty-panel">Nothing to review. Every recorded file matched, and weights/ and runtimes/ have no extra files.</p>
    {/if}
  {:else}
    <p class="empty-panel"><Inbox size={18} strokeWidth={1.75} aria-hidden="true" /> No verify report yet. <span class="mono">manifests/SHA256SUMS</span> starts empty, so a check lists archived files as untracked until you record a baseline.</p>
  {/if}

  <div class="table-wrap">
    <table class="data runtimes">
      <caption class="sr-only">Runtimes in the catalog</caption>
      <colgroup>
        <col class="c-name" />
        <col class="c-kind" />
        <col class="c-size" />
        <col class="c-notes" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Runtime</th>
          <th scope="col">Kind</th>
          <th scope="col">Size</th>
          <th scope="col">How it is archived</th>
        </tr>
      </thead>
      <tbody>
        {#each items as item (item.id)}
          <tr>
            <td>
              <div>{item.name}</div>
              <CopyText text={item.id} label="Copy catalog id" />
            </td>
            <td class="mono">{item.kind}</td>
            <td class="num">{formatBytes(item.bytes)}</td>
            <td class="notes">{item.notes}</td>
          </tr>
        {:else}
          <tr><td colspan="4" class="empty">No runtimes in the catalog.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}

{#snippet fileRow(issue: Issue)}
  {@const hash = recordedHash(issue)}
  <tr>
    <td><span class="badge {issueTone(issue.status)}">{statusLabel(issue.status)}</span></td>
    <td><CopyText text={issue.path} label="Copy path" /></td>
    {#if showHash}
      <td>
        {#if hash}
          <CopyText text={hash} display={shortenMiddle(hash)} label="Copy hash" />
        {:else}
          <span class="progress-quiet">not recorded</span>
        {/if}
      </td>
    {/if}
  </tr>
{/snippet}

{#snippet pager(total: number, page: number, setPage: (next: number) => void)}
  {@const pages = pageCount(total)}
  {@const safe = Math.min(page, pages - 1)}
  {@const start = safe * PAGE_SIZE + 1}
  {@const end = Math.min(total, (safe + 1) * PAGE_SIZE)}
  <div class="pager-inner">
    <button class="btn" type="button" disabled={safe === 0} onclick={() => setPage(safe - 1)}>Previous</button>
    <span class="path">{start.toLocaleString()}–{end.toLocaleString()} of {total.toLocaleString()}</span>
    <button class="btn" type="button" disabled={safe >= pages - 1} onclick={() => setPage(safe + 1)}>Next</button>
  </div>
{/snippet}
