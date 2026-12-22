---
title: Offline maps
---

## What

Maps stay on the drive. The world overview is bundled. Street maps are not. You name the regions.

The library ladder carries the world map in steps: Pocket is zoomed out, Practical is closer, Deep is the full world map, Archive is the raw planet file. From Practical up, each region you save adds a street map for that area.

## What for

The network is down. You need a coast, a city, or the block you live on. You do not want the viewer to call out for a tile while you pan.

The Maps page does the same search-and-add as the commands below. The credit line reads `© OpenStreetMap contributors`. The data is the Open Database License (ODbL). Leave that credit in place.

## How

In the **Advanced** view, open Maps. Add home and the places you travel. Their street maps join your plan, and download when you start the queue.

![Maps before a map is packed, with Monaco saved](/screenshots/maps.webp)

Monaco is saved. The street tiles are not on disk yet.

**Cut one map out of the planet file** shows a command that fetches only the zoom levels you need. It does not download the planet.

![Extract command](/screenshots/maps-extract.webp)

The command for the pocket world map. It reads only the zoom levels it needs from the saved planet build.

## From the command line

**1. Find the region, then save it.** The name is a path: a country, or a state.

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

**5. Or build that world map from the archived map build.** This reads the zoom levels you need from the saved map build. It does not download the whole planet.

```bash
ia maps extract pmtiles:protomaps-world-z8
ia maps list
```

`--dry-run` prints the command and does not write.

**6. Download the regions you saved.** From Practical up, `ia packs queue` includes them. Queueing does not download. The Practical command is in Reference.

**7. Build the place index, then search.** You need the place-name pack and Node.js 22.13 or newer.

```bash
ia maps index
ia maps search "10 downing"
```

The same search is the assistant tool `ia_maps_search`.

An empty archive shows the extract command on the Maps page instead of a map.

The place index is older than the 2026 map tiles. You get places and streets. You get door numbers only where that file has them. The command does not download. If the index has not been built, the search exits with code 1.

`ia search` does not query maps. Use `ia maps search`.

## Reference

Pocket world map: Protomaps build `20261214`, zoom 0–8, about 570 MB. Practical world map: zoom 0–10, about 3.8 GB. Deep world map: about 140 GB. Those sizes do not include regions you add. Practical is `K1`.

```bash
ia packs queue --tier K1 --dry-run
ia packs queue --tier K1
ia queue start
```

A region id is a Geofabrik path, such as `europe/france` or `north-america/us/ohio`. `ia maps regions add` follows the publisher's moving link to a dated file and stores the address, checksum, size, and bounds in `armory.json`. It does not download. None are saved until you add one.

`ia maps index` reads the place-name tables into `knowledge/maps/geocoder.sqlite`. Pocket has the top 100,000 places. Practical has the full place list and the 2019 house-number file.

Tiles are served from the archive through `GET /api/maps/tiles`. The drawing style, fonts, and icons ship with the screen, so the viewer does not call out for them. A path outside the archive is rejected.

Node may print `ExperimentalWarning` while it builds the index. The command succeeded when the exit code is 0. With `--json`, the normal output is still one JSON document.
