import { commandsForItem, powershellJoin, shellJoin } from "./commands.js";
import type { CatalogFile, PlanFile } from "./types.js";

export function exportScript(catalog: CatalogFile, plan: PlanFile, shell: "bash" | "pwsh"): string {
  const byId = new Map(catalog.items.map((item) => [item.id, item]));
  const blocks: string[] = [];
  for (const ref of plan.selected) {
    const item = byId.get(ref.id);
    if (!item || item.kind === "note" || item.source.type === "inventory-note") continue;
    let commands;
    try {
      commands = commandsForItem(plan.target_root, item);
    } catch {
      continue;
    }
    if (commands.length === 0) continue;
    if (shell === "bash") {
      blocks.push(`# ${item.id} — ${ref.reason}`);
      for (const command of commands) {
        if (command.comment) blocks.push(`# ${command.comment}`);
        blocks.push(shellJoin(command.argv, command.env));
      }
    } else {
      blocks.push(`# ${item.id} — ${ref.reason}`);
      for (const command of commands) {
        if (command.comment) blocks.push(`# ${command.comment}`);
        blocks.push(...powershellJoin(command.argv, command.env));
      }
    }
  }
  if (shell === "bash") {
    return [
      "#!/usr/bin/env bash",
      "# Intelligence Armory download script.",
      "# Review every line before running. Files are written only under the armory root.",
      "# This script is not executed by `ia export-script`.",
      "set -euo pipefail",
      `A=${quote(plan.target_root)}`,
      'mkdir -p "$A/weights/hf" "$A/weights/ollama" "$A/weights/loose" "$A/runtimes/repos" "$A/runtimes/bin" "$A/runtimes/wheels"',
      "",
      ...blocks,
      "",
    ].join("\n");
  }
  return [
    "# Intelligence Armory download script.",
    "# Review every line before running. Files are written only under the armory root.",
    "# This script is not executed by `ia export-script`.",
    "$ErrorActionPreference = 'Stop'",
    `$A = '${plan.target_root.replace(/'/g, "''")}'`,
    "New-Item -ItemType Directory -Force -Path @(",
    "  \"$A/weights/hf\", \"$A/weights/ollama\", \"$A/weights/loose\",",
    "  \"$A/runtimes/repos\", \"$A/runtimes/bin\", \"$A/runtimes/wheels\"",
    ") | Out-Null",
    "",
    ...blocks,
    "",
  ].join("\n");
}

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
