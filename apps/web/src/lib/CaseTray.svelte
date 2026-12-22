<script lang="ts">
  import Mark from "$lib/Mark.svelte";
  import { layoutCase, type CaseItem, type Tile } from "$lib/case-layout";
  import { formatShort } from "$lib/format";

  let { items, height = 520, selected = "", onpick }: { items: CaseItem[]; height?: number; selected?: string; onpick: (id: string) => void } = $props();

  let width = $state(0);
  let tiles = $derived(layoutCase(items, width, height));

  const said: Record<string, string> = { held: "here", missing: "not here yet", running: "downloading", bad: "needs replacing" };

  function fontSize(tile: Tile): number {
    if (tile.w > 170 && tile.h > 120) return 21;
    if (tile.w > 135) return 18;
    return 15;
  }

  /** Largest mark that stays clear of the name and size, or 0 when there is no room. */
  function markSize(tile: Tile): number {
    if (tile.state === "missing" || tile.state === "running") return 0;
    const font = fontSize(tile);
    const lines = Math.ceil((tile.name.length * font * 0.52) / Math.max(40, tile.w - 40));
    const text = 26 + lines * font * 1.15;
    const under = Math.min(tile.w * 0.62, tile.h - text - 36);
    const beside = Math.min(tile.w - 120, tile.h - text - 12);
    const size = Math.min(150, Math.max(under, beside));
    return size >= 30 ? Math.round(size) : 0;
  }
</script>

<div class="tray" style:height="{height}px" bind:clientWidth={width}>
  {#each tiles as tile (tile.id)}
    {@const mark = markSize(tile)}
    <button
      type="button"
      class="slot {tile.state}"
      class:on={selected === tile.id}
      class:notch={(tile.state === "held" || tile.state === "bad") && tile.w > 90 && tile.h > 90}
      aria-pressed={selected === tile.id}
      aria-label="{tile.name}, {formatShort(tile.bytes)}, {said[tile.state]}"
      title={tile.name}
      style:left="{tile.x}px"
      style:top="{tile.y}px"
      style:width="{tile.w}px"
      style:height="{tile.h}px"
      onclick={() => onpick(tile.id)}
    >
      <span class="pit">
        <span class="plate" style:font-size="{fontSize(tile)}px">
          {#if tile.state === "running" && tile.percent != null}<span class="fill" style:width="{tile.percent}%"></span>{/if}
          {#if mark}<span class="at"><Mark seed={tile.id} size="{mark}px" bad={tile.state === "bad"} /></span>{/if}
          <b style:-webkit-line-clamp={tile.h < 112 ? 2 : tile.h < 150 ? 3 : 6}>{tile.name}</b>
          <small>{formatShort(tile.bytes)}</small>
        </span>
      </span>
    </button>
  {/each}
</div>

<style>
  .tray { position: relative; }
  .slot { position: absolute; padding: 5px; border: 0; background: none; text-align: left; color: var(--ink); }
  .pit { display: block; position: relative; padding: 0; width: 100%; height: 100%; border-radius: 9px; background: #0a0d10; box-shadow: var(--pit); }
  .notch .pit::before {
    content: "";
    position: absolute;
    left: 50%;
    bottom: -5px;
    width: 44px;
    height: 22px;
    margin-left: -22px;
    border-radius: 0 0 22px 22px;
    background: var(--yellow);
    box-shadow: inset 0 -2px 3px rgba(0, 0, 0, 0.35);
  }
  .plate {
    position: absolute;
    inset: 4px;
    height: auto;
    padding: 10px 11px;
    overflow: hidden;
    border-radius: 6px;
    background: var(--steel);
    box-shadow: var(--steel-edge);
    line-height: 1.15;
  }
  .plate b, .plate small { position: relative; display: block; }
  .plate b { display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; font-weight: 650; font-stretch: 76%; overflow-wrap: break-word; }
  .plate small { margin-top: 4px; font-size: 14px; font-stretch: 78%; }
  .at { position: absolute; right: 9px; bottom: 9px; }
  .missing .pit, .running .pit { background: var(--yellow); box-shadow: var(--well); }
  .missing .plate, .running .plate { inset: 0; padding: 13px 14px; background: transparent; box-shadow: none; }
  .fill { position: absolute; left: 4px; top: 4px; bottom: 4px; max-width: calc(100% - 8px); border-radius: 6px; background: var(--steel); box-shadow: var(--steel-edge); }
  .bad .plate { color: #7d130e; transform: rotate(-3deg); box-shadow: inset 0 0 0 3px #c22a22, 0 8px 14px #000; }
  .on .pit { box-shadow: 0 0 0 3px #fff, var(--pit); }
  .on.missing .pit, .on.running .pit { box-shadow: 0 0 0 3px #fff, var(--well); }
  .slot:hover .pit { box-shadow: 0 0 0 2px #b9c9d5, var(--pit); }
  .slot.missing:hover .pit, .slot.running:hover .pit { box-shadow: 0 0 0 2px #b9c9d5, var(--well); }
</style>
