/** Turns model text into blocks the page can draw. Nothing here is treated as HTML. */

export type Inline = { kind: "text"; text: string } | { kind: "bold"; text: string } | { kind: "cite"; n: number };
export interface Block {
  kind: "p" | "ol" | "ul";
  items: Inline[][];
  start?: number;
}

function inline(text: string, sources: number): Inline[] {
  const out: Inline[] = [];
  const push = (value: string) => {
    if (value) out.push({ kind: "text", text: value });
  };
  let at = 0;
  for (const match of text.matchAll(/\*\*([^*]+)\*\*|\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    push(text.slice(at, match.index));
    at = (match.index ?? 0) + match[0].length;
    if (match[1]) out.push({ kind: "bold", text: match[1] });
    // A number with no page behind it is dropped, not shown as if it were a source.
    for (const part of (match[2] ?? "").split(",")) {
      const n = Number(part);
      if (part && n >= 1 && n <= sources) out.push({ kind: "cite", n });
    }
  }
  push(text.slice(at));
  return out;
}

export function answerBlocks(text: string, sources: number): Block[] {
  const blocks: Block[] = [];
  let fresh = true;
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^#{1,6}\s+/, "");
    if (!line) {
      fresh = true;
      continue;
    }
    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(line);
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const kind = numbered ? "ol" : bullet ? "ul" : "p";
    const body = inline(numbered?.[2] ?? bullet?.[1] ?? line, sources);
    const last = blocks.at(-1);
    // Models put blank lines between steps. They are still one list.
    if (last && last.kind === kind && kind !== "p") last.items.push(body);
    else if (last && kind === "p" && last.kind === "p" && !fresh) last.items[0]?.push({ kind: "text", text: " " }, ...body);
    else blocks.push({ kind, items: [body], ...(numbered ? { start: Number(numbered[1]) } : {}) });
    fresh = false;
  }
  return blocks;
}

/** Reads one JSON object per line from a streaming reply. */
export async function* jsonLines<T>(response: Response): AsyncGenerator<T> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) yield JSON.parse(line) as T;
    if (done) break;
  }
  if (buffer.trim()) yield JSON.parse(buffer) as T;
}

/** "about 20 minutes left", from what has arrived lately. */
export function timeLeft(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 90) return "about a minute left";
  const minutes = seconds / 60;
  if (minutes < 55) return `about ${minutes < 10 ? Math.round(minutes) : Math.round(minutes / 5) * 5} minutes left`;
  const hours = minutes / 60;
  if (hours < 1.5) return "about an hour left";
  if (hours < 30) return `about ${Math.round(hours)} hours left`;
  return `about ${Math.round(hours / 24)} days left`;
}
