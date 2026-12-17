---
title: Getting started
---

## What

Getting started builds the command, creates the archive folder, and opens a screen on this computer.

## What for

You need the archive in place before you choose models or books. This procedure does not download a model. You can inspect the plan, then decide.

## How

Open the app. Inventory is what you already have, including licenses and newer snapshots. Planner chooses models. Queue downloads. Maps picks a region and shows an extract command. Search reads the packs, previews an index, and plans the book reader. Stick builds a bootable drive. Bag copies that selection into a folder. Connect lists servers and the MCP block to paste.

You need Node.js 22.13 or newer, pnpm 10, and a folder path, for example `~/IntelligenceArmory`.

```bash
pnpm install
pnpm dev
```

`pnpm dev` opens the screen at `http://127.0.0.1:5173`. The first run uses a local archive if you have not named one.

## From the command line

From this repository the command is `pnpm ia`. The pages below write it as `ia`.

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

**5. Choose a plan.** This writes the plan. It does not download.

```bash
pnpm ia setup --root ~/IntelligenceArmory --preset 128gb --tier K1
pnpm ia queue start --dry-run
```

The command above names the large-computer plan and the Practical library. Practical is `K1`. The ladder is Pocket, Practical, Deep, Archive. The codes are in [Knowledge packs](/docs/packs).

It does not add jobs. Pass `--queue` when you want the jobs added. Leave off `--preset` and `--tier` in a terminal and setup will ask, including a last question before it adds jobs.

**6. Download when the dry run looks right.**

```bash
pnpm ia queue start
```

`--dry-run` prints the commands. It fetches nothing.

Setup reads free space and installed memory, including a separate graphics card when the machine reports one, and suggests a plan that fits. You confirm the selection before any download starts.

## Reference

A fresh clone needs `pnpm build` before `pnpm ia init`. `pnpm dev` builds before it starts.

`pnpm dev` starts the API on `127.0.0.1:7788` and the screen on `127.0.0.1:5173`. The screen forwards `/api` to the API. Saving a file under `packages/core/src` or `packages/cli/src` rebuilds those packages and restarts the API. Ctrl+C stops both.

`IA_HOST` and `IA_PORT` change the API address. `IA_WEB_HOST` and `IA_WEB_PORT` change the screen address. `IA_ROOT` selects the archive. When `IA_ROOT` is unset and no settings file is found above the working directory, `pnpm dev` creates a gitignored archive at `.ia-dev/`.

`pnpm serve` is the built server, screen and API together. It expects `pnpm build` and an initialized archive. `pnpm preview` serves the built screen and forwards `/api` the same way.

`pnpm site:dev` and `pnpm site:build` belong to this website. They do not start the archive.

The pnpm pin in the root `package.json` is `pnpm@10.33.4`. Node.js 22.13 is the minimum.

`--budget`, `--masters`, `--ram`, and `--free` answer setup's remaining questions for a script. `--ram` and `--free` are the memory and free space of the disk you are planning. That disk may be another machine.

`ia serve` listens only on this computer unless you name another address. Any address that is not local, including a Tailscale address, requires `--token`. Clients then send `Authorization: Bearer <token>`.
