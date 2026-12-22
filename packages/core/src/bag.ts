import { chmod, copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { statfs } from "node:fs/promises";
import path from "node:path";
import { trimChars } from "./html.js";
import { hashFile } from "./download.js";
import { writeJson } from "./jsonfile.js";
import { insideRoot, relForward } from "./paths.js";
import { bashQuote, planText, planUsb, parseStick, parseUsbRecipe, type UsbBaseId, type UsbPlanInput, type UsbRecipe, type UsbRuntimeId } from "./usb.js";
import { resolvePayload } from "./usb-build.js";
import { formatManifest, parseManifest, type ManifestRow } from "./verify.js";
import { licenseReportForRecipe, writeLicenseFiles, type LicenseReport } from "./licenses.js";
import type { CatalogFile, PackTier, PacksFile } from "./types.js";
import { formatBytes, parseBytes } from "./units.js";
import { kiwixServeArgs } from "./kiwix.js";
import { llamaServerArgv, ollamaServeArgv, ollamaServeEnv } from "./run.js";

/** Document written by `ia bag plan` and by a copied bag. */
export const BAG_SCHEMA = "ia.bag/1" as const;

export interface BagTarget {
  kind: "stick" | "budget" | "folder";
  label: string;
  bytes: number;
}

export interface BagVerify {
  ok: boolean;
  checked: number;
  changed: string[];
  missing: string[];
  at: string;
}

export interface BagFile {
  schema: typeof BAG_SCHEMA;
  target: BagTarget;
  tier: PackTier | "off";
  /** The `ia usb plan` document for this target. Paths are armory-relative. */
  recipe: UsbRecipe;
  /** Checksummed paths inside the bag. `bag.json` and `SHA256SUMS` are not in this list. */
  files: string[];
  missing: string[];
  verify?: BagVerify;
  created_at: string;
}

export interface BagPlanInput {
  catalog: CatalogFile;
  packs: PacksFile;
  /** Knowledge tier. `off` selects no packs. Default K0. */
  tier?: PackTier | "off";
  /** Stick size, same tokens as `ia usb plan`. Uses the USB base reserve unless `--base` is set. */
  stick?: string;
  /** Byte budget for a laptop disk or other target. Decimal SI, same as the catalog. */
  budget?: string;
  /** Free bytes on the destination filesystem. Used when stick and budget are omitted. */
  freeBytes?: number;
  ramGb?: number;
  runtime?: UsbRuntimeId;
  base?: UsbBaseId;
  maxModels?: number;
  modelIds?: string[];
  modelFiles?: UsbPlanInput["modelFiles"];
  now?: string;
}

export interface BagCopy {
  source: string;
  /** Forward-slash path relative to both the armory and the bag. */
  rel: string;
}

export interface BagWriteResult {
  dest: string;
  plan: BagFile;
  copied: string[];
  skipped: string[];
  missing: string[];
  verify: BagVerify | null;
  dry_run: boolean;
}

/**
 * Select models, the runtime, and packs for one target.
 * The selection is `planUsb`: a stick keeps that command's OS reserve so the
 * same files fit a bootable image, and a budget or a folder uses the payload
 * reserve (runner and slack, no Debian rootfs).
 */
export function planBag(input: BagPlanInput): BagFile {
  if (input.stick && input.budget) throw new Error("Pass --stick or --budget, not both.");
  const tier = input.tier ?? "K0";
  let stick: string;
  let target: BagTarget;
  let base: UsbBaseId;
  if (input.stick) {
    const parsed = parseStick(input.stick);
    stick = input.stick;
    target = {
      kind: "stick",
      label: parsed.id === "custom" ? formatBytes(parsed.bytes) : parsed.id,
      bytes: parsed.bytes,
    };
    base = input.base ?? "debian-live";
  } else if (input.budget) {
    const bytes = parseBytes(input.budget);
    if (bytes <= 0) throw new Error("Budget must be positive.");
    stick = String(bytes);
    target = { kind: "budget", label: formatBytes(bytes), bytes };
    base = input.base ?? "payload";
  } else if (input.freeBytes != null) {
    if (!Number.isFinite(input.freeBytes) || input.freeBytes <= 0) {
      throw new Error("The destination has no free space to size a bag.");
    }
    const bytes = Math.floor(input.freeBytes);
    stick = String(bytes);
    target = { kind: "folder", label: formatBytes(bytes), bytes };
    base = input.base ?? "payload";
  } else {
    throw new Error("Pass --stick, --budget, or --to so the bag has a size.");
  }
  const recipe = planUsb({
    stick,
    ramGb: input.ramGb,
    runtime: input.runtime,
    base,
    packTier: tier,
    maxModels: input.maxModels,
    catalog: input.catalog,
    packs: input.packs,
    modelIds: input.modelIds,
    modelFiles: input.modelFiles,
    now: input.now,
  });
  return {
    schema: BAG_SCHEMA,
    target,
    tier,
    recipe,
    files: [],
    missing: [],
    created_at: input.now ?? recipe.created_at,
  };
}

export function parseBag(value: unknown): BagFile {
  const bag = value as BagFile;
  if (!bag || bag.schema !== BAG_SCHEMA || !bag.target || !bag.recipe) {
    throw new Error("bag.json is not an ia.bag/1 document");
  }
  if (bag.target.kind !== "stick" && bag.target.kind !== "budget" && bag.target.kind !== "folder") {
    throw new Error("bag.json has no target");
  }
  bag.recipe = parseUsbRecipe(bag.recipe);
  return bag;
}

export async function readBag(dir: string): Promise<BagFile> {
  const text = await readFile(path.join(dir, "bag.json"), "utf8");
  return parseBag(JSON.parse(text));
}

/** Free bytes available to a new file on the filesystem that holds `target`. */
export async function filesystemFreeBytes(target: string): Promise<number> {
  let dir = path.resolve(target);
  for (;;) {
    try {
      const info = await stat(dir);
      const probe = info.isDirectory() ? dir : path.dirname(dir);
      const space = await statfs(probe);
      return Number(space.bavail) * Number(space.bsize);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") throw error;
      const parent = path.dirname(dir);
      if (parent === dir) throw error;
      dir = parent;
    }
  }
}

export function medicalCaveat(packs: Array<{ id: string; name: string }>): string | null {
  const hit = packs.find((pack) => /medic/i.test(pack.id) || /medic/i.test(pack.name));
  if (!hit) return null;
  return "Medical packs are reference text. The snapshot date is in NOTICE. This copy is not current clinical guidance.";
}

export function bagReadme(plan: BagFile): string {
  const lines = [
    "# Intelligence Armory go-bag",
    "",
    "This folder is a copy of one selection: models, the runtime, and knowledge packs that fit the target.",
    "The selection is the same planner `ia usb plan` uses. Paths match the armory, so `ia usb build --bag` can read this folder.",
    "",
    planText(plan.recipe).trimEnd(),
    "",
    "## Launch",
    "",
    "From this folder:",
    "",
    "```sh",
    "./start.sh",
    "```",
    "",
    "```powershell",
    ".\\start.ps1",
    "```",
    "",
    "The runner listens on 127.0.0.1. This folder is not a chat app and it does not bind any other address.",
    "",
    "## Check",
    "",
    "`SHA256SUMS` is the armory manifest format (`sha256`, size, relative path). Check it with:",
    "",
    "```sh",
    "ia bag verify --to .",
    "```",
    "",
    "## Live image",
    "",
  ];
  if (plan.recipe.bootable) {
    lines.push("`ia usb build --bag <this folder> --root <armory>` uses these files as the image payload.");
  } else {
    lines.push("This selection does not reserve a bootable OS. `ia usb build --bag <this folder>` writes an ext4 payload that does not boot.");
    lines.push("Plan with `--stick 16gb` (or 32gb or 64gb) when the bag should match a bootable `ia usb` image.");
  }
  lines.push("");
  lines.push("## Licenses");
  lines.push("");
  lines.push("NOTICE and ATTRIBUTION are the license files `ia licenses --write --usb` and `ia usb build` write for this recipe.");
  const medical = medicalCaveat(plan.recipe.packs);
  if (medical) {
    lines.push("");
    lines.push(medical);
  }
  lines.push("");
  return lines.join("\n");
}

export function bagLaunchers(input: {
  models: string[];
  zims: string[];
  llama: string | null;
  ollama: string | null;
  runtime: UsbRuntimeId;
}): { "start.sh": string; "start.ps1": string } {
  const model = input.models[0] ?? "";
  const sh = renderStartSh({ ...input, model, alias: aliasOf(model) });
  const ps1 = renderStartPs1({ ...input, model, alias: aliasOf(model) });
  return { "start.sh": sh, "start.ps1": ps1 };
}

export function formatBagResult(result: BagWriteResult): string {
  const copied = result.copied.filter((rel) => rel !== "SHA256SUMS");
  const skipped = result.skipped.filter((rel) => rel !== "SHA256SUMS");
  const lines = [
    `${result.plan.target.kind} ${result.plan.target.label}, tier ${result.plan.tier}`,
    planText(result.plan.recipe).trimEnd(),
  ];
  if (result.dry_run) {
    lines.push("Dry run. Nothing was copied.");
  } else {
    lines.push(`Copied ${copied.length}, already matched ${skipped.length}.`);
  }
  if (result.missing.length) {
    lines.push("Missing:");
    for (const line of result.missing) lines.push(`- ${line}`);
  }
  if (result.verify) {
    lines.push(result.verify.ok
      ? `Verified ${result.verify.checked} files against SHA256SUMS.`
      : `Verify failed: ${result.verify.changed.length} changed, ${result.verify.missing.length} missing.`);
  }
  if (!result.dry_run) lines.push(`Bag: ${result.dest}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Copy the planned files, write the launcher, README, NOTICE, and SHA256SUMS,
 * then hash the copy again. A file already in the destination with the same
 * bytes is left in place. Nothing is deleted.
 */
export async function writeBag(opts: {
  root: string;
  dest: string;
  plan: BagFile;
  catalog: CatalogFile;
  packs: PacksFile;
  dryRun?: boolean;
  now?: string;
}): Promise<BagWriteResult> {
  const root = path.resolve(opts.root);
  const dest = path.resolve(opts.dest);
  if (!dest || /[\r\n\0]/.test(opts.dest)) throw new Error("Bag destination is empty or unsafe.");
  if (!opts.plan.recipe.buildable) {
    throw new Error(opts.plan.recipe.block ?? "This bag does not fit the target.");
  }
  const resolved = await resolvePayload(root, opts.plan.recipe);
  const copies = await bagCopies(root, resolved);
  assertNoOverlap(root, dest, copies.map((row) => row.source));
  const missing = [...resolved.missing];
  if (opts.dryRun) {
    return {
      dest,
      plan: { ...opts.plan, files: copies.map((row) => row.rel), missing },
      copied: [],
      skipped: [],
      missing,
      verify: null,
      dry_run: true,
    };
  }
  if (missing.length) {
    throw new Error(
      `${planText(opts.plan.recipe)}The bag is missing files:\n${missing.map((line) => `- ${line}`).join("\n")}\nNothing was copied.`,
    );
  }
  await mkdir(dest, { recursive: true });
  const copied: string[] = [];
  const skipped: string[] = [];
  const rows: ManifestRow[] = [];
  for (const file of copies) {
    const target = path.join(dest, ...file.rel.split("/"));
    const action = await placeFile(file.source, target);
    (action === "copied" ? copied : skipped).push(file.rel);
    const info = await stat(target);
    rows.push({ sha256: await hashFile(target), size: info.size, path: file.rel });
  }
  const docs = bagDocuments(opts.plan, copies);
  for (const [name, body] of Object.entries(docs)) {
    const target = path.join(dest, name);
    const action = await placeText(target, body, name.endsWith(".sh") ? 0o755 : undefined);
    (action === "copied" ? copied : skipped).push(name);
    const info = await stat(target);
    rows.push({ sha256: await hashFile(target), size: info.size, path: name });
  }
  const notices = await placeLicenseFiles(dest, licenseReportForRecipe(opts.catalog, opts.packs, opts.plan.recipe));
  copied.push(...notices.copied);
  skipped.push(...notices.skipped);
  for (const name of ["NOTICE", "ATTRIBUTION"] as const) {
    const info = await stat(path.join(dest, name));
    rows.push({ sha256: await hashFile(path.join(dest, name)), size: info.size, path: name });
  }
  const sums = formatManifest(rows);
  const sumsPath = path.join(dest, "SHA256SUMS");
  const sumsAction = await placeText(sumsPath, sums);
  (sumsAction === "copied" ? copied : skipped).push("SHA256SUMS");
  const verify = await verifyBag(dest, opts.now ?? opts.plan.created_at);
  if (!verify.ok) {
    throw new Error(`Post-copy verify failed: ${verify.changed.length} changed, ${verify.missing.length} missing.`);
  }
  const plan: BagFile = {
    ...opts.plan,
    files: rows.map((row) => row.path).sort((a, b) => a.localeCompare(b)),
    missing: [],
    verify,
  };
  await writeJson(path.join(dest, "bag.json"), plan);
  return { dest, plan, copied, skipped, missing: [], verify, dry_run: false };
}

/** Re-hash every file named in `SHA256SUMS`. Extra files are left alone. */
export async function verifyBag(dir: string, now = new Date().toISOString()): Promise<BagVerify> {
  const text = await readFile(path.join(dir, "SHA256SUMS"), "utf8");
  const rows = parseManifest(text);
  const changed: string[] = [];
  const missing: string[] = [];
  for (const row of rows) {
    if (row.path.includes("..") || row.path.startsWith("/") || row.path.includes("\\")) {
      throw new Error(`SHA256SUMS path escapes the bag: ${row.path}`);
    }
    const abs = path.join(dir, ...row.path.split("/"));
    if (!insideRoot(dir, abs)) throw new Error(`SHA256SUMS path escapes the bag: ${row.path}`);
    let info;
    try {
      info = await stat(abs);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        missing.push(row.path);
        continue;
      }
      throw error;
    }
    if (!info.isFile() || info.size !== row.size) {
      changed.push(row.path);
      continue;
    }
    const sha = await hashFile(abs);
    if (sha !== row.sha256) changed.push(row.path);
  }
  return {
    ok: changed.length === 0 && missing.length === 0 && rows.length > 0,
    checked: rows.length,
    changed,
    missing,
    at: now,
  };
}

async function bagCopies(root: string, resolved: Awaited<ReturnType<typeof resolvePayload>>): Promise<BagCopy[]> {
  const copies: BagCopy[] = [];
  const seen = new Set<string>();
  const add = (source: string) => {
    const rel = relForward(root, source);
    if (!rel || rel.startsWith("..") || rel.startsWith("/") || seen.has(rel)) return;
    if (!insideRoot(root, source)) return;
    seen.add(rel);
    copies.push({ source, rel });
  };
  for (const file of resolved.files) add(file.source);
  if (resolved.llamaTar) add(resolved.llamaTar);
  if (resolved.llamaDir) {
    for (const file of await listFiles(resolved.llamaDir, root)) add(file);
  }
  if (resolved.ollamaBin) add(resolved.ollamaBin);
  copies.sort((a, b) => a.rel.localeCompare(b.rel));
  return copies;
}

function bagDocuments(plan: BagFile, copies: BagCopy[]): Record<string, string> {
  const models = copies.filter((row) => row.rel.toLowerCase().endsWith(".gguf")).map((row) => row.rel);
  const zims = copies.filter((row) => row.rel.toLowerCase().endsWith(".zim")).map((row) => row.rel);
  const llama = copies.find((row) => /llama-server(\.exe)?$/i.test(path.posix.basename(row.rel)))?.rel ?? null;
  const ollama = copies.find((row) => path.posix.basename(row.rel) === "ollama")?.rel ?? null;
  const launchers = bagLaunchers({
    models,
    zims,
    llama,
    ollama,
    runtime: plan.recipe.runtime,
  });
  return {
    "README.md": bagReadme(plan),
    "start.sh": launchers["start.sh"],
    "start.ps1": launchers["start.ps1"],
  };
}

/** Write the shared license files. A file whose bytes already match is left in place. */
async function placeLicenseFiles(dir: string, report: LicenseReport): Promise<{ copied: string[]; skipped: string[] }> {
  const files = { NOTICE: report.notice, ATTRIBUTION: report.attribution };
  const copied: string[] = [];
  const skipped: string[] = [];
  for (const [name, body] of Object.entries(files)) {
    let same = false;
    try {
      same = await readFile(path.join(dir, name), "utf8") === body;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    (same ? skipped : copied).push(name);
  }
  if (copied.length) await writeLicenseFiles(dir, report);
  return { copied, skipped };
}

function assertNoOverlap(root: string, dest: string, sources: string[]): void {
  if (path.resolve(root) === path.resolve(dest)) {
    throw new Error("Refusing to write the bag onto the armory root. Pass a folder inside it, or another path.");
  }
  for (const source of sources) {
    const abs = path.resolve(source);
    if (insideRoot(dest, abs) || insideRoot(abs, dest)) {
      throw new Error(`Refusing to copy into ${dest}: it overlaps ${abs}.`);
    }
  }
}

async function placeFile(source: string, dest: string): Promise<"copied" | "skipped"> {
  const sourceInfo = await stat(source);
  const sourceHash = await hashFile(source);
  try {
    const destInfo = await stat(dest);
    if (destInfo.isFile() && destInfo.size === sourceInfo.size && await hashFile(dest) === sourceHash) {
      return "skipped";
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(source, dest);
  if (await hashFile(dest) !== sourceHash) throw new Error(`Copy of ${dest} does not match the armory.`);
  return "copied";
}

async function placeText(file: string, body: string, mode?: number): Promise<"copied" | "skipped"> {
  try {
    const current = await readFile(file, "utf8");
    if (current === body) return "skipped";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body, "utf8");
  if (mode) await chmod(file, mode);
  return "copied";
}

async function listFiles(dir: string, root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name);
      if (!insideRoot(root, abs)) continue;
      if (entry.isDirectory()) await walk(abs);
      else if (entry.isFile() || entry.isSymbolicLink()) out.push(abs);
    }
  };
  await walk(dir);
  return out;
}

function aliasOf(rel: string): string {
  const base = path.posix.basename(rel).replace(/\.gguf$/i, "");
  return trimChars(base.replace(/[^A-Za-z0-9._+-]+/g, "-"), "-") || "model";
}

function rootVar(rel: string): string {
  return `"$ROOT/"${bashQuote(rel)}`;
}

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function renderStartSh(input: {
  model: string;
  models: string[];
  llama: string | null;
  ollama: string | null;
  zims: string[];
  runtime: UsbRuntimeId;
  alias: string;
}): string {
  const lines = [
    "#!/bin/sh",
    "set -eu",
    'ROOT=$(CDPATH= cd -- "$(dirname "$0")" && pwd)',
    'cd "$ROOT"',
  ];
  if (input.models.length > 1) {
    lines.push("# Other models in this bag:");
    for (const rel of input.models.slice(1)) lines.push(`# ${rel}`);
  }
  if (input.zims.length) {
    const flags = kiwixServeArgs(8081, null, []).join(" ");
    const zims = input.zims.map((rel) => rootVar(rel)).join(" ");
    lines.push("if command -v kiwix-serve >/dev/null 2>&1; then");
    lines.push(`  kiwix-serve ${flags} ${zims} >/dev/null 2>&1 &`);
    lines.push("else");
    lines.push('  echo "kiwix-serve is not on PATH. ZIMs are in this folder." >&2');
    lines.push("fi");
  }
  if (!input.model) {
    lines.push('echo "No model in this bag."');
    lines.push("exit 0");
    return `${lines.join("\n")}\n`;
  }
  if (input.runtime === "ollama") {
    if (!input.ollama) {
      lines.push('echo "No ollama binary in this bag. Place it at runtimes/bin/ollama/ollama." >&2');
      lines.push("exit 1");
      return `${lines.join("\n")}\n`;
    }
    const env = ollamaServeEnv("$ROOT/weights/ollama", 11434);
    lines.push(`OLLAMA=${rootVar(input.ollama)}`);
    lines.push('if [ ! -e "$OLLAMA" ]; then');
    lines.push('  echo "ollama binary missing" >&2');
    lines.push("  exit 1");
    lines.push("fi");
    lines.push(`export OLLAMA_HOST=${bashQuote(env.OLLAMA_HOST)}`);
    lines.push('export OLLAMA_MODELS="$ROOT/weights/ollama"');
    const serve = ollamaServeArgv("$OLLAMA").slice(1).map((arg) => bashQuote(arg)).join(" ");
    lines.push(`exec "$OLLAMA" ${serve}`);
    return `${lines.join("\n")}\n`;
  }
  if (!input.llama) {
    lines.push('echo "llama-server is not in this bag. Extract the Linux archive under runtimes/bin/llama.cpp/." >&2');
    lines.push("exit 1");
    return `${lines.join("\n")}\n`;
  }
  const argv = llamaServerArgv("$LLAMA", "$MODEL", 8080, input.alias);
  lines.push(`LLAMA=${rootVar(input.llama)}`);
  lines.push(`MODEL=${rootVar(input.model)}`);
  lines.push('if [ ! -e "$LLAMA" ] || [ ! -e "$MODEL" ]; then');
  lines.push('  echo "llama-server or the model file is missing" >&2');
  lines.push("  exit 1");
  lines.push("fi");
  const tail = argv.slice(1).map((arg) => (arg === "$MODEL" ? '"$MODEL"' : bashQuote(arg))).join(" ");
  lines.push(`exec "$LLAMA" ${tail}`);
  return `${lines.join("\n")}\n`;
}

function renderStartPs1(input: {
  model: string;
  llama: string | null;
  ollama: string | null;
  zims: string[];
  alias: string;
  runtime: UsbRuntimeId;
}): string {
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    "$Root = Split-Path -Parent $MyInvocation.MyCommand.Path",
    "Set-Location $Root",
  ];
  if (input.zims.length) {
    const flags = kiwixServeArgs(8081, null, []);
    const zimPaths = input.zims.map((rel) => `(Join-Path $Root ${psQuote(rel)})`).join(", ");
    lines.push(`$zims = @(${zimPaths})`);
    lines.push("if (Get-Command kiwix-serve -ErrorAction SilentlyContinue) {");
    lines.push(`  Start-Process kiwix-serve -ArgumentList (@(${flags.map(psQuote).join(", ")}) + $zims) -WindowStyle Hidden`);
    lines.push("} else {");
    lines.push("  Write-Warning 'kiwix-serve is not on PATH. ZIMs are in this folder.'");
    lines.push("}");
  }
  if (!input.model) {
    lines.push("Write-Output 'No model in this bag.'");
    lines.push("exit 0");
    return `${lines.join("\n")}\n`;
  }
  if (input.runtime === "ollama") {
    if (!input.ollama) {
      lines.push("Write-Error 'No ollama binary in this bag.'");
      lines.push("exit 1");
      return `${lines.join("\n")}\n`;
    }
    const env = ollamaServeEnv("", 11434);
    lines.push(`$env:OLLAMA_HOST = ${psQuote(env.OLLAMA_HOST)}`);
    lines.push("$env:OLLAMA_MODELS = Join-Path $Root 'weights/ollama'");
    lines.push(`& (Join-Path $Root ${psQuote(input.ollama)}) serve`);
    return `${lines.join("\n")}\n`;
  }
  if (!input.llama) {
    lines.push("Write-Error 'llama-server is not in this bag. Extract the Linux archive under runtimes/bin/llama.cpp/.'");
    lines.push("exit 1");
    return `${lines.join("\n")}\n`;
  }
  lines.push(`$llama = Join-Path $Root ${psQuote(input.llama)}`);
  lines.push(`$model = Join-Path $Root ${psQuote(input.model)}`);
  lines.push(`& $llama --host 127.0.0.1 --port 8080 -m $model --alias ${psQuote(input.alias)}`);
  return `${lines.join("\n")}\n`;
}
