import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHtmlListing, parseUpstream } from "../src/freshness.js";
import { decodeEntities, inside, openTags, stripTags, trimChars } from "../src/html.js";
import { cleanName } from "../src/papers.js";
import { normalizePath } from "../src/paths.js";

const text = (html: string) => decodeEntities(stripTags(html)).replace(/\s+/g, " ").trim();

describe("reading html", () => {
  it("keeps the words and drops the rest", () => {
    assert.equal(text("<p>Boil <b>water</b><!-- <p>not this --></p>"), "Boil water");
    assert.equal(text("<style>p{}</style >Cool it<br/>now"), "Cool it now");
    assert.equal(stripTags("<p>one</p><li>two</li>x<br>y", { breaks: true }).replace(/ /g, ""), "one\ntwo\nx\ny");
    assert.equal(text("Give it if weight < 5 kg or age > 3"), "Give it if weight < 5 kg or age > 3");
  });
  it("is not fooled by an odd closing tag", () => {
    for (const end of ["</script>", "</script >", "</SCRIPT\n>", "</script foo=\"1\">", "</script/>"]) assert.equal(text(`a<script>steal("</b>")${end}b`), "a b", end);
    assert.equal(text("a<script>never closed <b>x</b>"), "a");
  });
  it("undoes each entity once", () => {
    assert.equal(decodeEntities("&amp;lt;b&amp;gt; &lt;b&gt; &#39;&#x41; &nope; &#x110000;"), "&lt;b&gt; <b> 'A &nope; &#x110000;");
  });
  it("finds tags and what is inside them", () => {
    assert.deepEqual([...openTags("<a href=x>1</a><abbr>2</abbr><A>3</A>", "a")].map(({ tag }) => tag), ["<a href=x>", "<A>"]);
    assert.equal(inside("<title lang=en>Burns</title><title>2</title>", "title"), "Burns");
    assert.equal(inside("<title>open", "title"), null);
  });
  it("trims either end", () => {
    assert.deepEqual([trimChars("--a-b--", "-"), trimChars("//a//", "/", "end"), trimChars("//a//", "/", "start"), trimChars("---", "-")], ["a-b", "//a", "a//", ""]);
  });
  it("reads a listing, one link a line", () => {
    const { files } = parseHtmlListing('<a href="a.zim">a</a> <a href="b.zim">b</a> 2026-01-01 1.9G\n<a name="x">no</a>\n<A HREF="c%20d.zim">c</A>  12345678\n');
    assert.deepEqual(files.map((file) => [file.name, file.bytes, file.exact]), [["a.zim", 1_900_000_000, false], ["c d.zim", 12_345_678, true]]);
  });
  it("stays quick on pages built to be slow", () => {
    const n = 200_000;
    const started = Date.now();
    for (const piece of ["<", "<script", "<script>", "<style>", "<!--", "<a ", "<a href=\"x\">", "<link ", "<p", "&", "&#", "</script"]) {
      const page = piece.repeat(n / 4);
      text(page);
      stripTags(page, { breaks: true });
      inside(page, "title");
      inside(`<title>${page}`, "title");
      parseHtmlListing(page);
      parseUpstream(page);
      parseUpstream(`<feed opds><entry>${page}`);
    }
    parseHtmlListing(`<a href="a.zim">a</a>${"9".repeat(n)}x`);
    parseUpstream(`[pkg.rust-docs]${" ".repeat(n)}`.replace("[", "\u0020["));
    for (const char of [" ", ".", "/", "_"]) {
      cleanName(`a${char.repeat(n)}b`);
      normalizePath(`a${char.repeat(n)}b`);
    }
    assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  });
});
