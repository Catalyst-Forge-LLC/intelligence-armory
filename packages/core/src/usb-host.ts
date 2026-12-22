import { spawn, type ChildProcess } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { usbRepoDir, type UsbBaseId } from "./usb.js";
import { missingTools, writeImage } from "./usb-build.js";

export interface UsbReady {
  platform: NodeJS.Platform;
  missing: string[];
  docker: "missing" | "stopped" | "running";
  image: boolean;
  path: "native" | "docker" | "none";
  summary: string;
}

export interface UsbJob {
  status: "running" | "ok" | "failed" | "cancelled";
  log: string;
  error: string | null;
}

let job: UsbJob | null = null;
let child: ChildProcess | null = null;

export function usbJob(): UsbJob | null {
  return job;
}

export function cancelUsbJob(): UsbJob | null {
  if (child && job?.status === "running") {
    child.kill("SIGTERM");
    job = { ...job, status: "cancelled", error: "Build cancelled." };
  }
  return job;
}

async function capture(argv: string[], timeoutMs = 8000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const proc = spawn(argv[0] ?? "false", argv.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const timer = setTimeout(() => proc.kill("SIGTERM"), timeoutMs);
    proc.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
    proc.stderr?.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
    proc.on("error", () => {
      clearTimeout(timer);
      resolve({ code: 127, out });
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, out });
    });
  });
}

/** The image builder is part of the source code, not the installed app. */
export function canBuildStick(): boolean {
  return existsSync(path.join(usbRepoDir(), "scripts", "usb-builder.Dockerfile"));
}

export async function usbReadiness(base: UsbBaseId = "debian-live"): Promise<UsbReady> {
  const missing = await missingTools(base);
  const version = await capture(["docker", "version", "--format", "{{.Server.Version}}"]);
  const client = await capture(["docker", "--version"]);
  const docker: UsbReady["docker"] = version.code === 0 && version.out.trim()
    ? "running"
    : client.code === 0 ? "stopped" : "missing";
  const image = docker === "running" && (await capture(["docker", "image", "inspect", "ia-usb"])).code === 0;
  const native = process.platform === "linux" && missing.length === 0;
  const route: UsbReady["path"] = native ? "native" : docker === "running" ? "docker" : "none";
  const summary = native
    ? "This machine has the Linux tools. Build runs here."
    : docker === "running" && image
      ? "Docker is running and the builder image is ready."
      : docker === "running"
        ? "Docker is running. The first build creates the ia-usb image, then the stick image."
        : docker === "stopped"
          ? "Docker is installed and not running. Start it, then press Build."
          : "Docker is not installed. Install Docker Desktop, start it, then press Build.";
  return { platform: process.platform, missing, docker, image, path: route, summary };
}

function cliEntry(): string {
  return path.join(usbRepoDir(), "packages/cli/dist/main.js");
}

export function startUsbJob(root: string, opts: { update?: boolean; replan?: boolean } = {}): UsbJob {
  if (job?.status === "running") return job;
  job = { status: "running", log: "", error: null };
  void runJob(root, opts);
  return job;
}

async function runJob(root: string, opts: { update?: boolean; replan?: boolean }): Promise<void> {
  const ready = await usbReadiness();
  if (ready.path === "none") {
    job = { status: "failed", log: job?.log ?? "", error: ready.summary };
    return;
  }
  const armory = path.resolve(root);
  if (ready.path === "docker" && !ready.image) {
    append(`Creating the builder image from ${usbRepoDir()}\n`);
    const built = await stream(["docker", "build", "-t", "ia-usb", "-f", "scripts/usb-builder.Dockerfile", "."], usbRepoDir());
    if (built !== 0) {
      finish(false, "The builder image did not finish. Read the log, then press Build again.");
      return;
    }
  }
  const verb = opts.update ? "update" : "build";
  const extra = opts.replan ? ["--replan"] : [];
  const argv = ready.path === "native"
    ? [process.execPath, cliEntry(), "usb", verb, "--root", armory, ...extra]
    : ["docker", "run", "--privileged", "--rm", "-v", `${armory}:/armory`, "ia-usb", "usb", verb, "--root", "/armory", ...extra];
  append(opts.update ? "Updating the existing image.\n" : "Running the build.\n");
  const code = await stream(argv, ready.path === "native" ? usbRepoDir() : undefined);
  if (code === null) return;
  finish(code === 0, code === 0 ? null : `The build stopped with exit code ${code}.`);
}

function finish(ok: boolean, error: string | null): void {
  if (!job || job.status === "cancelled") return;
  job = { status: ok ? "ok" : "failed", log: job.log, error };
}

function append(text: string): void {
  if (!job) return;
  job = { ...job, log: (job.log + text).slice(-200_000) };
}

function stream(argv: string[], cwd?: string): Promise<number | null> {
  return new Promise((resolve) => {
    const proc = spawn(argv[0] ?? "false", argv.slice(1), { cwd, stdio: ["ignore", "pipe", "pipe"] });
    child = proc;
    const take = (chunk: Buffer) => append(chunk.toString("utf8"));
    proc.stdout?.on("data", take);
    proc.stderr?.on("data", take);
    proc.on("error", (error) => {
      append(`${error.message}\n`);
      child = null;
      resolve(1);
    });
    proc.on("close", (code) => {
      child = null;
      if (job?.status === "cancelled") {
        resolve(null);
        return;
      }
      resolve(code ?? 1);
    });
  });
}

export interface RemovableDrive {
  device: string;
  name: string;
  bytes: number;
  model: string;
}

export async function listRemovableDrives(): Promise<RemovableDrive[]> {
  if (process.platform !== "linux") return [];
  let names: string[] = [];
  try {
    names = await readdir("/sys/block");
  } catch {
    return [];
  }
  const drives: RemovableDrive[] = [];
  for (const name of names) {
    if (!/^(sd[a-z]|mmcblk\d+|nvme\d+n\d+)$/.test(name)) continue;
    const dir = path.join("/sys/block", name);
    const removable = (await readText(path.join(dir, "removable"))) === "1";
    if (!removable) continue;
    const sectors = Number(await readText(path.join(dir, "size")));
    drives.push({
      device: `/dev/${name}`,
      name,
      bytes: Number.isFinite(sectors) ? sectors * 512 : 0,
      model: await readText(path.join(dir, "device", "model")),
    });
  }
  return drives;
}

async function readText(file: string): Promise<string> {
  try {
    return (await readFile(file, "utf8")).trim();
  } catch {
    return "";
  }
}

export async function confirmUsbWrite(root: string, device: string, typed: string): Promise<{ ok: boolean; message: string }> {
  const drives = await listRemovableDrives();
  if (!drives.some((drive) => drive.device === device)) {
    return { ok: false, message: "That device is not a removable drive. Use Etcher or Rufus in DD mode." };
  }
  const phrase = `WRITE ${device}`;
  if (typed !== phrase) return { ok: false, message: `Type ${phrase} to write the image.` };
  return writeImage({ root, device, confirm: true });
}
