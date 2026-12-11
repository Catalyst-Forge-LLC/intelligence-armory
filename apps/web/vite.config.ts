import process from "node:process";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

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
  server: { proxy },
  preview: { proxy },
});
