---
title: Offline maps
---

Keep maps on the drive. Find a place and read the streets with no tile service and no internet.

No street map is bundled. You choose the regions: your home, and places you travel.

## What you need

- An archive. See [Getting started](/docs/getting-started).
- For place search, the place-name pack, and the same Node.js the rest of the tool requires (22.13 or newer).

## What this gives you

- **Pocket.** A world map, zoomed out. Countries and coasts.
- **Practical.** A closer world map, and a place index with streets and house numbers. From this tier up, each region you have saved adds a street map and the source file for that area.
- **Deep.** The full world map. Regions you saved stay.
- **Archive.** The OpenStreetMap planet file, the raw map data.

The Maps page draws from files in the archive. Search for a country or a state there and add it. That is the same choice as the commands below. The credit line reads `© OpenStreetMap contributors`. The data is the Open Database License (ODbL). Leave that credit in place.

## Why it matters

A world overview is small enough to carry. Street detail is for the places you name. You do not download a tile as you pan.

## What to do

**1. Find the region, then save it.** The id is a path: a country, or a state.

```bash
ia maps regions search france
ia maps regions add europe/france
```

`add` records the region. It does not download the map. With no region saved, the planner tells you to add your home region.

**2. Or save it while you write a plan.** Repeat `--region`, or pass a comma-separated list.

```bash
ia plan --region europe/france
ia usb plan --stick 32gb --region europe/france
```

`ia plan --region` is the same save as `ia maps regions add`. `ia usb plan --region` includes the region on a stick when it fits that stick's library.

**3. List what you saved, or drop one.** Remove drops the choice. Files already downloaded stay on disk.

```bash
ia maps regions list
ia maps regions remove europe/france
```

**4. Get the world map.**

```bash
ia packs queue pmtiles:protomaps-world-z8
ia queue start
```

**5. Or build that world map from the archived map build.** This fetches the zoom levels you need. It does not download the whole planet.

```bash
ia maps extract pmtiles:protomaps-world-z8
ia maps list
```

`--dry-run` prints the command and does not write.

**6. Download the regions you saved.** From Practical up, `ia packs queue` includes them. Queueing does not download.

```bash
ia packs queue --tier K1 --dry-run
ia packs queue --tier K1
ia queue start
```

**7. Build the place index, then search.**

```bash
ia maps index
ia maps search "10 downing"
```

The same search is the assistant tool `ia_maps_search`.

An empty archive shows the extract command on the Maps page instead of a map.

## Caution

The place index is older than the 2026 map tiles. You get places and streets. You get door numbers only where that file has them. The command does not download. If the index has not been built, the search exits with code 1.

`ia search` does not query maps. Use `ia maps search`.

Node may print `ExperimentalWarning` while it builds the index. The command succeeded when the exit code is 0. With `--json`, the normal output is still one JSON document.

## Reference

Pocket world map: Protomaps build `20261214`, zoom 0–8, about 570 MB. Practical world map: zoom 0–10, about 3.8 GB. Deep world map: about 140 GB. Those sizes do not include regions you add.

A region id is a Geofabrik path, such as `europe/france` or `north-america/us/ohio`. `ia maps regions add` follows the publisher's moving link to a dated file and stores the address, checksum, size, and bounds. It does not download. Saved regions live in `armory.json`. None are saved until you add one.

`ia maps index` reads the place-name tables into `knowledge/maps/geocoder.sqlite`. Pocket has the top 100,000 places. Practical has the full place list and the 2019 house-number file.

Tiles are served from the archive through `GET /api/maps/tiles`. The drawing style, fonts, and icons ship with the screen, so the viewer does not call out for them.

A path outside the archive is rejected.
