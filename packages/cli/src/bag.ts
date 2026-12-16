import { stat } from "node:fs/promises";
import path from "node:path";
import {
  filesystemFreeBytes,
  findArmoryRoot,
  formatBagResult,
  mergeCatalog,
  openPacks,
  parsePackTier,
  planBag,
  planText,
  readCatalog,
  readLocal,
  verifyBag,
  writeBag,
  writeJson,
  type PackTier,
  type UsbBaseId,
  type UsbRuntimeId,
} from "@ia/core";
import { flagString } from "./args.js";

const HELP = `ia bag plan [--tier K0] [--stick 16gb|32gb|64gb | --budget 500mb]
           [--runtime llama.cpp|ollama] [--ram 32] [--models 3]
           [--model id] [--model-file path] [--packs K0|off] [--base debian-live|payload]
ia bag --tier K0 --to <dir> [--stick 64gb | --budget 500mb] [--dry-run]
ia bag verify --to <dir>

plan writes bag.json in the armory and does not copy. With --to, the same
selection is copied, then checked against SHA256SUMS. A file that already
matches is left in place. Nothing is deleted.

--stick uses the same reserves as ia usb plan, so the bag fits that live image.
--budget, or --to alone, sizes to that many bytes or to the free space on the
destination and does not reserve a Debian rootfs.
ia usb build --bag <dir> reads the copy.
`;

export async function runBagCommand(
  args: string[],
  flags: Record<string, string | boolean>,
  json: boolean,
): Promise<number> {
  const sub = args[0] ?? "";
  if (flags.help === true || sub === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (sub === "verify") return verifyCommand(flags, json);
  if (sub === "plan") {
    if (flagString(flags, "to")) throw new Error("ia bag plan does not copy. Use ia bag --to <dir>.");
    const root = await resolveRoot(flags);
    const plan = await makePlan(root, flags);
    const file = path.join(root, "bag.json");
    await writeJson(file, plan);
    emit(json, plan, `${plan.target.kind} ${plan.target.label}, tier ${plan.tier}\n${planText(plan.recipe)}Wrote ${file}\n`);
    return 0;
  }
  if (sub !== "" && sub !== "copy" && sub !== "sync") {
    throw new Error(`Unknown ia bag command ${sub}\n\n${HELP}`);
  }
  const dest = flagString(flags, "to");
  if (!dest) throw new Error("ia bag requires --to <dir>. Use ia bag plan to select without copying.");
  const root = await resolveRoot(flags);
  const plan = await makePlan(root, flags, dest);
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const opened = await openPacks(root);
  const result = await writeBag({
    root,
    dest,
    plan,
    catalog,
    packs: opened.packs,
    dryRun: flags["dry-run"] === true,
  });
  emit(json, result, formatBagResult(result));
  return 0;
}

async function verifyCommand(flags: Record<string, string | boolean>, json: boolean): Promise<number> {
  const dest = flagString(flags, "to");
  if (!dest) throw new Error("ia bag verify requires --to <dir>");
  const report = await verifyBag(path.resolve(dest));
  const text = report.ok
    ? `Verified ${report.checked} files in ${path.resolve(dest)}\n`
    : `Verify failed: ${report.changed.length} changed, ${report.missing.length} missing.\n`;
  emit(json, report, text);
  return report.ok ? 0 : 3;
}

async function makePlan(root: string, flags: Record<string, string | boolean>, dest?: string) {
  const tier = tierOf(flags);
  const stick = flagString(flags, "stick");
  const budget = flagString(flags, "budget");
  let freeBytes: number | undefined;
  if (!stick && !budget) {
    if (!dest) throw new Error("ia bag plan requires --stick or --budget. ia bag --to sizes to the free space at the destination.");
    freeBytes = await filesystemFreeBytes(dest);
  }
  const runtime = (flagString(flags, "runtime") ?? "llama.cpp") as UsbRuntimeId;
  const baseFlag = flagString(flags, "base");
  const base = baseFlag ? baseFlag as UsbBaseId : undefined;
  const ram = flagString(flags, "ram");
  const models = flagString(flags, "models");
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const opened = await openPacks(root);
  const modelFiles = [];
  for (const rel of split(flagString(flags, "model-file"))) {
    const abs = path.resolve(root, rel);
    const info = await stat(abs);
    const forward = path.relative(root, abs).split(path.sep).join("/");
    if (forward.startsWith("..") || path.isAbsolute(forward)) throw new Error(`Model file is outside the armory: ${rel}`);
    modelFiles.push({ path: forward, bytes: info.size, name: path.basename(abs) });
  }
  return planBag({
    catalog,
    packs: opened.packs,
    tier,
    stick,
    budget,
    freeBytes,
    ramGb: ram ? Number(ram) : undefined,
    runtime,
    base,
    maxModels: models ? Number(models) : undefined,
    modelIds: split(flagString(flags, "model")),
    modelFiles,
  });
}

function tierOf(flags: Record<string, string | boolean>): PackTier | "off" {
  const tierFlag = flagString(flags, "tier");
  const packsFlag = flagString(flags, "packs");
  if (tierFlag && packsFlag && tierFlag !== packsFlag) {
    throw new Error(`--tier ${tierFlag} and --packs ${packsFlag} disagree.`);
  }
  const value = packsFlag ?? tierFlag ?? "K0";
  if (value === "off") return "off";
  return parsePackTier(value);
}

async function resolveRoot(flags: Record<string, string | boolean>): Promise<string> {
  const explicit = flagString(flags, "root") ?? process.env.IA_ROOT;
  if (explicit) return path.resolve(explicit);
  const found = await findArmoryRoot(process.cwd());
  if (!found) throw new Error("No armory.json found. Run `ia init --root <dir>`.");
  return found;
}

function split(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(";").map((item) => item.trim()).filter(Boolean);
}

function emit(json: boolean, value: unknown, text: string): void {
  if (json) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  else process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}
