<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { page } from "$app/stores";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { licenseName } from "$lib/format";

  interface Hit {
    title: string;
    snippet: string;
    pack_id: string;
    citation: string;
    score: number;
    license: { id: string; review: boolean; attribution: string | null };
  }
  interface Report {
    query: string;
    results: Hit[];
    notes?: string[];
    unserved?: Array<{ pack_id: string; reason: string }>;
    kiwix_error?: string | null;
  }

  let query = $state("");
  let report = $state<Report | null>(null);
  let names = $state<Record<string, string>>({});
  let books = $state<number | null>(null);
  let picked = $state(0);
  let busy = $state(false);
  let error = $state("");
  let indexNote = $state("");
  let copied = $state(false);
  let ticket = 0;

  let hit = $derived(report?.results[picked]);

  onMount(() => {
    void api<{ items: Array<{ id: string; name: string }> }>("/api/packs").then((body) => {
      names = Object.fromEntries(body.items.map((item) => [item.id, item.name]));
    }).catch(() => undefined);
    void api<{ items: Array<{ bytes_on_disk: number; kind: string }> }>("/api/packs/held").then((body) => {
      books = body.items.filter((item) => item.bytes_on_disk > 0 && item.kind !== "pmtiles").length;
    }).catch(() => undefined);
    void api<{ packs: unknown[]; embedder_id: string | null }>("/api/index").then((body) => {
      indexNote = body.embedder_id
        ? `Search by meaning is on for ${body.packs.length} ${body.packs.length === 1 ? "book" : "books"}.`
        : "Search looks for your words. It can also search by meaning once an index is built.";
    }).catch(() => undefined);
  });

  // The address holds the search, so the header field, Back, and a saved link all land here.
  let asked = $derived($page.url.searchParams.get("q") ?? "");
  $effect(() => {
    const q = asked;
    query = q;
    if (q) void run(q);
    else report = null;
  });

  async function run(q: string): Promise<void> {
    const mine = ++ticket;
    busy = true;
    error = "";
    try {
      const next = await api<Report>("/api/search", { method: "POST", body: JSON.stringify({ q }) });
      if (mine !== ticket) return;
      report = next;
      picked = 0;
    } catch (err) {
      if (mine !== ticket) return;
      report = null;
      error = err instanceof Error ? err.message : String(err);
    } finally {
      if (mine === ticket) busy = false;
    }
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    const q = query.trim();
    if (!q) return;
    if (q === asked) void run(q);
    else void goto(`/search?q=${encodeURIComponent(q)}`, { keepFocus: true });
  }

  async function previewIndex(): Promise<void> {
    try {
      const body = await api<{ dry_run: boolean; packs: Array<{ pack_id: string; action: string }> }>("/api/index/build", { method: "POST", body: JSON.stringify({ dryRun: true }) });
      const n = body.packs.length;
      indexNote = body.dry_run ? `Building an index would read ${n} ${n === 1 ? "book" : "books"}. Nothing was built. To build it, run ia index build.` : "Building the index.";
    } catch (err) {
      indexNote = err instanceof Error ? err.message : String(err);
    }
  }

  function bookName(id: string): string {
    return names[id] ?? id;
  }

  async function copyWithSource(from: Hit): Promise<void> {
    const credit = from.license.attribution ? `, ${from.license.attribution}` : "";
    try {
      await navigator.clipboard.writeText(`${from.snippet}\n\n${from.title}, ${bookName(from.pack_id)}${credit}. ${licenseName(from.license)}. ${from.citation}`);
      copied = true;
      setTimeout(() => (copied = false), 1600);
    } catch {
      error = "This browser blocked copying. Select the text and copy it yourself.";
    }
  }

  let summary = $derived.by(() => {
    if (busy) return "Looking through your books…";
    if (books === 0) return "There are no books on the drive yet.";
    const shelf = books == null ? "the books on this drive" : `${books} ${books === 1 ? "book" : "books"} on this drive`;
    if (report) return `Looked through ${shelf}. Nothing left this computer.`;
    return `Searches ${shelf}, with the network off.`;
  });
</script>

<h1 class="sr-only">Search</h1>

<section class="foam case">
  <form class="ask" role="search" onsubmit={submit}>
    <div class="pit"><input class="big" type="search" aria-label="Search the library" placeholder="What do you need to know?" bind:value={query} /></div>
    <button class="btn yellow go" type="submit" disabled={busy}>{busy ? "Looking…" : "Search"}</button>
  </form>
  <p class="quiet" role="status">{summary}</p>
</section>

