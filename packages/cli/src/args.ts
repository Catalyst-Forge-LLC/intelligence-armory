const BOOL_FLAGS = new Set([
  "detach",
  "json",
  "dry-run",
  "from-plan",
  "failed",
  "baseline",
  "quick",
  "sample",
  "unreadable",
  "accept",
  "force",
  "help",
  "version",
  "api-only",
  "list",
  "stop",
  "queue",
  "hash",
  "no-library",
  "no-start",
  "no-index",
  "rebuild",
  "confirm",
  "replan",
  "smoke",
  "full-stick",
  "write",
  "all",
  "usb",
  "verbose",
]);

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  // `pnpm run ia -- <args>` forwards the separator itself as argv[0].
  const source = argv[0] === "--" ? argv.slice(1) : argv;
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < source.length; i++) {
    const arg = source[i] ?? "";
    if (arg === "--") {
      positionals.push(...source.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (eq !== -1) {
      flags[key] = joinRegion(key, flags[key], arg.slice(eq + 1));
      continue;
    }
    const next = source[i + 1];
    if (BOOL_FLAGS.has(key) || next === undefined || next.startsWith("--")) {
      flags[key] = true;
      continue;
    }
    flags[key] = joinRegion(key, flags[key], next);
    i += 1;
  }
  return { positionals, flags };
}

export function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  if (typeof value === "string") return value;
  return undefined;
}

/** Repeated `--region a --region b` and `--region a,b` both become a list. */
export function flagList(flags: Record<string, string | boolean>, key: string): string[] {
  const value = flagString(flags, key);
  if (!value) return [];
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function joinRegion(key: string, current: string | boolean | undefined, next: string): string {
  if (key === "region" && typeof current === "string" && current.length > 0) return `${current},${next}`;
  return next;
}
