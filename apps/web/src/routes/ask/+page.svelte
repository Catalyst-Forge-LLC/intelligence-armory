<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { goto } from "$app/navigation";
  import { page } from "$app/stores";
  import { api } from "$lib/api";
  import { jsonLines } from "$lib/answer";
  import AnswerText from "$lib/AnswerText.svelte";
  import ChatList, { type ChatRow } from "$lib/ChatList.svelte";
  import { ACCEPT, MAX_FILES, readAttachment, type Attachment } from "$lib/attach";
  import FileChips from "$lib/FileChips.svelte";
  import Details from "$lib/Details.svelte";
  import Picture from "$lib/Picture.svelte";
  import { packPurpose, shortName } from "$lib/purpose";
  import { fetchPaper, type Paper } from "$lib/papers";
  import { readAllPapers } from "$lib/all-papers";

  interface Model { id: string; name: string; where: "armory" | "running" | "ollama"; suits: boolean; sees: boolean }
  interface Status {
    models: Model[];
    model: Model | null;
    books: Array<{ id: string; name: string; kind: string }>;
  }
  interface Source { n: number; title: string; book: string; passage: string; url: string | null; attribution: string | null }
  interface Done { grounded: boolean; answered: boolean; cited: number[]; model: string | null; withheld?: boolean; stray?: string[]; searched?: boolean; papers?: boolean }
  type Event =
    | { type: "status"; text: string }
    | { type: "sources"; sources: Source[]; medical: boolean; animal?: boolean; library_error: string | null; partial?: string[]; caution?: Turn["caution"] }
    | { type: "token"; text: string }
    | { type: "thinking"; text: string }
    | ({ type: "done" } & Done)
    | { type: "error"; error: string };
  interface Turn {
    id: number;
    question: string;
    answer: string;
    status: string;
    sources: Source[] | null;
    medical: boolean;
    /** The one who is unwell is an animal. */
    animal?: boolean;
    libraryError: string | null;
    files: Attachment[];
    /** Files too long to read whole. */
    partial: string[];
    caution: "eating" | "health" | null;
    /** Looked through every paper. */
    papers: boolean;
    /** Papers with no words to read, such as photos and scans. */
    unread: string[];
    done: Done | null;
    /** What the model worked through first. Shown live, not saved. */
    thinking: string;
    /** Seconds spent thinking, once the answer begins. */
    thought: number | null;
    started: number;
    error: string;
    stopped: boolean;
  }

  let status = $state<Status | null>(null);
  let hasMap = $state(false);
  let refreshDue = $state(false);
  let question = $state("");
  let model = $state("");
  let turns = $state<Turn[]>([]);
  let error = $state("");
  let opening = $state("");
  let stop: AbortController | null = null;
  let box = $state<HTMLTextAreaElement>();
  let log = $state<HTMLElement>();
  let count = 0;
  let chatId = $state("");
  let chats = $state<ChatRow[]>([]);
  let panel = $state(false);
  type Look = "books" | "papers" | "model";
  let look = $state<Look>("books");
  let think = $state(false);
  let clock = $state(Date.now());
  let copied = $state(0);
  /** Attached to the next question. They stay until taken out, so "and the second page?" still works. */
  let files = $state<Attachment[]>([]);
  let reading = $state(0);
  let trouble = $state<string[]>([]);
  let papers = $state<Paper[]>([]);
  let dragging = $state(false);
  let chooser = $state<HTMLInputElement>();

  let busy = $derived(turns.some((turn) => !turn.done && !turn.error && !turn.stopped));
  let empty = $derived(status !== null && status.models.length === 0 && status.books.length === 0);
  let chosen = $derived(status?.models.find((row) => row.id === model) ?? status?.model ?? null);
  let blind = $derived(files.some((file) => file.kind === "image") && chosen !== null && !chosen.sees);
  let seer = $derived(status?.models.find((row) => row.sees && row.suits) ?? null);
  const ideas = [
    { need: /zimgit_water|ready_gov|appropedia/, text: "How do I store drinking water?" },
    { need: /medline|mdwiki|medicine/, text: "How do I treat a minor burn?" },
    { need: /wikivet/, text: "What are the signs of heatstroke in a dog?" },
    { need: /ifixit/, text: "How do I replace a phone battery?" },
    { need: /wikipedia_en_all/, text: "How does a solar still work?" },
    { need: /devdocs|python|stackoverflow/, text: "How do I read a file line by line in Python?" },
  ];
  let places = $derived.by(() => {
    const out: Array<[Look, string]> = [];
    if (status && status.books.length > 0) out.push(["books", "My books"]);
    if (papers.length > 0) out.push(["papers", "My papers"]);
    if (status?.model && out.length > 0) out.push(["model", "Just the model"]);
    return out;
  });
  let suggestions = $derived(ideas.filter((idea) => status?.books.some((book) => idea.need.test(book.id))).slice(0, 3));

  onMount(() => {
    void api<Status>("/api/ask").then((body) => {
      status = body;
      // The model picked last time may be gone, or on another drive.
      if (!body.models.some((row) => row.id === model)) model = "";
    }).catch((err) => { error = say(err); });
    void api<{ archives: Array<{ present: boolean }> }>("/api/maps").then((body) => { hasMap = body.archives.some((map) => map.present); }).catch(() => undefined);
    void api<{ due: boolean }>("/api/kit/refresh").then((body) => { refreshDue = body.due; }).catch(() => undefined);
    look = remembered("ia-ask-look") === "model" || remembered("ia-ask-books") === "no" ? "model" : "books";
    const all = $page.url.searchParams.get("look") === "papers";
    if (all) {
      void goto("/ask", { replaceState: true, keepFocus: true, noScroll: true });
      look = "papers";
    }
    void api<{ papers: Paper[] }>("/api/papers").then((body) => { papers = body.papers; }).catch(() => undefined).finally(() => { if (papers.length === 0 && look === "papers") look = "books"; });
    const paper = $page.url.searchParams.get("paper");
    if (paper) {
      void goto("/ask", { replaceState: true, keepFocus: true, noScroll: true });
      void bring(paper);
    }
    void loadChats().then(() => { panel = chats.length > 0 && innerWidth >= 1280 && remembered("ia-chats-open") !== "no"; });
    think = remembered("ia-ask-think") === "yes";
    model = remembered("ia-ask-model") ?? "";
    // A file dropped anywhere is attached. Left alone, the browser would open it over the chat.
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
      void attach(event.dataTransfer.files);
    };
    addEventListener("dragover", over);
    addEventListener("dragleave", leave);
    addEventListener("drop", drop);
    const timer = setInterval(() => { if (busy) clock = Date.now(); }, 500);
    return () => {
      clearInterval(timer);
      removeEventListener("dragover", over);
      removeEventListener("dragleave", leave);
      removeEventListener("drop", drop);
      stop?.abort();
    };
  });

  /** "Ask about it" on the Papers screen brings the paper along. */
  async function bring(id: string): Promise<void> {
    if (!id) return;
    trouble = [];
    reading += 1;
    try {
      const file = await fetchPaper(id);
      reading -= 1;
      await attach([file]);
    } catch (err) {
      reading -= 1;
      trouble = [say(err)];
    }
  }

  // The address names the chat, so Back, a reload and the Ask tab all do what they say.
  let wanted = $derived($page.url.searchParams.get("chat") ?? "");
  $effect(() => {
    const id = wanted;
    untrack(() => {
      if (id === chatId) return;
      if (id) void openChat(id);
      else reset();
    });
  });

  function remembered(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function remember(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Private windows may refuse.
    }
  }

  /** Papers are chosen each time, so a question meant for the books never lands in them by habit. */
  function lookIn(where: Look): void {
    look = where;
    if (where === "papers") return;
    remember("ia-ask-look", where);
    remember("ia-ask-books", where === "books" ? "yes" : "no");
  }

  /** The reader's own words, not a page from a book. */
  const own = (source: Source) => /^Your (?:file|papers)\b/.test(source.book);

  function showPanel(open: boolean): void {
    panel = open;
    remember("ia-chats-open", open ? "yes" : "no");
  }

  async function loadChats(): Promise<void> {
    chats = await api<{ chats: ChatRow[] }>("/api/chats").then((body) => body.chats, () => chats);
  }

  function reset(): void {
    stop?.abort();
    turns = [];
    chatId = "";
    error = "";
    files = [];
    trouble = [];
  }

  async function attach(list: Iterable<File> | null | undefined): Promise<void> {
    trouble = [];
    for (const file of Array.from(list ?? [])) {
      if (files.length + reading >= MAX_FILES) {
        trouble.push(`You can attach ${MAX_FILES} files at a time.`);
        break;
      }
      reading += 1;
      try {
        files.push(await readAttachment(file));
      } catch (err) {
        trouble.push(say(err));
      } finally {
        reading -= 1;
      }
    }
    box?.focus({ preventScroll: true });
  }

  function pasted(event: ClipboardEvent): void {
    // Copying from Word or a web page brings a picture of the text along. The words are what was meant.
    if (!event.clipboardData?.files.length || event.clipboardData.types.includes("text/plain")) return;
    event.preventDefault();
    void attach(event.clipboardData.files);
  }

  async function newChat(): Promise<void> {
    reset();
    if (innerWidth < 900) panel = false;
    if (wanted) await goto("/ask", { keepFocus: true });
    await tick();
    box?.focus();
  }

  async function openChat(id: string): Promise<void> {
    stop?.abort();
    error = "";
    try {
      const chat = await api<{ id: string; turns: Array<Partial<Turn> & { question: string; answer: string }> }>("/api/chats/open", { method: "POST", body: JSON.stringify({ id }) });
      chatId = chat.id;
      // Each file is saved once, with the question it arrived with.
      const saved = new Map(chat.turns.flatMap((row) => row.files ?? []).filter((file) => file.text || file.data).map((file) => [file.id, file]));
      turns = chat.turns.map((row) => ({ ...blank(row.question), ...row, files: (row.files ?? []).flatMap((file) => saved.get(file.id) ?? []), id: ++count, stopped: row.stopped || !(row.done || row.error) }));
      files = [...(turns.at(-1)?.files ?? [])];
      trouble = [];
      if (wanted !== id) await goto(`/ask?chat=${id}`, { keepFocus: true });
      if (innerWidth < 900) panel = false;
      await tick();
      log?.scrollTo({ top: log.scrollHeight });
    } catch (err) {
      reset();
      error = say(err);
    }
  }

  function blank(asked: string): Turn {
    return { id: ++count, question: asked, answer: "", status: "", sources: null, medical: false, animal: false, libraryError: null, files: [], partial: [], caution: null, papers: false, unread: [], done: null, error: "", stopped: false, thinking: "", thought: null, started: Date.now() };
  }

  /** Saved when a question is asked and again when it ends, so a closed window loses nothing but the last words. */
  async function save(id: string, rows: Turn[]): Promise<void> {
    if (!id || rows.length === 0) return;
    const seen = new Set<string>();
    const kept = rows.map(({ question, answer, sources, medical, animal, libraryError, files, partial, caution, papers, unread, done, error, stopped, thought }) => ({
      question, answer, sources, medical, animal, libraryError, partial, caution, papers, unread, done, error, stopped, thought,
      files: files.map((file) => {
        if (seen.has(file.id)) return { id: file.id, name: file.name, kind: file.kind };
        seen.add(file.id);
        return file;
      }),
    }));
    try {
      await api("/api/chats/save", { method: "POST", body: JSON.stringify({ id, turns: kept }) });
      await loadChats();
    } catch (err) {
      error = `This chat couldn’t be saved. ${say(err)}`;
    }
  }

  function newId(): string {
    return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function say(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  async function send(text: string): Promise<void> {
    const asked = text.trim();
    if (!asked || busy || reading > 0 || blind) return;
    question = "";
    error = "";
    const history = turns.filter((turn) => turn.done?.answered).slice(-8).map((turn) => ({ question: turn.question, answer: turn.answer }));
    // Asked but not answered still says who the question is about.
    const earlier = turns.slice(-4).map((turn) => turn.question);
    turns.push(blank(asked));
    const turn = turns[turns.length - 1] as Turn;
    turn.files = [...files];
    trouble = [];
    const where = files.length > 0 ? "file" : look;
    turn.papers = where === "papers";
    turn.status = where === "file" ? "Reading what you attached" : where === "papers" ? "Reading your papers" : where === "books" ? "Looking through your books" : "Getting an answer";
    const id = turn.id;
    clock = Date.now();
    const chat = chatId || newId();
    const rows = turns;
    chatId = chat;
    if (wanted !== chat) void goto(`/ask?chat=${chat}`, { replaceState: true, keepFocus: true, noScroll: true });
    void save(chat, rows);
    const mine = new AbortController();
    stop = mine;
    await tick();
    // The new question goes to the top of the view, and its answer grows into the space below.
    const row = document.getElementById(`turn-${id}`);
    log?.scrollTo({ top: row?.offsetTop ?? 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    try {
      const all = turn.papers ? await readAllPapers((done, total) => { turn.status = total > 1 ? `Reading your papers, ${done} of ${total}` : "Reading your papers"; }, mine.signal) : null;
      turn.unread = all?.unread ?? [];
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: asked, model: model || undefined, history, earlier, books: look !== "model", think, papers: all?.papers, files: turn.files.map(({ name, kind, text, data }) => ({ name, kind, text, data })) }),
        signal: mine.signal,
      });
      if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error ?? "The app didn’t answer. Try again.");
      for await (const event of jsonLines<Event>(response)) {
        if (event.type === "status") turn.status = event.text;
        else if (event.type === "sources") {
          turn.sources = event.sources;
          turn.medical = event.medical;
          turn.animal = event.animal ?? false;
          turn.libraryError = event.library_error;
          turn.partial = event.partial ?? [];
          turn.caution = event.caution ?? null;
        } else if (event.type === "thinking") {
          turn.thinking += event.text;
          turn.status = "Thinking it through";
        } else if (event.type === "token") {
          if (turn.thinking && turn.thought === null) turn.thought = Math.max(1, Math.round((Date.now() - turn.started) / 1000));
          turn.answer += event.text;
        }
        else if (event.type === "done") turn.done = event;
        else turn.error = event.error;
      }
      if (!turn.done && !turn.error) turn.error = "The answer was cut off. Ask again.";
    } catch (err) {
      if (mine.signal.aborted) turn.stopped = true;
      else turn.error = say(err);
    }
    await save(chat, rows);
    if (chatId === chat) box?.focus({ preventScroll: true });
  }

  function typed(event: KeyboardEvent): void {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void send(question);
  }

  /** Asks the last question again, with whatever model and settings are chosen now. */
  async function again(turn: Turn): Promise<void> {
    files = [...turn.files];
    turns = turns.filter((row) => row.id !== turn.id);
    await tick();
    if (blind) question = turn.question;
    else await send(turn.question);
  }

  async function edit(turn: Turn): Promise<void> {
    question = turn.question;
    files = [...turn.files];
    turns = turns.filter((row) => row.id !== turn.id);
    if (turns.length > 0) void save(chatId, turns);
    await tick();
    box?.focus();
  }

  function asText(turn: Turn): string {
    const pages = (turn.sources ?? []).filter((source) => !/^Your file/.test(source.book)).map((source) => `[${source.n}] ${source.title}, ${source.book}`);
    return pages.length ? `${turn.answer.trim()}\n\nPages:\n${pages.join("\n")}` : turn.answer.trim();
  }

  async function copy(turn: Turn): Promise<void> {
    try {
      await navigator.clipboard.writeText(asText(turn));
      copied = turn.id;
      setTimeout(() => (copied = 0), 1600);
    } catch {
      error = "This browser blocked copying. Select the text and copy it yourself.";
    }
  }

  function download(): void {
    const title = chats.find((row) => row.id === chatId)?.title ?? turns[0]?.question ?? "Chat";
    const body = `# ${title}\n\n${turns.map((turn) => `## ${turn.question}\n\n${turn.files.length ? `Attached: ${turn.files.map((file) => file.name).join(", ")}\n\n` : ""}${asText(turn)}`).join("\n\n")}\n`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([body], { type: "text/markdown" }));
    link.download = `${title.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60) || "Chat"}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function elapsed(turn: Turn): string {
    const seconds = Math.floor((clock - turn.started) / 1000);
    return seconds < 3 ? "" : seconds < 60 ? `, ${seconds} seconds` : `, ${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    void send(question);
  }

  function modelName(row: Model): string {
    return row.where === "ollama" ? `${row.name.replace(/:latest$/, "")}, in Ollama` : shortName(row.name);
  }

  async function openBook(id: string): Promise<void> {
    opening = id;
    error = "";
    // Opened now, while the click still counts. Browsers block a window that appears later.
    const tab = window.open("", "_blank");
    try {
      const { url } = await api<{ url: string }>("/api/library/open", { method: "POST", body: JSON.stringify({ id }) });
      if (tab) tab.location.href = url;
      else location.href = url;
    } catch (err) {
      tab?.close();
      error = say(err);
    } finally {
      opening = "";
    }
  }
</script>

{#snippet pages(turn: Turn)}
  {#if turn.sources?.length}
    <section class="pages" class:lead={turn.medical} aria-label="Where it came from">
      <h3>{turn.papers && turn.sources.some(own) ? (turn.sources.every(own) ? "From your papers" : "From your papers and books") : turn.files.some((file) => file.kind === "text") ? (turn.sources.some((source) => !own(source)) ? "From your file and books" : "From your file") : turn.medical ? "What your books say" : "From your books"}</h3>
      {#each turn.sources as source (source.n)}
        <article class="pit" id="page-{turn.id}-{source.n}">
          <div class="plate source">
            <b class="plate-name"><span class="n">{source.n}</span>{source.title}</b>
            <span class="plate-note">{shortName(source.book)}</span>
            <details open={turn.medical && source.passage.length < 2500}>
              <summary>{turn.medical ? "The passage" : "Read the passage"}</summary>
              <p>{source.passage}</p>
            </details>
            {#if source.url}<a href={source.url} target="_blank" rel="noreferrer">{own(source) ? "Open the paper" : "Open the full page"}</a>{/if}
          </div>
        </article>
      {/each}
    </section>
  {/if}
{/snippet}

{#snippet picker()}
  {#if status?.model && status.models.length > 1}
    <label class="pick"><span>Answer with</span>
      <select bind:value={model} onchange={() => remember("ia-ask-model", model)}>
        <option value="">{modelName(status.model)}</option>
        {#each status.models.filter((row) => row.id !== status?.model?.id) as row (row.id)}
          <option value={row.id}>{modelName(row)}{row.suits ? "" : ", may be too big for this computer"}</option>
        {/each}
      </select>
    </label>
  {/if}
{/snippet}

{#snippet asker()}
  <section class="foam case">
    {#if files.length > 0 || reading > 0}
      <div class="tray">{#if files.length > 0}<FileChips {files} onremove={(id) => { files = files.filter((file) => file.id !== id); }} />{/if}{#if reading > 0}<span class="quiet" role="status">Reading…</span>{/if}</div>
    {/if}
    {#if blind}
      <p class="note" role="status">{modelName(chosen as Model)} can’t look at pictures. {#if seer}<button class="btn small" type="button" onclick={() => { model = seer?.id === status?.model?.id ? "" : seer?.id ?? ""; remember("ia-ask-model", model); }}>Use {modelName(seer)}</button>{:else}None of your models can. Take the picture out to ask without it.{/if}</p>
    {/if}
    {#each trouble as line}<p class="note" role="alert">{line}</p>{/each}
    <form class="ask" onsubmit={submit}>
      <div class="pit"><textarea class="big" rows="1" aria-label="Your question" placeholder={files.length > 0 ? "Ask about what you attached" : look === "papers" ? "Ask about your papers" : turns.length > 0 ? "Ask something else" : "Ask a question"} maxlength="2000" bind:value={question} bind:this={box} onkeydown={typed} onpaste={pasted}></textarea></div>
      {#if busy}
        <button class="btn yellow go" type="button" onclick={() => stop?.abort()}>Stop</button>
      {:else}
        <button class="btn yellow go" type="submit" disabled={!question.trim() || reading > 0 || blind}>Ask</button>
      {/if}
    </form>
    <div class="controls">
    {#if places.length > 1 && files.length === 0}
      <div class="where">
        <span id="look-in">Look in</span>
        <div class="choices slim" role="group" aria-labelledby="look-in">
          {#each places as [id, label] (id)}<button type="button" class:on={look === id} aria-pressed={look === id} onclick={() => lookIn(id)}>{label}</button>{/each}
        </div>
      </div>
    {/if}
    {#if status?.model}
      <div class="how">
        <button class="add" type="button" onclick={() => chooser?.click()}>Attach a file</button>
        {#if papers.length > 0}<select class="add from" aria-label="Attach one of your papers" value="" onchange={(event) => { const id = event.currentTarget.value; event.currentTarget.value = ""; void bring(id); }}><option value="">Attach a paper</option>{#each papers as paper (paper.id)}<option value={paper.id}>{paper.name}</option>{/each}</select>{/if}
        <input class="sr-only" type="file" multiple accept={ACCEPT} tabindex="-1" aria-hidden="true" bind:this={chooser} onchange={(event) => { const picked = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void attach(picked); }} />
        <label class="check"><input type="checkbox" bind:checked={think} onchange={() => remember("ia-ask-think", think ? "yes" : "no")} />Think longer first</label>
      </div>
    {/if}
    </div>
    {#if turns.length === 0}
      <p class="quiet">
        {#if status === null}Opening your armory…
        {:else if files.length > 0 && status.model}Answers come from what you attached. Health questions look in your books too. Nothing leaves this computer.
        {:else if look === "papers"}Looks through {papers.length === 1 ? "the paper" : `all ${papers.length} papers`} you keep here{status.model ? ", and shows you which one the answer came from" : ""}. They’re read on this computer, and nothing leaves it.
        {:else if status.model && look === "model"}Answers come from the model’s memory, like an ordinary chat. Health questions still use your books. Nothing leaves this computer.
        {:else if status.model && status.books.length > 0}Answers come from {status.books.length === 1 ? "the book" : `the ${status.books.length} books`} on this drive, with the pages to check. Nothing leaves this computer.
        {:else if status.model}There are no books on this drive yet, so answers come from the model’s memory. Nothing leaves this computer.
        {:else}There’s no model on this drive yet, so you’ll get the pages that match and no written answer.{/if}
      </p>
    {/if}
  </section>
{/snippet}

{#if dragging}<div class="drop" aria-hidden="true"><p>Drop it to ask about it</p></div>{/if}
<div class="desk" class:chatting={turns.length > 0} class:open={panel}>
{#if panel}
  <button class="veil" type="button" aria-label="Hide your chats" onclick={() => (panel = false)}></button>
  <div class="side"><ChatList {chats} current={chatId} onopen={(id) => void openChat(id)} onnew={() => void newChat()} onclose={() => showPanel(false)} onchange={loadChats} ondeleted={(id) => { if (id === null || id === chatId) void newChat(); }} /></div>
{/if}
<div class="main">
{#if turns.length === 0}
<div class="head">
  <h1>{empty ? "Your armory is empty" : "What do you need to know?"}</h1>
  <div class="actions">{#if chats.length > 0 && !panel}<button class="btn small" type="button" onclick={() => showPanel(true)}>Your chats</button>{/if}{@render picker()}</div>
</div>

{#if error}<p class="banner bad" role="alert">{error}</p>{/if}

{#if empty}
  <section class="foam case blank">
    <div>
      <h2>Pack it once, and ask it anything after that</h2>
      <p class="lede">Choose what you’re preparing for. Your computer gets a model to talk to, books to look things up in, and maps. After that it all works with the internet off.</p>
      <a class="btn yellow" href="/pack">Pack your armory</a>
    </div>
    <div class="pit"><div class="plate"><Picture kind="library" size="190px" /></div></div>
  </section>
{:else}
  {@render asker()}
{/if}

{#if suggestions.length > 0}
  <div class="chips ideas">{#each suggestions as idea}<button class="chip" type="button" onclick={() => void send(idea.text)}>{idea.text}</button>{/each}</div>
{/if}

{#if status && !empty}
  {#if refreshDue}<p class="banner due">Your kit hasn’t been updated in a while. <a href="/pack#refresh">See what’s newer</a></p>{/if}
  <section class="section">
    <h2>Or open something</h2>
    <div class="plates shelf">
      <button class="pit" type="button" onclick={() => void goto("/maps")}>
        <span class="plate book"><span class="art"><Picture kind="maps" size="78px" /></span><b class="plate-name">Maps</b><span class="plate-note">{hasMap ? "Find your way with the network off." : "None packed yet."}</span></span>
      </button>
      {#each status.books as book (book.id)}
        <button class="pit" type="button" disabled={opening !== ""} onclick={() => void openBook(book.id)}>
          <span class="plate book"><span class="art"><Picture kind="library" size="78px" /></span><b class="plate-name">{shortName(book.name)}</b><span class="plate-note">{opening === book.id ? "Opening…" : packPurpose(book)}</span></span>
        </button>
      {/each}
    </div>
  </section>
  <Details href="/search" label="Search the books word by word" />
{/if}
{:else}
<div class="chat">
  <h1 class="sr-only">Ask your armory</h1>
  <div class="bar"><div class="actions">{#if !panel}<button class="btn small" type="button" onclick={() => showPanel(true)}>Your chats</button><button class="btn small" type="button" onclick={() => void newChat()}>New chat</button>{/if}<button class="btn small save" type="button" disabled={busy} onclick={download}>Save as a file</button></div>{@render picker()}</div>
  {#if error}<p class="banner bad" role="alert">{error}</p>{/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="log" bind:this={log} role="region" aria-label="Conversation" tabindex="0">
{#each turns as turn (turn.id)}
  <section class="turn" id="turn-{turn.id}" aria-label={turn.question}>
    <h2>{turn.question}</h2>
    {#if turn.files.length > 0}<div class="with"><FileChips files={turn.files} /></div>{/if}
    {#if turn.medical && turn.papers && turn.sources?.some(own)}
      <p class="banner">This is what your papers say. Check it against the label before you rely on it, and call {turn.animal ? "a vet" : "a doctor or emergency services"} if something seems wrong.</p>
    {:else if turn.medical && turn.animal}
      <p class="banner">Don’t give a medicine made for people unless a vet has told you to. Some of them kill pets, even in small amounts. Call a vet if you can reach one. These books help while you can’t.</p>
    {:else if turn.medical}
      <p class="banner">If someone may be in danger, call emergency services if you can reach them. These books help while you can’t, and don’t replace a doctor.</p>
    {/if}
    {#if turn.caution === "eating"}
      <p class="banner">A photo can’t show that something is safe to eat. Deadly plants and mushrooms can look just like good ones, so don’t eat it on the strength of this answer.</p>
    {:else if turn.caution === "health"}
      <p class="notice">Your picture wasn’t used. A photo isn’t enough to judge {turn.animal ? "an animal’s" : "someone’s"} health, so this comes from the written pages only.</p>
    {/if}
    {#if turn.partial.length > 0}<p class="notice">{turn.partial.join(" and ")} {turn.partial.length === 1 ? "is" : "are"} too long to read whole, so only the parts closest to your question were used. Ask about something specific to reach the rest.</p>{/if}
    <div class="columns body" class:medical={turn.medical}>
      {#if turn.medical}{@render pages(turn)}{/if}
      <div class="wide answer" aria-live="polite" aria-busy={!turn.done && !turn.error && !turn.stopped}>
        {#if turn.medical && turn.answer}<h3>The model’s summary of those {turn.papers ? "papers" : "pages"}</h3>{/if}
        {#if turn.thinking || turn.thought}
          <details class="thinking">
            <summary>{turn.thought === null ? "See what it’s thinking" : `Thought for ${turn.thought} ${turn.thought === 1 ? "second" : "seconds"}`}</summary>
            {#if turn.thinking}<div class="thoughts">{turn.thinking}</div>{:else}<p class="quiet">The thinking itself isn’t saved.</p>{/if}
          </details>
        {/if}
        {#if turn.done?.searched && !turn.done.grounded && turn.done.answered}
          <p class="notice"><b>Your books don’t cover this.</b> The answer below is from the model’s memory, so check it before you rely on it.</p>
        {/if}
        {#if turn.answer}<AnswerText text={turn.answer} sources={turn.sources?.length ?? 0} turn={turn.id} />{/if}
        {#if turn.error}<p class="banner bad" role="alert">{turn.error}</p>
        {:else if turn.stopped}<p class="quiet">Stopped.</p>
        {:else if !turn.done}
          {#if !turn.answer}<p class="working" role="status"><span aria-hidden="true"></span>{turn.status}{elapsed(turn)}</p>{:else}<p class="working tail" aria-hidden="true"><span></span></p>{/if}
        {:else if !turn.done.answered}
          {#if turn.papers && !turn.done.grounded}
            <p><b>Nothing in your papers matches that.</b></p>
            <p>Try a word that would be written on the paper itself, such as a name or a company.{#if status?.books.length}{" "}<button class="link" type="button" onclick={() => { lookIn("books"); void again(turn); }}>Look in your books instead</button>{/if}</p>
          {:else if turn.medical && turn.animal && !turn.done.grounded}
            <p><b>Your books don’t cover this, and the model won’t guess about an animal’s health.</b></p>
            <p>Try the plain name of the problem and the animal, such as “dog heatstroke”.{#if !status?.books.some((book) => /wikivet|stackexchange_pets/.test(book.id))}{" "}Or add the vet books from <a href="/pack">Pack</a>.{/if}</p>
          {:else if turn.medical && !turn.done.grounded}
            <p><b>Your books don’t cover this, and the model won’t guess about someone’s health.</b></p>
            <p>Try the plain name of the problem, such as “burn” or “fever”.{#if !status?.books.some((book) => /medline|mdwiki|medicine/.test(book.id))}{" "}Or add the medical books from <a href="/pack">Pack</a>.{/if}</p>
          {:else if turn.done.withheld}
            <p><b>Go by {turn.papers && turn.sources?.some(own) ? "what the papers say" : turn.files.some((file) => file.kind === "text") ? "the text of your file" : "the pages from your books"}.</b></p>
            {#if turn.animal}<p>The model wrote a summary, but it didn’t match the pages or it gave an amount of medicine, so it isn’t shown. Only a vet can give you a safe dose.</p>{:else}<p>The model wrote a summary, but it didn’t match what’s written there, so it isn’t shown.</p>{/if}
          {:else if turn.done.grounded}
            <p>These are the {turn.papers ? "papers" : "pages"} that match. {#if !status?.model}<a href="/pack">Pack a model</a> and it can answer in its own words too.{:else}The model had nothing to add.{/if}</p>
          {:else}
            <p><b>Nothing in your books matches that.</b> Try fewer words, or a more common name for it.</p>
          {/if}
        {:else if turn.done.stray?.length}
          <p class="banner">{turn.done.stray.length === 1 ? "A number" : "Some numbers"} in this answer ({turn.done.stray.slice(0, 4).join(", ")}) {turn.done.stray.length === 1 ? "isn’t" : "aren’t"} {turn.files.length > 0 || turn.papers ? (turn.papers ? "in those papers." : "in what you attached.") + " The model may have worked " + (turn.done.stray.length === 1 ? "it" : "them") + " out, so check" : "on these pages. Check"} before you rely on {turn.done.stray.length === 1 ? "it" : "them"}.</p>
        {:else if turn.done.grounded && turn.done.cited.length === 0 && turn.files.length === 0}
          <p class="quiet">The model didn’t say which {turn.papers ? "paper" : "page"} it used, so check the {turn.papers ? "papers" : "pages"} before you rely on this.</p>
        {/if}
        {#if turn.done?.answered && !turn.done.grounded && !turn.done.searched && turn.files.length === 0}<p class="quiet small-note">From the model’s memory{#if status?.books.length === 0}. <a href="/pack">Pack some books</a> to get answers with pages to check{/if}.</p>{/if}
        {#if turn.done && turn.unread.length > 0 && (!turn.done.grounded || turns.find((row) => row.unread.length > 0)?.id === turn.id)}
          <p class="quiet small-note">Left out {turn.unread.length > 4 ? `${turn.unread.length} photos, scans and other files` : turn.unread.join(", ")}, with no words to read. To ask about a photo, attach it.</p>
        {/if}
        {#if turn.done || turn.error || turn.stopped}
          <div class="after">
            {#if turn.answer}<button type="button" onclick={() => void copy(turn)}>{copied === turn.id ? "Copied" : "Copy"}</button>{/if}
            {#if turn.id === turns.at(-1)?.id && !busy}<button type="button" onclick={() => void again(turn)}>Try again</button><button type="button" onclick={() => void edit(turn)}>Change the question</button>{/if}
            {#if turn.done?.model && status && status.models.length > 1}<span class="quiet">{shortName(turn.done.model.replace(/:latest$/, ""))}</span>{/if}
          </div>
        {/if}
        {#if turn.libraryError}<p class="banner">Your books couldn’t be searched. {turn.libraryError}</p>{/if}
      </div>
      {#if !turn.medical}{@render pages(turn)}{/if}
    </div>
  </section>
{/each}
  </div>
  <div class="docked">{@render asker()}</div>
</div>
{/if}
</div>
</div>

<style>
  .pick { display: flex; align-items: center; gap: 10px; }
  .pick select { max-width: min(400px, 60vw); text-overflow: ellipsis; }
  .how { display: flex; flex-wrap: wrap; align-items: center; gap: 0 20px; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 30px; margin: 12px 0 0 5px; }
  .where { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; color: var(--on-foam); font-weight: 600; }
  .where button { flex: 1 1 auto; white-space: nowrap; }
  .where button:not(.on) { color: var(--ink); }
  .tray { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin: 0 0 12px; }
  .case .tray .quiet { margin: 0; }
  .note { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin: 0 0 12px; padding: 10px 14px; border-radius: 6px; background: var(--yellow); color: var(--ink); font-size: 16px; }
  .add { min-height: 38px; margin: 3px 0; padding: 0 14px; border: 1px solid #56616b; border-radius: 5px; background: none; color: var(--on-foam); font-weight: 600; }
  .add:hover { background: #2a3138; }
  .from { max-width: 170px; }
  .from option { background: #fff; color: var(--ink); }
  .with { margin: -4px 0 18px; }
  .drop { position: fixed; z-index: 40; inset: 12px; display: flex; align-items: center; justify-content: center; border: 4px dashed var(--yellow); border-radius: 16px; background: rgba(16, 20, 24, 0.86); color: #fff; font-size: 34px; font-weight: 650; pointer-events: none; }
  .desk.open { display: grid; grid-template-columns: 250px minmax(0, 1fr); gap: 34px; }
  .desk.chatting { height: 100%; }
  .main { min-width: 0; min-height: 0; }
  .chatting .main { height: 100%; }
  .side { display: flex; flex-direction: column; min-height: 0; padding: 14px 0 20px; }
  .side > :global(aside) { flex: 1; }
  .desk:not(.chatting) .side { position: sticky; top: 84px; height: calc(100dvh - 84px); }
  .veil { display: none; }
  .open .log { margin-left: -14px; padding-left: 14px; }
  .chat { display: flex; flex-direction: column; height: 100%; }
  .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 20px; padding: 12px 0; }
  .bar select { min-height: 40px; }
  /* Reaches the window's edge, so the scroll bar sits where people expect it. */
  .log { position: relative; flex: 1; min-height: 0; margin: 0 -40px; padding: 0 40px; overflow-y: auto; overscroll-behavior: contain; border-top: 1px solid var(--line); }
  .docked { padding: 18px 7px 24px; }
  .docked .go { font-size: 20px; }
  .ask { display: flex; flex-wrap: wrap; gap: 14px; }
  .ask .pit { flex: 999 1 300px; min-width: 0; }
  .big { display: block; width: 100%; min-height: 76px; max-height: 40vh; padding: 17px 24px; resize: none; field-sizing: content; line-height: 1.4; font-family: inherit; color: var(--ink); caret-color: var(--ink); border: 0; border-radius: 8px; background: var(--steel); box-shadow: var(--steel-edge); font-size: 30px; font-weight: 600; font-stretch: 88%; }
  .big::placeholder { color: #3d5061; font-weight: 500; }
  .go { flex: 1 1 140px; border-radius: 10px; font-size: 22px; }
  .go:disabled { opacity: 1; background: #3b434a; color: var(--on-foam-soft); box-shadow: none; }
  .case .quiet { margin: 16px 0 0 5px; }
  .docked .big { min-height: 58px; padding: 12px 20px; font-size: 22px; }
  .docked .case { padding: 14px; }
  .ideas { margin-top: 24px; }
  .chip { min-height: 44px; }
  .due { margin: 26px 0 0; }

  .blank { display: flex; flex-wrap: wrap; align-items: center; gap: 28px 48px; padding: 36px; }
  .blank > div:first-child { flex: 1 1 380px; display: flex; flex-direction: column; align-items: flex-start; gap: 16px; }
  .blank h2 { font-size: 30px; text-wrap: balance; }
  .blank .lede { font-size: 18px; }
  .blank .btn { min-height: 56px; padding: 0 28px; font-size: 20px; }
  .blank .plate { padding: 18px 40px; }

  .turn { padding: 26px 0 34px; }
  .turn + .turn { border-top: 1px solid var(--line); }
  /* Leaves room for the newest question to reach the top while its answer is still short. */
  .turn:last-child { min-height: 100%; }
  .turn h2 { font-size: 30px; margin-bottom: 18px; overflow-wrap: anywhere; }
  .turn h3 { margin-bottom: 12px; }
  .answer { max-width: 760px; font-size: 19px; line-height: 1.6; }
  .answer > p { margin: 0 0 14px; overflow-wrap: anywhere; }
  .answer > .small-note { font-size: 16px; }
  .after { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 4px 0 14px -10px; font-size: 16px; }
  .after button { min-height: 36px; padding: 0 10px; border: 0; border-radius: 5px; background: none; color: var(--blue); font-weight: 600; }
  .after button:hover { background: rgba(23, 64, 109, 0.12); }
  .after .quiet { margin-left: 10px; }
  .thinking { margin-bottom: 14px; font-size: 16px; }
  .thinking summary { color: var(--faint); font-weight: 600; cursor: pointer; }
  /* Reversed so the newest thought stays in view while it grows. */
  .thoughts { display: flex; flex-direction: column-reverse; max-height: 240px; margin-top: 8px; padding: 12px 16px; overflow-y: auto; border-left: 3px solid var(--line); color: var(--soft); line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
  .answer .notice, .answer .banner { font-size: 16px; }
  .pages { display: flex; flex-direction: column; gap: 12px; }
  .pages h3 { margin-bottom: 0; }
  .pages.lead { flex: 999 1 600px; }
  .medical .answer { flex: 1 1 380px; font-size: 18px; }
  .source { height: auto; }
  .source .plate-name { display: flex; gap: 10px; }
  .n { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 4px; background: var(--blue); color: #fff; font-size: 15px; font-stretch: 100%; }
  .source details { margin: 10px 0; }
  .source summary { cursor: pointer; font-weight: 600; }
  .source details p { margin-top: 8px; font-size: 16px; line-height: 1.55; white-space: pre-line; overflow-wrap: anywhere; max-height: 420px; overflow-y: auto; }
  .lead .source details p { font-size: 18px; }
  .pages .pit:target .plate { box-shadow: inset 0 0 0 3px var(--blue); }

  .working { display: flex; align-items: center; gap: 14px; color: var(--soft); }
  .working span { flex: none; width: 34px; height: 12px; border-radius: 3px; background: repeating-linear-gradient(90deg, var(--yellow) 0 8px, #0a0d10 8px 13px); background-size: 13px 100%; animation: feed 0.7s linear infinite; }
  @keyframes feed { to { background-position: 13px 0; } }

  .shelf { margin-top: 16px; }
  .shelf button { border: 0; text-align: left; }
  .shelf button:hover:not(:disabled) .plate { filter: brightness(1.06); }
  .book { display: block; min-height: 112px; }
  .book .plate-name, .book .plate-note { position: relative; max-width: calc(100% - 74px); }
  .art { position: absolute; right: 8px; bottom: 6px; }
  .working.tail { margin-top: -4px; }
  @media (max-width: 900px) {
    .desk.open { display: block; }
    .side, .desk:not(.chatting) .side { position: fixed; z-index: 30; inset: 0 auto 0 0; width: min(330px, 88vw); height: auto; padding: 18px; background: #e3e9ed; box-shadow: 0 0 40px rgba(16, 32, 46, 0.5); }
    .veil { display: block; position: fixed; z-index: 29; inset: 0; border: 0; background: rgba(16, 32, 46, 0.45); }
  }
  @media (max-width: 700px) {
    .big { min-height: 62px; font-size: 22px; padding: 14px 16px; }
    .go { min-height: 56px; }
    .turn h2 { font-size: 25px; }
    .answer { font-size: 18px; }
    .blank { padding: 24px 20px; }
    .log { margin: 0 -18px; padding: 0 18px; }
    .bar { flex-wrap: nowrap; }
    .bar .actions { flex: none; flex-wrap: nowrap; gap: 6px; }
    .bar .btn { padding: 0 10px; }
    .docked .tray { flex-wrap: nowrap; overflow-x: auto; margin-bottom: 8px; }
    .docked .tray :global(.files) { flex-wrap: nowrap; }
    .docked .tray :global(li) { flex: none; max-width: 210px; }
    .bar .btn { flex: none; }
    .bar .pick { flex: 1 1 0; min-width: 0; }
    .bar .pick span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); }
    .bar .pick select { width: 100%; }
    .docked { padding: 12px 5px 16px; }
    .docked .ask { flex-wrap: nowrap; gap: 8px; }
    .docked .ask .pit { flex: 1 1 0; }
    .docked .go { flex: none; min-width: 74px; font-size: 18px; }
    .docked .big { min-height: 52px; padding: 12px 14px; font-size: 18px; }
    .save { display: none; }
    .how { gap: 0 18px; font-size: 15px; }
  }
</style>
