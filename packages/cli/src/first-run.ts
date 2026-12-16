import { createInterface } from "node:readline/promises";
import os from "node:os";
import path from "node:path";
import {
  checkFile,
  commitSetup,
  diskSpace,
  findArmoryRoot,
  formatCheck,
  formatImport,
  formatSetup,
  hardwareFromProbe,
  importPackFiles,
  openOrInit,
  parseBytes,
  parsePackTier,
  presetById,
  probeHardware,
  suggestSetup,
  type HardwareReport,
  type MastersMode,
  type PackTier,
  type PresetId,
  type SetupOptions,
} from "@ia/core";
import { flagString } from "./args.js";

export async function runSetup(args: string[], flags: Record<string, string | boolean>, json: boolean): Promise<number> {
  const tty = Boolean(process.stdin.isTTY) && !json;
  const root = await resolveSetupRoot(args, flags, tty);
  const hardware = await hardwareFor(flags);
  const freeFlag = flagString(flags, "free");
  const space = freeFlag
    ? { path: path.resolve(root), free_bytes: parseBytes(freeFlag), total_bytes: null }
    : await diskSpace(root);
  const { created } = await openOrInit(root, {
    scanRoots: splitList(flagString(flags, "scan")),
    hardware,
    freeBytes: space.free_bytes,
  });
  let preset = flagString(flags, "preset");
  let tier = flagString(flags, "tier");
  const masters = mastersFor(flags);
  const budget = flagString(flags, "budget");
  if (preset) presetById(preset);
  if (tier) parsePackTier(tier);
  if (tty && !preset) {
    process.stderr.write(`${hardware.why}\n`);
    const answer = await ask(`Preset [${hardware.preset}] (12gb, 24gb, 64gb, 128gb, unlimited): `);
    if (answer) preset = presetById(answer).id;
  }
  if (tty && !tier) {
    const preview = await suggest(root, hardware, { preset: preset as PresetId | undefined, masters, budget, freeBytes: space.free_bytes });
    const current = preview.recommended_tier ?? "none";
    const answer = await ask(`Knowledge tier [${current}] (K0, K1, K2, K3): `);
    if (answer && answer.toLowerCase() !== "none") tier = parsePackTier(answer);
  }
  const options = suggestOptions(root, hardware, {
    preset: preset as PresetId | undefined,
    tier: tier ? parsePackTier(tier) : undefined,
    masters,
    budget,
    freeBytes: space.free_bytes,
  });
  const queueFlag = flags.queue === true;
  let queue = queueFlag;
  if (tty && !queueFlag) {
    const preview = await suggestSetup(options);
    process.stderr.write(formatSetup(preview));
    if (preview.fits) {
      const answer = await ask("Queue this plan now? [y/N] ");
      queue = /^y(es)?$/i.test(answer);
    }
  }
  if (queue) {
    const result = await commitSetup(options);
    const body = { ...result.suggestion, created, queued: result.queued, refused: result.refused };
    emit(json, body, formatSetup(result.suggestion, { queued: result.queued, refused: result.refused }));
    return result.refused ? 1 : 0;
  }
  const suggestion = await suggestSetup(options);
  emit(json, { ...suggestion, created, queued: null, refused: null }, formatSetup(suggestion));
  return 0;
}

export async function runImport(root: string, source: string | undefined, json: boolean): Promise<number> {
  if (!source) throw new Error("ia packs import <path>");
  const report = await importPackFiles(root, source);
  emit(json, report, formatImport(report));
  return 0;
}

export async function runCheck(file: string | undefined, flags: Record<string, string | boolean>, json: boolean): Promise<number> {
  if (!file) throw new Error("ia check <file>");
  const explicit = flagString(flags, "root") ?? process.env.IA_ROOT;
  const report = await checkFile(file, {
    root: explicit ? path.resolve(explicit) : null,
    hash: flags.hash === true,
  });
  emit(json, report, formatCheck(report));
  return 0;
}

async function hardwareFor(flags: Record<string, string | boolean>): Promise<HardwareReport> {
  const ram = flagString(flags, "ram");
  if (!ram) return probeHardware();
  return hardwareFromProbe({
    platform: process.platform,
    arch: process.arch,
    cpuCount: os.cpus().length,
    ramBytes: parseBytes(ram),
    gpus: [],
  });
}

function mastersFor(flags: Record<string, string | boolean>): MastersMode | undefined {
  const masters = flagString(flags, "masters");
  if (!masters) return undefined;
  if (masters !== "keep" && masters !== "drop") throw new Error("masters must be keep or drop");
  return masters;
}

function suggest(
  root: string,
  hardware: HardwareReport,
  opts: { preset?: PresetId; masters?: MastersMode; budget?: string; freeBytes: number | null },
) {
  return suggestSetup(suggestOptions(root, hardware, opts));
}

function suggestOptions(
  root: string,
  hardware: HardwareReport,
  opts: { preset?: PresetId; tier?: PackTier; masters?: MastersMode; budget?: string; freeBytes: number | null },
): SetupOptions {
  return {
    root,
    hardware,
    preset: opts.preset,
    tier: opts.tier,
    masters: opts.masters,
    budgetBytes: opts.budget ? parseBytes(opts.budget) : undefined,
    freeBytes: opts.freeBytes,
  };
}

async function resolveSetupRoot(args: string[], flags: Record<string, string | boolean>, tty: boolean): Promise<string> {
  const flagged = flagString(flags, "root") ?? args[0] ?? process.env.IA_ROOT;
  if (flagged) return path.resolve(flagged);
  const found = await findArmoryRoot(process.cwd());
  if (found) return found;
  if (!tty) throw new Error("ia setup requires --root <dir> when no armory.json is found and stdin is not a terminal.");
  const fallback = path.join(os.homedir(), "IntelligenceArmory");
  const answer = await ask(`Armory directory [${fallback}]: `);
  return path.resolve(answer || fallback);
}

function splitList(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(/[;]/).map((item) => item.trim()).filter(Boolean);
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function emit(json: boolean, value: unknown, text: string): void {
  if (json) process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  else process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}
