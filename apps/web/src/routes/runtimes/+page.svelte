<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import { formatBytes, formatLocalTime } from "$lib/format";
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
  let baselineOpen = $state(false);
  let baselineAck = $state(false);
  let filter = $state<StatusFilter>("all");
  let query = $state("");
  let problemPage = $state(0);
  let openGroups = $state<Record<string, boolean>>({});
  let groupPages = $state<Record<string, number>>({});

  onMount(async () => {
    try {
      const catalog = await api<{ items: Item[] }>("/api/catalog");
      items = catalog.items.filter((item) => item.kind === "runtime" || item.kind === "repo");
      report = await api<Report | null>("/api/verify");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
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
</script>

<div class="page-head">
  <div>
    <h1>Runtimes & verification</h1>
    <p class="lede">Engines, mirrors, binaries, and wheels archived next to the weights. Verification re-hashes <span class="mono">manifests/SHA256SUMS</span>. Clean means every recorded file matches. An empty manifest is not a baseline. A mismatch keeps the file.</p>
  </div>
  <div class="page-actions">
    {#if baselineIsPrimary()}
      <button class="btn primary" disabled={busy !== ""} onclick={openBaseline}>{busy === "baseline" ? "Recording…" : "Record baseline"}</button>
      <button class="btn" disabled={busy !== ""} onclick={verify}>{busy === "verify" ? "Hashing…" : "Verify armory"}</button>
    {:else}
      <button class="btn primary" disabled={busy !== ""} onclick={verify}>{busy === "verify" ? "Hashing…" : "Verify armory"}</button>
      <button class="btn" disabled={busy !== ""} onclick={openBaseline}>{busy === "baseline" ? "Recording…" : verdict() === "clean" ? "Update baseline" : "Record a new baseline"}</button>
    {/if}
  </div>
</div>

{#if error}<p class="error">{error}</p>{/if}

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
      <button class="btn primary" disabled={!baselineAck || busy === "baseline"} onclick={writeBaseline}>{busy === "baseline" ? "Recording…" : "Write checksums"}</button>
      <button class="btn" disabled={busy === "baseline"} onclick={cancelBaseline}>Cancel</button>
    </div>
  </div>
{/if}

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
      <div class="v" class:error={report.changed.length > 0}>{report.changed.length.toLocaleString()}</div>
      <p class="hint">Recorded files whose bytes no longer match.</p>
    </div>
    <div class="stat">
      <div class="k">Missing</div>
      <div class="v" class:error={report.missing.length > 0}>{report.missing.length.toLocaleString()}</div>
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
      <button class="chip" class:on={filter === "all"} aria-pressed={filter === "all"} onclick={() => setFilter("all")}>All</button>
      <button class="chip" class:on={filter === "changed"} aria-pressed={filter === "changed"} onclick={() => setFilter("changed")}>Changed {report.changed.length.toLocaleString()}</button>
      <button class="chip" class:on={filter === "missing"} aria-pressed={filter === "missing"} onclick={() => setFilter("missing")}>Missing {report.missing.length.toLocaleString()}</button>
      <button class="chip" class:on={filter === "extra"} aria-pressed={filter === "extra"} onclick={() => setFilter("extra")}>Untracked {report.extra.length.toLocaleString()}</button>
      <label class="field">Path
        <input type="search" value={query} placeholder="runtimes/bin/llama.cpp" oninput={onSearch} />
      </label>
    </div>

    <div class="table-wrap" style="margin-bottom: 16px">
      <table>
        <thead>
          <tr>
            <th>Status</th>
            <th>Path</th>
            {#if showHash}<th>Hash</th>{/if}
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
                  <button class="group" aria-expanded={openGroups[group.key] === true} onclick={() => (openGroups[group.key] = !openGroups[group.key])}>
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
    <p class="notice">Nothing to review. Every recorded file matched, and weights/ and runtimes/ have no extra files.</p>
  {/if}
{:else}
  <p class="empty">No verify report yet. <span class="mono">manifests/SHA256SUMS</span> starts empty, so a check lists archived files as untracked until you record a baseline.</p>
{/if}

<div class="table-wrap">
  <table>
    <thead><tr><th>Runtime</th><th>Kind</th><th>Size</th><th>How it is archived</th></tr></thead>
    <tbody>
      {#each items as item (item.id)}
        <tr>
          <td>
            <div>{item.name}</div>
            <div class="path">{item.id}</div>
          </td>
          <td class="mono">{item.kind}</td>
          <td class="num">{formatBytes(item.bytes)}</td>
          <td class="path">{item.notes}</td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>

{#snippet fileRow(issue: Issue)}
  <tr>
    <td><span class="flag {issue.status === "extra" ? "warn" : "bad"}">{statusLabel(issue.status)}</span></td>
    <td class="path">{issue.path}</td>
    {#if showHash}
      <td class="path">{recordedHash(issue) ?? "not recorded"}</td>
    {/if}
  </tr>
{/snippet}

{#snippet pager(total: number, page: number, setPage: (next: number) => void)}
  {@const pages = pageCount(total)}
  {@const safe = Math.min(page, pages - 1)}
  {@const start = safe * PAGE_SIZE + 1}
  {@const end = Math.min(total, (safe + 1) * PAGE_SIZE)}
  <div class="pager-inner">
    <button class="btn" disabled={safe === 0} onclick={() => setPage(safe - 1)}>Previous</button>
    <span class="path">{start.toLocaleString()}–{end.toLocaleString()} of {total.toLocaleString()}</span>
    <button class="btn" disabled={safe >= pages - 1} onclick={() => setPage(safe + 1)}>Next</button>
  </div>
{/snippet}
