<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import { formatBytes } from "$lib/format";
  import type { Map as MlMap, Marker as MlMarker } from "maplibre-gl";
  import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
  import { offlineBasemapStyle, pmtilesSourceUrl, type MapFlavor } from "$lib/map-style";
  import "maplibre-gl/dist/maplibre-gl.css";
  import { Inbox, Map, Search } from "@lucide/svelte";

  interface Archive {
    id: string;
    name: string;
    bytes: number;
    present: boolean;
    tier: string | null;
    attribution: string;
    tile_url: string;
  }
  interface Overview {
    attribution: string;
    archives: Archive[];
    index: { path: string; present: boolean; rows: number | null };
  }
  interface Hit {
    name: string;
    display: string;
    kind: string;
    lat: number;
    lon: number;
  }

  let overview = $state<Overview | null>(null);
  let error = $state("");
  let loaded = $state(false);
  let archiveId = $state("");
  let flavor = $state<MapFlavor>("dark");
  let query = $state("");
  let hits = $state<Hit[]>([]);
  let searchNote = $state("");
  let regionQuery = $state("");
  let regionHits = $state<Array<{ id: string; name: string }>>([]);
  let savedRegions = $state<Array<{ id: string; name: string; pbf: { bytes: number }; tiles: { bytes: number; bytes_estimated: boolean } }>>([]);
  let regionNote = $state("");
  let regionBusy = $state("");
  let extractId = $state("pmtiles:protomaps-world-z8");
  let extractNote = $state("");
  let canvas = $state<HTMLDivElement | null>(null);
  let map: MlMap | null = null;
  let marker: MlMarker | null = null;

  const present = $derived(overview?.archives.filter((archive) => archive.present) ?? []);
  const chosen = $derived(overview?.archives.find((archive) => archive.id === archiveId) ?? present[0]);

  onMount(() => {
    void load();
    return () => {
      marker?.remove();
      map?.remove();
      map = null;
    };
  });

  async function load(): Promise<void> {
    error = "";
    try {
      overview = await api<Overview>("/api/maps");
      await loadRegions();
      const first = overview.archives.find((archive) => archive.present);
      if (first && !archiveId) archiveId = first.id;
      if (first) await showMap(first.id);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loaded = true;
    }
  }

  async function showMap(id: string): Promise<void> {
    if (!canvas) return;
    const maplibregl = await import("maplibre-gl");
    maplibregl.setWorkerUrl(maplibreWorkerUrl);
    const { Protocol, PMTiles } = await import("pmtiles");
    const protocol = new Protocol();
    try {
      maplibregl.addProtocol("pmtiles", protocol.tile);
    } catch {
      /* already registered on a remount */
    }
    const httpUrl = `${location.origin}/api/maps/tiles?id=${encodeURIComponent(id)}`;
    const header = await new PMTiles(httpUrl).getHeader();
    const style = offlineBasemapStyle(pmtilesSourceUrl(location.origin, id), location.origin, flavor);
    const frame = () => {
      map?.fitBounds(
        [[header.minLon, header.minLat], [header.maxLon, header.maxLat]],
        { padding: 24, maxZoom: 13, duration: 0 },
      );
    };
    if (!map) {
      map = new maplibregl.Map({
        container: canvas,
        style,
        center: [header.centerLon, header.centerLat],
        zoom: header.centerZoom || 2,
        attributionControl: false,
      });
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
      map.once("load", frame);
    } else {
      map.setStyle(style);
      map.once("style.load", frame);
    }
  }

  async function pickArchive(id: string): Promise<void> {
    archiveId = id;
    await showMap(id);
  }

  async function setFlavor(next: MapFlavor): Promise<void> {
    flavor = next;
    if (chosen?.present) await showMap(chosen.id);
  }

  async function loadRegions(): Promise<void> {
    const body = await api<{ regions: typeof savedRegions; suggestion: string | null }>("/api/maps/regions");
    savedRegions = body.regions;
    if (!regionQuery) regionNote = body.suggestion ?? "";
  }

  async function searchRegions(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    regionNote = "";
    const q = regionQuery.trim();
    if (!q) {
      regionHits = [];
      return;
    }
    const body = await api<{ regions: Array<{ id: string; name: string }> }>(`/api/maps/regions/search?q=${encodeURIComponent(q)}`);
    regionHits = body.regions;
    if (body.regions.length === 0) regionNote = "No region with that name.";
  }

  async function addRegion(id: string): Promise<void> {
    regionBusy = id;
    error = "";
    try {
      await api("/api/maps/regions/add", { method: "POST", body: JSON.stringify({ id }) });
      regionHits = regionHits.filter((hit) => hit.id !== id);
      await loadRegions();
      overview = await api<Overview>("/api/maps");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      regionBusy = "";
    }
  }

  async function removeRegion(id: string): Promise<void> {
    regionBusy = id;
    error = "";
    try {
      await api("/api/maps/regions/remove", { method: "POST", body: JSON.stringify({ id }) });
      await loadRegions();
      overview = await api<Overview>("/api/maps");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      regionBusy = "";
    }
  }

  async function search(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    searchNote = "";
    hits = [];
    const q = query.trim();
    if (!q) return;
    try {
      const body = await api<{ results: Hit[]; detail?: string }>(`/api/maps/search?q=${encodeURIComponent(q)}&limit=8`);
      hits = body.results;
      searchNote = body.detail ?? (body.results.length ? "" : "No matches");
    } catch (err) {
      searchNote = err instanceof Error ? err.message : String(err);
    }
  }

  async function go(hit: Hit): Promise<void> {
    if (!map) return;
    const maplibregl = await import("maplibre-gl");
    marker?.remove();
    marker = new maplibregl.Marker({ color: "#e0b987" }).setLngLat([hit.lon, hit.lat]).addTo(map);
    map.flyTo({ center: [hit.lon, hit.lat], zoom: 14 });
  }
