---
title: Introduction
---

## What

Intelligence Armory is a local archive of models, the programs that run them, and the books and maps beside them. You choose where it lives. You run that copy on the machine in front of you. The archive is what you keep when you still need a model, a procedure, or a map and the network is not there.

This is a working archive. After the files are on disk, start a stored model, search the books, and use the results live on this computer or on your local network. The archive keeps the models and the runners ready to launch. Point Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client at the address it records, and chat with the model from that client.

An open model here is a model file you can store and run yourself. You do not need an account at the moment you use it.

## What for

The internet goes down. You are on a plane, off the grid, or in a room with no service. A download site vanishes. You still need an answer, a procedure, or a street.

The archive answers four questions from the files on the drive:

1. What is already here.
2. What is worth keeping for this computer.
3. Whether the files arrived intact.
4. Whether you can still install the programs if a download site disappears.

## How

The quickest way is the app’s Simple view: **Pack** it, **Ask** it, and **Take it** with you. [Getting started](/docs/getting-started) covers all three. The steps below are the Advanced view, where you choose everything yourself.

**1. Create the archive.** Follow [Getting started](/docs/getting-started).

**2. Choose the models.** Follow [Models](/docs/models).

**3. Choose the library.** Follow [Knowledge packs](/docs/packs).

**4. Download.** A plan is a list. Open Downloads under Planner, confirm, then start. Nothing is fetched before that.

**5. Check the files.** Follow [Verify and licenses](/docs/verify).

**6. Run and search.** Start a stored model. Follow [Run](/docs/run). Look up a passage in the books. Follow [Search](/docs/search).

**7. Carry a copy, when you need one.** Follow [Take it with you](/docs/take), or [Live USB](/docs/usb) for a stick that starts a computer.

## Reference

Downloads go only into the archive, and only when you ask. A scan reports what it finds. It does not rename, move, or delete. The Programs page, or `ia run`, starts a model you already stored, on this computer, and records the address. Talk to that address from Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client. Search looks up a passage in the books on the same drive.

The full shelf is the large-computer model plan plus the whole library. That is about 1.8 TB of models and about 4.6 TB of books and data. Use a drive of at least 8 TB. `unlimited` is a different choice: every downloadable catalog item that fits the disk you name. It is not another name for the 8 TB shelf.

Paths inside the archive use forward slashes, so a copied archive still resolves on Windows, macOS, and Linux. A Hugging Face token stays in the environment (`HF_TOKEN` or `HUGGING_FACE_HUB_TOKEN`). Do not put it in the settings file.

The archive is one directory you choose. Inside it:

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
