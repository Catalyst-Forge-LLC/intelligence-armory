<script lang="ts">
  import "../app.css";
  import "../../../../design/brand/ia-lockup.js";
  import { page } from "$app/stores";
  import { Archive, Briefcase, Cpu, Download, Map, Plug, Search, SlidersHorizontal, Usb } from "@lucide/svelte";
  let { children } = $props();
  const links = [
    { href: "/", label: "Inventory", icon: Archive },
    { href: "/planner", label: "Planner", icon: SlidersHorizontal },
    { href: "/queue", label: "Queue", icon: Download },
    { href: "/runtimes", label: "Programs", icon: Cpu },
    { href: "/maps", label: "Maps", icon: Map },
    { href: "/usb", label: "Stick", icon: Usb },
    { href: "/bag", label: "Bag", icon: Briefcase },
    { href: "/search", label: "Search", icon: Search },
    { href: "/connect", label: "Connect", icon: Plug },
  ];
  function active(href: string, pathname: string): boolean {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(`${href}/`);
  }
</script>

<div class="app">
  <aside class="rail">
    <a class="mark" href="/" aria-label="intelligence ARMORY">
      <ia-lockup layout="stack" logo="/logo.png?v=428bbdb2"></ia-lockup>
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
    <p class="foot">A local archive on this computer. The files work with the network off. A download starts only when you ask.</p>
  </aside>
  <main class="main">
    {@render children()}
  </main>
</div>
