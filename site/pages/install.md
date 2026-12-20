---
title: Install
description: Install Intelligence Armory on your computer. Node.js 22.13 or newer, and pnpm 10.
order: 1
---

Install puts Intelligence Armory on this computer and opens the app. It is a free, open-source local app for a self-contained archive you can run: start a stored model, search the books, and point Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client at the address. It runs on Windows, macOS, and Linux. Nothing downloads until you confirm it.

You need **Node.js 22.13 or newer**, **pnpm 10**, and **Git**. There is no published package yet. You run the app from a copy of this repository.

The full walkthrough, including how to choose where the archive lives, is [Getting started](/docs/getting-started).

### Check the tools

```bash
node -v
pnpm -v
git --version
```

`node -v` should print 22.13 or newer. `pnpm -v` should print 10. If `pnpm` is missing, run `corepack enable` and check again.

### Copy, install, open

```bash
git clone https://github.com/Catalyst-Forge-LLC/intelligence-armory.git
cd intelligence-armory
pnpm install
pnpm dev
```

Leave that terminal open. Then open `http://127.0.0.1:5173` in a browser.

If you have not named a location, the first run creates a local archive at `.ia-dev` inside the repository. To keep the archive on a drive you choose, see [Getting started](/docs/getting-started).

### What you have after those commands

A local archive, the bundled catalog, and the app on this computer. Models stay where they are until you start a download. Opening the app does not start a model.

### From the command line

`pnpm ia` is the command from this repository. After `pnpm build`:

```bash
pnpm ia init --root ~/IntelligenceArmory
```

Then start the app with that same location. The steps are in [Getting started](/docs/getting-started).

### While you are in the repo

```bash
pnpm test
pnpm typecheck
pnpm ia --help
```

Two notes in the repo spell out the command and the app for anyone automating them. The guides most people want are the [docs](/docs).

### This site

This website is part of the same install. From the repository root:

```bash
pnpm site:dev
pnpm site:build
```

`pnpm dev` opens the app. `pnpm site:dev` opens this website. The public site is [intelligencearmory.com](https://intelligencearmory.com).
