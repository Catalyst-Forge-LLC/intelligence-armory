import { trimChars } from "./html.js";
/**
 * Files a person attaches to a question. The page reads them in the browser
 * and sends text, or a picture shrunk to a sensible size. Here a file becomes
 * numbered passages, exactly like a page from a book, so an answer can point
 * at the part it used and its figures can be checked.
 */

export interface AskFile {
  name: string;
  kind: "text" | "image";
  /** For text. */
  text?: string;
  /** For a picture: a base64 data address. */
  data?: string;
}

export interface FilePassage {
  title: string;
  passage: string;
}

export const MAX_FILES = 6;
export const MAX_IMAGES = 4;
const MAX_TEXT = 2_000_000;
const MAX_IMAGE = 12_000_000;
/** About 3,000 words. The model's working memory also has to hold the conversation and the answer. */
const ROOM = 12_000;
const PART = 1_500;

export function parseFiles(value: unknown): AskFile[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("Those files couldn’t be read.");
  if (value.length > MAX_FILES) throw new Error(`Attach up to ${MAX_FILES} files at a time.`);
  const files = value.map((row): AskFile => {
    const file = row as Partial<AskFile> | null;
    const name = typeof file?.name === "string" ? file.name.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    if (file?.kind === "image" && typeof file.data === "string" && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(file.data)) {
      if (file.data.length > MAX_IMAGE) throw new Error(`${name || "That picture"} is too large.`);
      return { name: name || "Picture", kind: "image", data: file.data };
    }
    if (file?.kind === "text" && typeof file.text === "string") {
      if (!file.text.trim()) throw new Error(`${name || "That file"} has no text in it.`);
      return { name: name || "File", kind: "text", text: file.text.slice(0, MAX_TEXT) };
    }
    throw new Error(`${name || "That file"} couldn’t be read.`);
  });
  if (files.filter((file) => file.kind === "image").length > MAX_IMAGES) throw new Error(`Attach up to ${MAX_IMAGES} pictures at a time.`);
  return files;
}

/** Splits on blank lines, then lines, then length, and keeps the layout. A table row or a line of code stays whole. */
export function splitText(text: string, size = PART): string[] {
  const out: string[] = [];
  let current = "";
  const push = () => {
    if (current.trim()) out.push(trimChars(current, "\n", "start").trimEnd());
    current = "";
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (current && (current.length + line.length + 1 > size || (!line.trim() && current.length > size * 0.7))) push();
    if (line.length <= size) {
      current += `${line}\n`;
      continue;
    }
    push();
    for (let at = 0; at < line.length; at += size) out.push(line.slice(at, at + size));
  }
  push();
  return out;
}

export interface ReadFiles {
  passages: FilePassage[];
  /** Files too long to read whole. Only the parts nearest the question were used. */
  partial: string[];
}

/** Whole files when they fit. Otherwise the opening of each, and the parts that share the most words with the question. */
export function readFiles(files: readonly AskFile[], score: (text: string) => number, room = ROOM): ReadFiles {
  const texts = files.filter((file) => file.kind === "text");
  const share = Math.floor(room / Math.max(1, texts.length));
  // What a short file leaves unused goes to the long ones.
  const short = texts.filter((file) => (file.text ?? "").length <= share);
  const left = room - short.reduce((sum, file) => sum + (file.text ?? "").length, 0);
  const each = Math.floor(left / Math.max(1, texts.length - short.length));
  const passages: FilePassage[] = [];
  const partial: string[] = [];
  for (const file of texts) {
    const text = (file.text ?? "").trim();
    if (text.length <= Math.max(share, each)) {
      passages.push({ title: file.name, passage: text });
      continue;
    }
    partial.push(file.name);
    const parts = splitText(text).map((passage, index) => ({ passage, index, score: index === 0 ? Infinity : score(passage) }));
    let used = 0;
    parts.sort((a, b) => b.score - a.score || a.index - b.index)
      .filter((part) => {
        if (used + part.passage.length > each) return false;
        used += part.passage.length;
        return true;
      })
      .sort((a, b) => a.index - b.index)
      .forEach((part) => passages.push({ title: `${file.name}, part ${part.index + 1} of ${parts.length}`, passage: part.passage }));
  }
  return { passages, partial };
}

/** A photo cannot settle whether something is safe to eat. The page says so whatever the model answers. */
export function asksIfEdible(question: string): boolean {
  return /\b(?:edible|eat(?:en|ing)?|poison\w*|toxic|mushrooms?|fung(?:us|i)|berr(?:y|ies)|forag\w*|toadstools?)\b/i.test(question);
}
