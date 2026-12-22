<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import { timeLeft } from "$lib/answer";
  import Picture from "$lib/Picture.svelte";
  import TakeTabs from "$lib/TakeTabs.svelte";
  import type { Engraving } from "$lib/engravings";
  import { formatShort } from "$lib/format";
  import { shortName } from "$lib/purpose";

  interface Drive { path: string; name: string; free_bytes: number; total_bytes: number; system: boolean; folder: string }
  interface Item { id: string; name: string; group: "model" | "book" | "map" | "program"; bytes: number; memory_gb: number | null; picked: boolean }
  interface Plan { folder: string; free_bytes: number | null; items: Item[]; picked_bytes: number; fits: boolean; with_app: boolean; runs_on: "windows" | "mac" | "linux"; papers: { count: number; bytes: number; picked: boolean } }
  interface Job {
    state: "idle" | "running" | "done" | "failed" | "cancelled";
    folder: string;
    bytes: number;
    bytes_total: number;
    current: string | null;
    error: string | null;
    with_app: boolean;
    runs_on: "windows" | "mac" | "linux";
  }

  let drives = $state<Drive[]>([]);
  let armory = $state("");
  let folder = $state("");
  let typed = $state("");
  /** Off every time. Copying private papers is a choice for each drive. */
  let withPapers = $state(false);
  let plan = $state<Plan | null>(null);
  let job = $state<Job | null>(null);
  let loaded = $state(false);
  let busy = $state("");
  let error = $state("");
  let left = $state("");
  let begun = { at: 0, bytes: 0 };
  let ticket = 0;

  let others = $derived(drives.filter((drive) => drive.folder !== armory && !(armory.startsWith(drive.path) && !drive.system)));
  let running = $derived(job?.state === "running");
  let percent = $derived(job && job.bytes_total > 0 ? Math.min(100, Math.floor((job.bytes / job.bytes_total) * 100)) : 0);
  let models = $derived(plan?.items.filter((item) => item.group === "model" && item.picked) ?? []);
  let headline = $derived(running ? `Copying, ${percent}% done` : job?.state === "done" ? "It’s ready to go" : "Take it with you");
  const art: Record<Item["group"], Engraving> = { model: "models", book: "library", map: "maps", program: "apps" };

  function say(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  async function loadDrives(): Promise<void> {
    const body = await api<{ armory: string; drives: Drive[] }>("/api/drives");
    armory = body.armory;
    drives = body.drives;
    loaded = true;
  }

  async function loadJob(): Promise<void> {
    const next = await api<Job>("/api/carry");
    if (next.state === "running") {
      if (begun.at === 0) begun = { at: Date.now(), bytes: next.bytes };
      const seconds = (Date.now() - begun.at) / 1000;
      left = seconds > 8 && next.bytes > begun.bytes ? timeLeft((next.bytes_total - next.bytes) / ((next.bytes - begun.bytes) / seconds)) : "";
    } else begun = { at: 0, bytes: 0 };
    job = next;
  }

  onMount(() => {
    void loadDrives().catch((err) => { error = say(err); });
    void loadJob().catch(() => undefined);
    const timer = setInterval(() => { if (job?.state === "running") void loadJob().catch(() => undefined); }, 1000);
    return () => clearInterval(timer);
  });

  async function choose(to: string, ids?: string[]): Promise<void> {
    const mine = ++ticket;
    folder = to;
    error = "";
    try {
      const next = await api<Plan>("/api/carry/plan", { method: "POST", body: JSON.stringify({ folder: to, ids, papers: withPapers }) });
      if (mine === ticket) plan = next;
    } catch (err) {
      if (mine !== ticket) return;
      plan = null;
      error = say(err);
    }
  }

  function toggle(item: Item): void {
    if (!plan) return;
    const ids = plan.items.filter((row) => (row.id === item.id ? !row.picked : row.picked)).map((row) => row.id);
    void choose(folder, ids);
  }

  async function copy(): Promise<void> {
    if (!plan) return;
    busy = "copy";
    error = "";
    try {
      job = await api<Job>("/api/carry/start", { method: "POST", body: JSON.stringify({ folder, ids: plan.items.filter((item) => item.picked).map((item) => item.id), papers: withPapers, confirm: true }) });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      error = say(err);
    } finally {
      busy = "";
    }
  }

  async function stop(): Promise<void> {
    await api<Job>("/api/carry/cancel", { method: "POST", body: "{}" }).catch(() => undefined);
  }

  function again(): void {
    job = null;
    plan = null;
    folder = "";
    withPapers = false;
    void loadDrives().catch(() => undefined);
  }
</script>

<div class="head"><h1>{headline}</h1></div>
<TakeTabs />

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}

