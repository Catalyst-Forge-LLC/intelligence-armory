---
title: Verify, licenses, freshness
---

Three different questions. Verify asks whether the bytes on disk still match the manifest. Licenses asks what you are allowed to redistribute, from the records IA already stored. Freshness asks upstream whether a newer snapshot exists. Only the third one uses the network, and it does not download.

## Verify

```bash
ia verify --json
ia verify --baseline
ia verify --scope knowledge --quick
ia check ./wikipedia_en_all_nopic.zim
```

`ia verify` re-hashes `manifests/SHA256SUMS` and writes `logs/verify-last.json`. The check covers `weights/`, `runtimes/` (including an extracted `runtimes/bin/kiwix-tools` archive), and `knowledge/`. `ia init` starts the manifest empty.

Exit codes: `0` ok, `1` error, `3` verify found missing or changed files, `4` queue preflight failed. Extra files, partial downloads, and packs marked `trust_on_first_download` are reported and do not by themselves set exit 3.

An empty manifest is not a failure and is not a clean baseline. `verdict` is `not_baselined`. `--baseline` rewrites checksums for the files currently under `weights/`, `runtimes/`, and `knowledge/`, then verifies. It does not delete files. The web UI requires `{"confirm": true}` before that rewrite.

`--quick` compares sizes and does not re-hash. `--sample` re-hashes files up to 1 MiB and one in sixteen larger files. A pack whose publisher has no `.sha256` or `.md5` (Protomaps publishes BLAKE3 only) is `trust_on_first_download` when the recorded hash still matches. It is not a failure.

The JSON report includes a `packs` array: `verified`, `trust_on_first_download`, `changed`, `missing`, `partial`, or `unverified`. `ia check <file>` reports that same status for a file under `knowledge/`. `--hash` re-hashes that pack. `ia_verify` returns the same report.

## Licenses

```bash
ia licenses
ia licenses --tier K0
ia licenses --usb
ia licenses --write
```

Read-only unless `--write`. The default scope is what is on disk: knowledge packs present or partial, and inventory entries that match the catalog. `--tier` is the pack plan plus the model plan. `--from-plan` is the saved model plan. `--usb` is `usb-recipe.json`. `--all` is both catalogs.

The text groups items by license, prints attribution, and flags non-commercial, no-derivatives, share-alike, use-restriction, and unverified licenses. iFixit is `cc-by-nc-sa-3.0`. Map packs are `odbl-1.0` with attribution `OpenStreetMap contributors`. Gemma and Llama 3.2 in the USB go-bag allow redistribution only with their own terms. The other go-bag GGUFs in that table are Apache-2.0 or MIT.

`--write` saves `NOTICE` and `ATTRIBUTION` in the armory root. `--usb` uses the same report as `ia usb build` and `ia bag`. Those files record licenses. They do not grant them. IA records the license id and a review flag. It does not grant one. Model weights keep their own licenses.

## Freshness

```bash
ia packs outdated
ia packs outdated --queue
ia outdated
ia outdated --all
```

`ia packs outdated` contacts upstream for a newer snapshot. It does not download the pack.

- Kiwix: a directory listing, then the OPDS feed at `opds.library.kiwix.org` when the listing does not answer.
- Geofabrik: the region directory, for a newer dated `.osm.pbf`.
- Protomaps planet: `builds.json`. An extract pack compares that same build list and is not queued, because `ia maps extract` range-reads the build.
- OSMNames and other GitHub release assets: `releases/latest`.
- Hugging Face: the dataset API sha.
- Go: `go.dev/dl/?mode=json`.

`--queue` adds a new filename beside the one you have. A same-name asset, a Hub revision, a git mirror, or a Protomaps extract is reported and not queued.

`ia outdated` is the same check for the saved model plan plus runtimes. `--all` checks the whole model catalog. It does not queue. A newer GitHub release or Hub sha is reported against the catalog pin.

When the network fails, stdout says `Offline. Upstream was not checked.` and a previous online report is left in place (`logs/freshness-packs.json` or `logs/freshness-catalog.json`). The web UI can show an update badge from that file. The page itself does not contact upstream.
