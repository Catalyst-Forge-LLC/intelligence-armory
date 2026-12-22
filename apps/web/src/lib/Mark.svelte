<script lang="ts">
  import { markPath } from "$lib/mark";

  let { seed, size, fine = false, bad = false, empty = false }: { seed: string; size: string; fine?: boolean; bad?: boolean; empty?: boolean } = $props();
  let path = $derived(markPath(seed, fine));
</script>

<svg class="ia-mark" class:fine class:bad class:empty viewBox="-124 -124 248 248" style:width={size} style:height={size} aria-hidden="true">
  {#if !fine}
    <g class="light" transform="translate(1.6 2.2)"><path d={path.lines} /><path d={path.rim} /></g>
  {/if}
  <g class="cut">{#if !empty}<path d={path.lines} />{/if}<path class="rim" d={path.rim} /></g>
</svg>

<style>
  .ia-mark { display: block; flex: none; }
  g { fill: none; stroke-width: 2.2; stroke-linejoin: round; }
  .light { stroke: #fff; stroke-opacity: 0.75; }
  .cut { stroke: #2b5078; }
  .fine g { stroke-width: 0.6; }
  .fine .cut { stroke: var(--blue); }
  .fine .rim { stroke-width: 2.2; }
  .bad .cut { stroke: #b3261e; }
  .empty .rim { stroke-dasharray: 7 7; }
</style>
