import path from "node:path";

/** Compare two paths. On Windows, ignore case and slash direction. */
export function pathsEqual(a: string, b: string, windows = process.platform === "win32"): boolean {
  return normalizePath(a, windows) === normalizePath(b, windows);
}

export function normalizePath(p: string, windows = process.platform === "win32"): string {
  let s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  if (windows) s = s.toLowerCase();
  return s;
}

export function forward(p: string): string {
  return p.replace(/\\/g, "/");
}

export function relForward(root: string, abs: string): string {
  const rel = path.relative(path.resolve(root), path.resolve(abs));
  return rel.split(path.sep).join("/");
}

/** True when `target` resolves inside `root`. Rejects `..` escapes. */
export function insideRoot(root: string, target: string): boolean {
  const base = path.resolve(root);
  const resolved = path.resolve(base, target);
  const rel = path.relative(base, resolved);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

const UNSAFE = /[\r\n\0]/;

export function assertSafeSegment(label: string, value: string): void {
  if (!value || UNSAFE.test(value) || value.includes("..") || value.startsWith("/") || value.startsWith("\\")) {
    throw new Error(`${label} is not a safe path segment: ${JSON.stringify(value)}`);
  }
}

/** Hugging Face repo id `org/name`, including dots. */
export function assertHfRepo(repo: string): void {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new Error(`Not a Hugging Face repo id: ${JSON.stringify(repo)}`);
  }
}
