<script lang="ts">
  import "../app.css";
  import "../../../../design/brand/ia-lockup.js";
  import { afterNavigate, goto } from "$app/navigation";
  import { page } from "$app/stores";

  let { children } = $props();
  let open = $state(false);
  let query = $state("");

  const links = [
    { href: "/", label: "Inventory" },
    { href: "/planner", label: "Planner" },
    { href: "/queue", label: "Queue" },
    { href: "/runtimes", label: "Programs" },
    { href: "/search", label: "Search" },
    { href: "/maps", label: "Maps" },
    { href: "/usb", label: "Stick" },
    { href: "/bag", label: "Bag" },
    { href: "/connect", label: "Connect" },
  ];

  function active(href: string, pathname: string): boolean {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  function find(event: SubmitEvent): void {
    event.preventDefault();
    const q = query.trim();
    query = "";
    void goto(q ? `/search?q=${encodeURIComponent(q)}` : "/search");
  }

  afterNavigate(() => {
    open = false;
  });

  let here = $derived(links.find((link) => active(link.href, $page.url.pathname))?.label);
</script>

<svelte:head><title>{here ? `${here}, Intelligence Armory` : "Intelligence Armory"}</title></svelte:head>

<div class="app">
  <header class="top">
    <a class="brand" href="/" aria-label="Intelligence Armory"><ia-lockup></ia-lockup></a>
    <button class="btn small menu-btn" type="button" aria-expanded={open} aria-controls="menu" onclick={() => (open = !open)}>Menu</button>
    <div class="menu" id="menu" class:open>
      <nav aria-label="Primary">
        {#each links as link}
          <a href={link.href} class:active={active(link.href, $page.url.pathname)} aria-current={active(link.href, $page.url.pathname) ? "page" : undefined}>{link.label}</a>
        {/each}
      </nav>
      {#if !active("/search", $page.url.pathname)}
        <form class="find" role="search" onsubmit={find}>
          <input type="search" aria-label="Search the books" placeholder="Search the books" bind:value={query} />
        </form>
      {/if}
    </div>
  </header>
  <main>
    {@render children()}
  </main>
</div>
