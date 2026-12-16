---
title: Go-bag
---

`ia bag` copies one selection out of the armory: the models, runtime, and knowledge packs that fit a target, then checks the copy. The selection is the same planner `ia usb plan` uses. Paths inside the bag match the armory, so a later `ia usb build --bag` can use the folder as the image payload.

The copy is not a bootable image. Burning a stick is [Live USB](/docs/usb). This command only writes a folder.

```bash
ia bag plan --tier K0 --stick 64gb
ia bag --tier K0 --to /path/to/bag --stick 64gb
ia bag verify --to /path/to/bag
ia usb build --bag /path/to/bag
```

## How the size is chosen

`--stick` keeps the live-image reserves (Debian, or the base you pass), so the files are the ones that fit that stick. `--budget 500mb` sizes to that many bytes and reserves only the runner and filesystem slack, not a rootfs. `ia bag --tier K0 --to E:/` with no stick and no budget uses the free space on that filesystem.

`ia bag plan` writes `bag.json` (`ia.bag/1`) in the armory. The `recipe` field is an `ia.usb.recipe/1` document. Plan does not copy and does not download.

## What lands in the folder

- The selected files, at the same relative paths as the armory
- `SHA256SUMS` in the armory manifest format (sha256, size, relative path)
- `README.md`, `start.sh`, and `start.ps1` (the runner listens on `127.0.0.1`)
- `NOTICE` and `ATTRIBUTION`, from the license id, attribution, and review flag already recorded on each item
- `bag.json` (`ia.bag/1`), which holds the USB recipe

`NOTICE` and `ATTRIBUTION` are the same files `ia licenses --write --usb` and `ia usb build` write for this recipe. They record licenses. They do not grant them. Medical packs, when the selection includes one, are named in the README as reference text.

A file that is already at the destination and hashes the same is left in place. Nothing is deleted. If a selected file is not in the armory, the command stops before copying. The command also refuses to write onto the armory root. `--dry-run` prints the plan and does not copy.

`ia bag verify` re-hashes the files named in that folder's `SHA256SUMS`. Exit 3 when a checksummed file is missing or changed. Extra files are left alone.

## A small try, from the repo docs

430 MB is enough for a local stand-in file, the runner, and the SQLite doc zip (about 12 MB in the catalog). The Wikipedia ZIM and the go-bag GGUFs are larger than the space left, so they stay in the armory. `ia bag plan --stick 16gb` shows the three chat GGUFs a 16 GB live image would select, without copying them.

```bash
pnpm ia init --root /tmp/ia-bag
mkdir -p /tmp/ia-bag/weights/loose /tmp/ia-bag/runtimes/bin/llama.cpp /tmp/ia-bag/knowledge/doc-bundle/sqlite-doc
printf 'gguf-bytes' > /tmp/ia-bag/weights/loose/pocket.gguf
printf '#!/bin/sh\necho llama\n' > /tmp/ia-bag/runtimes/bin/llama.cpp/llama-server
printf 'sqlite-docs' > /tmp/ia-bag/knowledge/doc-bundle/sqlite-doc/sqlite-doc-3550000.zip
pnpm ia bag --tier K0 --budget 430mb --models 0 \
  --model-file weights/loose/pocket.gguf \
  --to /tmp/ia-go-bag --root /tmp/ia-bag
```

K0 itself is 36.20 GB. That is the pocket tier, not this 430 MB fixture.
