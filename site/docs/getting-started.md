---
title: Getting started
---

## What

Getting started puts Intelligence Armory on this computer, creates a local archive, and opens the app.

A local archive is the copy you keep: models, the programs that run them, and the books and maps beside them. You choose where that archive lives. After the files are on disk, you start a model, search the books, and use both live on this computer.

## What for

You need the archive in place before you choose models or books. This procedure does not download a model. You can look at the plan, then decide.

## How

Work from the app. The same steps from a terminal are under [From the command line](#from-the-command-line). Ports, flags, and file names are in [Reference](#reference).

### Before you start

You need four things:

1. **Node.js 22.13 or newer.** This is the program that runs the app. In a terminal, run `node -v`.
2. **pnpm 10.** This installs the project's packages. In a terminal, run `pnpm -v`. If the command is missing, run `corepack enable`, then check again.
3. **Git**, so you can copy this repository. In a terminal, run `git --version`.
4. **A place for the archive.** A disk with room for the library you plan to keep. For a first look, the default location inside the repository is enough.

There is no published installer yet. You run the app from a copy of this repository.

### Copy the repository

```bash
git clone https://github.com/Catalyst-Forge-LLC/intelligence-armory.git
cd intelligence-armory
```

Stay in that directory for every command below.

### Install, then open the app

```bash
pnpm install
pnpm dev
```

`pnpm install` fetches what the app needs. `pnpm dev` builds the app and starts it on this computer. Leave that terminal open.

When the terminal prints a web address, open it in a browser:

`http://127.0.0.1:5173`

That address stays on this computer. It is not a public website.

### Where the archive lives

If you have not named a location, the first run creates a local archive at `.ia-dev` inside the repository. That is enough to look around. The files stay on this computer.

To keep the archive on a drive you choose, stop the app with Ctrl+C, then start it again with that location.

On macOS or Linux:

```bash
IA_ROOT="$HOME/IntelligenceArmory" pnpm dev
```

On Windows PowerShell:

```powershell
$env:IA_ROOT = "$HOME\IntelligenceArmory"
pnpm dev
```

`IA_ROOT` is the archive location. Use a path on the disk that has the room you need. The next time you start the app, set the same location, or the app will open the default archive again.

### First look

The app opens on **Inventory**. That page is what is already on this computer. A scan reports what it finds. It does not rename, move, or delete.

Then:

1. Open **Planner**. Pick the computer size and the library. The list is a plan. Nothing downloads yet.
2. Open **Queue**. Read the list. Confirm, then start the download.
3. Come back to Inventory when you want to see what arrived.
4. Open **Programs**. Start a model you stored. Point Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client at the address. Follow [Run](/docs/run).
5. Open **Search**. Look up a passage in the books on the drive. Follow [Search](/docs/search).

Maps, Stick, Bag, and Connect can wait. Each has its own guide.

A download starts only after you confirm it. Opening the app does not start a model. After the files are here, the archive is ready to launch them.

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
