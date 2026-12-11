import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const tails = new Map<string, Promise<void>>();

/**
 * Run `fn` so that work for the same file cannot overlap. Concurrent workers
 * otherwise share one temp path and the older snapshot can rename over the newer one.
 */
export function withFileLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(file);
  const prev = tails.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const settled = run.then(() => undefined, () => undefined);
  tails.set(key, settled);
  return run.finally(() => {
    if (tails.get(key) === settled) tails.delete(key);
  });
}

export async function readJson<T>(file: string): Promise<T> {
  const text = await readFile(file, "utf8");
  return JSON.parse(text) as T;
}

export async function writeAtomic(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    await writeFile(tmp, text, "utf8");
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await withFileLock(file, async () => {
    const text = JSON.stringify(value, null, 2) + "\n";
    await writeAtomic(file, text);
  });
}

export function nowIso(): string {
  return new Date().toISOString();
}
