---
title: Getting started
---

Node.js 22.13 or newer (`node:sqlite`), and pnpm 10. The version is pinned in the root `package.json` as `pnpm@10.33.4`.

`pnpm ia` runs `node packages/cli/dist/main.js`. That file exists after `pnpm build`, and `pnpm dev` builds it before starting the servers. A fresh clone needs the build before `pnpm ia init` will run.

```bash
pnpm install
pnpm build
pnpm ia init --root ~/IntelligenceArmory
pnpm dev
```

## What each command does

`pnpm install` installs the workspace. It does not download a model.

`pnpm build` compiles `@ia/core`, `@ia/cli`, and the web UI.

`pnpm ia init --root ~/IntelligenceArmory` creates the armory: directory layout, the bundled catalog, and empty inventory, plan, queue, and `manifests/SHA256SUMS`. It refuses to overwrite an existing `armory.json` unless you pass `--force`. You can also point `--scan` at stores you already have:

```bash
pnpm ia init --root ~/IntelligenceArmory --scan "$HOME/.ollama/models;$HOME/.cache/huggingface"
```

`pnpm dev` builds `@ia/core` and `@ia/cli`, then starts the local API and the Vite dev server. The API listens on `127.0.0.1:7788`. Vite listens on `127.0.0.1:5173` and proxies `/api` to that API. Saving a file under `packages/core/src` or `packages/cli/src` rebuilds those packages and restarts the API. Ctrl+C stops both.

`IA_HOST` and `IA_PORT` change the API bind. `IA_WEB_HOST` and `IA_WEB_PORT` change the Vite bind. `IA_ROOT` selects the armory directory. When `IA_ROOT` is unset and no `armory.json` is found above the working directory, `pnpm dev` initializes a gitignored armory at `.ia-dev/`.

## First selection, still without a download

`ia setup` reads free space and installed memory (or a discrete GPU when one is reported) and suggests a model preset and a knowledge tier that fit. `--queue` writes that plan and adds the jobs. It does not download. `ia queue start` does. In a terminal it asks before queueing.

```bash
pnpm ia setup --root ~/IntelligenceArmory --preset 128gb --tier K1 --queue
pnpm ia queue start --dry-run
```

`--dry-run` prints the commands. Nothing is fetched until you run `ia queue start` without it.

## The other two servers

```bash
pnpm serve
pnpm preview
```

`pnpm serve` is the built server, static UI and API together, and expects `pnpm build` plus an initialized armory. `pnpm preview` serves the built web app and proxies `/api` the same way.

`ia serve` binds to `127.0.0.1` unless you pass another host. Any non-loopback bind, including a Tailscale address, requires `--token`. Clients then send `Authorization: Bearer <token>`.

## This website

`pnpm site:dev` and `pnpm site:build` belong to the FilePress site in `site/`. They do not start the armory. The armory dev server stays `pnpm dev`.
