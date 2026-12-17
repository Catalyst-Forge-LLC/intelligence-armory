---
title: Install
description: Install Intelligence Armory on your computer. Node.js 22.13 or newer, and pnpm.
order: 1
---

You need **Node.js 22.13 or newer** and **pnpm 10**. There is no published package yet. From a checkout of this repo, `pnpm ia` is the command.

### Checkout

```bash
pnpm install
pnpm build
pnpm ia init --root ~/IntelligenceArmory
pnpm dev
```

`pnpm build` prepares the command. `pnpm dev` starts the app on this computer so you can click through it. The steps, and what happens if you skip a folder, are in [Getting started](/docs/getting-started).

### What you have after those commands

A local archive, the bundled catalog, and a screen on this computer. Models stay where they are until you start a download. Opening the app does not start a model.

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
