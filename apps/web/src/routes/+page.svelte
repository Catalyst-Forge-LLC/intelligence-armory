<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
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

  let inventory = $state<Inventory | null>(null);
  let error = $state("");
  let status = $state("");
  let busy = $state(false);
  let query = $state("");
  let only = $state("all");

  async function load(): Promise<void> {
    error = "";
    try {
      inventory = await api<Inventory | null>("/api/inventory");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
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
  <button class="btn primary" disabled={busy} onclick={scan}>{busy ? "Scanning…" : "Scan roots"}</button>
</div>

{#if error}<p class="error">{error}</p>{/if}
{#if status}<p class="notice">{status}</p>{/if}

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
        <span class="chip" class:on={store.served}>{store.served ? "Served" : "Not served"} · {store.root} · {formatBytes(store.unique_bytes)}</span>
      {/each}
    </div>
  {/if}

  <div class="controls">
    <input type="search" placeholder="Filter name, path, flag" bind:value={query} />
    {#each ["all", "duplicate", "unreadable", "cloud"] as mode}
      <button class="chip" class:on={only === mode} onclick={() => (only = mode)}>{mode}</button>
    {/each}
  </div>

  {#if inventory.unreadable.length}
    <div class="banner">
      Unreadable: {inventory.unreadable.map((item) => `${item.path} (${item.code})`).join("; ")}
    </div>
  {/if}

  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>Name</th><th>Store</th><th>Size</th><th>Flags</th><th>Path</th></tr>
      </thead>
      <tbody>
        {#each rows as entry (entry.id)}
          <tr>
            <td>
              {entry.name}
              {#if entry.aliases.length > 1}<div class="path">aliases: {entry.aliases.join(", ")}</div>{/if}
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
            <td class="path">{entry.path}</td>
          </tr>
        {:else}
          <tr><td colspan="5" class="empty">Nothing matched.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
{:else if !error}
  <p class="empty">No inventory yet. Scan reads the roots in armory.json and does not move or delete anything.</p>
{/if}
