---
title: Verify and licenses
---

## What

Three checks, in this order. Intact: do the files still match the record? Licensed: what may you redistribute, from the licenses already stored? Current: does the publisher have a newer snapshot?

## What for

You are about to trust a file, copy it onto a stick, or hand the archive to someone else. You need to know the bytes are the ones you saved, and which license travels with them. The freshness check is how you learn that a newer snapshot exists, without downloading it. Skip that check when you are offline. The files you hold stay as they are.

A checksum is a fingerprint of a file. If the file changes, the fingerprint changes.

## How

In the **Advanced** view, open Programs, then **Check that files are intact**. Record your files once. After that, **Check now** tells you if any were damaged or went missing.

For licenses and newer copies, open Inventory, then **Newer copies and licenses**. Reading the licenses works offline. Checking for newer copies goes online.

![Newer copies and licenses](/screenshots/updates.webp)

The license line is for the stick recipe when one is saved, otherwise the first models in the catalog.

## From the command line

You need an archive. For the first check, at least one download, or a baseline you choose to trust. For the third check, a network path to the publishers.

**1. Check the files.**

```bash
ia verify --json
ia verify --scope knowledge --quick
ia check ./wikipedia_en_all_nopic.zim
```

`ia verify` checks models, programs, and knowledge, and writes `logs/verify-last.json`.

| Exit code | Meaning |
| --- | --- |
| 0 | The check passed. |
| 1 | The command failed. |
| 3 | A checksummed file is missing or changed. |
| 4 | The download queue failed its checks before fetching. |

Extra files, partial downloads, and packs accepted on first download are reported. They do not by themselves set exit 3.

`ia check <file>` names the catalog item or pack. For a file under knowledge, the status is the same one verify uses: verified, trust on first download, changed, missing, partial, or unverified. Add `--hash` to re-check that pack.

**2. Set a baseline when you trust what is on disk.**

```bash
ia verify --baseline
```

An empty checksum list is not a failure, and it is not a clean baseline. The verdict is `not_baselined`, and the app says "Not recorded yet."

`--baseline` writes checksums for the files currently under models, programs, and knowledge, then verifies. It does not delete files. The web screen requires you to confirm before that rewrite.

`--quick` compares sizes and does not re-read file contents. `--sample` re-checks small files and one in sixteen larger files.

**3. Read the licenses.**

```bash
ia licenses
ia licenses --usb
ia licenses --write
```

To read the licenses for one library plan, pass `--tier`. The Pocket command is in Reference.

The command is read-only unless you pass `--write`.

| Flag | What it covers |
| --- | --- |
| (none) | What is on disk. |
| `--tier` | That library plan plus the model plan. Codes are in Reference. |
| `--from-plan` | The saved model plan. |
| `--usb` | The USB recipe. |
| `--all` | Both catalogs. |

The text groups items by license, prints the attribution, and marks licenses that are non-commercial, no-derivatives, share-alike, use-restricted, or not yet reviewed.

iFixit is CC BY-NC-SA 3.0. Map packs are ODbL. Credit OpenStreetMap contributors. Redistribute Gemma and Llama 3.2 in the USB go-bag only under their own terms. The other small go-bag models in that set are Apache-2.0 or MIT.

**4. Write the license files.**

```bash
ia licenses --write
```

This saves `NOTICE` and `ATTRIBUTION` in the archive root. `--usb` writes the same report `ia usb build` and `ia bag` write for that recipe.

Those files record the licenses. They do not grant them. Model weights keep their own licenses. The archive stores the license name and whether it still needs a human review. It does not grant a license.

**5. Ask if a newer snapshot exists.** This uses the network. It does not download.

```bash
ia packs outdated
ia packs outdated --queue
ia outdated
ia outdated --all
```

`ia packs outdated` asks the publisher about knowledge packs. `--queue` adds a new file name beside the one you have, when the update is a new name. A same-name file, a dataset revision, a source mirror, or a map extract is reported and not queued. Rebuild a map extract with [Offline maps](/docs/maps).

`ia outdated` checks the saved model plan and the programs. `--all` checks the whole model catalog. It does not queue. A newer release is reported against the pinned catalog entry.

When the network fails, the command prints `Offline. Upstream was not checked.` and leaves the previous report in place. The web screen can show an update badge from that file. The page itself does not contact the publisher.

A pack whose publisher did not ship a checksum this tool can use is "trust on first download" when the recorded fingerprint still matches. That is not a failure. Protomaps is one of these publishers.

## Reference

Pocket is `K0`. Practical is `K1`. Deep is `K2`. Archive is `K3`.

```bash
ia licenses --tier K0
```

Publishers the freshness check knows:

- Kiwix books: the download directory, then the library feed if the directory does not answer.
- Regional street maps: the publisher's directory, for a newer dated file of a region you added.
- World map: the Protomaps build list. An extract is compared and not queued.
- Place-name files and other GitHub release files: the latest release.
- Hugging Face datasets: the published revision.
- Go source: the Go download list.

Previous reports sit at `logs/freshness-packs.json` and `logs/freshness-catalog.json`.
