<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import { timeLeft } from "$lib/answer";
  import Details from "$lib/Details.svelte";
  import Picture from "$lib/Picture.svelte";
  import type { Engraving } from "$lib/engravings";
  import { formatShort } from "$lib/format";
  import { release, refreshRelease } from "$lib/release.svelte";
  import { packPurpose, shortName } from "$lib/purpose";

  type Need = "internet" | "offgrid" | "care" | "learn" | "work";
  type Size = "small" | "full";
  interface Item { id: string; name: string; group: "model" | "book" | "map" | "program"; bytes: number; have: boolean }
  interface Plan {
    items: Item[];
    total_bytes: number;
    need_bytes: number;
    free_bytes: number | null;
    reserve_bytes: number;
    fits: boolean;
    waiting: { count: number; bytes: number };
  }
  interface Progress {
    running: boolean;
    total: number;
    done: number;
    bytes: number;
    bytes_total: number;
    current: string[];
    paused: number;
    failed: Array<{ id: string; name: string; error: string }>;
  }
  interface Kit { root: string; free_bytes: number | null; progress: Progress }
  interface Drive { path: string; name: string; free_bytes: number; total_bytes: number; system: boolean; folder: string }
  interface Refresh {
    packed_at: string | null;
    checked_at: string | null;
    age_days: number | null;
    due: boolean;
    updates: Array<{ id: string; name: string; bytes: number | null }>;
  }

  const needs: Array<{ id: Need; label: string; note: string; art: Engraving }> = [
    { id: "internet", label: "The internet goes down", note: "Wikipedia and travel guides", art: "library" },
    { id: "offgrid", label: "You’re off the grid", note: "Water, food, power, repairs and a world map", art: "maps" },
    { id: "care", label: "Someone needs care", note: "Medical books, and vet books for pets", art: "library" },
    { id: "learn", label: "Kids need to keep learning", note: "Easy encyclopedias and hands-on science", art: "learn" },
    { id: "work", label: "You have to keep working", note: "Programming docs and answers", art: "apps" },
  ];

  let kit = $state<Kit | null>(null);
  let picked = $state<Need[]>(["internet", "offgrid", "care"]);
  let size = $state<Size>("small");
  let plans = $state<Partial<Record<Size, Plan>>>({});
  let drives = $state<Drive[]>([]);
  let armory = $state("");
  let refresh = $state<Refresh | null>(null);
  let error = $state("");
  let note = $state("");
  let busy = $state("");
  let choosing = $state(false);
  let folder = $state("");
  let changing = $state(false);
  let samples: Array<{ at: number; bytes: number }> = [];
  let left = $state("");
  let ticket = 0;

  let plan = $derived(plans[size]);
  let progress = $derived(kit?.progress ?? null);
  let working = $derived(Boolean(progress?.running));
  let halted = $derived(Boolean(progress && !progress.running && (progress.paused > 0 || progress.failed.length > 0)));
  let percent = $derived(progress && progress.bytes_total > 0 ? Math.min(100, Math.floor((progress.bytes / progress.bytes_total) * 100)) : 0);
  let complete = $derived(Boolean(plan && plan.items.length > 0 && plan.need_bytes === 0));
  let started = $derived(Boolean(plan?.items.some((item) => item.have && item.group !== "program")));
  let here = $derived(drives.find((drive) => drive.folder === armory) ?? drives.filter((drive) => armory.startsWith(drive.path)).sort((a, b) => b.path.length - a.path.length)[0]);
  /** A dropped connection fails everything the same way. Say it once. */
  let failures = $derived.by(() => {
    const rows = new Map<string, string[]>();
    for (const row of progress?.failed ?? []) rows.set(plain(row.error), [...(rows.get(plain(row.error)) ?? []), shortName(row.name)]);
    return [...rows].map(([reason, names]) => ({ reason, names }));
  });
  let headline = $derived(working ? `Packing, ${percent}% done` : halted ? (progress?.failed.length ? "Some things didn’t arrive" : "Packing is paused") : complete ? "Packed and ready" : started ? "Add to your armory" : "What are you preparing for?");

  function say(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  async function loadPlans(): Promise<void> {
    const mine = ++ticket;
    const ask = (which: Size) => api<Plan>("/api/kit/plan", { method: "POST", body: JSON.stringify({ needs: picked, size: which }) });
    const [small, full] = await Promise.all([ask("small"), ask("full")]);
    if (mine === ticket) plans = { small, full };
  }

  async function loadKit(): Promise<void> {
    const next = await api<Kit>("/api/kit");
    const was = working;
    kit = next;
    const now = Date.now();
    if (next.progress.running) {
      samples = [...samples.filter((row) => now - row.at < 60_000), { at: now, bytes: next.progress.bytes }];
      const first = samples[0];
      const rate = first && now - first.at > 6000 ? (next.progress.bytes - first.bytes) / ((now - first.at) / 1000) : 0;
      left = rate > 0 ? timeLeft((next.progress.bytes_total - next.progress.bytes) / rate) : "";
    } else {
      samples = [];
      left = "";
      if (was) await Promise.all([loadPlans(), loadRefresh()]);
    }
  }

  async function loadDrives(): Promise<void> {
    const body = await api<{ armory: string; drives: Drive[] }>("/api/drives");
    armory = body.armory;
    drives = body.drives;
  }

  async function loadRefresh(): Promise<void> {
    refresh = await api<Refresh>("/api/kit/refresh");
  }

  onMount(() => {
    const fail = (err: unknown) => { error = say(err); };
    void loadKit().catch(fail);
    void loadPlans().catch(fail);
    void loadDrives().catch(fail);
    void loadRefresh().catch(() => undefined);
    const timer = setInterval(() => void loadKit().catch(() => undefined), 1500);
    return () => clearInterval(timer);
  });

  async function act(name: string, work: () => Promise<void>): Promise<void> {
    busy = name;
    error = "";
    note = "";
    try {
      await work();
    } catch (err) {
      error = say(err);
    } finally {
      busy = "";
    }
  }

  function toggle(need: Need): void {
    picked = picked.includes(need) ? picked.filter((id) => id !== need) : needs.map((row) => row.id).filter((id) => id === need || picked.includes(id));
    void loadPlans().catch((err) => { error = say(err); });
  }

  const start = () => act("start", async () => {
    await api("/api/kit/start", { method: "POST", body: JSON.stringify({ needs: picked, size, confirm: true }) });
    await loadKit();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  const pause = () => act("pause", async () => {
    await api("/api/queue/pause", { method: "POST", body: "{}" });
    await loadKit();
  });
  const resume = () => act("resume", async () => {
    await api("/api/kit/resume", { method: "POST", body: JSON.stringify({ confirm: true }) });
    await loadKit();
  });
  const move = (to: string) => act("move", async () => {
    await api("/api/armory/open", { method: "POST", body: JSON.stringify({ folder: to }) });
    choosing = false;
    folder = "";
    await Promise.all([loadDrives(), loadKit(), loadPlans(), loadRefresh()]);
    note = "Your armory now lives here. Anything on the old drive was left where it was.";
  });
  const check = () => act("check", async () => {
    refresh = await api<Refresh>("/api/kit/refresh/check", { method: "POST", body: JSON.stringify({ confirm: true }) });
    if (refresh.updates.length === 0) note = "Everything you have is the newest there is.";
  });
  const update = () => act("update", async () => {
    await api("/api/kit/refresh/apply", { method: "POST", body: JSON.stringify({ confirm: true }) });
    await Promise.all([loadKit(), loadRefresh()]);
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  function age(days: number): string {
    if (days < 1) return "today";
    if (days < 14) return `${days} ${days === 1 ? "day" : "days"} ago`;
    if (days < 60) return `${Math.round(days / 7)} weeks ago`;
    if (days < 700) return `${Math.round(days / 30.4)} months ago`;
    return `${Math.round(days / 365)} years ago`;
  }

  function plain(message: string): string {
    if (/ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|fetch failed|socket hang up|network/i.test(message)) return "The connection dropped. Try again when you’re back online.";
    if (/pmtiles extract/.test(message)) return "The map couldn’t be fetched. Try again when you’re online.";
    if (/not enough free space|ENOSPC/i.test(message)) return "The drive is full.";
    if (/checksum mismatch|damaged/i.test(message)) return "It arrived damaged. Try again to fetch a fresh copy.";
    if (/HTTP 5\d\d/.test(message)) return "The site that hosts it isn’t answering. Try again later.";
    if (/HTTP 40[34]|answered 404/.test(message)) return "It’s no longer at the address the app knows.";
    return message;
  }

  function purpose(item: Item): string {
    if (item.group === "model") return "Answers questions, explains and drafts. Chosen to suit this computer.";
    if (item.group === "program") return item.name === "Library reader" ? "Opens and searches the books." : item.name === "Model runner" ? "Runs the model." : "Cuts maps to size.";
    return packPurpose({ id: item.id, kind: item.group === "map" ? "pmtiles" : "zim" });
  }
</script>

<div class="head">
  <h1>{headline}</h1>
  {#if complete && !working && !halted}<div class="actions"><a class="btn yellow" href="/ask">Ask it something</a></div>{/if}
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if note}<p class="notice" role="status">{note}</p>{/if}

{#if progress && (working || halted)}
  <section class="foam case load" aria-label="Downloads">
    <div class="bar pit" role="progressbar" aria-label="Packed so far" aria-valuemin="0" aria-valuemax="100" aria-valuenow={percent}><div class="fill" style:width="{percent}%"></div></div>
    <div class="under">
      <div>
        <p><b>{formatShort(progress.bytes)} of {formatShort(progress.bytes_total)}</b>{left ? `, ${left}` : ""}</p>
        <p class="quiet">
          {#if progress.current.length > 0}Getting {progress.current.map(shortName).join(" and ")}. Keep the app open, and use your computer as usual.
          {:else if working}Finishing up.
          {:else if progress.failed.length === 0}It picks up where it stopped.{/if}
        </p>
      </div>
      <div class="actions on-foam">
        {#if working}<button class="btn" type="button" disabled={busy !== ""} onclick={pause}>{busy === "pause" ? "Pausing…" : "Pause"}</button>
        {:else}<button class="btn yellow" type="button" disabled={busy !== ""} onclick={resume}>{busy === "resume" ? "Starting…" : progress.failed.length ? "Try again" : "Carry on"}</button>{/if}
      </div>
    </div>
    {#if progress.failed.length > 0}
      <ul class="lines">{#each failures as row (row.reason)}<li><span class="what"><b>{row.reason}</b> <span class="quiet">{row.names.slice(0, 4).join(", ")}{row.names.length > 4 ? ` and ${row.names.length - 4} more` : ""}</span></span></li>{/each}</ul>
    {/if}
  </section>
{/if}

{#if halted && !changing}<p class="change"><button class="btn small" type="button" onclick={() => (changing = true)}>Change what you’re packing</button></p>{/if}
{#if !working && (!halted || changing)}
  <section class="foam case" class:again={halted} aria-label="What to prepare for">
    <div class="plates needs">
      {#each needs as need (need.id)}
        {@const on = picked.includes(need.id)}
        <button type="button" class="pit" class:off={!on} aria-pressed={on} onclick={() => toggle(need.id)}>
          <span class="plate need">
            <span class="art"><Picture kind={need.art} size="104px" /></span>
            <b class="plate-name">{need.label}</b>
            <span class="plate-note">{need.note}</span>
            <span class="mark">{on ? "Packing this" : "Leave out"}</span>
          </span>
        </button>
      {/each}
    </div>
  </section>

  <div class="columns section">
    <div>
      <h2>How much</h2>
      <div class="choices size" role="group" aria-label="How much to pack">
        {#each [["small", "The essentials"], ["full", "The full shelf"]] as const as [id, label]}
          <button type="button" class:on={size === id} aria-pressed={size === id} onclick={() => (size = id)}><b>{label}</b><small>{plans[id] ? formatShort(plans[id]?.total_bytes) : "Working it out"}</small></button>
        {/each}
      </div>
      <p class="hint">{size === "small" ? "Short Wikipedia, the main guides and a map of the world." : "All of Wikipedia’s text, textbooks, a dictionary and a closer map."}{picked.includes("learn") && size === "full" ? " For kids, picture books and video lessons too." : ""} A model that suits this computer is always included.</p>
    </div>
    <div>
      <h2>Where it lives</h2>
      <p class="place"><b>{here?.name ?? armory}</b>{#if kit?.free_bytes != null}<span>{formatShort(kit.free_bytes)} free</span>{/if}</p>
      <p class="hint">{armory}</p>
      {#if !choosing}<button class="btn small" type="button" onclick={() => { choosing = true; void loadDrives().catch(() => undefined); }}>Use another drive</button>
      {:else}
        <ul class="lines drives">
          {#each drives.filter((drive) => drive.folder !== armory) as drive (drive.path)}
            <li><span><b>{drive.name}</b> <span class="quiet">{formatShort(drive.free_bytes)} free</span></span><button class="btn small" type="button" disabled={busy !== ""} onclick={() => move(drive.folder)}>Use this</button></li>
          {:else}<li class="quiet">No other drive is plugged in.</li>{/each}
        </ul>
        <form class="row" onsubmit={(event) => { event.preventDefault(); void move(folder); }}>
          <label class="field grow">Or a folder<input type="text" bind:value={folder} placeholder="D:\IntelligenceArmory" /></label>
          <button class="btn" type="submit" disabled={!folder.trim() || busy !== ""}>Use it</button>
        </form>
        <button class="btn small" type="button" onclick={() => (choosing = false)}>Keep it here</button>
      {/if}
    </div>
  </div>

  {#if plan}
    <section class="go" aria-live="polite">
      {#if plan.need_bytes === 0}
        <p class="total">Everything here is already on your drive.</p>
      {:else}
        <button class="btn yellow big" type="button" disabled={busy !== "" || !plan.fits} onclick={start}>{busy === "start" ? "Starting…" : `Download ${formatShort(plan.need_bytes)}`}</button>
        <p class="lede">
          {#if !plan.fits}There isn’t room. This needs {formatShort(plan.need_bytes + plan.waiting.bytes + plan.reserve_bytes)}, which keeps {formatShort(plan.reserve_bytes)} clear, and the drive has {formatShort(plan.free_bytes)} free. {size === "full" ? "Choose the essentials, or" : "Leave something out, or"} use a bigger drive.
          {:else}Needs the internet this once. You can pause at any time, and it carries on where it stopped.{/if}
          {#if plan.waiting.count > 0} {plan.waiting.count} {plan.waiting.count === 1 ? "download" : "downloads"} you added in Advanced ({formatShort(plan.waiting.bytes)}) will start too.{/if}
        </p>
      {/if}
    </section>
    <details class="more">
      <summary>What’s in it</summary>
      <div class="inside">
        <ul class="lines">
          {#each plan.items as item (item.id)}
            <li><span class="what"><b>{shortName(item.name)}</b> <span class="quiet">{purpose(item)}</span></span><span class="amount">{item.have ? "On your drive" : formatShort(item.bytes)}</span></li>
          {/each}
        </ul>
      </div>
    </details>
  {/if}
{/if}

{#if refresh && refresh.age_days !== null && !working}
  <section class="section" id="refresh">
    <h2>{refresh.updates.length > 0 ? `${refresh.updates.length} ${refresh.updates.length === 1 ? "thing is" : "things are"} worth updating` : refresh.due ? "Your kit could use a refresh" : "Keep it fresh"}</h2>
    <p class="lede">Last packed {age(refresh.age_days)}. {refresh.updates.length > 0 ? "The new copies go beside the old ones, and nothing is deleted." : "Everything keeps working offline however old it gets. Newer copies have newer facts."}</p>
    {#if refresh.updates.length > 0}
      <ul class="lines updates">{#each refresh.updates as row (row.id)}<li><b>{shortName(row.name)}</b><span>{row.bytes == null ? "Size unknown" : formatShort(row.bytes)}</span></li>{/each}</ul>
    {/if}
    <div class="actions fresh">
      {#if refresh.updates.length > 0}<button class="btn yellow" type="button" disabled={busy !== ""} onclick={update}>{busy === "update" ? "Starting…" : "Download the newer copies"}</button>{/if}
      <button class="btn" type="button" disabled={busy !== ""} onclick={check}>{busy === "check" ? "Checking…" : "Check for newer copies"}</button>
      <span class="hint">Checking goes online.</span>
    </div>
  </section>
{/if}

{#if release.now}
  <section class="section">
    <h2>The app itself</h2>
    <p class="lede">{release.now.latest ? `You have version ${release.now.current}, and ${release.now.latest} is ready.` : `You have version ${release.now.current}.`}{#if release.now.latest}{" "}<a href={release.now.url} target="_blank" rel="noreferrer">Get the new one</a>{/if}</p>
    <label class="check"><input type="checkbox" checked={release.now.on} onchange={(event) => void refreshRelease({ on: event.currentTarget.checked })} />Tell me when there’s a new version</label>
    <p class="hint">Once a day, when there’s a connection, the app asks GitHub for the newest version number. It sends nothing about you or what you keep here.</p>
  </section>
{/if}

<Details href="/planner" label="Choose every model and book yourself" />

<style>
  .again { margin-top: 28px; }
  .change { margin-top: 26px; }
  .needs { grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr)); gap: 14px; }
  .needs button { border: 0; text-align: left; }
  .need { display: flex; flex-direction: column; min-height: 216px; padding: 20px; }
  .need .plate-name { font-size: 26px; text-wrap: balance; }
  .need .plate-note { font-size: 17px; }
  .art { position: absolute; right: 10px; bottom: 8px; }
  .mark { margin-top: auto; padding-top: 16px; font-weight: 650; color: var(--blue); }
  .off { background: transparent; }
  .off .plate { background: #1b2025; box-shadow: inset 0 3px 8px #000; color: var(--on-foam-soft); }
  .off .plate-name { color: var(--on-foam); }
  .off .mark { color: var(--on-foam-soft); font-weight: 500; }
  .off .art { opacity: 0.16; }
  .needs button:hover .plate { filter: brightness(1.06); }

  .load .bar { height: 46px; }
  .fill { height: 100%; min-width: 6px; border-radius: 7px; background: var(--steel); box-shadow: var(--steel-edge); transition: width 0.6s; }
  .load .bar { background: var(--yellow); box-shadow: var(--well); }
  .under { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 14px 30px; margin: 16px 5px 0; }
  .under > div:first-child { flex: 1 1 320px; }
  .under p { font-size: 18px; }
  .under .quiet { margin-top: 2px; font-size: 16px; }
  .load .lines { margin: 16px 5px 0; }

  h2 { margin-bottom: 12px; }
  .size { margin-bottom: 10px; }
  .size button { min-height: 66px; }
  .size b { font-size: 19px; }
  .place { display: flex; flex-wrap: wrap; gap: 4px 16px; align-items: baseline; font-size: 19px; }
  .place + .hint { margin: 2px 0 12px; overflow-wrap: anywhere; }
  .drives { margin: 4px 0 14px; }
  .row { margin-bottom: 12px; }
  .go { display: flex; flex-wrap: wrap; align-items: center; gap: 14px 26px; margin: 36px 0 8px; }
  .big { min-height: 64px; padding: 0 34px; font-size: 23px; border-radius: 10px; }
  .go .lede { flex: 1 1 300px; }
  .total { font-size: 19px; font-weight: 600; }
  .what { flex: 1 1 300px; }
  .amount { white-space: nowrap; }
  .updates { max-width: 640px; margin-top: 14px; }
  .fresh { margin-top: 16px; }
  @media (max-width: 700px) { .need { min-height: 150px; } .need .art { bottom: 2px; right: 6px; transform: scale(0.72); transform-origin: bottom right; } .need .plate-note { max-width: calc(100% - 76px); } .big { width: 100%; } }
</style>
