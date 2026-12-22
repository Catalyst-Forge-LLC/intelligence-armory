/** Turns model text into blocks the page can draw. Nothing here is treated as HTML. */

export type Inline = { kind: "text" | "bold" | "italic" | "code"; text: string } | { kind: "cite"; n: number };
export type Block =
  | { kind: "p" | "h"; items: Inline[][] }
  | { kind: "ol" | "ul"; items: Inline[][]; start?: number }
  | { kind: "code"; text: string; language: string }
  | { kind: "table"; head: Inline[][]; rows: Inline[][][] };

function inline(text: string, sources: number): Inline[] {
  const out: Inline[] = [];
  const push = (value: string) => {
    if (value) out.push({ kind: "text", text: value });
  };
  let at = 0;
  for (const match of text.matchAll(/`([^`]+)`|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s](?:[^*]*[^*\s])?)\*(?![\w*])|\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    push(text.slice(at, match.index));
    at = (match.index ?? 0) + match[0].length;
    if (match[1]) out.push({ kind: "code", text: match[1] });
    else if (match[2]) out.push({ kind: "bold", text: match[2] });
    else if (match[3]) out.push({ kind: "italic", text: match[3] });
    // With no pages, a number in brackets is just part of the text.
    else if (sources === 0) push(match[0]);
    // A number with no page behind it is dropped, not shown as if it were a source.
    else for (const part of (match[4] ?? "").split(",")) if (Number(part) >= 1 && Number(part) <= sources) out.push({ kind: "cite", n: Number(part) });
  }
  push(text.slice(at));
  return out;
}

const cells = (line: string) => line.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

export function answerBlocks(text: string, sources: number): Block[] {
  const blocks: Block[] = [];
  const lines = text.split("\n");
  let fresh = true;
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    const line = raw.trim();
    const fence = /^(```+|~~~+)\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      // An answer still being written has no closing fence yet.
      while (++index < lines.length && !(lines[index] ?? "").trim().startsWith(fence[1] ?? "```")) body.push(lines[index] ?? "");
      blocks.push({ kind: "code", text: body.join("\n"), language: fence[2] ?? "" });
      fresh = true;
      continue;
    }
    if (!line || /^([-*_])\1{2,}$/.test(line)) {
      fresh = true;
      continue;
    }
    if (line.startsWith("|") && /^\|?[\s:|-]+$/.test((lines[index + 1] ?? "").trim()) && (lines[index + 1] ?? "").includes("-")) {
      const head = cells(line).map((cell) => inline(cell, sources));
      const rows: Inline[][][] = [];
      index += 1;
      while ((lines[index + 1] ?? "").trim().startsWith("|")) rows.push(cells((lines[++index] ?? "").trim()).map((cell) => inline(cell, sources)));
      blocks.push({ kind: "table", head, rows });
      fresh = true;
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const numbered = /^(\d+)[.)]\s+(.*)$/.exec(line);
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const kind = heading ? "h" : numbered ? "ol" : bullet ? "ul" : "p";
    const body = inline(heading?.[1] ?? numbered?.[2] ?? bullet?.[1] ?? line, sources);
    const last = blocks.at(-1);
    // Models put blank lines between steps. They are still one list.
    if (last && last.kind === kind && (kind === "ol" || kind === "ul")) last.items.push(body);
    // An indented bullet belongs to the step above it.
    else if (last?.kind === "ol" && kind === "ul" && /^\s{2,}/.test(raw)) last.items.at(-1)?.push({ kind: "text", text: "\n• " }, ...body);
    else if (last?.kind === "p" && kind === "p" && !fresh) last.items[0]?.push({ kind: "text", text: " " }, ...body);
    else if (kind === "ol") blocks.push({ kind, items: [body], start: Number(numbered?.[1]) });
    else blocks.push({ kind, items: [body] });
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
