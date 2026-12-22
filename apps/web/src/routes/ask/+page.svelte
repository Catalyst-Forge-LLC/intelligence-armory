<script lang="ts">
  import { onMount, tick } from "svelte";
  import { goto } from "$app/navigation";
  import { api } from "$lib/api";
  import { answerBlocks, jsonLines, type Inline } from "$lib/answer";
  import Details from "$lib/Details.svelte";
  import Picture from "$lib/Picture.svelte";
  import { packPurpose, shortName } from "$lib/purpose";

  interface Model { id: string; name: string; where: "armory" | "running" | "ollama"; suits: boolean }
  interface Status {
    models: Model[];
    model: Model | null;
    books: Array<{ id: string; name: string; kind: string }>;
  }
  interface Source { n: number; title: string; book: string; passage: string; url: string | null; attribution: string | null }
  type Event =
    | { type: "status"; text: string }
    | { type: "sources"; sources: Source[]; medical: boolean; library_error: string | null }
    | { type: "token"; text: string }
    | { type: "done"; grounded: boolean; answered: boolean; cited: number[]; model: string | null; withheld?: boolean; stray?: string[] }
    | { type: "error"; error: string };
  interface Turn {
    id: number;
    question: string;
    answer: string;
    status: string;
    sources: Source[] | null;
    medical: boolean;
    libraryError: string | null;
    done: { grounded: boolean; answered: boolean; cited: number[]; model: string | null; withheld?: boolean; stray?: string[] } | null;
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
  let box = $state<HTMLInputElement>();
  let log = $state<HTMLElement>();
  let count = 0;

  let busy = $derived(turns.some((turn) => !turn.done && !turn.error && !turn.stopped));
  let empty = $derived(status !== null && status.models.length === 0 && status.books.length === 0);
  const ideas = [
    { need: /zimgit_water|ready_gov|appropedia/, text: "How do I store drinking water?" },
    { need: /medline|mdwiki|medicine/, text: "How do I treat a minor burn?" },
    { need: /ifixit/, text: "How do I replace a phone battery?" },
    { need: /wikipedia_en_all/, text: "How does a solar still work?" },
    { need: /devdocs|python|stackoverflow/, text: "How do I read a file line by line in Python?" },
  ];
  let suggestions = $derived(ideas.filter((idea) => status?.books.some((book) => idea.need.test(book.id))).slice(0, 3));

  onMount(() => {
    void api<Status>("/api/ask").then((body) => { status = body; }).catch((err) => { error = say(err); });
    void api<{ archives: Array<{ present: boolean }> }>("/api/maps").then((body) => { hasMap = body.archives.some((map) => map.present); }).catch(() => undefined);
    void api<{ due: boolean }>("/api/kit/refresh").then((body) => { refreshDue = body.due; }).catch(() => undefined);
    return () => stop?.abort();
  });

  function say(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  async function send(text: string): Promise<void> {
    const asked = text.trim();
    if (!asked || busy) return;
    question = "";
    error = "";
    const history = turns.filter((turn) => turn.done?.answered).slice(-3).map((turn) => ({ question: turn.question, answer: turn.answer }));
    const id = ++count;
    turns.push({ id, question: asked, answer: "", status: "Looking through your books", sources: null, medical: false, libraryError: null, done: null, error: "", stopped: false });
    const turn = turns[turns.length - 1] as Turn;
    stop = new AbortController();
    await tick();
    // The new question goes to the top of the view, and its answer grows into the space below.
    const row = document.getElementById(`turn-${id}`);
    log?.scrollTo({ top: row?.offsetTop ?? 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    try {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: asked, model: model || undefined, history }),
        signal: stop.signal,
      });
      if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error ?? "The app didn’t answer. Try again.");
      for await (const event of jsonLines<Event>(response)) {
        if (event.type === "status") turn.status = event.text;
        else if (event.type === "sources") {
          turn.sources = event.sources;
          turn.medical = event.medical;
          turn.libraryError = event.library_error;
        } else if (event.type === "token") turn.answer += event.text;
        else if (event.type === "done") turn.done = event;
        else turn.error = event.error;
      }
      if (!turn.done && !turn.error) turn.error = "The answer was cut off. Ask again.";
    } catch (err) {
      if (stop.signal.aborted) turn.stopped = true;
      else turn.error = say(err);
    }
    box?.focus({ preventScroll: true });
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    void send(question);
  }

  function startOver(): void {
    stop?.abort();
    turns = [];
    void tick().then(() => box?.focus());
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

{#snippet inline(parts: Inline[], id: number)}
  {#each parts as part}{#if part.kind === "bold"}<b>{part.text}</b>{:else if part.kind === "cite"}<a class="cite" href="#page-{id}-{part.n}" aria-label="Page {part.n}">{part.n}</a>{:else}{part.text}{/if}{/each}
{/snippet}

{#snippet pages(turn: Turn)}
  {#if turn.sources?.length}
    <section class="pages" class:lead={turn.medical} aria-label="Pages from your books">
      <h3>{turn.medical ? "What your books say" : "From your books"}</h3>
      {#each turn.sources as source (source.n)}
        <article class="pit" id="page-{turn.id}-{source.n}">
          <div class="plate source">
            <b class="plate-name"><span class="n">{source.n}</span>{source.title}</b>
            <span class="plate-note">{shortName(source.book)}</span>
            <details open={turn.medical}>
              <summary>{turn.medical ? "The passage" : "Read the passage"}</summary>
              <p>{source.passage}</p>
            </details>
            {#if source.url}<a href={source.url} target="_blank" rel="noreferrer">Open the full page</a>{/if}
          </div>
        </article>
      {/each}
    </section>
  {/if}
{/snippet}

{#snippet picker()}
  {#if status?.model && status.models.length > 1}
    <label class="pick"><span>Answer with</span>
      <select bind:value={model}>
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
    <form class="ask" onsubmit={submit}>
      <div class="pit"><input class="big" type="text" aria-label="Your question" placeholder={turns.length > 0 ? "Ask something else" : "Ask a question"} maxlength="2000" autocomplete="off" bind:value={question} bind:this={box} /></div>
      {#if busy}
        <button class="btn yellow go" type="button" onclick={() => stop?.abort()}>Stop</button>
      {:else}
        <button class="btn yellow go" type="submit" disabled={!question.trim()}>Ask</button>
      {/if}
    </form>
    {#if turns.length === 0}
      <p class="quiet">
        {#if status === null}Opening your armory…
        {:else if status.model && status.books.length > 0}Answers come from {status.books.length === 1 ? "the book" : `the ${status.books.length} books`} on this drive, with the pages to check. Nothing leaves this computer.
        {:else if status.model}There are no books on this drive yet, so answers come from the model’s memory. Nothing leaves this computer.
        {:else}There’s no model on this drive yet, so you’ll get the pages that match and no written answer.{/if}
      </p>
    {/if}
  </section>
{/snippet}

{#if turns.length === 0}
<div class="head">
  <h1>{empty ? "Your armory is empty" : "What do you need to know?"}</h1>
  {@render picker()}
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
  <div class="bar"><button class="btn small" type="button" onclick={startOver}>Start over</button>{@render picker()}</div>
  {#if error}<p class="banner bad" role="alert">{error}</p>{/if}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="log" bind:this={log} role="region" aria-label="Conversation" tabindex="0">
{#each turns as turn (turn.id)}
  <section class="turn" id="turn-{turn.id}" aria-label={turn.question}>
    <h2>{turn.question}</h2>
    {#if turn.medical}
      <p class="banner">If someone may be in danger, call emergency services if you can reach them. These books help while you can’t, and don’t replace a doctor.</p>
    {/if}
    <div class="columns body" class:medical={turn.medical}>
      {#if turn.medical}{@render pages(turn)}{/if}
      <div class="wide answer" aria-live="polite" aria-busy={!turn.done && !turn.error && !turn.stopped}>
        {#if turn.medical && turn.answer}<h3>The model’s summary of those pages</h3>{/if}
        {#if turn.done && !turn.done.grounded && turn.done.answered}
          <p class="notice"><b>Your books don’t cover this.</b> The answer below is from the model’s memory, so check it before you rely on it.</p>
        {/if}
        {#each answerBlocks(turn.answer, turn.sources?.length ?? 0) as block}
          {#if block.kind === "p"}<p>{@render inline(block.items[0] ?? [], turn.id)}</p>
          {:else if block.kind === "ol"}<ol start={block.start}>{#each block.items as item}<li>{@render inline(item, turn.id)}</li>{/each}</ol>
          {:else}<ul>{#each block.items as item}<li>{@render inline(item, turn.id)}</li>{/each}</ul>{/if}
        {/each}
        {#if turn.error}<p class="banner bad" role="alert">{turn.error}</p>
        {:else if turn.stopped}<p class="quiet">Stopped.</p>
        {:else if !turn.done}
          {#if !turn.answer}<p class="working" role="status"><span aria-hidden="true"></span>{turn.status}</p>{/if}
        {:else if !turn.done.answered}
          {#if turn.medical && !turn.done.grounded}
            <p><b>Your books don’t cover this, and the model won’t guess about someone’s health.</b></p>
            <p>Try the plain name of the problem, such as “burn” or “fever”.{#if !status?.books.some((book) => /medline|mdwiki|medicine/.test(book.id))} Or add the medical books from <a href="/pack">Pack</a>.{/if}</p>
          {:else if turn.done.withheld}
            <p><b>Go by the pages from your books.</b></p>
            <p>The model wrote a summary, but it didn’t match what the pages say, so it isn’t shown.</p>
          {:else if turn.done.grounded}
            <p>These are the pages that match. {#if !status?.model}<a href="/pack">Pack a model</a> and it can answer in its own words too.{:else}The model had nothing to add.{/if}</p>
          {:else}
            <p><b>Nothing in your books matches that.</b> Try fewer words, or a more common name for it.</p>
          {/if}
        {:else if turn.done.stray?.length}
          <p class="banner">{turn.done.stray.length === 1 ? "A number" : "Some numbers"} in this answer ({turn.done.stray.slice(0, 4).join(", ")}) {turn.done.stray.length === 1 ? "isn’t" : "aren’t"} on these pages. Check before you rely on {turn.done.stray.length === 1 ? "it" : "them"}.</p>
        {:else if turn.done.grounded && turn.done.cited.length === 0}
          <p class="quiet">The model didn’t say which page it used, so check the pages before you rely on this.</p>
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

<style>
  .pick { display: flex; align-items: center; gap: 10px; }
  .pick select { max-width: min(400px, 60vw); text-overflow: ellipsis; }
  .chat { display: flex; flex-direction: column; height: 100%; }
  .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 20px; padding: 12px 0; }
  .bar select { min-height: 40px; }
  /* Reaches the window's edge, so the scroll bar sits where people expect it. */
  .log { position: relative; flex: 1; min-height: 0; margin: 0 -40px; padding: 0 40px; overflow-y: auto; overscroll-behavior: contain; border-top: 1px solid var(--line); }
  .docked { padding: 18px 7px 24px; }
  .docked .go { font-size: 20px; }
  .ask { display: flex; flex-wrap: wrap; gap: 14px; }
  .ask .pit { flex: 999 1 300px; min-width: 0; }
  input.big { width: 100%; height: 76px; padding: 0 24px; border: 0; border-radius: 8px; background: var(--steel); box-shadow: var(--steel-edge); font-size: 30px; font-weight: 600; font-stretch: 88%; }
  input.big::placeholder { color: #3d5061; font-weight: 500; }
  .go { flex: 1 1 140px; border-radius: 10px; font-size: 22px; }
  .go:disabled { opacity: 1; background: #3b434a; color: var(--on-foam-soft); box-shadow: none; }
  .case .quiet { margin: 16px 0 0 5px; }
  .docked input.big { height: 58px; font-size: 22px; }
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
  .answer p, .answer ol, .answer ul { margin: 0 0 14px; overflow-wrap: anywhere; }
  .answer :is(ol, ul) { padding-left: 1.5em; }
  .answer li { margin-bottom: 8px; }
  .answer .notice, .answer .banner { font-size: 16px; }
  .cite { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 22px; margin: 0 1px 0 4px; padding: 0 5px; border-radius: 4px; background: var(--blue); color: #fff; font-size: 14px; font-weight: 650; line-height: 1; text-decoration: none; vertical-align: 2px; }
  .cite:hover { background: #0f3257; }
  .pages { display: flex; flex-direction: column; gap: 12px; }
  .pages h3 { margin-bottom: 0; }
  .pages.lead { flex: 999 1 600px; }
  .medical .answer { flex: 1 1 380px; font-size: 18px; }
  .source { height: auto; }
  .source .plate-name { display: flex; gap: 10px; }
  .n { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 4px; background: var(--blue); color: #fff; font-size: 15px; font-stretch: 100%; }
  .source details { margin: 10px 0; }
  .source summary { cursor: pointer; font-weight: 600; }
  .source details p { margin-top: 8px; font-size: 16px; line-height: 1.55; white-space: pre-line; overflow-wrap: anywhere; }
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
  @media (max-width: 700px) {
    input.big { height: 62px; font-size: 22px; padding: 0 16px; }
    .go { min-height: 56px; }
    .turn h2 { font-size: 25px; }
    .answer { font-size: 18px; }
    .blank { padding: 24px 20px; }
    .log { margin: 0 -18px; padding: 0 18px; }
    .bar { flex-wrap: nowrap; }
    .bar .btn { flex: none; }
    .bar .pick { min-width: 0; }
    .bar .pick span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); }
    .bar .pick select { width: 100%; }
    .docked { padding: 12px 5px 16px; }
    .docked .ask { flex-wrap: nowrap; gap: 8px; }
    .docked .ask .pit { flex: 1 1 0; }
    .docked .go { flex: none; min-width: 74px; font-size: 18px; }
    .docked input.big { height: 52px; font-size: 18px; }
  }
</style>
