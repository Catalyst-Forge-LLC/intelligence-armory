const BOOL_FLAGS = new Set([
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
      flags[key] = arg.slice(eq + 1);
      continue;
    }
    const next = source[i + 1];
    if (BOOL_FLAGS.has(key) || next === undefined || next.startsWith("--")) {
      flags[key] = true;
      continue;
    }
    flags[key] = next;
    i += 1;
  }
  return { positionals, flags };
}

export function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  if (typeof value === "string") return value;
  return undefined;
}
