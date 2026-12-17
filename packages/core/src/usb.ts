import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyBudget } from "./plan.js";
import { makePackPlan, packDownloadFiles, packRelativeDir } from "./packs.js";
import type { CatalogFile, CatalogItem, PackItem, PackTier, PacksFile } from "./types.js";
import { formatBytes } from "./units.js";
import { parseBytes } from "./units.js";

/** Recipe written by `ia usb plan` and read by `ia usb build`. */
export const USB_RECIPE_SCHEMA = "ia.usb.recipe/1" as const;
/** Record of the image that was produced. `ia usb update` reads it. */
export const USB_BUILD_SCHEMA = "ia.usb.build/1" as const;

/**
 * ISO 9660 stores a file size in 32 bits. One byte less than 4 GiB is the
 * largest file a Mint remaster can hold. UDF hybrids do not fix this: Linux
 * mounts the ISO 9660 tree.
 */
export const ISO9660_MAX_FILE_BYTES = 4 * 1024 * 1024 * 1024 - 1;

/** Decimal stick sizes, matching the catalog. A 16 GB stick is not 16 GiB. */
export const USB_STICKS = {
  "16gb": 16_000_000_000,
  "32gb": 32_000_000_000,
  "64gb": 64_000_000_000,
} as const;

export type StickId = keyof typeof USB_STICKS | "custom";
export type UsbBaseId = "debian-live" | "mint-xfce" | "payload";
export type UsbRuntimeId = "llama.cpp" | "ollama";
export type UsbFormat = "img" | "iso";

/**
 * Linux Mint 22.3 Xfce, the light edition. Checksum and size were read from
 * https://mirrors.kernel.org/linuxmint/stable/22.3/sha256sum.txt and the
 * Content-Length of the same file on https://pub.linuxmint.io/stable/22.3/.
 * Mint 27 was in beta when this was pinned; 22.3 is the stable image.
 */
export const MINT_XFCE_PIN = {
  version: "22.3",
  filename: "linuxmint-22.3-xfce-64bit.iso",
  url: "https://mirrors.kernel.org/linuxmint/stable/22.3/linuxmint-22.3-xfce-64bit.iso",
  sha256: "45a835b5dddaf40e84d776549e0b19b3fbd49673b6cc6434ebddbfcd217df776",
  bytes: 3_033_710_592,
} as const;

/** Extra room so a remastered squashfs can grow a little past the stock ISO. */
export const MINT_REMASTER_SLACK_BYTES = 64_000_000;

/**
 * Reserve for a Debian bookworm minbase plus kernel, grub, curl, python3,
 * and kiwix-tools. The build measures the real rootfs and will not exceed
 * the stick; this number is only the planner's reserve.
 */
export const DEBIAN_BASE_BYTES = 1_500_000_000;
export const PAYLOAD_BASE_BYTES = 16_000_000;

/**
 * Catalog id `git:ggml-org/llama.cpp:bin`, asset
 * `llama-b13146-bin-ubuntu-x64.tar.gz` (23,896,132 bytes). The planner
 * reserves the extracted tree, which is about 59 MB, plus a little slack.
 * The CUDA and Windows archives in that same release are not copied.
 */
export const LLAMA_LINUX_ASSET = "llama-b13146-bin-ubuntu-x64.tar.gz";
export const LLAMA_LINUX_ASSET_BYTES = 23_896_132;
export const LLAMA_RUNNER_BYTES = 80_000_000;
export const LLAMA_CATALOG_ID = "git:ggml-org/llama.cpp:bin";

/**
 * The catalogued Ollama release is `OllamaSetup.exe` and `Ollama.dmg` only.
 * A live Linux image needs a Linux `ollama` binary placed at
 * `runtimes/bin/ollama/ollama`. The reserve is a placeholder for that binary.
 */
export const OLLAMA_CATALOG_ID = "git:ollama/ollama:bin";
export const OLLAMA_RUNNER_BYTES = 200_000_000;

export const DEFAULT_RAM_GB = 32;
export const DEFAULT_MAX_MODELS = 3;
/** Share of the usable bytes that models may take. Packs get the rest. */
export const MODEL_BUDGET_RATIO = 0.7;

const CHAT_CATEGORIES = new Set(["general-llm", "compact", "coding"]);

export interface UsbModelRef {
  id: string;
  name: string;
  bytes: number;
  memory_gb: number | null;
  reason: string;
  source: "catalog" | "file";
  /** Armory-relative directory or file. Forward slashes. */
  path: string;
  category: string | null;
}

export interface UsbPackRef {
  id: string;
  name: string;
  tier: PackTier;
  bytes: number;
  reason: string;
  path: string;
}

export interface UsbRecipe {
  schema: typeof USB_RECIPE_SCHEMA;
  stick: StickId;
  stick_bytes: number;
  ram_gb: number;
  runtime: UsbRuntimeId;
  base: {
    id: UsbBaseId;
    bytes: number;
    pin: { id: string; url?: string; sha256?: string; filename?: string; bytes?: number };
  };
  runner: { catalog_id: string; bytes: number; asset: string | null; note: string };
  format: UsbFormat;
  format_reason: string;
  bootable: boolean;
  buildable: boolean;
  /** Why `ia usb build` will refuse. Null when the recipe can be built. */
  block: string | null;
  full_stick: boolean;
  max_models: number;
  pack_tier: PackTier | "off";
  models: UsbModelRef[];
  packs: UsbPackRef[];
  deferred_models: UsbModelRef[];
  deferred_packs: UsbPackRef[];
  oversized: Array<{ id: string; bytes: number }>;
  notes: string[];
  totals: {
    base_bytes: number;
    runner_bytes: number;
    overhead_bytes: number;
    reserved_bytes: number;
    usable_bytes: number;
    model_budget_bytes: number;
    model_bytes: number;
    pack_bytes: number;
    used_bytes: number;
    free_bytes: number;
  };
  created_at: string;
}

