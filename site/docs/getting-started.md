---
title: Getting started
---

Build the command. Create the archive folder. Open the local screen. Nothing in this procedure downloads a model.

## What you need

- Node.js 22.13 or newer
- pnpm 10
- A folder path, for example `~/IntelligenceArmory`

From this repository the command is `pnpm ia`. The pages below write it as `ia`.

## What to do

**1. Install and build.**

```bash
pnpm install
pnpm build
```

**2. Create the archive.**

```bash
pnpm ia init --root ~/IntelligenceArmory
```

This creates the folder, copies the bundled catalog, and writes empty records for the inventory, the plan, the job list, and the checksums. If a settings file is already there, the command stops. Pass `--force` only when you mean to replace it.

**3. Optional: scan stores you already have.**

```bash
pnpm ia init --root ~/IntelligenceArmory --scan "$HOME/.ollama/models;$HOME/.cache/huggingface"
```

**4. Open the local screen.**

```bash
pnpm dev
```

**5. Choose a plan.** This writes the plan and can add jobs. It does not download.

```bash
pnpm ia setup --root ~/IntelligenceArmory --preset 128gb --tier K1
pnpm ia queue start --dry-run
```

The command above names the plan (`128gb`) and the library (`K1`). It does not add jobs. Pass `--queue` when you want the jobs added. Leave off `--preset` and `--tier` in a terminal and setup will ask, including a last question before it adds jobs.

**6. Download when the dry run looks right.**

```bash
pnpm ia queue start
```

`--dry-run` prints the commands. It fetches nothing.

## Why it matters

Setup reads free space and installed memory, including a separate graphics card when the machine reports one, and suggests a model plan and a library that fit. You confirm the selection before any download starts.

## Caution

`ia serve` listens only on this computer unless you name another address. Any address that is not local, including a Tailscale address, requires `--token`. Clients then send `Authorization: Bearer <token>`.

## Reference

A fresh clone needs `pnpm build` before `pnpm ia init`. `pnpm dev` builds before it starts.

`pnpm dev` starts the API on `127.0.0.1:7788` and the screen on `127.0.0.1:5173`. The screen forwards `/api` to the API. Saving a file under `packages/core/src` or `packages/cli/src` rebuilds those packages and restarts the API. Ctrl+C stops both.

`IA_HOST` and `IA_PORT` change the API address. `IA_WEB_HOST` and `IA_WEB_PORT` change the screen address. `IA_ROOT` selects the archive. When `IA_ROOT` is unset and no settings file is found above the working directory, `pnpm dev` creates a gitignored archive at `.ia-dev/`.

`pnpm serve` is the built server, screen and API together. It expects `pnpm build` and an initialized archive. `pnpm preview` serves the built screen and forwards `/api` the same way.

`pnpm site:dev` and `pnpm site:build` belong to this website. They do not start the archive.

The pnpm pin in the root `package.json` is `pnpm@10.33.4`. Node.js 22.13 is the minimum.

`--budget`, `--masters`, `--ram`, and `--free` answer setup's remaining questions for a script. `--ram` and `--free` are the memory and free space of the disk you are planning. That disk may be another machine.
