import { readAttachment } from "$lib/attach";
import { api } from "$lib/api";
import { fetchPaper, SHELVES, type Paper } from "$lib/papers";

/**
 * Reads every paper so Ask can look through them all. What was read stays in
 * this window's memory and is gone when it closes.
 */

export interface PaperText { id: string; name: string; shelf: string; text: string }

const PICTURE = /\.(?:jpe?g|png|webp|gif|bmp|heic|heif|tiff?)$/i;
const READABLE = /\.(?:pdf|docx|txt|md|csv|tsv|json|log|html?|xml|eml|srt)$/i;
const read = new Map<string, { stamp: string; text: string | null }>();

export async function readAllPapers(say: (done: number, total: number) => void, signal: AbortSignal): Promise<{ papers: PaperText[]; unread: string[] }> {
  const { papers } = await api<{ papers: Paper[] }>("/api/papers");
  const here = new Set(papers.map((paper) => paper.id));
  for (const id of read.keys()) if (!here.has(id)) read.delete(id);
  const stamp = (paper: Paper) => `${paper.updated_at} ${paper.bytes}`;
  const fresh = papers.filter((paper) => read.get(paper.id)?.stamp !== stamp(paper));
  for (const [index, paper] of fresh.entries()) {
    if (signal.aborted) throw new Error("Stopped");
    say(index + 1, fresh.length);
    read.set(paper.id, { stamp: stamp(paper), text: await words(paper) });
  }
  const text = (paper: Paper) => read.get(paper.id)?.text ?? null;
  return {
    papers: papers.flatMap((paper) => {
      const found = text(paper);
      return found === null ? [] : [{ id: paper.id, name: paper.name, shelf: SHELVES.find((row) => row.id === paper.shelf)?.name ?? "", text: found }];
    }),
    unread: papers.filter((paper) => text(paper) === null).map((paper) => paper.name),
  };
}

/** Null when there are no words to read: a photo, a scan, a locked PDF. One bad file never stops the rest. */
async function words(paper: Paper): Promise<string | null> {
  if (PICTURE.test(paper.name) || !READABLE.test(paper.name)) return null;
  try {
    return (await readAttachment(await fetchPaper(paper.id))).text ?? null;
  } catch {
    return null;
  }
}
