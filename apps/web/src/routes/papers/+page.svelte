<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/api";
  import { ACCEPT } from "$lib/attach";
  import { formatShort } from "$lib/format";
  import { fetchPaper, paperUrl, SHELVES, type Paper, type Shelf } from "$lib/papers";

  let papers = $state<Paper[]>([]);
  let folder = $state("");
  let loaded = $state(false);
  let shelf = $state<Shelf | "">("");
  let error = $state("");
  let saving = $state("");
  let dragging = $state(false);
  let chooser = $state<HTMLInputElement>();
  let editing = $state("");
  let title = $state("");
  /** The row whose Delete was pressed once. The second press deletes it. */
  let doomed = $state("");
  let note = $state<{ id: string; title: string; text: string } | null>(null);
  let noteAt = $state<HTMLElement>();

  let shown = $derived(shelf ? papers.filter((paper) => paper.shelf === shelf) : papers);
  let open = $derived(SHELVES.find((row) => row.id === shelf));
  const count = (id: Shelf) => papers.filter((paper) => paper.shelf === id).length;
  const kind = (name: string) => /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toUpperCase() ?? "FILE";
  const stem = (name: string) => name.replace(/\.[a-z0-9]{1,8}$/i, "");
  const isNote = (paper: Paper) => /\.txt$/i.test(paper.name) && paper.bytes < 200_000;
  /** What Ask can read. The rest can still be kept and opened. */
  const readable = (name: string) => /\.(?:jpe?g|png|webp|gif|bmp)$/i.test(name) || ACCEPT.split(",").some((ending) => ending.startsWith(".") && name.toLowerCase().endsWith(ending));
  const place = (id: Shelf) => SHELVES.find((row) => row.id === id)?.name ?? "Not sorted";
  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

  function say(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  async function load(): Promise<void> {
    const body = await api<{ folder: string; papers: Paper[] }>("/api/papers");
    papers = body.papers;
    folder = body.folder;
    loaded = true;
  }

  async function act(work: () => Promise<unknown>): Promise<boolean> {
    error = "";
    try {
      await work();
      await load();
      return true;
    } catch (err) {
      error = say(err);
      await load().catch(() => undefined);
      return false;
    }
  }

  async function add(list: Iterable<File> | null | undefined): Promise<void> {
    const picked = Array.from(list ?? []);
    if (picked.length === 0 || saving) return;
    const to = shelf || "loose";
    const failed: string[] = [];
    error = "";
    for (const [index, file] of picked.entries()) {
      saving = picked.length > 1 ? `Saving ${index + 1} of ${picked.length}…` : "Saving…";
      try {
        const response = await fetch(`/api/papers/add?shelf=${to}&name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
        if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "It wasn’t saved.");
      } catch (err) {
        // A dropped folder arrives as a file nobody can read.
        failed.push(`${file.name}: ${err instanceof TypeError ? "It couldn’t be read. If it’s a folder, open it and drop the files inside." : say(err)}`);
      }
    }
    saving = "";
    await load().catch((err) => failed.push(say(err)));
    error = failed.join(" ");
  }

  onMount(() => {
    void load().catch((err) => { error = say(err); });
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      dragging = true;
    };
    const leave = (event: DragEvent) => { if (!event.relatedTarget) dragging = false; };
    const drop = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      dragging = false;
      void add(event.dataTransfer.files);
    };
    // A file put in the folder by hand shows up on the way back.
    const back = () => { if (!saving) void load().catch(() => undefined); };
    addEventListener("dragover", over);
    addEventListener("dragleave", leave);
    addEventListener("drop", drop);
    addEventListener("focus", back);
    return () => {
      removeEventListener("dragover", over);
      removeEventListener("dragleave", leave);
      removeEventListener("drop", drop);
      removeEventListener("focus", back);
    };
  });

  function pick(id: Shelf): void {
    shelf = shelf === id ? "" : id;
    doomed = "";
    editing = "";
  }

  function rename(paper: Paper): void {
    // Enter closes the box, which also counts as leaving it.
    if (editing !== paper.id) return;
    const next = title.trim();
    editing = "";
    if (next && next !== stem(paper.name)) void act(() => api("/api/papers/move", { method: "POST", body: JSON.stringify({ id: paper.id, name: next }) }));
  }

  function move(paper: Paper, to: string): void {
    if (to !== paper.shelf) void act(() => api("/api/papers/move", { method: "POST", body: JSON.stringify({ id: paper.id, shelf: to }) }));
  }

  function remove(paper: Paper): void {
    if (doomed !== paper.id) {
      doomed = paper.id;
      return;
    }
    doomed = "";
    void act(() => api("/api/papers/delete", { method: "POST", body: JSON.stringify({ id: paper.id }) }));
  }

  async function write(paper?: Paper): Promise<void> {
    error = "";
    try {
      note = paper ? { id: paper.id, title: stem(paper.name), text: await (await fetchPaper(paper.id)).text() }
        : { id: "", title: shelf === "contacts" ? "Emergency contacts" : "", text: shelf === "contacts" ? "Family\n\nDoctor\n\nVet\n\nNeighbor with a key\n\nWhere we meet if we can’t get home\n" : "" };
      setTimeout(() => noteAt?.scrollIntoView({ block: "nearest" }));
    } catch (err) {
      error = say(err);
    }
  }

  async function saveNote(): Promise<void> {
    const body = note;
    if (!body) return;
    if (await act(() => api("/api/papers/note", { method: "POST", body: JSON.stringify({ ...body, shelf: shelf || "loose" }) }))) note = null;
  }

  function focus(node: HTMLInputElement): void {
    node.focus();
    node.select();
  }
</script>

{#if dragging}<div class="drop" aria-hidden="true"><p>Drop it to keep it{open ? ` in ${open.name}` : ""}</p></div>{/if}

<div class="head"><h1>Your papers</h1></div>
<p class="lede intro">The things you’d hate to need and not have. Keep copies here, and they’re with you when the internet isn’t.</p>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}

<section class="foam case" aria-label="Where to keep them">
  <div class="plates shelves">
    {#each SHELVES as row (row.id)}
      <button type="button" class="pit" class:on={shelf === row.id} aria-pressed={shelf === row.id} onclick={() => pick(row.id)}>
        <span class="plate"><b class="plate-name">{row.name}</b><span class="plate-note">{row.note}</span><span class="held">{count(row.id) === 0 ? "Nothing yet" : count(row.id) === 1 ? "1 paper" : `${count(row.id)} papers`}</span></span>
      </button>
    {/each}
  </div>
  <div class="on-foam adding">
    <button class="btn yellow" type="button" disabled={saving !== ""} onclick={() => chooser?.click()}>{saving || (open ? `Add to ${open.name}` : "Add papers")}</button>
    <button class="btn" type="button" onclick={() => void write()}>Write a note</button>
    <input class="sr-only" type="file" multiple tabindex="-1" aria-hidden="true" bind:this={chooser} onchange={(event) => { const picked = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void add(picked); }} />
    <p class="quiet">Or drop files anywhere on this page. Photos and scans are fine.</p>
  </div>
</section>

{#if note}
  <section class="section note" bind:this={noteAt}>
    <form onsubmit={(event) => { event.preventDefault(); void saveNote(); }}>
      {#if note.id}<h2>{note.title}</h2>{:else}<label class="field">Name of the note<input type="text" maxlength="100" placeholder="Emergency contacts" bind:value={note.title} /></label>{/if}
      <label class="field">What it says<textarea rows="10" bind:value={note.text}></textarea></label>
      <div class="actions"><button class="btn primary" type="submit" disabled={!note.text.trim()}>Save note</button><button class="btn" type="button" onclick={() => (note = null)}>Cancel</button></div>
    </form>
  </section>
{/if}

<section class="section">
  <div class="list-head"><h2>{open ? open.name : "Everything"}</h2>{#if shelf}<button class="link" type="button" onclick={() => (shelf = "")}>Show everything</button>{:else if papers.length > 1}<a class="btn small" href="/ask?look=papers">Ask about them all</a>{/if}</div>
  {#if loaded && shown.length === 0}
    <p class="lede">{open ? `Nothing here yet. Good things to keep: ${open.note.charAt(0).toLowerCase()}${open.note.slice(1)}.` : "Nothing here yet. Start with whatever you’d reach for first: a prescription, the insurance policy, the vet’s number."}</p>
  {/if}
  <ul class="rows">
    {#each shown as paper (paper.id)}
      <li>
        <span class="type" aria-hidden="true">{kind(paper.name)}</span>
        <div class="what">
          {#if editing === paper.id}
            <form onsubmit={(event) => { event.preventDefault(); rename(paper); }}><input type="text" aria-label="New name" maxlength="100" bind:value={title} use:focus onblur={() => rename(paper)} onkeydown={(event) => { if (event.key === "Escape") { title = stem(paper.name); editing = ""; } }} /></form>
          {:else}
            <a href={paperUrl(paper.id)} target="_blank" rel="noopener">{stem(paper.name)}</a>
          {/if}
          <small>{shelf ? "" : `${place(paper.shelf)}, `}{formatShort(paper.bytes)}, {day(paper.updated_at)}</small>
        </div>
        <div class="tools">
          {#if readable(paper.name)}<a class="link" href="/ask?paper={encodeURIComponent(paper.id)}">Ask about it</a>{/if}
          {#if isNote(paper)}<button class="link" type="button" aria-label="Edit {paper.name}" onclick={() => void write(paper)}>Edit</button>{/if}
          <button class="link" type="button" aria-label="Rename {paper.name}" onclick={() => { doomed = ""; title = stem(paper.name); editing = paper.id; }}>Rename</button>
          <select aria-label="Move {paper.name}" value={paper.shelf} onchange={(event) => move(paper, event.currentTarget.value)}>
            {#if paper.shelf === "loose"}<option value="loose">Not sorted</option>{/if}
            {#each SHELVES as row}<option value={row.id}>{row.name}</option>{/each}
          </select>
          <button class="link" class:sure={doomed === paper.id} type="button" aria-label="{doomed === paper.id ? "Really delete" : "Delete"} {paper.name}" onclick={() => remove(paper)}>{doomed === paper.id ? "Really delete?" : "Delete"}</button>
        </div>
      </li>
    {/each}
  </ul>
</section>

{#if loaded}
  <section class="section privacy">
    <h2>Who can see them</h2>
    <p>They stay on your drive, and only this computer can open them through the app. They’re ordinary files, though, and <b>not locked with a password</b>. Anyone who has the drive can read them, so lock the drive itself if you carry it around. On Windows Pro, BitLocker does that.</p>
    <p><b>Take it</b> leaves your papers out unless you say otherwise. If you ask a question about a paper, what it says is saved with that chat until you delete the chat.</p>
    <p class="quiet">Kept in {folder}</p>
  </section>
{/if}

<style>
  .intro { margin: 0 0 22px; font-size: 18px; }
  .shelves { grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); }
  .shelves .pit { border: 0; text-align: left; }
  .shelves .plate { display: flex; flex-direction: column; min-height: 128px; }
  .shelves .pit:hover .plate { filter: brightness(1.06); }
  .shelves .pit.on { box-shadow: 0 0 0 3px #fff, var(--pit); }
  .held { margin-top: auto; padding-top: 12px; color: var(--blue); font-weight: 650; }
  .adding { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; margin: 18px 5px 0; }
  .adding .quiet { flex: 1 1 260px; margin: 0; }
  .list-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 22px; }
  .rows { margin: 14px 0 0; padding: 0; list-style: none; }
  .rows li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 12px 0; border-top: 1px solid var(--line); }
  .type { flex: none; display: flex; align-items: center; justify-content: center; width: 48px; height: 48px; border-radius: 6px; background: var(--steel); box-shadow: var(--steel-edge); font-size: 13px; font-weight: 700; }
  .what { flex: 1 1 260px; min-width: 0; }
  .what a { color: var(--ink); font-size: 19px; font-weight: 620; overflow-wrap: anywhere; text-decoration: none; }
  .what a:hover { text-decoration: underline; }
  .what small { display: block; color: var(--faint); font-size: 15px; }
  .what input { width: 100%; }
  .tools { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
  .link { display: inline-flex; align-items: center; min-height: 40px; padding: 0 9px; border: 0; border-radius: 5px; background: none; color: var(--blue); font-size: 16px; font-weight: 600; text-decoration: none; }
  .link:hover { background: rgba(23, 64, 109, 0.12); }
  .link.sure { background: var(--red); color: #fff; }
  .tools select { width: auto; min-height: 40px; font-size: 16px; }
  .note form { display: flex; flex-direction: column; gap: 16px; max-width: 760px; }
  .note textarea { width: 100%; padding: 12px 14px; border: 1px solid var(--line); border-radius: 6px; background: #f3f7f9; color: var(--ink); font: inherit; font-weight: 400; line-height: 1.5; resize: vertical; }
  .note .actions { display: flex; gap: 12px; }
  .privacy p { max-width: 70ch; margin: 10px 0 0; }
  .privacy .quiet { overflow-wrap: anywhere; }
  .drop { position: fixed; inset: 0; z-index: 50; display: flex; align-items: center; justify-content: center; background: rgba(16, 32, 46, 0.78); color: #fff; font-size: 30px; font-weight: 640; pointer-events: none; }
</style>
