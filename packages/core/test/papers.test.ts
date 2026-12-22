import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { after, before, describe, it } from "node:test";
import { addPaper, carryPapers, cleanName, deletePaper, listPapers, movePaper, openPaper, saveNote } from "../src/papers.js";

describe("papers", () => {
  let root = "";
  const add = (shelf: string, name: string, body = "x") => addPaper(root, shelf, name, Readable.from([Buffer.from(body)]));
  const ids = async () => (await listPapers(root)).papers.map((paper) => paper.id);
  before(async () => { root = await mkdtemp(path.join(tmpdir(), "ia-papers-")); });
  after(async () => { await rm(root, { recursive: true, force: true }); });

  it("keeps a file under its own name, and never over another", async () => {
    assert.equal((await add("home", "Policy.pdf", "one")).id, "home/Policy.pdf");
    assert.equal((await add("home", "Policy.pdf", "two")).id, "home/Policy (2).pdf");
    assert.equal(await readFile(path.join(root, "papers", "Home and car", "Policy.pdf"), "utf8"), "one");
    await assert.rejects(add("home", "empty.pdf", ""), /empty/);
    await assert.rejects(add("nowhere", "a.pdf"), /Choose where/);
    assert.deepEqual(await ids(), ["home/Policy (2).pdf", "home/Policy.pdf"]);
  });
  it("makes names safe for any drive", () => {
    assert.deepEqual(["../../etc/passwd", "a:b?.pdf", "CON.txt", ".hidden", "  ", "Tax 2026. ", "x".repeat(300) + ".pdf"].map(cleanName).map((name) => name.slice(0, 30)),
      ["etc passwd", "a b.pdf", "CON file.txt", "hidden", "Untitled", "Tax 2026", "x".repeat(30)]);
  });
  it("opens only papers", async () => {
    await writeFile(path.join(root, "armory.json"), "secret");
    await symlink(path.join(root, "armory.json"), path.join(root, "papers", "link.txt")).catch(() => undefined);
    for (const id of ["loose/../armory.json", "home/../../armory.json", "loose/link.txt", "../armory.json", "home/", "", "home/..", "home/.x", "nope/a"]) {
      await assert.rejects(openPaper(root, id), /isn’t here|Choose where/, id);
      await assert.rejects(deletePaper(root, id), /isn’t here|Choose where/, id);
    }
    assert.ok(!(await ids()).includes("loose/link.txt"));
  });
  it("downloads anything that could run, and shows the rest", async () => {
    for (const [name, type, way] of [["a.html", "application/octet-stream", "attachment"], ["a.svg", "application/octet-stream", "attachment"], ["b.pdf", "application/pdf", "inline"], ["naïve (1).txt", "text/plain; charset=utf-8", "inline"]] as const) {
      const { headers, body } = await openPaper(root, (await add("people", name)).id);
      body.destroy();
      assert.deepEqual([headers["content-type"], headers["content-disposition"]?.split(";")[0]], [type, way]);
    }
  });
  it("renames, moves, edits notes and deletes", async () => {
    const vet = await saveNote(root, "contacts", "Vet", "555 0100");
    assert.equal(vet.id, "contacts/Vet.txt");
    assert.equal((await saveNote(root, "contacts", "", "555 0199", vet.id)).id, vet.id);
    const moved = await movePaper(root, vet.id, { shelf: "pets", name: "Our vet" });
    assert.equal(moved.id, "pets/Our vet.txt");
    assert.equal(await readFile(path.join(root, "papers", "Pets", "Our vet.txt"), "utf8"), "555 0199");
    assert.equal((await movePaper(root, moved.id, { name: "our vet" })).id, "pets/our vet.txt");
    await assert.rejects(saveNote(root, "pets", "", "x", "home/Policy.pdf"), /Only notes/);
    await deletePaper(root, "pets/our vet.txt");
    assert.ok(!(await ids()).some((id) => id.startsWith("pets/")));
  });
  it("copies to another drive, and keeps what was changed there", async () => {
    const dest = path.join(root, "copy");
    await mkdir(dest);
    let bytes = 0;
    const carry = () => carryPapers(root, dest, new AbortController().signal, (n) => { bytes += n; });
    await carry();
    assert.equal(bytes, (await listPapers(root)).papers.reduce((sum, paper) => sum + paper.bytes, 0));
    const there = path.join(dest, "papers", "Home and car", "Policy.pdf");
    await writeFile(there, "changed there");
    await carry();
    assert.equal(await readFile(there, "utf8"), "changed there");
    await writeFile(path.join(root, "papers", "Home and car", "Policy.pdf"), "newer");
    await utimes(path.join(root, "papers", "Home and car", "Policy.pdf"), new Date(), new Date(Date.now() + 60_000));
    await carry();
    assert.equal(await readFile(there, "utf8"), "newer");
  });
});
