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
  let indexNote = $state("");
  let libraryNote = $state("");

  onMount(() => {
    void api<{ packs: unknown[]; embedder_id: string | null }>("/api/index").then((body) => {
      indexNote = body.embedder_id
        ? `Index is present. Embedder ${body.embedder_id}. ${body.packs.length} packs recorded.`
        : "No search index yet. A dry run lists what a build would embed. It does not start a model.";
    }).catch(() => { indexNote = "No search index yet."; });
    void api<{ error?: string; endpoint?: string; zims?: string[] }>("/api/kiwix", { method: "POST", body: JSON.stringify({ action: "plan" }) }).then((body) => {
      libraryNote = body.error
        ? body.error
        : `Reader would serve ${body.zims?.length ?? 0} books at ${body.endpoint ?? "this machine"}.`;
    }).catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      libraryNote = message.includes("no .zim")
        ? "No books are on disk yet. Queue a library, then the reader can start."
        : message;
    });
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
  <h2>Index</h2>
  <p>{indexNote}</p>
  <button class="btn" type="button" onclick={async () => {
    try {
      const body = await api<{ dry_run: boolean; packs: Array<{ pack_id: string; action: string }> }>("/api/index/build", { method: "POST", body: JSON.stringify({ dryRun: true }) });
      indexNote = body.dry_run
        ? `Dry run. ${body.packs.length} packs would be considered. Nothing was embedded.`
        : "Index build started.";
    } catch (err) {
      indexNote = err instanceof Error ? err.message : String(err);
    }
  }}>Preview the index build</button>
  <h2>Library reader</h2>
  <p>{libraryNote}</p>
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
