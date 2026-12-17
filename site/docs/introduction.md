---
title: Introduction
---

**Your mission:** Hold a copy that still answers when the network does not.

## What

Intelligence Armory is a folder you choose. It holds models, the programs that run them, and the books and maps beside them. You run that copy on the machine in front of you.

An open model here is a model file you can store and run yourself. You do not need an account at the moment you use it.

## What for

The internet goes down. You are on a plane, off the grid, or in a room with no service. A download site vanishes. You still need an answer, a procedure, or a street.

The folder answers four questions from the files on the drive:

1. What is already here.
2. What is worth keeping for this computer.
3. Whether the files arrived intact.
4. Whether you can still install the programs if a download site disappears.

## How

**1. Create the archive.** Follow [Getting started](/docs/getting-started).

**2. Choose the models.** Follow [Models](/docs/models).

**3. Choose the library.** Follow [Knowledge packs](/docs/packs).

**4. Download.** A plan is a list. `ia queue start` is the download.

**5. Check the files.** Follow [Verify and licenses](/docs/verify).

**6. Carry a smaller copy, when you need one.** Follow [Go-bag](/docs/bag), then [Live USB](/docs/usb).

The shape of this idea comes from [Lastbook](https://lastbook.org/): a library, a local model, and maps. Intelligence Armory is the archive you build that kit from. Credit is on [Credits](/docs/credits).

## Reference

Downloads go only into the archive folder, and only when you ask. A scan reports what it finds. It does not rename, move, or delete. `ia run` starts a model you already stored, on this computer, and records the address. Talk to that address from your own program.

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
