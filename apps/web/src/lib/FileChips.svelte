<script lang="ts">
  import type { Attachment } from "$lib/attach";

  let { files, onremove }: { files: Attachment[]; onremove?: (id: string) => void } = $props();
  const kind = (name: string) => /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toUpperCase() ?? "TXT";
</script>

<ul class="files" class:dark={onremove !== undefined}>
  {#each files as file (file.id)}
    <li>
      {#if file.kind === "image" && file.data}<img src={file.data} alt="" />{:else}<span class="type" aria-hidden="true">{kind(file.name)}</span>{/if}
      <span class="name">{file.name}</span>
      {#if onremove}<button type="button" aria-label="Take out {file.name}" onclick={() => onremove?.(file.id)}>×</button>{/if}
    </li>
  {/each}
</ul>

<style>
  .files { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0; list-style: none; }
  li { display: flex; align-items: center; gap: 10px; max-width: 280px; height: 48px; padding: 5px 12px 5px 5px; border-radius: 7px; background: rgba(255, 255, 255, 0.7); box-shadow: 0 0 0 1px var(--line); font-size: 16px; }
  .dark li { padding-right: 4px; background: #2a3138; box-shadow: none; color: var(--on-foam); }
  img, .type { flex: none; width: 38px; height: 38px; border-radius: 4px; }
  img { object-fit: cover; }
  .type { display: flex; align-items: center; justify-content: center; background: var(--steel); color: var(--ink); font-size: 12px; font-weight: 700; }
  .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button { flex: none; width: 36px; height: 36px; border: 0; border-radius: 5px; background: none; color: inherit; font-size: 22px; line-height: 1; }
  button:hover { background: rgba(255, 255, 255, 0.16); }
</style>
