---
title: Models and the Planner
---

The Planner writes `plan.json`. It chooses catalog items that fit a memory ceiling and a disk budget. It does not download them. `ia queue add --from-plan` queues the saved selection. `ia queue start` is the command that fetches.

```bash
ia plan --preset 128gb --budget 5tb --masters keep --json
ia fit 12 --json
ia setup --preset 128gb --tier K1 --queue
```

On the bundled December 2026 catalog, `ia plan --preset 128gb --budget 5tb --masters keep` selects **1.81 TB** (1,806,660,000,000 bytes). Kimi-K3.1-Pro is deferred: `1.56 TB; Q4 still ~1.5 TB, beyond 128 GB`. Dropping masters removes the Qwen4-35B-A3B BF16 master, which sits just above the 112 GB run ceiling.

Sizes in the catalog are decimal gigabytes from that survey. Entries whose upstream size was an estimate are marked `bytes_estimated`.

## Presets

| Preset | Run ceiling | What it keeps |
| --- | --- | --- |
| `12gb` | 10 GB | Recommended files that fit, plus Tier 1 BF16 masters if `--masters keep` |
| `24gb` | 22 GB | Same rule |
| `64gb` | 50 GB | Same rule |
| `128gb` | 112 GB | **128 GB Practical.** Also keeps recommended files up to 256 GB (twice the machine), so video models and FP8 MoE weights that need some offload stay in the plan |
| `unlimited` | none | Every downloadable catalog item that fits the disk budget |

`ia fit 12` is read-only. Known presets use their ceiling (12 to 10, 24 to 22, 64 to 50, 128 to 112). Other values use 85% of the gigabytes you pass. Cloud-proxy Ollama tags are excluded. Their bytes are not archived weight.

## Why packs are not in this catalog

The model planner treats every non-model item as something to keep, and it ranks those items ahead of models. A ZIM mixed into `catalog.json` would push models out of the plan. Knowledge packs live in `packs.json` (`ia.packs/1`) and are fitted into the bytes left after the model plan. See [Knowledge packs](/docs/packs).

The web Planner (`/planner`) shows the same presets, with the selection size on each toggle, masters keep or drop, and a disk budget bar. Deferred rows stay in the table with their reason. The page can show a PowerShell or bash script. It does not run it.

## The catalog itself

The seed is the 132-item December 2026 survey in `data/sources/december-2026-survey.json`. `catalog.local.json` can hide ids, override fields, or add private items. Sync never writes that file.

`ia catalog sync` verifies an ed25519 signature before replacing `catalog.json`, and only when you pass `--accept`. Without `--accept` it prints the diff.

## What the scanner will not tidy up

- `OLLAMA_MODELS` can disagree with the running server. IA records both and marks which store is actually served.
- Hugging Face snapshots are symlinks into blobs. Each real file is counted once. Broken links are flagged, not counted as zero-byte weights.
- Two snapshots with the same name and size are `duplicate-snapshot`. The same family in different packs is `format-overlap`, which is context, not waste.
- A directory that returns `EACCES` or `EPERM` is `unreadable`. It is not reported as an empty model.
- Ollama tags named `cloud` or `-cloud`, and manifests with a remote host, are cloud proxies.

The scanner never renames, moves, or deletes.
