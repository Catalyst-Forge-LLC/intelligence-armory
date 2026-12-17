---
title: Install
description: Install Intelligence Armory from a checkout. Node.js 22.13 or newer, pnpm 10.
order: 1
---

Requires **Node.js 22.13+** (`node:sqlite`) and **pnpm 10**. The pnpm version is pinned in the root `package.json` `packageManager` field (`pnpm@10.33.4`). There is no npm package. The `ia` command is `node packages/cli/dist/main.js`, which you can call as `pnpm ia` from this repo.

### Checkout

```bash
pnpm install
pnpm build
pnpm ia init --root ~/IntelligenceArmory
pnpm dev
```

`pnpm build` produces the CLI `pnpm ia` runs. `pnpm dev` builds `@ia/core` and `@ia/cli` again, then starts the local API and the web UI. Full notes, including what happens when you skip `--root`, are in [Getting started](/docs/getting-started).

### What those commands do not do

`pnpm ia init` creates the directory layout and copies the bundled catalog. It does not download weights. `pnpm dev` serves the UI. It does not start a model. Downloads wait for `ia queue start`.

### While you are in the repo

```bash
pnpm test
pnpm typecheck
pnpm ia --help
```

`TOOL_FACTS.md` is the CLI contract. `APP_FACTS.md` is the local web UI and JSON API.

### This site

The site in `site/` is a workspace package, the same FilePress shape as [ollanet.dev](https://ollanet.dev). The root `pnpm install` installs it. From the repository root:

```bash
pnpm site:dev
pnpm site:build
```

`pnpm dev` is still the armory UI. It does not start this site. Publishing is Cloudflare Pages, and it is not wired to a domain yet. See `site/README.md`.
