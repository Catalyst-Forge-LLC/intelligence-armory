#!/usr/bin/env node
/**
 * Builds the Windows download: `release/Intelligence-Armory-Setup-<version>.exe`.
 *
 * The app folder holds its own Node, one bundled program file, and the built
 * pages, so the person installs nothing else. Runs on Windows, macOS or Linux.
 * It needs `makensis` (NSIS 3) for the installer. Without it, the app folder is
 * still written, and this says so.
 *
 *   pnpm package:windows
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const release = path.join(repo, "release");
const cache = path.join(release, "cache");
const app = path.join(release, "windows", "Intelligence Armory");

/** Both come from the npm registry, pinned by the checksum it publishes. */
const PARTS = [
  { name: "node-win-x64", version: "22.24.0", integrity: "sha512-kcGI+31u7rooH/vOQqZI5LE3VgMqc9HtShJFJUS66gOHkkQtA15jDr0ZTKKdRRQh0U8UMFr3pTEhtyLyb855RA==" },
  { name: "sqlite-vec-windows-x64", version: "0.1.9", integrity: "sha512-y3gEIyy/17bq2QFPQOWLE68TYWcRZkBQVA2XLrTPHNTOp55xJi/BBBmOm40tVMDMjtP+Elpk6UBUXdaq+46b0Q==" },
];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repo, stdio: "inherit", shell: process.platform === "win32" && command === "pnpm", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exited ${result.status}`);
}

async function fetchPart({ name, version, integrity }) {
  const file = path.join(cache, `${name}-${version}.tgz`);
  if (!existsSync(file)) {
    const response = await fetch(`https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`);
    if (!response.ok) throw new Error(`${name} ${version}: the registry answered ${response.status}`);
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
  }
  const actual = `sha512-${createHash("sha512").update(await readFile(file)).digest("base64")}`;
  if (actual !== integrity) {
    await rm(file, { force: true });
    throw new Error(`${name} ${version} does not match its published checksum. The download was removed. Try again.`);
  }
  const folder = path.join(cache, `${name}-${version}`);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  run(tar, ["-xzf", file, "-C", folder]);
  return path.join(folder, "package");
}

function findMakensis() {
  const places = ["makensis", "C:\\Program Files (x86)\\NSIS\\makensis.exe", "C:\\Program Files\\NSIS\\makensis.exe"];
  return places.find((place) => spawnSync(place, ["-VERSION"], { stdio: "ignore" }).status === 0) ?? null;
}

async function size(dir) {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) total += (await stat(path.join(entry.parentPath, entry.name))).size;
  }
  return total;
}

const { version } = JSON.parse(await readFile(path.join(repo, "package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("package.json needs a version such as 1.0.0");

run("pnpm", ["build"]);
await rm(path.join(release, "windows"), { recursive: true, force: true });
await mkdir(cache, { recursive: true });
await mkdir(path.join(app, "app", "dist"), { recursive: true });

const [node, vec] = await Promise.all(PARTS.map(fetchPart));
await cp(path.join(node, "bin", "node.exe"), path.join(app, "node.exe"));

// One file. `dist` sits beside `data`, which is where the engine looks for its catalogs.
await build({
  entryPoints: [path.join(repo, "packages", "cli", "dist", "main.js")],
  outfile: path.join(app, "app", "dist", "main.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["sqlite-vec"],
  legalComments: "inline",
  logLevel: "warning",
});
await writeFile(path.join(app, "app", "package.json"), `${JSON.stringify({ name: "intelligence-armory", version, private: true, type: "module" }, null, 2)}\n`);
await cp(path.join(repo, "packages", "core", "data"), path.join(app, "app", "data"), { recursive: true });
const modules = path.join(app, "app", "node_modules");
await cp(path.join(repo, "packages", "core", "node_modules", "sqlite-vec"), path.join(modules, "sqlite-vec"), { recursive: true, dereference: true });
await rm(path.join(modules, "sqlite-vec", "node_modules"), { recursive: true, force: true });
await cp(vec, path.join(modules, "sqlite-vec-windows-x64"), { recursive: true });
await cp(path.join(repo, "apps", "web", "build"), path.join(app, "web"), { recursive: true });
await cp(path.join(repo, "LICENSE"), path.join(app, "LICENSE.txt"));
await cp(path.join(repo, "packaging", "windows", "NODE-LICENSE.txt"), path.join(app, "NODE-LICENSE.txt"));

const makensis = findMakensis();
if (!makensis) {
  console.log(`\nThe app folder is ready: ${app}\nInstall NSIS 3 (https://nsis.sourceforge.io) and run this again to get the installer.`);
  process.exit(0);
}
const icon = path.join(repo, "packaging", "windows", "app.ico");
const nsis = (script, defines) => run(makensis, ["-V2", "-INPUTCHARSET", "UTF8", ...Object.entries({ ICON: icon, VERSION: version, ...defines }).map(([key, value]) => `-D${key}=${value}`), path.join(repo, "packaging", "windows", script)]);
nsis("launcher.nsi", { OUT: path.join(app, "Intelligence Armory.exe") });
const setup = path.join(release, `Intelligence-Armory-Setup-${version}.exe`);
await rm(setup, { force: true });
nsis("installer.nsi", { OUT: setup, APP: app });
const digest = createHash("sha256").update(await readFile(setup)).digest("hex");
await writeFile(`${setup}.sha256`, `${digest}  ${path.basename(setup)}\n`);
console.log(`\n${path.relative(repo, setup)}\n${((await stat(setup)).size / 1e6).toFixed(0)} MB to download, ${((await size(app)) / 1e6).toFixed(0)} MB installed\nsha256 ${digest}`);
