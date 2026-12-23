---
title: Getting started
---

In four steps you’ll have an armory on a drive you choose, with a model that answers from your own books.

## 1. Get the app

[Download for Windows](https://github.com/Catalyst-Forge-LLC/intelligence-armory/releases/download/v1.0.2/Intelligence-Armory-Setup-1.0.2.exe)

**On Windows**, download the Setup file and open it. There’s nothing else to install, and it doesn’t need an administrator. Windows may warn that it doesn’t recognize the app, because the file isn’t signed yet. Choose **More info**, then **Run anyway**.

**On a Mac or Linux**, get it from [Install](/install#on-a-mac). The Mac one takes an extra step the first time, and that page walks you through it. To work on the code, [run it from the repository](#run-it-from-the-code).

## 2. Say what you’re preparing for

Open **Pack** and pick what fits you from the five plates. The app looks at your computer and adds a model that suits it. **The essentials** is about 30 to 70 GB, depending on the model. **The full shelf** adds all of Wikipedia’s text, textbooks and a closer map.

![Pack, with three of the five plates chosen](/screenshots/pack.webp)

**Kids need to keep learning** adds an encyclopedia for ages 8 to 13, science and math they can play with, and Wikipedia in simple words. The full shelf adds picture books and video lessons.

Under **Where it lives**, choose **Use another drive** to keep it all on an external drive.

## 3. Download it once

Press **Download**. You can pause at any time, and it carries on where it stopped. The programs that run the model and open the books come along and unpack themselves.

## 4. Turn off the network and ask

Open **Ask** and type a question. The answer comes from a model on your computer, using pages from the books on your drive. Each number in the answer points to the page it came from. [Ask](/docs/ask) explains how to read the answers.

![An answer, with the pages it came from](/screenshots/ask.webp)

> **Next: put a copy on another drive.** Open **Take it** and choose the drive. [Take it with you](/docs/take)

## New versions

Once a day, when there’s a connection, the installed app asks GitHub for the newest version number and tells you if there’s a new one. It sends nothing about you or what you keep. Installing it leaves everything you’ve packed where it is. To turn it off, open **Pack** and untick **Tell me when there’s a new version**.

## Want every option?

Switch from **Simple** to **Advanced** at the top of the app. Every model, book and program is there to choose one by one, and both views share the same drive and downloads. [Models](/docs/models) and [Knowledge packs](/docs/packs) are the places to start.

## Run it from the code

You need Node.js 22.13 or newer, pnpm 10 and Git. If `pnpm` is missing, run `corepack enable`.

```bash
git clone https://github.com/Catalyst-Forge-LLC/intelligence-armory.git
cd intelligence-armory
pnpm install
pnpm dev
```

Leave that terminal open, and open `http://127.0.0.1:5173` in a browser. That address works only on this computer.

The first run uses a folder called `.ia-dev` inside the repository, which is fine for a look around. To keep the armory on your own drive, stop the app with Ctrl+C and start it with the place you want.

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
