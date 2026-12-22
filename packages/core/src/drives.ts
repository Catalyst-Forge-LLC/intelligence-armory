import { readdir, stat, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface Drive {
  path: string;
  name: string;
  free_bytes: number;
  total_bytes: number;
  /** The drive this computer starts from. */
  system: boolean;
}

async function measure(dir: string, name: string, system: boolean): Promise<Drive | null> {
  try {
    const stats = await statfs(dir);
    const block = Number(stats.bsize);
    const total = Number(stats.blocks) * block;
    if (total <= 0) return null;
    return { path: dir, name, free_bytes: Number(stats.bavail) * block, total_bytes: total, system };
  } catch {
    return null;
  }
}

async function children(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

async function device(dir: string): Promise<number | null> {
  try {
    return (await stat(dir)).dev;
  } catch {
    return null;
  }
}

/** Drives a person would recognise: this computer, and whatever is plugged in. */
export async function listDrives(platform: string = process.platform, home = os.homedir()): Promise<Drive[]> {
  if (platform === "win32") {
    const systemLetter = (process.env.SystemDrive ?? "C:").slice(0, 1).toUpperCase();
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
    const rows = await Promise.all(letters.map((letter) =>
      measure(`${letter}:\\`, letter === systemLetter ? `This computer (${letter}:)` : `Drive ${letter}:`, letter === systemLetter)));
    return rows.filter((row): row is Drive => row !== null);
  }
  const homeDevice = await device(home);
  const own = await measure(home, "This computer", true);
  const roots = platform === "darwin"
    ? await children("/Volumes")
    : [...(await children(`/media/${os.userInfo().username}`)), ...(await children(`/run/media/${os.userInfo().username}`)), ...(await children("/mnt"))];
  const rows = await Promise.all(roots.map(async (dir) => {
    // An empty mount folder sits on the main disk. So does macOS's link to the startup volume.
    const id = await device(dir);
    return id === null || id === homeDevice ? null : measure(dir, path.basename(dir), false);
  }));
  return [own, ...rows].filter((row): row is Drive => row !== null);
}

/** Where an armory goes on a chosen drive. */
export function armoryFolder(drive: Pick<Drive, "path" | "system">, home = os.homedir()): string {
  return path.join(drive.system ? home : drive.path, "IntelligenceArmory");
}