export interface UsbPayloadPartition {
  number: number;
  start_mib: number;
  end_mib: number;
  size_bytes: number;
}

export interface UsbBuildRecord {
  schema: typeof USB_BUILD_SCHEMA;
  image: string;
  sha256: string;
  bytes: number;
  format: UsbFormat;
  base_id: string;
  /**
   * Identity of the files baked into the OS layer (stub, package list).
   * A change rebuilds that layer. Payload script changes do not.
   */
  os_sha256: string;
  built_at: string;
  smoke: boolean;
  bootable: boolean;
  payload_partition?: UsbPayloadPartition;
  cache_tar?: string;
}

export interface UsbPlanInput {
  stick: string;
  ramGb?: number;
  runtime?: UsbRuntimeId;
  base?: UsbBaseId;
  packTier?: PackTier | "off";
  maxModels?: number;
  format?: "auto" | UsbFormat;
  fullStick?: boolean;
  catalog: CatalogFile;
  packs: PacksFile;
  /** Catalog ids to include first. They must fit, or planning throws. */
  modelIds?: string[];
  /** Catalog or pack ids the person removed from this stick. */
  omitModelIds?: string[];
  omitPackIds?: string[];
  /** Extra GGUF files already in the armory. `path` is armory-relative. */
  modelFiles?: Array<{ path: string; bytes: number; name?: string }>;
  now?: string;
}

export interface ImagePartition {
  role: "bios" | "esp" | "root" | "payload";
  number: number;
  startMib: number;
  endMib: number;
  sizeBytes: number;
  label?: string;
}

export interface ImageLayout {
  totalBytes: number;
  partitions: ImagePartition[];
}

export type UpdateAction = "payload" | "rebuild-os" | "rebuild-all";

export interface UpdateDecision {
  action: UpdateAction;
  reasons: string[];
}

export function parseStick(input: string): { id: StickId; bytes: number } {
  const bytes = parseBytes(input.trim().toLowerCase());
  if (bytes <= 0) throw new Error(`Stick size must be positive, got ${input}`);
  const named = (Object.entries(USB_STICKS) as Array<[StickId, number]>).find(([, size]) => size === bytes);
  return { id: named?.[0] ?? "custom", bytes };
}

export function overheadBytes(stickBytes: number): number {
  return Math.max(256_000_000, Math.round(stickBytes * 0.05)) + 64_000_000;
}

/** Left empty on purpose. Packs stop before this, so the stick is not filled to the last megabyte. */
export function headroomBytes(stickBytes: number): number {
  const fraction = Math.round(stickBytes * 0.08);
  const floor = Math.min(1_000_000_000, Math.round(stickBytes * 0.15));
  return Math.max(fraction, floor);
}

export function baseBytes(id: UsbBaseId): number {
  if (id === "debian-live") return DEBIAN_BASE_BYTES;
  if (id === "mint-xfce") return MINT_XFCE_PIN.bytes + MINT_REMASTER_SLACK_BYTES;
  return PAYLOAD_BASE_BYTES;
}

export function runnerBytes(runtime: UsbRuntimeId): number {
  return runtime === "ollama" ? OLLAMA_RUNNER_BYTES : LLAMA_RUNNER_BYTES;
}

/** Bytes left for models and packs after the OS, the runner, and filesystem slack. */
export function usableBytes(stickBytes: number, base: UsbBaseId, runtime: UsbRuntimeId): {
  base: number;
  runner: number;
  overhead: number;
  reserved: number;
  usable: number;
} {
  const baseReserve = baseBytes(base);
  const runner = runnerBytes(runtime);
  const overhead = overheadBytes(stickBytes);
  const reserved = baseReserve + runner + overhead;
  return {
    base: baseReserve,
    runner,
    overhead,
    reserved,
    usable: Math.max(0, stickBytes - reserved),
  };
}

export function packFileSizes(item: PackItem): number[] {
  try {
    const files = packDownloadFiles(item);
    if (files.length > 0) return files.map((file) => file.bytes);
  } catch {
    // A pack with no URL still has a catalog size. Treat that as one file.
  }
  return [item.bytes];
}

export function largestFileBytes(item: PackItem): number {
  return packFileSizes(item).reduce((max, size) => Math.max(max, size), 0);
}

export function exceedsIso9660(bytes: number): boolean {
  return bytes >= ISO9660_MAX_FILE_BYTES;
}

function chatBand(category: string): number {
  if (category === "uncensored") return 2;
  if (CHAT_CATEGORIES.has(category)) return 0;
  return 1;
}

function modelPath(item: CatalogItem): string {
  if (item.source.type === "hf" && item.source.repo) {
    const [org, name] = item.source.repo.split("/") as [string, string];
    return `weights/hf/${org}/${name}`;
  }
  if (item.source.type === "ollama") return "weights/ollama";
  return `weights/loose/${item.id.replace(/[^\w.+-]+/g, "_")}`;
}

function isGoBag(item: CatalogItem): boolean {
  return item.category === "go-bag";
}

