<script lang="ts">
  import "../app.css";
  import { page } from "$app/stores";
  let { children } = $props();
  const links = [
    { href: "/", label: "Inventory" },
    { href: "/planner", label: "Planner" },
    { href: "/queue", label: "Queue" },
    { href: "/runtimes", label: "Runtimes" },
    { href: "/maps", label: "Maps" },
  ];
  function active(href: string, pathname: string): boolean {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(`${href}/`);
  }
</script>

<div class="app">
  <aside class="rail">
    <a class="mark" href="/">
      <img class="mark-icon" src="/logo.png" alt="" width="48" height="48" />
      <div class="mark-name">
        <strong>Intelligence</strong>
        <span>Armory</span>
      </div>
    </a>
    <nav>
      {#each links as link}
        <a href={link.href} class:active={active(link.href, $page.url.pathname)}>{link.label}</a>
      {/each}
    </nav>
    <p class="foot">Plain files on disk. Offline unless you ask it to download. Nothing here deletes a model.</p>
  </aside>
  <main class="main">
    {@render children()}
  </main>
</div>
