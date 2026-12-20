---
title: "Models, books, and maps."
description: "A free, open-source local app for an archive you can run: models, the programs that launch them, Wikipedia, books, and maps. Windows, macOS, and Linux."
order: 1
---

<section class="value-hero" aria-label="Intelligence Armory overview"><div class="value-intro"><p class="value-kind">On this computer</p><h1 class="hero-phrased"><span class="hero-phrase">Models, books, and maps.</span> <span class="hero-phrase">Yours when the network is not.</span></h1><p class="value-lede">Intelligence Armory is a free, open-source local app for a self-contained archive you can run. It keeps models, the programs that launch them, Wikipedia, books, and maps on a drive you choose, from a 32 GB bootable USB stick to an 8 TB disk. Start a stored model, search the books, and use the files live on this computer or on your local network. Windows, macOS, and Linux.</p><div class="cta-row"><a class="cta cta-primary" href="/docs/getting-started">Start here</a><a class="cta cta-secondary" href="/docs/models">Choose the models</a></div><p class="value-limit">The archive keeps the models and the runners ready to launch. Chat stays in Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client you point at a stored model. A download starts only after you confirm it.</p></div><!-- hero-logo:start -->
<figure class="value-proof hero-mark"><img src="/logo.png?v=428bbdb2" alt="" width="320" height="320" /></figure>
<!-- hero-logo:end --></section>

<section class="who-block" aria-labelledby="who-heading">
<h2 id="who-heading">Who it is for</h2>
<p>You get a local archive you can size to the machine, download only after you approve the list, check with checksums, and run with the network off. Search returns a passage and the source to quote. A stored model runs in Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client you already use.</p>
<p>It is for developers, homelabbers, travelers, and anyone who wants working AI and human reference knowledge that still runs when the internet, a cloud service, or a download site is gone.</p>
</section>

## How it works

<ol class="loop-path">
  <li>
    <div class="loop-body">
      <strong>Size to your hardware and drive.</strong>
      <p>Pick your computer and disk, from a 32 GB bootable stick to an 8 TB archive. Intelligence Armory builds a storage plan so books never crowd out your AI models.</p>
    </div>
  </li>
  <li>
    <div class="loop-body">
      <strong>Download and verify only what you approve.</strong>
      <p>Pull local AI models, the programs that run them, Wikipedia, manuals, and offline maps. The programs stay in the archive, so a vanished download site does not strand the files. Checksum verification catches corruption.</p>
    </div>
  </li>
  <li>
    <div class="loop-body">
      <strong>Run it live.</strong>
      <p>Start a stored model from the archive. Search the books on the drive. Point Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client at the address the archive records. Or build a bootable USB stick.</p>
    </div>
  </li>
</ol>

## Start here

<ol class="start-path">
  <li>
    <div class="start-body">
      <strong>Install the tools.</strong>
      <p>Node.js 22.13 or newer, and pnpm 10. Git is required to copy the repository.</p>
    </div>
  </li>
  <li>
    <div class="start-body">
      <strong>Copy the repository, then open the app.</strong>
      <pre class="start-cmd"><code>pnpm install
pnpm dev</code></pre>
    </div>
  </li>
  <li>
    <div class="start-body">
      <strong>Choose where the archive lives.</strong>
      <p>The first run can use a default location. Name a drive when you are ready to keep the files.</p>
    </div>
  </li>
  <li>
    <div class="start-body">
      <strong>Plan, then download.</strong>
      <p>Planner writes the list. Queue starts the download after you confirm.</p>
    </div>
  </li>
</ol>

<div class="cta-row">
  <a class="cta cta-primary" href="/install">Install</a>
  <a class="cta cta-secondary" href="/docs/getting-started">Getting started</a>
</div>

## What you carry

The library is four rungs. Each one is a list of books and maps, separate from the model plan, so a large encyclopedia does not push a model off the disk.

