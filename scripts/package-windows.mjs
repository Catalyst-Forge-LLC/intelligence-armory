#!/usr/bin/env node
/**
 * Builds the Windows download: `release/Intelligence-Armory-Setup-<version>.exe`.
 *
 * Runs on Windows, macOS or Linux. It needs `makensis` (NSIS 3) for the
 * installer. Without it, the app folder is still written, and this says so.
 *
 *   pnpm package:windows
 */
import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import { buildApp, finish, release, repo, run } from "./package-app.mjs";

const app = path.join(release, "windows", "Intelligence Armory");

function findMakensis() {
  const places = ["makensis", "C:\\Program Files (x86)\\NSIS\\makensis.exe", "C:\\Program Files\\NSIS\\makensis.exe"];
  return places.find((place) => spawnSync(place, ["-VERSION"], { stdio: "ignore" }).status === 0) ?? null;
}

const version = await buildApp("win32-x64", app);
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
await finish(setup, app);