function isGoBagEmbedding(item: CatalogItem): boolean {
  return isGoBag(item) && item.notes.startsWith("Embedding.");
}

function isAutoModel(item: CatalogItem, runtime: UsbRuntimeId): boolean {
  if (item.kind !== "model" || item.cloud_proxy || item.role === "master") return false;
  if (item.format !== "gguf") return false;
  if (isGoBagEmbedding(item)) return false;
  if (!item.recommended && !isGoBag(item)) return false;
  if (runtime === "llama.cpp") {
    return item.source.type === "hf" && item.runtimes.includes("llama.cpp");
  }
  return item.source.type === "ollama" && item.runtimes.includes("ollama");
}

function refFromItem(item: CatalogItem, reason: string): UsbModelRef {
  return {
    id: item.id,
    name: item.name,
    bytes: item.bytes,
    memory_gb: item.memory_gb.min,
    reason,
    source: "catalog",
    path: modelPath(item),
    category: item.category,
  };
}

function assertModelFile(file: { path: string; bytes: number }): void {
  if (!file.path || file.path.startsWith("/") || file.path.includes("..") || file.path.includes("\\")) {
    throw new Error(`Model file path must stay inside the armory: ${file.path}`);
  }
  if (!Number.isFinite(file.bytes) || file.bytes < 0) throw new Error(`Model file has no size: ${file.path}`);
}

/**
 * Pick a few small models for a stick, then fill the leftover bytes with
 * packs. Pack selection is `makePackPlan`. Model selection is the same
 * fit-or-defer loop as `applyBudget`, ordered toward small chat GGUFs
 * instead of the 128 GB practical preset.
 */
