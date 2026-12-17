---
title: Credits
---

## What

This page says whose work you are holding. A credit is not a license.

## What for

You are about to copy the archive, publish a selection, or explain where an idea came from. `NOTICE` and `ATTRIBUTION` record the licenses of the selection you made. They do not grant those licenses. They do not relicense Lastbook, and they do not relicense model weights. Weights and packs keep their own terms. `ia licenses` prints the record. See [Verify and licenses](/docs/verify).

## How

Read the names below. When you need the license list for a selection, run `ia licenses`. Pass `--write` to save `NOTICE` and `ATTRIBUTION`.

### Lastbook

[Lastbook](https://lastbook.org/) is a free, offline survival and rebuild app. It keeps a curated library on the device, a local model for chat, and offline maps with searchable places and street addresses (OpenStreetMap).

Three ideas are borrowed:

1. A library sized to the device.
2. A local model beside it.
3. Maps that find places without calling a tile service.

Intelligence Armory is the archive. It does not ship a chat product. `ia packs import` copies in a Kiwix book you already have when the file name and size match a pack. Lastbook's own library file is not a Kiwix book. Import leaves it where it is.

### Kiwix, and the books

[Kiwix](https://kiwix.org/) reads the packaged books in the knowledge folder. `ia kiwix` runs the archived reader, on this computer only.

[Internet-in-a-Box](https://internet-in-a-box.org/) packages Kiwix and other offline content for a local network. Intelligence Armory keeps the files, with their licenses and checksums, on the same disk as the models. It does not become a network distribution.

Wikipedia and the other books keep the license recorded on the pack. Medical packs are reference text. iFixit is CC BY-NC-SA 3.0.

### Maps

Map data is OpenStreetMap, Open Database License (ODbL). Credit OpenStreetMap contributors. The map page says so.

Tiles are read from disk: a world overview, and detailed street maps for the regions you choose (your home, places you travel). Place search uses a place-name list older than the 2026 tiles. The drawing style ships with the screen, so the viewer does not call a tile service.

### ollanet

`ia endpoints` prints hosts and aliases in the shape [ollanet](https://ollanet.dev) stores. Copy them into ollanet. ollanet does not read the archive's endpoint file. A Kiwix run is left out of that list. Kiwix serves books, not models.

### This project

Built by [Catalyst Forge LLC](https://www.catalystforge.com). The rest of the shelf is at [catalystforge.com/tools](https://catalystforge.com/tools/). The family line is: find what matters, then forge it.

The tool is MIT. Model weights and knowledge packs keep their own licenses.
