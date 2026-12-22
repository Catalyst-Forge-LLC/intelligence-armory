<script lang="ts" module>
  export interface ChatRow { id: string; title: string; updated_at: string; questions: number }
</script>

<script lang="ts">
  import { api } from "$lib/api";

  interface Props {
    chats: ChatRow[];
    current: string;
    onopen: (id: string) => void;
    onnew: () => void;
    onclose: () => void;
    onchange: () => Promise<void>;
    ondeleted: (id: string | null) => void;
  }
  let { chats, current, onopen, onnew, onclose, onchange, ondeleted }: Props = $props();

  let search = $state("");
  let found = $state<ChatRow[] | null>(null);
  let editing = $state("");
  let title = $state("");
  /** The row whose Delete was pressed once. The second press deletes it. */
  let doomed = $state("");
  let error = $state("");
  let ticket = 0;

  function when(iso: string): string {
    const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const days = Math.round((day(new Date()) - day(new Date(iso))) / 86_400_000);
    return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "This week" : days < 31 ? "This month" : "Earlier";
  }
  let groups = $derived.by(() => {
    const out: Array<{ name: string; rows: ChatRow[] }> = [];
    for (const row of found ?? chats) {
      const name = when(row.updated_at);
      if (out.at(-1)?.name === name) out.at(-1)?.rows.push(row);
      else out.push({ name, rows: [row] });
    }
    return out;
  });

  async function find(): Promise<void> {
    const mine = ++ticket;
    const q = search.trim();
    if (!q) {
      found = null;
      return;
    }
    const body = await api<{ chats: ChatRow[] }>(`/api/chats?q=${encodeURIComponent(q)}`).catch(() => null);
    if (mine === ticket && body) found = body.chats;
  }

  async function act(work: () => Promise<unknown>): Promise<void> {
    error = "";
    try {
      await work();
      await onchange();
      await find();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  function rename(row: ChatRow): void {
    const next = title.trim();
    editing = "";
    if (next && next !== row.title) void act(() => api("/api/chats/rename", { method: "POST", body: JSON.stringify({ id: row.id, title: next }) }));
  }

  function remove(id: string): void {
    if (doomed !== id) {
      doomed = id;
      return;
    }
    doomed = "";
    void act(async () => {
      await api("/api/chats/delete", { method: "POST", body: JSON.stringify(id === "all" ? { all: true, confirm: true } : { id }) });
      ondeleted(id === "all" ? null : id);
    });
  }

  function focus(node: HTMLInputElement): void {
    node.focus();
    node.select();
  }
</script>

<aside aria-label="Your chats">
  <div class="top-row"><button class="btn primary small" type="button" onclick={onnew}>New chat</button><button class="btn small" type="button" onclick={onclose}>Hide</button></div>
  {#if chats.length > 5}<input class="search" type="search" aria-label="Search your chats" placeholder="Search your chats" bind:value={search} oninput={() => void find()} />{/if}
  {#if error}<p class="banner bad" role="alert">{error}</p>{/if}
  <div class="list">
    {#each groups as group (group.name)}
      <h3>{group.name}</h3>
      {#each group.rows as row (row.id)}
        <div class="chat-row" class:on={row.id === current}>
          {#if editing === row.id}
            <form onsubmit={(event) => { event.preventDefault(); rename(row); }}><input type="text" aria-label="Name of this chat" maxlength="90" bind:value={title} use:focus onblur={() => rename(row)} onkeydown={(event) => { if (event.key === "Escape") { title = row.title; editing = ""; } }} /></form>
          {:else}
            <button class="open" type="button" aria-current={row.id === current ? "true" : undefined} onclick={() => { doomed = ""; onopen(row.id); }}>{row.title}</button>
            <div class="tools">
              <button type="button" aria-label="Rename {row.title}" onclick={() => { doomed = ""; title = row.title; editing = row.id; }}>Rename</button>
              <button type="button" class:sure={doomed === row.id} aria-label="{doomed === row.id ? "Really delete" : "Delete"} {row.title}" onclick={() => remove(row.id)}>{doomed === row.id ? "Really delete?" : "Delete"}</button>
            </div>
          {/if}
        </div>
      {/each}
    {:else}<p class="quiet none">{found ? "No chat mentions that." : "Chats you have are kept here."}</p>{/each}
  </div>
  {#if chats.length > 1 && !found}<button class="all" class:sure={doomed === "all"} type="button" onclick={() => remove("all")}>{doomed === "all" ? `Really delete all ${chats.length}?` : "Delete all chats"}</button>{/if}
  <p class="quiet note">Saved in your armory, on this drive only.</p>
</aside>

<style>
  aside { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
  .top-row { display: flex; justify-content: space-between; gap: 8px; }
  .search { width: 100%; }
  .list { flex: 1; min-height: 0; margin: 0 -8px; padding: 0 8px; overflow-y: auto; }
  h3 { margin: 14px 0 4px; font-size: 15px; color: var(--faint); font-weight: 600; }
  h3:first-child { margin-top: 0; }
  .chat-row { border-radius: 6px; }
  .chat-row:hover { background: rgba(255, 255, 255, 0.5); }
  .chat-row.on { background: rgba(255, 255, 255, 0.8); }
  .open { display: block; width: 100%; min-height: 40px; padding: 8px 10px; border: 0; background: none; text-align: left; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .on .open { font-weight: 650; }
  .tools { display: none; gap: 4px; padding: 0 6px 6px; }
  .chat-row:is(.on, :hover, :focus-within) .tools { display: flex; }
  .tools button, .all { min-height: 30px; padding: 0 8px; border: 0; border-radius: 4px; background: none; color: var(--blue); font-size: 14px; }
  .tools button:hover, .all:hover { background: rgba(23, 64, 109, 0.12); }
  .all { align-self: flex-start; }
  button.sure { background: var(--red); color: #fff; font-weight: 600; }
  button.sure:hover { background: #7f1813; }
  form input { width: 100%; }
  .none { padding: 8px 0; }
  .note { font-size: 14px; }
</style>