export function planUsb(input: UsbPlanInput): UsbRecipe {
  const stick = parseStick(input.stick);
  const ramGb = input.ramGb ?? DEFAULT_RAM_GB;
  if (!Number.isFinite(ramGb) || ramGb <= 0) throw new Error(`RAM must be a positive number of gigabytes`);
  const runtime: UsbRuntimeId = input.runtime ?? "llama.cpp";
  if (runtime !== "llama.cpp" && runtime !== "ollama") throw new Error(`Unknown runtime ${String(runtime)}`);
  const base: UsbBaseId = input.base ?? "debian-live";
  if (base !== "debian-live" && base !== "mint-xfce" && base !== "payload") {
    throw new Error(`Unknown base ${String(base)}. Use debian-live, mint-xfce, or payload.`);
  }
  const packTier = input.packTier ?? "K0";
  const maxModels = input.maxModels ?? DEFAULT_MAX_MODELS;
  if (!Number.isInteger(maxModels) || maxModels < 0) throw new Error(`--models must be a whole number`);
  const iso = base === "mint-xfce";
  const room = usableBytes(stick.bytes, base, runtime);
  const modelBudget = Math.floor(room.usable * MODEL_BUDGET_RATIO);
  const notes: string[] = [];
  const now = input.now ?? new Date().toISOString();

  if (runtime === "ollama") {
    notes.push(
      "The catalogued Ollama release is a Windows exe and a macOS dmg. The build looks for a Linux binary at runtimes/bin/ollama/ollama and does not launch OllamaSetup.exe.",
    );
  } else {
    notes.push(
      `llama.cpp on the stick is the CPU build ${LLAMA_LINUX_ASSET} from ${LLAMA_CATALOG_ID}, not the CUDA or Windows archives in that release.`,
    );
  }
  notes.push(
    `RAM assumption is ${ramGb} GB. A model is eligible when catalog memory_gb.min is at or under that. Pass --ram to change it.`,
  );

  const deferredModels: UsbModelRef[] = [];
  const selectedModels: UsbModelRef[] = [];
  let modelBytes = 0;

  const take = (ref: UsbModelRef, forced: boolean): void => {
    if (!forced && selectedModels.length >= maxModels) {
      deferredModels.push({ ...ref, reason: `past the ${maxModels} model cap` });
      return;
    }
    const budget = forced ? room.usable : modelBudget;
    if (modelBytes + ref.bytes > budget || modelBytes + ref.bytes > room.usable) {
      const why = modelBytes + ref.bytes > room.usable
        ? `does not fit the ${formatBytes(room.usable)} left on the stick`
        : `past the ${formatBytes(modelBudget)} model budget (70% of the usable bytes)`;
      if (forced) throw new Error(`${ref.id} ${why}`);
      deferredModels.push({ ...ref, reason: why });
      return;
    }
    selectedModels.push(ref);
    modelBytes += ref.bytes;
  };

  for (const file of input.modelFiles ?? []) {
    assertModelFile(file);
    const ref: UsbModelRef = {
      id: `file:${file.path}`,
      name: file.name ?? file.path.split("/").pop() ?? file.path,
      bytes: file.bytes,
      memory_gb: null,
      reason: "local file",
      source: "file",
      path: file.path,
      category: null,
    };
    if (iso && exceedsIso9660(file.bytes)) {
      throw new Error(
        `${file.path} is ${formatBytes(file.bytes)}, above the ISO 9660 single-file limit. mint-xfce writes an ISO. Use --base debian-live.`,
      );
    }
    take(ref, true);
  }

  const forcedIds = input.modelIds ?? [];
  const byId = new Map(input.catalog.items.map((item) => [item.id, item]));
  for (const id of forcedIds) {
    const item = byId.get(id);
    if (!item) throw new Error(`Unknown catalog id ${id}`);
    if (item.memory_gb.min > ramGb) {
      throw new Error(`${id} needs ${item.memory_gb.min} GB and the stick is planned for ${ramGb} GB of RAM`);
    }
    if (iso && exceedsIso9660(item.bytes)) {
      throw new Error(
        `${id} is ${formatBytes(item.bytes)}, above the ISO 9660 single-file limit. Use --base debian-live for a disk image.`,
      );
    }
    take(refFromItem(item, "requested"), true);
  }

  const auto: CatalogItem[] = [];
  for (const item of input.catalog.items) {
    if (!isAutoModel(item, runtime)) continue;
    if (forcedIds.includes(item.id)) continue;
    if ((input.omitModelIds ?? []).includes(item.id)) {
      deferredModels.push(refFromItem(item, "removed from this stick"));
      continue;
    }
    if (item.memory_gb.min > ramGb) {
      deferredModels.push(refFromItem(item, `needs ${item.memory_gb.min} GB, above the ${ramGb} GB RAM assumption`));
      continue;
    }
    if (iso && exceedsIso9660(item.bytes)) {
      deferredModels.push(refFromItem(
        item,
        `larger than the ISO 9660 limit of ${formatBytes(ISO9660_MAX_FILE_BYTES)}; mint-xfce cannot hold this file`,
      ));
      continue;
    }
    auto.push(item);
  }
  auto.sort((a, b) => {
    const bandA = isGoBag(a) ? 0 : 1;
    const bandB = isGoBag(b) ? 0 : 1;
    if (bandA !== bandB) return bandA - bandB;
    if (bandA === 0) return b.bytes - a.bytes || (a.id < b.id ? -1 : 1);
    return chatBand(a.category) - chatBand(b.category) || a.bytes - b.bytes || (a.id < b.id ? -1 : 1);
  });
  const budgeted = applyBudget(
    auto.map((item, index) => ({ item, index, reason: isGoBag(item) ? "go-bag" : "small enough for the stick" })),
    Math.max(0, modelBudget - modelBytes),
  );
  for (const row of budgeted.selected) {
    take(refFromItem(row.item, row.reason), false);
  }
  for (const row of budgeted.deferred) {
    if (selectedModels.some((item) => item.id === row.item.id) || deferredModels.some((item) => item.id === row.item.id)) {
      continue;
    }
    deferredModels.push(refFromItem(row.item, row.reason));
  }

  if (runtime === "llama.cpp" && maxModels > 0) {
    const embedding = input.catalog.items.find((item) => isGoBagEmbedding(item));
    if (embedding && !selectedModels.some((row) => row.id === embedding.id) && !forcedIds.includes(embedding.id)) {
      if ((input.omitModelIds ?? []).includes(embedding.id)) {
        deferredModels.push(refFromItem(embedding, "removed from this stick"));
      } else if (embedding.memory_gb.min > ramGb) {
        deferredModels.push(refFromItem(embedding, `needs ${embedding.memory_gb.min} GB, above the ${ramGb} GB RAM assumption`));
      } else if (iso && exceedsIso9660(embedding.bytes)) {
        deferredModels.push(refFromItem(embedding, `larger than the ISO 9660 limit of ${formatBytes(ISO9660_MAX_FILE_BYTES)}; mint-xfce cannot hold this file`));
      } else if (modelBytes + embedding.bytes <= modelBudget) {
        selectedModels.push(refFromItem(embedding, "go-bag embedding"));
        modelBytes += embedding.bytes;
      } else {
        deferredModels.push(refFromItem(embedding, "past the model budget after the chat models"));
      }
    }
  }

  if (selectedModels.length === 0) {
    const smallest = input.catalog.items
      .filter((item) => isAutoModel(item, runtime))
      .reduce((min, item) => (min == null || item.bytes < min.bytes ? item : min), null as CatalogItem | null);
    if (smallest) {
      notes.push(
        `No catalog model was selected. The smallest ${runtime} GGUF in the catalog is ${smallest.id} at ${formatBytes(smallest.bytes)} (memory ${smallest.memory_gb.min} GB). Pass --model-file for a smaller GGUF, raise --stick, or change --ram.`,
      );
    }
  }

  let packModels = modelBytes;
  const isoSkipped: PackItem[] = [];
  let packSource = input.packs;
  if (iso) {
    const kept: PackItem[] = [];
    for (const item of input.packs.items) {
      if (exceedsIso9660(largestFileBytes(item))) isoSkipped.push(item);
      else kept.push(item);
    }
    packSource = { ...input.packs, items: kept };
  }

  const removedPacks: PackItem[] = [];
  const omitPacks = new Set(input.omitPackIds ?? []);
  if (omitPacks.size > 0) {
    const kept: PackItem[] = [];
    for (const item of packSource.items) {
      if (!omitPacks.has(item.id)) kept.push(item);
      else removedPacks.push(item);
    }
    packSource = { ...packSource, items: kept };
  }

  const headroom = stick.bytes >= 8_000_000_000 ? headroomBytes(stick.bytes) : 0;
  const packCeiling = Math.max(packModels, room.usable - headroom);
  const packPlan = packTier === "off"
    ? null
    : makePackPlan(packSource, {
      tier: packTier,
      budgetBytes: packCeiling,
      modelSelectedBytes: packModels,
      modelPreset: `usb-${stick.id}`,
      modelPlan: "computed",
      now,
    });

  const packs: UsbPackRef[] = (packPlan?.selected ?? []).map((row) => {
    const item = packSource.items.find((candidate) => candidate.id === row.id);
    return {
      id: row.id,
      name: row.name,
      tier: row.tier,
      bytes: row.bytes,
      reason: row.reason,
      path: item ? packRelativeDir(item) : `knowledge/${row.id}`,
    };
  });
  const deferredPacks: UsbPackRef[] = (packPlan?.deferred ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    tier: row.tier,
    bytes: row.bytes,
    reason: row.reason,
    path: "",
  }));
  for (const item of removedPacks) {
    deferredPacks.push({
      id: item.id,
      name: item.name,
      tier: item.tier,
      bytes: item.bytes,
      reason: "removed from this stick",
      path: packRelativeDir(item),
    });
  }
  for (const item of isoSkipped) {
    deferredPacks.push({
      id: item.id,
      name: item.name,
      tier: item.tier,
      bytes: item.bytes,
      reason: `larger than the ISO 9660 limit of ${formatBytes(ISO9660_MAX_FILE_BYTES)}; mint-xfce cannot hold this file`,
      path: packRelativeDir(item),
    });
  }

  const oversized = [
    ...selectedModels.filter((row) => exceedsIso9660(row.bytes)).map((row) => ({ id: row.id, bytes: row.bytes })),
    ...packs.filter((row) => exceedsIso9660(row.bytes)).map((row) => ({ id: row.id, bytes: row.bytes })),
  ];

  let format: UsbFormat = "img";
  let formatReason = "Disk image. The payload is an ext4 partition, so a model file can pass 4 GiB and a later update can rewrite that partition.";
  let bootable = true;
  let buildable = true;
  let block: string | null = null;
  const requested = input.format ?? "auto";

  if (base === "payload") {
    format = "img";
    bootable = false;
    formatReason = "ext4 filesystem labeled IA-PAYLOAD. It does not boot. Mount it, or write it to a second partition. The runner does not start unless the OS image is debian-live or mint-xfce.";
  } else if (base === "mint-xfce") {
    format = "iso";
    formatReason = "Remaster of the pinned Mint Xfce ISO. Every selected file is under the ISO 9660 single-file limit.";
    if (requested === "img") {
      buildable = false;
      block = "mint-xfce produces an ISO. Use --base debian-live for a bootable disk image.";
    }
  } else if (requested === "iso") {
    notes.push("debian-live writes a bootable disk image, not an ISO. Rufus in DD mode, balenaEtcher, and dd write that image. An ISO remaster is --base mint-xfce, and it cannot hold a file of 4 GiB or larger.");
  }

  if (oversized.length && base === "debian-live") {
    notes.push(
      `${oversized[0].id} is ${formatBytes(oversized[0].bytes)}, past the ISO 9660 single-file limit, so this stick is a disk image rather than a Mint ISO.`,
    );
  }
  if (room.usable === 0) {
    buildable = false;
    block = `The ${formatBytes(stick.bytes)} stick is smaller than the ${formatBytes(room.reserved)} reserved for the base system, runner, and filesystem slack.`;
  }

  const packBytes = packs.reduce((sum, row) => sum + row.bytes, 0);
  const used = room.reserved + modelBytes + packBytes;

  const pin = base === "mint-xfce"
    ? { id: `linuxmint-${MINT_XFCE_PIN.version}-xfce`, url: MINT_XFCE_PIN.url, sha256: MINT_XFCE_PIN.sha256, filename: MINT_XFCE_PIN.filename, bytes: MINT_XFCE_PIN.bytes }
    : base === "debian-live"
      ? { id: "debian-bookworm-minbase", url: "http://deb.debian.org/debian" }
      : { id: "payload" };

  const runner = runtime === "ollama"
    ? {
      catalog_id: OLLAMA_CATALOG_ID,
      bytes: OLLAMA_RUNNER_BYTES,
      asset: null,
      note: "Place a Linux ollama binary at runtimes/bin/ollama/ollama. The catalogued installers are not Linux builds.",
    }
    : {
      catalog_id: LLAMA_CATALOG_ID,
      bytes: LLAMA_RUNNER_BYTES,
      asset: LLAMA_LINUX_ASSET,
      note: `Extract ${LLAMA_LINUX_ASSET} or leave the archive under runtimes/bin/llama.cpp/.`,
    };

  return {
    schema: USB_RECIPE_SCHEMA,
    stick: stick.id,
    stick_bytes: stick.bytes,
    ram_gb: ramGb,
    runtime,
    base: { id: base, bytes: room.base, pin },
    runner,
    format,
    format_reason: formatReason,
    bootable,
    buildable,
    block,
    full_stick: input.fullStick === true,
    max_models: maxModels,
    pack_tier: packTier,
    models: selectedModels,
    packs,
    deferred_models: deferredModels,
    deferred_packs: deferredPacks,
    oversized,
    notes,
    totals: {
      base_bytes: room.base,
      runner_bytes: room.runner,
      overhead_bytes: room.overhead,
      reserved_bytes: room.reserved,
      usable_bytes: room.usable,
      model_budget_bytes: modelBudget,
      model_bytes: modelBytes,
      pack_bytes: packBytes,
      used_bytes: used,
      free_bytes: stick.bytes - used,
    },
    created_at: now,
  };
}

