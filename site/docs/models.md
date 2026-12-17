---
title: Models
---

The planner writes a list of models and programs that fit one computer and one disk budget. Use the list to run those models with the network off. The list is not a download.

## What you need

- An archive. See [Getting started](/docs/getting-started).
- The computer you will run on: a laptop, a large machine, or "keep everything that fits the disk."
- A disk budget.

## What this gives you

The catalog is a shelf of open models, grouped by the job they do. The planner keeps the files that fit the computer and the disk you name.

| Job | What you can do offline |
| --- | --- |
| General models | Ask, draft, and explain. Includes smaller models that run on a laptop. |
| Coding | Work on code without a hosted assistant. |
| Reading | Read a photo, a scanned page, or a screen. |
| Speech | Transcribe speech, and generate speech. |
| Pictures, video, music | Generate from the models you stored. |
| Search helpers | Rank passages by meaning. See [Search](/docs/search). |
| Programs and source | Run the models, and rebuild them if a download site is gone. |

A separate set of very small models is for a USB stick. That set is the [Go-bag](/docs/bag). It is not this plan.

Books and maps are a second list. They use the disk space left after the models. See [Knowledge packs](/docs/packs).

## Why these

You can store the files and run them with no account. Keep the original weights when you want the full file a smaller copy was made from. Store the program beside the model, so it still starts after a download site disappears.

Original weights are the full files. `--masters keep` includes them, including originals too large to run entirely in memory. `--masters drop` leaves those oversized originals out. Copies that already fit stay either way.

## What to do

**1. Write the plan.** This does not download.

```bash
ia plan --preset 128gb --budget 5tb --masters keep --json
```

**2. Add the jobs from that plan.**

```bash
ia queue add --from-plan
ia queue start --dry-run
```

**3. Download when the dry run looks right.**

```bash
ia queue start
```

To let setup read this machine, write the plan, and add the jobs in one step, use this instead of steps 1 and 2. It still does not download.

```bash
ia setup --preset 128gb --tier K1 --queue
ia queue start --dry-run
```

To see what a smaller computer would keep, without writing a plan:

```bash
ia fit 12 --json
```

## How to choose

| Plan | Use it when |
| --- | --- |
| `12gb` | The computer has about 12 GB of memory. |
| `24gb` | About 24 GB of memory. |
| `64gb` | About 64 GB of memory. |
| `128gb` | A large computer. The practical shelf. Also keeps some larger video and high-precision models that need part of the work to spill out of memory. |
| `unlimited` | You want every downloadable catalog item that fits the disk budget. |

On the smaller plans, pass `--masters keep` when you also want the original weights.

The Planner page on this site shows the same choices, and it can show a PowerShell or bash script. It does not run the script.

## Caution

A scan of disks you already have lists what is there. It does not rename, move, or delete.

## Reference

On the bundled December 2026 catalog, `ia plan --preset 128gb --budget 5tb --masters keep` selects about 1.8 TB.

`ia fit` prints and does not write a plan. `12`, `24`, `64`, and `128` use those plans. Any other number keeps files that fit in 85% of the gigabytes you pass. Cloud-only Ollama tags are left out. Their size is not a file you hold.

`catalog.local.json` can hide entries, change fields, or add private ones. A catalog update never writes that file.

```bash
ia catalog sync --file feed.json --sig feed.sig --public-key key.pem --accept
```

The sync checks a signature before it replaces `catalog.json`. Without `--accept` it prints the difference and changes nothing.

The web Planner and `ia plan` use the same rules. Run `ia plan --json` when you need the machine-readable list.
