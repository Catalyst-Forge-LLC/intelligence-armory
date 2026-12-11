<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import { formatBytes } from "$lib/format";

  interface Item {
    id: string;
    name: string;
    kind: string;
    bytes: number;
    notes: string;
    source: { type: string; git?: Array<{ url: string }>; pip?: string[] };
  }
  interface Issue { path: string; status: string; expected_sha256?: string; actual_sha256?: string; }
  interface Report {
    ok: boolean;
    checked_at?: string;
    checked: number;
    passed: number;
    missing: Issue[];
    changed: Issue[];
    extra: Issue[];
  }

  let items = $state<Item[]>([]);
  let report = $state<Report | null>(null);
  let error = $state("");
  let status = $state("");
  let busy = $state(false);

  onMount(async () => {
    try {
      const catalog = await api<{ items: Item[] }>("/api/catalog");
      items = catalog.items.filter((item) => item.kind === "runtime" || item.kind === "repo");
      report = await api<Report | null>("/api/verify");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  });

  async function verify(): Promise<void> {
    busy = true;
    error = "";
    status = "";
    try {
      const next = await api<Report | null>("/api/verify", { method: "POST", body: "{}" });
      if (!next) throw new Error("Verify returned no report.");
      report = next;
      status = next.ok
        ? `Verification finished at ${next.checked_at ?? "just now"}. ${next.passed} of ${next.checked} files match.`
        : `Verification finished with problems. ${next.missing.length} missing, ${next.changed.length} changed, ${next.extra.length} extra.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>Runtimes & verification</h1>
    <p class="lede">Engines, mirrors, binaries, and wheels archived next to the weights. Verification re-hashes <span class="mono">manifests/SHA256SUMS</span> and reports missing, changed, and extra files. A mismatch keeps the file.</p>
  </div>
  <button class="btn primary" disabled={busy} onclick={verify}>{busy ? "Hashing…" : "Verify armory"}</button>
</div>

{#if error}<p class="error">{error}</p>{/if}
{#if status}<p class="notice">{status}</p>{/if}

{#if report}
  <section class="stats">
    <div class="stat"><div class="k">Result</div><div class="v" class:ok={report.ok} class:error={!report.ok}>{report.ok ? "clean" : "failed"}</div></div>
    <div class="stat"><div class="k">Passed</div><div class="v">{report.passed} / {report.checked}</div></div>
    <div class="stat"><div class="k">Missing</div><div class="v">{report.missing.length}</div></div>
    <div class="stat"><div class="k">Changed / extra</div><div class="v">{report.changed.length} / {report.extra.length}</div></div>
  </section>
  {#if report.missing.length || report.changed.length || report.extra.length}
    <div class="table-wrap" style="margin-bottom: 16px">
      <table>
        <thead><tr><th>Status</th><th>Path</th><th>Hash</th></tr></thead>
        <tbody>
          {#each [...report.missing, ...report.changed, ...report.extra] as issue}
            <tr>
              <td class="mono">{issue.status}</td>
              <td class="path">{issue.path}</td>
              <td class="path">{issue.actual_sha256 ?? issue.expected_sha256 ?? ""}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
{:else}
  <p class="empty">No verify report yet. The manifest starts empty, so the first run reports archived files as extra until a download records them.</p>
{/if}

<div class="table-wrap">
  <table>
    <thead><tr><th>Runtime</th><th>Kind</th><th>Size</th><th>How it is archived</th></tr></thead>
    <tbody>
      {#each items as item (item.id)}
        <tr>
          <td>
            <div>{item.name}</div>
            <div class="path">{item.id}</div>
          </td>
          <td class="mono">{item.kind}</td>
          <td class="num">{formatBytes(item.bytes)}</td>
          <td class="path">{item.notes}</td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