{#if error}<p class="banner bad after" role="alert">{error}</p>{/if}
{#if report?.kiwix_error}<p class="banner after">Most books couldn’t be searched, because the library reader didn’t start. {report.kiwix_error}</p>{/if}

{#if books === 0}
  <div class="blank"><h2>Pack a library first</h2><p class="lede">Pocket is about 37 GB and holds a short Wikipedia, medical and repair guides, and travel pages.</p><a class="btn primary" href="/planner">Open Planner</a></div>
{:else if report && report.results.length === 0}
  <div class="blank"><h2>Nothing found for “{report.query}”</h2><p class="lede">Try fewer words, or a more common name for it.</p></div>
{:else if report && hit}
  <div class="columns results">
    <section class="list" aria-label="Results">
      {#each report.results as row, index (row.citation)}
        <button type="button" class:on={index === picked} aria-pressed={index === picked} onclick={() => (picked = index)}>
          <b>{row.title}</b><span>{bookName(row.pack_id)}</span>
        </button>
      {/each}
    </section>
    <article class="page wide" aria-live="polite">
      <h2>{hit.title}</h2>
      <p class="quiet">From {bookName(hit.pack_id)}. {licenseName(hit.license)}.</p>
      <p class="passage">{hit.snippet || "This result has no preview. Open the page to read it."}</p>
      <div class="actions">
        {#if /^https?:/.test(hit.citation)}<a class="btn primary" href={hit.citation} target="_blank" rel="noreferrer">Open the full page</a>{/if}
        <button class="btn" type="button" onclick={() => void copyWithSource(hit)}>{copied ? "Copied" : "Copy with its source"}</button>
      </div>
      <CopyText text={hit.citation} label="Copy the location" />
    </article>
  </div>
{/if}

<details class="more">
  <summary>How search works here</summary>
  <div class="inside">
    <p class="lede">{indexNote}</p>
    <div class="row"><button class="btn small" type="button" onclick={() => void previewIndex()}>See what an index would read</button></div>
    {#if report?.notes?.length}<ul class="lines">{#each report.notes as note}<li>{note}</li>{/each}</ul>{/if}
    {#if report?.unserved?.length}
      <h3>Not searched this time</h3>
      <ul class="lines">{#each report.unserved as row}<li><span>{bookName(row.pack_id)}</span><span>{row.reason}</span></li>{/each}</ul>
    {/if}
  </div>
</details>

<style>
  .case { margin-top: 14px; }
  .case .quiet { margin: 16px 0 0 5px; }
  .ask { display: flex; flex-wrap: wrap; gap: 14px; }
  .ask .pit { flex: 999 1 300px; min-width: 0; }
  input.big { width: 100%; height: 76px; padding: 0 24px; border: 0; border-radius: 8px; background: var(--steel); box-shadow: var(--steel-edge); font-size: 34px; font-weight: 600; font-stretch: 86%; }
  input.big::placeholder { color: #3d5061; font-weight: 500; }
  .go { flex: 1 1 140px; border-radius: 10px; font-size: 22px; }
  .after { margin: 24px 0 0; }
  .results { margin-top: 34px; align-items: flex-start; }
  .list { display: flex; flex-direction: column; gap: 6px; }
  .list button { padding: 14px 20px; border: 0; border-radius: 8px; background: rgba(255, 255, 255, 0.5); text-align: left; }
  .list button:hover:not(.on) { background: rgba(255, 255, 255, 0.85); }
  .list button.on { background: var(--blue); color: #fff; }
  .list b, .list span { display: block; }
  .list b { font-size: 21px; line-height: 1.2; font-weight: 650; font-stretch: 86%; }
  .list span { margin-top: 3px; }
  .page { display: flex; flex-direction: column; align-items: flex-start; gap: 14px; padding: 36px 42px 30px; border-radius: 10px; background: #fbfcfd; box-shadow: 0 8px 24px rgba(16, 32, 46, 0.16); }
  .page h2 { font-size: 40px; line-height: 1.05; font-stretch: 86%; letter-spacing: -0.015em; overflow-wrap: anywhere; }
  .page .quiet { margin-top: -6px; }
  .passage { max-width: 62ch; margin: 8px 0 14px; font-size: 19px; line-height: 1.6; overflow-wrap: anywhere; }
  .blank { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; padding: 44px 4px 20px; }
  .blank h2 { font-size: 32px; }
  @media (max-width: 700px) { .page { padding: 24px 20px; } .page h2 { font-size: 30px; } input.big { height: 62px; font-size: 25px; padding: 0 16px; } .go { min-height: 56px; } }
</style>
