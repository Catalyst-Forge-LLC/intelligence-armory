---
title: Introduction
---

**Intelligence Armory** (`ia`) is a local, offline-first tool for keeping a personal archive of open-weights models, the runtimes that run them, and the offline knowledge packs that sit beside them. It is installable from this repository. It is sized to a drive you choose, up to an 8 TB plan: K3 plus the 128 GB Practical model plan fits that budget on the bundled December 2026 seed.

It answers four questions from plain files on disk: what is already here, what is worth keeping for this machine, did the bytes arrive intact, and can the stack still be installed if the upstream disappears.

It does not run chat, fine-tune, quantize, or delete anything it finds. `ia run` launches an archived llama-server or the archive Ollama on loopback and records the endpoint. It is not an inference engine. Duplicate cleanup is reported. Downloads go only into the armory root, and only when you ask.

## One directory

You pick the root, for example `S:/IntelligenceArmory` or `~/IntelligenceArmory`.

```text
armory.json            roots, hardware preset, budget, catalog sources
catalog.json           merged catalog
catalog.local.json     your overrides; sync never overwrites this
packs.json             knowledge packs (ia.packs/1), separate from the models
plan.json              current selection
queue.json             download jobs
runs.json              processes ia has launched
endpoints.json         remote OpenAI-compatible servers you registered
weights/               models
runtimes/              binaries, mirrors, wheels
knowledge/             ZIM, docs, datasets, maps, dumps
indexes/semantic.sqlite   optional sqlite-vec leads and citations
manifests/SHA256SUMS   hash, size, relative path
```

Paths inside the armory are forward-slash and relative when they can be, so a copied root still resolves on Windows, macOS, or Linux. A Hugging Face token stays in the environment (`HF_TOKEN` or `HUGGING_FACE_HUB_TOKEN`), never in `armory.json`.

## What a selection is

The seed catalog is the 132-item December 2026 survey. With masters kept and a 5 TB budget, the 128 GB Practical preset selects **1.81 TB** (1,806,660,000,000 bytes). Knowledge is a second pass. K0 Pocket is **36.20 GB**. K3 Archive is **4.42 TB**. Packs are not model-catalog items: the model planner would treat a non-model as something to keep and rank it ahead of models.

The `unlimited` preset is every downloadable catalog item that fits the disk budget. It is not a second name for the 8 TB plan.

## Ideas borrowed from Lastbook

[Lastbook](https://lastbook.org/) keeps a curated offline library, a local model, and offline maps. Intelligence Armory is the archive you could build that kind of thing from. It does not ship Lastbook's chat, and it does not import Lastbook's library zip as a pack. The full credit is on [Credits](/docs/credits).

## Next

- [Getting started](/docs/getting-started): `pnpm install`, `pnpm ia init`, `pnpm dev`
- [Models and the Planner](/docs/models): presets and the 1.81 TB plan
- [Knowledge packs](/docs/packs): K0 through K3, Kiwix, Wikipedia
- [Live USB](/docs/usb): what was booted, and what was not
