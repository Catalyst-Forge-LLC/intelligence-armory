<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import CopyText from "$lib/CopyText.svelte";
  import { formatBytes, shortenMiddle } from "$lib/format";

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
  let loaded = $state(false);

  function issueLabel(status: string): string {
    if (status === "missing") return "Missing";
    if (status === "changed") return "Changed";
    if (status === "extra") return "Extra";
    return status;
  }

  function issueTone(status: string): string {
    if (status === "missing" || status === "changed") return "bad";
    if (status === "extra") return "warn";
    return "";
  }

  onMount(async () => {
    try {
      const catalog = await api<{ items: Item[] }>("/api/catalog");
      items = catalog.items.filter((item) => item.kind === "runtime" || item.kind === "repo");
      report = await api<Report | null>("/api/verify");
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loaded = true;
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
  <div class="page-actions">
    <button class="btn primary" type="button" disabled={busy} onclick={verify}>{busy ? "Hashing…" : "Verify armory"}</button>
  </div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}
{#if status}<p class="notice" role="status">{status}</p>{/if}

{#if !loaded}
  <p class="empty-panel">Loading runtimes…</p>
{:else}
  {#if report}
    <section class="stats">
      <div class="stat">
        <div class="k">Result</div>
        <div class="v"><span class="badge" class:good={report.ok} class:bad={!report.ok}>{report.ok ? "Clean" : "Failed"}</span></div>
      </div>
      <div class="stat"><div class="k">Passed</div><div class="v">{report.passed} / {report.checked}</div></div>
      <div class="stat"><div class="k">Missing</div><div class="v">{report.missing.length}</div></div>
      <div class="stat"><div class="k">Changed / extra</div><div class="v">{report.changed.length} / {report.extra.length}</div></div>
    </section>
    {#if report.missing.length || report.changed.length || report.extra.length}
      <div class="table-wrap follow">
        <table class="data verify">
          <caption class="sr-only">Verification problems</caption>
          <colgroup>
            <col class="c-status" />
            <col class="c-path" />
            <col class="c-hash" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Status</th>
              <th scope="col">Path</th>
              <th scope="col">Hash</th>
            </tr>
          </thead>
          <tbody>
            {#each [...report.missing, ...report.changed, ...report.extra] as issue}
              {@const hash = issue.actual_sha256 ?? issue.expected_sha256 ?? ""}
              <tr>
                <td><span class="badge {issueTone(issue.status)}">{issueLabel(issue.status)}</span></td>
                <td><CopyText text={issue.path} label="Copy path" /></td>
                <td>
                  {#if hash}
                    <CopyText text={hash} display={shortenMiddle(hash)} label="Copy hash" />
                  {:else}
                    <span class="progress-quiet">—</span>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {:else}
    <p class="empty-panel">No verify report yet. The manifest starts empty, so the first run reports archived files as extra until a download records them.</p>
  {/if}

  <div class="table-wrap">
    <table class="data runtimes">
      <caption class="sr-only">Runtimes in the catalog</caption>
      <colgroup>
        <col class="c-name" />
        <col class="c-kind" />
        <col class="c-size" />
        <col class="c-notes" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Runtime</th>
          <th scope="col">Kind</th>
          <th scope="col">Size</th>
          <th scope="col">How it is archived</th>
        </tr>
      </thead>
      <tbody>
        {#each items as item (item.id)}
          <tr>
            <td>
              <div>{item.name}</div>
              <CopyText text={item.id} label="Copy catalog id" />
            </td>
            <td class="mono">{item.kind}</td>
            <td class="num">{formatBytes(item.bytes)}</td>
            <td class="notes">{item.notes}</td>
          </tr>
        {:else}
          <tr><td colspan="4" class="empty">No runtimes in the catalog.</td></tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
