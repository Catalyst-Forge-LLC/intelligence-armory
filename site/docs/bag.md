---
title: Go-bag
---

Copy one selection out of the archive: the models, the program, and the knowledge packs that fit a target. Check the copy. Take the folder with you.

The folder is not a bootable stick. To burn one, follow [Live USB](/docs/usb). The layout matches the archive, so a later USB build can pack the folder onto the stick.

## What you need

- The selected files, already in the archive. If one is missing, the command stops before it copies.
- A destination that is not the archive itself.
- A size: a stick size, a budget, or the free space on the destination.

## What this gives you

A folder you can pick up and leave with.

- The selected files, at the same relative paths as the archive
- A checksum list for that folder
- A short readme and start scripts. The server listens only on this computer.
- `NOTICE` and `ATTRIBUTION` for this selection. They record licenses. They do not grant them.
- A recipe the USB build can read

Medical packs, when the selection includes one, are named in the readme as reference text.

| Target | What fits |
| --- | --- |
| 16 GB stick | Three small chat models: Qwen2.5-7B Instruct, Qwen3-4B, and Phi-4-mini. |
| 64 GB stick | Those three, the small embedding model, and the pocket Wikipedia. |

## Why it matters

The full shelf does not fit in a bag. This copy does. Use it for a laptop on a plane or a machine you will leave behind.

## What to do

**1. See what fits.** This writes the recipe in the archive. It does not copy and does not download.

```bash
ia bag plan --tier K0 --stick 64gb
```

**2. Copy.**

```bash
ia bag --tier K0 --to /path/to/bag --stick 64gb
```

**3. Check the copy.**

```bash
ia bag verify --to /path/to/bag
```

**4. Build a stick from that folder later, if you want one.**

```bash
ia usb build --bag /path/to/bag
```

## How the size is chosen

- `--stick` reserves room for the live system, then keeps the files that fit that stick.
- `--budget` sizes to the budget you pass and does not reserve an operating system.
- `ia bag --tier K0 --to E:/` with no stick and no budget uses the free space on that drive.

## Caution

A file already at the destination with the same checksum is left in place. Nothing is deleted. `--dry-run` prints the plan and does not copy.

The destination cannot be the archive root.

`ia bag verify` exits 3 when a checksummed file is missing or changed. Extra files are left alone.

Redistribute Gemma and Llama 3.2 in this set only under their own terms. The other small models in the set are Apache-2.0 or MIT.

## Reference

`ia bag plan` writes `bag.json` in the archive. The recipe inside it is the same document `ia usb plan` writes.

Pocket is about 36 GB. A 16 GB stick does not hold that library. It holds the three chat models. Use 64 GB when you want the pocket books as well.

The small stick models are a separate list from the large-computer plan (about 1.8 TB).

`NOTICE` and `ATTRIBUTION` match the files `ia licenses --write --usb` and `ia usb build` write for this recipe.
