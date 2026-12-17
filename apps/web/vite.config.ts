import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const env = process.env;

function apiOrigin(): string {
  if (env.IA_API_ORIGIN) return env.IA_API_ORIGIN.replace(/\/$/, "");
  const host = env.IA_HOST || "127.0.0.1";
  const port = env.IA_PORT || "7788";
  const hostname = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${hostname}:${port}`;
}

const proxy = {
  "/api": {
    target: apiOrigin(),
  },
};

export default defineConfig({
  plugins: [sveltekit()],
  server: { proxy, fs: { allow: [repoRoot] } },
  preview: { proxy },
});
