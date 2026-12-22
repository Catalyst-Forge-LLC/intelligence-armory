import { spawn } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { armoryFolder, isQueueRunning, openOrInit, prepareKitTools, stopRuns, thisComputer } from "@ia/core";
import { flagString } from "./args.js";
import { appHome, startServer, webDist } from "./serve.js";

/**
 * `ia app`: what the desktop shortcut runs. It opens the armory used last (or
 * makes one), serves it on this computer only, and opens a window. When the
 * window has been closed for a while and nothing is downloading, it stops the
 * model and the library reader and exits.
 */

const IDLE_MS = 10 * 60_000;
const TICK_MS = 30_000;

interface Settings {
  root?: string;
}

export function settingsFile(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, home = os.homedir()): string {
  if (env.IA_SETTINGS) return env.IA_SETTINGS;
  const base = platform === "win32"
    ? (env.APPDATA ?? path.join(home, "AppData", "Roaming"))
    : platform === "darwin" ? path.join(home, "Library", "Application Support") : (env.XDG_CONFIG_HOME ?? path.join(home, ".config"));
  return path.join(base, "Intelligence Armory", "settings.json");
}

async function readSettings(file: string): Promise<Settings> {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as Settings;
    return typeof value.root === "string" ? { root: value.root } : {};
  } catch {
    return {};
  }
}

async function saveSettings(file: string, settings: Settings): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

/** The armory to open. A saved one on an unplugged drive is reported, not recreated. */
export async function chooseRoot(saved: string | undefined, home = os.homedir()): Promise<{ root: string; unplugged: string | null }> {
  const fallback = armoryFolder({ path: home, system: true }, home);
  if (!saved || path.resolve(saved) === path.resolve(fallback)) return { root: fallback, unplugged: null };
  if (await exists(path.join(saved, "armory.json"))) return { root: saved, unplugged: null };
  return { root: fallback, unplugged: saved };
}

/** Tells a closed window from a computer that was asleep. */
export function idleWatch(opts: { idleMs: number; now?: () => number }): { seen: () => void; tick: () => boolean } {
  const now = opts.now ?? Date.now;
  let last = now();
  let ticked = last;
  return {
    seen: () => { last = now(); },
    tick: () => {
      const at = now();
      // Timers stop while a laptop sleeps. The page gets a fresh chance to say it is still open.
      if (at - ticked > opts.idleMs / 2) last = at;
      ticked = at;
      return at - last > opts.idleMs;
    },
  };
}

async function alreadyOpen(url: string): Promise<"ours" | "other" | "free"> {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await response.json().catch(() => ({}))) as { name?: string };
    return body.name === "Intelligence Armory" ? "ours" : "other";
  } catch (error) {
    return /timeout/i.test(String(error)) ? "other" : "free";
  }
}

function openWindow(url: string): void {
  // Edge is part of Windows, and --app gives a plain window with no address bar.
  const [command, args] = process.platform === "win32"
    ? ["cmd", ["/d", "/s", "/c", `start "" msedge --app=${url} --window-size=1440,960 || start "" ${url}`]] as const
    : process.platform === "darwin" ? ["open", [url]] as const : ["xdg-open", [url]] as const;
  const child = spawn(command, [...args], { stdio: "ignore", detached: true, windowsHide: true, windowsVerbatimArguments: true });
  child.once("error", () => process.stderr.write(`Open ${url} in a browser.\n`));
  child.unref();
}

export async function runApp(flags: Record<string, string | boolean>): Promise<void> {
  const file = settingsFile();
  const home = appHome();
  // Lets "Take it" bring the app along.
  if (home) process.env.IA_APP_DIR ??= home;
  const show = flags["no-window"] === true ? () => undefined : openWindow;
  let port = Number(flagString(flags, "port") ?? 7788);
  for (let tries = 0; ; tries += 1) {
    const state = await alreadyOpen(`http://127.0.0.1:${port}`);
    if (state === "ours") {
      show(`http://127.0.0.1:${port}/`);
      return;
    }
    if (state === "free") break;
    if (tries > 20) throw new Error("No free port to open the app on.");
    port += 1;
  }
  const asked = flagString(flags, "root");
  const picked = asked ? { root: path.resolve(asked), unplugged: null } : await chooseRoot((await readSettings(file)).root);
  const { config } = await openOrInit(picked.root, { hardware: await thisComputer() });
  const dist = webDist();
  if (!dist || !(await exists(path.join(dist, "index.html")))) throw new Error("The app’s pages are missing. Install it again.");
  const watch = idleWatch({ idleMs: IDLE_MS });
  const opts = {
    root: picked.root,
    config,
    host: "127.0.0.1",
    port,
    dist,
    onRequest: watch.seen,
    onMove: (root: string) => {
      current = root;
      return saveSettings(file, { root });
    },
  };
  let current = picked.root;
  const server = await startServer(opts);
  // Finish anything a closed window left half done.
  void prepareKitTools(current).catch(() => undefined);
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await stopRuns(current).catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void close());
  process.on("SIGTERM", () => void close());
  setInterval(() => {
    if (watch.tick() && !isQueueRunning(current)) void close();
  }, TICK_MS);
  process.stderr.write(`Intelligence Armory is open at ${server.url}\n`);
  show(`${server.url}/${picked.unplugged ? `?unplugged=${encodeURIComponent(picked.unplugged)}` : ""}`);
}
