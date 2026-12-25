/**
 * Builds the site for visitors, whatever the terminal is set to.
 *
 * A terminal with NODE_ENV=development makes Vite build Svelte's development
 * code. The pages look fine on disk, then show a 500 in the browser.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("..", import.meta.url));
const filepress = path.join(site, "node_modules", "getfilepress", "scripts", "filepress.mjs");
const { status } = spawnSync(process.execPath, [filepress, "build"], { cwd: site, stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } });
if (status !== 0) process.exit(status ?? 1);

const app = path.join(site, "build", "_app");
const bad = readdirSync(app, { recursive: true }).filter((file) => file.endsWith(".js") && /has been externalized for browser compatibility|The next HMR update/.test(readFileSync(path.join(app, file), "utf8")));
if (bad.length > 0) {
  console.error(`site: stopped, because this build has development code in it and would show a 500: ${bad.join(", ")}`);
  process.exit(1);
}
