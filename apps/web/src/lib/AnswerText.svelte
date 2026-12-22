<script lang="ts">
  import { answerBlocks, type Inline } from "$lib/answer";

  /** One answer, drawn from the model's text. `turn` ties the page numbers to that answer's own pages. */
  let { text, sources, turn }: { text: string; sources: number; turn: number } = $props();
  let blocks = $derived(answerBlocks(text, sources));
  let copied = $state(-1);

  async function copy(code: string, index: number): Promise<void> {
    try {
      await navigator.clipboard.writeText(code);
      copied = index;
      setTimeout(() => (copied = -1), 1600);
    } catch {
      copied = -1;
    }
  }
</script>

{#snippet line(parts: Inline[])}
  {#each parts as part}{#if part.kind === "bold"}<b>{part.text}</b>{:else if part.kind === "italic"}<em>{part.text}</em>{:else if part.kind === "code"}<code>{part.text}</code>{:else if part.kind === "cite"}<a class="cite" href="#page-{turn}-{part.n}" aria-label="Page {part.n}">{part.n}</a>{:else}{part.text}{/if}{/each}
{/snippet}

<div class="text">
  {#each blocks as block, index}
    {#if block.kind === "code"}
      <div class="code"><div class="code-top"><span>{block.language || "Code"}</span><button type="button" onclick={() => void copy(block.text, index)}>{copied === index ? "Copied" : "Copy"}</button></div><pre>{block.text}</pre></div>
    {:else if block.kind === "table"}
      <div class="table-wrap"><table><thead><tr>{#each block.head as cell}<th>{@render line(cell)}</th>{/each}</tr></thead><tbody>{#each block.rows as row}<tr>{#each row as cell}<td>{@render line(cell)}</td>{/each}</tr>{/each}</tbody></table></div>
    {:else if block.kind === "ol"}<ol start={block.start}>{#each block.items as item}<li>{@render line(item)}</li>{/each}</ol>
    {:else if block.kind === "ul"}<ul>{#each block.items as item}<li>{@render line(item)}</li>{/each}</ul>
    {:else if block.kind === "h"}<h4>{@render line(block.items[0] ?? [])}</h4>
    {:else}<p>{@render line(block.items[0] ?? [])}</p>{/if}
  {/each}
</div>

<style>
  .text { overflow-wrap: anywhere; }
  p, ol, ul, .code, .table-wrap { margin: 0 0 14px; }
  h4 { margin: 22px 0 8px; font-size: 1.1em; line-height: 1.3; font-weight: 650; }
  h4:first-child { margin-top: 0; }
  ol, ul { padding-left: 1.5em; }
  li { margin-bottom: 8px; white-space: pre-line; }
  code { padding: 1px 5px; border-radius: 4px; background: rgba(16, 32, 46, 0.09); }
  table { font-size: 0.9em; }
  .cite { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 22px; margin: 0 1px 0 4px; padding: 0 5px; border-radius: 4px; background: var(--blue); color: #fff; font-size: 14px; font-weight: 650; line-height: 1; text-decoration: none; vertical-align: 2px; }
  .cite:hover { background: #0f3257; }
  .code { overflow: hidden; border-radius: 8px; background: var(--blue-deep); color: #e9eff4; }
  .code-top { display: flex; justify-content: space-between; align-items: center; padding: 6px 8px 6px 16px; background: rgba(255, 255, 255, 0.08); font-size: 14px; }
  .code-top button { min-height: 30px; padding: 0 12px; border: 0; border-radius: 4px; background: rgba(255, 255, 255, 0.14); color: #fff; font-weight: 600; }
  .code-top button:hover { background: rgba(255, 255, 255, 0.24); }
  .code pre { margin: 0; padding: 14px 16px; overflow-x: auto; font-family: var(--mono); font-size: 14px; line-height: 1.55; overflow-wrap: normal; }
</style>
