---
title: Introduction
---

Intelligence Armory is a local archive. It holds open models, the programs that run them, and the books and maps that sit beside them. The archive is a folder you choose. It works with the network off: on a plane, in a blackout, on a machine with no route to the internet.

Open models here means model files you can store and run yourself. You do not need an account at the moment you use them.

## What you need

- This repository, built. See [Getting started](/docs/getting-started).
- A drive. Match the drive to the plan. Sizes are in the Reference below, and on [Models](/docs/models) and [Knowledge packs](/docs/packs).
- A decision about what you will carry. The full shelf, a working library, or a bag.

## What this gives you

Four answers, from the files on the drive:

1. What is already here.
2. What is worth keeping for this computer.
3. Whether the files arrived intact.
4. Whether you can still install the programs if a download site disappears.

You then use the copy you hold. Ask a model you stored. Look up a procedure in a book you stored. Find a place on a map you stored. Carry a smaller copy on a USB stick.

## What to do

**1. Create the archive.** Follow [Getting started](/docs/getting-started).

**2. Choose the models.** Follow [Models](/docs/models).

**3. Choose the library.** Follow [Knowledge packs](/docs/packs).

**4. Download.** A plan is a list. `ia queue start` is the download.

**5. Check the files.** Follow [Verify and licenses](/docs/verify).

**6. Carry a smaller copy, when you need one.** Follow [Go-bag](/docs/bag), then [Live USB](/docs/usb).

## Why it matters

A file you do not hold is gone when the site is gone. A book you do not hold is gone when the network is down. Hold the copy. Run it on the machine in front of you.

## Where the shape comes from

[Lastbook](https://lastbook.org/) keeps an offline library, a local model, and offline maps. Intelligence Armory is the archive you build that kind of kit from. Credit is on [Credits](/docs/credits).

## Caution

Downloads go only into the archive folder, and only when you ask. A scan reports what it finds. It does not rename, move, or delete. `ia run` starts a model you already stored, on this computer, and records the address. Talk to that address from your own program.

## Reference

The full shelf is the large-computer model plan plus the whole library. That is about 1.8 TB of models and about 4.4 TB of books and data. Use a drive of at least 8 TB. `unlimited` is a different choice: every downloadable catalog item that fits the disk you name. It is not another name for the 8 TB shelf.

Paths inside the archive use forward slashes, so a copied folder still resolves on Windows, macOS, and Linux. A Hugging Face token stays in the environment (`HF_TOKEN` or `HUGGING_FACE_HUB_TOKEN`). Do not put it in the settings file.

```text
armory.json            settings: roots, plan, budget, catalog sources
catalog.json           model catalog
catalog.local.json     your overrides; updates never replace this file
packs.json             knowledge packs, separate from the models
plan.json              current model selection
queue.json             download jobs
runs.json              programs ia has started
endpoints.json         model servers you registered
weights/               models
runtimes/              programs, source mirrors, installers
knowledge/             books, docs, datasets, maps
indexes/semantic.sqlite   optional meaning index
manifests/SHA256SUMS   checksum, size, relative path
```
