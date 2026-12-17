<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import KnowledgePlan from "$lib/KnowledgePlan.svelte";
  import { budgetLabel, formatBytes } from "$lib/format";
  import { SlidersHorizontal } from "@lucide/svelte";

  interface Item {
    id: string;
    name: string;
    bytes: number;
    bytes_estimated: boolean;
    kind: string;
    role: string;
    tier: string;
    category: string;
    quant: string | null;
    source: { gated?: boolean; type: string };
    license: { id: string; review: boolean };
    ollama_cloud_proxy: boolean;
    cloud_proxy: boolean;
    notes: string;
  }
  interface Plan {
    preset: string;
    budget_bytes: number;
    masters: "keep" | "drop";
    sort: "default" | "largest" | "smallest";
    selected: Array<{ id: string; reason: string }>;
    deferred: Array<{ id: string; reason: string }>;
    totals: { selected_bytes: number; deferred_bytes: number; already_held_bytes: number };
    preset_totals: Record<string, number>;
    free_bytes?: number | null;
  }

  const presets = [
    { id: "12gb", label: "12 GB" },
    { id: "24gb", label: "24 GB" },
    { id: "64gb", label: "64 GB" },
    { id: "128gb", label: "128 GB Practical" },
    { id: "unlimited", label: "Unlimited" },
  ];
  const sorts = [
    { id: "default", label: "Default" },
    { id: "largest", label: "Largest" },
    { id: "smallest", label: "Smallest" },
  ];
  const views = [
    { id: "all", label: "All" },
    { id: "selected", label: "Selected" },
    { id: "deferred", label: "Left out" },
  ];

  let plan = $state<Plan | null>(null);
  let items = $state<Item[]>([]);
  let error = $state("");
  let status = $state("");
  let budget = $state("5tb");
  let view = $state("all");
  let script = $state("");
  let saving = $state(false);
  let applySeq = 0;
  let scriptSeq = 0;

  async function apply(patch: Record<string, string>): Promise<void> {
    const seq = ++applySeq;
    saving = true;
    error = "";
    status = "";
    try {
      const next = await api<Plan>("/api/plan", { method: "POST", body: JSON.stringify(patch) });
      if (seq !== applySeq) return;
      plan = next;
      budget = budgetLabel(next.budget_bytes);
      script = "";
      status = "Plan updated.";
    } catch (err) {
      if (seq !== applySeq) return;
      error = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === applySeq) saving = false;
    }
  }

  onMount(async () => {
    try {
      const [initial, catalog] = await Promise.all([
        api<Plan>("/api/plan"),
        api<{ items: Item[] }>("/api/catalog"),
      ]);
      items = catalog.items;
      plan = initial;
      budget = budgetLabel(initial.budget_bytes);
      if (initial.totals.selected_bytes === 0) {
        plan = await api<Plan>("/api/plan", {
          method: "POST",
          body: JSON.stringify({ preset: "128gb", masters: "keep", sort: "default", budget: "5tb" }),
        });
        budget = "5tb";
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  });

  let rows = $derived.by(() => {
    if (!plan) return [];
    const reason = new Map<string, { state: string; reason: string }>();
    for (const row of plan.selected) reason.set(row.id, { state: "selected", reason: row.reason });
    for (const row of plan.deferred) reason.set(row.id, { state: "deferred", reason: row.reason });
    let list = items.map((item) => ({ item, ...(reason.get(item.id) ?? { state: "deferred", reason: "" }) }));
    if (view === "selected") list = list.filter((row) => row.state === "selected");
    if (view === "deferred") list = list.filter((row) => row.state === "deferred");
    if (plan.sort === "largest") list.sort((a, b) => b.item.bytes - a.item.bytes);
    else if (plan.sort === "smallest") list.sort((a, b) => a.item.bytes - b.item.bytes);
    return list;
  });

  let pct = $derived.by(() => {
    if (!plan || plan.budget_bytes <= 0) return 0;
    return Math.min(100, (plan.totals.selected_bytes / plan.budget_bytes) * 100);
  });

  async function showScript(next: "bash" | "pwsh"): Promise<void> {
    const seq = ++scriptSeq;
    error = "";
    status = "";
    try {
      const body = await api<{ script: string }>(`/api/script?shell=${next}`);
      if (seq !== scriptSeq) return;
      script = body.script;
      status = next === "pwsh" ? "PowerShell script ready. It was not run." : "bash script ready. It was not run.";
    } catch (err) {
      if (seq !== scriptSeq) return;
      error = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<div class="page-head">
  <div>
    <h1><SlidersHorizontal size={22} strokeWidth={1.75} aria-hidden="true" /> Planner</h1>
    <p class="lede">Choose what fits this computer and this disk. The list is not a download.</p>
    <p class="hint">The large-computer plan also keeps some bigger files that need part of the work to spill out of memory, and the original weights when you keep them. The library shares the same disk. Items that do not fit stay visible, with the reason.</p>
  </div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if status}<p class="notice" role="status">{status}</p>{/if}

{#if plan}
  <div class="presets">
    {#each presets as preset}
      <button class="preset" type="button" class:on={plan.preset === preset.id} aria-pressed={plan.preset === preset.id} disabled={saving} onclick={() => apply({ preset: preset.id, masters: plan?.masters ?? "keep", sort: plan?.sort ?? "default", budget })}>
        {preset.label}
        <small>{formatBytes(plan.preset_totals[preset.id] ?? 0)}</small>
      </button>
    {/each}
  </div>

  <div class="controls stack">
    <button class="chip" type="button" class:on={plan.masters === "keep"} aria-pressed={plan.masters === "keep"} disabled={saving} title="Keep the original weights, including ones too large to run entirely in memory" onclick={() => apply({ preset: plan?.preset ?? "128gb", masters: "keep", sort: plan?.sort ?? "default", budget })}>Keep originals</button>
    <button class="chip" type="button" class:on={plan.masters === "drop"} aria-pressed={plan.masters === "drop"} disabled={saving} title="Leave out original weights that are too large to run" onclick={() => apply({ preset: plan?.preset ?? "128gb", masters: "drop", sort: plan?.sort ?? "default", budget })}>Drop originals</button>
    <span class="inline-label">Sort</span>
    {#each sorts as mode}
      <button class="chip" type="button" class:on={plan.sort === mode.id} aria-pressed={plan.sort === mode.id} disabled={saving} onclick={() => apply({ preset: plan?.preset ?? "128gb", masters: plan?.masters ?? "keep", sort: mode.id, budget })}>{mode.label}</button>
    {/each}
    <label class="field">Disk budget
      <input type="text" bind:value={budget} />
    </label>
    <button class="btn" type="button" disabled={saving} onclick={() => apply({ preset: plan?.preset ?? "128gb", masters: plan?.masters ?? "keep", sort: plan?.sort ?? "default", budget })}>{saving ? "Updating…" : "Apply budget"}</button>
  </div>

  <div class="bar-wrap">
    <div class="bar" class:over={plan.totals.selected_bytes > plan.budget_bytes} role="meter" aria-valuemin="0" aria-valuemax={plan.budget_bytes} aria-valuenow={plan.totals.selected_bytes}>
      <span style="width: {pct}%"></span>
    </div>
    <div class="bar-meta">
      <span>{formatBytes(plan.totals.selected_bytes)} selected</span>
      <span>budget {formatBytes(plan.budget_bytes)}{plan.free_bytes != null ? ` · free ${formatBytes(plan.free_bytes)}` : ""}{plan.totals.already_held_bytes ? ` · held ${formatBytes(plan.totals.already_held_bytes)}` : ""}</span>
    </div>
  </div>

  <KnowledgePlan budgetBytes={plan.budget_bytes} modelBytes={plan.totals.selected_bytes} />

  <div class="section-head">
    <h2 id="models-heading">Models</h2>
  </div>

  <div class="controls">
    {#each views as mode}
      <button class="chip" type="button" class:on={view === mode.id} aria-pressed={view === mode.id} onclick={() => (view = mode.id)}>{mode.label}</button>
    {/each}
    <button class="btn" type="button" disabled={saving} onclick={() => showScript("pwsh")}>PowerShell</button>
    <button class="btn" type="button" disabled={saving} onclick={() => showScript("bash")}>bash</button>
  </div>

  {#if script}
    <pre class="script">{script}</pre>
  {/if}

  <div class="table-wrap">
    <table class="data plan">
      <caption class="sr-only">Catalog items in the current plan</caption>
      <colgroup>
        <col class="c-mark" />
        <col class="c-item" />
        <col class="c-size" />
        <col class="c-why" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Plan</th>
          <th scope="col">Item</th>
          <th scope="col">Size</th>
          <th scope="col">Why</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as row (row.item.id)}
          <tr class:deferred={row.state === "deferred"}>
            <td>{#if row.state === "selected"}<span class="badge good">Keep</span>{:else}<span class="badge">Cut</span>{/if}</td>
            <td>
              <div>{row.item.name}</div>
              <CopyText text={row.item.id} label="Copy catalog id" />
              <div class="flags">
                {#if row.item.source.gated}<span class="flag warn">gated</span>{/if}
                {#if row.item.license.review}<span class="flag warn">license review</span>{/if}
                {#if row.item.bytes_estimated}<span class="flag">estimate</span>{/if}
                {#if row.item.ollama_cloud_proxy || row.item.cloud_proxy}<span class="flag cloud">ollama cloud proxy</span>{/if}
                {#if row.item.role === "master"}<span class="flag good">master</span>{/if}
                {#if row.item.quant}<span class="flag">{row.item.quant}</span>{/if}
              </div>
            </td>
            <td class="num">{formatBytes(row.item.bytes)}</td>
            <td class="notes">{row.reason}</td>
          </tr>
        {:else}
          <tr><td colspan="4" class="empty">Nothing in this view.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
{:else if !error}
  <p class="empty-panel">Loading the catalog and the current plan…</p>
{/if}
