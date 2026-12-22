<script lang="ts">
  import { onMount } from "svelte";
  import TakeTabs from "$lib/TakeTabs.svelte";
  import { api } from "$lib/api";
  import CarryCase from "$lib/CarryCase.svelte";
  import { formatShort } from "$lib/format";

  interface Row { id: string; name: string; bytes: number; tier?: string }
  interface Bag {
    target: { label: string; bytes: number };
    recipe: { models: Row[]; packs: Row[]; totals: { free_bytes: number } };
    missing?: string[];
  }

  let stick = $state("16gb");
  let bag = $state<Bag | null>(null);
  let dest = $state("");
  let note = $state("");
  let error = $state("");

  async function plan(): Promise<void> {
    error = "";
    bag = await api<Bag>("/api/bag/plan", { method: "POST", body: JSON.stringify({ stick }) });
  }

  onMount(() => {
    void plan().catch((err) => { error = err instanceof Error ? err.message : String(err); });
  });

  async function preview(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    note = "";
    try {
      const body = await api<{ dry_run: boolean; missing: string[]; dest: string }>("/api/bag/write", {
        method: "POST",
        body: JSON.stringify({ stick, to: dest, dryRun: true }),
      });
      note = body.dry_run
        ? body.missing.length === 0
          ? "Everything is ready to copy. Nothing was copied yet."
          : `${body.missing.length} of these ${body.missing.length === 1 ? "files isn’t" : "files aren’t"} on this computer yet. Nothing was copied.`
        : `Copied to ${body.dest}.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function choose(size: string): Promise<void> {
    stick = size;
    try {
      await plan();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<TakeTabs />

<div class="head">
  <h1>{bag ? `A bag with ${bag.recipe.models.length} ${bag.recipe.models.length === 1 ? "model" : "models"} and ${bag.recipe.packs.length} ${bag.recipe.packs.length === 1 ? "book" : "books and maps"}` : "Pack a bag"}</h1>
  <div class="actions">
    <div class="choices slim" role="group" aria-label="Size of the drive">
      {#each ["16gb", "32gb", "64gb"] as size}
        <button type="button" class:on={stick === size} aria-pressed={stick === size} onclick={() => void choose(size)}>{size.replace("gb", " GB")}</button>
      {/each}
    </div>
  </div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}

{#if bag}
  <CarryCase models={bag.recipe.models} packs={bag.recipe.packs} free={bag.recipe.totals.free_bytes} />
{/if}

<div class="columns section">
  <div>
    <h2>What a bag is for</h2>
    <p class="lede">A bag is a small copy of the armory on a drive you can hand to someone or keep with your things. It needs a computer to plug into. To start a computer from the drive itself, build a <a href="/usb">stick</a>.</p>
  </div>
  <div>
    <h2>Check it before you copy</h2>
    <form class="row" onsubmit={preview}>
      <label class="field grow">Where the bag will go
        <input type="text" bind:value={dest} placeholder="A folder on another drive" />
      </label>
      <button class="btn primary" type="submit" disabled={!dest.trim()}>Check it</button>
    </form>
    {#if note}<p class="after" role="status">{note}</p>{/if}
    <p class="hint after">To copy it, run <code>ia bag --stick {stick} --to {dest.trim() || "<folder>"}</code></p>
  </div>
</div>

<style>
  .choices { min-width: min(100%, 300px); }
  h2 + .lede, h2 + form { margin-top: 8px; }
  .after { margin-top: 12px; }
</style>
