#!/usr/bin/env node
/**
 * Builds a Mac download: `release/Intelligence-Armory-<version>-mac-<chip>.dmg`.
 *
 *   pnpm package:mac              for the chip in this Mac
 *   pnpm package:mac x64          for an Intel Mac
 *
 * The disk image needs a Mac. Anywhere else this writes the app folder and
 * stops there, which is enough to check its layout.
 *
 * With no certificate the app gets a local signature, and macOS asks people to
 * approve it in System Settings. With an Apple Developer account, set
 * MAC_SIGN_IDENTITY ("Developer ID Application: …") and MAC_NOTARY_PROFILE (a
 * profile saved with `xcrun notarytool store-credentials`).
 */
import { chmod, cp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildApp, finish, release, repo, run } from "./package-app.mjs";

const arch = process.argv[2] ?? (process.arch === "x64" ? "x64" : "arm64");
if (arch !== "arm64" && arch !== "x64") throw new Error("Choose arm64 or x64.");
const chip = arch === "arm64" ? "apple" : "intel";
const from = path.join(repo, "packaging", "mac");
const stage = path.join(release, `mac-${arch}`);
const bundle = path.join(stage, "Intelligence Armory.app");
const contents = path.join(bundle, "Contents");
const resources = path.join(contents, "Resources");
await rm(stage, { recursive: true, force: true });
const version = await buildApp(`darwin-${arch}`, resources);
await cp(path.join(from, "app.icns"), path.join(resources, "app.icns"));
await writeFile(path.join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.intelligencearmory.app</string>
  <key>CFBundleName</key><string>Intelligence Armory</string>
  <key>CFBundleDisplayName</key><string>Intelligence Armory</string>
  <key>CFBundleExecutable</key><string>IntelligenceArmory</string>
  <key>CFBundleIconFile</key><string>app</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHumanReadableCopyright</key><string>Catalyst Forge LLC</string>
</dict>
</plist>
`);
await mkdir(path.join(contents, "MacOS"), { recursive: true });
const launcher = path.join(contents, "MacOS", "IntelligenceArmory");

if (process.platform !== "darwin") {
  await cp(path.join(from, "launcher.sh"), launcher);
  await chmod(launcher, 0o755);
  console.log(`\nThe app folder is ready: ${bundle}\nRun this on a Mac to get the disk image.`);
  process.exit(0);
}

run("clang", ["-Os", "-Wall", "-Werror", "-arch", arch === "x64" ? "x86_64" : "arm64", "-mmacosx-version-min=11.0", "-o", launcher, path.join(from, "launcher.c")]);
const identity = process.env.MAC_SIGN_IDENTITY || "-";
const strict = identity === "-" ? [] : ["--options", "runtime", "--timestamp"];
const vec = path.join(resources, "app", "node_modules", `sqlite-vec-darwin-${arch}`, "vec0.dylib");
// Node keeps the signature its own project gave it.
for (const item of [vec, bundle]) run("codesign", ["--force", ...strict, "--sign", identity, item]);
run("codesign", ["--verify", "--strict", bundle]);

const disk = path.join(stage, "disk");
await mkdir(disk);
run("ditto", [bundle, path.join(disk, "Intelligence Armory.app")]);
await symlink("/Applications", path.join(disk, "Applications"));
if (identity === "-") await cp(path.join(from, "Read me first.txt"), path.join(disk, "Read me first.txt"));
const dmg = path.join(release, `Intelligence-Armory-${version}-mac-${chip}.dmg`);
await rm(dmg, { force: true });
run("hdiutil", ["create", "-volname", "Intelligence Armory", "-srcfolder", disk, "-format", "UDZO", "-ov", dmg]);
if (identity !== "-") {
  run("codesign", ["--sign", identity, "--timestamp", dmg]);
  if (process.env.MAC_NOTARY_PROFILE) {
    run("xcrun", ["notarytool", "submit", dmg, "--keychain-profile", process.env.MAC_NOTARY_PROFILE, "--wait"]);
    run("xcrun", ["stapler", "staple", dmg]);
  }
}
await finish(dmg, bundle);
