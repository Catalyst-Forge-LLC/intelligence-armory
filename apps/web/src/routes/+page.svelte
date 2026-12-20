<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { formatBytes, licenseLimitFlags } from "$lib/format";
  import { Archive, Cloud, EyeOff, HardDrive, Inbox, Layers, Library, ScanSearch } from "@lucide/svelte";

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

  interface Holding {
    id: string;
    name: string;
    tier: string;
    kind: string;
    bytes: number;
    bytes_on_disk: number;
    status: string;
    license: { id: string; review: boolean; attribution?: string };
    snapshot: string | null;
    targets: string[];
    verify: { status: string; detail: string; trust: string } | null;
    limits?: string[];
    freshness?: { status: string; upstream: string | null; age_days: number | null; delta_bytes: number | null; detail: string } | null;
  }
  interface Held {
    items: Holding[];
    totals: { bytes_on_disk: number; count: number; present: number; partial: number };
    freshness?: { checked_at: string; online: boolean; offline_reason: string | null } | null;
  }

  let inventory = $state<Inventory | null>(null);
  let held = $state<Held | null>(null);
  let error = $state("");
  let status = $state("");
  let busy = $state(false);
  let loaded = $state(false);
  let query = $state("");
  let only = $state("all");
  let checkPath = $state("");
  let checkNote = $state("");
  let importPath = $state("");
  let importNote = $state("");
  let licenseNote = $state("");
  let updateNote = $state("");

  async function loadHeld(): Promise<void> {
    held = await api<Held>("/api/packs/held");
  }

  async function load(): Promise<void> {
    error = "";
    try {
      const [next, packs] = await Promise.all([
        api<Inventory | null>("/api/inventory"),
        api<Held>("/api/packs/held"),
      ]);
      inventory = next;
      held = packs;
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
      await loadHeld();
      const entries = inventory?.entries.length ?? 0;
      const locked = inventory?.unreadable.length ?? 0;
      const packs = held?.items.length ?? 0;
      status = `Scan finished. ${entries} entries, ${locked} unreadable path${locked === 1 ? "" : "s"}, ${packs} knowledge pack${packs === 1 ? "" : "s"}.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }

  function shownStatus(item: Holding): string {
    return item.verify?.status ?? item.status;
  }

  function packStatusLabel(state: string): string {
    if (state === "present") return "On disk";
    if (state === "verified") return "Verified";
    if (state === "trust_on_first_download") return "Recorded";
    if (state === "unverified") return "Unverified";
    if (state === "changed") return "Changed";
    if (state === "missing") return "Missing";
    if (state === "partial") return "Partial";
    if (state === "running") return "Downloading";
    if (state === "paused") return "Paused";
    if (state === "failed") return "Failed";
    if (state === "queued") return "Queued";
    return state;
  }

  function statusTone(state: string): string {
    if (state === "verified" || state === "present") return "good";
    if (state === "running") return "running";
    if (state === "changed" || state === "missing" || state === "failed") return "bad";
    if (state === "partial" || state === "paused" || state === "unverified" || state === "trust_on_first_download") return "warn";
    return "";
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
    <h1><Archive size={22} strokeWidth={1.75} aria-hidden="true" /> Inventory</h1>
    <p class="lede">What is already on this computer. Scan before you download a copy you already hold.</p>
    <p class="hint">This page is the first look at the archive. A model stored twice is counted once. A path this computer will not open stays on the list. It is not treated as an empty model. Nothing downloads from this page.</p>
  </div>
  <div class="page-actions">
    <button class="btn primary" type="button" disabled={busy} onclick={scan}><ScanSearch size={16} strokeWidth={1.75} aria-hidden="true" />{busy ? "Scanning…" : "Scan"}</button>
  </div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if status}<p class="notice" role="status">{status}</p>{/if}

<section class="knowledge" aria-labelledby="held-heading">
  <div class="section-head">
    <h2 id="held-heading"><Library size={18} strokeWidth={1.75} aria-hidden="true" /> Knowledge</h2>
    <p class="lede">Books and files already in the archive. Read them when you cannot reach the publisher.</p>
    <p class="hint">Status comes from the last check, or from the download queue if that pack was not in the check.</p>
    {#if held?.freshness && !held.freshness.online}
      <p class="notice">Last upstream check did not reach the network. {held.freshness.offline_reason ?? ""}</p>
    {:else if held?.freshness}
      <p class="meta">Upstream check {held.freshness.checked_at}. An update badge is a newer snapshot. The file on disk stays until you queue it.</p>
    {:else if held}
      <p class="meta">This page does not ask the publisher for a newer copy. Use Check for newer snapshots when you are online.</p>
    {/if}
  </div>
  {#if held && held.items.length}
    <section class="stats">
      <div class="stat"><div class="k"><HardDrive size={14} strokeWidth={1.75} aria-hidden="true" /> On disk</div><div class="v">{formatBytes(held.totals.bytes_on_disk)}</div></div>
      <div class="stat"><div class="k">Present</div><div class="v">{held.totals.present}</div></div>
      <div class="stat"><div class="k">Partial</div><div class="v">{held.totals.partial}</div></div>
      <div class="stat"><div class="k">Packs</div><div class="v">{held.totals.count}</div></div>
    </section>
    <div class="table-wrap follow">
      <table class="data inventory">
        <caption class="sr-only">Downloaded knowledge packs</caption>
        <colgroup>
          <col class="c-name" />
          <col class="c-store" />
          <col class="c-size" />
          <col class="c-flags" />
          <col class="c-path" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Pack</th>
            <th scope="col">Status</th>
            <th scope="col">Size</th>
            <th scope="col">License</th>
            <th scope="col">Path</th>
          </tr>
        </thead>
        <tbody>
          {#each held.items as item (item.id)}
            <tr>
              <td>
                {item.name}
                <div class="meta">{item.tier} · {item.kind}{#if item.snapshot} · snapshot {item.snapshot}{/if}</div>
                <CopyText text={item.id} label="Copy pack id" />
              </td>
              <td>
                <span class="badge {statusTone(shownStatus(item))}" title={item.verify?.detail || ""}>
                  {#if shownStatus(item) === "running"}<span class="dot" aria-hidden="true"></span>{/if}
                  {packStatusLabel(shownStatus(item))}
                </span>
              </td>
              <td class="num">{formatBytes(item.bytes_on_disk)}<div class="meta">of {formatBytes(item.bytes)}</div></td>
              <td>
                <div class="flags">
                  <span class="flag" class:warn={item.license.review || (item.limits ?? licenseLimitFlags(item.license.id)).length > 0}>{item.license.id}</span>
                  {#each item.limits ?? licenseLimitFlags(item.license.id) as limit}
                    <span class="flag warn">{limit}</span>
                  {/each}
                  {#if item.license.review}<span class="flag warn">review</span>{/if}
                  {#if item.freshness?.status === "outdated"}
                    <span class="badge warn" title={item.freshness.detail}>Update{item.freshness.upstream ? ` ${item.freshness.upstream}` : ""}</span>
                  {/if}
                </div>
                {#if item.license.attribution}<div class="meta">{item.license.attribution}</div>{/if}
              </td>
              <td><CopyText text={item.targets[0] ?? ""} label="Copy path" /></td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {:else if held}
    <p class="empty-panel"><Inbox size={18} strokeWidth={1.75} aria-hidden="true" /> No books on disk yet. Choose a library in the Planner, then start the download on the Queue page.</p>
  {:else if !loaded}
    <p class="empty-panel">Reading downloaded packs…</p>
  {/if}
</section>

<div class="section-head">
  <h2>Models and stores</h2>
</div>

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
    <div class="stat"><div class="k"><HardDrive size={14} strokeWidth={1.75} aria-hidden="true" /> On disk</div><div class="v">{formatBytes(inventory.totals.unique_bytes)}</div></div>
    <div class="stat" title="Size if a shared file were counted every time it appears"><div class="k"><Layers size={14} strokeWidth={1.75} aria-hidden="true" /> If counted twice</div><div class="v">{formatBytes(inventory.totals.logical_bytes)}</div></div>
    <div class="stat"><div class="k"><EyeOff size={14} strokeWidth={1.75} aria-hidden="true" /> Unopened</div><div class="v">{inventory.totals.unreadable}</div></div>
    <div class="stat" title="Names that point at a remote server, not a file on this computer"><div class="k"><Cloud size={14} strokeWidth={1.75} aria-hidden="true" /> Cloud only</div><div class="v">{inventory.totals.cloud_proxies}</div></div>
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
      <strong>Could not open.</strong> These folders were skipped. They are not empty models.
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
  <p class="empty-panel"><Inbox size={18} strokeWidth={1.75} aria-hidden="true" /> Nothing scanned yet. Scan reads the model stores already on this computer. It does not move or delete files. Next, open Planner to choose what fits.</p>
{/if}

<section class="panel" id="updates">
  <h2>Updates and licenses</h2>
  <p>A license check reads the catalog. It does not call the publisher. A freshness check does.</p>
  <button class="btn" type="button" onclick={async () => {
    try {
      const body = await api<{ totals: { count: number }; review: string[]; scope: string }>("/api/licenses", { method: "POST", body: "{}" });
      const items = body.totals.count === 1 ? "item" : "items";
      const need = body.review.length === 1 ? "needs" : "need";
      licenseNote = `${body.totals.count} ${items} on ${body.scope}. ${body.review.length} still ${need} a license review.`;
    } catch (err) {
      licenseNote = err instanceof Error ? err.message : String(err);
    }
  }}>Check licenses</button>
  <button class="btn" type="button" onclick={async () => {
    try {
      const body = await api<{ detail?: string; catalog: { outdated: number; online: boolean } | null; packs: { outdated: number } | null }>("/api/outdated", { method: "POST", body: JSON.stringify({ confirm: true }) });
      updateNote = body.detail ?? (body.catalog
        ? `Catalog newer: ${body.catalog.outdated}. Packs newer: ${body.packs?.outdated ?? 0}. Online: ${body.catalog.online ? "yes" : "no"}.`
        : "No report.");
    } catch (err) {
      updateNote = err instanceof Error ? err.message : String(err);
    }
  }}>Check for newer snapshots</button>
  {#if licenseNote}<p>{licenseNote}</p>{/if}
  {#if updateNote}<p>{updateNote}</p>{/if}
</section>

<details class="panel">
  <summary>Check or adopt a file</summary>
  <form onsubmit={async (event) => {
    event.preventDefault();
    checkNote = "";
    try {
      const body = await api<{ name: string | null; detail: string }>("/api/check", { method: "POST", body: JSON.stringify({ path: checkPath }) });
      checkNote = body.name ? `${body.name}. ${body.detail}` : body.detail;
    } catch (err) {
      checkNote = err instanceof Error ? err.message : String(err);
    }
  }}>
    <label class="field">File to check
      <input type="text" bind:value={checkPath} />
    </label>
    <button class="btn" type="submit">Check</button>
    {#if checkNote}<p>{checkNote}</p>{/if}
  </form>
  <form onsubmit={async (event) => {
    event.preventDefault();
    importNote = "";
    try {
      const body = await api<{ imported: unknown[]; unmatched: unknown[] }>("/api/packs/import", { method: "POST", body: JSON.stringify({ path: importPath }) });
      importNote = `Adopted ${body.imported.length}. Unmatched ${body.unmatched.length}. The source file stays where it is.`;
      await loadHeld();
    } catch (err) {
      importNote = err instanceof Error ? err.message : String(err);
    }
  }}>
    <label class="field">Pack file or folder to adopt
      <input type="text" bind:value={importPath} />
    </label>
    <button class="btn" type="submit">Adopt</button>
    {#if importNote}<p>{importNote}</p>{/if}
  </form>
</details>