export function parseUsbBuild(value: unknown): UsbBuildRecord {
  const record = value as UsbBuildRecord;
  if (!record || record.schema !== USB_BUILD_SCHEMA || typeof record.image !== "string" || typeof record.sha256 !== "string") {
    throw new Error("usb-build.json is not an ia.usb.build/1 document");
  }
  if (typeof record.base_id !== "string" || typeof record.os_sha256 !== "string") {
    throw new Error("usb build record has no base identity");
  }
  return record;
}

export function parseUsbRecipe(value: unknown): UsbRecipe {
  const recipe = value as UsbRecipe;
  if (!recipe || recipe.schema !== USB_RECIPE_SCHEMA || !Array.isArray(recipe.models) || !Array.isArray(recipe.packs)) {
    throw new Error("usb-recipe.json is not an ia.usb.recipe/1 document");
  }
  if (!Number.isFinite(recipe.stick_bytes) || recipe.stick_bytes <= 0) throw new Error("usb recipe has no stick size");
  if (recipe.base?.id !== "debian-live" && recipe.base?.id !== "mint-xfce" && recipe.base?.id !== "payload") {
    throw new Error("usb recipe has no base profile");
  }
  return recipe;
}

export function planSummary(recipe: UsbRecipe, next: string): string {
  const models = recipe.models.length === 1 ? "1 model" : `${recipe.models.length} models`;
  const packs = recipe.packs.length === 1 ? "1 pack" : `${recipe.packs.length} packs`;
  return [
    `${formatBytes(recipe.stick_bytes)} stick. ${models}, ${packs}. ${formatBytes(recipe.totals.free_bytes)} left free.`,
    "",
    `Next: ${next}`,
    "",
  ].join("\n");
}

