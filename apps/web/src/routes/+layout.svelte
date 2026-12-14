<script lang="ts">
  import "../app.css";
  import { page } from "$app/stores";
  let { children } = $props();
  const links = [
    { href: "/", label: "Inventory" },
    { href: "/planner", label: "Planner" },
    { href: "/queue", label: "Queue" },
    { href: "/runtimes", label: "Runtimes" },
  ];
  function active(href: string, pathname: string): boolean {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(`${href}/`);
  }
</script>

<div class="app">
  <aside class="rail">
    <a class="mark" href="/">
      <svg class="mark-icon" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M1 3h2v9h10V3h2v11H1z" />
        <rect x="4" y="8" width="2" height="4" />
        <rect x="7" y="5" width="2" height="7" />
        <rect x="10" y="7" width="2" height="5" />
        <rect class="node" x="7" y="3" width="2" height="2" />
      </svg>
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
