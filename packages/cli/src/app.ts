import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { access, mkdir, open, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { APP_VERSION, armoryFolder, checkDue, isOlder, isQueueRunning, newestVersion, openOrInit, prepareKitTools, stopRuns, thisComputer, updateStatus, type UpdateMemory, type UpdateStatus } from "@ia/core";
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

interface Settings extends UpdateMemory {
  root?: string;
}

export function settingsFile(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, home = os.homedir()): string {
  if (env.IA_SETTINGS) return env.IA_SETTINGS;
  const base = platform === "win32"
    ? (env.APPDATA ?? path.join(home, "AppData", "Roaming"))
    : platform === "darwin" ? path.join(home, "Library", "Application Support") : (env.XDG_CONFIG_HOME ?? path.join(home, ".config"));
  return path.join(base, "Intelligence Armory", "settings.json");
}

export async function readSettings(file: string): Promise<Settings> {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as Settings;
    const text = (key: "root" | "update_checked" | "update_latest" | "update_dismissed") => (typeof value[key] === "string" ? { [key]: value[key] } : {});
    return { ...text("root"), ...text("update_checked"), ...text("update_latest"), ...text("update_dismissed"), ...(typeof value.updates === "boolean" ? { updates: value.updates } : {}) };
  } catch {
    return {};
  }
}

let saving: Promise<unknown> = Promise.resolve();

/** Changes these settings and leaves the others as they are. One at a time, so two changes can't undo each other. */
export function saveSettings(file: string, change: Settings): Promise<void> {
  const next = saving.catch(() => undefined).then(async () => {
    const settings = { ...await readSettings(file), ...change };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  });
  saving = next;
  return next;
}

export interface Updates {
  status: () => Promise<UpdateStatus>;
  set: (change: { on?: boolean; dismiss?: string }) => Promise<UpdateStatus>;
}

/** Looks for a newer version when one is due, and remembers what it found. */
export function updateWatch(file: string, newest: () => Promise<string | null> = newestVersion): Updates & { check: () => Promise<void> } {
  let looking: Promise<void> | null = null;
  const check = (): Promise<void> => {
    looking ??= (async () => {
      if (!checkDue(await readSettings(file))) return;
      const latest = await newest();
      // No answer usually means no connection. Try again next time.
      if (latest) await saveSettings(file, { update_checked: new Date().toISOString(), update_latest: latest });
    })().catch(() => undefined).finally(() => { looking = null; });
    return looking;
  };
  const status = async () => updateStatus(await readSettings(file));
  return {
    check,
    status: async () => {
      await looking;
      return status();
    },
    set: async ({ on, dismiss }) => {
      await saveSettings(file, { ...(on === undefined ? {} : { updates: on }), ...(dismiss === undefined ? {} : { update_dismissed: dismiss }) });
      if (on) await check();
      return status();
    },
  };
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

async function alreadyOpen(url: string): Promise<{ state: "ours" | "other" | "free"; version: string }> {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await response.json().catch(() => ({}))) as { name?: string; version?: string };
    return { state: body.name === "Intelligence Armory" ? "ours" : "other", version: body.version ?? "" };
  } catch (error) {
    return { state: /timeout/i.test(String(error)) ? "other" : "free", version: "" };
  }
}

