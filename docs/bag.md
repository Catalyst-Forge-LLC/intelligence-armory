# Go-bag

`ia bag` copies one selection out of the armory: the models, runtime, and knowledge packs that fit a target, then checks the copy. The selection is `planUsb`, the same planner `ia usb plan` uses. Paths inside the bag match the armory, so a later `ia usb build --bag` can use the folder as the image payload.

```bash
ia bag plan --tier K0 --stick 64gb
ia bag --tier K0 --to /path/to/bag --stick 64gb
ia bag verify --to /path/to/bag
ia usb build --bag /path/to/bag
```

`--stick` keeps the live-image reserves (Debian or the base you pass), so the files are the ones that fit that stick. `--budget 500mb` sizes to that many bytes and reserves only the runner and filesystem slack, not a rootfs. `ia bag --tier K0 --to E:/` with no stick and no budget uses the free space on that filesystem.

The copy writes:

- the selected files, at the same relative paths as the armory
- `SHA256SUMS` in the armory manifest format (sha256, size, relative path)
- `README.md`, `start.sh`, and `start.ps1` (the runner listens on `127.0.0.1`)
- `NOTICE` and `ATTRIBUTION` from the license id, attribution, and review flag already recorded on each item
- `bag.json` (`ia.bag/1`), which holds the USB recipe

A file that is already at the destination and hashes the same is left in place. Nothing is deleted. If a selected file is not in the armory, the command stops before copying. `ia bag verify` exits 3 when a checksummed file is missing or changed.

`NOTICE` and `ATTRIBUTION` are the same files `ia licenses --write --usb` and `ia usb build` write for this recipe. They record licenses. They do not grant them. Medical packs, when the selection includes one, are named in the README as reference text.

## Try it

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

430 MB is enough for the local file, the runner, and the SQLite doc zip (about 12 MB in the catalog). The Wikipedia ZIM and the go-bag GGUFs are larger than the space left, so they stay in the armory. `ia bag plan --stick 16gb` shows the three chat GGUFs a 16 GB live image would select, without copying them.