export function planText(recipe: UsbRecipe): string {
  const lines = [
    `${formatBytes(recipe.stick_bytes)} stick, ${recipe.base.id}, ${recipe.runtime}, ${recipe.ram_gb} GB RAM assumed`,
    `Reserved ${formatBytes(recipe.totals.reserved_bytes)} (base ${formatBytes(recipe.totals.base_bytes)}, runner ${formatBytes(recipe.totals.runner_bytes)}, slack ${formatBytes(recipe.totals.overhead_bytes)})`,
    `Usable ${formatBytes(recipe.totals.usable_bytes)}, model budget ${formatBytes(recipe.totals.model_budget_bytes)}`,
    "Models",
  ];
  if (recipe.models.length === 0) lines.push("  (none)");
  for (const row of recipe.models) lines.push(`  ${formatBytes(row.bytes).padStart(12)}  ${row.id}  ${row.name}`);
  lines.push("Packs");
  if (recipe.packs.length === 0) lines.push("  (none)");
  for (const row of recipe.packs) lines.push(`  ${formatBytes(row.bytes).padStart(12)}  ${row.tier}  ${row.id}  ${row.name}`);
  lines.push(
    `Image ${recipe.format}${recipe.bootable ? ", boots" : ", does not boot"}: ${recipe.format_reason}`,
  );
  if (recipe.block) lines.push(`Build blocked: ${recipe.block}`);
  lines.push(
    `Used ${formatBytes(recipe.totals.used_bytes)} of ${formatBytes(recipe.stick_bytes)}, ${formatBytes(recipe.totals.free_bytes)} free`,
  );
  for (const note of recipe.notes) lines.push(note);
  return `${lines.join("\n")}\n`;
}

const MIB = 1024 * 1024;

/**
 * GPT image: 1 MiB header, 1 MiB BIOS boot, 64 MiB ESP, ext4 root, ext4
 * payload, 1 MiB tail for the backup GPT. Sizes are whole mebibytes so
 * parted boundaries land on the same sector the build uses.
 */
export function imageLayout(input: {
  rootBytes: number;
  payloadBytes: number;
  stickBytes: number;
  fullStick?: boolean;
}): ImageLayout {
  if (input.rootBytes < 0 || input.payloadBytes < 0) throw new Error("layout sizes must be positive");
  const espEnd = 66;
  const rootMib = Math.ceil((input.rootBytes + 256 * MIB) / MIB);
  const payloadNeedMib = Math.ceil((input.payloadBytes + 64 * MIB) / MIB);
  const rootEnd = espEnd + rootMib;
  const stickMib = Math.floor(input.stickBytes / MIB);
  let payloadMib = payloadNeedMib;
  let end = rootEnd + payloadMib + 1;
  if (input.fullStick) {
    if (stickMib < rootEnd + payloadNeedMib + 1) {
      throw new Error(
        `Stick is ${formatBytes(input.stickBytes)}; the image needs at least ${formatBytes((rootEnd + payloadNeedMib + 1) * MIB)}`,
      );
    }
    end = stickMib;
    payloadMib = end - 1 - rootEnd;
  } else if (end > stickMib) {
    throw new Error(`Image needs ${formatBytes(end * MIB)} but the stick budget is ${formatBytes(input.stickBytes)}`);
  }
  const payloadEnd = rootEnd + payloadMib;
  return {
    totalBytes: end * MIB,
    partitions: [
      { role: "bios", number: 1, startMib: 1, endMib: 2, sizeBytes: MIB },
      { role: "esp", number: 2, startMib: 2, endMib: espEnd, sizeBytes: (espEnd - 2) * MIB, label: "IA-ESP" },
      { role: "root", number: 3, startMib: espEnd, endMib: rootEnd, sizeBytes: rootMib * MIB, label: "IA-ROOT" },
      { role: "payload", number: 4, startMib: rootEnd, endMib: payloadEnd, sizeBytes: payloadMib * MIB, label: "IA-PAYLOAD" },
    ],
  };
}

