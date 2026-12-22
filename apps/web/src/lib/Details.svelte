<script lang="ts">
  import { goto } from "$app/navigation";
  import { setMode, view } from "$lib/mode.svelte";

  /** The way from a Simple screen to the Advanced one behind it. */
  let { href, label }: { href: string; label: string } = $props();

  function open(event: MouseEvent): void {
    event.preventDefault();
    setMode("advanced");
    void goto(href);
  }
</script>

{#if view.mode === "simple"}<p class="details"><a {href} onclick={open}>{label}</a></p>{/if}

<style>
  .details { margin-top: 28px; color: var(--faint); }
</style>
