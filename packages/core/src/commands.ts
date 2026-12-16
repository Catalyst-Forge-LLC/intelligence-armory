import path from "node:path";
import { assertHfRepo, assertSafeSegment, insideRoot } from "./paths.js";
import type { CatalogItem, ShellCommand } from "./types.js";

const ARCHIVE_HOST = "127.0.0.1:11435";

function bashQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function shellJoin(argv: string[], env: Record<string, string>): string {
  const prefix = Object.entries(env)
    .map(([key, value]) => `${key}=${bashQuote(value)}`)
    .join(" ");
  const body = argv.map(bashQuote).join(" ");
  return prefix ? `${prefix} ${body}` : body;
}

export function powershellJoin(argv: string[], env: Record<string, string>): string[] {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    lines.push(`$env:${key} = '${value.replace(/'/g, "''")}'`);
  }
  const args = argv.slice(1).map((arg) => `'${arg.replace(/'/g, "''")}'`).join(" ");
  const cmd = argv[0] ?? "";
  lines.push(args ? `& '${cmd.replace(/'/g, "''")}' ${args}` : `& '${cmd.replace(/'/g, "''")}'`);
  return lines;
}

/** Build the reviewable commands for one catalog item. Nothing is executed. */
export function commandsForItem(root: string, item: CatalogItem): ShellCommand[] {
  const source = item.source;
  if (source.files?.length) {
    const destName = source.dest ?? "http";
    assertSafeSegment("archive dest", destName);
    if (destName.includes("/") || destName.includes("\\")) {
      throw new Error(`archive dest is not a single path segment: ${destName}`);
    }
    const destDir = path.join(root, "runtimes", "bin", destName);
    if (!insideRoot(root, destDir)) throw new Error(`archive destination escapes the armory: ${destDir}`);
    return source.files.map((file) => {
      assertSafeSegment("archive file", file.filename);
      if (file.filename.includes("/") || file.filename.includes("\\")) {
        throw new Error(`archive file name is not a single path segment: ${file.filename}`);
      }
      const abs = path.join(destDir, file.filename);
      if (!insideRoot(root, abs)) throw new Error(`archive file escapes the armory: ${file.filename}`);
      const comment = file.sha256_url ? `sha256 ${file.sha256_url}` : file.md5_url ? `md5 ${file.md5_url}` : `Download ${file.filename}`;
      return {
        argv: ["curl", "-L", "--continue-at", "-", "-o", abs, file.url],
        env: {},
        comment,
      };
    });
  }
  if (source.type === "hf" && source.repo) {
    const repos = [
      { repo: source.repo, revision: source.revision ?? "main", include: source.include ?? [], exclude: source.exclude ?? [] },
      ...(source.also ?? []),
    ];
    return repos.map((repo) => hfCommand(root, repo));
  }
  if (source.type === "ollama" && source.tag) {
    assertSafeSegment("ollama tag", source.tag);
    const models = path.join(root, "weights", "ollama");
    return [
      {
        argv: ["ollama", "serve"],
        env: { OLLAMA_MODELS: models, OLLAMA_HOST: ARCHIVE_HOST },
        comment: "Isolated archive server on port 11435. Leaves the daily Ollama store untouched.",
      },
      {
        argv: ["ollama", "pull", source.tag],
        env: { OLLAMA_HOST: ARCHIVE_HOST },
        comment: `Pull ${source.tag} into the archive server.`,
      },
    ];
  }
  const commands: ShellCommand[] = [];
  for (const git of source.git ?? []) {
    assertSafeSegment("git name", git.name);
    const dest = path.join(root, "runtimes", "repos", git.name);
    if (!insideRoot(root, dest)) throw new Error(`git destination escapes the armory: ${dest}`);
    commands.push({
      argv: ["git", "clone", "--mirror", git.url, dest],
      env: {},
      comment: `Mirror ${git.url}`,
    });
  }
  for (const release of source.releases ?? []) {
    assertSafeSegment("release dest", release.dest);
    const dest = path.join(root, "runtimes", "bin", release.dest);
    if (!insideRoot(root, dest)) throw new Error(`release destination escapes the armory: ${dest}`);
    const argv = ["gh", "release", "download", release.tag, "-R", release.repo, "-D", dest];
    for (const pattern of release.patterns) argv.push("-p", pattern);
    commands.push({ argv, env: {}, comment: `Pinned release ${release.repo}@${release.tag}` });
  }
  if (source.type === "pip" && source.pip?.length) {
    commands.push({
      argv: ["pip", "download", ...source.pip, "-d", path.join(root, "runtimes", "wheels")],
      env: {},
      comment: "Offline wheelhouse. This does not install the packages.",
    });
  }
  if (commands.length === 0 && source.type !== "inventory-note") {
    throw new Error(`No download command for ${item.id}`);
  }
  return commands;
}

function hfCommand(
  root: string,
  repo: { repo: string; revision: string; include: string[]; exclude: string[] },
): ShellCommand {
  assertHfRepo(repo.repo);
  const [org, name] = repo.repo.split("/") as [string, string];
  const dest = path.join(root, "weights", "hf", org, name);
  if (!insideRoot(root, dest)) throw new Error(`Hugging Face destination escapes the armory: ${dest}`);
  const argv = ["hf", "download", repo.repo, "--revision", repo.revision || "main", "--local-dir", dest];
  for (const pattern of repo.include) argv.push("--include", pattern);
  for (const pattern of repo.exclude) argv.push("--exclude", pattern);
  return {
    argv,
    env: {},
    comment: `Flat Hugging Face download of ${repo.repo} (real files, no symlink cache).`,
  };
}

export function targetForItem(root: string, item: CatalogItem): string {
  const commands = commandsForItem(root, item);
  const local = commands[0]?.argv.find((arg, index, all) => all[index - 1] === "--local-dir" || all[index - 1] === "-D");
  if (local) return local;
  if (item.source.type === "ollama") return path.join(root, "weights", "ollama");
  if (item.source.type === "pip") return path.join(root, "runtimes", "wheels");
  const cloneDest = commands[0]?.argv.at(-1);
  return cloneDest ?? root;
}
