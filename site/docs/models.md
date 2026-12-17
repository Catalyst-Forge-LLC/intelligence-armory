---
title: Models
---

## What

The planner writes a list of models and the programs that run them. The list matches one computer and one disk budget. The list is not a download.

The shelf is grouped by the job a model does: ask and draft, write code, read a page or a photo, hear and speak, make a picture or a video, and rank a search by meaning. The programs are stored beside the models.

A separate set of very small models is for a USB stick. That set is the [Go-bag](/docs/bag). It is not this plan.

Books and maps are a second list. They use the disk space left after the models. See [Knowledge packs](/docs/packs).

## What for

You want a model that answers with no account and no network. You want the program that runs it stored next to it, so a missing website does not take the runner with it. You want the original weights when you may need to rebuild a smaller copy later.

Original weights are the full files. `--masters keep` includes them, including originals too large to run entirely in memory. `--masters drop` leaves those oversized originals out. Copies that already fit stay either way.

## How

Open Planner. Pick the computer, then the list. Nothing downloads until you start the queue.

![Planner](/screenshots/planner.webp)

The planner for the archive on this computer.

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

| Plan | Use it when |
| --- | --- |
| `12gb` | The computer has about 12 GB of memory. |
| `24gb` | About 24 GB of memory. |
| `64gb` | About 64 GB of memory. |
| `128gb` | A large computer. The practical shelf. Also keeps some larger video and high-precision models that need part of the work to spill out of memory. |
| `unlimited` | You want every downloadable catalog item that fits the disk budget. |

On the smaller plans, pass `--masters keep` when you also want the original weights.

The Planner page on this site shows the same choices, and it can show a PowerShell or bash script. It does not run the script.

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
