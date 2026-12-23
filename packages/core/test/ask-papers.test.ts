import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { ask, askMessages, keywords, stem, type AskEvent } from "../src/ask.js";
import { parsePapers, pickPapers, type AskPaper } from "../src/ask-papers.js";
import { checkDue, newestVersion, updateStatus } from "../src/update.js";

const filler = (words: string, times: number) => Array.from({ length: times }, (_, n) => `${n + 1}. ${words}`).join("\n\n");
const paper = (id: string, shelf: string, text: string): AskPaper => ({ id, name: id.slice(id.indexOf("/") + 1), shelf, text });
const PAPERS: AskPaper[] = [
  paper("home/Statefarm 2026.pdf", "Home and car", `${filler("Vehicle coverage terms and conditions apply to the insured as described in this section.", 90)}\n\nAuto policy 88-1234. Policy period: March 3, 2026 to September 3, 2026. Collision deductible: $500.\n\n${filler("Roadside service is provided by the company within normal limits.", 90)}`),
  paper("home/Homeowners.pdf", "Home and car", "Dwelling policy HO-3. Policy expires January 15, 2027. Dwelling limit $310,000. Wind deductible 2%."),
  paper("pets/Max rabies.pdf", "Pets", "Certificate of vaccination. Patient: Max, canine, neutered male. Rabies vaccine given 05/02/2025, valid until 05/02/2028. Green Valley Animal Hospital."),
  paper("pets/Max meds.txt", "Pets", "Max: carprofen 75 mg tablet, one tablet twice a day with food. Dr. Lee."),
  paper("people/Passport.txt", "People", "Passport number 555123. Issued 2019. Expires 14 June 2029."),
  paper("contacts/Emergency contacts.txt", "Contacts", "Neighbor with a key: Joan, 555-0142\nPlumber: Ray, 555-0177"),
  paper("money/Electric.csv", "Money", "month,amount\nJan,120\nFeb,98"),
];
const first = (question: string) => pickPapers(PAPERS, keywords(question), stem, question)[0];

