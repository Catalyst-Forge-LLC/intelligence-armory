<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { formatShort } from "$lib/format";
  import type { Map as MlMap, Marker as MlMarker } from "maplibre-gl";
  import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
  import { offlineBasemapStyle, pmtilesSourceUrl, type MapFlavor } from "$lib/map-style";
  import "maplibre-gl/dist/maplibre-gl.css";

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
  let flavor = $state<MapFlavor>("light");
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
    const body = await api<{ regions: typeof savedRegions }>("/api/maps/regions");
    savedRegions = body.regions;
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
      searchNote = body.detail ?? (body.results.length ? "" : "No place with that name.");
    } catch (err) {
      searchNote = err instanceof Error ? err.message : String(err);
    }
  }

  async function go(hit: Hit): Promise<void> {
    if (!map) return;
    const maplibregl = await import("maplibre-gl");
    marker?.remove();
    marker = new maplibregl.Marker({ color: "#17406d" }).setLngLat([hit.lon, hit.lat]).addTo(map);
    map.flyTo({ center: [hit.lon, hit.lat], zoom: 14 });
  }

  async function showExtract(): Promise<void> {
    extractNote = "";
    try {
      const body = await api<{ argv: string[]; target: string }>("/api/maps/extract", { method: "POST", body: JSON.stringify({ id: extractId }) });
      extractNote = body.argv.join(" ");
    } catch (err) {
      extractNote = err instanceof Error ? err.message : String(err);
    }
  }

  let headline = $derived.by(() => {
    if (!loaded) return "Unfolding the map";
    return present.length ? "Find your way with the network off" : "No map packed yet";
  });
</script>

<div class="head">
  <h1>{headline}</h1>
  {#if present.length}
    <div class="actions">
      <div class="choices slim" role="group" aria-label="Map colors">
        <button type="button" class:on={flavor === "light"} aria-pressed={flavor === "light"} onclick={() => void setFlavor("light")}>Day</button>
        <button type="button" class:on={flavor === "dark"} aria-pressed={flavor === "dark"} onclick={() => void setFlavor("dark")}>Night</button>
      </div>
    </div>
  {/if}
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}