export function decideUpdate(prev: UsbBuildRecord, next: { baseId: string; format: UsbFormat; osSha256: string }, payloadBytes: number): UpdateDecision {
  if (prev.base_id !== next.baseId || prev.format !== next.format) {
    return { action: "rebuild-all", reasons: ["base system or image format changed"] };
  }
  if (prev.os_sha256 !== next.osSha256) {
    return { action: "rebuild-os", reasons: ["OS layer changed; the base cache is rebuilt, then the image"] };
  }
  const partition = prev.payload_partition;
  if (prev.format === "img" && partition && payloadBytes + 64 * MIB > partition.size_bytes) {
    return {
      action: "rebuild-os",
      reasons: ["payload no longer fits its partition; the cached rootfs is reused and the image is reassembled"],
    };
  }
  if (prev.format === "iso") {
    return { action: "payload", reasons: ["Mint squashfs cache is reused; the ISO is relinked with the new payload"] };
  }
  return { action: "payload", reasons: ["base unchanged; rewriting the payload partition only"] };
}

export function burnInstructions(imageName: string, format: UsbFormat, bootable: boolean): string {
  const lines = [
    `Image: ${imageName}`,
    "Intelligence Armory does not write to a disk unless you run `ia usb write --device /dev/sdX --confirm`.",
  ];
  if (!bootable) {
    lines.push("This file is an ext4 payload, not a bootable image. Mount it on a machine that already boots, or write it to a second partition labeled IA-PAYLOAD.");
    return lines.join("\n");
  }
  if (format === "iso") {
    lines.push("Rufus: select the ISO and write it in ISO mode.");
    lines.push("balenaEtcher: select the ISO and flash it.");
    lines.push("Linux: sudo dd if=" + imageName + " of=/dev/sdX bs=4M conv=fsync status=progress");
  } else {
    lines.push("Rufus: select the image and choose DD Image mode. ISO mode will not boot this file.");
    lines.push("balenaEtcher: select the image and flash it.");
    lines.push("Linux: sudo dd if=" + imageName + " of=/dev/sdX bs=4M conv=fsync status=progress");
    lines.push("Replace /dev/sdX with the stick, not a partition, and not the disk you booted from.");
  }
  lines.push("QEMU: qemu-system-x86_64 -m 2048 -drive file=" + imageName + ",format=raw -nographic");
  return lines.join("\n");
}

const WHOLE_DISK = /^\/dev\/(?:sd[a-z]|vd[a-z]|xvd[a-z]|nvme\d+n\d+|mmcblk\d+)$/;

function mountedOn(device: string, source: string): boolean {
  if (source === device) return true;
  if (!source.startsWith(device)) return false;
  const rest = source.slice(device.length);
  if (device.includes("nvme") || device.includes("mmcblk")) return /^p\d+$/.test(rest);
  return /^\d+$/.test(rest);
}

export interface WriteCheck {
  ok: boolean;
  message: string;
  argv: string[];
}

/**
 * Refuse unless the target is a whole disk, is not the disk the machine
 * booted from, is not mounted, and the user passed confirm.
 */
export function checkWriteDevice(input: {
  device: string;
  confirm: boolean;
  imagePath: string;
  /** Whole disks that hold `/` or `/boot`, for example `/dev/sda`. */
  systemDisks: string[];
  /** Mount sources currently in use, disks or partitions. */
  mounted: string[];
}): WriteCheck {
  const device = input.device.trim();
  const argv = ["dd", `if=${input.imagePath}`, `of=${device}`, "bs=4M", "conv=fsync", "status=progress"];
  const refuse = (message: string): WriteCheck => ({ ok: false, message, argv: [] });
  if (!device || device.includes("..") || /[\r\n\0]/.test(device)) return refuse("Refusing to write: device path is empty or unsafe.");
  if (device === input.imagePath) return refuse("Refusing to write: the device is the image file.");
  if (!WHOLE_DISK.test(device)) {
    return refuse(`Refusing to write ${device}. Pass a whole disk such as /dev/sdb or /dev/nvme0n1, not a partition.`);
  }
  if (input.systemDisks.includes(device)) return refuse(`Refusing to write ${device}: it holds the running system.`);
  const busy = input.mounted.find((source) => mountedOn(device, source));
  if (busy) {
    return refuse(`Refusing to write ${device}: ${busy} is mounted.`);
  }
  if (!input.confirm) {
    return refuse(`Refusing to write ${device} without --confirm. ${burnInstructions(input.imagePath, "img", true)}`);
  }
  return { ok: true, message: `Writing ${input.imagePath} to ${device}`, argv };
}

export function mintRemasterArgv(opts: {
  sourceIso: string;
  outIso: string;
  squashfs: string;
  sizeFile: string;
  payloadDir: string;
}): string[] {
  return [
    "xorriso",
    "-indev", opts.sourceIso,
    "-outdev", opts.outIso,
    "-rm", "md5sum.txt", "--",
    "-map", opts.squashfs, "/casper/filesystem.squashfs",
    "-map", opts.sizeFile, "/casper/filesystem.size",
    "-map", opts.payloadDir, "/ia",
    "-boot_image", "any", "replay",
  ];
}

export function usbToolNames(base: UsbBaseId): string[] {
  if (base === "mint-xfce") return ["xorriso", "mksquashfs", "unsquashfs"];
  if (base === "payload") return ["mke2fs"];
  return ["debootstrap", "parted", "mke2fs", "mkfs.vfat", "tar", "mcopy", "mmd", "grub-mkstandalone"];
}

