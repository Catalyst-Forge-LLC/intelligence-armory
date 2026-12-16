import { spawn } from "node:child_process";
import os from "node:os";
import type { PresetId } from "./types.js";
import { formatBytes } from "./units.js";

/** Decimal gigabytes, matching the catalog and the preset names. */
const PRESET_FLOORS: ReadonlyArray<{ preset: PresetId; bytes: number }> = [
  { preset: "128gb", bytes: 128_000_000_000 },
  { preset: "64gb", bytes: 64_000_000_000 },
  { preset: "24gb", bytes: 24_000_000_000 },
  { preset: "12gb", bytes: 12_000_000_000 },
];

export interface GpuMemory {
  name: string;
  vram_bytes: number;
}

export interface HardwareReport {
  os: string;
  arch: string;
  cpu_count: number;
  ram_bytes: number;
  gpus: GpuMemory[];
  /** Bytes used to pick the preset: dedicated GPU memory, or RAM when no discrete GPU was reported. */
  memory_bytes: number;
  memory_source: "vram" | "ram";
  preset: PresetId;
  /** True when memory is under the 12 GB preset. 12gb is still the smallest plan. */
  below_smallest: boolean;
  why: string;
}

export interface HardwareProbe {
  platform: string;
  arch: string;
  cpuCount: number;
  ramBytes: number;
  gpus?: Array<{ name: string; vramBytes: number }>;
}

/** Largest preset whose floor is at or under `bytes`. Under 12 GB, the preset is still `12gb`. */
export function presetForMemory(bytes: number): { preset: PresetId; below_smallest: boolean } {
  for (const step of PRESET_FLOORS) {
    if (bytes >= step.bytes) return { preset: step.preset, below_smallest: false };
  }
  return { preset: "12gb", below_smallest: true };
}

/**
 * Pick a preset from installed RAM, or from dedicated GPU memory when a GPU
 * reports a size that is not the same memory as RAM (a discrete card).
 */
export function hardwareFromProbe(probe: HardwareProbe): HardwareReport {
  const gpus = (probe.gpus ?? [])
    .filter((gpu) => Number.isFinite(gpu.vramBytes) && gpu.vramBytes > 0)
    .map((gpu) => ({ name: gpu.name, vram_bytes: Math.round(gpu.vramBytes) }));
  const maxVram = gpus.reduce((max, gpu) => Math.max(max, gpu.vram_bytes), 0);
  const ram = Math.max(0, Math.round(probe.ramBytes));
  const closeToRam = ram > 0 && maxVram > 0 && Math.abs(maxVram - ram) / ram < 0.15;
  const useVram = maxVram > 0 && !closeToRam;
  const memory = useVram ? maxVram : ram;
  const choice = presetForMemory(memory);
  const amount = formatBytes(memory);
  let why: string;
  if (choice.below_smallest) {
    why = useVram
      ? `Largest GPU has ${amount}, under 12 GB. The smallest preset is 12gb.`
      : `Installed RAM is ${amount}, under 12 GB. The smallest preset is 12gb.`;
  } else if (useVram) {
    why = `Largest GPU has ${amount} of memory, so the preset is ${choice.preset}.`;
  } else if (maxVram > 0 && closeToRam) {
    why = `GPU memory matches installed RAM (${amount}), so the preset is ${choice.preset}.`;
  } else {
    why = `Installed RAM is ${amount}, so the preset is ${choice.preset}.`;
  }
  return {
    os: probe.platform,
    arch: probe.arch,
    cpu_count: Math.max(1, probe.cpuCount || 1),
    ram_bytes: ram,
    gpus,
    memory_bytes: memory,
    memory_source: useVram ? "vram" : "ram",
    preset: choice.preset,
    below_smallest: choice.below_smallest,
    why,
  };
}

/** RAM, CPU, and an NVIDIA GPU list when `nvidia-smi` answers. A missing GPU tool is an empty list. */
export async function probeHardware(): Promise<HardwareReport> {
  return hardwareFromProbe({
    platform: process.platform,
    arch: process.arch,
    cpuCount: os.cpus().length,
    ramBytes: os.totalmem(),
    gpus: await nvidiaGpus(),
  });
}

async function nvidiaGpus(): Promise<Array<{ name: string; vramBytes: number }>> {
  const text = await runNvidiaSmi();
  if (!text) return [];
  const gpus: Array<{ name: string; vramBytes: number }> = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const comma = trimmed.lastIndexOf(",");
    if (comma <= 0) continue;
    const name = trimmed.slice(0, comma).trim();
    const mib = Number(trimmed.slice(comma + 1).trim());
    if (!name || !Number.isFinite(mib) || mib <= 0) continue;
    gpus.push({ name, vramBytes: Math.round(mib * 1024 * 1024) });
  }
  return gpus;
}

function runNvidiaSmi(): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      child = spawn("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], {
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      finish(null);
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(null);
    }, 2000);
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.on("error", () => {
      clearTimeout(timer);
      finish(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish(code === 0 ? out : null);
    });
  });
}
