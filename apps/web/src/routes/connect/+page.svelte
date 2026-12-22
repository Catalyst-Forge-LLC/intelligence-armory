<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";

  interface Endpoint { name: string; url: string; kind?: string; state?: string; source?: string; models?: string[] }
  interface Body {
    endpoints: { endpoints?: Endpoint[] } | Endpoint[];
    mcp: unknown;
  }

  let text = $state("");
  let rows = $state<Endpoint[]>([]);
  let error = $state("");
  let loaded = $state(false);

  onMount(() => {
    void api<Body>("/api/connect").then((body) => {
      const list = Array.isArray(body.endpoints) ? body.endpoints : (body.endpoints.endpoints ?? []);
      // The library reader is a server too, but not one a chat app can use.
      rows = list.filter((row) => row.kind !== "kiwix");
      text = JSON.stringify(body.mcp, null, 2);
    }).catch((err) => { error = err instanceof Error ? err.message : String(err); }).finally(() => { loaded = true; });
  });
</script>

<div class="head"><h1>Use the armory from your own apps</h1></div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}

<section class="foam case">
  <h2 class="tray-name">Model servers <span class="quiet">for Open WebUI, LM Studio, Unsloth and other OpenAI-compatible apps</span></h2>
  {#if rows.length}
    <div class="plates wide">
      {#each rows as row (row.name + row.url)}
        <div class="pit"><div class="plate">
          <b class="plate-name">{row.models?.length ? row.models.join(", ") : row.name}</b>
          <span class="plate-note">{row.source === "run" ? "Running on this computer" : `On ${row.name}`}</span>
          <div class="address"><CopyText text={row.url} label="Copy address" prominent /></div>
        </div></div>
      {/each}
    </div>
  {:else if loaded}
    <div class="pit empty"><div class="plate none">
      <b class="plate-name">Nothing is running</b>
      <span class="plate-note">Start a model and its address appears here.</span>
      <a class="btn primary" href="/runtimes">Open Programs</a>
    </div></div>
  {/if}
</section>

<section class="section">
  <h2>Give your assistant the library</h2>
  <p class="lede">An assistant that supports MCP can search the books, read maps and see what’s packed. Add this to its settings, and run it from the armory’s folder.</p>
  <pre class="script">{text || "pnpm ia mcp"}</pre>
  <div class="copy"><CopyText text={text || "pnpm ia mcp"} display="Assistant settings" label="Copy the settings" /></div>
</section>

<style>
  .address { margin-top: 22px; }
  .none { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; min-height: 190px; padding: 26px 28px; }
  .none .plate-name { font-size: 30px; }
  .none .btn { margin-top: auto; }
  pre { margin-top: 18px; max-width: 720px; }
  .copy { margin-top: 10px; }
</style>
