import path from "node:path";
import { trimChars } from "./html.js";

/** Compare two paths. On Windows, ignore case and slash direction. */
export function pathsEqual(a: string, b: string, windows = process.platform === "win32"): boolean {
  return normalizePath(a, windows) === normalizePath(b, windows);
}

export function normalizePath(p: string, windows = process.platform === "win32"): string {
  let s = trimChars(p.replace(/\\/g, "/"), "/", "end");
  if (windows) s = s.toLowerCase();
  return s;
}

export function forward(p: string): string {
  return p.replace(/\\/g, "/");
}

/**
 * Drop `\\?\` and `\\?\UNC\` so a mapped drive (`Z:\...`) and the extended
 * path Windows uses for the same file can be compared. `Z:` with no slash is
 * the current directory on that drive, not the drive root `Z:\`.
 */
export function stripExtendedPrefix(input: string): string {
  const slashed = input.replace(/\\/g, "/");
  if (/^\/\/\?\/unc\//i.test(slashed)) return `//${slashed.slice("//?/UNC/".length)}`;
  if (/^\/\/\?\//i.test(slashed)) return slashed.slice(4);
  return slashed;
}

function pathApi(windows: boolean): path.PlatformPath {
  return windows ? path.win32 : path.posix;
}

/**
 * Armory-relative forward-slash path, or null when `target` is outside `root`.
 * Accepts `./` prefixes, backslashes, drive-absolute paths (`Z:\armory\...`),
 * UNC paths, and `\\?\` prefixes. Comparison of the returned path is separate:
 * use `manifestCompareKey` so Windows casing does not split one file in two.
 */
export function armoryRelative(root: string, target: string, windows = process.platform === "win32"): string | null {
  const pp = pathApi(windows);
  const rootAbs = pp.normalize(stripExtendedPrefix(root));
  if (!pp.isAbsolute(rootAbs)) return null;
  let raw = stripExtendedPrefix(target).replace(/^\.\//, "");
  raw = windows ? raw.replace(/\//g, "\\") : raw.replace(/\\/g, "/");
  const targetAbs = pp.isAbsolute(raw) ? pp.normalize(raw) : pp.normalize(pp.resolve(rootAbs, raw));
  let rel = pp.relative(rootAbs, targetAbs);
  const sep = windows ? "\\" : "/";
  const escaped = !rel || rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../") || pp.isAbsolute(rel);
  if (escaped) {
    const sliced = sliceUnderRoot(rootAbs, targetAbs, windows);
    if (sliced == null) return null;
    rel = sliced;
  }
  if (!rel) return null;
  const forwardRel = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!forwardRel || forwardRel === "." || forwardRel.split("/").includes("..")) return null;
  return forwardRel;
}

function sliceUnderRoot(rootAbs: string, targetAbs: string, windows: boolean): string | null {
  const sep = windows ? "\\" : "/";
  const fold = (value: string) => (windows ? value.toLowerCase() : value);
  const rootTrim = rootAbs.replace(/[\\/]+$/, "");
  const rootKey = fold(rootTrim);
  const targetKey = fold(targetAbs);
  if (targetKey === rootKey) return null;
  const prefix = `${rootKey}${sep}`;
  const prefixSlash = `${rootKey}/`;
  if (!targetKey.startsWith(prefix) && !targetKey.startsWith(prefixSlash)) return null;
  return targetAbs.slice(rootTrim.length).replace(/^[\\/]+/, "");
}

/** First root that contains `target`, so `Z:\armory` and `\\server\share\armory` agree. */
export function firstArmoryRelative(roots: readonly string[], target: string, windows = process.platform === "win32"): string | null {
  for (const root of roots) {
    const rel = armoryRelative(root, target, windows);
    if (rel) return rel;
  }
  return null;
}

/** Key for SHA256SUMS lookup. Windows files that differ only by case are one file. */
export function manifestCompareKey(rel: string, windows = process.platform === "win32"): string {
  const forwardRel = rel.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  return windows ? forwardRel.toLowerCase() : forwardRel;
}

export function relForward(root: string, abs: string): string {
  const rel = armoryRelative(root, abs);
  if (rel) return rel;
  const fallback = path.relative(path.resolve(root), path.resolve(abs));
  return fallback.split(path.sep).join("/");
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
