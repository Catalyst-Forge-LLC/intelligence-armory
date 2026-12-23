---
title: Knowledge packs
---

## What

Knowledge packs are the books, manuals, maps, and source code in the archive. They are a separate list from the models, so a large encyclopedia does not crowd a model off the disk.

The library is a ladder. Each rung includes the ones below it. Where a larger pack continues a smaller one, the plan keeps the larger pack.

1. **Pocket.** Short reference, emergency pages, repair manuals, and a zoomed-out world map. About 37 GB.
2. **Practical.** Full English Wikipedia as text, programming answers, and a closer map. About 495 GB. Street maps for regions you add are extra.
3. **Deep.** Wikipedia with images, the full book scan, and the full world map. About 1.8 TB.
4. **Archive.** The bulk sources those smaller packs are drawn from, including the OpenStreetMap planet file. About 4.6 TB.

## What for

Pocket is for a plane, a car, or a stick. Practical is for work with no network: Wikipedia, textbooks, programming answers, and a closer map. Deep is for the long read and the full world map. Archive is for keeping the sources those smaller packs come from, after a publisher goes offline. After a pack is on disk, Search looks up a passage and names the source. The books are there to use.

Medical packs are reference texts. They record the date of the snapshot. They are not medical advice.

## How

In the **Advanced** view, open Inventory. Steel plates are files you have, and yellow is what’s still in the queue. Press one to see what it’s good for.

![Inventory, with models on the left and the library on the right](/screenshots/home.webp)

An armory with a few files still to download.

You need an archive, disk space for the rung you choose, and, for a few large text collections, a Hugging Face token in the environment. Hugging Face is the site those collections come from. The token is `HF_TOKEN`.

1. Open Planner. The library and the models share the same drive.
2. Pick Pocket, Practical, Deep, or Archive.
3. Add the plan to the queue. That does not download.
4. Open **Downloads**. Confirm, then start.

If you already have a matching file, Inventory can adopt it. The name and size must match a pack. A mismatch leaves the file where it is.

### Pocket

- Wikipedia, introductions only
- Wikivoyage, for travel
- ready.gov, for emergency preparedness
- Medical reference: MedlinePlus, a clinical wiki, the NHS guide to medicines, and Wikipedia's medicine pages
- For animals: WikiVet, a reference written for vets, and Pets Stack Exchange
- Repair (iFixit), low-tech how-to (Appropedia), energy (energypedia), water and sanitation, food, what to do after a disaster, and Low-tech Magazine's solar site
- Programming and system manuals: DevDocs, MDN, Python, SQLite, Rust, PostgreSQL, man pages, the Arch Wiki, OpenWrt, OWASP, tldr pages, and the source for Zeal (an offline documentation browser)
- A world map, zoomed out, and a short list of place names

### Practical

- Full English Wikipedia as text, plus Wiktionary, Wikibooks, Wikisource, Wikiquote, and Wikiversity
- LibreTexts
- For kids: Vikidia (an encyclopedia for ages 8 to 13), PhET science and math simulations, Simple English Wikipedia, Book Dash picture books, and Crash Course videos
- Stack Exchange, including the large programming sites and a bundle of the smaller ones
- A selection of Project Gutenberg (literature and science)
- Samples of educational web text, math text, and question-and-answer sets used to train assistants
- Source for major languages and for Linux
- A closer world map, and a place index with streets and house numbers
- Street maps for regions you add (your home, places you travel). They are not in the bundled Practical total. See [Offline maps](/docs/maps).

### Deep

- Wikipedia with images
- Project Gutenberg in full, as a packaged book the reader can open
- Survivor Library
- Khan Academy, about 180 GB of video lessons
- The full world map
- Larger text and code collections for study

### Archive

- The largest educational web-text sample in the catalog
- The main Project Gutenberg collection
- Further research text collections
- The OpenStreetMap planet file
- TED talks

Kiwix is the reader for those packaged books. Search is in [Search](/docs/search). After the books are on disk, Search can start the reader on this computer.

Some collections, such as the ones on food and disasters, may be made of PDFs. You can open and read those, but Ask may not find what’s inside them.

Khan Academy opens in the same reader as the other books. It has the videos, but it can’t mark exercises or keep track of progress. It’s CC BY-NC-SA, so not for commercial use. Crash Course’s license wasn’t confirmed, so check before you share copies of it.

WikiVet is a reference written for vets, and Pets Stack Exchange is questions answered by other owners. Neither replaces a vet. WikiVet is CC BY-NC-ND 3.0 except where noted: share it unchanged, and not for commercial use.

iFixit is CC BY-NC-SA 3.0. Share it only under that license, and not for commercial use. Map data is under the Open Database License (ODbL). Credit OpenStreetMap contributors.

Some datasets need a Hugging Face token before you queue them. The Stack, in Deep, is one of these.

The full Gutenberg collection is copied with rsync, a file-copy tool. Windows does not include rsync. Use WSL, the Linux environment on Windows.

A zip that is not a listed pack is not copied. Import leaves it where it is.

## From the command line

The library names are Pocket, Practical, Deep, and Archive. Commands use short codes for those names. The codes and the exact flags are in [Reference](#reference).

**1. List what one rung adds.** The Practical command is in Reference.

**2. Plan the full ladder through that rung.** The report shows each size, the library total, and the total with the current model plan, against the drive budget. The Pocket command is in Reference.

**3. Queue, then download.** Queueing does not download. `ia queue start` does. The Pocket queue commands are in Reference.

**4. If you already have a matching file, copy it in.** The name and size must match a pack. A mismatch leaves the file where it is.

```bash
ia packs import ./wikipedia_en_all_nopic.zim
```

Serve the books you have already downloaded:

```bash
ia queue add http:kiwix.org/kiwix-tools
ia kiwix --pack zim:wikipedia_en_all_mini --dry-run
ia kiwix
ia kiwix --stop
```

The reader listens only on this computer, on port 8080. It runs only after the archived Kiwix program matches the checksum list. A Kiwix program found elsewhere on the machine is not used.

Queueing does not download. `ia queue start` does.

## Reference

The pack list is `ia.packs/1`, stored in `packs.json`. A later pack can set `supersedes` to the id it replaces. That is how a larger Wikipedia replaces the smaller one, and how the closer world map replaces the zoomed-out one. Street maps you added are not replaced when you move up to the full world map.

Bundled totals from the December 2026 seed, with an open budget. Regions you add are not in these totals.

| Rung | Code | About |
| --- | --- | --- |
| Pocket | K0 | 37 GB |
| Practical | K1 | 495 GB |
| Deep | K2 | 1.8 TB |
| Archive | K3 | 4.6 TB |

```bash
ia packs list --tier K1
ia packs plan --tier K0 --budget 8tb
ia packs queue --tier K0 --dry-run
ia packs queue --tier K0
ia queue start
```

Archive plus the large-computer model plan (about 1.8 TB, original weights kept, 5 TB model budget) fits an 8 TB drive.

`ia packs plan` uses the saved model plan when one exists. Otherwise it computes the active model plan in memory and does not write that plan.

`packs.local.json` hides packs, overrides fields, or adds private packs. `ia packs sync` checks a signature, the same way catalog sync does, and never writes `packs.local.json`.

Kiwix file names carry a month. The seed stores the newest match found on 14 December 2026. A later letter in the same month wins. The packaged books are ZIM files under `knowledge/zim/`.

On download, the tool fetches the publisher's checksum when one was published, and records the file only when it matches. A mismatch leaves the file in place and marks the job failed. Dataset packs download at a pinned revision.
