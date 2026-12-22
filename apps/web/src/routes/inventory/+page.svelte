<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import CaseTray from "$lib/CaseTray.svelte";
  import Mark from "$lib/Mark.svelte";
  import { groupDownloads, percentDone, type QueueJob } from "$lib/downloads";
  import type { CaseItem } from "$lib/case-layout";
  import { formatBytes, formatShort, licenseLimitFlags, licenseName } from "$lib/format";
  import { modelPurpose, packPurpose, programPurpose, shortName } from "$lib/purpose";

  interface Entry {
    id: string;
    catalog_id: string | null;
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

  interface CatalogItem {
    id: string;
    name: string;
    kind: string;
    category: string;
    role: string;
    quant: string | null;
    bytes: number;
    runtimes: string[];
    license: { id: string; review: boolean };
  }
  /** One file in the case, with everything the side panel says about it. */
  interface Piece extends CaseItem {
    shelf: "models" | "library" | "programs";
    full: string;
    purpose: string;
    license: string;
    ready: string;
    path: string;
    /** Catalog id the Programs page can start, when llama.cpp or Ollama runs it. */
    start: string | null;
  }

  let inventory = $state<Inventory | null>(null);
  let catalog = $state<CatalogItem[]>([]);
  let jobs = $state<QueueJob[]>([]);
  let picked = $state("");
  let showAll = $state(false);
  let showBooks = $state(false);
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
      const [next, packs, known, queue] = await Promise.all([
        api<Inventory | null>("/api/inventory"),
        api<Held>("/api/packs/held"),
        api<{ items: CatalogItem[] }>("/api/catalog"),
        api<{ jobs: QueueJob[] }>("/api/queue"),
      ]);
      inventory = next;
      held = packs;
      catalog = known.items;
      jobs = queue.jobs;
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
      const found = inventory?.entries.filter((entry) => entry.readable && entry.bytes_on_disk).length ?? 0;
      const locked = inventory?.unreadable.length ?? 0;
      status = `Scan finished. Found ${found === 0 ? "no models" : found === 1 ? "1 model" : `${found} models`} on this computer.${locked ? ` ${locked} ${locked === 1 ? "folder" : "folders"} could not be opened.` : ""}`;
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
    if (state === "changed" || state === "missing" || state === "failed") return "bad";
    return "";
  }

  function waiting(state: string): string {
    if (state === "running") return "Downloading now";
    if (state === "failed") return "The download stopped. See Queue";
    if (state === "paused") return "Paused in Queue";
    return "Waiting in Queue";
  }

  onMount(load);

  let byId = $derived(new Map(catalog.map((item) => [item.id, item])));

  let pieces = $derived.by((): Piece[] => {
    const out: Piece[] = [];
    const seen = new Set<string>();
    for (const entry of inventory?.entries ?? []) {
      if (!entry.readable || !entry.bytes_on_disk || entry.flags.includes("cloud-proxy") || seen.has(entry.id)) continue;
      seen.add(entry.id);
      if (entry.catalog_id) seen.add(entry.catalog_id);
      const item = entry.catalog_id ? byId.get(entry.catalog_id) : undefined;
      out.push({
        id: entry.id,
        name: shortName(item?.name ?? entry.name),
        full: item?.name ?? entry.name,
        bytes: entry.bytes_on_disk,
        state: "held",
        shelf: "models",
        purpose: modelPurpose(item),
        license: item ? licenseName(item.license) : "Not in the catalog",
        ready: "Yes, it’s on this computer",
        path: entry.path,
        start: item && item.runtimes.some((name) => name === "llama.cpp" || name === "ollama") ? item.id : null,
      });
    }
    for (const pack of held?.items ?? []) {
      // Anything still arriving is drawn from its queue job below.
      if (pack.status !== "present") continue;
      const state = shownStatus(pack);
      const bad = state === "changed" || state === "missing";
      seen.add(pack.id);
      out.push({
        id: pack.id,
        name: shortName(pack.name),
        full: pack.name,
        bytes: pack.bytes_on_disk,
        state: bad ? "bad" : "held",
        shelf: "library",
        purpose: bad ? `${packPurpose(pack)} This copy no longer matches the one you saved, so replace it.` : packPurpose(pack),
        license: licenseName(pack.license),
        ready: bad ? "Replace it first" : pack.kind === "zim" || pack.kind === "doc-bundle" ? "Yes, search it now" : "Yes, it’s on the drive",
        path: pack.targets[0] ?? "",
        start: null,
      });
    }
    for (const row of groupDownloads(jobs)) {
      if (seen.has(row.id)) continue;
      const item = byId.get(row.id);
      const pack = held?.items.find((held) => held.id === row.id);
      const done = row.state === "done";
      const running = row.state === "running";
      const program = item?.kind === "runtime" || item?.kind === "repo";
      out.push({
        id: row.id,
        name: shortName(item?.name ?? pack?.name ?? row.id),
        full: item?.name ?? pack?.name ?? row.id,
        bytes: row.expected ?? item?.bytes ?? pack?.bytes ?? row.downloaded,
        state: done ? "held" : running ? "running" : "missing",
        percent: running ? percentDone(row) : null,
        shelf: row.pack ? "library" : program ? "programs" : "models",
        purpose: row.pack ? packPurpose(pack ?? { id: row.id, kind: "" }) : program && item ? `${programPurpose(item)}.` : modelPurpose(item),
        license: item ? licenseName(item.license) : pack ? licenseName(pack.license) : "Not recorded",
        ready: done ? "Yes, it’s on the drive" : waiting(row.state),
        path: row.target,
        start: done && item?.runtimes.some((name) => name === "llama.cpp" || name === "ollama") ? item.id : null,
      });
    }
    return out;
  });

  let models = $derived(pieces.filter((piece) => piece.shelf === "models"));
  let library = $derived(pieces.filter((piece) => piece.shelf === "library"));
  let programs = $derived(pieces.filter((piece) => piece.shelf === "programs"));
  let toPack = $derived(pieces.filter((piece) => piece.state === "missing" || piece.state === "running").length);
  let chosen = $derived(pieces.find((piece) => piece.id === picked) ?? pieces.find((piece) => piece.start) ?? pieces[0]);

  const keeper: Record<string, string> = { huggingface: "Hugging Face", ollama: "Ollama", lmstudio: "LM Studio", loose: "A plain folder" };
  const words = ["No", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  function count(n: number): string {
    return words[n] && n > 0 ? words[n] : n.toLocaleString();
  }

  let headline = $derived.by(() => {
    if (!loaded) return "Opening the case";
    if (pieces.length === 0) return "Your case is empty";
    const files = `${count(toPack)} ${toPack === 1 ? "file" : "files"} still to pack`;
    if (toPack === pieces.length) return files.charAt(0).toUpperCase() + files.slice(1);
    return toPack > 0 ? `Ready to go offline, with ${files}` : "Ready to go offline";
  });

  function sum(list: Piece[]): number {
    return list.reduce((total, piece) => total + piece.bytes, 0);
  }

  /** Shelves share the case by size, but neither gets too narrow to read. */
  let modelShare = $derived.by(() => {
    const total = sum(models) + sum(library);
    if (total <= 0) return 0.5;
    return Math.max(0.34, Math.min(0.66, sum(models) / total));
  });

  function pick(id: string): void {
    if (id.startsWith("group:")) {
      document.getElementById("everything")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    picked = id;
    // On a phone the panel sits under the case, so bring it into view.
    if (window.matchMedia("(max-width: 800px)").matches) {
      requestAnimationFrame(() => document.getElementById("chosen")?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  }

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

  async function checkLicenses(): Promise<void> {
    try {
      const body = await api<{ totals: { count: number }; review: string[]; scope: string }>("/api/licenses", { method: "POST", body: "{}" });
      const n = body.totals.count;
      const review = body.review.length;
      licenseNote = `Read ${n} ${n === 1 ? "license" : "licenses"} on ${body.scope}. ${review === 0 ? "None need your review." : `${review} still ${review === 1 ? "needs" : "need"} your review.`}`;
    } catch (err) {
      licenseNote = err instanceof Error ? err.message : String(err);
    }
  }

  async function checkUpdates(): Promise<void> {
    try {
      const body = await api<{ detail?: string; catalog: { outdated: number; online: boolean } | null; packs: { outdated: number } | null }>("/api/outdated", { method: "POST", body: JSON.stringify({ confirm: true }) });
      updateNote = body.detail ?? (body.catalog
        ? body.catalog.online
          ? `Newer copies: ${body.catalog.outdated} models or programs, ${body.packs?.outdated ?? 0} books or maps.`
          : "Could not reach the network, so nothing was checked."
        : "No report came back.");
    } catch (err) {
      updateNote = err instanceof Error ? err.message : String(err);
    }
  }

  async function checkFile(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    checkNote = "";
    try {
      const body = await api<{ name: string | null; detail: string }>("/api/check", { method: "POST", body: JSON.stringify({ path: checkPath }) });
      checkNote = body.name ? `${body.name}. ${body.detail}` : body.detail;
    } catch (err) {
      checkNote = err instanceof Error ? err.message : String(err);
    }
  }

  async function adopt(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    importNote = "";
    try {
      const body = await api<{ imported: unknown[]; unmatched: unknown[] }>("/api/packs/import", { method: "POST", body: JSON.stringify({ path: importPath }) });
      importNote = `Copied in ${body.imported.length}. Not recognized: ${body.unmatched.length}. The original stays where it is.`;
      await loadHeld();
    } catch (err) {
      importNote = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<div class="head">
  <h1>{headline}</h1>
  <div class="actions">
    <button class="btn" type="button" disabled={busy} onclick={scan}>{busy ? "Scanning…" : "Scan this computer"}</button>
  </div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if status}<p class="notice" role="status">{status}</p>{/if}

{#if loaded && pieces.length === 0}
  <section class="foam case start">
    <div class="pit empty">
      <div class="plate">
        <b class="plate-name">Choose what to pack</b>
        <span class="plate-note">Pick models, a library and maps that fit this computer. Nothing downloads until you say so.</span>
        <a class="btn primary" href="/planner">Open Planner</a>
      </div>
    </div>
    <div class="pit empty">
      <div class="plate">
        <b class="plate-name">Find what you already have</b>
        <span class="plate-note">A scan looks for models already on this computer. It doesn’t move or delete anything.</span>
        <button class="btn primary" type="button" disabled={busy} onclick={scan}>{busy ? "Scanning…" : "Scan this computer"}</button>
      </div>
    </div>
  </section>
{:else if loaded}
  <div class="bench">
    <section class="foam case" aria-label="Your case">
      <div class="shelves" style:--split="{modelShare}fr {1 - modelShare}fr">
        {#if models.length}
          <div class="shelf models" class:alone={!library.length}>
            <h2 class="tray-name">Models <span class="quiet">{formatShort(sum(models))}</span></h2>
            <CaseTray items={models} selected={chosen?.id} onpick={pick} />
          </div>
        {/if}
        {#if library.length}
          <div class="shelf library" class:alone={!models.length}>
            <h2 class="tray-name">Library <span class="quiet">{formatShort(sum(library))}</span></h2>
            <CaseTray items={library} selected={chosen?.id} onpick={pick} />
          </div>
        {/if}
      </div>
      {#if programs.length}
        <h2 class="tray-name apart">Programs <span class="quiet">{formatShort(sum(programs))}</span></h2>
        <CaseTray items={programs} height={programs.length > 6 ? 200 : 110} selected={chosen?.id} onpick={pick} />
      {/if}
    </section>

    {#if chosen}
      {@const here = chosen.state === "held" || chosen.state === "bad"}
      <section class="chosen" id="chosen" aria-label="Selected file" aria-live="polite">
        <div class="big-mark"><Mark seed={chosen.id} size="100%" fine bad={chosen.state === "bad"} empty={!here} /></div>
        <div><h2>{chosen.name}</h2>{#if chosen.full !== chosen.name}<p class="meta">{chosen.full}</p>{/if}</div>
        <p class="lede">{chosen.purpose}</p>
        <dl class="facts">
          <dt>Size</dt><dd>{formatShort(chosen.bytes)}</dd>
          <dt>License</dt><dd>{chosen.license}</dd>
          <dt>Ready</dt><dd class="state" class:good={chosen.state === "held"} class:bad={chosen.state === "bad"}>{chosen.ready}</dd>
        </dl>
        {#if !here}
          <a class="btn yellow" href="/queue">Open Queue</a>
        {:else if chosen.state === "bad"}
          <a class="btn danger" href="/planner">Get a clean copy</a>
        {:else if chosen.start}
          <a class="btn primary" href="/runtimes?start={encodeURIComponent(chosen.start)}">Start this model</a>
        {:else if chosen.shelf === "library" && chosen.ready.includes("search")}
          <a class="btn primary" href="/search">Search the library</a>
        {/if}
        {#if chosen.path}<CopyText text={chosen.path} label="Copy where it lives" />{/if}
      </section>
    {/if}
  </div>
{/if}

{#if inventory?.ollama.mismatch}
  <p class="banner spaced"><strong>Ollama is using a different folder than you might expect.</strong> {inventory.ollama.detail}</p>
{/if}
{#if inventory?.unreadable.length}
  <div class="banner spaced">
    <strong>Some folders could not be opened.</strong> They were skipped, and may still hold models.
    <ul class="lines">
      {#each inventory.unreadable as item}
        <li><CopyText text={item.path} label="Copy folder path" /><span>{item.code}</span></li>
      {/each}
    </ul>
  </div>
{/if}

{#if loaded && (inventory || held?.items.length)}
  <section class="section" id="everything">
    <h2>Everything on this computer</h2>
    {#if inventory}
      <p class="lede">
        {formatShort(inventory.totals.unique_bytes)} of models found in the last scan. A model stored twice is counted once.
        {#if inventory.totals.cloud_proxies}{inventory.totals.cloud_proxies} {inventory.totals.cloud_proxies === 1 ? "name points" : "names point"} to a remote server, so {inventory.totals.cloud_proxies === 1 ? "it" : "they"} won’t work offline.{/if}
      </p>
      {#if inventory.ollama.stores.length}
        <ul class="lines stores">
          {#each inventory.ollama.stores as store}
            <li><CopyText text={store.root} label="Copy Ollama folder" /><span>{formatShort(store.unique_bytes)}, {store.served ? "in use by Ollama" : "not in use by Ollama"}</span></li>
          {/each}
        </ul>
      {/if}
      <div class="chips filter">
        <input type="search" aria-label="Filter the list" placeholder="Filter by name or folder" bind:value={query} />
        {#each filters as mode}
          <button class="chip" type="button" class:on={only === mode.id} aria-pressed={only === mode.id} onclick={() => (only = mode.id)}>{mode.label}</button>
        {/each}
      </div>
      <div class="table-wrap">
        <table class="data">
          <caption class="sr-only">Models and stores on disk</caption>
          <thead>
            <tr><th scope="col" style="width: 34%">Model</th><th scope="col" style="width: 13%">Size</th><th scope="col" style="width: 16%">Kept by</th><th scope="col">Where</th></tr>
          </thead>
          <tbody>
            {#each showAll ? rows : rows.slice(0, 12) as entry (entry.id)}
              <tr>
                <td>
                  <span class="name">{entry.name}</span>
                  {#if entry.aliases.length > 1}<div class="meta">Also called {entry.aliases.filter((alias) => alias !== entry.name).join(", ")}</div>{/if}
                  {#each entry.flags as flag}
                    <span class="tag" class:bad={flag.startsWith("duplicate") || flag.includes("broken") || flag.includes("unreadable")} class:warn={flag.includes("cloud") || flag.startsWith("format-overlap") || flag === "dataset"}>{flag.replaceAll("-", " ")}</span>
                  {/each}
                  {#if entry.shared_blob}<span class="tag">shared file</span>{/if}
                </td>
                <td class="num">{entry.readable ? formatBytes(entry.bytes_on_disk) : "Can’t open"}</td>
                <td>{keeper[entry.store] ?? entry.store}{entry.served_by?.active ? ", in use" : ""}</td>
                <td><CopyText text={entry.path} label="Copy path" /></td>
              </tr>
            {:else}
              <tr><td colspan="4" class="empty-note">Nothing matches this filter.</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if rows.length > 12}<div class="pager"><button class="btn small" type="button" onclick={() => (showAll = !showAll)}>{showAll ? "Show fewer" : `Show all ${rows.length}`}</button></div>{/if}
    {/if}

    {#if held?.items.length}
      <h3 class="gap">Library</h3>
      {#if held.freshness && !held.freshness.online}
        <p class="hint">The last check for newer copies could not reach the network. {held.freshness.offline_reason ?? ""}</p>
      {/if}
      <div class="table-wrap">
        <table class="data">
          <caption class="sr-only">Books, maps and reference files</caption>
          <thead>
            <tr><th scope="col" style="width: 34%">Name</th><th scope="col" style="width: 13%">Size</th><th scope="col" style="width: 16%">State</th><th scope="col">License and location</th></tr>
          </thead>
          <tbody>
            {#each showBooks ? held.items : held.items.slice(0, 12) as item (item.id)}
              <tr>
                <td>
                  <span class="name">{item.name}</span>
                  <div class="meta">{item.kind}{#if item.snapshot}, copy from {item.snapshot}{/if}</div>
                  <CopyText text={item.id} label="Copy pack id" />
                </td>
                <td class="num">{formatBytes(item.bytes_on_disk)}{#if item.bytes_on_disk !== item.bytes}<div class="meta">of {formatBytes(item.bytes)}</div>{/if}</td>
                <td>
                  <span class="state {statusTone(shownStatus(item))}" title={item.verify?.detail || ""}>{packStatusLabel(shownStatus(item))}</span>
                  {#if item.freshness?.status === "outdated"}<div><span class="tag warn" title={item.freshness.detail}>Newer copy{item.freshness.upstream ? ` ${item.freshness.upstream}` : ""}</span></div>{/if}
                </td>
                <td>
                  {licenseName(item.license)}
                  {#each item.limits ?? licenseLimitFlags(item.license.id) as limit}<span class="tag">{limit}</span>{/each}
                  {#if item.license.review}<span class="tag warn">needs review</span>{/if}
                  {#if item.license.attribution}<div class="meta">Credit {item.license.attribution}</div>{/if}
                  <CopyText text={item.targets[0] ?? ""} label="Copy path" />
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if held.items.length > 12}<div class="pager"><button class="btn small" type="button" onclick={() => (showBooks = !showBooks)}>{showBooks ? "Show fewer" : `Show all ${held.items.length}`}</button></div>{/if}
    {/if}
  </section>
{/if}

<div class="section">
  <details class="more" id="updates">
    <summary>Newer copies and licenses</summary>
    <div class="inside">
      <p class="lede">Checking for newer copies goes online. Reading the licenses doesn’t.</p>
      <div class="row">
        <button class="btn small" type="button" onclick={checkUpdates}>Check for newer copies</button>
        <button class="btn small" type="button" onclick={checkLicenses}>Read the licenses</button>
      </div>
      {#if licenseNote}<p role="status">{licenseNote}</p>{/if}
      {#if updateNote}<p role="status">{updateNote}</p>{/if}
    </div>
  </details>
  <details class="more">
    <summary>Bring in a file you already have</summary>
    <div class="inside">
      <form class="row" onsubmit={checkFile}>
        <label class="field grow">Which file is this?<input type="text" placeholder="Path to a file" bind:value={checkPath} /></label>
        <button class="btn" type="submit">Identify it</button>
      </form>
      {#if checkNote}<p role="status">{checkNote}</p>{/if}
      <form class="row" onsubmit={adopt}>
        <label class="field grow">Copy a book or map into the armory<input type="text" placeholder="Path to a file or folder" bind:value={importPath} /></label>
        <button class="btn" type="submit">Copy it in</button>
      </form>
      {#if importNote}<p role="status">{importNote}</p>{/if}
    </div>
  </details>
</div>

<style>
  .bench { display: flex; flex-wrap: wrap; gap: 32px 38px; align-items: flex-start; }
  .bench > .case { flex: 999 1 640px; min-width: 0; }
  .chosen { flex: 1 1 300px; min-width: 0; max-width: 420px; display: flex; flex-direction: column; gap: 14px; }
  .chosen h2 { font-size: 30px; font-stretch: 86%; overflow-wrap: anywhere; }
  .chosen .lede { min-height: 66px; }
  .big-mark { width: min(250px, 70%); aspect-ratio: 1; margin: 0 auto 4px; }
  .shelves { display: grid; grid-template-columns: var(--split); gap: 20px; }
  .shelf { min-width: 0; }
  .shelf.alone { grid-column: 1 / -1; }
  .apart { margin-top: 18px; }
  .start { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 18px; }
  .start .plate { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; min-height: 250px; padding: 26px 28px; }
  .start .plate-name { font-size: 34px; }
  .start .plate-note { max-width: 40ch; font-size: 18px; }
  .start .btn { margin-top: auto; }
  .spaced { margin: 28px 0 0; }
  .filter { margin: 18px 0 12px; }
  .filter input { flex: 0 1 300px; }
  .stores { margin-top: 14px; }
  .gap { margin: 34px 0 6px; }
  @media (max-width: 800px) {
    .shelves { grid-template-columns: minmax(0, 1fr); }
    .chosen { max-width: none; }
  }
</style>
