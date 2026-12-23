import { APP_VERSION, isOlder } from "./version.js";

/**
 * Is there a newer version of the app? One request to GitHub, at most once a
 * day, and only while the person leaves it switched on. It asks for the newest
 * version number and sends nothing about the person or the armory. With no
 * connection it says nothing and tries again later.
 */

export const LATEST_URL = "https://api.github.com/repos/Catalyst-Forge-LLC/intelligence-armory/releases/latest";
export const GET_IT_URL = "https://intelligencearmory.com/install";
const EVERY_MS = 24 * 60 * 60_000;

/** Kept with the app's own settings, not in the armory. */
export interface UpdateMemory {
  /** Missing means on. */
  updates?: boolean;
  update_checked?: string;
  update_latest?: string;
  /** The version the person said "Not now" to. */
  update_dismissed?: string;
}

export interface UpdateStatus {
  on: boolean;
  current: string;
  /** A newer version than this one, or null. */
  latest: string | null;
  /** Show the notice. False once the person has said "Not now" to this version. */
  show: boolean;
  url: string;
}

export function updateStatus(memory: UpdateMemory, current = APP_VERSION): UpdateStatus {
  const on = memory.updates !== false;
  const latest = on && memory.update_latest && isOlder(current, memory.update_latest) ? memory.update_latest : null;
  return { on, current, latest, show: latest !== null && memory.update_dismissed !== latest, url: GET_IT_URL };
}

export function checkDue(memory: UpdateMemory, now = Date.now()): boolean {
  if (memory.updates === false) return false;
  const last = Date.parse(memory.update_checked ?? "");
  // A clock that was wrong and has been put right must not stop the checks for years.
  return !Number.isFinite(last) || now - last >= EVERY_MS || last > now;
}

/** The newest version number, or null when it can't be found out just now. */
export async function newestVersion(get: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await get(LATEST_URL, { headers: { accept: "application/vnd.github+json", "user-agent": "Intelligence-Armory" }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const { tag_name: tag } = (await response.json()) as { tag_name?: unknown };
    return typeof tag === "string" ? /^v?(\d{1,4}\.\d{1,4}\.\d{1,4})$/.exec(tag)?.[1] ?? null : null;
  } catch {
    return null;
  }
}
