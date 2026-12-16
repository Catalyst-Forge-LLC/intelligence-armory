---
title: Offline maps
---

Maps stay on disk. The viewer does not call a tile CDN.

K0 carries a zoom 0–8 world PMTiles extract of the pinned Protomaps build `20261214` (566,227,011 bytes, measured with pmtiles 1.31.2). K1 replaces it with zoom 0–10 (about 3.8 GB, from `pmtiles extract --dry-run`) and adds full-zoom extracts for Luxembourg, Rhode Island, and New Zealand. K2 replaces the world extract with the planet file. The planet can name only one predecessor, so the regional extracts stay in that plan. They are small next to 140 GB.

Geofabrik PBFs for the same three areas are pinned to the dated file `-261215` (2026-12-15), with the publisher md5. `-latest` is not the URL, because it moves. OpenStreetMap planet uses the stable name `planet-latest.osm.pbf`.

```bash
ia packs queue pmtiles:protomaps-world-z8
ia queue start
ia maps extract pmtiles:protomaps-world-z8
ia maps list
ia maps index
ia maps search "10 downing"
```

`ia packs queue` then `ia queue start` runs `pmtiles extract` against the pinned build. It range-reads. It does not download the planet. The `pmtiles` binary is [go-pmtiles](https://github.com/protomaps/go-pmtiles/releases). `ia maps extract <pack-id>` runs that one command directly. `--dry-run` prints the argv and does not write.

## The page

The Maps page uses MapLibre GL. The style, glyphs, and sprites are files in this repo (`apps/web/static/map-assets`). PMTiles are read from the armory through `GET /api/maps/tiles`, which answers HTTP range requests. An empty armory shows the `ia maps extract` command instead of a map.

The corner line is `© OpenStreetMap contributors`. The data is ODbL. Attribution on the packs is `OpenStreetMap contributors`, license id `odbl-1.0`.

## Search is a gazetteer, not a tile server

Place and address search is a SQLite FTS5 index, not Photon or Nominatim. Those need Elasticsearch or Postgres. `ia maps index` reads an OSMNames TSV (the top 100k in K0, the planet gazetteer and the 2019 house-number file in K1) into `knowledge/maps/geocoder.sqlite`. `ia maps search` and the MCP tool `ia_maps_search` query it.

The gazetteer is older than the 2026 tiles: places and streets, with door numbers only where that file has them. Building the index needs Node 22.13 or newer, for `node:sqlite`. Node prints an ExperimentalWarning for `node:sqlite` on stderr. With `--json`, stdout is still one JSON document. Exit 1 when the index has not been built. A path outside the armory is rejected. The command does not download.

`ia search` does not query map packs. This index is the one that does.
