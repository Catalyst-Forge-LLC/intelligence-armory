---
title: "Keep the models, runtimes, and knowledge that fit the drive."
description: "Intelligence Armory is a local, offline-first archive of open-weights models, the runtimes that run them, and the knowledge packs that sit beside them. Sized to a drive, up to an 8 TB plan."
order: 1
---

<section class="value-hero" aria-label="Intelligence Armory overview"><div class="value-intro"><p class="value-kind">Local archive. Not an inference engine.</p><h1 class="hero-phrased"><span class="hero-phrase">Keep the models, runtimes,</span> <span class="hero-phrase">and knowledge that fit</span> <span class="hero-phrase">the drive you have.</span></h1><p class="value-lede">Intelligence Armory (<code>ia</code>) is an installable, offline-first armory of open-weights models, the runtimes that run them, and the knowledge packs that sit beside them. It is sized to a drive. An 8 TB budget is the plan the bundled seed was checked against, not a promise that every catalog item belongs on the disk.</p><div class="cta-row"><a class="cta cta-primary" href="/docs/getting-started">Getting started</a><a class="cta cta-secondary" href="/docs/models">See the 1.81 TB plan</a></div><p class="value-limit">It does not run chat, fine-tune, quantize, or delete anything it finds. <code>ia run</code> launches an archived llama-server or the archive Ollama on loopback and records the endpoint. Downloads go only into the armory root, and only when you ask.</p></div><figure class="value-proof hero-art-placeholder"><p class="placeholder-kicker">Hero art placeholder</p><figcaption>site/static/logo.png is intentionally empty</figcaption><p><strong>Waiting on a render.</strong> Sam wants a realistic 3D product shot in the Catalyst Forge logo family: one object, soft key from the upper left, contact shadow, square master. The same slot ollanet fills with <code>site/static/logo.png</code>.</p><p>Do not drop the flat rack favicon here, and do not use <code>design/logo/mark.png</code>. That file is the rounded app-icon tile.</p><p class="value-note">When the PNG exists, set <code>logo</code> in <code>filepress.config.ts</code> to <code>/logo.png</code> and delete this placeholder.</p></figure></section>

## Four questions, from files on disk

- **What is already here.** `ia scan` reads Ollama stores, Hugging Face caches, LM Studio folders, and loose weights. It does not rename, move, or delete.
- **What is worth keeping.** The Planner selects a preset against memory and a disk budget. Knowledge packs are a second catalog, fitted into the bytes left after the models.
- **Did the bytes arrive intact.** `ia verify` re-hashes `manifests/SHA256SUMS`. A pack with no publisher checksum can be `trust_on_first_download`. That is not a failure.
- **Can it still be installed if upstream disappears.** Runtimes are archived next to the weights: git mirrors, release archives, wheels. `ia run` uses those binaries, not whatever is on `PATH`.

## What the December 2026 seed actually selects

The bundled catalog is the 132-item December 2026 survey. With `--masters keep` and a 5 TB budget, `ia plan --preset 128gb` selects **1.81 TB** (1,806,660,000,000 bytes). K0 Pocket, the go-bag, is **36.20 GB**. K3 Archive is **4.42 TB**. K3 plus that 128 GB Practical model plan fits an 8 TB budget.

Those are selections, not the size of the whole catalog. The `unlimited` preset is every downloadable catalog item that fits the disk budget. Dropping masters removes the Qwen4-35B-A3B BF16 master, which sits just above the 112 GB run ceiling.

<div class="cta-row">
  <a class="cta cta-secondary" href="/docs/packs">Knowledge packs K0–K3</a>
  <a class="cta cta-secondary" href="/docs/usb">Live USB, and what was booted</a>
</div>

## What it will not become

`ia search` is not a chat window. `ia serve` is a local UI and JSON API on `127.0.0.1:7788`, with no chat box on the Runtimes page. A non-loopback bind, including a Tailscale address, requires a bearer token. There is no delete command and no MCP delete tool. `ia queue start` is the command that fetches. `ia_queue_start` does nothing unless the arguments include `confirm: true`.

## Lastbook

<div class="mesh-panel">
  <p><a href="https://lastbook.org/"><strong>Lastbook</strong></a> is a free, offline survival and rebuild app: a curated library on the device, a local model for chat, and offline maps with searchable places and street addresses. The offline library, the model beside it, and the maps are ideas borrowed from that project.</p>
  <p>Intelligence Armory does not become Lastbook. It is the archive you could build something like Lastbook from. <code>ia packs import</code> adopts a Kiwix ZIM when the name and size match a pack. Lastbook's own library is a zip of its books and guides, so that zip does not match and is left where it is. Credit and the other upstream projects are on <a href="/docs/credits">Credits</a>.</p>
</div>

## Read the contract

The pages under [Docs](/docs) follow `README.md`, `docs/usb.md`, `docs/bag.md`, `APP_FACTS.md`, and `TOOL_FACTS.md` on main. Figures on this site are copied from those files. [Posts](/writing) are notes on what that tree does, not a launch.

<div class="cta-row">
  <a class="cta cta-primary" href="/install">Install from a checkout</a>
  <a class="cta cta-secondary" href="/docs/getting-started">pnpm install, ia init, pnpm dev</a>
</div>

Built by [Catalyst Forge LLC](https://www.catalystforge.com).
