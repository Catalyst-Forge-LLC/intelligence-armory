<script lang="ts">
  import { onMount } from "svelte";
  import TakeTabs from "$lib/TakeTabs.svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import CarryCase from "$lib/CarryCase.svelte";
  import Picture from "$lib/Picture.svelte";
  import { formatShort } from "$lib/format";

  interface Row {
    id: string;
    name: string;
    bytes: number;
    tier?: string;
    reason: string;
  }
  interface Recipe {
    stick_bytes: number;
    ram_gb: number;
    models: Row[];
    packs: Row[];
    deferred_models: Row[];
    deferred_packs: Row[];
    totals: {
      reserved_bytes: number;
      model_bytes: number;
      pack_bytes: number;
      free_bytes: number;
    };
    image?: string;
  }
  interface Ready {
    docker: "missing" | "stopped" | "running";
    image: boolean;
    path: "native" | "docker" | "none";
    summary: string;
    missing: string[];
  }
  interface Job {
    status: "idle" | "running" | "ok" | "failed" | "cancelled";
    log: string;
    error: string | null;
  }
  interface Drive {
    device: string;
    bytes: number;
    model: string;
  }
  interface Region {
    id: string;
    name: string;
  }

  const sticks = ["16gb", "32gb", "64gb"];

  let step = $state(1);
  let stick = $state("32gb");
  let custom = $state("");
  let ram = $state("32");
  let recipe = $state<Recipe | null>(null);
  let omitModels = $state<string[]>([]);
  let omitPacks = $state<string[]>([]);
  let ready = $state<Ready | null>(null);
  let job = $state<Job | null>(null);
  let drives = $state<Drive[]>([]);
  let imagePath = $state("");
  let typed = $state("");
  let drive = $state("");
  let error = $state("");
  let wrote = $state("");
  let other = $state(false);
  let canBuild = $state(true);
  let regionQuery = $state("");
  let regionHits = $state<Region[]>([]);
  let saved = $state<Region[]>([]);
  let timer: ReturnType<typeof setInterval> | undefined;

  const chosenStick = $derived(custom.trim() || stick);
  const removed = $derived([
    ...(recipe?.deferred_models ?? []).filter((row) => row.reason === "removed from this stick").map((row) => ({ row, back: restoreModel })),
    ...(recipe?.deferred_packs ?? []).filter((row) => row.reason === "removed from this stick").map((row) => ({ row, back: restorePack })),
  ]);

  const labels = ["Size", "Place", "Contents", "This computer", "Build", "Write"];
  const headlines = [
    "Start any computer from your own stick",
    "Bring a map of somewhere",
    "What’s on the stick",
    "Can this computer build it?",
    "Build the stick’s image",
    "Put it on the stick",
  ];

  function say(err: unknown): void {
    error = err instanceof Error ? err.message : String(err);
  }

  function open(next: number): void {
    error = "";
    step = next;
    if (next >= 4) void loadReady().catch(say);
    if (next === 3 && !recipe) void plan().catch(say);
  }

  async function loadRegions(): Promise<void> {
    const body = await api<{ regions: Region[] }>("/api/maps/regions");
    saved = body.regions;
  }

  async function plan(): Promise<void> {
    error = "";
    recipe = await api<Recipe>("/api/usb/plan", {
      method: "POST",
      body: JSON.stringify({
        stick: chosenStick,
        ram,
        omitModels,
        omitPacks,
      }),
    });
  }

  onMount(() => {
    const requested = Number(new URLSearchParams(location.search).get("step") ?? "1");
    if (requested >= 1 && requested <= 6) step = requested;
    void api<{ can_build_stick: boolean }>("/api/drives").then((body) => { canBuild = body.can_build_stick; }).catch(() => undefined);
    void loadRegions().then(() => plan()).catch((err) => {
      error = err instanceof Error ? err.message : String(err);
    });
    void api<Job>("/api/usb/build").then((next) => {
      if (next.status !== "idle") job = next;
    }).catch(() => undefined);
    if (requested >= 4) void loadReady();
    return () => {
      if (timer) clearInterval(timer);
    };
  });

  async function searchRegions(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const q = regionQuery.trim();
    regionHits = q ? (await api<{ regions: Region[] }>(`/api/maps/regions/search?q=${encodeURIComponent(q)}`)).regions : [];
  }

  async function addRegion(id: string): Promise<void> {
    await api("/api/maps/regions/add", { method: "POST", body: JSON.stringify({ id }) });
    regionHits = regionHits.filter((hit) => hit.id !== id);
    await loadRegions();
    await plan();
  }

  async function dropModel(id: string): Promise<void> {
    omitModels = [...omitModels, id];
    await plan();
  }

  async function restoreModel(id: string): Promise<void> {
    omitModels = omitModels.filter((item) => item !== id);
    await plan();
  }

  async function dropPack(id: string): Promise<void> {
    omitPacks = [...omitPacks, id];
    await plan();
  }

  async function restorePack(id: string): Promise<void> {
    omitPacks = omitPacks.filter((item) => item !== id);
    await plan();
  }

  async function loadReady(): Promise<void> {
    ready = await api<Ready>("/api/usb/ready");
    const record = await api<{ image?: string; recipe?: null }>("/api/usb/plan");
    imagePath = record.image ?? "usb/ia-live.img";
    drives = (await api<{ drives: Drive[] }>("/api/usb/drives")).drives;
  }

  async function startBuild(update = false): Promise<void> {
    error = "";
    job = await api<Job>("/api/usb/build", { method: "POST", body: JSON.stringify({ update }) });
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      void api<Job>("/api/usb/build").then((next) => {
        job = next;
        if (next.status !== "running" && timer) {
          clearInterval(timer);
          timer = undefined;
        }
      });
    }, 1000);
  }

  async function cancelBuild(): Promise<void> {
    job = await api<Job>("/api/usb/build/cancel", { method: "POST", body: "{}" });
  }

  async function writeDrive(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    wrote = "";
    try {
      await api("/api/usb/write", { method: "POST", body: JSON.stringify({ device: drive, typed }) });
      wrote = `Writing to ${drive}. Leave it plugged in until its light stops.`;
      typed = "";
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<TakeTabs />

{#if !canBuild}<p class="banner">The installed app can’t build this kind of stick yet. You can plan one here, but building it takes the version you <a href="https://intelligencearmory.com/install" target="_blank" rel="noreferrer">run from the code</a>. <a href="/take">Copying to a drive</a> works from here.</p>{/if}

<div class="head"><h1>{headlines[step - 1]}</h1></div>

<nav class="choices slim steps" aria-label="Steps">
  {#each labels as label, index}
    <button type="button" class:on={step === index + 1} aria-current={step === index + 1 ? "step" : undefined} onclick={() => open(index + 1)}>{index + 1}. {label}</button>
  {/each}
</nav>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}

{#if step === 1}
  <div class="columns">
    <section class="foam case intro">
      <div class="pit"><div class="plate"><div class="art"><Picture kind="stick" size="100%" /></div></div></div>
    </section>
    <form class="form" onsubmit={(event) => { event.preventDefault(); void plan().then(() => open(2)).catch(say); }}>
      <p class="lede">A stick carries its own system, a few small models and whatever library fits. Plug it into a computer, start from it, and work from your files.</p>
      <div>
        <h2 class="ask">Size printed on the stick</h2>
        <div class="choices slim" role="group" aria-label="Size printed on the stick">
          {#each sticks as size}
            <button type="button" class:on={stick === size && !custom.trim()} aria-pressed={stick === size && !custom.trim()} onclick={() => { stick = size; custom = ""; }}>{size.replace("gb", " GB")}</button>
          {/each}
        </div>
      </div>
      <div class="row">
        <label class="field grow">Another size<input type="text" bind:value={custom} placeholder="48gb" /></label>
        <label class="field grow">Memory in the computer you’ll start, in GB<input type="text" bind:value={ram} inputmode="decimal" /></label>
      </div>
      <button class="btn primary next" type="submit">Next, choose a place</button>
    </form>
  </div>
{/if}

{#if step === 2}
  <div class="form">
    <p class="lede">Add home or somewhere you’re going, and its street map comes along if it fits. You can skip this.</p>
    {#if saved.length}
      <ul class="lines">{#each saved as region}<li><b class="name">{region.name}</b></li>{/each}</ul>
    {/if}
    <form class="row" onsubmit={(event) => void searchRegions(event).catch(say)}>
      <label class="field grow">Country, state or city<input type="text" bind:value={regionQuery} placeholder="France, Ohio, Luxembourg" /></label>
      <button class="btn" type="submit">Find</button>
    </form>
    {#if regionHits.length}
      <div class="chips">{#each regionHits as hit (hit.id)}<button class="chip" type="button" onclick={() => void addRegion(hit.id).catch(say)}>Add {hit.name}</button>{/each}</div>
    {/if}
    <button class="btn primary next" type="button" onclick={() => open(3)}>Next, see what fits</button>
  </div>
{/if}

{#if step === 3}
  {#if recipe}
    <p class="lede sum">
      {recipe.models.length} {recipe.models.length === 1 ? "model" : "models"} and {recipe.packs.length} {recipe.packs.length === 1 ? "book or map" : "books and maps"} on a {formatShort(recipe.stick_bytes)} stick. {formatShort(recipe.totals.reserved_bytes)} is set aside for the system that starts the computer.
    </p>
    <CarryCase models={recipe.models} packs={recipe.packs} free={recipe.totals.free_bytes} onremove={(row, kind) => void (kind === "model" ? dropModel(row.id) : dropPack(row.id)).catch(say)} />
    {#if removed.length}
      <h2 class="ask back">Taken out</h2>
      <div class="chips">{#each removed as item (item.row.id)}<button class="chip" type="button" onclick={() => void item.back(item.row.id).catch(say)}>Put back {item.row.name}</button>{/each}</div>
    {/if}
    <button class="btn primary next" type="button" onclick={() => open(4)}>Next, check this computer</button>
  {:else}
    <p class="empty-note">Working out what fits…</p>
  {/if}
{/if}

{#if step === 4}
  <div class="form">
    {#if ready}
      <p class="banner" class:good={ready.path !== "none"}>{ready.summary}</p>
      <p class="lede">{ready.path === "native" ? "This computer can build the image itself." : ready.path === "docker" ? "Docker will build the image here." : "Install Docker, start it, then come back to this step."}</p>
    {:else}
      <p class="lede">Checking for the tools that build an image…</p>
    {/if}
    <details class="more">
      <summary>Other ways to build it</summary>
      <p class="lede inside">On Linux with the build tools installed, Build runs right here. In WSL, copy the repository into the Linux home folder and run pnpm install there. A copy on a Windows drive won’t work in WSL.</p>
    </details>
    <div class="row">
      <button class="btn primary next" type="button" onclick={() => open(5)}>Next, build it</button>
      <button class="btn next" type="button" onclick={() => void loadReady().catch(say)}>Check again</button>
    </div>
  </div>
{/if}

{#if step === 5}
  <div class="form">
    <p class="lede">This makes one large file. It doesn’t touch your stick yet.</p>
    <div class="row">
      <button class="btn yellow" type="button" disabled={job?.status === "running"} onclick={() => void startBuild(false).catch(say)}>{job?.status === "running" ? "Building…" : "Build the image"}</button>
      <button class="btn" type="button" disabled={job?.status === "running"} onclick={() => void startBuild(true).catch(say)}>Update an existing image</button>
      {#if job?.status === "running"}<button class="btn" type="button" onclick={() => void cancelBuild().catch(say)}>Cancel</button>{/if}
    </div>
    {#if job}
      <p class="banner" class:good={job.status === "ok"} class:bad={job.status === "failed"} role="status">
        {job.status === "ok" ? "The image is ready." : job.status === "failed" ? (job.error ?? "The build stopped.") : job.status === "cancelled" ? "Cancelled." : "Building. This can take a while."}
        {#if job.status === "failed"}The log names what’s missing. Queue those files or start Docker, then build again.{/if}
      </p>
      <pre class="log">{job.log || "Waiting for the first line."}</pre>
    {/if}
    <button class="btn primary next" type="button" onclick={() => open(6)}>Next, write it</button>
  </div>
{/if}

{#if step === 6}
  <div class="columns">
    <section>
      <h2>Use a writing app</h2>
      <p class="lede">balenaEtcher is the easiest. Rufus works too, in DD Image mode. Choose this file:</p>
      <div class="file"><CopyText text={imagePath || "usb/ia-live.img"} label="Copy the image’s location" prominent /></div>
    </section>
    <section>
      <h2>Or write it from here</h2>
      {#if drives.length === 0}
        <p class="lede">No stick found. Plug it in, then <button class="link" type="button" onclick={() => void loadReady().catch(say)}>look again</button>.</p>
      {:else}
        <p class="lede"><strong>Everything on the stick will be erased.</strong> Check the name and size before you type it.</p>
        <form class="form write" onsubmit={writeDrive}>
          <label class="field">Stick
            <select bind:value={drive}>
              <option value="">Choose one</option>
              {#each drives as item}<option value={item.device}>{item.device} {item.model} {formatShort(item.bytes)}</option>{/each}
            </select>
          </label>
          <label class="field">Type WRITE and its name to confirm<input type="text" bind:value={typed} placeholder={drive ? `WRITE ${drive}` : "WRITE /dev/sdb"} autocomplete="off" /></label>
          <button class="btn danger" type="submit" disabled={!drive || !typed.trim()}>Erase and write this stick</button>
        </form>
        {#if wrote}<p class="banner good" role="status">{wrote}</p>{/if}
      {/if}
    </section>
  </div>
{/if}

<details class="more">
  <summary>Good to know</summary>
  <div class="inside">
    <p class="lede">The stick runs Debian. Its image is a disk, not an ISO, so Rufus must be in DD mode or it won’t start.</p>
    <p class="lede">Models on the stick run on the processor with llama.cpp. Only models that fit the memory you entered are included.</p>
    <p class="lede">Some space is left empty on purpose, so the system has room to work.</p>
  </div>
</details>

<style>
  .steps { margin-bottom: 30px; }
  .form { display: flex; flex-direction: column; align-items: stretch; gap: 20px; max-width: 760px; }
  .next { align-self: flex-start; margin-top: 8px; }
  .ask { margin-bottom: 10px; font-size: 19px; font-stretch: 100%; }
  .back { margin-top: 26px; }
  .sum { margin-bottom: 22px; }
  .intro { flex: 1 1 340px; }
  .intro .pit, .intro .plate { height: 100%; }
  .intro .plate { display: flex; align-items: center; justify-content: center; min-height: 260px; }
  .art { width: min(260px, 80%); }
  .art :global(svg) { height: auto !important; }
  .file { margin-top: 14px; }
  .write { margin-top: 14px; }
  .banner { margin: 0; }
  .link { padding: 0; border: 0; background: none; color: var(--blue); text-decoration: underline; }
  h2 + .lede { margin-top: 6px; }
</style>
