# Intelligence Armory

<img src="design/logo/armory-icon.png" width="200" alt="" />

Intelligence Armory (`ia`) is a local archive of models, the programs that run them, and the books and maps beside them. You choose where it lives. You run it on the machine in front of you.

This is a working archive. After the files are on disk, start a stored model, search the books, and use both live on this computer or on your local network. The archive keeps the models and the runners ready to launch. Point Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client at the address it records.

Use it when the internet is down, when you are off the grid, or when a download site disappears. The files on the drive answer four questions: what is already here, what is worth keeping for this computer, whether the files arrived intact, and whether you can still install the programs later.

Downloads go only into that archive, and only when you ask. A scan reports what it finds and leaves every file where it is. `ia run` starts a model you already stored, on this computer, and records the address. Talk to that address from Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client.

Open the app with `pnpm dev`. It has two views over the same drive and the same files:

- **Simple** has four places. *Pack* asks what you are preparing for and downloads a model, books, and maps that suit the computer. *Ask* answers questions with a local model and shows the pages it used. *Papers* keeps your own documents beside it all. *Take it* puts a working copy on another drive.
- **Advanced** adds Inventory, Planner (with its downloads), Programs, Search, Maps, and Connect, and the bootable stick and go-bag under Take it.

[Download it](https://intelligencearmory.com/install) for Windows, Mac or Linux. It needs no Node or pnpm. To build the downloads from this repository, run `pnpm package:windows`, `pnpm package:linux` or, on a Mac, `pnpm package:mac`. See [`packaging`](packaging).

 The field manual is [`site/docs`](site/docs), published at [intelligencearmory.com/docs](https://intelligencearmory.com/docs/). The commands later in this file are the same work from a terminal.

## Layout

One directory you choose, for example `D:/IntelligenceArmory` or `~/IntelligenceArmory`:

```text
armory.json            roots, hardware preset, budget, catalog sources
catalog.json           merged catalog (the December 2026 seed, then whatever you sync)
catalog.local.json     your overrides and private entries; sync never overwrites this
inventory.json         last scan
plan.json              current selection
queue.json             download jobs
packs.json             knowledge packs (ia.packs/1), separate from the model catalog
packs.local.json       your pack overrides; sync never overwrites this
runs.json              llama-server and archive Ollama processes ia has launched
endpoints.json         remote OpenAI-compatible servers you registered
weights/hf/<org>/<repo>/
weights/ollama/        archive Ollama store, not your daily one
weights/loose/
runtimes/repos/        git clone --mirror
runtimes/bin/
runtimes/wheels/
knowledge/zim/         Kiwix ZIM packs
knowledge/doc-bundle/  official doc zips
knowledge/dataset/     Hugging Face dataset snapshots
knowledge/git-mirror/  source mirrors kept as knowledge, not as runtimes
knowledge/pmtiles/     map tiles
indexes/semantic.sqlite   optional sqlite-vec leads and citations
knowledge/dump/        rsync mirrors and other bulk dumps
manifests/SHA256SUMS   hash, size, relative path
logs/
```

Paths inside the armory are forward-slash and relative when they can be, so a copied root still resolves on Windows, macOS, or Linux. Secrets such as a Hugging Face token stay in the environment (`HF_TOKEN` or `HUGGING_FACE_HUB_TOKEN`), never in `armory.json`.

## Install

Node.js 22.13 or newer (`node:sqlite`), and pnpm 10 (the version is pinned in the root `package.json` `packageManager` field).

```bash
pnpm install
pnpm build
pnpm test
pnpm typecheck
```

The `ia` command is `node packages/cli/dist/main.js`. You can link it, or call it through `pnpm ia <args>` from this repo.

```bash
pnpm ia init --root ~/IntelligenceArmory
```

## Develop

```bash
pnpm dev
```

`pnpm dev` builds `@ia/core` and `@ia/cli`, then starts the local API and the `@ia/web` Vite dev server. The API listens on `127.0.0.1:7788`. Vite listens on `127.0.0.1:5173` and proxies `/api` to that API, so the UI hot-reloads against live endpoints. Saving a file under `packages/core/src` or `packages/cli/src` rebuilds those packages and restarts the API, which is what `ia serve` actually runs. Ctrl+C stops both processes.

`IA_HOST` and `IA_PORT` change the API bind. `IA_WEB_HOST` and `IA_WEB_PORT` change the Vite bind. `IA_ROOT` selects the armory directory. When `IA_ROOT` is unset and no `armory.json` is found above the working directory, `pnpm dev` initializes a gitignored armory at `.ia-dev/`.

```bash
pnpm serve
pnpm preview
```

`pnpm serve` is the built server (static UI and API together) and expects `pnpm build` plus an initialized armory. `pnpm preview` serves the built web app and proxies `/api` the same way.

The public site is the `site` workspace package, the same FilePress shape as [ollanet](https://ollanet.dev). The root `pnpm install` installs it. `pnpm site:dev` previews it. `pnpm site:build` writes `site/build`. `pnpm dev` does not start it. `pnpm ship` builds it and puts it live at [intelligencearmory.com](https://intelligencearmory.com). Nothing deploys on push; see `site/README.md`.

## Use

```bash
ia init --root ~/IntelligenceArmory --scan "$HOME/.ollama/models;$HOME/.cache/huggingface"
ia setup --root ~/IntelligenceArmory --preset 128gb --tier K1 --queue
ia scan --json
ia plan --preset 128gb --budget 5tb --masters keep --json
ia packs list
ia packs plan --tier K0 --budget 8tb
ia packs queue --tier K0 --dry-run
ia packs queue --tier K0
ia packs import ./wikipedia_en_all_nopic.zim
ia packs outdated
ia licenses --tier K0
ia licenses --write
ia check ./wikipedia_en_all_nopic.zim
ia fit 12 --json
ia export-script --shell pwsh > get-armory.ps1
ia export-script --shell bash > get-armory.sh
ia usb plan --stick 32gb
ia queue add hf:openai/gpt-oss-120b
ia queue start --dry-run
ia queue start
ia verify --json
ia run hf:unsloth/Qwen4-35B-A3B-GGUF --alias qwen4 --dry-run
ia run --list
ia run --stop
ia kiwix --dry-run
ia kiwix
ia kiwix --list
ia kiwix --stop
ia search "solar still" --pack zim:wikipedia_en_all_mini --json
ia read "http://127.0.0.1:8080/content/wikipedia_en_all_mini_2026-09/A/Solar_still" --json
ia endpoints add workstation http://workstation.local:8000/v1 --model qwen4 --kind omlx
ia endpoints --json
ia serve --host 127.0.0.1 --port 7788
ia mcp
```

`ia kiwix` serves ZIM packs from `knowledge/` on `127.0.0.1:8080`. It runs `kiwix-serve` from `runtimes/bin` only after that binary matches `manifests/SHA256SUMS`. Queue `http:kiwix.org/kiwix-tools` and extract the archive for this machine. `ia verify --baseline` records `weights/`, `runtimes/`, and `knowledge/`. `--dry-run` prints the command. `--pack` chooses a subset. A running server is a `runs.json` row with `kind` `kiwix`: `ia endpoints` lists it and leaves it out of `ollanet.hosts`, and the Programs page shows it with the other runs.

```bash
ia queue add http:kiwix.org/kiwix-tools
ia kiwix --pack zim:wikipedia_en_all_mini --dry-run
ia kiwix --port 8080
ia kiwix --list
ia kiwix --stop
```

`ia index build` embeds the lead of each downloaded article into `indexes/semantic.sqlite` (sqlite-vec). The embedder is the go-bag `hf:Qwen/Qwen3-Embedding-0.6B-GGUF` via `llama-server --embedding` on `127.0.0.1:8091`, unless you pass `--embedder`. A pack is skipped when its sha256 is unchanged. A stopped build resumes. `ia index status` reports progress and a stale hash. `ia search` fuses that index with kiwix and keyword hits when the file exists, and ignores it otherwise. `--no-index` is the keyword path alone.

`ia search` ranks hits across packs that are already on disk. It is not a chat window. A ZIM hit is a loopback `kiwix-serve` URL (`/search?format=xml`, one book at a time). A doc, dataset, or text hit is a path under `knowledge/`. Every hit includes the pack id and the license recorded for that pack. `--json` prints `ia.search/1`. When a ZIM is present and no Kiwix server is running, search starts `kiwix-serve` on `127.0.0.1` and records it in `runs.json`. `--no-start` only queries a server that is already up. `ia read <citation>` fetches that URL, or the file, and returns plain text (`ia.read/1`) so a caller can quote it. Citations that are not on loopback, and paths outside `knowledge/`, are refused.

`ia serve` binds to `127.0.0.1` unless you pass another host. Any non-loopback bind, including a Tailscale address, requires `--token`. Clients then send `Authorization: Bearer <token>`.

Every read and plan command accepts `--json` and writes logs to stderr, so stdout stays parseable. Exit codes: `0` ok, `1` error, `3` verify found missing or changed files, `4` queue preflight failed.

`ia setup` is the first run. It creates the armory if needed, reads free space and installed memory (or a discrete GPU when one is reported), and suggests a model preset and a knowledge tier that fit. `--queue` writes that plan and adds the jobs. It does not download; `ia queue start` does. In a terminal it asks before queueing. `--preset`, `--tier`, `--budget`, `--masters`, `--ram`, and `--free` answer those questions for a script. `--ram` and `--free` are the memory and free space of the disk you are planning, which may be another machine.

`ia packs import <path>` copies a file or a directory of files into `knowledge/` when the name and size match a pack. A `.sha256` beside the file, or a `SHA256SUMS` in a copied archive, is checked first. A mismatch leaves the file where it is. A match is written to `manifests/SHA256SUMS` with `appendManifest`: `sha256  size  path`, plus `# publisher-checked` when a publisher checksum matched and `# trust-on-first-download` when the pack has no sha256 or md5. `ia verify` then reports that pack as `verified` or `trust_on_first_download`. A queued download of that same path is marked done.

`ia check <file>` names the catalog item or pack. For a file under `knowledge/`, the verdict is the same pack status `ia verify` reports (`verified`, `trust_on_first_download`, `changed`, `missing`, `partial`, or `unverified`). `--hash` re-hashes that pack.

## Presets

| Preset | Run ceiling | What it keeps |
| --- | --- | --- |
| `12gb` | 10 GB | Recommended files that fit, plus Tier 1 BF16 masters if `--masters keep` |
| `24gb` | 22 GB | Same rule |
| `64gb` | 50 GB | Same rule |
| `128gb` | 112 GB | **128 GB Practical.** Also keeps recommended files up to 256 GB (twice the machine), so video models and FP8 MoE weights that need some offload stay in the plan |
| `unlimited` | none | Every downloadable catalog item that fits the disk budget |

With `--masters keep` and a 5 TB budget, `ia plan --preset 128gb` selects **1.81 TB** (1,806,660,000,000 bytes) from the bundled December 2026 catalog. What that plan is for is in [`site/docs/models.md`](site/docs/models.md).

## What the scanner is careful about

- `OLLAMA_MODELS` can disagree with the running server. On some Windows machines the variable says `E:\models` and the server serves `C:\Models`. IA records both and marks which store is actually served.
- Hugging Face snapshots are symlinks, sometimes nested, into blobs. Each real file is counted once. Broken links are flagged, not counted as zero-byte weights.
- Two snapshots or two files with the same name and size are `duplicate-snapshot` / `duplicate-file`. The same family in different packs (Ollama GGUF and a safetensors repo, Whisper `.pt` and CTranslate2) is `format-overlap`, which is context, not waste.
- A directory that returns `EACCES` or `EPERM` is listed under `unreadable`. It is not reported as an empty model.
- Ollama tags named `cloud` or `-cloud`, and manifests with a remote host, are cloud proxies. Their bytes are not archived weight.

The scanner never renames, moves, or deletes.

## Downloads

`ia queue start --dry-run` prints the commands. `ia queue start` runs them.

- Hugging Face: `hf download <repo> --revision main --local-dir weights/hf/<org>/<repo>` with the catalog include and exclude patterns. `gpt-oss-120b` skips `original/` and `metal/`.
- Ollama: `ollama serve` with `OLLAMA_MODELS` pointed at `weights/ollama` and `OLLAMA_HOST=127.0.0.1:11435`, then `ollama pull`. The daily server on port 11434 is not the target.
- Source: `git clone --mirror` into `runtimes/repos/`.
- Releases: `gh release download` for a pinned tag.
- Wheels: `pip download` into `runtimes/wheels/`. The script does not install them.

HTTP downloads resume from a `.partial` file. Gated repos fail preflight until `HF_TOKEN` is set. A target path that escapes the armory root is rejected.

`ia verify` re-hashes `manifests/SHA256SUMS` and writes `logs/verify-last.json`. The check covers `weights/`, `runtimes/` (including an extracted `runtimes/bin/kiwix-tools` archive), and `knowledge/` (including a pack recorded by copy, with no separate trust mark). `ia init` starts that manifest empty. `ia verify --baseline` records checksums for the files currently under those three trees. `--scope knowledge` limits the walk. `--quick` compares sizes and does not re-hash. `--sample` re-hashes files up to 1 MiB and one in sixteen larger files. A pack whose publisher has no `.sha256` or `.md5` (Protomaps publishes BLAKE3 only) is `trust_on_first_download` when that recorded hash still matches. It is not a failure. The JSON report includes a `packs` array, and `ia_verify` returns the same report.

## Run

`ia run <catalog-id>` starts a model the catalog already maps to a runtime. The model's `runtimes` field decides. `llama.cpp` runs `llama-server` from `runtimes/bin/llama.cpp` (the `git:ggml-org/llama.cpp:bin` release, extracted for this machine). `ollama` runs the `ollama` binary from `runtimes/bin/ollama` (the `git:ollama/ollama:bin` archive), with `OLLAMA_HOST=127.0.0.1:11435` and `OLLAMA_MODELS` pointed at `weights/ollama`. A binary on `PATH` is not used. The bind is `127.0.0.1` only.

`--dry-run` prints the argv, the environment ia sets, the armory-relative binary path, and which files were checked. It does not spawn. The process also inherits the current environment; secrets are not copied into `runs.json`.

The runtime binary is re-hashed against `manifests/SHA256SUMS`. Weight files at or under 64 MB are re-hashed. Larger weights must already have a checksum row and the size must match. `ia verify` re-hashes those. A missing file is `not downloaded`. A file with no checksum, a size mismatch, or a bad hash is `not verified`. Extract the release archive for this OS; a `.zip` in `runtimes/bin/` is not a binary.

`ia run --list` reads `runs.json` and marks a dead pid as `exited`. `ia run --stop` stops every running process. `ia run --stop <id>` stops one, by run id or catalog id.

## Endpoints

`ia endpoints --json` lists OpenAI-compatible bases (`…/v1`) for running local processes and for servers you registered. `ia endpoints add workstation http://workstation.local:8000/v1 --model qwen4 --kind omlx` records a workstation oMLX server. oMLX, llama-server, vLLM, and LM Studio are `backend: "openai"` in the `ollanet` object, which is the shape [ollanet](https://github.com/Catalyst-Forge-LLC/ollanet) stores under `config.hosts` (`name`, `host`, `port`, `backend`). Aliases match ollanet's alias map (`machine` + `model`) and skip names that contain a colon. ollanet does not read `endpoints.json`; paste `ollanet.hosts` and `ollanet.aliases` into its config. Archive Ollama is `backend: "ollama"` on port 11435, and its `url` is still the OpenAI `/v1` base. A `runs.json` row with `kind` `kiwix` is listed and left out of `ollanet.hosts`.

## Catalog

The seed is the 132-item December 2026 survey in `data/sources/december-2026-survey.json`, converted by `scripts/import-catalog.py` into `packages/core/data/catalog.json`.

`catalog.local.json` can hide ids, override fields, or add private items. `ia catalog sync --file feed.json --sig feed.sig --public-key key.pem --accept` verifies an ed25519 signature before replacing `catalog.json`. Without `--accept` it only prints the diff. It never writes `catalog.local.json`.

## Knowledge packs

Packs are the books, manuals, maps, and source code. They are a separate list from the models, so a large book does not crowd a model off the disk. The file is `packs.json` (`ia.packs/1`). The public explanation is in [`site/docs/packs.md`](site/docs/packs.md).

Tiers include the ones below them. A later pack can set `supersedes` to the id it replaces (Wikipedia with images replaces the text-only file, which replaced the intro file). `ia packs plan --tier K0` prints each selected size, the knowledge total, and the combined total of that selection plus the current model plan against the drive budget. The model plan is `plan.json` when it has a selection. Otherwise IA computes the active preset in memory and does not write `plan.json`. Packs are fit into the bytes left after the models.

`ia packs list --tier K1` shows packs introduced in that tier. `ia packs plan --tier K1` is the cumulative set.

| Tier | Name | What it adds | Bundled total, 2026-12-22 |
| --- | --- | --- | --- |
| K0 | Pocket | Go-bag: Wikipedia intros, Wikivoyage, ready.gov, MedlinePlus, mdwiki, Wikipedia Medicine, WikiVet, Pets Stack Exchange, iFixit, Appropedia, energypedia, small packs on water, food, and what to do after a disaster, a USDA guide, NHS medicines, Low-tech Magazine's solar site, DevDocs, MDN, Python, SQLite, Rust, and PostgreSQL docs, Zeal 0.9.2 source, man pages, Arch Wiki, OWASP, OpenWrt, tldr-pages, a zoom 0–8 world map, OSMNames top 100k | 37.12 GB |
| K1 | Practical | Wikipedia text, sister projects, LibreTexts, learning for kids (Vikidia, PhET, Simple English Wikipedia, Book Dash, Crash Course), Stack Exchange, Gutenberg PR+PS+Q, FineWeb-Edu 10BT, Wikipedia parquet, OpenWebMath, instruction sets, language and OS git mirrors, Go 1.27.5 source, a zoom 0–10 world map, OSMNames streets and house numbers. Regions you choose are added on top, not in this total | 494.35 GB |
| K2 | Deep | Wikipedia with images, full Gutenberg ZIM, Survivor Library, Khan Academy, Protomaps planet, FineWeb-Edu 100BT, Cosmopedia v2, The Stack v2 dedup | 1.84 TB |
| K3 | Archive | FineWeb-Edu 350BT, Gutenberg rsync, Comma v0.1, peS2o, OSM planet, TED | 4.64 TB |

K0 is the go-bag. 37.12 GB leaves room on a 64 GB stick for llama.cpp and one small model. Medical and vet packs record the snapshot date. They are reference text. Map packs are ODbL and credit OpenStreetMap contributors.

`ia licenses` reports the armory, a planned tier, or the USB recipe by license, with attribution and redistribution limits (non-commercial, no-derivatives, share-alike, model use restrictions). `--write` saves `NOTICE` and `ATTRIBUTION` in the armory. `ia usb build` writes the same files into the image. iFixit is CC BY-NC-SA 3.0.

`ia packs outdated` asks upstream for a newer snapshot and does not download it. That includes Kiwix directories, Geofabrik dated extracts, the Protomaps build list (planet and the extracts cut from it), and GitHub release assets such as OSMNames. `--queue` adds a new filename beside the one you have. An extract is reported and not queued, because `ia maps extract` range-reads the build. `ia outdated` does the same check for the model plan and for runtimes. If the network is down, the command says so and leaves the previous check in place.

Kiwix filenames carry a month. The seed stores the newest match from each directory on 2026-12-14, plus the directory and the filename prefix (`source.match`). `pickLatestName` is the rule: the greatest snapshot token wins, so `2026-12b` beats `2026-12a`. OpenStreetMap uses the stable name `planet-latest.osm.pbf`. A few sizes are still estimates (`bytes_estimated`): the DevDocs and long-tail Stack Exchange indexes round to KiB/MiB/GiB, git mirrors use the GitHub repository size, and The Stack v2 uses Hub `usedStorage`.

`ia packs queue --tier K0` adds download jobs. HTTP packs resume from `dest.partial`, the same way loose files do. On completion IA fetches the publisher's `.sha256` when the pack has one, or the `.md5` when that is what was published, and records the file in `manifests/SHA256SUMS` only when the hash matches. A mismatch leaves the file in place and marks the job failed. `--dry-run` prints the commands and does not write `queue.json`. `ia queue start` runs the jobs.

The Gutenberg main collection is an rsync job into `knowledge/dump/`. The command is `rsync -avHS --timeout 600 --partial`. rsync is not included with Windows; WSL can run it. The Kiwix Gutenberg ZIM is the HTTP download. Dataset packs use `hf download --repo-type dataset` at a pinned revision. Gated packs, including The Stack v2, fail preflight until `HF_TOKEN` is set. When an rsync, dataset, or git pack job finishes, IA writes one `SHA256SUMS` row per file. `.partial` files and `knowledge/**/.cache` are left out.

`packs.local.json` hides ids, overrides fields, or adds private packs. `ia packs sync` uses the same ed25519 check as `ia catalog sync` and never writes `packs.local.json`.

## Maps

Maps stay on disk. The viewer does not call a tile CDN.

K0 carries a zoom 0–8 world PMTiles extract of the pinned Protomaps build `20261214` (566,227,011 bytes, measured with pmtiles 1.31.2). K1 replaces it with zoom 0–10 (about 3.8 GB, `pmtiles extract --dry-run`). K2 replaces the world extract with the planet file. Regional detail is not in the bundled tiers. `ia maps regions add europe/france` stores that Geofabrik id in `armory.json` and the planner then adds its full-zoom extract and its dated PBF with md5. `ia plan --region` does the same. With no region saved, the planner suggests adding your home region.

`ia packs queue pmtiles:protomaps-world-z8` then `ia queue start` runs `pmtiles extract` against the pinned build. It range-reads. It does not download the planet. The `pmtiles` binary is [go-pmtiles](https://github.com/protomaps/go-pmtiles/releases). `ia maps extract <pack-id>` runs that one command directly.

The Maps page uses MapLibre GL. The style, glyphs, and sprites are files in this repo (`apps/web/static/map-assets`). PMTiles are read from the armory through `GET /api/maps/tiles`, which answers HTTP range requests. OpenStreetMap attribution is on the page. The data is ODbL.

Place and address search is a SQLite FTS5 index, not Photon or Nominatim. Those need Elasticsearch or Postgres. `ia maps index` reads an OSMNames TSV (the top 100k in K0, the planet gazetteer and the 2019 house-number file in K1) into `knowledge/maps/geocoder.sqlite`. `ia maps search paris` and the MCP tool `ia_maps_search` query it. The gazetteer is older than the 2026 tiles: places and streets, with door numbers only where that file has them. Building the index needs Node 22.13 or newer, for `node:sqlite`.

```bash
ia maps list
ia maps extract pmtiles:protomaps-world-z8
ia maps index
ia maps search "10 downing"
```

## Live USB

`ia usb plan --stick 16gb|32gb|64gb` writes `usb-recipe.json`: a few small GGUFs and the K0 packs that fit, after room for the OS. `ia usb build` writes `usb/ia-live.img` (or a Mint ISO with `--base mint-xfce`) and a `.sha256` file. `ia usb update` rewrites the payload when the base system has not changed. The build does not write a stick. `ia usb write --device /dev/sdX --confirm` is the step that does. Design, limits, and a try-it are in [docs/usb.md](docs/usb.md).

`ia bag --tier K0 --to <dir>` copies that kind of selection into a folder: the models, runtime, and packs that fit, plus `SHA256SUMS`, a launcher, a README, and the same `NOTICE` / `ATTRIBUTION` that `ia licenses --write --usb` and `ia usb build` write for the recipe. `--stick` uses the same reserves as `ia usb plan`. `--budget`, or `--to` with no size, sizes to a byte budget or to the free space on that filesystem and does not reserve a Debian install. A file that already matches is left in place. Nothing is deleted. `ia usb build --bag <dir>` reads the copy as the image payload. Details are in [docs/bag.md](docs/bag.md).

## Related projects

[Kiwix](https://kiwix.org/) reads the ZIM files under `knowledge/zim/`. [Internet-in-a-Box](https://internet-in-a-box.org/) packages Kiwix and other offline content for a local network. IA keeps those files, with their sizes, licenses, and checksums, on the same disk as the models. `ia packs import` copies in a ZIM you already have when the file name and size match a pack. A zip that is not a pack is left where it is.

## Agents

`TOOL_FACTS.md` is the CLI contract. `APP_FACTS.md` is the local web UI and JSON API. `ia mcp` speaks MCP over stdio. `ia_search` and `ia_read` return the same citations as the CLI. `ia_queue_start` does nothing unless the arguments include `confirm: true`. There is no delete tool.

## License

MIT. See [LICENSE](LICENSE). Model weights keep their own licenses. IA records the license id and a review flag; it does not grant one.
