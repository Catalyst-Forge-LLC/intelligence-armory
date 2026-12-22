<script lang="ts">
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import type { Snippet } from "svelte";
  import { formatBytes, formatShort, licenseLimitFlags, licenseName } from "$lib/format";

  let { budgetBytes, modelBytes, modelHeldBytes, saving, computer, drive, decisions }: {
    budgetBytes: number;
    modelBytes: number;
    modelHeldBytes: number;
    saving: boolean;
    computer: Snippet;
    drive: Snippet;
    decisions: Snippet;
  } = $props();

  interface PackItem {
    id: string;
    name: string;
    kind: string;
    tier: string;
    bytes: number;
    bytes_estimated: boolean;
    snapshot: string | null;
    license: { id: string; review: boolean; attribution?: string };
    provenance: { publisher: string; source_url: string };
    source: { type: string; gated?: boolean };
    notes?: string;
  }
  interface PackRef {
    id: string;
    name: string;
    tier: string;
    bytes: number;
    reason: string;
  }
  interface Space {
    need_bytes: number;
    reserve_bytes: number;
    disk_free_bytes: number | null;
    fits: boolean | null;
    shortfall_bytes: number;
  }
  interface Holding {
    id: string;
    bytes_on_disk: number;
    status: string;
  }
  interface PackPlan {
    tier: string;
    selection: "tier" | "ids";
    budget_bytes: number;
    model_selected_bytes: number;
    model_preset: string;
    selected: PackRef[];
    deferred: PackRef[];
    replaced: Array<{ id: string; by: string }>;
    totals: { selected_bytes: number; deferred_bytes: number; combined_bytes: number; free_bytes: number };
    tier_totals: Record<string, number>;
    disk_free_bytes: number | null;
    space: Space;
    on_disk: Holding[];
  }
  interface QueueResult {
    added: number;
    skipped: number;
    deferred: number;
    planned: number;
  }

  const tiers = [
    { id: "K0", label: "Pocket", title: "Pocket. The bag." },
    { id: "K1", label: "Practical", title: "Practical. The working library. Includes Pocket." },
    { id: "K2", label: "Deep", title: "Deep. The long library. Includes Practical." },
    { id: "K3", label: "Archive", title: "Archive. The warehouse. Includes Deep." },
  ];
  const views = [
    { id: "all", label: "All" },
    { id: "selected", label: "Selected" },
    { id: "review", label: "Review" },
    { id: "deferred", label: "Left out" },
  ];
  const tierName: Record<string, string> = {
    K0: "Pocket",
    K1: "Practical",
    K2: "Deep",
    K3: "Archive",
  };

  let items = $state<PackItem[]>([]);
  let catalog: PackItem[] = [];
  let plan = $state<PackPlan | null>(null);
  let tier = $state("K0");
  let customIds = $state<string[] | null>(null);
  let view = $state("all");
  let query = $state("");
  let showAll = $state(false);
  let error = $state("");
  let status = $state("");
  let loading = $state(true);
  let refreshing = $state(false);
  let queuing = $state(false);
  let request = 0;
  let sawPlan = false;

  $effect(() => {
    const budget = budgetBytes;
    const models = modelBytes;
    const picked = tier;
    const idKey = customIds === null ? "tier" : `ids:${customIds.join("\0")}`;
    const ticket = ++request;
    refreshing = sawPlan;
    void load(budget, models, picked, idKey, ticket);
  });

  async function load(budget: number, models: number, picked: string, idKey: string, ticket: number): Promise<void> {
    void models;
    const ids = idKey === "tier" ? null : idKey.length === 4 ? [] : idKey.slice(4).split("\0");
    try {
      if (catalog.length === 0) {
        const fetched = await api<{ items: PackItem[] }>("/api/packs");
        if (ticket !== request) return;
        catalog = fetched.items;
      }
      const next = ids
        ? await api<PackPlan>("/api/packs/plan", { method: "POST", body: JSON.stringify({ ids, budget: String(budget) }) })
        : await api<PackPlan>(`/api/packs/plan?tier=${encodeURIComponent(picked)}&budget=${budget}`);
      if (ticket !== request) return;
      items = catalog;
      plan = next;
      error = "";
    } catch (err) {
      if (ticket !== request) return;
      error = err instanceof Error ? err.message : String(err);
    } finally {
      if (ticket === request) {
        loading = false;
        refreshing = false;
        sawPlan = true;
      }
    }
  }

  function pickTier(next: string): void {
    tier = next;
    customIds = null;
    status = "";
  }

  function toggle(id: string): void {
    if (!plan) return;
    const current = customIds ?? [...plan.selected.map((row) => row.id), ...plan.deferred.map((row) => row.id)];
    customIds = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    status = "";
  }

  async function queueSelection(): Promise<void> {
    if (!plan || queuing) return;
    queuing = true;
    error = "";
    status = "";
    const body = customIds === null
      ? { tier, budget: String(budgetBytes) }
      : { ids: customIds, budget: String(budgetBytes) };
    try {
      const result = await api<QueueResult>("/api/packs/queue", { method: "POST", body: JSON.stringify(body) });
      status = queueMessage(result);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      queuing = false;
    }
  }

  /** Models and library together. Queue still waits for a separate confirm before anything downloads. */
  async function queuePlan(): Promise<void> {
    if (queuing) return;
    queuing = true;
    error = "";
    status = "";
    const parts: string[] = [];
    try {
      if (plan && plan.selected.length > 0) {
        const body = customIds === null ? { tier, budget: String(budgetBytes) } : { ids: customIds, budget: String(budgetBytes) };
        const packs = await api<QueueResult>("/api/packs/queue", { method: "POST", body: JSON.stringify(body) });
        parts.push(`${packs.added} library ${packs.added === 1 ? "file" : "files"}`);
      }
      if (modelBytes > 0) {
        const models = await api<{ added: number }>("/api/queue/add", { method: "POST", body: JSON.stringify({ from_plan: true }) });
        parts.unshift(models.added === 1 ? "1 model or program" : `${models.added} models and programs`);
      }
      status = `Added ${parts.join(" and ")} to the queue. Nothing downloads until you start it there.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      queuing = false;
    }
  }

  function queueMessage(result: QueueResult): string {
    const leftOut = result.deferred > 0
      ? ` ${result.deferred} ${result.deferred === 1 ? "pack was" : "packs were"} left out by the disk budget.`
      : "";
    if (result.planned === 0) return `Nothing in this selection fits the disk budget.${leftOut}`;
    if (result.added === 0) {
      return result.skipped > 0
        ? `Those packs are already in the queue.${leftOut}`
        : `Nothing new to queue.${leftOut}`;
    }
    const jobs = result.added === 1 ? "1 job" : `${result.added} jobs`;
    const already = result.skipped > 0 ? ` ${result.skipped} already queued.` : "";
    return `Queued ${jobs}.${already}${leftOut}`;
  }

  let rows = $derived.by(() => {
    if (!plan) return [];
    const selected = new Map(plan.selected.map((row) => [row.id, row]));
    const deferred = new Map(plan.deferred.map((row) => [row.id, row]));
    const replaced = new Map(plan.replaced.map((row) => [row.id, row.by]));
    const disk = new Map(plan.on_disk.map((row) => [row.id, row]));
    const names = new Map(items.map((item) => [item.id, item.name]));
    let list = items.map((item) => {
      const kept = selected.get(item.id);
      const cut = deferred.get(item.id);
      const by = replaced.get(item.id);
      const state = kept ? "selected" : cut ? "deferred" : by ? "replaced" : "available";
      const reason = kept?.reason ?? cut?.reason ?? (by ? `replaced by ${names.get(by) ?? by}` : state === "available" && customIds === null ? `not in ${tier}` : "");
      return { item, state, wanted: state === "selected" || state === "deferred", reason, disk: disk.get(item.id) };
    });
    if (view === "selected") list = list.filter((row) => row.state === "selected" || row.state === "deferred");
    if (view === "review") list = list.filter((row) => row.item.license.review);
    if (view === "deferred") list = list.filter((row) => row.state === "deferred" || row.state === "replaced");
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((row) => `${row.item.name} ${row.item.id} ${row.item.license.id} ${row.item.provenance.publisher} ${row.item.notes ?? ""}`.toLowerCase().includes(q));
  });

  let reviewKept = $derived.by(() => {
    if (!plan) return [];
    const ids = new Set(plan.selected.map((row) => row.id));
    return items.filter((item) => ids.has(item.id) && item.license.review);
  });

  let packBytes = $derived(plan?.totals.selected_bytes ?? 0);
  let packHeld = $derived.by(() => {
    if (!plan) return 0;
    const ids = new Set(plan.selected.map((row) => row.id));
    return Math.min(packBytes, plan.on_disk.filter((row) => ids.has(row.id)).reduce((sum, row) => sum + row.bytes_on_disk, 0));
  });
  let used = $derived(modelBytes + packBytes);
  let modelsHere = $derived(Math.min(modelBytes, modelHeldBytes));
  let toGet = $derived(Math.max(0, used - modelsHere - packHeld));
  let spare = $derived(budgetBytes - used);

  /** The drive as a case: steel is here, yellow is still to download, bare foam is free. */
  let cuts = $derived.by(() => {
    const whole = Math.max(budgetBytes, used, 1);
    return [
      { name: "Models you have", bytes: modelsHere, here: true },
      { name: "Library you have", bytes: packHeld, here: true },
      { name: "Models to get", bytes: modelBytes - modelsHere, here: false },
      { name: "Library to get", bytes: packBytes - packHeld, here: false },
    ].filter((cut) => cut.bytes > whole * 0.0005).map((cut) => ({ ...cut, width: (cut.bytes / whole) * 100 }));
  });

  let headline = $derived.by(() => {
    if (!plan) return "Working out what fits";
    if (used === 0) return "Choose what to pack";
    return spare >= 0 ? `${formatShort(used)} fits, with ${formatShort(spare)} to spare` : `${formatShort(used)} is ${formatShort(-spare)} too much`;
  });

  let blockQueue = $derived.by(() => {
    if (!plan) return "Loading the knowledge plan";
    if (plan.selected.length === 0) return "Nothing in this selection fits the disk budget";
    if (plan.space.fits === false) return "Not enough free space on the drive";
    return "";
  });

  function diskLabel(status: string): string {
    if (status === "present") return "on disk";
    if (status === "partial") return "partial";
    if (status === "running") return "downloading";
    if (status === "paused") return "paused";
    if (status === "failed") return "failed";
    if (status === "queued") return "queued";
    return status;
  }
</script>

<div class="head">
  <h1>{headline}</h1>
  <div class="actions">
    <button class="btn yellow" type="button" disabled={saving || queuing || refreshing || spare < 0 || used === 0 || plan?.space.fits === false} onclick={() => void queuePlan()}>
      {queuing ? "Adding…" : toGet > 0 ? `Queue the missing ${formatShort(toGet)}` : "Add this plan to the queue"}
    </button>
  </div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if status}<p class="notice" role="status">{status} <a href="/queue">Open Queue</a></p>{/if}

<section class="foam case drive" aria-label="Your drive">
  {#each cuts as cut (cut.name)}
    <div class="cut" class:here={cut.here} style:width="{cut.width}%" title="{cut.name}, {formatShort(cut.bytes)}">
      <div class="face"><b>{cut.name}</b><span>{formatShort(cut.bytes)}</span></div>
    </div>
  {/each}
  {#if spare > 0}<div class="free"><span><b>{formatShort(spare)}</b> uncut, still free</span></div>{/if}
</section>
<ul class="key">
  {#each cuts as cut (cut.name)}<li><i class:here={cut.here}></i>{cut.name}, {formatShort(cut.bytes)}</li>{/each}
  {#if plan?.disk_free_bytes != null}<li>This drive has {formatShort(plan.disk_free_bytes)} free right now</li>{/if}
</ul>

{#if plan?.space.fits === false}
  <div class="banner bad" role="alert">
    <strong>This drive is too full for that library.</strong>
    It still needs {formatBytes(plan.space.need_bytes)}, plus {formatBytes(plan.space.reserve_bytes)} left free, and the drive has {formatBytes(plan.disk_free_bytes)}. Choose a smaller library or make room.
  </div>
{/if}

<div class="columns">
  <div class="asks">
    {@render computer()}
    <div>
      <h2 class="ask">Size of the library</h2>
      <div class="choices" role="group" aria-label="Size of the library">
        <button type="button" class:on={customIds !== null && customIds.length === 0} aria-pressed={customIds !== null && customIds.length === 0} disabled={refreshing} onclick={() => (customIds = [])}><b>None</b><small>0 GB</small></button>
        {#each tiers as level}
          <button type="button" class:on={customIds === null && tier === level.id} aria-pressed={customIds === null && tier === level.id} disabled={refreshing} title={level.title} onclick={() => pickTier(level.id)}>
            <b>{level.label}</b><small>{plan ? formatShort(plan.tier_totals[level.id] ?? 0) : "…"}</small>
          </button>
        {/each}
      </div>
      {#if customIds !== null && customIds.length > 0}<p class="hint after">You’ve chosen {customIds.length} books and maps one by one.</p>{/if}
    </div>
    {@render drive()}
  </div>
  <div class="wide">{@render decisions()}</div>
</div>

{#if plan}
  <details class="more">
    <summary>Choose books and maps one by one</summary>
    <div class="inside">
      {#if reviewKept.length}
        <p class="lede">
          <strong>Read these licenses yourself:</strong>
          {reviewKept.slice(0, 4).map((item) => item.name).join(", ")}{reviewKept.length > 4 ? `, and ${reviewKept.length - 4} more` : ""}. The armory records a license but can’t grant one.
        </p>
      {/if}
      <div class="chips">
        <input type="search" aria-label="Filter books and maps" placeholder="Filter by name or publisher" bind:value={query} />
        {#each views as mode}
          <button class="chip" type="button" class:on={view === mode.id} aria-pressed={view === mode.id} onclick={() => (view = mode.id)}>{mode.label}</button>
        {/each}
        <button class="btn small" type="button" disabled={queuing || refreshing || blockQueue !== ""} title={blockQueue || "Add only the library to the queue"} onclick={() => void queueSelection()}>{queuing ? "Adding…" : "Queue only the library"}</button>
      </div>
      <div class="table-wrap">
        <table class="data">
          <caption class="sr-only">Books and maps in the current selection</caption>
          <thead><tr><th scope="col" style="width: 46%">Book or map</th><th scope="col" style="width: 14%">Size</th><th scope="col">About it</th></tr></thead>
          <tbody>
            {#each showAll ? rows : rows.slice(0, 14) as row (row.item.id)}
              <tr class:out={!row.wanted}>
                <td>
                  <label class="check">
                    <input type="checkbox" checked={row.wanted} disabled={row.state === "replaced" || refreshing} title={row.state === "replaced" ? row.reason : ""} onchange={() => toggle(row.item.id)} />
                    <span class="name">{row.item.name}</span>
                  </label>
                  <CopyText text={row.item.id} label="Copy pack id" />
                  {#if row.disk}<span class="tag" class:good={row.disk.status === "present"} class:bad={row.disk.status === "failed"}>{diskLabel(row.disk.status)}</span>{/if}
                  {#if row.state === "deferred"}<span class="tag warn">doesn’t fit</span>{/if}
                  {#if row.item.source.gated}<span class="tag warn">needs a sign-in</span>{/if}
                </td>
                <td class="num">{formatBytes(row.item.bytes)}{#if row.item.bytes_estimated}<div class="meta">estimate</div>{/if}</td>
                <td>
                  {licenseName(row.item.license)}
                  {#each licenseLimitFlags(row.item.license.id) as limit}<span class="tag">{limit}</span>{/each}
                  <div class="meta">
                    {tierName[row.item.tier] ?? row.item.tier}{#if row.item.provenance.publisher}, from {row.item.provenance.publisher}{/if}{#if row.item.snapshot}, copy from {row.item.snapshot}{/if}
                  </div>
                  {#if row.reason || row.item.notes}<div class="meta">{[row.reason, row.item.notes].filter(Boolean).join(". ")}</div>{/if}
                </td>
              </tr>
            {:else}
              <tr><td colspan="3" class="empty-note">Nothing in this view.</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if rows.length > 14}<div class="pager"><button class="btn small" type="button" onclick={() => (showAll = !showAll)}>{showAll ? "Show fewer" : `Show all ${rows.length}`}</button></div>{/if}
    </div>
  </details>
{:else if loading}
  <p class="empty-note">Loading the library…</p>
{/if}

<style>
  .drive { display: flex; height: 262px; overflow: hidden; }
  .cut { flex: none; min-width: 30px; padding: 5px; transition: width 0.35s; }
  .face { height: 100%; overflow: hidden; border-radius: 9px; background: var(--yellow); box-shadow: var(--well); color: var(--ink); line-height: 1.15; container-type: inline-size; }
  .face b { display: block; padding: 14px 14px 0; font-size: 19px; font-weight: 650; font-stretch: 76%; }
  .face span { display: block; padding: 4px 14px 0; font-stretch: 78%; }
  .cut.here { padding: 9px; }
  .cut.here .face { border-radius: 6px; background: var(--steel); box-shadow: 0 0 0 4px #0a0d10, var(--steel-edge); }
  @container (max-width: 76px) { .face b, .face span { display: none; } }
  .free { flex: 1 1 0; min-width: 0; display: flex; align-items: center; justify-content: center; overflow: hidden; text-align: center; color: var(--on-foam-soft); }
  .free b { display: block; color: var(--on-foam); font-size: 34px; line-height: 1.1; font-weight: 600; font-stretch: 88%; }
  .key { display: flex; flex-wrap: wrap; gap: 6px 26px; margin: 20px 0 28px; padding: 0; list-style: none; color: var(--soft); }
  .key li { display: flex; align-items: center; gap: 8px; }
  .key i { width: 18px; height: 14px; border-radius: 3px; background: var(--yellow); box-shadow: 0 0 0 1px #8a6a08; }
  .key i.here { background: linear-gradient(160deg, #f3f7f9, #92a1ac); box-shadow: 0 0 0 1px #465a6b; }
  .asks { display: flex; flex-direction: column; gap: 24px; }
  .ask { margin-bottom: 10px; font-size: 19px; font-stretch: 100%; }
  .after { margin-top: 8px; }
  @media (max-width: 700px) { .drive { height: 170px; } }
</style>