- **Pocket, about 36 GB.** Short Wikipedia, travel and emergency pages, medical reference, repair and low-tech manuals, programming docs, and a zoomed-out world map. This is the smallest full library.
- **Practical, about 454 GB.** Full English Wikipedia as text, the other Wikimedia sets, Stack Exchange, a Gutenberg selection, language and Linux source, a closer world map, and a place index with streets and house numbers. Street maps for home and for places you travel are added on top. They are not in the 454 GB.
- **Deep, about 1.6 TB.** Wikipedia with images, Gutenberg in full, Survivor Library, the full world map, and larger text and code collections.
- **Archive, about 4.4 TB.** The largest educational text sample, the main Gutenberg collection, further research text, the OpenStreetMap planet file, and TED talks. Archive plus the large-computer model plan (about 1.8 TB, original weights kept, 5 TB model budget) fits an 8 TB drive.

<section class="carry-note" aria-labelledby="carry-sizes-heading">
<h3 id="carry-sizes-heading">Stick, Bag, and Pocket are different sizes</h3>
<p><strong>Pocket</strong> is a library size: about 36 GB of books, manuals, and a zoomed-out world map. <strong>Stick</strong> is a bootable USB. A 32 GB Stick holds the operating system, a compact emergency subset of models and Pocket packs, and space left free. The full Pocket library is larger than the space left after that reserve, so the 32 GB Stick carries the emergency subset. A 64 GB Stick has room for the Pocket library, the program that runs a model, and one small model. <strong>Bag</strong> copies a compact selection onto a drive or directory you name. A Bag is the file copy. Build a Stick from a Bag when you need a bootable disk.</p>
</section>

<div class="cta-row">
  <a class="cta cta-secondary" href="/docs/packs">The library</a>
  <a class="cta cta-secondary" href="/docs/usb">Boot from a drive</a>
</div>

## How you use it

This is a working archive. Start a model you stored. Search the books. Connect Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client to the servers this archive keeps ready, and chat with the model from that client. Search returns a passage, the pack, and the license, so you can quote the source. A download starts after you confirm. Files stay where they are until you ask for them.

## The screens

<div class="shot-grid">
<figure class="shot shot-lead"><img src="/screenshots/home.webp" alt="Inventory screen listing models and books already on this computer" /><figcaption>Inventory. See which models and books are already on this computer before you download anything.</figcaption></figure>
<figure class="shot"><img src="/screenshots/planner.webp" alt="Planner screen sizing models and the library to this computer and disk" /><figcaption>Planner. Size the model plan and the library to this computer and this disk, so books never crowd out the models.</figcaption></figure>
<figure class="shot"><img src="/screenshots/maps.webp" alt="Maps screen for saving a home region and downloading an offline street map" /><figcaption>Maps. Save a home region and download its offline street map, so you can find a place when no tile service answers.</figcaption></figure>
<figure class="shot"><img src="/screenshots/search.webp" alt="Search screen for looking up a passage in the local reference archive" /><figcaption>Search. Look up a passage in the books on this drive. Each result names the pack, the license, and the source you can quote.</figcaption></figure>
<figure class="shot"><img src="/screenshots/usb-plan.webp" alt="Stick plan for a bootable 32 GB drive" /><figcaption>Stick. Plan a bootable 32 GB drive: the operating system, compact models, a subset of Pocket packs, and space left free.</figcaption></figure>
<figure class="shot"><img src="/screenshots/bag.webp" alt="Bag screen for copying a compact selection onto a named drive" /><figcaption>Bag. Copy that same compact selection onto a drive you name. A Bag is the file copy of that selection.</figcaption></figure>
<figure class="shot"><img src="/screenshots/updates.webp" alt="License and freshness checks for files in the archive" /><figcaption>Licenses. Read the catalog licenses for a planned selection, and check whether a newer snapshot exists.</figcaption></figure>
<figure class="shot"><img src="/screenshots/connect.webp" alt="Connect screen with local endpoints and MCP settings" /><figcaption>Connect. Point Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client at this archive.</figcaption></figure>
</div>

<div class="cta-row">
  <a class="cta cta-primary" href="/install">Install</a>
  <a class="cta cta-secondary" href="/docs">Read the docs</a>
</div>

Built by [Catalyst Forge LLC](https://www.catalystforge.com).
