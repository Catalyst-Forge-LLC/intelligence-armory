import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "node:test";
import { deleteAllChats, deleteChat, listChats, openChat, renameChat, saveChat } from "../src/chats.js";

it("saves, finds, renames and deletes conversations", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ia-chats-"));
  try {
    assert.deepEqual(await listChats(root), []);
    const water = { id: "aaaaaaaa-1", turns: [{ question: "How do I  store\nwater?", answer: "In clean jugs [1].", sources: [{ n: 1 }] }] };
    await saveChat(root, water, "2026-12-01T00:00:00Z");
    await saveChat(root, { id: "bbbbbbbb-2", turns: [{ question: "x".repeat(300), answer: "" }] }, "2026-12-02T00:00:00Z");
    assert.deepEqual((await listChats(root)).map((row) => row.id), ["bbbbbbbb-2", "aaaaaaaa-1"]);
    assert.equal((await listChats(root))[0]!.title.length, 90);
    assert.deepEqual((await listChats(root, "CLEAN jugs")).map((row) => row.title), ["How do I store water?"]);
    await renameChat(root, "aaaaaaaa-1", " Water ");
    await saveChat(root, { ...water, turns: [...water.turns, { question: "And food?", answer: "Tins." }] }, "2026-12-03T00:00:00Z");
    const back = await openChat(root, "aaaaaaaa-1");
    assert.deepEqual([back.title, back.created_at, back.turns.length, back.turns[0]!.sources], ["Water", "2026-12-01T00:00:00Z", 2, [{ n: 1 }]]);
    await writeFile(path.join(root, "chats", "cccccccc-3.json"), "{broken");
    assert.equal((await listChats(root)).length, 2);
    await deleteChat(root, "bbbbbbbb-2");
    assert.equal((await listChats(root)).length, 1);
    for (const id of ["../armory", "..\\armory-file", "A", "aaaaaaaa/../x"]) await assert.rejects(openChat(root, id), /isn’t here/);
    await assert.rejects(saveChat(root, { id: "../../evil-file", turns: water.turns }), /isn’t here/);
    await assert.rejects(saveChat(root, { id: "dddddddd-4", turns: [] }), /nothing to save/);
    await writeFile(path.join(root, "chats", "notes.txt"), "mine");
    await deleteAllChats(root);
    assert.deepEqual(await readdir(path.join(root, "chats")), ["notes.txt"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
