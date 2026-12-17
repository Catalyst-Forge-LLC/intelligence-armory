import { stat } from "node:fs/promises";
import path from "node:path";
import {
  buildUsb,
  hostBuildHint,
  usbRepoDir,
  mergeCatalog,
  missingTools,
  openPacks,
  openPacksWithRegions,
  parsePackTier,
  planSummary,
  planText,
  planUsb,
  readCatalog,
  readLocal,
  readBag,
  readUsbBuild,
  readUsbRecipe,
  writeImage,
  writeJson,
  type PackTier,
  type UsbBaseId,
  type UsbRuntimeId,
} from "@ia/core";
import { flagString } from "./args.js";
import { saveRegionsFromFlags, writeRegionHint } from "./maps-cmd.js";

const HELP = `ia usb plan --stick 16gb|32gb|64gb [--ram 32] [--runtime llama.cpp|ollama]
            [--base debian-live|mint-xfce|payload] [--packs K0|off] [--region id] [--models 2]
            [--model id] [--model-file path] [--format auto|img|iso] [--full-stick]
ia usb build [--dry-run] [--smoke] [--output file] [--bag dir]
ia usb update [--replan] [--smoke] [--bag dir]
ia usb write --device /dev/sdX --confirm

plan writes usb-recipe.json. build writes the image, a .sha256 file, and usb-build.json.
Nothing is written to a physical disk unless write is given --device and --confirm.
`;

export async function runUsbCommand(
  root: string,
  args: string[],
  flags: Record<string, string | boolean>,
  json: boolean,
): Promise<number> {
  const sub = args[0] ?? "plan";
  if (flags.help === true || sub === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (sub === "plan") return planCommand(root, flags, json);
  if (sub === "build") return buildCommand(root, flags, json, false);
  if (sub === "update") return buildCommand(root, flags, json, true);
  if (sub === "write") {
    const device = flagString(flags, "device");
    if (!device) throw new Error("ia usb write requires --device /dev/sdX and --confirm");
    const result = await writeImage({ root, device, confirm: flags.confirm === true });
    if (!result.ok) throw new Error(result.message);
    emit(json, { wrote: device }, result.message);
    return 0;
  }
  throw new Error(`Unknown ia usb command ${sub}\n\n${HELP}`);
}

async function planCommand(root: string, flags: Record<string, string | boolean>, json: boolean): Promise<number> {
  const recipe = await makeRecipe(root, flags);
  await writeJson(path.join(root, "usb-recipe.json"), recipe);
  const verbose = flags.verbose === true;
  const missing = await missingTools(recipe.base.id);
  const hint = hostBuildHint({
    platform: process.platform,
    missing,
    base: recipe.base.id,
    armoryRoot: path.resolve(root),
    repoDir: usbRepoDir(),
    msystem: process.env.MSYSTEM,
  });
  const native = process.platform === "linux" && missing.length === 0;
  const next = native
    ? "build the image. Open Stick in the app and press Build, or run `ia usb build`."
    : "open Stick in the app and press Build. On this machine that uses Docker.";
  const text = verbose
    ? `${planSummary(recipe, next)}\n${planText(recipe)}${hint ? `\n${hint}\n` : ""}`
    : planSummary(recipe, next);
  await writeRegionHint(root, verbose);
  emit(json, hint ? { ...recipe, host_hint: hint } : recipe, text);
  return 0;
}

async function buildCommand(root: string, flags: Record<string, string | boolean>, json: boolean, update: boolean): Promise<number> {
  if (!update && flags.replan === true) throw new Error("ia usb build does not replan. Use ia usb update --replan.");
  const bagDir = flagString(flags, "bag");
  if (bagDir && flags.replan === true) {
    throw new Error("ia usb update --replan cannot run with --bag. The bag is the selection. Run ia bag again.");
  }
  let recipe;
  let payloadRoot: string | undefined;
  if (bagDir) {
    payloadRoot = path.resolve(bagDir);
    recipe = (await readBag(payloadRoot)).recipe;
  } else {
    try {
      recipe = await readUsbRecipe(root);
    } catch {
      throw new Error("No usb-recipe.json. Run ia usb plan first, or pass --bag <dir>.");
    }
    if (update && flags.replan === true) {
      recipe = await makeRecipe(root, flagsFromRecipe(recipe, flags));
      await writeJson(path.join(root, "usb-recipe.json"), recipe);
    }
  }
  const built = await buildUsb({
    root,
    recipe,
    smoke: flags.smoke === true,
    dryRun: flags["dry-run"] === true,
    output: flagString(flags, "output"),
    previous: update ? await readUsbBuild(root) : null,
    payloadRoot,
  });
  emit(json, built.record, built.text);
  return 0;
}

function flagsFromRecipe(recipe: Awaited<ReturnType<typeof readUsbRecipe>>, flags: Record<string, string | boolean>): Record<string, string | boolean> {
  return {
    ...flags,
    stick: recipe.stick === "custom" ? String(recipe.stick_bytes) : recipe.stick,
    ram: String(recipe.ram_gb),
    runtime: recipe.runtime,
    base: recipe.base.id,
    packs: recipe.pack_tier,
    models: String(recipe.max_models),
    "model-file": recipe.models.filter((model) => model.source === "file").map((model) => model.path).join(";"),
    "full-stick": recipe.full_stick,
  };
}

async function makeRecipe(root: string, flags: Record<string, string | boolean>) {
  const stick = flagString(flags, "stick");
  if (!stick) throw new Error("ia usb plan requires --stick 16gb, 32gb, or 64gb");
  const runtime = (flagString(flags, "runtime") ?? "llama.cpp") as UsbRuntimeId;
  const base = (flagString(flags, "base") ?? "debian-live") as UsbBaseId;
  const packs = flagString(flags, "packs") ?? "K0";
  const packTier: PackTier | "off" = packs === "off" ? "off" : parsePackTier(packs);
  const ram = flagString(flags, "ram");
  const models = flagString(flags, "models");
  const format = flagString(flags, "format");
  await saveRegionsFromFlags(root, flags);
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const opened = packTier === "off" ? await openPacks(root) : { packs: await openPacksWithRegions(root, packTier) };
  const modelFiles = [];
  for (const rel of split(flagString(flags, "model-file"))) {
    const abs = path.resolve(root, rel);
    const info = await stat(abs);
    const forward = path.relative(root, abs).split(path.sep).join("/");
    if (forward.startsWith("..") || path.isAbsolute(forward)) throw new Error(`Model file is outside the armory: ${rel}`);
    modelFiles.push({ path: forward, bytes: info.size, name: path.basename(abs) });
  }
  return planUsb({
    stick,
    ramGb: ram ? Number(ram) : undefined,
    runtime,
    base,
    packTier,
    maxModels: models ? Number(models) : undefined,
    format: format === "img" || format === "iso" || format === "auto" ? format : undefined,
    fullStick: flags["full-stick"] === true,
    catalog,
    packs: opened.packs,
    modelIds: split(flagString(flags, "model")),
    modelFiles,
  });
}

function split(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(";").map((item) => item.trim()).filter(Boolean);
}

function emit(json: boolean, value: unknown, text: string): void {
  if (json) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  else process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}
