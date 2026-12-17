<script lang="ts">
  import "../app.css";
  import { page } from "$app/stores";
  import { Archive, Cpu, Download, Map, SlidersHorizontal } from "@lucide/svelte";
  let { children } = $props();
  const links = [
    { href: "/", label: "Inventory", icon: Archive },
    { href: "/planner", label: "Planner", icon: SlidersHorizontal },
    { href: "/queue", label: "Queue", icon: Download },
    { href: "/runtimes", label: "Programs", icon: Cpu },
    { href: "/maps", label: "Maps", icon: Map },
  ];
  function active(href: string, pathname: string): boolean {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(`${href}/`);
  }
</script>

<div class="app">
  <aside class="rail">
    <a class="mark" href="/">
      <img class="mark-icon" src="/logo.png?v=428bbdb2" alt="" width="48" height="48" />
      <div class="mark-name">
        <strong>Intelligence</strong>
        <span>Armory</span>
      </div>
    </a>
    <nav>
      {#each links as link}
        {@const Icon = link.icon}
        <a href={link.href} class:active={active(link.href, $page.url.pathname)}>
          <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
          {link.label}
        </a>
      {/each}
    </nav>
    <p class="foot">Files on your drive. They work with the network off. A download starts only when you ask.</p>
  </aside>
  <main class="main">
    {@render children()}
  </main>
</div>
