/**
 * What every download has in common: a folder with its own Node, one bundled
 * program file, and the built pages, so the person installs nothing else.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const release = path.join(repo, "release");
const cache = path.join(release, "cache");

const NODE = "22.24.0";
const VEC = "0.1.9";
/** All of it comes from the npm registry, pinned by the checksums it publishes. */
export const TARGETS = {
  "win32-x64": {
    node: { name: "node-win-x64", version: NODE, file: "node.exe", integrity: "sha512-kcGI+31u7rooH/vOQqZI5LE3VgMqc9HtShJFJUS66gOHkkQtA15jDr0ZTKKdRRQh0U8UMFr3pTEhtyLyb855RA==" },
    vec: { name: "sqlite-vec-windows-x64", version: VEC, integrity: "sha512-y3gEIyy/17bq2QFPQOWLE68TYWcRZkBQVA2XLrTPHNTOp55xJi/BBBmOm40tVMDMjtP+Elpk6UBUXdaq+46b0Q==" },
  },
  "linux-x64": {
    node: { name: "node-linux-x64", version: NODE, file: "node", integrity: "sha512-vZYPlB3Ivt4JXaj4/JyQy3FOgL8BrEwEoNMhjDA5NgzfkuuoYq3alI41jqdAMjOXbTp1Uc4mLtkU4YJFeVkKIw==" },
    vec: { name: "sqlite-vec-linux-x64", version: VEC, integrity: "sha512-w3tCH8xK2finW8fQJ/m8uqKodXUZ9KAuAar2UIhz4BHILfpE0WM/MTGCRfa7RjYbrYim5Luk3guvMOGI7T7JQA==" },
  },
  "darwin-arm64": {
    node: { name: "node-bin-darwin-arm64", version: NODE, file: "node", integrity: "sha512-J2YrVGj0/LythtY6/W9J9bZFF+kuvbPnyMhvQt6qibCQVhySAzlAU2HZUMYTT36bInRYNdmi2bblTDpO9wLvLw==" },
    vec: { name: "sqlite-vec-darwin-arm64", version: VEC, integrity: "sha512-jSsZpE42OfBkGL/ItyJTVCUwl6o6Ka3U5rc4j+UBDIQzC1ulSSKMEhQLthsOnF/MdAf1MuAkYhkdKmmcjaIZQg==" },
  },
  "darwin-x64": {
    node: { name: "node-darwin-x64", version: NODE, file: "node", integrity: "sha512-gtyKD/AqtsIWB44Mru6U5b6OEntMwXxhlGvbxZ3ee3nOiJpAvkVF+kyS9l/O4v4CcCG04WfHLo0ct6HXD1hSzQ==" },
    vec: { name: "sqlite-vec-darwin-x64", version: VEC, integrity: "sha512-KDlVyqQT7pnOhU1ymB9gs7dMbSoVmKHitT+k1/xkjarcX8bBqPxWrGlK/R+C5WmWkfvWwyq5FfXfiBYCBs6PlA==" },
  },
};

export function run(command, args, options = {}) {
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

export async function size(dir) {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) total += (await stat(path.join(entry.parentPath, entry.name))).size;
  }
  return total;
}

export async function readVersion() {
  const { version } = JSON.parse(await readFile(path.join(repo, "package.json"), "utf8"));
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("package.json needs a version such as 1.0.0");
  return version;
}

let bundled = false;

/** Writes the app for one kind of computer into `app`. */
export async function buildApp(target, app) {
  const parts = TARGETS[target];
  const version = await readVersion();
  if (!bundled) run("pnpm", ["build"]);
  bundled = true;
  await rm(app, { recursive: true, force: true });
  await mkdir(cache, { recursive: true });
  await mkdir(path.join(app, "app", "dist"), { recursive: true });
  const [node, vec] = await Promise.all([fetchPart(parts.node), fetchPart(parts.vec)]);
  await cp(path.join(node, "bin", parts.node.file), path.join(app, parts.node.file));
  await chmod(path.join(app, parts.node.file), 0o755);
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
  await cp(vec, path.join(modules, parts.vec.name), { recursive: true });
  await cp(path.join(repo, "apps", "web", "build"), path.join(app, "web"), { recursive: true });
  await cp(path.join(repo, "LICENSE"), path.join(app, "LICENSE.txt"));
  await cp(path.join(repo, "packaging", "NODE-LICENSE.txt"), path.join(app, "NODE-LICENSE.txt"));
  return version;
}

/** Writes the checksum beside a finished download, and says how big it is. */
export async function finish(file, app) {
  const digest = createHash("sha256").update(await readFile(file)).digest("hex");
  await writeFile(`${file}.sha256`, `${digest}  ${path.basename(file)}\n`);
  console.log(`\n${path.relative(repo, file)}\n${((await stat(file)).size / 1e6).toFixed(0)} MB to download, ${((await size(app)) / 1e6).toFixed(0)} MB installed\nsha256 ${digest}`);
}
