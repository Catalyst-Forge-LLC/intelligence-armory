import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { scoreGguf } from "./run.js";
import type { CatalogFile, CatalogItem } from "./types.js";

/** Categories that hold a conversation. Embedding, speech, and scan models do not. */
const TALKS = new Set(["general-llm", "frontier-llm", "coding", "compact", "go-bag", "uncensored"]);

export interface HeldModel {
  item: CatalogItem;
  dir: string;
  /** The companion file that lets the model look at pictures. Null when it cannot. */
  eyes: string | null;
}

async function picturePart(dir: string): Promise<string | null> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const name = names.filter((row) => /^mmproj.*\.gguf$/i.test(row)).sort()[0];
  return name ? path.join(dir, name) : null;
}

async function hasWeights(dir: string, item: CatalogItem): Promise<boolean> {
  const include = item.source.include ?? [];
  const walk = async (current: string, depth: number): Promise<boolean> => {
    if (depth > 3) return false;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== ".cache" && (await walk(abs, depth + 1))) return true;
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".gguf")) continue;
      const rel = path.relative(dir, abs).replace(/\\/g, "/");
      // 10 is a file this catalog row names. Another size of the same model belongs to its own row.
      if (scoreGguf(rel, include) >= 10 && (await stat(abs)).size > 0) return true;
    }
    return false;
  };
  return walk(dir, 0);
}

/** Models in the armory that llama-server can open for a conversation. */
export async function heldModels(root: string, catalog: CatalogFile): Promise<HeldModel[]> {
  const out: HeldModel[] = [];
  for (const item of catalog.items) {
    if (item.kind !== "model" || item.cloud_proxy || item.source.type !== "hf" || !item.source.repo) continue;
    if (!item.runtimes.includes("llama.cpp") || !TALKS.has(item.category) || /embed/i.test(item.id)) continue;
    const [org, name] = item.source.repo.split("/") as [string, string];
    const dir = path.join(root, "weights", "hf", org, name);
    if (await hasWeights(dir, item)) out.push({ item, dir, eyes: await picturePart(dir) });
  }
  return out;
}
