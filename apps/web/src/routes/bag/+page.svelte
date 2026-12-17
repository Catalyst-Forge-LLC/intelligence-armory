<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import { formatBytes } from "$lib/format";
  import { Briefcase } from "@lucide/svelte";

  interface Row { id: string; name: string; bytes: number; tier?: string }
  interface Bag {
    target: { label: string; bytes: number };
    recipe: { models: Row[]; packs: Row[]; totals: { free_bytes: number } };
    missing?: string[];
  }

  const tiers: Record<string, string> = { K0: "Pocket", K1: "Practical", K2: "Deep", K3: "Archive" };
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
        ? `Preview only. ${body.missing.length} files are not on disk yet. Nothing was copied.`
        : `Copied to ${body.dest}.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
</script>

<section class="page-head">
  <div>
    <h1><Briefcase size={26} strokeWidth={1.75} aria-hidden="true" /> Bag</h1>
    <p class="lede">A folder of the same small selection a stick would carry. The source files stay where they are.</p>
  </div>
</section>

{#if error}<p class="error">{error}</p>{/if}

<section class="panel">
  <div class="row">
    {#each ["16gb", "32gb", "64gb"] as size}
      <button class="chip" class:on={stick === size} onclick={() => { stick = size; void plan(); }}>{size.replace("gb", " GB")}</button>
    {/each}
  </div>
  {#if bag}
    <p>{bag.target.label.replace(/(\d+)gb\b/, "$1 GB")}. {formatBytes(bag.recipe.totals.free_bytes)} left free.</p>
    <h2>Models</h2>
    <ul>
      {#each bag.recipe.models as row}<li>{row.name} · {formatBytes(row.bytes)}</li>{/each}
    </ul>
    <h2>Packs</h2>
    <ul>
      {#each bag.recipe.packs as row}<li>{tiers[row.tier ?? ""] ?? row.tier} · {row.name} · {formatBytes(row.bytes)}</li>{/each}
    </ul>
  {/if}
  <form onsubmit={preview}>
    <label class="field">Folder to preview
      <input type="text" bind:value={dest} placeholder="A folder outside this archive" />
    </label>
    <button class="btn primary" type="submit">Preview the copy</button>
  </form>
  {#if note}<p>{note}</p>{/if}
</section>
