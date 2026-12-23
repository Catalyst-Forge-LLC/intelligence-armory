import { api } from "$lib/api";

/** What the installed app knows about newer versions of itself. Null when it was started from the source code. */
export interface Release { on: boolean; current: string; latest: string | null; show: boolean; url: string }

export const release = $state<{ now: Release | null }>({ now: null });

/** Reads it, or changes it first. */
export async function refreshRelease(change?: { on?: boolean; dismiss?: string }): Promise<void> {
  const body = await api<{ update: Release | null }>("/api/app/update", change ? { method: "POST", body: JSON.stringify(change) } : undefined).catch(() => null);
  if (body) release.now = body.update;
}
