<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { formatBytes } from "$lib/format";

  interface Entry {
    id: string;
    name: string;
    store: string;
    path: string;
    format: string;
    quant: string | null;
    bytes_on_disk: number | null;
    aliases: string[];
    flags: string[];
    readable: boolean;
    served_by: { host: string; active: boolean } | null;
    shared_blob: boolean;
  }
  interface Inventory {
    ollama: { mismatch: boolean; detail: string; stores: Array<{ root: string; served: boolean; unique_bytes: number; tags: number }> };
    totals: { unique_bytes: number; logical_bytes: number; entries: number; unreadable: number; duplicates: number; cloud_proxies: number };
    unreadable: Array<{ path: string; code: string }>;
    entries: Entry[];
  }

  const filters = [
    { id: "all", label: "All" },
    { id: "duplicate", label: "Duplicates" },
    { id: "unreadable", label: "Unreadable" },
    { id: "cloud", label: "Cloud" },
  ];

  let inventory = $state<Inventory | null>(null);
  let error = $state("");
  let status = $state("");
  let busy = $state(false);
  let loaded = $state(false);
  let query = $state("");
  let only = $state("all");

  async function load(): Promise<void> {
    error = "";
    try {
      inventory = await api<Inventory | null>("/api/inventory");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loaded = true;
    }
  }

  async function scan(): Promise<void> {
    busy = true;
    error = "";
    status = "";
    try {
      inventory = await api<Inventory>("/api/scan", { method: "POST", body: "{}" });
      const entries = inventory?.entries.length ?? 0;
      const locked = inventory?.unreadable.length ?? 0;
      status = `Scan finished. ${entries} entries, ${locked} unreadable path${locked === 1 ? "" : "s"}.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  onMount(load);

  let rows = $derived.by(() => {
    const entries = inventory?.entries ?? [];
    const q = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (only === "unreadable" && entry.readable && !entry.flags.includes("broken-symlink")) return false;
      if (only === "duplicate" && !entry.flags.some((flag) => flag.startsWith("duplicate"))) return false;
      if (only === "cloud" && !entry.flags.includes("cloud-proxy")) return false;
      if (!q) return true;
      return `${entry.name} ${entry.path} ${entry.aliases.join(" ")} ${entry.flags.join(" ")}`.toLowerCase().includes(q);
    });
  });
</script>

<div class="page-head">
  <div>
    <h1>Inventory</h1>
    <p class="lede">What is already on disk. Shared Ollama blobs are counted once. Permission-locked folders stay listed, and they are not treated as empty.</p>
  </div>
  <div class="page-actions">
    <button class="btn primary" type="button" disabled={busy} onclick={scan}>{busy ? "Scanning…" : "Scan roots"}</button>
  </div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if status}<p class="notice" role="status">{status}</p>{/if}

{#if inventory?.ollama.mismatch}
  <div class="banner">
    <strong>Ollama store mismatch.</strong>
    {inventory.ollama.detail}
  </div>
{:else if inventory}
  <p class="lede">{inventory.ollama.detail}</p>
{/if}

{#if inventory}
  <section class="stats">
    <div class="stat"><div class="k">Unique on disk</div><div class="v">{formatBytes(inventory.totals.unique_bytes)}</div></div>
    <div class="stat"><div class="k">Logical sum</div><div class="v">{formatBytes(inventory.totals.logical_bytes)}</div></div>
    <div class="stat"><div class="k">Unreadable</div><div class="v">{inventory.totals.unreadable}</div></div>
    <div class="stat"><div class="k">Cloud proxies</div><div class="v">{inventory.totals.cloud_proxies}</div></div>
  </section>

  {#if inventory.ollama.stores.length}
    <div class="controls">
      {#each inventory.ollama.stores as store}
        <span class="chip store" class:on={store.served} title={`${store.served ? "Served" : "Not served"} · ${store.root} · ${formatBytes(store.unique_bytes)}`}>{store.served ? "Served" : "Not served"} · {store.root} · {formatBytes(store.unique_bytes)}</span>
      {/each}
    </div>
  {/if}

  <div class="controls">
    <input type="search" aria-label="Filter inventory" placeholder="Filter name, path, or flag" bind:value={query} />
    {#each filters as mode}
      <button class="chip" type="button" class:on={only === mode.id} aria-pressed={only === mode.id} onclick={() => (only = mode.id)}>{mode.label}</button>
    {/each}
  </div>

  {#if inventory.unreadable.length}
    <div class="banner">
      <strong>Unreadable.</strong> These paths were skipped. They are not empty models.
      <ul class="unreadable">
        {#each inventory.unreadable as item}
          <li>
            <CopyText text={item.path} label="Copy unreadable path" />
            <span class="badge bad">{item.code}</span>
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  <div class="table-wrap">
    <table class="data inventory">
      <caption class="sr-only">Models and stores on disk</caption>
      <colgroup>
        <col class="c-name" />
        <col class="c-store" />
        <col class="c-size" />
        <col class="c-flags" />
        <col class="c-path" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Name</th>
          <th scope="col">Store</th>
          <th scope="col">Size</th>
          <th scope="col">Flags</th>
          <th scope="col">Path</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as entry (entry.id)}
          <tr>
            <td>
              {entry.name}
              {#if entry.aliases.length > 1}<div class="meta">aliases: {entry.aliases.join(", ")}</div>{/if}
            </td>
            <td class="mono">{entry.store}{entry.served_by ? (entry.served_by.active ? " · served" : " · idle") : ""}</td>
            <td class="num">{entry.readable ? formatBytes(entry.bytes_on_disk) : "unreadable"}</td>
            <td>
              <div class="flags">
                {#each entry.flags as flag}
                  <span class="flag" class:bad={flag.startsWith("duplicate") || flag.includes("broken") || flag.includes("unreadable")} class:cloud={flag.includes("cloud")} class:warn={flag.startsWith("format-overlap") || flag === "dataset"}>{flag}</span>
                {/each}
                {#if entry.shared_blob}<span class="flag">shared blob</span>{/if}
              </div>
            </td>
            <td><CopyText text={entry.path} label="Copy path" /></td>
          </tr>
        {:else}
          <tr><td colspan="5" class="empty">Nothing matched this filter.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
{:else if !loaded}
  <p class="empty-panel">Reading the last scan…</p>
{:else if !error}
  <p class="empty-panel">No inventory yet. Scan reads the roots in armory.json and does not move or delete anything.</p>
{/if}
