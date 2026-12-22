import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, lstat, mkdir, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { trimChars } from "./html.js";
import { insideRoot } from "./paths.js";

/**
 * The person's own papers: insurance, prescriptions, vet records, who to call.
 * Ordinary files in ordinary folders under `papers/`, so they open without the
 * app, and a file dropped into a folder shows up here. Nothing else in the
 * armory reads them: not search, not other programs that connect to it. A copy
 * made with "Take it" leaves them out unless the person ticks the box.
 */

export const SHELVES = [
  { id: "people", folder: "People" },
  { id: "health", folder: "Health" },
  { id: "pets", folder: "Pets" },
  { id: "home", folder: "Home and car" },
  { id: "money", folder: "Money" },
  { id: "contacts", folder: "Contacts" },
] as const;
/** Files left loose in the papers folder. */
export const LOOSE = "loose";
export type ShelfId = (typeof SHELVES)[number]["id"] | typeof LOOSE;

const FOLDER = "papers";
export const MAX_PAPER = 200 * 1024 * 1024;
const MAX_NOTE = 200_000;
const HIDDEN = /^(?:\.|~\$|desktop\.ini$|thumbs\.db$)|\.partial$/i;

export interface Paper {
  /** `people/Passport.pdf` */
  id: string;
  shelf: ShelfId;
  name: string;
  bytes: number;
  updated_at: string;
}

function shelfDir(root: string, shelf: string): string {
  if (shelf === LOOSE) return path.join(root, FOLDER);
  const found = SHELVES.find((row) => row.id === shelf);
  if (!found) throw new Error("Choose where to keep it.");
  return path.join(root, FOLDER, found.folder);
}

function locate(root: string, id: string): { shelf: ShelfId; name: string; abs: string } {
  const cut = id.indexOf("/");
  const shelf = id.slice(0, cut);
  const name = id.slice(cut + 1);
  if (cut < 1 || !name || name === "." || name === ".." || /[/\\\0]/.test(name) || HIDDEN.test(name)) throw new Error("That paper isn’t here.");
  const dir = shelfDir(root, shelf);
  const abs = path.join(dir, name);
  // A colon would reach a hidden stream on Windows.
  if (path.dirname(abs) !== dir || !insideRoot(dir, abs) || (process.platform === "win32" && name.includes(":"))) throw new Error("That paper isn’t here.");
  return { shelf: shelf as ShelfId, name, abs };
}

/** A name every kind of drive accepts. */
export function cleanName(value: string): string {
  const flat = trimChars(trimChars(value.normalize("NFC").replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " "), ".~ ", "start"), ". ", "end");
  const extension = /\.[A-Za-z0-9]{1,8}$/.exec(flat)?.[0] ?? "";
  let stem = flat.slice(0, flat.length - extension.length).trim().slice(0, 110).trim();
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) stem = `${stem} file`;
  return `${stem || "Untitled"}${extension}`;
}

async function describe(root: string, id: string): Promise<Paper> {
  const { shelf, name, abs } = locate(root, id);
  // A link could point anywhere on the computer, so links are not papers.
  const info = await lstat(abs).catch(() => null);
  if (!info?.isFile()) throw new Error("That paper isn’t here.");
  return { id, shelf, name, bytes: info.size, updated_at: info.mtime.toISOString() };
}

export async function listPapers(root: string): Promise<{ folder: string; papers: Paper[] }> {
  const papers: Paper[] = [];
  for (const shelf of [...SHELVES.map((row) => row.id), LOOSE]) {
    const names = await readdir(shelfDir(root, shelf), { withFileTypes: true }).catch(() => []);
    for (const entry of names) {
      if (!entry.isFile() || HIDDEN.test(entry.name)) continue;
      const paper = await describe(root, `${shelf}/${entry.name}`).catch(() => null);
      if (paper) papers.push(paper);
    }
  }
  papers.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  return { folder: path.join(path.resolve(root), FOLDER), papers };
}

export async function findPaper(root: string, id: string): Promise<Paper & { abs: string }> {
  return { ...await describe(root, id), abs: locate(root, id).abs };
}

/** The name itself, or "Passport (2).pdf" when that one is taken. */
async function freeName(dir: string, name: string): Promise<string> {
  const extension = path.extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let n = 1; n < 1000; n += 1) {
    const next = n === 1 ? name : `${stem} (${n})${extension}`;
    if (!(await lstat(path.join(dir, next)).catch(() => null))) return next;
  }
  throw new Error("There are too many papers with that name. Give this one another.");
}

function explain(error: unknown): Error {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC") return new Error("The drive is full, so it wasn’t saved.");
  if (code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "EBUSY") return new Error("The file or drive can’t be changed right now. Close the file if it’s open, and check that the drive isn’t locked.");
  return error instanceof Error ? error : new Error(String(error));
}

