<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import { Search } from "@lucide/svelte";

  interface Hit {
    title: string;
    pack_id: string;
    citation: string;
    score: number;
  }
  interface Report {
    results: Hit[];
    notes?: string[];
  }

  let query = $state("");
  let report = $state<Report | null>(null);
  let error = $state("");

  onMount(() => {
    const q = new URLSearchParams(location.search).get("q");
    if (!q) return;
    query = q;
    void run(q);
  });

  async function run(q: string): Promise<void> {
    error = "";
    report = await api<Report>("/api/search", { method: "POST", body: JSON.stringify({ q }) });
  }

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    try {
      await run(query);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<section class="page-head">
  <div>
    <h1><Search size={26} strokeWidth={1.75} aria-hidden="true" /> Search</h1>
    <p class="lede">Find a passage in the packs on this drive. The result names the pack and the place to quote.</p>
  </div>
</section>

<form class="panel" onsubmit={submit}>
  <label class="field">Query
    <input type="text" bind:value={query} />
  </label>
  <button class="btn primary" type="submit">Search</button>
  {#if error}<p class="error">{error}</p>{/if}
  {#if report}
    {#if report.results.length === 0}
      <p>No passage matched.</p>
    {:else}
      <ul>
        {#each report.results as hit}
          <li><strong>{hit.title}</strong> · {hit.pack_id}<br />{hit.citation}</li>
        {/each}
      </ul>
    {/if}
  {/if}
</form>
