/**
 * Reads text out of HTML and trims strings in one pass. Pages come from other
 * people's websites and archives, so nothing here may slow to a crawl on a page
 * that was built to be awkward.
 */

/** Drops the given characters from one or both ends. */
export function trimChars(value: string, chars: string, ends: "start" | "end" | "both" = "both"): string {
  let from = 0;
  let to = value.length;
  if (ends !== "end") while (from < to && chars.includes(value.charAt(from))) from += 1;
  if (ends !== "start") while (to > from && chars.includes(value.charAt(to - 1))) to -= 1;
  return value.slice(from, to);
}

const BLOCK = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "section", "article", "header", "footer", "table", "blockquote"]);

/** The page's words, with tags, comments, scripts and styles taken out. Entities are left as they are. */
export function stripTags(html: string, opts: { breaks?: boolean } = {}): string {
  const out: string[] = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) break;
    out.push(html.slice(at, open));
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      out.push(" ");
      // A comment that never ends hides the rest of the page, as it does in a browser.
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    // "x < 5" is not a tag.
    if (!/[a-z/!?]/i.test(html.charAt(open + 1))) {
      out.push("<");
      at = open + 1;
      continue;
    }
    const close = html.indexOf(">", open + 1);
    if (close < 0) {
      at = html.length;
      break;
    }
    const name = /^<\/?([a-z][a-z0-9]*)/i.exec(html.slice(open, Math.min(close, open + 20)))?.[1]?.toLowerCase() ?? "";
    const ending = html.charAt(open + 1) === "/";
    out.push(opts.breaks && (name === "br" || (ending && BLOCK.has(name))) ? "\n" : " ");
    at = close + 1;
    if (!ending && (name === "script" || name === "style")) {
      const end = name === "script" ? /<\/script[\s/>]/gi : /<\/style[\s/>]/gi;
      end.lastIndex = at;
      const found = end.exec(html);
      const past = found ? html.indexOf(">", found.index) : -1;
      at = past < 0 ? html.length : past + 1;
    }
  }
  out.push(html.slice(at));
  return out.join("");
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  ndash: "-",
  mdash: "-",
  hellip: "...",
  rsquo: "'",
  lsquo: "'",
  rdquo: "\"",
  ldquo: "\"",
};

/** Each entity once: `&amp;lt;` is the text `&lt;`, not a `<`. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]{1,8}|[a-zA-Z]{1,32});/g, (all, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return all;
      return String.fromCodePoint(code);
    }
    return ENTITIES[body] ?? all;
  });
}

/** Every opening tag with this name, and where it ends. */
export function* openTags(html: string, name: string): Generator<{ tag: string; end: number }> {
  const start = new RegExp(`<${name}(?=[\\s/>])`, "gi");
  for (let match = start.exec(html); match; match = start.exec(html)) {
    const close = html.indexOf(">", match.index);
    if (close < 0) return;
    start.lastIndex = close + 1;
    yield { tag: html.slice(match.index, close + 1), end: close + 1 };
  }
}

/** What sits between the first `<name>` and its `</name>`. */
export function inside(html: string, name: string): string | null {
  for (const { end } of openTags(html, name)) {
    const close = new RegExp(`</${name}[\\s>]`, "gi");
    close.lastIndex = end;
    const found = close.exec(html);
    return found ? html.slice(end, found.index) : null;
  }
  return null;
}