<section class="foam case" aria-label="Map">
  <div class="stage" class:blank={loaded && present.length === 0}>
    <div class="canvas" bind:this={canvas}></div>
    {#if loaded && present.length === 0}
      <div class="nothing">
        <b class="plate-name">Pack a map</b>
        <span class="plate-note">Every library size includes a map of the world. From Practical up, it also has street maps for the places you save below.</span>
        <a class="btn primary" href="/planner">Open Planner</a>
      </div>
    {:else}
      <form class="finder" onsubmit={search}>
        <input type="search" placeholder="Place or address" bind:value={query} aria-label="Find a place" />
        <button class="btn primary" type="submit">Find</button>
      </form>
      {#if hits.length || searchNote}
        <ul class="hits">
          {#each hits as hit}
            <li><button type="button" onclick={() => void go(hit)}><b>{hit.display || hit.name}</b><span>{hit.kind}</span></button></li>
          {/each}
          {#if searchNote}<li class="note" role="status">{searchNote}</li>{/if}
        </ul>
      {/if}
    {/if}
    <p class="credit">© OpenStreetMap contributors, ODbL</p>
  </div>
  {#if present.length > 1}
    <div class="chips which">
      {#each present as archive (archive.id)}
        <button class="chip" class:on={archive.id === chosen?.id} aria-pressed={archive.id === chosen?.id} type="button" onclick={() => void pickArchive(archive.id)}>{archive.name}, {formatShort(archive.bytes)}</button>
      {/each}
    </div>
  {/if}
</section>

<div class="columns section">
  <section>
    <h2>Places you want street maps for</h2>
    {#if savedRegions.length === 0}
      <p class="lede">No home region yet. Add home, and anywhere you travel.</p>
    {:else}
      <ul class="lines saved">
        {#each savedRegions as region (region.id)}
          <li>
            <span><b class="name">{region.name}</b> <span class="quiet">{region.tiles.bytes_estimated ? "about " : ""}{formatShort(region.tiles.bytes)}</span></span>
            <button class="btn small" type="button" disabled={regionBusy === region.id} onclick={() => void removeRegion(region.id)}>Remove</button>
          </li>
        {/each}
      </ul>
    {/if}
    <form class="row add" onsubmit={searchRegions}>
      <label class="field grow">Country, state or city<input type="search" placeholder="France, Ohio, Luxembourg" bind:value={regionQuery} /></label>
      <button class="btn" type="submit">Find</button>
    </form>
    {#if regionHits.length}
      <ul class="lines">
        {#each regionHits as hit (hit.id)}
          <li><span><b class="name">{hit.name}</b> <span class="quiet">{hit.id}</span></span><button class="btn small" type="button" aria-label="Add {hit.name}" disabled={regionBusy === hit.id} onclick={() => void addRegion(hit.id)}>{regionBusy === hit.id ? "Adding…" : "Add"}</button></li>
        {/each}
      </ul>
    {/if}
    {#if regionNote}<p class="hint add">{regionNote}</p>{/if}
    <p class="hint add">Adding a place puts it on your plan. It downloads when you start the queue.</p>
  </section>
  <section>
    <h2>Searching for places</h2>
    {#if overview?.index.present}
      <p class="lede">You can look up {overview.index.rows?.toLocaleString() ?? "the packed"} place names offline.</p>
    {:else}
      <p class="lede">Place names aren’t set up yet. Once the place names are packed, run <code>ia maps index</code>.</p>
    {/if}
  </section>
</div>

<details class="more">
  <summary>Cut one map out of the planet file</summary>
  <div class="inside">
    <p class="lede">This fetches only the zoom levels you need, and leaves the rest of the planet. The app shows the command, and you run it.</p>
    <form class="row" onsubmit={(event) => { event.preventDefault(); void showExtract(); }}>
      <label class="field grow">Map<input type="text" bind:value={extractId} /></label>
      <button class="btn" type="submit">Show the command</button>
    </form>
    {#if extractNote}<pre class="log">{extractNote}</pre><CopyText text={extractNote} display="Command" label="Copy the command" />{/if}
  </div>
</details>

<style>
  .stage { position: relative; height: clamp(420px, 62vh, 720px); overflow: hidden; border-radius: 9px; background: #dfe6ea; box-shadow: 0 0 0 5px #0a0d10; }
  .stage.blank { height: 330px; background: var(--yellow); box-shadow: var(--well); }
  .canvas { position: absolute; inset: 0; }
  .blank .canvas { visibility: hidden; }
  .nothing { position: relative; z-index: 1; display: flex; flex-direction: column; align-items: flex-start; gap: 12px; height: 100%; padding: 32px 34px; color: var(--ink); }
  .nothing .plate-name { font-size: 36px; }
  .nothing .plate-note { max-width: 46ch; font-size: 18px; }
  .nothing .btn { margin-top: auto; }
  .finder { position: absolute; z-index: 2; top: 16px; left: 16px; display: flex; gap: 8px; width: min(440px, calc(100% - 78px)); }
  .finder input { flex: 1; min-width: 0; background: #fff; }
  .hits { position: absolute; z-index: 2; top: 72px; left: 16px; width: min(440px, calc(100% - 32px)); max-height: 320px; margin: 0; padding: 6px; overflow: auto; list-style: none; border-radius: 8px; background: #fff; color: var(--ink); box-shadow: 0 8px 24px rgba(16, 32, 46, 0.35); }
  .hits button { width: 100%; padding: 10px 12px; border: 0; border-radius: 6px; background: none; text-align: left; }
  .hits button:hover { background: #dfe8ef; }
  .hits b, .hits span { display: block; }
  .hits span { color: var(--faint); }
  .note { padding: 10px 12px; }
  .credit { position: absolute; z-index: 2; right: 0; bottom: 0; padding: 4px 10px; background: rgba(255, 255, 255, 0.88); color: var(--ink); font-size: 14px; }
  .blank .credit { display: none; }
  .which { margin: 18px 5px 0; }
  .add { margin-top: 14px; }
  .saved { margin-top: 10px; }
  .lede { margin-top: 6px; }
</style>