/** After an update the old version may still be running. Ask it to close, unless it is downloading. */
async function takeOver(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/api/app/quit`, { method: "POST", signal: AbortSignal.timeout(3000) });
    if (!response.ok) return false;
  } catch {
    return false;
  }
  for (let tries = 0; tries < 50; tries += 1) {
    if ((await alreadyOpen(url)).state === "free") return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

/**
 * Starts the app again on its own and lets this process end. A Mac thinks the
 * app is still open for as long as the process it started lives, and would
 * ignore the next double-click.
 */
async function detach(flags: Record<string, string | boolean>): Promise<void> {
  const root = flagString(flags, "root");
  const port = flagString(flags, "port");
  const args = ["app", ...(root ? ["--root", path.resolve(root)] : []), ...(port ? ["--port", port] : []), ...(flags["no-window"] === true ? ["--no-window"] : [])];
  const file = path.join(path.dirname(settingsFile()), "app.log");
  await mkdir(path.dirname(file), { recursive: true });
  // Only the last run, so it never grows.
  const log = await open(file, "w");
  // From the home folder, so a disk image or a drive can still be ejected.
  const child = spawn(process.execPath, [process.argv[1] ?? "", ...args], { detached: true, cwd: os.homedir(), stdio: ["ignore", log.fd, log.fd] });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  child.unref();
  await log.close();
}

const LINUX_BROWSERS = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable", "brave-browser", "brave", "vivaldi", "vivaldi-stable"];
const FLATPAK_BROWSERS = ["com.google.Chrome", "org.chromium.Chromium", "com.microsoft.Edge", "com.brave.Browser", "com.vivaldi.Vivaldi"];
const MAC_BROWSERS = ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser", "Vivaldi"];

/**
 * Ways to show the app, best first. These browsers can show one page in a plain
 * window with no address bar. The last way is whatever browser the person uses.
 */
export function windowCommands(url: string, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir(), found: (file: string) => boolean = existsSync): Array<[string, string[]]> {
  const look = [`--app=${url}`, "--window-size=1440,960"];
  if (platform === "win32") return [["cmd", ["/d", "/s", "/c", `start "" msedge ${look.join(" ")} || start "" ${url}`]]];
  if (platform === "darwin") {
    const app = MAC_BROWSERS.flatMap((name) => ["/Applications", path.posix.join(home, "Applications")].map((dir) => path.posix.join(dir, `${name}.app`))).find(found);
    // Without -n, a browser that is already open ignores the address.
    return [...(app ? [["open", ["-na", app, "--args", ...look]] as [string, string[]]] : []), ["open", [url]]];
  }
  const dirs = (env.PATH ?? "").split(":").filter((dir) => dir.startsWith("/"));
  const flatpaks = ["/var/lib/flatpak/exports/bin", path.posix.join(home, ".local/share/flatpak/exports/bin")];
  const app = [
    ...LINUX_BROWSERS.flatMap((name) => dirs.map((dir) => path.posix.join(dir, name))),
    ...FLATPAK_BROWSERS.flatMap((name) => flatpaks.map((dir) => path.posix.join(dir, name))),
  ].find(found);
  return [...(app ? [[app, look] as [string, string[]]] : []), ["xdg-open", [url]]];
}

/** Tries each way in turn. A browser that fails to start says so within a few seconds. */
async function openWindow(url: string): Promise<void> {
  for (const [command, args] of windowCommands(url)) {
    const worked = await new Promise<boolean>((resolve) => {
      const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true, windowsVerbatimArguments: true });
      const timer = setTimeout(() => resolve(true), 5000);
      const done = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
      };
      child.once("error", () => done(false));
      child.once("exit", (code) => done(code === 0));
      child.unref();
    });
    if (worked) return;
  }
  process.stderr.write(`Open ${url} in a browser.\n`);
}

export async function runApp(flags: Record<string, string | boolean>): Promise<void> {
  if (flags.detach === true) {
    await detach(flags);
    return;
  }
  const file = settingsFile();
  const home = appHome();
  // Lets "Take it" bring the app along.
  if (home) process.env.IA_APP_DIR ??= home;
  const show = flags["no-window"] === true ? async () => undefined : openWindow;
  let port = Number(flagString(flags, "port") ?? 7788);
  for (let tries = 0; ; tries += 1) {
    const { state, version } = await alreadyOpen(`http://127.0.0.1:${port}`);
    if (state === "ours" && isOlder(version, APP_VERSION) && await takeOver(`http://127.0.0.1:${port}`)) break;
    if (state === "ours") {
      await show(`http://127.0.0.1:${port}/`);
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
  // A copy run from the source code is updated with git, and has no use for this.
  const updates = home ? updateWatch(file) : undefined;
  const opts = {
    root: picked.root,
    config,
    host: "127.0.0.1",
    port,
    dist,
    onRequest: watch.seen,
    updates,
    onQuit: () => {
      if (isQueueRunning(current)) return false;
      // After the reply has gone.
      setTimeout(() => void close(), 100);
      return true;
    },
    onMove: (root: string) => {
      current = root;
      return saveSettings(file, { root });
    },
  };
  let current = picked.root;
  const server = await startServer(opts);
  // Finish anything a closed window left half done.
  void prepareKitTools(current).catch(() => undefined);
  void updates?.check();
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
    else void updates?.check();
  }, TICK_MS);
  process.stderr.write(`Intelligence Armory is open at ${server.url}\n`);
  void show(`${server.url}/${picked.unplugged ? `?unplugged=${encodeURIComponent(picked.unplugged)}` : ""}`);
}
