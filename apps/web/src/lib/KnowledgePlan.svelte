<script lang="ts">
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { formatBytes, licenseLimitFlags } from "$lib/format";
  import { Inbox, Library, ListPlus } from "@lucide/svelte";

  let { budgetBytes, modelBytes }: { budgetBytes: number; modelBytes: number } = $props();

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

  let parts = $derived.by(() => {
    if (!plan || plan.budget_bytes <= 0) return { width: 0, split: 0, over: false };
    const over = plan.totals.combined_bytes > plan.budget_bytes;
    if (over) return { width: 100, split: 0, over: true };
    const models = (plan.model_selected_bytes / plan.budget_bytes) * 100;
    const knowledge = (plan.totals.selected_bytes / plan.budget_bytes) * 100;
    const width = models + knowledge;
    return { width, split: width > 0 ? (models / width) * 100 : 0, over: false };
  });

  let heading = $derived.by(() => {
    if (customIds === null) return tierName[tier] ?? tier;
    if (customIds.length === 0) return "No knowledge packs";
    return "Custom selection";
  });

  let blockQueue = $derived.by(() => {
    if (!plan) return "Loading the knowledge plan";
    if (plan.selected.length === 0) return "Nothing in this selection fits the disk budget";
    if (plan.space.fits === false) return "Not enough free space on the drive";
    return "";
  });

  function budgetRest(free: number): string {
    if (free < 0) return `${formatBytes(Math.abs(free))} over the budget`;
    return `${formatBytes(free)} left in the budget`;
  }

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

