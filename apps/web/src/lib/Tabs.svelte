<script lang="ts">
  import { page } from "$app/stores";

  let { label, tabs }: { label: string; tabs: Array<{ href: string; label: string }> } = $props();
</script>

<nav class="choices slim tabs" aria-label={label}>
  {#each tabs as tab}
    <a href={tab.href} class:on={$page.url.pathname === tab.href} aria-current={$page.url.pathname === tab.href ? "page" : undefined}>{tab.label}</a>
  {/each}
</nav>

<style>
  .tabs { width: fit-content; max-width: 100%; margin: 6px 0 20px; }
  a { min-height: 40px; display: flex; align-items: center; justify-content: center; padding: 6px 18px; border-radius: 5px; color: var(--ink); font-weight: 600; text-decoration: none; }
  a:hover:not(.on) { background: rgba(255, 255, 255, 0.35); }
  a.on { background: var(--blue); color: #fff; }
</style>