describe("asking across papers", () => {
  it("finds the right paper, even when it uses other words", () => {
    for (const [question, id] of [
      ["When does my car insurance run out?", "home/Statefarm 2026.pdf"],
      ["What is the deductible on the truck?", "home/Statefarm 2026.pdf"],
      ["When does the house insurance expire?", "home/Homeowners.pdf"],
      ["When is Max's rabies shot due?", "pets/Max rabies.pdf"],
      ["How much carprofen does Max take?", "pets/Max meds.txt"],
      ["What's my passport number?", "people/Passport.txt"],
      ["Who has a key to the house?", "contacts/Emergency contacts.txt"],
      ["What's the plumber's phone number?", "contacts/Emergency contacts.txt"],
    ] as const) assert.equal(first(question)?.paper.id, id, question);
    assert.match(pickPapers(PAPERS, keywords("When does my car insurance expire?"), stem, "When does my car insurance expire?").filter((row) => row.paper.id.startsWith("home/State")).map((row) => row.passage).join("\n"), /September 3, 2026/);
  });

  it("stays inside the model's working memory, and finds nothing rather than anything", () => {
    const used = pickPapers([...PAPERS, ...PAPERS.map((row) => ({ ...row, id: `${row.id}2` }))], keywords("insurance policy vehicle coverage"), stem);
    assert.ok(used.reduce((sum, row) => sum + row.passage.length, 0) <= 12_000);
    assert.deepEqual(pickPapers(PAPERS, keywords("photosynthesis chlorophyll"), stem), []);
    assert.equal(pickPapers(PAPERS.slice(1, 3), keywords("gibberish"), stem).length, 2, "a few short papers are all read");
    assert.deepEqual(pickPapers(PAPERS.slice(2, 5), keywords("gibberish"), stem).map((row) => row.paper.id), ["pets/Max rabies.pdf", "people/Passport.txt"], "but never a dose nobody asked about");
    assert.deepEqual(pickPapers([], ["car"], stem), []);
  });

  it("checks what the page sends", () => {
    assert.equal(parsePapers(undefined), undefined);
    assert.deepEqual(parsePapers([]), []);
    assert.throws(() => parsePapers("x"));
    assert.deepEqual(parsePapers([{ id: "a/b.txt", name: "b.txt", text: " " }, { id: 1 }, null, { id: "a/c.txt", name: "c.txt", shelf: "Pets", text: "hi" }]), [{ id: "a/c.txt", name: "c.txt", shelf: "Pets", text: "hi" }]);
  });

  async function run(question: string, answer: string, papers: AskPaper[] = PAPERS) {
    const root = await mkdtemp(path.join(tmpdir(), "ia-ask-papers-"));
    const events: AskEvent[] = [];
    let asked = 0;
    const server = (await import("node:http")).createServer((req, res) => { asked += 1; req.resume(); res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: [DONE]\n\n`); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    try {
      await (await import("../src/armory.js")).initArmory(root);
      await ask(root, { question, papers }, (event) => events.push(event), { library: async () => null, model: async () => ({ base: `http://127.0.0.1:${port}`, model: "m", name: "m" }) });
    } finally {
      server.close();
      await rm(root, { recursive: true, force: true });
    }
    const sources = events.find((event) => event.type === "sources");
    const done = events.find((event) => event.type === "done");
    assert.ok(sources?.type === "sources" && done?.type === "done");
    return { sources, done, asked, text: events.flatMap((event) => (event.type === "token" ? [event.text] : [])).join("") };
  }

  it("says which paper, links to it, and never answers from memory", async () => {
    const good = await run("What's my passport number?", "It is 555123 [1].");
    assert.deepEqual([good.sources.sources[0]?.book, good.sources.sources[0]?.url, good.sources.medical], ["Your papers, People", "/api/papers/file?id=people%2FPassport.txt", false]);
    assert.deepEqual([good.done.answered, good.done.papers, good.text], [true, true, "It is 555123 [1]."]);
    const none = await run("What is photosynthesis?", "Plants make sugar.");
    assert.deepEqual([none.asked, none.done.answered, none.done.grounded, none.text], [0, false, false, ""]);
    const empty = await run("What's my passport number?", "It is 1.", []);
    assert.deepEqual([empty.asked, empty.done.answered], [0, false]);
  });

  it("reads a dose back only as the paper has it, and knows Max is an animal", async () => {
    const right = await run("How much carprofen does Max take?", "One 75 mg tablet, twice a day [1].");
    assert.deepEqual([right.sources.medical, right.sources.animal, right.done.answered], [true, true, true]);
    const wrong = await run("How much carprofen does Max take?", "Give 150 mg [1].");
    assert.deepEqual([wrong.done.answered, wrong.done.withheld, wrong.text], [false, true, ""]);
  });

  it("tells the model whose papers they are, and the date", () => {
    const [system] = askMessages("q", [{ n: 1, title: "t", book: "Your papers", pack_id: "", passage: "x", url: null, citation: "", attribution: null, license: "" }], [], false, { files: 1, images: [], papers: true });
    assert.match(system?.content ?? "", /their own papers[\s\S]*If they do not hold the answer, say so[\s\S]*Today is /);
    assert.doesNotMatch(system?.content ?? "", /attached files/);
  });
});

describe("newer version", () => {
  const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  it("reads the newest version, and is quiet when it can't", async () => {
    assert.equal(await newestVersion(reply({ tag_name: "v1.2.3" })), "1.2.3");
    for (const get of [reply({ tag_name: "nightly" }), reply({ tag_name: "1.2.3<script>" }), reply({}), reply({}, 403), (async () => { throw new Error("offline"); }) as typeof fetch]) assert.equal(await newestVersion(get), null);
  });
  it("shows only a newer one, once, and only while it's on", () => {
    const seen = (memory: Parameters<typeof updateStatus>[0]) => { const { latest, show } = updateStatus(memory, "1.0.3"); return [latest, show]; };
    assert.deepEqual(seen({}), [null, false]);
    assert.deepEqual(seen({ update_latest: "1.0.3" }), [null, false]);
    assert.deepEqual(seen({ update_latest: "1.0.10" }), ["1.0.10", true]);
    assert.deepEqual(seen({ update_latest: "1.0.10", update_dismissed: "1.0.10" }), ["1.0.10", false]);
    assert.deepEqual(seen({ update_latest: "1.0.11", update_dismissed: "1.0.10" }), ["1.0.11", true]);
    assert.deepEqual(seen({ update_latest: "1.0.10", updates: false }), [null, false]);
  });
  it("asks at most once a day, and never when it's off", () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    assert.deepEqual([{}, { update_checked: "2026-12-22T01:00:00Z" }, { update_checked: "2026-12-21T11:00:00Z" }, { update_checked: "2031-01-01T00:00:00Z" }, { updates: false }].map((memory) => checkDue(memory, now)), [true, false, true, true, false]);
  });
});
