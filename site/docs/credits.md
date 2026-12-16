---
title: Credits
---

Intelligence Armory records other people's work and, in a few places, borrows the shape of the idea. The license files say which is which. A credit here is not a license grant.

## Lastbook

[Lastbook](https://lastbook.org/) is a free, offline survival and rebuild app. It keeps a curated library on the device, a local model for chat, and offline maps with searchable places and street addresses (OpenStreetMap).

Those three ideas are the ones borrowed: an offline library sized to the device, a local model beside it, and maps that search places without calling a tile service. The Maps page is that maps idea for the armory. `ia packs import` adopts a Kiwix ZIM you already have when the file name and size match a pack.

Intelligence Armory is not Lastbook. It does not ship a chat product. Lastbook's own library is a zip of its books and guides, not a Kiwix ZIM, so that zip does not match a pack and is left where it is. `NOTICE` and `ATTRIBUTION` record the licenses of what you selected. They do not relicense Lastbook, and they do not relicense the weights.

## Kiwix, and the books

[Kiwix](https://kiwix.org/) reads the ZIM files under `knowledge/zim/`. `ia kiwix` runs `kiwix-serve` from the archived binary, on loopback. [Internet-in-a-Box](https://internet-in-a-box.org/) packages Kiwix and other offline content for a local network. IA keeps those files, with their sizes, licenses, and checksums, on the same disk as the models. It does not become a network distribution.

Wikipedia and the other ZIMs keep the license recorded on the pack. Medical packs are reference text. iFixit is CC BY-NC-SA 3.0.

## Maps

Map data is OpenStreetMap, ODbL, attribution `OpenStreetMap contributors`. The page says so. Tiles are Protomaps extracts and Geofabrik regional files, read from disk. Place search is OSMNames, which is older than the 2026 tiles. The style, glyphs, and sprites ship with the UI so the viewer does not call a tile CDN.

## ollanet

`ia endpoints` prints an `ollanet` object in the shape [ollanet](https://ollanet.dev) stores under `config.hosts`. ollanet does not read `endpoints.json`. You paste the hosts and aliases across. A Kiwix run is left out of that object on purpose.

## This project

Built by [Catalyst Forge LLC](https://www.catalystforge.com). The rest of the shelf is at [catalystforge.com/tools](https://catalystforge.com/tools/). The tagline on this site is the family line: find what matters, then forge it. MIT for the tool. Model weights and knowledge packs keep their own licenses. `ia licenses` is how you read the ones IA recorded.
