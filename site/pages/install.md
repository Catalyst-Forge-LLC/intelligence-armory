---
title: Install
description: Download Intelligence Armory for Windows, Mac or Linux.
order: 1
---

Install the app, then pack models, books and maps onto a drive you own. It’s free and open source. Nothing downloads until you say so.

### On Windows

<p class="get"><a class="btn yellow" href="https://github.com/Catalyst-Forge-LLC/intelligence-armory/releases/download/v1.0.2/Intelligence-Armory-Setup-1.0.2.exe">Download for Windows</a></p>

It’s 29 MB. Open the file when it’s done. There’s nothing else to install, and it doesn’t need an administrator.

Windows may say it doesn’t recognize the app, because the file isn’t signed yet. Choose **More info**, then **Run anyway**. To confirm it’s the file we published, compare it with its [checksum](https://github.com/Catalyst-Forge-LLC/intelligence-armory/releases/download/v1.0.2/Intelligence-Armory-Setup-1.0.2.exe.sha256). Older versions are on the [releases page](https://github.com/Catalyst-Forge-LLC/intelligence-armory/releases).

Then open **Pack** in the app, say what you’re preparing for, and press **Download**.

### On a Mac

<p class="get"><a class="btn yellow" href="https://github.com/Catalyst-Forge-LLC/intelligence-armory/releases/download/v1.0.2/Intelligence-Armory-1.0.2-mac-apple.dmg">Download for Apple chips</a> <a class="btn plain" href="https://github.com/Catalyst-Forge-LLC/intelligence-armory/releases/download/v1.0.2/Intelligence-Armory-1.0.2-mac-intel.dmg">For Intel Macs</a></p>

Not sure which you have? Open the Apple menu and choose **About This Mac**. Most Macs made since 2021 have an Apple chip.

**This one’s early.** We haven’t registered the app with Apple yet, so your Mac will stop it the first time:

1. Open the download and drag **Intelligence Armory** into **Applications**.
2. Open it from Applications. Your Mac says it can’t check the app. Press **Done**.
3. Open **System Settings**, then **Privacy & Security**. Scroll down to the line about Intelligence Armory, press **Open Anyway**, and enter your password.

You’ll do that once for each version. If you’d rather not, that’s a sensible choice, and you can wait until it’s registered.

It opens in its own window if you have Chrome, Edge or Brave, and in your usual browser if you don’t.

### On Linux

<p class="get"><a class="btn yellow" href="https://github.com/Catalyst-Forge-LLC/intelligence-armory/releases/download/v1.0.2/Intelligence-Armory-1.0.2-linux-x64.deb">Download for Ubuntu, Mint or Debian</a> <a class="btn plain" href="https://github.com/Catalyst-Forge-LLC/intelligence-armory/releases/download/v1.0.2/Intelligence-Armory-1.0.2-linux-x64.tar.gz">For other Linux</a></p>

Open the first one with your software installer, or run `sudo apt install ./Intelligence-Armory-*.deb` in the folder you saved it to. For the other one, unpack it and run `./install.sh` inside. That one installs for you only and needs no administrator.

Then open **Intelligence Armory** from your apps menu. It opens in its own window if you have Chrome, Chromium, Edge or Brave, and in your usual browser if you don’t.

It needs an ordinary 64-bit computer, so not a Raspberry Pi. The built-in model runner doesn’t use a graphics card on Linux yet. If you have one, run [Ollama](https://ollama.com) as well and pick one of its models in Ask.

### From the code

You need **Node.js 22.13 or newer**, **pnpm 10**, and **Git**.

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
