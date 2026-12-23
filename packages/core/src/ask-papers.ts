import { givesAmount } from "./ask-animals.js";
import { splitText } from "./ask-files.js";

/**
 * Asking across all of the reader's own papers. The page reads them in the
 * browser and sends their text with the question. This picks the parts that
 * bear on it. Nothing is written down: no index and no copy.
 */

export interface AskPaper {
  /** `pets/Rabies certificate.pdf` */
  id: string;
  name: string;
  /** Where it is kept, such as "Pets". Empty when it isn't sorted. */
  shelf: string;
  text: string;
}

export interface PaperPassage {
  paper: AskPaper;
  title: string;
  passage: string;
}

export const MAX_PAPERS = 2000;
const MAX_TEXT = 2_000_000;
/** All of them together. */
const MAX_ALL = 30_000_000;
/** The same share of the model's working memory that attached files get. */
const ROOM = 12_000;
const MAX_USED = 5;
/** A paper this short is given whole. */
const WHOLE = 3_500;

export function parsePapers(value: unknown): AskPaper[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error("Your papers couldn’t be read.");
  if (value.length > MAX_PAPERS) throw new Error(`Ask can look through up to ${MAX_PAPERS.toLocaleString("en-US")} papers.`);
  let left = MAX_ALL;
  return value.flatMap((row): AskPaper[] => {
    const paper = row as Partial<AskPaper> | null;
    if (typeof paper?.id !== "string" || typeof paper.name !== "string" || typeof paper.text !== "string" || !paper.text.trim()) return [];
    const text = paper.text.slice(0, Math.min(MAX_TEXT, left));
    left -= text.length;
    if (!text) return [];
    return [{ id: paper.id.slice(0, 400), name: paper.name.replace(/\s+/g, " ").trim().slice(0, 160), shelf: typeof paper.shelf === "string" ? paper.shelf.slice(0, 40) : "", text }];
  });
}

/** People ask in one word and paperwork answers in another. */
const SAME: readonly string[][] = [
  ["car", "auto", "automobile", "vehicle", "truck"],
  ["expire", "expiration", "expiry", "renew", "renewal", "end", "due", "valid", "until", "run", "period", "effective", "term"],
  ["shot", "vaccine", "vaccination", "immunization", "booster"],
  ["doctor", "physician", "dr", "gp", "provider"],
  ["vet", "veterinary", "veterinarian", "animal"],
  ["medicine", "medication", "prescription", "drug", "rx", "pill", "tablet"],
  ["phone", "number", "telephone", "tel", "mobile", "cell", "contact"],
  ["cost", "price", "premium", "amount", "total", "pay", "payment", "owe", "balance"],
  ["house", "home", "property", "dwelling", "homeowner"],
  ["insurance", "policy", "coverage", "insured", "insurer"],
  ["born", "birth", "birthday", "dob"],
  ["address", "street", "located"],
  ["allergy", "allergic", "allergen"],
  ["dose", "dosage", "mg", "daily"],
  ["passport", "travel"],
  ["license", "licence", "registration", "plate"],
];

const DATE = /\b(?:19|20)\d{2}\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/;

export type Stem = (word: string) => string;

const cached = new Map<string, string>();

function wordsOf(text: string, stem: Stem): string[] {
  return text.toLowerCase().replace(/[’']s\b/g, "").split(/[^\p{L}\p{N}+#]+/u).filter(Boolean).map((word) => {
    let out = cached.get(word);
    if (out === undefined) {
      out = stem(word);
      if (cached.size > 50_000) cached.clear();
      cached.set(word, out);
    }
    return out;
  });
}

/** Each asked-for word, with the words paperwork uses for the same thing. */
function meanings(terms: readonly string[], stem: Stem): Array<Map<string, number>> {
  const groups = SAME.map((group) => group.map(stem));
  return terms.map((term) => {
    const own = stem(term);
    const out = new Map<string, number>();
    for (const group of groups) if (group.includes(own)) for (const word of group) out.set(word, 0.6);
    out.set(own, 1);
    return out;
  });
}