</script>

<section class="maps">
  <header class="page-head">
    <div>
      <h1><Map size={22} strokeWidth={1.75} aria-hidden="true" /> Maps</h1>
      <p class="lede">Maps on this computer. Find a street when no tile service answers.</p>
      <p class="hint">Tiles, fonts, and icons stay on this machine. © OpenStreetMap contributors, ODbL.</p>
    </div>
    <div class="page-actions">
      <button class="chip" class:on={flavor === "dark"} type="button" onclick={() => void setFlavor("dark")}>Dark</button>
      <button class="chip" class:on={flavor === "light"} type="button" onclick={() => void setFlavor("light")}>Light</button>
    </div>
  </header>

  {#if error}
    <p class="banner bad">{error}</p>
  {/if}

  <div class="stage">
    <div class="canvas" bind:this={canvas}></div>
    <form class="finder" onsubmit={search}>
      <input type="search" placeholder="Place or address" bind:value={query} aria-label="Search places" />
      <button class="btn primary" type="submit"><Search size={16} strokeWidth={1.75} aria-hidden="true" /> Search</button>
    </form>
    {#if hits.length || searchNote}
      <ul class="hits">
        {#each hits as hit}
          <li>
            <button type="button" onclick={() => void go(hit)}>
              <strong>{hit.display || hit.name}</strong>
              <span>{hit.kind} · {hit.lat.toFixed(4)}, {hit.lon.toFixed(4)}</span>
            </button>
          </li>
        {/each}
        {#if searchNote}<li class="note">{searchNote}</li>{/if}
      </ul>
    {/if}
    {#if loaded && present.length === 0}
      <div class="empty">
        <p><Inbox size={18} strokeWidth={1.75} aria-hidden="true" /> No map file yet. Queue the world map, then start the download.</p>
        <p><code>ia maps extract pmtiles:protomaps-world-z8</code></p>
        <p>Or run that command if <code>pmtiles</code> is installed. It fetches the zoom levels you need, not the whole planet.</p>
      </div>
    {/if}
    <p class="credit">© OpenStreetMap contributors · ODbL</p>
  </div>

  <section class="regions">
    <h2 class="group-label">Home regions</h2>
    {#if savedRegions.length === 0}
      <p class="lede">No home region yet. Search for home, or a place you travel, and add it.</p>
      <p class="hint">From Practical up, the plan includes that street map. Adding a region does not download it.</p>
    {/if}
    <form class="controls" onsubmit={searchRegions}>
      <label class="field grow">
        Region
        <input type="search" placeholder="France, Ohio, europe/luxembourg" bind:value={regionQuery} aria-label="Search regions" />
      </label>
      <button class="btn" type="submit">Search</button>
    </form>
    {#if regionHits.length}
      <ul class="region-list">
        {#each regionHits as hit}
          <li>
            <span><strong>{hit.name}</strong> <code>{hit.id}</code></span>
            <button class="btn" type="button" disabled={regionBusy === hit.id} onclick={() => void addRegion(hit.id)}>Add</button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if savedRegions.length}
      <ul class="region-list">
        {#each savedRegions as region}
          <li>
            <span>
              <strong>{region.name}</strong> <code>{region.id}</code>
              · source {formatBytes(region.pbf.bytes)} · map {formatBytes(region.tiles.bytes)}{region.tiles.bytes_estimated ? " estimated" : ""}
            </span>
            <button class="btn" type="button" disabled={regionBusy === region.id} onclick={() => void removeRegion(region.id)}>Remove</button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if regionNote}<p class="index">{regionNote}</p>{/if}
  </section>

  {#if overview}
    <div class="controls">
      {#each overview.archives as archive}
        <button
          class="chip"
          class:on={archive.id === chosen?.id}
          type="button"
          disabled={!archive.present}
          onclick={() => void pickArchive(archive.id)}
        >
          {archive.tier ?? "file"} · {archive.name} · {archive.present ? formatBytes(archive.bytes) : "not downloaded"}
        </button>
      {/each}
    </div>
    <p class="index">
      {#if overview.index.present}
        Place index: {overview.index.rows ?? "?"} rows in {overview.index.path}
      {:else}
        Place names are not indexed yet. Run <code>ia maps index</code> after the place-name pack is on disk.
      {/if}
    </p>
  {/if}

  <section class="panel">
    <h2>Extract a map</h2>
    <p>An extract fetches the zoom levels you need from the pinned planet build. It does not download the whole planet.</p>
    <label class="field">Pack
      <input type="text" bind:value={extractId} />
    </label>
    <button class="btn" type="button" onclick={async () => {
      extractNote = "";
      try {
        const body = await api<{ argv: string[]; target: string }>("/api/maps/extract", { method: "POST", body: JSON.stringify({ id: extractId }) });
        extractNote = `${body.target}\n${body.argv.join(" ")}`;
      } catch (err) {
        extractNote = err instanceof Error ? err.message : String(err);
      }
    }}>Show the extract command</button>
    {#if extractNote}<pre class="log">{extractNote}</pre>{/if}
  </section>
</section>

<style>
  .maps { display: flex; flex-direction: column; min-height: calc(100vh - 92px); }
  .stage {
    position: relative;
    flex: 1;
    min-height: 480px;
    border: 1px solid var(--line);
    border-radius: 16px;
    overflow: hidden;
    background: #141816;
  }
  .canvas { position: absolute; inset: 0; }
  .finder {
    position: absolute;
    z-index: 2;
    top: 14px;
    left: 14px;
    display: flex;
    gap: 8px;
    width: min(440px, calc(100% - 28px));
  }
  .finder input { flex: 1; background: rgba(13, 12, 10, 0.92); }
  .hits {
    position: absolute;
    z-index: 2;
    top: 58px;
    left: 14px;
    width: min(440px, calc(100% - 28px));
    margin: 0;
    padding: 6px;
    list-style: none;
    background: rgba(13, 12, 10, 0.94);
    border: 1px solid var(--line);
    border-radius: 12px;
    max-height: 280px;
    overflow: auto;
  }
  .hits button {
    width: 100%;
    text-align: left;
    background: transparent;
    border: 0;
    padding: 8px;
    border-radius: 8px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .hits button:hover { background: rgba(224, 177, 90, 0.1); }
  .hits span, .hits .note, .index { color: var(--muted); font-size: 12px; }
  .hits .note { padding: 8px; }
  .empty {
    position: absolute;
    inset: 0;
    z-index: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    gap: 8px;
    text-align: center;
    padding: 24px;
    background: rgba(13, 12, 10, 0.72);
  }
  .empty code, .index code { font-family: var(--mono); color: var(--brass); }
  .credit {
    position: absolute;
    z-index: 2;
    right: 10px;
    bottom: 8px;
    margin: 0;
    font-size: 12px;
    color: var(--text);
    background: rgba(13, 12, 10, 0.82);
    border-radius: 999px;
    padding: 4px 10px;
  }
  .index { margin: 10px 0 0; }
  .regions { margin-top: 16px; }
  .region-list { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .region-list li { display: flex; justify-content: space-between; gap: 12px; align-items: center; }
  .region-list code { color: var(--muted); font-size: 12px; }
</style>
