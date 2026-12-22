<script lang="ts">
  import Picture from "$lib/Picture.svelte";
  import { formatShort } from "$lib/format";
  import { shortName } from "$lib/purpose";

  interface Row {
    id: string;
    name: string;
    bytes: number;
  }
  let { models, packs, free, onremove }: { models: Row[]; packs: Row[]; free: number; onremove?: (row: Row, kind: "model" | "pack") => void } = $props();

  function isMap(row: Row): boolean {
    return row.id.includes("region-") || row.id.startsWith("pmtiles:") || row.id.includes("osmnames");
  }
  let rows = $derived([
    ...models.map((row) => ({ row, kind: "model" as const, art: "models" as const })),
    ...packs.map((row) => ({ row, kind: "pack" as const, art: isMap(row) ? ("maps" as const) : ("library" as const) })),
  ]);
</script>

<section class="foam case" aria-label="What’s inside">
  <div class="plates">
    {#each rows as item (item.kind + item.row.id)}
      <div class="pit">
        <div class="plate carry">
          <div class="art"><Picture kind={item.art} size="84px" /></div>
          <b class="plate-name" title={item.row.name}>{shortName(item.row.name)}</b>
          <div class="foot">
            <span class="plate-size">{formatShort(item.row.bytes)}</span>
            {#if onremove}<button class="btn small" type="button" aria-label="Take out {item.row.name}" onclick={() => onremove(item.row, item.kind)}>Take out</button>{/if}
          </div>
        </div>
      </div>
    {/each}
    {#if free > 0}
      <div class="pit empty"><div class="plate carry"><b class="plate-name">Room left</b><div class="foot"><span class="plate-size">{formatShort(free)}</span></div></div></div>
    {/if}
  </div>
</section>

<style>
  .carry { display: flex; flex-direction: column; justify-content: space-between; gap: 16px; min-height: 144px; }
  .carry .plate-name { position: relative; max-width: calc(100% - 70px); }
  .art { position: absolute; right: 10px; top: 8px; }
  .foot { position: relative; display: flex; align-items: center; justify-content: space-between; min-height: 40px; }
</style>
