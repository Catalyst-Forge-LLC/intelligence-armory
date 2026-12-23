<script lang="ts">
  import "../app.css";
  import "../../../../design/brand/ia-lockup.js";
  import { afterNavigate, goto } from "$app/navigation";
  import { page } from "$app/stores";
  import { onMount } from "svelte";
  import { release, refreshRelease } from "$lib/release.svelte";
  import { setMode, view, type Mode } from "$lib/mode.svelte";

  let { children } = $props();
  let open = $state(false);
  let query = $state("");

  interface Link {
    href: string;
    label: string;
    /** Other screens that sit under this one. */
    also?: string[];
  }

  const simple: Link[] = [
    { href: "/ask", label: "Ask" },
    { href: "/pack", label: "Pack" },
    { href: "/papers", label: "Papers" },
    { href: "/take", label: "Take it" },
  ];
  const advanced: Link[] = [
    { href: "/ask", label: "Ask" },
    { href: "/inventory", label: "Inventory" },
    { href: "/planner", label: "Planner", also: ["/queue", "/pack"] },
    { href: "/runtimes", label: "Programs" },
    { href: "/search", label: "Search" },
    { href: "/maps", label: "Maps" },
    { href: "/papers", label: "Papers" },
    { href: "/take", label: "Take it", also: ["/usb", "/bag"] },
    { href: "/connect", label: "Connect" },
  ];
  let links = $derived(view.mode === "advanced" ? advanced : simple);

  /** Where each Simple place leads when Advanced is switched on, and back. */
  const deeper: Record<string, string> = { "/pack": "/planner" };
  const simpler: Record<string, string> = { "/planner": "/pack", "/queue": "/pack", "/inventory": "/pack", "/runtimes": "/pack", "/search": "/ask", "/connect": "/ask", "/bag": "/take" };

  function active(link: Link, pathname: string): boolean {
    return [link.href, ...(link.also ?? [])].some((href) => pathname === href || pathname.startsWith(`${href}/`));
  }

  function choose(mode: Mode): void {
    if (mode === view.mode) return;
    setMode(mode);
    const next = (mode === "advanced" ? deeper : simpler)[$page.url.pathname];
    if (next) void goto(next);
  }

  // The installed app closes itself once no window has been open for a while. This says one still is.
  onMount(() => {
    void refreshRelease();
    // Left open for days, the app still hears about it.
    const daily = setInterval(() => void refreshRelease(), 6 * 60 * 60_000);
    const timer = setInterval(() => void fetch("/api/health").catch(() => undefined), 60_000);
    return () => {
      clearInterval(timer);
      clearInterval(daily);
    };
  });

  function find(event: SubmitEvent): void {
    event.preventDefault();
    const q = query.trim();
    query = "";
    void goto(q ? `/search?q=${encodeURIComponent(q)}` : "/search");
  }

  afterNavigate(() => {
    open = false;
  });

  let here = $derived(links.find((link) => active(link, $page.url.pathname))?.label);
</script>

<svelte:head><title>{here ? `${here}, Intelligence Armory` : "Intelligence Armory"}</title></svelte:head>

<div class="app">
  <header class="top">
    <a class="brand" href="/" aria-label="Intelligence Armory"><ia-lockup></ia-lockup></a>
    <button class="btn small menu-btn" type="button" aria-expanded={open} aria-controls="menu" onclick={() => (open = !open)}>Menu</button>
    <div class="menu" id="menu" class:open>
      <nav aria-label="Primary">
        {#each links as link}
          <a href={link.href} class:active={active(link, $page.url.pathname)} aria-current={active(link, $page.url.pathname) ? "page" : undefined}>{link.label}</a>
        {/each}
      </nav>
      <div class="right">
      {#if view.mode === "advanced" && $page.url.pathname !== "/search"}
        <form class="find" role="search" onsubmit={find}>
          <input type="search" aria-label="Search the books" placeholder="Search the books" bind:value={query} />
        </form>
      {/if}
        <div class="choices slim mode" role="group" aria-label="How much to show">
          {#each [["simple", "Simple"], ["advanced", "Advanced"]] as const as [id, label]}
            <button type="button" class:on={view.mode === id} aria-pressed={view.mode === id} onclick={() => choose(id)}>{label}</button>
          {/each}
        </div>
      </div>
    </div>
  </header>
  {#if $page.url.searchParams.get("unplugged")}
    <p class="banner">Your armory at {$page.url.searchParams.get("unplugged")} isn’t plugged in, so this is the one on this computer. Plug the drive in and open the app again to use it.</p>
  {/if}
  {#if release.now?.show}
    <p class="banner newer"><span><b>Version {release.now.latest} is ready.</b> Installing it keeps everything you’ve packed.</span><a class="btn small" href={release.now.url} target="_blank" rel="noreferrer">Get it</a><button class="btn small" type="button" onclick={() => void refreshRelease({ dismiss: release.now?.latest ?? "" })}>Not now</button></p>
  {/if}
  <main>
    {@render children()}
  </main>
</div>

<style>
  .newer { margin-top: 14px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .newer span { flex: 1 1 300px; }
  .right { display: flex; flex: 0 1 auto; align-items: center; gap: 10px 14px; margin-left: auto; }
  .mode { flex: none; }
  .mode button { flex: 1 0 auto; min-height: 38px; padding: 4px 14px; }
  .find { flex: 0 1 180px; min-width: 110px; }
  @media (max-width: 1000px) { .right { flex-wrap: wrap; margin-top: 10px; } .find { flex: 1 1 200px; margin: 0; } }
</style>
