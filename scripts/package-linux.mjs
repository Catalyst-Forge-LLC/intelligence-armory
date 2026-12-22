#!/usr/bin/env node
/**
 * Builds the Linux downloads: a .deb for Ubuntu, Debian and Mint, and a .tar.gz
 * for everything else. Runs on Linux, and needs `dpkg-deb`, which those systems
 * and GitHub's runners have.
 *
 *   pnpm package:linux
 */
import { chmod, cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildApp, finish, release, repo, run, size } from "./package-app.mjs";

const from = path.join(repo, "packaging", "linux");
const app = path.join(release, "linux", "intelligence-armory");
const version = await buildApp("linux-x64", app);
await cp(path.join(repo, "site", "static", "icon-512.png"), path.join(app, "icon.png"));
for (const name of ["intelligence-armory", "install.sh"]) {
  await cp(path.join(from, name), path.join(app, name));
  await chmod(path.join(app, name), 0o755);
}
await cp(path.join(from, "intelligence-armory.desktop"), path.join(app, "intelligence-armory.desktop"));
await cp(path.join(from, "README.txt"), path.join(app, "README.txt"));

// Files in the packages belong to root, whoever builds them.
const owned = ["--owner=0", "--group=0", "--numeric-owner", "--sort=name"];
const tar = path.join(release, `Intelligence-Armory-${version}-linux-x64.tar.gz`);
await rm(tar, { force: true });
run("tar", [...owned, "-czf", tar, "-C", path.dirname(app), path.basename(app)]);
await finish(tar, app);

const root = path.join(release, "linux", "deb");
await rm(root, { recursive: true, force: true });
const place = async (...parts) => {
  const file = path.join(root, ...parts);
  await mkdir(path.dirname(file), { recursive: true });
  return file;
};
await cp(app, await place("opt", "intelligence-armory"), { recursive: true });
for (const extra of ["install.sh", "README.txt", "intelligence-armory.desktop"]) await rm(path.join(root, "opt", "intelligence-armory", extra));
await cp(path.join(from, "intelligence-armory.desktop"), await place("usr", "share", "applications", "intelligence-armory.desktop"));
await cp(path.join(repo, "site", "static", "icon-512.png"), await place("usr", "share", "icons", "hicolor", "512x512", "apps", "intelligence-armory.png"));
await cp(path.join(repo, "LICENSE"), await place("usr", "share", "doc", "intelligence-armory", "copyright"));
await symlink("/opt/intelligence-armory/intelligence-armory", await place("usr", "bin", "intelligence-armory"));
const control = (await readFile(path.join(from, "control"), "utf8")).replace("@VERSION@", version).replace("@SIZE@", String(Math.ceil((await size(app)) / 1024)));
await writeFile(await place("DEBIAN", "control"), control);
await cp(path.join(from, "prerm"), await place("DEBIAN", "prerm"));
await chmod(path.join(root, "DEBIAN", "prerm"), 0o755);
run("chmod", ["-R", "u=rwX,go=rX", root]);
const deb = path.join(release, `Intelligence-Armory-${version}-linux-x64.deb`);
await rm(deb, { force: true });
run("dpkg-deb", ["--root-owner-group", "-Zxz", "--build", root, deb]);
await finish(deb, app);
