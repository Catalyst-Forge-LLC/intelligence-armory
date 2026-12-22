/**
 * Reads attached files in the browser. Text comes out as text. A picture is
 * shrunk and redrawn, which also drops the location a phone hides inside it.
 */

export interface Attachment {
  id: string;
  name: string;
  kind: "text" | "image";
  text?: string;
  data?: string;
}

export const MAX_FILES = 6;
const MAX_BYTES = 60_000_000;
const MAX_EDGE = 1280;
const MAX_CHARS = 2_000_000;
/** For the file picker. Other plain-text files still work when dropped in. */
export const ACCEPT = "image/*,.pdf,.docx,.txt,.md,.csv,.tsv,.json,.log,.html,.xml,.yaml,.yml,.toml,.ini,.py,.js,.ts,.tsx,.jsx,.css,.sql,.sh,.ps1,.c,.h,.cpp,.cs,.java,.go,.rs,.rb,.php,.srt,.eml";

const id = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, "0")).join("");

export async function readAttachment(file: File): Promise<Attachment> {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is over 60 MB. Attach a smaller file, or just the part you need.`);
  if (file.size === 0) throw new Error(`${file.name} is empty.`);
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  if (file.type.startsWith("image/") && file.type !== "image/svg+xml") return { id: id(), name: file.name || "Picture", kind: "image", data: await picture(file) };
  if (extension === "heic" || extension === "heif") throw new Error(`${file.name} is an iPhone HEIC photo, which this app can’t open. Save it as JPEG first.`);
  const text = extension === "pdf" || file.type === "application/pdf" ? await pdfText(file)
    : extension === "docx" ? await wordText(file)
    : extension === "html" || extension === "htm" ? pageText(await file.text())
    : await plainText(file);
  if (!text.trim()) throw new Error(extension === "pdf" ? `${file.name} is pictures of pages, with no text to read. Attach a screenshot of the page you need instead.` : `${file.name} has no text in it.`);
  return { id: id(), name: file.name, kind: "text", text: text.slice(0, MAX_CHARS) };
}

async function picture(file: File): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`${file.name || "That picture"} couldn’t be opened. Try saving it as JPEG or PNG.`);
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const paint = canvas.getContext("2d");
  if (!paint) throw new Error("This browser couldn’t read the picture.");
  // JPEG has no transparency. Without this, a clear background turns black.
  paint.fillStyle = "#fff";
  paint.fillRect(0, 0, canvas.width, canvas.height);
  paint.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.86);
}

async function plainText(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  // Text has no zero bytes. Spreadsheets, archives and programs do.
  if (bytes.subarray(0, 8000).includes(0)) throw new Error(`${file.name} isn’t a kind of file this can read. PDFs, Word files, pictures and plain text work.`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function pageText(html: string): string {
  const page = new DOMParser().parseFromString(html, "text/html");
  page.querySelectorAll("script, style, noscript, template").forEach((node) => node.remove());
  page.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, h5, h6, br").forEach((node) => node.append("\n"));
  return (page.body.textContent ?? "").replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*/g, "\n\n");
}

async function pdfText(file: File): Promise<string> {
  // Loaded only when someone attaches a PDF. Both parts are served by this app.
  const [pdf, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdf.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdf.getDocument({ data: new Uint8Array(await file.arrayBuffer()), useSystemFonts: true });
  try {
    const document = await task.promise;
    let out = "";
    for (let number = 1; number <= document.numPages && out.length < MAX_CHARS; number += 1) {
      const content = await (await document.getPage(number)).getTextContent();
      const text = content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join("");
      if (text.trim()) out += `${document.numPages > 1 ? `Page ${number}\n` : ""}${text.trim()}\n\n`;
    }
    return out;
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException") throw new Error(`${file.name} is locked with a password. Save an unlocked copy and attach that.`);
    throw new Error(`${file.name} couldn’t be opened. The PDF may be damaged.`);
  } finally {
    void task.destroy();
  }
}

/** A .docx is a zip with the words in one XML file. */
async function wordText(file: File): Promise<string> {
  const xml = await fromZip(await file.arrayBuffer(), "word/document.xml").catch(() => null);
  if (xml === null) throw new Error(`${file.name} couldn’t be opened. Try saving it as a PDF.`);
  const page = new DOMParser().parseFromString(xml, "application/xml");
  const space = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const words = (node: Element): string => Array.from(node.getElementsByTagNameNS(space, "*"))
    .map((part) => (part.localName === "t" ? part.textContent ?? "" : part.localName === "tab" && part.parentElement?.localName === "r" ? "\t" : part.localName === "br" ? "\n" : "")).join("");
  const body = page.getElementsByTagNameNS(space, "body")[0];
  if (!body) return "";
  const out: string[] = [];
  for (const block of Array.from(body.children)) {
    if (block.localName === "tbl") {
      for (const row of Array.from(block.getElementsByTagNameNS(space, "tr"))) out.push(Array.from(row.getElementsByTagNameNS(space, "tc")).map(words).join(" | "));
      out.push("");
    } else out.push(words(block));
  }
  return out.join("\n");
}

async function fromZip(buffer: ArrayBuffer, name: string): Promise<string> {
  const view = new DataView(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("not a zip");
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
    const [method, size, nameLength, extra, comment, start] = [view.getUint16(at + 10, true), view.getUint32(at + 20, true), view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true), view.getUint32(at + 42, true)];
    if (new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength)) === name) {
      const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
      const body = new Blob([buffer.slice(from, from + size)]);
      if (method === 0) return body.text();
      return new Response(body.stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
    }
    at += 46 + nameLength + extra + comment;
  }
  throw new Error("not in the zip");
}
