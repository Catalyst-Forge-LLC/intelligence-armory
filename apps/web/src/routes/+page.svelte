<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { view } from "$lib/mode.svelte";

  onMount(() => {
    void goto(`${view.mode === "advanced" ? "/inventory" : "/ask"}${location.search}`, { replaceState: true });
  });
</script>