{#if job && running}
  <section class="foam case load" aria-label="Copy">
    <div class="bar pit" role="progressbar" aria-label="Copied so far" aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><div class="fill" style:width="{percent}%"></div></div>
    <div class="under">
      <div>
        <p><b>{formatShort(job.bytes)} of {formatShort(job.bytes_total)}</b>{left ? `, ${left}` : ""}</p>
        <p class="quiet">{job.current ? `Copying ${shortName(job.current)}. ` : ""}Each file is checked once it lands. Leave the drive plugged in.</p>
      </div>
      <div class="on-foam"><button class="btn" type="button" onclick={stop}>Stop</button></div>
    </div>
  </section>
{:else if job?.state === "done"}
  <section class="foam case ready">
    <div class="pit"><div class="plate"><Picture kind="stick" size="180px" /></div></div>
    <div>
      <h2>To use it on another computer</h2>
      {#if job.with_app}
        <ol><li>Eject the drive here, then plug it in there.</li>{#if job.runs_on === "windows"}<li>Open the drive and double-click <b>Open Intelligence Armory</b>. That works on Windows, with nothing to install.</li>{:else if job.runs_on === "mac"}<li>Open the drive and double-click <b>Open Intelligence Armory</b>. That works on a Mac with the same kind of chip, Apple or Intel, with nothing to install.</li>{:else}<li>Open the drive, right-click <b>Open Intelligence Armory.sh</b> and choose <b>Run as a program</b>. That works on Linux, with nothing to install.</li>{/if}</ol>
        <p class="other">On another kind of computer, install Intelligence Armory there first. Then choose <b>Use another drive</b> in Pack and pick this one.</p>
      {:else}
        <ol><li>Eject the drive here, then plug it in there.</li><li>Open Intelligence Armory on that computer. It needs the app too, since this copy holds only your files.</li><li>In Pack, choose <b>Use another drive</b> and pick this one.</li></ol>
      {/if}
      <div class="on-foam"><button class="btn" type="button" onclick={again}>Copy to another drive</button></div>
    </div>
  </section>
{:else}
  {#if job?.state === "failed"}<p class="banner bad" role="alert">{job.error}</p>{/if}
  {#if job?.state === "cancelled"}<p class="notice" role="status">Stopped. What was already copied is still on the drive, and copying again carries on from there.</p>{/if}

  <p class="lede intro">Put a working copy on another drive, for a bag, a cabin or someone you care about. It opens on any computer with enough memory for the model.</p>

  <section class="foam case" aria-label="Where to copy it">
    <h2 class="tray-name">Where to?</h2>
    <div class="plates">
      {#each others as drive (drive.path)}
        <button type="button" class="pit drive" class:on={folder === drive.folder} aria-pressed={folder === drive.folder} onclick={() => void choose(drive.folder)}>
          <span class="plate"><span class="art"><Picture kind="stick" size="84px" /></span><b class="plate-name">{drive.name}</b><span class="plate-note">{formatShort(drive.free_bytes)} free of {formatShort(drive.total_bytes)}</span></span>
        </button>
      {/each}
      {#if loaded && !others.some((drive) => !drive.system)}
        <div class="pit empty"><div class="plate"><b class="plate-name">Plug in a drive</b><span class="plate-note">A USB stick or an external drive.</span><button class="btn small look" type="button" onclick={() => void loadDrives().catch(() => undefined)}>Look again</button></div></div>
      {/if}
    </div>
  </section>

  {#if plan}
    <section class="section">
      <h2>What goes on it</h2>
      {#if plan.items.length === 0}
        <p class="lede">There’s nothing in your armory to copy yet. <a href="/pack">Pack it first</a>, then come back.</p>
      {:else}
        <p class="lede">{plan.items.every((item) => item.picked) ? "All of it fits." : "This is what fits, smallest books first. Swap things until it suits you."} Your own copy stays where it is.</p>
        <div class="picks">
          {#each plan.items.filter((item) => item.group !== "program") as item (item.id)}
            <label class="pick" class:on={item.picked}>
              <input type="checkbox" checked={item.picked} onchange={() => toggle(item)} />
              <Picture kind={art[item.group]} size="40px" />
              <span><b>{shortName(item.name)}</b>{#if item.memory_gb}<small>Wants a computer with about {item.memory_gb} GB of memory</small>{/if}</span>
              <span class="amount">{formatShort(item.bytes)}</span>
            </label>
          {/each}
        </div>
        {#if plan.papers.count > 0}
          <label class="pick mine" class:on={withPapers}>
            <input type="checkbox" bind:checked={withPapers} onchange={() => { if (plan) void choose(folder, plan.items.filter((row) => row.picked).map((row) => row.id)); }} />
            <span><b>Your papers too</b><small>{plan.papers.count === 1 ? "1 paper" : `${plan.papers.count} papers`}. Anyone who has this drive can read them, so leave them off a copy for someone else.</small></span>
            <span class="amount">{formatShort(plan.papers.bytes)}</span>
          </label>
        {/if}
        {#if models.length === 0}<p class="banner">With no model on it, the drive opens books and maps but can’t answer questions.</p>{/if}
        <div class="go">
          <button class="btn yellow big" type="button" disabled={busy !== "" || !plan.fits || plan.picked_bytes === 0} onclick={copy}>{busy ? "Starting…" : `Copy ${formatShort(plan.picked_bytes)}`}</button>
          <p class="lede">{plan.fits ? "Nothing already on the drive is erased." : `That’s more than the ${formatShort(plan.free_bytes)} free on this drive. Take something out.`}{plan.with_app ? " The app goes along too." : ""}</p>
        </div>
      {/if}
    </section>
  {/if}

  <details class="more">
    <summary>Use a folder instead</summary>
    <div class="inside">
      <form class="row" onsubmit={(event) => { event.preventDefault(); void choose(typed.trim()); }}>
        <label class="field grow">Folder<input type="text" bind:value={typed} placeholder="E:\IntelligenceArmory" /></label>
        <button class="btn" type="submit" disabled={!typed.trim()}>Use this folder</button>
      </form>
    </div>
  </details>
{/if}

<style>
  .intro { margin: 0 0 22px; font-size: 18px; }
  .drive { border: 0; text-align: left; }
  .drive .plate { display: block; min-height: 118px; }
  .drive .plate-name, .drive .plate-note { position: relative; max-width: calc(100% - 78px); }
  .drive:hover .plate { filter: brightness(1.06); }
  .drive.on { box-shadow: 0 0 0 3px #fff, var(--pit); }
  .drive .art { position: absolute; right: 10px; bottom: 4px; }
  .look { margin-top: 12px; }
  .picks { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 400px), 1fr)); gap: 0 40px; margin: 14px 0 6px; }
  .pick { display: flex; align-items: center; gap: 12px; min-height: 62px; padding: 6px 0; border-top: 1px solid var(--line); cursor: pointer; }
  .pick input { flex: none; width: 20px; height: 20px; accent-color: var(--blue); }
  .pick > span:not(.amount) { flex: 1 1 auto; min-width: 0; }
  .pick b { font-weight: 620; }
  .pick small { display: block; color: var(--faint); font-size: 14px; }
  .pick:not(.on) b { font-weight: 450; }
  .mine { max-width: 760px; margin-top: 14px; border-bottom: 1px solid var(--line); }
  .amount { white-space: nowrap; }
  .go { display: flex; flex-wrap: wrap; align-items: center; gap: 14px 26px; margin-top: 26px; }
  .big { min-height: 64px; padding: 0 34px; font-size: 23px; border-radius: 10px; }
  .go .lede { flex: 1 1 280px; margin: 0; }

  .load .bar { height: 46px; background: var(--yellow); box-shadow: var(--well); }
  .fill { height: 100%; min-width: 6px; border-radius: 7px; background: var(--steel); box-shadow: var(--steel-edge); transition: width 0.6s; }
  .under { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 14px 30px; margin: 16px 5px 0; }
  .under > div:first-child { flex: 1 1 320px; }
  .under p { font-size: 18px; }
  .under .quiet { margin-top: 2px; font-size: 16px; }
  .ready { display: flex; flex-wrap: wrap; align-items: center; gap: 26px 44px; padding: 32px; }
  .ready > div:last-child { flex: 1 1 380px; }
  .ready ol { margin: 14px 0 22px; padding-left: 1.3em; font-size: 18px; line-height: 1.55; }
  .ready .other { max-width: 60ch; margin: -8px 0 22px; color: var(--on-foam-soft); }
  .ready li { margin-bottom: 8px; }
  @media (max-width: 700px) { .big { width: 100%; } .ready { padding: 20px; } }
</style>
