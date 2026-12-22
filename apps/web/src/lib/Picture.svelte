<script lang="ts">
  import { engravingPath, type Engraving } from "$lib/engravings";

  let { kind, size = "88px" }: { kind: Engraving; size?: string } = $props();
  let d = $derived(engravingPath(kind));
</script>

<svg class="ia-picture" viewBox="-104 -104 208 208" style:width={size} style:height={size} aria-hidden="true">
  <path class="light" {d} transform="translate(1.4 2)" />
  <path class="cut" {d} />
</svg>

<style>
  .ia-picture { display: block; flex: none; }
  path { fill: none; stroke-width: 1.8; stroke-linejoin: round; stroke-linecap: round; }
  .light { stroke: #fff; stroke-opacity: 0.8; }
  .cut { stroke: #2b5078; }
</style>
