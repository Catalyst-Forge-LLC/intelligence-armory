<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { Plug } from "@lucide/svelte";

  interface Endpoint { name: string; url: string; kind?: string }
  interface Body {
    endpoints: { endpoints?: Endpoint[] } | Endpoint[];
    mcp: unknown;
  }

  let text = $state("");
  let rows = $state<Endpoint[]>([]);
  let error = $state("");

  onMount(() => {
    void api<Body>("/api/connect").then((body) => {
      const list = Array.isArray(body.endpoints) ? body.endpoints : (body.endpoints.endpoints ?? []);
      rows = list;
      text = JSON.stringify(body.mcp, null, 2);
    }).catch((err) => { error = err instanceof Error ? err.message : String(err); });
  });
</script>

<section class="page-head">
  <div>
    <h1><Plug size={26} strokeWidth={1.75} aria-hidden="true" /> Connect</h1>
    <p class="lede">Servers this archive can call, and the block to paste into an MCP client. Run it from this repository.</p>
  </div>
</section>

{#if error}<p class="error">{error}</p>{/if}

<section class="panel">
  <h2>Endpoints</h2>
  {#if rows.length === 0}
    <p>No remote server is registered. Programs on this machine are started from the Programs page.</p>
  {:else}
    <ul>
      {#each rows as row}<li>{row.name} · {row.url}</li>{/each}
    </ul>
  {/if}
  <h2>MCP</h2>
  <p>From the repository:</p>
  <CopyText text={text || "pnpm ia mcp"} />
</section>
