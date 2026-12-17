---
title: Knowledge packs
---

Knowledge packs are the books, manuals, maps, and source you can read with the network off. They are a separate list from the models. Each tier includes the tiers below it. Where a larger pack continues a smaller one, the plan keeps the larger pack.

## What you need

- An archive, and a model plan if you want the combined size checked against one drive.
- Disk space for the tier you choose.
- For a few large text collections, a Hugging Face token in the environment: `HF_TOKEN`.

## What this gives you

### Pocket (K0)

The bag. Use it on a plane, in a car, or on a stick.

- Wikipedia, introductions only
- Wikivoyage, for travel
- ready.gov, for emergency preparedness
- Medical reference: MedlinePlus, a clinical wiki, and Wikipedia's medicine pages
- Repair (iFixit), low-tech how-to (Appropedia), energy (energypedia), water and sanitation, and Low-tech Magazine's solar site
- Programming and system manuals: DevDocs, MDN, Python, SQLite, Rust, PostgreSQL, man pages, the Arch Wiki, OpenWrt, OWASP, tldr pages, and the source for Zeal (an offline documentation browser)
- A world map, zoomed out, and a short list of place names

### Practical (K1)

The working library.

- Full English Wikipedia as text, plus Wiktionary, Wikibooks, Wikisource, Wikiquote, and Wikiversity
- LibreTexts
- Stack Exchange, including the large programming sites and a bundle of the smaller ones
- A selection of Project Gutenberg (literature and science)
- Samples of educational web text, math text, and question-and-answer sets used to train assistants
- Source for major languages and for Linux
- A closer world map, and a place index with streets and house numbers
- Street maps for regions you add (your home, places you travel). They are not in the bundled Practical total. See [Offline maps](/docs/maps).

### Deep (K2)

The long library.

- Wikipedia with images
- Project Gutenberg in full, as a Kiwix book
- Survivor Library
- The full world map
- Larger text and code collections for study

### Archive (K3)

The warehouse.

- The largest educational web-text sample in the catalog
- The main Project Gutenberg collection
- Further research text collections
- The OpenStreetMap planet file
- TED talks

## Why these

Pocket is what you grab when you leave. Practical is the library you work from. Deep adds pictures, the long book scan, and the full world map. Archive keeps the bulk sources.

A larger Wikipedia replaces the smaller one, so you do not store both. The same rule covers the Gutenberg selection, the web-text samples, the world maps, and the place-name list. Street maps you added stay when you move up to the full world map.

## What to do

**1. List what one tier adds.**

```bash
ia packs list --tier K1
```

**2. Plan the full set through that tier.** The report shows each size, the library total, and the total with the current model plan, against the drive budget.

```bash
ia packs plan --tier K0 --budget 8tb
```

**3. Queue, then download.**

```bash
ia packs queue --tier K0 --dry-run
ia packs queue --tier K0
ia queue start
```

**4. If you already have a matching file, copy it in.** The name and size must match a pack. A mismatch leaves the file where it is.

```bash
ia packs import ./wikipedia_en_all_nopic.zim
```

## Read the books

Kiwix is the reader. Serve the books you have already downloaded:

```bash
ia queue add http:kiwix.org/kiwix-tools
ia kiwix --pack zim:wikipedia_en_all_mini --dry-run
ia kiwix
ia kiwix --stop
```

The reader listens only on this computer, on port 8080. It runs only after the archived Kiwix program matches the checksum list. A Kiwix program found elsewhere on the machine is not used.

Search is in [Search](/docs/search). Maps are in [Offline maps](/docs/maps).

## Caution

Queueing does not download. `ia queue start` does.

Medical packs are reference texts. They record the date of the snapshot. They are not medical advice.

iFixit is CC BY-NC-SA 3.0. Share it only under that license, and not for commercial use. Map data is under the Open Database License (ODbL). Credit OpenStreetMap contributors.

Some datasets are gated. Set `HF_TOKEN` before you queue them. The Stack, in Deep, is one of these.

The full Gutenberg collection is copied with rsync. Windows does not include rsync. Use WSL.

Lastbook's own library file is not a Kiwix book. Import leaves it where it is.

## Reference

Bundled totals from the December 2026 seed, with an open budget:

| Tier | Name | About |
| --- | --- | --- |
| K0 | Pocket | 36 GB |
| K1 | Practical | 454 GB |
| K2 | Deep | 1.6 TB |
| K3 | Archive | 4.4 TB |

Archive plus the large-computer model plan (about 1.8 TB, original weights kept, 5 TB model budget) fits an 8 TB drive. Regions you add are not in these totals.

`ia packs plan` uses the saved model plan when one exists. Otherwise it computes the active model plan in memory and does not write that plan.

`packs.local.json` hides packs, overrides fields, or adds private packs. `ia packs sync` checks a signature, the same way catalog sync does, and never writes `packs.local.json`.

Kiwix file names carry a month. The seed stores the newest match found on 14 December 2026. A later letter in the same month wins.

On download, the tool fetches the publisher's checksum when one was published, and records the file only when it matches. A mismatch leaves the file in place and marks the job failed. Dataset packs download at a pinned revision.
