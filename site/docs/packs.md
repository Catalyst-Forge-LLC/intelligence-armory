---
title: Knowledge packs
---

Packs are a second catalog, `ia.packs/1`, in `packs.json`. They are not model-catalog items. Tiers include the ones below them. A later pack can set `supersedes` to the id it replaces: Wikipedia with images replaces the text-only file, which replaced the intro file.

```bash
ia packs list --tier K1
ia packs plan --tier K0 --budget 8tb
ia packs queue --tier K0 --dry-run
ia packs queue --tier K0
ia packs import ./wikipedia_en_all_nopic.zim
```

`ia packs list --tier K1` shows packs introduced in that tier. `ia packs plan --tier K1` is the cumulative set. The plan prints each selected size, the knowledge total, and the combined total of that selection plus the current model plan, against the drive budget. The model plan is `plan.json` when it has a selection. Otherwise IA computes the active preset in memory and does not write `plan.json`. Packs fit into the bytes left after the models.

## Tiers

Bundled totals from the 2026-12-14 seed, with an open budget. Byte counts are the ones `TOOL_FACTS.md` records.

| Tier | Name | Bundled total | Bytes |
| --- | --- | --- | --- |
| K0 | Pocket | 36.20 GB | 36,196,816,151 |
| K1 | Practical | 455.02 GB | 455,017,386,337 |
| K2 | Deep | 1.62 TB | 1,623,305,240,296 |
| K3 | Archive | 4.42 TB | 4,415,634,972,474 |

K3 plus the 128 GB Practical model plan (1.81 TB, masters kept, 5 TB model budget) fits an 8 TB drive budget.

### K0 Pocket

The go-bag: Wikipedia intros, Wikivoyage, ready.gov, MedlinePlus, mdwiki, Wikipedia Medicine, iFixit, Appropedia, energypedia, a small water pack, Low-tech Magazine's solar site, DevDocs, MDN, Python, SQLite, Rust, and PostgreSQL docs, Zeal 0.9.2 source, man pages, Arch Wiki, OWASP, OpenWrt, tldr-pages, a zoom 0–8 world map, and OSMNames top 100k.

36.20 GB leaves room on a 64 GB stick for llama.cpp and one small model. Medical packs record the snapshot date. They are reference text, not advice. iFixit is CC BY-NC-SA 3.0 and is badged non-commercial and share-alike. Map packs are ODbL and credit OpenStreetMap contributors.

### K1 Practical

Wikipedia text, sister projects, LibreTexts, Stack Exchange, Gutenberg PR+PS+Q, FineWeb-Edu 10BT, Wikipedia parquet, OpenWebMath, instruction sets, language and OS git mirrors, Go 1.27.5 source, a zoom 0–10 world map, Luxembourg, Rhode Island, and New Zealand tiles, those Geofabrik PBFs, and OSMNames streets and house numbers.

### K2 Deep

Wikipedia with images, full Gutenberg ZIM, Survivor Library, Protomaps planet, FineWeb-Edu 100BT, Cosmopedia v2, and The Stack v2 dedup.

### K3 Archive

FineWeb-Edu 350BT, Gutenberg rsync, Comma v0.1, peS2o, OSM planet, and TED.

## Kiwix and Wikipedia

ZIM files live under `knowledge/zim/`. [Kiwix](https://kiwix.org/) is how you read them. `ia kiwix` serves packs already on disk with `kiwix-serve` from `runtimes/bin`, and only after that binary matches `manifests/SHA256SUMS`. A binary on `PATH` is not used. The listen address is `127.0.0.1`. The default port is 8080.

```bash
ia queue add http:kiwix.org/kiwix-tools
ia kiwix --pack zim:wikipedia_en_all_mini --dry-run
ia kiwix
ia kiwix --stop
```

Kiwix filenames carry a month. The seed stores the newest match from each directory on 2026-12-14, plus the directory and the filename prefix. `pickLatestName` keeps the greatest snapshot token, so `2026-12b` beats `2026-12a`.

`ia search` asks a running `kiwix-serve` one book at a time (`/search?format=xml`). The citation is a loopback URL. See [Search](/docs/search).

## Queue, import, and estimates

`ia packs queue` adds jobs. It does not download. HTTP packs resume from `dest.partial`. On completion IA fetches the publisher's `.sha256` when the pack has one, or the `.md5` when that is what was published, and records the file only when the hash matches. A mismatch leaves the file in place and marks the job failed.

`ia packs import` copies a file or directory into `knowledge/` when the name and size match a pack. A mismatch leaves the source where it is. A Lastbook library zip does not match a pack.

The Gutenberg main collection is an rsync job. rsync is not included with Windows; WSL can run it. Dataset packs use `hf download --repo-type dataset` at a pinned revision. Gated packs, including The Stack v2, fail preflight until `HF_TOKEN` is set.

A few sizes are still estimates (`bytes_estimated`): the DevDocs and long-tail Stack Exchange indexes round to KiB/MiB/GiB, git mirrors use the GitHub repository size, and The Stack v2 uses Hub `usedStorage`.

`packs.local.json` hides ids, overrides fields, or adds private packs. `ia packs sync` uses the same ed25519 check as catalog sync and never writes `packs.local.json`.
