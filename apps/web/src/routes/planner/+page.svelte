<script lang="ts">
  import { onMount } from "svelte";
  import Tabs from "$lib/Tabs.svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import KnowledgePlan from "$lib/KnowledgePlan.svelte";
  import { budgetLabel, formatBytes, formatShort } from "$lib/format";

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
    { id: "128gb", label: "128 GB" },
    { id: "unlimited", label: "No limit" },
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
  /** Catalog ids that a scan or a finished download puts on this computer. */
  let here = $state<Set<string>>(new Set());
  let error = $state("");
  let status = $state("");
  let budget = $state("5tb");
  let view = $state("all");
  let showAll = $state(false);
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
      const [initial, catalog, inventory, queue] = await Promise.all([
        api<Plan>("/api/plan"),
        api<{ items: Item[] }>("/api/catalog"),
        api<{ entries: Array<{ catalog_id: string | null; readable: boolean }> } | null>("/api/inventory"),
        api<{ jobs: Array<{ catalog_id: string | null; state: string }> }>("/api/queue"),
      ]);
      here = new Set([
        ...(inventory?.entries ?? []).filter((entry) => entry.readable && entry.catalog_id).map((entry) => entry.catalog_id as string),
        ...queue.jobs.filter((job) => job.state === "done" && job.catalog_id).map((job) => job.catalog_id as string),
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

  let heldBytes = $derived.by(() => {
    const size = new Map(items.map((item) => [item.id, item.bytes]));
    return (plan?.selected ?? []).filter((row) => here.has(row.id)).reduce((sum, row) => sum + (size.get(row.id) ?? 0), 0);
  });

  const drives = [
    { id: "2tb", label: "2 TB" },
    { id: "4tb", label: "4 TB" },
    { id: "5tb", label: "5 TB" },
    { id: "8tb", label: "8 TB" },
  ];

  function change(patch: Record<string, string>): void {
    void apply({ preset: plan?.preset ?? "128gb", masters: plan?.masters ?? "keep", sort: plan?.sort ?? "default", budget, ...patch });
  }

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

<Tabs label="Planner" tabs={[{ href: "/planner", label: "Plan" }, { href: "/queue", label: "Downloads" }]} />

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}

{#if plan}
  <KnowledgePlan budgetBytes={plan.budget_bytes} modelBytes={plan.totals.selected_bytes} modelHeldBytes={heldBytes} {saving}>
    {#snippet computer()}
      <div>
        <h2 class="ask">Memory in this computer</h2>
        <div class="choices" role="group" aria-label="Memory in this computer">
          {#each presets as preset}
            <button type="button" class:on={plan?.preset === preset.id} aria-pressed={plan?.preset === preset.id} disabled={saving} onclick={() => change({ preset: preset.id })}>
              <b>{preset.label}</b><small>{formatShort(plan?.preset_totals[preset.id] ?? 0)}</small>
            </button>
          {/each}
        </div>
      </div>
    {/snippet}
    {#snippet drive()}
      <div>
        <h2 class="ask">Room on the drive</h2>
        <div class="choices slim" role="group" aria-label="Room on the drive">
          {#each drives as size}
            <button type="button" class:on={budgetLabel(plan?.budget_bytes ?? 0) === size.id} aria-pressed={budgetLabel(plan?.budget_bytes ?? 0) === size.id} disabled={saving} onclick={() => change({ budget: size.id })}>{size.label}</button>
          {/each}
        </div>
        <form class="row other" onsubmit={(event) => { event.preventDefault(); change({}); }}>
          <label class="field grow">Another size<input type="text" bind:value={budget} placeholder="500gb" /></label>
          <button class="btn" type="submit" disabled={saving}>{saving ? "Updating…" : "Use this size"}</button>
        </form>
      </div>
    {/snippet}
    {#snippet decisions()}
      <section>
        <h2>What that keeps, and what it leaves out</h2>
        <div class="chips tools">
          {#each views as mode}
            <button class="chip" type="button" class:on={view === mode.id} aria-pressed={view === mode.id} onclick={() => (view = mode.id)}>{mode.label}</button>
          {/each}
          <label class="sort">Order
            <select value={plan?.sort} disabled={saving} onchange={(event) => change({ sort: event.currentTarget.value })}>
              {#each sorts as mode}<option value={mode.id}>{mode.label}</option>{/each}
            </select>
          </label>
          <label class="check"><input type="checkbox" checked={plan?.masters === "keep"} disabled={saving} onchange={(event) => change({ masters: event.currentTarget.checked ? "keep" : "drop" })} />Keep the full originals</label>
        </div>
        <div class="table-wrap">
          <table class="data">
            <caption class="sr-only">Models and programs in the current plan</caption>
            <thead><tr><th scope="col" style="width: 42%">Model or program</th><th scope="col" style="width: 15%">Size</th><th scope="col">Decision</th></tr></thead>
            <tbody>
              {#each showAll ? rows : rows.slice(0, 10) as row (row.item.id)}
                <tr class:out={row.state === "deferred"}>
                  <td>
                    <span class="name">{row.item.name}</span>
                    <CopyText text={row.item.id} label="Copy catalog id" />
                    {#if row.item.source.gated}<span class="tag warn">needs a sign-in</span>{/if}
                    {#if row.item.license.review}<span class="tag">license needs review</span>{/if}
                    {#if row.item.ollama_cloud_proxy || row.item.cloud_proxy}<span class="tag warn">cloud only on Ollama</span>{/if}
                  </td>
                  <td class="num">{formatBytes(row.item.bytes)}{#if row.item.bytes_estimated}<div class="meta">estimate</div>{/if}</td>
                  <td><span class="decide"><i class:kept={row.state === "selected"} aria-hidden="true"></i><span><b>{row.state === "selected" ? "Keep." : "Leave out."}</b> {row.reason}</span></span></td>
                </tr>
              {:else}
                <tr><td colspan="3" class="empty-note">Nothing in this view.</td></tr>
              {/each}
            </tbody>
          </table>
        </div>
        {#if rows.length > 10}<div class="pager"><button class="btn small" type="button" onclick={() => (showAll = !showAll)}>{showAll ? "Show fewer" : `Show all ${rows.length}`}</button></div>{/if}
      </section>
    {/snippet}
  </KnowledgePlan>

  <details class="more">
    <summary>Download with a script instead</summary>
    <div class="inside">
      <p class="lede">The script gets the models in this plan. This page writes it out and doesn’t run it.</p>
      <div class="row">
        <button class="btn small" type="button" disabled={saving} onclick={() => showScript("pwsh")}>PowerShell</button>
        <button class="btn small" type="button" disabled={saving} onclick={() => showScript("bash")}>bash</button>
      </div>
      {#if status && script}<p role="status">{status}</p>{/if}
      {#if script}<pre class="script">{script}</pre>{/if}
    </div>
  </details>
{:else if !error}
  <div class="head"><h1>Working out what fits</h1></div>
{/if}

<style>
  .ask { margin-bottom: 10px; font-size: 19px; font-stretch: 100%; }
  .other { margin-top: 12px; }
  .tools { margin: 12px 0 6px; gap: 8px 12px; }
  .sort { display: flex; align-items: center; gap: 8px; }
  .sort select { min-height: 40px; }
  .decide { display: flex; gap: 10px; }
  .decide i { flex: none; width: 20px; height: 16px; margin-top: 4px; border-radius: 3px; box-shadow: inset 0 0 0 1px #6b7f8f; }
  .decide i.kept { background: linear-gradient(160deg, #f3f7f9, #92a1ac); box-shadow: 0 0 0 1px #465a6b; }
</style>
