<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { formatBytes } from "$lib/format";
  import { Usb } from "@lucide/svelte";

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

  const tiers: Record<string, string> = { K0: "Pocket", K1: "Practical", K2: "Deep", K3: "Archive" };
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
  let other = $state(false);
  let regionQuery = $state("");
  let regionHits = $state<Region[]>([]);
  let saved = $state<Region[]>([]);
  let timer: ReturnType<typeof setInterval> | undefined;

  const chosenStick = $derived(custom.trim() || stick);
  const mapPacks = $derived(recipe?.packs.filter((row) => row.id.includes("region-")) ?? []);
  const bookPacks = $derived(recipe?.packs.filter((row) => !row.id.includes("region-")) ?? []);
  const mapBytes = $derived(mapPacks.reduce((sum, row) => sum + row.bytes, 0));
  const bookBytes = $derived(bookPacks.reduce((sum, row) => sum + row.bytes, 0));

  function tierName(tier: string | undefined): string {
    return tier ? (tiers[tier] ?? tier) : "";
  }

  function width(bytes: number): string {
    const total = recipe?.stick_bytes || 1;
    return `${Math.max(0, Math.min(100, (bytes / total) * 100))}%`;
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
    try {
      await api("/api/usb/write", { method: "POST", body: JSON.stringify({ device: drive, typed }) });
      error = "";
      typed = "";
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<section class="page-head">
  <div>
    <h1><Usb size={26} strokeWidth={1.75} aria-hidden="true" /> Stick</h1>
    <p class="lede">Pack a bootable drive. The image is a file. Nothing is written to a disk until you confirm the drive.</p>
  </div>
</section>

<div class="steps" role="tablist">
  {#each ["Stick", "Region", "Plan", "Ready", "Build", "Write"] as label, index}
    <button class="chip" class:on={step === index + 1} onclick={() => (step = index + 1)}>{index + 1}. {label}</button>
  {/each}
</div>

{#if error}<p class="error">{error}</p>{/if}

{#if step === 1}
  <section class="panel">
    <h2>1. The stick</h2>
    <p>Pick the size printed on the drive. RAM is the computer you will boot, not the stick.</p>
    <div class="row">
      {#each sticks as size}
        <button class="chip" class:on={stick === size && !custom.trim()} onclick={() => { stick = size; custom = ""; }}>{size.replace("gb", " GB")}</button>
      {/each}
    </div>
    <label class="field">Other size
      <input type="text" bind:value={custom} placeholder="48gb" />
    </label>
    <label class="field">RAM on the target machine
      <input type="text" bind:value={ram} inputmode="decimal" />
    </label>
    <button class="btn primary" onclick={() => { void plan().then(() => (step = 2)); }}>Continue</button>
  </section>
{/if}

{#if step === 2}
  <section class="panel">
    <h2>2. Home region</h2>
    <p>A region adds that place's street map and the map source file, when they fit.</p>
    {#if saved.length}
      <ul>
        {#each saved as region}<li>{region.name}</li>{/each}
      </ul>
    {:else}
      <p class="hint">None saved yet.</p>
    {/if}
    <form onsubmit={searchRegions}>
      <label class="field">Find a country, state, or city
        <input type="text" bind:value={regionQuery} />
      </label>
      <button class="btn" type="submit">Find</button>
    </form>
    {#each regionHits as hit}
      <button class="chip" onclick={() => addRegion(hit.id)}>{hit.name}</button>
    {/each}
    <button class="btn primary" onclick={() => (step = 3)}>Continue</button>
  </section>
{/if}

{#if step === 3 && recipe}
  <section class="panel">
    <h2>3. The plan</h2>
    <p>{formatBytes(recipe.stick_bytes)} stick. {formatBytes(recipe.totals.free_bytes)} left free.</p>
    <div class="bar combined" aria-hidden="true">
      <span class="reserve" style:width={width(recipe.totals.reserved_bytes)}></span>
      <span class="models" style:width={width(recipe.totals.model_bytes)}></span>
      <span class="packs" style:width={width(bookBytes)}></span>
      <span class="maps" style:width={width(mapBytes)}></span>
    </div>
    <p class="bar-meta legend">
      <span><i class="swatch reserve"></i>Reserve</span>
      <span><i class="swatch models"></i>Models</span>
      <span><i class="swatch knowledge"></i>Packs</span>
      <span><i class="swatch maps"></i>Maps</span>
    </p>
    <h3>Models</h3>
    <ul>
      {#each recipe.models as row}
        <li>{row.name} · {formatBytes(row.bytes)} <button class="chip" onclick={() => dropModel(row.id)}>Remove</button></li>
      {/each}
    </ul>
    <h3>Packs</h3>
    <ul>
      {#each bookPacks as row}
        <li>{tierName(row.tier)} · {row.name} · {formatBytes(row.bytes)} <button class="chip" onclick={() => dropPack(row.id)}>Remove</button></li>
      {/each}
      {#each mapPacks as row}
        <li>Map · {row.name} · {formatBytes(row.bytes)} <button class="chip" onclick={() => dropPack(row.id)}>Remove</button></li>
      {/each}
    </ul>
    {#if recipe.deferred_models.some((row) => row.reason === "removed from this stick")}
      <h3>Put back</h3>
      {#each recipe.deferred_models.filter((row) => row.reason === "removed from this stick") as row}
        <button class="chip" onclick={() => restoreModel(row.id)}>{row.name}</button>
      {/each}
      {#each recipe.deferred_packs.filter((row) => row.reason === "removed from this stick") as row}
        <button class="chip" onclick={() => restorePack(row.id)}>{row.name}</button>
      {/each}
    {/if}
    <button class="btn primary" onclick={() => { step = 4; void loadReady(); }}>Continue</button>
  </section>
{/if}

{#if step === 4}
  <section class="panel">
    <h2>4. Readiness</h2>
    {#if ready}
      <p>{ready.summary}</p>
      <p class="hint">{ready.path === "native" ? "Build on this machine." : ready.path === "docker" ? "Recommended path: Docker." : "Install Docker to build from Windows or macOS."}</p>
    {:else}
      <button class="btn" onclick={() => loadReady()}>Check this machine</button>
    {/if}
    <button class="chip" onclick={() => (other = !other)}>{other ? "Hide other ways" : "Other ways"}</button>
    {#if other}
      <p>On Linux, with the build tools installed, the Build button runs here. WSL works if you clone the repo into the Linux home directory and run pnpm install there. A checkout on a Windows drive keeps Windows links, and those do not work in WSL.</p>
    {/if}
    <button class="btn primary" onclick={() => (step = 5)}>Continue</button>
  </section>
{/if}

{#if step === 5}
  <section class="panel">
    <h2>5. Build</h2>
    <p>This writes the image file. It does not touch a disk.</p>
    <button class="btn primary" disabled={job?.status === "running"} onclick={() => startBuild(false)}>Build</button>
    <button class="btn" disabled={job?.status === "running"} onclick={() => startBuild(true)}>Update an existing image</button>
    {#if job?.status === "running"}
      <button class="btn" onclick={() => cancelBuild()}>Cancel</button>
    {/if}
    {#if job}
      <p>{job.status === "ok" ? "The image is ready." : job.status === "failed" ? (job.error ?? "The build failed.") : job.status === "cancelled" ? "Cancelled." : "Building…"}</p>
      {#if job.status === "failed"}<p class="hint">The log names what is missing. Queue those files, or start Docker, then press Build again.</p>{/if}
      <pre class="log">{job.log || "Waiting for output."}</pre>
    {/if}
    <button class="btn primary" onclick={() => { step = 6; void loadReady(); }}>Continue</button>
  </section>
{/if}

{#if step === 6}
  <section class="panel">
    <h2>6. Write</h2>
    <p>The safe way is a writer you watch. Use balenaEtcher, or Rufus in DD Image mode. ISO mode will not boot a disk image.</p>
    <p>Image path</p>
    <CopyText text={imagePath || "usb/ia-live.img"} />
    {#if drives.length === 0}
      <p class="hint">No removable drive is listed. Plug in the stick, or use Etcher.</p>
    {:else}
      <form onsubmit={writeDrive}>
        <label class="field">Removable drive
          <select bind:value={drive}>
            <option value="">Choose</option>
            {#each drives as item}
              <option value={item.device}>{item.device} {item.model} {formatBytes(item.bytes)}</option>
            {/each}
          </select>
        </label>
        <label class="field">Type WRITE and the device, for example WRITE /dev/sdb
          <input type="text" bind:value={typed} autocomplete="off" />
        </label>
        <button class="btn" type="submit" disabled={!drive}>Write to this drive</button>
      </form>
    {/if}
  </section>
{/if}

<details class="panel">
  <summary>Details</summary>
  <p>The default image is a Debian disk, not an ISO. A disk image can hold a file larger than 4 GB. Rufus must be in DD mode.</p>
  <p>The model server on the stick is the Linux CPU build of llama.cpp. A model is included when its listed memory fits the RAM you entered. Default RAM is 32 GB.</p>
  <p>Reserve covers the base system, the runner, and slack. The rest of the free space is left empty on purpose.</p>
</details>