/** The parts of the papers nearest the question, best paper first. Empty when none of them share a word with it. */
export function pickPapers(papers: readonly AskPaper[], terms: readonly string[], stem: Stem, question = "", room = ROOM): PaperPassage[] {
  if (papers.length === 0) return [];
  const asked = meanings(terms, stem);
  const parts = papers.flatMap((paper) => {
    // "Home and car" is on the house policy too, so a group with two subjects says nothing about either.
    const label = new Set(wordsOf(`${paper.name.replace(/\.[a-z0-9]{1,8}$/i, "")} ${/ and /.test(paper.shelf) ? "" : paper.shelf}`, stem));
    const pieces = paper.text.length <= WHOLE ? [paper.text.trim()] : splitText(paper.text);
    return pieces.map((passage, index) => {
      const counts = new Map<string, number>();
      const words = wordsOf(passage, stem);
      for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
      return { paper, label, passage, index, of: pieces.length, counts, length: words.length, score: 0 };
    });
  });
  const wantsDate = /\b(?:when|what (?:date|day|year)|how long|until|expir\w*|due|valid|renew\w*)\b/i.test(question);
  const average = parts.reduce((sum, part) => sum + part.length, 0) / Math.max(1, parts.length) || 1;
  for (const words of asked) {
    const holds = (part: (typeof parts)[number]) => [...words.keys()].some((word) => part.counts.has(word) || part.label.has(word));
    const having = parts.filter(holds);
    // A word in every paper says little about which one is meant. Counted by paper, so a long one isn't marked down for repeating itself.
    const count = new Set(having.map((part) => part.paper)).size;
    const rare = Math.log(1 + (papers.length - count + 0.5) / (count + 0.5));
    for (const part of having) {
      let best = 0;
      for (const [word, weight] of words) {
        const count = part.counts.get(word) ?? 0;
        const inText = (count * 2.2) / (count + 1.2 * (0.25 + 0.75 * (part.length / average)));
        best = Math.max(best, weight * (inText + (part.label.has(word) ? 1.6 : 0)));
      }
      part.score += rare * best;
    }
  }
  // "When does it run out?" is answered by a date, whatever word stands beside it.
  if (wantsDate) for (const part of parts) if (DATE.test(part.passage)) part.score *= 1.5;
  const byPaper = new Map<AskPaper, typeof parts>();
  for (const part of parts) byPaper.set(part.paper, [...(byPaper.get(part.paper) ?? []), part]);
  const ranked = [...byPaper.entries()].map(([paper, rows]) => ({ paper, rows, score: Math.max(...rows.map((row) => row.score)) })).filter((row) => row.score > 0).sort((a, b) => b.score - a.score);
  const top = ranked[0]?.score ?? 0;
  const out: PaperPassage[] = [];
  let left = room;
  for (const { paper, rows, score } of ranked.slice(0, MAX_USED)) {
    if (score < top * 0.35) break;
    // The nearest paper may fill most of the space, and always leaves some for the next.
    // The front page says whose it is and what it covers.
    const front = out.length === 0 ? rows[0] : undefined;
    let share = out.length === 0 ? Math.ceil(left * 0.7) : left;
    const taken = [...rows].sort((a, b) => Number(b === front) - Number(a === front) || b.score - a.score || a.index - b.index).filter((row) => {
      if (row.passage.length > share || (row.score <= 0 && rows.length > 1 && row !== front)) return false;
      share -= row.passage.length;
      left -= row.passage.length;
      return true;
    });
    for (const row of taken.sort((a, b) => a.index - b.index)) {
      out.push({ paper, title: row.of > 1 ? `${paper.name}, part ${row.index + 1} of ${row.of}` : paper.name, passage: row.passage });
    }
  }
  if (out.length > 0) return out;
  // Words that match nothing, and few enough papers to read them all. Never a dose nobody asked about.
  const rest = papers.filter((paper) => !givesAmount(paper.text));
  if (papers.length > MAX_USED || rest.reduce((sum, paper) => sum + paper.text.length, 0) > room) return [];
  return rest.map((paper) => ({ paper, title: paper.name, passage: paper.text.trim() }));
}