/**
 * Debian packages the host must have for this base. grub-mkstandalone is in
 * grub-common; the x86_64-efi modules it reads are in grub-efi-amd64-bin.
 * grub-pc-bin is the BIOS platform used when the image is assembled.
 */
export function usbHostPackages(base: UsbBaseId): readonly string[] {
  if (base === "mint-xfce") return ["xorriso", "squashfs-tools"];
  if (base === "payload") return ["e2fsprogs"];
  return [
    "debootstrap",
    "parted",
    "e2fsprogs",
    "dosfstools",
    "tar",
    "mtools",
    "grub-common",
    "grub-efi-amd64-bin",
    "grub-pc-bin",
  ];
}

const COMMAND_PACKAGES: Record<string, readonly string[]> = {
  debootstrap: ["debootstrap"],
  parted: ["parted"],
  mke2fs: ["e2fsprogs"],
  "mkfs.vfat": ["dosfstools"],
  tar: ["tar"],
  mcopy: ["mtools"],
  mmd: ["mtools"],
  "grub-mkstandalone": ["grub-common", "grub-efi-amd64-bin"],
  xorriso: ["xorriso"],
  mksquashfs: ["squashfs-tools"],
  unsquashfs: ["squashfs-tools"],
};

/** Checkout that contains `scripts/usb-builder.Dockerfile` and `packages/cli`. */
export function usbRepoDir(): string {
  return path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
}

export interface HostBuildHintInput {
  platform: NodeJS.Platform;
  missing: string[];
  base: UsbBaseId;
  armoryRoot: string;
  repoDir: string;
  /** Set by Git Bash and MSYS. `MSYSTEM=MINGW64` is the usual value. */
  msystem?: string;
}

/**
 * Copy-paste instructions when the host cannot build an image.
 * Commands are one per line, with no backticks.
 * Returns null on Linux when every tool is already installed.
 */
export function hostBuildHint(input: HostBuildHintInput): string | null {
  const windows = input.platform === "win32";
  const mac = input.platform === "darwin";
  if (!windows && !mac && input.missing.length === 0) return null;

  const packages = usbHostPackages(input.base);
  const lines: string[] = [];
  if (input.missing.length === 0) {
    lines.push("ia usb build on this machine runs in Docker.");
  } else {
    lines.push("ia usb build needs Linux tools that are not on this machine.");
    lines.push("");
    for (const name of input.missing) {
      const provided = COMMAND_PACKAGES[name];
      lines.push(provided ? `- ${name} (package ${provided.join(", ")})` : `- ${name}`);
    }
  }
  lines.push("");
  lines.push(`A ${input.base} image needs these Debian packages: ${packages.join(", ")}.`);
  if (input.platform === "linux") lines.push(`sudo apt install ${packages.join(" ")}`);

  if (windows || mac) {
    const repo = forwardSlashes(input.repoDir);
    const armory = forwardSlashes(input.armoryRoot);
    const dockerfile = `${repo}/scripts/usb-builder.Dockerfile`;
    lines.push("");
    lines.push("The image installs this repo on Node 22. It does not use the checkout's node_modules or dist.");
    lines.push("The container is privileged because the disk image is assembled with mounts and grub-install.");
    lines.push(`docker build -t ia-usb -f ${quote(dockerfile)} ${quote(repo)}`);
    lines.push(dockerRun(input, armory));
  }

  if (windows) {
    const armoryWsl = wslPath(input.armoryRoot) ?? forwardSlashes(input.armoryRoot);
    lines.push("");
    lines.push("Clone the repo into the WSL home directory and install it there. A checkout under /mnt keeps Windows node_modules, and those links do not work in WSL. The armory can stay on /mnt.");
    lines.push("wsl");
    lines.push("git clone https://github.com/Catalyst-Forge-LLC/intelligence-armory.git ~/intelligence-armory");
    lines.push("cd ~/intelligence-armory");
    lines.push("corepack enable");
    lines.push("pnpm install");
    lines.push(`sudo apt install ${packages.join(" ")}`);
    lines.push(`pnpm ia usb build --root ${quote(armoryWsl)}`);
  }
  return lines.join("\n");
}

function dockerRun(input: HostBuildHintInput, armory: string): string {
  const gitBash = input.platform === "win32" && Boolean(input.msystem);
  const powershell = input.platform === "win32" && !input.msystem;
  const armoryVol = powershell ? `-v ${quote(`${armory}:/armory`)}` : `-v ${quote(armory)}:/armory`;
  const command = `docker run --privileged --rm ${armoryVol} ia-usb usb build --root /armory`;
  return gitBash ? `MSYS_NO_PATHCONV=1 ${command}` : command;
}

function forwardSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

function quote(value: string): string {
  return `"${forwardSlashes(value).replace(/"/g, "")}"`;
}

function wslPath(value: string): string | null {
  const match = /^([A-Za-z]):\/(.*)$/.exec(forwardSlashes(value));
  if (!match?.[1] || match[2] == null) return null;
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/^\/+/, "")}`;
}

export function recipeBaseId(recipe: UsbRecipe, stubSha256: string): string {
  const pin = recipe.base.pin.sha256 ?? recipe.base.pin.id;
  return createHash("sha256").update(`${recipe.base.id}\n${pin}\n${stubSha256}`).digest("hex").slice(0, 20);
}

export function bashQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
