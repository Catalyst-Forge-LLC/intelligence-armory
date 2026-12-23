/** Matches the root package.json. A test keeps them the same. */
export const APP_VERSION = "1.0.3";

/** True when `a` is an earlier version than `b`. */
export function isOlder(a: string, b: string): boolean {
  const [x, y] = [a, b].map((value) => value.split(".").map((part) => Number.parseInt(part, 10) || 0));
  for (let n = 0; n < 3; n += 1) if ((x?.[n] ?? 0) !== (y?.[n] ?? 0)) return (x?.[n] ?? 0) < (y?.[n] ?? 0);
  return false;
}
