---
title: Go-bag
---

## What

A go-bag is one selection copied out of the archive: the models, the program, and the knowledge packs that fit a target. The copy is checked as it is written. The copy is not a bootable stick. To write one, follow [Live USB](/docs/usb). The layout matches the archive, so a later USB build can pack that copy onto the stick.

To copy whatever you already have to another drive from the app, use [Take it with you](/docs/take). A go-bag is a fixed selection of small models, for scripts and for building a stick.

## What for

The full shelf does not fit in a bag. You are taking a laptop on a plane, or leaving a copy on a machine you will not administer. You want the small models, the program that runs them, and as much of Pocket as fits.

| Target | What fits |
| --- | --- |
| 16 GB stick | Three small chat models: Qwen2.5-7B Instruct, Qwen3-4B, and Phi-4-mini. |
| 64 GB stick | Those three, the small embedding model, and the pocket Wikipedia. |

Inside the copy: the selected files, a checksum list, a short readme and start scripts, `NOTICE` and `ATTRIBUTION` for this selection, and a recipe the USB build can read. The server listens only on this computer. The license files record licenses. They do not grant them. Medical packs, when the selection includes one, are named in the readme as reference text.

## How

In **Advanced**, open **Take it**, then **Small bag**. Pick 16, 32, or 64 GB. The case shows the models and books that fit. **Check it** says whether they’re all on this computer. Copying is the command below.

![A 16 GB bag, laid out](/screenshots/bag.webp)

A 16 GB bag: the same small models a stick would carry.

## From the command line

The selected files must already be in the archive. If one is missing, the command stops before it copies. The destination cannot be the archive itself.

**1. See what fits.** This writes the recipe in the archive. It does not copy and does not download. The Pocket command is in Reference.

**2. Copy.** See Reference for the Pocket copy command.

**3. Check the copy.**

```bash
ia bag verify --to /path/to/bag
```

**4. Build a stick from that copy later, if you want one.**

```bash
ia usb build --bag /path/to/bag
```

`--stick` reserves room for the live system, then keeps the files that fit that stick. `--budget` sizes to the budget you pass and does not reserve an operating system.

A file already at the destination with the same checksum is left in place. Nothing is deleted. `--dry-run` prints the plan and does not copy.

`ia bag verify` exits 3 when a checksummed file is missing or changed. Extra files are left alone.

Redistribute Gemma and Llama 3.2 in this set only under their own terms. The other small models in the set are Apache-2.0 or MIT.

## Reference

Pocket is `K0`.

```bash
ia bag plan --tier K0 --stick 64gb
ia bag --tier K0 --to /path/to/bag --stick 64gb
ia bag --tier K0 --to E:/
```

`ia bag --tier K0 --to E:/` with no stick and no budget uses the free space on that drive.

`ia bag plan` writes `bag.json` in the archive. The recipe inside it is the same document `ia usb plan` writes (`ia.usb.recipe/1` inside `ia.bag/1`).

Pocket is about 37 GB. A 16 GB stick does not hold that library. It holds the three chat models. Use 64 GB when you want the pocket books as well.

The small stick models are a separate list from the large-computer plan (about 1.8 TB).

`NOTICE` and `ATTRIBUTION` match the files `ia licenses --write --usb` and `ia usb build` write for this recipe.
