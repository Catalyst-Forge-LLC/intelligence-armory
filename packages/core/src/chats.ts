import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { nowIso, writeJson } from "./jsonfile.js";

/**
 * Saved conversations, one JSON file each under `chats/` in the armory. They
 * are plain text on the person's own drive. "Take it" does not copy them, so
 * a drive made for someone else carries none.
 */

export const CHAT_SCHEMA = "ia.chat/1" as const;
const FOLDER = "chats";
const MAX_BYTES = 48 * 1024 * 1024;
const MAX_TITLE = 90;

export interface SavedTurn {
  question: string;
  answer: string;
  [extra: string]: unknown;
}

export interface SavedChat {
  schema: typeof CHAT_SCHEMA;
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  turns: SavedTurn[];
}

export type ChatSummary = Pick<SavedChat, "id" | "title" | "created_at" | "updated_at"> & { questions: number };

function chatFile(root: string, id: string): string {
  if (!/^[a-z0-9][a-z0-9-]{7,63}$/.test(id)) throw new Error("That chat isn’t here.");
  return path.join(root, FOLDER, `${id}.json`);
}

function cleanTitle(value: string): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1).trimEnd()}…` : line;
}

function isChat(value: unknown): value is SavedChat {
  const chat = value as SavedChat | null;
  return chat?.schema === CHAT_SCHEMA && typeof chat.id === "string" && typeof chat.title === "string" && typeof chat.updated_at === "string" && Array.isArray(chat.turns);
}

async function readChat(file: string): Promise<SavedChat | null> {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    return isChat(value) ? value : null;
  } catch {
    // A damaged file should not hide the other conversations.
    return null;
  }
}

async function chatFiles(root: string): Promise<string[]> {
  try {
    return (await readdir(path.join(root, FOLDER))).filter((name) => /^[a-z0-9][a-z0-9-]{7,63}\.json$/.test(name)).map((name) => path.join(root, FOLDER, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** Newest first. A search looks at titles, questions, and answers. */
export async function listChats(root: string, search = ""): Promise<ChatSummary[]> {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const chats = (await Promise.all((await chatFiles(root)).map(readChat))).filter((chat): chat is SavedChat => chat !== null);
  return chats
    .filter((chat) => {
      if (words.length === 0) return true;
      const text = [chat.title, ...chat.turns.flatMap((turn) => [turn.question, turn.answer])].join("\n").toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map(({ id, title, created_at, updated_at, turns }) => ({ id, title, created_at, updated_at, questions: turns.length }));
}

export async function openChat(root: string, id: string): Promise<SavedChat> {
  const chat = await readChat(chatFile(root, id));
  if (!chat) throw new Error("That chat isn’t here.");
  return chat;
}

export async function saveChat(root: string, payload: unknown, now = nowIso()): Promise<ChatSummary> {
  const body = (payload ?? {}) as { id?: unknown; turns?: unknown };
  const id = typeof body.id === "string" ? body.id : "";
  const file = chatFile(root, id);
  if (!Array.isArray(body.turns) || body.turns.length === 0) throw new Error("There’s nothing to save yet.");
  const turns = body.turns.map((turn): SavedTurn => {
    const row = turn as SavedTurn;
    if (typeof row?.question !== "string" || typeof row.answer !== "string") throw new Error("That chat couldn’t be read.");
    return row;
  });
  if (JSON.stringify(turns).length > MAX_BYTES) throw new Error("This chat is too long to save. Start a new one.");
  const old = await readChat(file);
  const chat: SavedChat = {
    schema: CHAT_SCHEMA,
    id,
    title: old?.title ?? (cleanTitle(turns[0]?.question ?? "") || "Untitled chat"),
    created_at: old?.created_at ?? now,
    updated_at: now,
    turns,
  };
  await mkdir(path.dirname(file), { recursive: true });
  await writeJson(file, chat);
  return { id, title: chat.title, created_at: chat.created_at, updated_at: now, questions: turns.length };
}

export async function renameChat(root: string, id: string, title: string): Promise<ChatSummary> {
  const chat = await openChat(root, id);
  const next = cleanTitle(title);
  if (!next) throw new Error("Give the chat a name.");
  await writeJson(chatFile(root, id), { ...chat, title: next });
  return { id, title: next, created_at: chat.created_at, updated_at: chat.updated_at, questions: chat.turns.length };
}

export async function deleteChat(root: string, id: string): Promise<void> {
  await rm(chatFile(root, id), { force: true });
}

export async function deleteAllChats(root: string): Promise<number> {
  const files = await chatFiles(root);
  await Promise.all(files.map((file) => rm(file, { force: true })));
  return files.length;
}
