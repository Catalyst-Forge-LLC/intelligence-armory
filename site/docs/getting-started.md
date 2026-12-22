---
title: Getting started
---

In four steps you’ll have an armory on a drive you choose, with a model you can talk to and books you can search offline.

## 1. Get the app

You need Node.js 22.13 or newer, pnpm 10 and Git. If `pnpm` is missing, run `corepack enable`. There’s no installer yet, so you run the app from a copy of the repository.

```bash
git clone https://github.com/Catalyst-Forge-LLC/intelligence-armory.git
cd intelligence-armory
pnpm install
pnpm dev
```

Leave that terminal open, and open `http://127.0.0.1:5173` in a browser. That address works only on this computer.

## 2. Choose where it lives

The first run uses a folder called `.ia-dev` inside the repository, which is fine for a look around. To keep the armory on your own drive, stop the app with Ctrl+C and start it again with the place you want.

On macOS or Linux:

```bash
IA_ROOT="$HOME/IntelligenceArmory" pnpm dev
```

On Windows PowerShell:

```powershell
$env:IA_ROOT = "$HOME\IntelligenceArmory"
pnpm dev
```

Use the same place each time, or the app opens the first folder again.

## 3. Pick what to pack

Open **Planner**. Choose the memory in your computer, then a library size. Pocket is about 36 GB and Practical is about 454 GB. Yellow shows what you still need to download.

![Planner showing what fits on the drive](/screenshots/planner.webp)

Add the plan to the queue, then open **Queue**, tick the box and start. Nothing downloads before that.

Already have models on this computer? **Inventory** can scan for them. A scan doesn’t move or delete anything.

## 4. Try it with the network off

Open **Programs**, start a model you packed, and copy its address into the chat app you use. Unsloth, Ollama, Open WebUI, LM Studio and any other OpenAI-compatible or MCP app will work. [Run](/docs/run) has the details.

Then open **Search** and look something up. [Search](/docs/search) explains what it can find.

> **Next: build a stick you can start from.** Take small models and a pocket library to any computer. [Live USB](/docs/usb)

## From the command line

From this repository the command is `pnpm ia`. Later pages write it as `ia`.

**1. Install and build.**

```bash
pnpm install
pnpm build
```

**2. Create the archive.**

```bash
pnpm ia init --root ~/IntelligenceArmory
```

This creates the archive, copies the bundled catalog, and writes empty records for the inventory, the plan, the job list, and the checksums. If a settings file is already there, the command stops. Pass `--force` only when you mean to replace it.

On Windows, `~/IntelligenceArmory` is the home directory. In PowerShell you can also write `$HOME\IntelligenceArmory`.

**3. Optional: scan stores you already have.**

```bash
pnpm ia init --root ~/IntelligenceArmory --scan "$HOME/.ollama/models;$HOME/.cache/huggingface"
```

**4. Open the app.**

```bash
IA_ROOT="$HOME/IntelligenceArmory" pnpm dev
```

On Windows PowerShell, set `$env:IA_ROOT` first, as above, then run `pnpm dev`.

**5. Choose a plan.** This writes the plan. It does not download.

```bash
pnpm ia setup --root ~/IntelligenceArmory --preset 128gb
pnpm ia queue start --dry-run
```

`--preset 128gb` is the large-computer model plan. In a terminal, setup then asks which library to keep: Pocket, Practical, Deep, or Archive.

`--dry-run` prints the download commands. It fetches nothing.

Setup does not add jobs unless you pass `--queue`. Leave off `--preset` in a terminal and setup will ask, including a last question before it adds jobs.

**6. Download when the dry run looks right.**

```bash
pnpm ia queue start
```

Setup reads free space and installed memory, including a separate graphics card when the machine reports one, and suggests a plan that fits. You confirm the selection before any download starts.

## Reference

A fresh clone needs `pnpm build` before `pnpm ia init`. `pnpm dev` builds before it starts.

`pnpm dev` starts the API on `127.0.0.1:7788` and the screen on `127.0.0.1:5173`. The screen forwards `/api` to the API. Saving a file under `packages/core/src` or `packages/cli/src` rebuilds those packages and restarts the API. Ctrl+C stops both.

`IA_HOST` and `IA_PORT` change the API address. `IA_WEB_HOST` and `IA_WEB_PORT` change the screen address. `IA_ROOT` selects the archive. When `IA_ROOT` is unset and no settings file is found above the working directory, `pnpm dev` creates a local archive at `.ia-dev/` in the repository. That directory is listed in `.gitignore`.

`pnpm serve` is the built server, screen and API together. It expects `pnpm build` and an initialized archive. `pnpm preview` serves the built screen and forwards `/api` the same way.

`pnpm site:dev` and `pnpm site:build` belong to this website. They do not start the archive.

The pnpm pin in the root `package.json` is `pnpm@10.33.4`. Node.js 22.13 is the minimum.

Library codes, used only in commands: Pocket is `K0`, Practical is `K1`, Deep is `K2`, Archive is `K3`. `--tier K1` is the same choice as Practical. To skip the library question:

```bash
pnpm ia setup --root ~/IntelligenceArmory --preset 128gb --tier K1
```

`--budget`, `--masters`, `--ram`, and `--free` answer setup's remaining questions for a script. `--ram` and `--free` are the memory and free space of the disk you are planning. That disk may be another machine.

`ia serve` listens only on this computer unless you name another address. Any address that is not local, including a Tailscale address, requires `--token`. Clients then send `Authorization: Bearer <token>`.