<section class="knowledge" aria-labelledby="knowledge-heading">
  <div class="section-head">
    <h2 id="knowledge-heading"><Library size={18} strokeWidth={1.75} aria-hidden="true" /> Knowledge</h2>
    <p class="lede">The library, sized to the same disk as the models. Pick a rung, or choose books one by one.</p>
    <p class="hint">Pocket, then Practical, then Deep, then Archive. Each rung includes the ones below it. A larger book replaces the smaller one it continues.</p>
  </div>

  {#if error}<p class="banner bad" role="alert">{error}</p>{/if}
  {#if status}<p class="notice" role="status">{status}</p>{/if}

  {#if plan}
    <div class="presets">
      {#each tiers as level}
        <button class="preset" type="button" class:on={customIds === null && tier === level.id} aria-pressed={customIds === null && tier === level.id} disabled={refreshing} title={level.title} onclick={() => pickTier(level.id)}>
          {level.label}
          <small>{formatBytes(plan.tier_totals[level.id] ?? 0)}</small>
        </button>
      {/each}
      <button class="preset" type="button" class:on={customIds !== null && customIds.length === 0} aria-pressed={customIds !== null && customIds.length === 0} disabled={refreshing} onclick={() => (customIds = [])}>
        None
        <small>0 B</small>
      </button>
    </div>

    <div class="bar-wrap">
      <div
        class="bar combined"
        class:over={parts.over}
        role="meter"
        aria-label="Models and knowledge against the disk budget"
        aria-valuemin="0"
        aria-valuemax={plan.budget_bytes}
        aria-valuenow={Math.max(0, plan.totals.combined_bytes)}
      >
        {#if parts.over}
          <span style="width: 100%"></span>
        {:else}
          <span class="part-combined" style="width: {parts.width}%; --split: {parts.split}%"></span>
        {/if}
      </div>
      <div class="bar-meta legend">
        <span><i class="swatch models"></i> Models {formatBytes(plan.model_selected_bytes)} · {plan.model_preset}</span>
        <span><i class="swatch knowledge"></i> {heading} {formatBytes(plan.totals.selected_bytes)}</span>
      </div>
      <div class="bar-meta">
        <span>{formatBytes(plan.totals.combined_bytes)} combined · budget {formatBytes(plan.budget_bytes)} · {budgetRest(plan.totals.free_bytes)}</span>
        <span>
          {#if plan.disk_free_bytes != null}
            drive free {formatBytes(plan.disk_free_bytes)} · still needs {formatBytes(plan.space.need_bytes)}{plan.space.need_bytes > 0 ? ` plus ${formatBytes(plan.space.reserve_bytes)} reserve` : ""}
          {:else}
            drive free space could not be read
          {/if}
        </span>
      </div>
    </div>

    {#if plan.space.fits === false}
      <div class="banner bad" role="alert">
        <strong>Not enough free space.</strong>
        This selection still needs {formatBytes(plan.space.need_bytes)} plus a {formatBytes(plan.space.reserve_bytes)} reserve.
        The drive has {formatBytes(plan.disk_free_bytes)} free. Nothing will be queued until there is room.
      </div>
    {/if}

    {#if reviewKept.length}
      <div class="banner warn">
        <strong>License review.</strong>
        {reviewKept.slice(0, 4).map((item) => `${item.name} (${item.license.id})`).join(", ")}{reviewKept.length > 4 ? `, and ${reviewKept.length - 4} more` : ""}.
        IA records the license and does not grant it.
      </div>
    {/if}

    <div class="controls">
      <button class="btn primary" type="button" disabled={queuing || refreshing || blockQueue !== ""} title={blockQueue || "Add the selected packs to the queue"} onclick={() => void queueSelection()}>
        <ListPlus size={16} strokeWidth={1.75} aria-hidden="true" />
        {queuing ? "Queuing…" : "Queue knowledge"}
      </button>
      <a class="btn" href="/queue">Open queue</a>
      <input type="search" aria-label="Filter knowledge packs" placeholder="Filter name, license, or publisher" bind:value={query} />
      {#each views as mode}
        <button class="chip" type="button" class:on={view === mode.id} aria-pressed={view === mode.id} onclick={() => (view = mode.id)}>{mode.label}</button>
      {/each}
    </div>
    <p class="hint">Queue adds jobs. It does not download. Start them on the Queue page after you confirm. A pack that does not fit the budget stays listed and is not queued.</p>

    <div class="table-wrap">
      <table class="data plan knowledge">
        <caption class="sr-only">Knowledge packs in the current selection</caption>
        <colgroup>
          <col class="c-mark" />
          <col class="c-item" />
          <col class="c-size" />
          <col class="c-why" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Plan</th>
            <th scope="col">Pack</th>
            <th scope="col">Size</th>
            <th scope="col">Why</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as row (row.item.id)}
            <tr class:deferred={row.state === "deferred" || row.state === "replaced"}>
              <td>
                <label class="check pack-check">
                  <input
                    type="checkbox"
                    checked={row.wanted}
                    disabled={row.state === "replaced" || refreshing}
                    aria-label={`${row.wanted ? "Remove" : "Include"} ${row.item.name}`}
                    title={row.state === "replaced" ? row.reason : ""}
                    onchange={() => toggle(row.item.id)}
                  />
                  {#if row.state === "selected"}<span class="badge good">Keep</span>
                  {:else if row.state === "replaced"}<span class="badge">Replaced</span>
                  {:else if row.state === "deferred"}<span class="badge">Cut</span>
                  {:else}<span class="badge">Off</span>{/if}
                </label>
              </td>
              <td>
                <div>{row.item.name}</div>
                <CopyText text={row.item.id} label="Copy pack id" />
                <div class="flags">
                  <span class="flag" class:warn={row.item.license.review || licenseLimitFlags(row.item.license.id).length > 0}>{row.item.license.id}</span>
                  {#each licenseLimitFlags(row.item.license.id) as limit}
                    <span class="flag warn">{limit}</span>
                  {/each}
                  {#if row.item.license.review}<span class="flag warn">review</span>{/if}
                  {#if row.item.bytes_estimated}<span class="flag">estimate</span>{/if}
                  {#if row.item.source.gated}<span class="flag warn">gated</span>{/if}
                  {#if row.disk}
                    <span class="flag" class:good={row.disk.status === "present"} class:warn={row.disk.status === "partial" || row.disk.status === "paused"} class:bad={row.disk.status === "failed"}>{diskLabel(row.disk.status)}</span>
                  {/if}
                </div>
                <div class="meta">
                  {row.item.tier} · {row.item.kind}
                  {#if row.item.snapshot} · snapshot {row.item.snapshot}{/if}
                  {#if row.item.provenance.publisher} · {row.item.provenance.publisher}{/if}
                  {#if row.item.license.attribution} · {row.item.license.attribution}{/if}
                </div>
              </td>
              <td class="num">{formatBytes(row.item.bytes)}</td>
              <td class="notes">{row.item.notes ? `${row.reason} ${row.item.notes}` : row.reason}</td>
            </tr>
          {:else}
            <tr><td colspan="4" class="empty">Nothing in this view.</td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else if loading}
    <p class="empty-panel">Loading knowledge packs…</p>
  {/if}
</section>