export async function addPaper(root: string, shelf: string, name: string, body: Readable): Promise<Paper> {
  const dir = shelfDir(root, shelf);
  const partial = path.join(dir, `.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.partial`);
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, next) {
      size += chunk.length;
      next(size > MAX_PAPER ? new Error("That file is over 200 MB. Papers are for smaller files.") : null, chunk);
    },
  });
  try {
    await mkdir(dir, { recursive: true });
    await pipeline(body, meter, createWriteStream(partial, { flags: "wx" }));
    if (size === 0) throw new Error("That file is empty.");
    const free = await freeName(dir, cleanName(name));
    await rename(partial, path.join(dir, free));
    return await describe(root, `${shelf}/${free}`);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw explain(error);
  }
}

/** A new note, or new words for one that is already here. */
export async function saveNote(root: string, shelf: string, title: string, text: string, id = ""): Promise<Paper> {
  if (text.length > MAX_NOTE) throw new Error("That note is too long to save.");
  if (!text.trim()) throw new Error("Write something first.");
  try {
    if (id) {
      const paper = await findPaper(root, id);
      if (!/\.txt$/i.test(paper.name)) throw new Error("Only notes can be edited here.");
      await writeFile(`${paper.abs}.partial`, text, "utf8");
      await rename(`${paper.abs}.partial`, paper.abs);
      return await describe(root, id);
    }
    const dir = shelfDir(root, shelf);
    await mkdir(dir, { recursive: true });
    const name = await freeName(dir, `${cleanName(title.replace(/\.txt$/i, "")).replace(/^Untitled$/, "Note")}.txt`);
    await writeFile(path.join(dir, name), text, { encoding: "utf8", flag: "wx" });
    return await describe(root, `${shelf}/${name}`);
  } catch (error) {
    throw explain(error);
  }
}

export async function movePaper(root: string, id: string, to: { shelf?: string; name?: string }): Promise<Paper> {
  const paper = await findPaper(root, id);
  const shelf = to.shelf ?? paper.shelf;
  const dir = shelfDir(root, shelf);
  let name = paper.name;
  if (to.name !== undefined) {
    if (!to.name.trim()) throw new Error("Give it a name.");
    // Without its ending, Windows no longer knows what opens the file.
    const ending = path.extname(paper.name);
    name = cleanName(to.name.toLowerCase().endsWith(ending.toLowerCase()) ? to.name : `${to.name}${ending}`);
  }
  if (shelf === paper.shelf && name === paper.name) return describe(root, id);
  try {
    await mkdir(dir, { recursive: true });
    const recased = shelf === paper.shelf && name.toLowerCase() === paper.name.toLowerCase();
    const free = recased ? name : await freeName(dir, name);
    await rename(paper.abs, path.join(dir, free));
    return await describe(root, `${shelf}/${free}`);
  } catch (error) {
    throw explain(error);
  }
}

export async function deletePaper(root: string, id: string): Promise<void> {
  const paper = await findPaper(root, id);
  try {
    await rm(paper.abs);
  } catch (error) {
    throw explain(error);
  }
}

/** What a browser may show in a tab. Anything that could run a script is downloaded instead. */
const SHOWN: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".csv": "text/plain; charset=utf-8",
};

export async function openPaper(root: string, id: string): Promise<{ headers: Record<string, string>; body: Readable }> {
  const paper = await findPaper(root, id);
  const type = SHOWN[path.extname(paper.name).toLowerCase()];
  return {
    headers: {
      "content-type": type ?? "application/octet-stream",
      "content-length": String(paper.bytes),
      "content-disposition": `${type ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(paper.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "no-store",
    },
    body: createReadStream(paper.abs, paper.bytes > 0 ? { end: paper.bytes - 1 } : {}),
  };
}

export async function papersSize(root: string): Promise<{ count: number; bytes: number }> {
  const { papers } = await listPapers(root);
  return { count: papers.length, bytes: papers.reduce((sum, paper) => sum + paper.bytes, 0) };
}

/** Copies papers to another armory. A paper changed on the other drive since is kept as it is. */
export async function carryPapers(root: string, dest: string, signal: AbortSignal, onBytes: (bytes: number) => void): Promise<void> {
  for (const paper of (await listPapers(root)).papers) {
    if (signal.aborted) throw new Error("stopped");
    const from = locate(root, paper.id).abs;
    const to = locate(dest, paper.id).abs;
    const [here, there] = [await stat(from), await lstat(to).catch(() => null)];
    // Memory sticks record times to the nearest two seconds.
    if (!there || (there.isFile() && here.mtimeMs - there.mtimeMs > 2500)) {
      await mkdir(path.dirname(to), { recursive: true });
      await copyFile(from, `${to}.partial`);
      if ((await stat(`${to}.partial`)).size !== here.size) throw new Error(`${paper.name} didn’t copy cleanly. The drive may be failing. Try another one.`);
      await rename(`${to}.partial`, to);
      await utimes(to, here.atime, here.mtime).catch(() => undefined);
    }
    onBytes(paper.bytes);
  }
}
