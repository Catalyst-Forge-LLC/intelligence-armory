# TOOL_FACTS

Facts a local model or bot needs to drive `ia` without guessing.

```yaml
name: ia
version: 1.0.0
offline: true
network_only_when: [queue start, packs outdated, outdated, catalog sync of a remote file you pass, packs sync of a remote file you pass]
deletes: never
writes_outside_armory: [ia bag --to, ia usb write --confirm]
stdout_with_json_flag: a single JSON document
logs: stderr
```

## Safety

- `ia scan` reads. It does not rename, move, or delete files in a model store.
- Downloads and script export write only inside the armory root.
- `ia bag --to` copies a selection into the directory you name. It does not delete files there or in the armory. `ia usb write --confirm` is the only command that writes a disk.
- Cloud-proxy Ollama tags (`:cloud`, `-cloud`, or a manifest with a remote host) are not counted as local weights.
- Gated Hugging Face repos are badged. The download fails preflight until `HF_TOKEN` or `HUGGING_FACE_HUB_TOKEN` is set. The token is not copied into `armory.json`.
- `ia queue start` is the command that fetches weights. `--dry-run` prints commands and does not run them.
- There is no delete command and no MCP delete tool.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Error. With `--json`, stdout is `{"error": "..."}` |
| 3 | `ia verify` found missing or changed files |
| 4 | `ia queue start` preflight failed for every job |

## Finding the armory

`--root <dir>`, otherwise `IA_ROOT`, otherwise walk up from the working directory for `armory.json`.

## Commands

### `ia init --root <dir> [--scan a;b] [--force]`

Creates the directory layout, copies the bundled catalog, and writes empty inventory, plan, queue, and `manifests/SHA256SUMS`. Refuses to overwrite an existing `armory.json` unless `--force`.

Mutates: the new armory root only.

### `ia setup [--root <dir>] [--preset 12gb|24gb|64gb|128gb|unlimited] [--tier K0|K1|K2|K3] [--budget 8tb] [--masters keep|drop] [--ram 64gb] [--free 8tb] [--scan a;b] [--queue] [--json]`

First run. Creates the armory when `--root` has no `armory.json`. Reads free space and installed memory, or a discrete GPU memory size when `nvidia-smi` reports one. Suggests the largest knowledge tier that fits in the free space left after the model plan and the reserve. `--queue` writes `plan.json` and adds those jobs. It does not download. Exit 1 when `--queue` was asked and the selection does not fit; the plan and the queue are left unchanged. `--ram` and `--free` replace the measured memory and free space so a script can describe another disk. In a terminal, with no `--json` and no `--queue`, it asks for the directory, the preset, the tier, and whether to queue.

On first create, `armory.json` stores the detected preset and a budget capped by free space minus `reserve_bytes`. An existing armory is not rewritten.

### `ia check <file> [--hash] [--json]`

Read-only. Names the pack or catalog item a file matches by path or file name, and the checksum from `manifests/SHA256SUMS` or a `.sha256` sidecar. For a file under `knowledge/`, `verdict` and `pack_status` are the same status `ia verify` puts in `packs`: `verified`, `trust_on_first_download`, `changed`, `missing`, `partial`, or `unverified`. `trust_on_first_download` means the recorded checksum matches and the publisher did not provide a sha256 or md5. It is not a failure. `--hash` re-hashes that pack's files. A file that is not in the armory yet uses `mismatch`, `unchecked`, or `unknown`. A completed report exits 0, including a mismatch or a missing file.

### `ia scan [--json] [--roots a;b]`

Reads Ollama stores, Hugging Face hub caches, LM Studio folders, and loose weight files. Writes `inventory.json`. Prints it with `--json`.

Notable fields: `totals.unique_bytes`, `totals.logical_bytes`, `ollama.mismatch`, `ollama.detail`, `unreadable[]`, `entries[].flags`.

Flags you will see: `cloud-proxy`, `duplicate-snapshot`, `duplicate-file`, `duplicate:<key>`, `format-overlap:<family>`, `broken-symlink`, `symlink-alias`, `shared` via `shared_blob`, `dataset`, `missing-blob`, `corrupt-manifest`.

### `ia inventory [--json] [--flag <substring>] [--unreadable]`

Reads the last `inventory.json`. Does not scan again.

### `ia plan [--preset 12gb|24gb|64gb|128gb|unlimited] [--budget 5tb] [--masters keep|drop] [--sort default|largest|smallest] [--json]`

Writes `plan.json`. Selection bytes for `128gb`, `keep`, `5tb` on the bundled catalog are `1806660000000` (1.81 TB). Deferred rows include a reason. `preset_totals` is the size of each preset under the same budget and masters mode.

### `ia fit <gb> [--json]`

Read-only. `gb` is installed memory. Known presets use their ceiling (12 → 10, 24 → 22, 64 → 50, 128 → 112). Other values use 85%. Returns held inventory entries and catalog items at or under that ceiling. Cloud proxies are excluded.

### `ia catalog diff [--file feed.json] [--json]`

Read-only diff against the current catalog, or against itself when `--file` is omitted. Fields compared: bytes, license, quant, role, recommended, name, notes, gated.

### `ia catalog sync --file feed.json [--sig file] [--public-key pem] [--accept] [--json]`

Verifies an ed25519 signature when a public key is provided. Writes `catalog.json` only with `--accept` and a valid signature. Never writes `catalog.local.json`.

### `ia packs list [--tier K0|K1|K2|K3] [--json]`

Reads `packs.json` in the armory, or the bundled `ia.packs/1` catalog when that file is missing, then applies `packs.local.json`. `--tier` keeps packs introduced in that tier. The plan command is the one that includes lower tiers.

### `ia packs plan --tier K0 [--budget 8tb] [--json]`

Read-only. Selects every pack at or below the tier, drops packs named by `supersedes`, then fits the rest into the bytes left after the model plan. The model plan is the saved `plan.json` selection when `selected` is non-empty. Otherwise the active preset is computed in memory and `plan.json` is not written. The result includes `totals.selected_bytes`, `totals.combined_bytes`, and `totals.free_bytes` against the drive budget.

On the bundled seed, with an open budget and no saved regions, the knowledge totals are K0 `37118514455` (37.12 GB), K1 `454531577466`, K2 `1622819431425` (1.62 TB), K3 `4415149163603` (4.41 TB). K0 includes the go-bag survival packs plus pinned Rust and PostgreSQL docs, Zeal 0.9.2 source, the zoom 0–8 world map, and the OSMNames top 100k. K1 adds the pinned Go 1.27.5 source archive, the zoom 0–10 world map, and the OSMNames street and house-number files. Regions you choose are not in those totals. Map packs are `odbl-1.0` with attribution `OpenStreetMap contributors`.

### `ia packs import <path> [--json]`

Copies a file, or the files in a directory, into `knowledge/<kind>/<pack>/` when the file name and size match a pack. A `.sha256` next to the file, or `SHA256SUMS` at the root of a copied archive, must match before the copy. A mismatch or a size mismatch leaves the source and any existing armory file untouched. An unmatched name, including a library zip that is not a pack, is reported and not copied. A copied archive laid out as `knowledge/<kind>/<id>/` is adopted for packs that are not a single HTTP file (a dataset or a git mirror).

Matching files are recorded with `appendManifest` as `sha256  size  path`. A publisher checksum that matched adds `# publisher-checked <path>`. A pack with no sha256 or md5 adds `# trust-on-first-download <path>`. `ia verify` then reports the pack as `verified` or `trust_on_first_download`. A queue job whose target is that path is marked done, or a done job is added, so `ia queue start` does not download it again. The source file is not deleted.

### `ia packs queue --tier K0 | <pack-id> [--dry-run] [--json]`

Adds jobs to `queue.json`. Does not download. HTTP jobs land in `knowledge/<kind>/<pack>/` and resume from `.partial`. A published `.sha256` or `.md5` is checked when the pack names one. `--dry-run` prints the commands and does not write the queue. rsync is the Gutenberg main collection. Dataset jobs are `hf download --repo-type dataset` at the pinned revision.

### `ia maps list`

Read-only. Lists PMTiles archives under `knowledge/pmtiles` and whether `knowledge/maps/geocoder.sqlite` exists.

### `ia maps search <query> [--limit n] [--json]`

Read-only. Queries the SQLite FTS5 place index. Prints `display (lat, lon)`. Exit 1 when the index has not been built. Node 22.13 or newer. Node prints an ExperimentalWarning for `node:sqlite` on stderr. With `--json`, stdout is still one JSON document.

### `ia maps index [--from path]`

Reads OSMNames TSV or TSV.GZ files inside the armory (the downloaded `dataset:osmnames-*` packs when `--from` is omitted) and writes `knowledge/maps/geocoder.sqlite`. Does not download. A path outside the armory is rejected.

### `ia maps regions list|search <query>|add <id>|remove <id>`

Region ids are Geofabrik paths (`europe/france`, `north-america/us/ohio`). `search` reads the bundled index. `add` follows `-latest` to a dated PBF, stores the url, md5, size, and bbox in `armory.json`, and does not download the file. `remove` drops the config entry and leaves files in place. No regions are saved until you add one.

### `ia plan --region <id>` and `ia usb plan --region <id>`

Same save as `ia maps regions add`. Repeat the flag or pass a comma-separated list. The knowledge planner includes each saved region's full-zoom PMTiles extract and dated PBF from K1. `ia usb plan` includes them at the stick's pack tier when they fit. With none saved, stderr suggests adding a home region.

### `ia maps extract <pack-id> [--dry-run]`

Runs `pmtiles extract` for a pack whose source has `extract`. `--dry-run` prints the argv and does not write. Without it, the file lands in `knowledge/pmtiles/<slug>/` and is recorded in `manifests/SHA256SUMS`. Requires `pmtiles` on PATH. Range-reads the pinned archive. Does not download the planet.

### `ia packs sync --file feed.json [--sig file] [--public-key pem] [--accept] [--json]`

Same ed25519 rule as catalog sync. Writes `packs.json` only with `--accept` and a valid signature. Never writes `packs.local.json`.

### `ia packs outdated [--queue] [--json]`

Contacts upstream for a newer snapshot. Does not download the pack. Kiwix checks are a directory listing, then the OPDS feed at `opds.library.kiwix.org` when the listing does not answer. Geofabrik checks the region directory for a newer dated `.osm.pbf`. The Protomaps planet checks `builds.json`. An extract pack (`source.extract`) compares that same build list and is not queued: `ia maps extract` range-reads the build. OSMNames and other GitHub release assets check `releases/latest`. Hugging Face checks the dataset API sha. `go.dev/dl/?mode=json` is read as JSON. `--queue` adds a new filename beside the one you have. A same-name asset, a Hub revision, a git mirror, or a Protomaps extract is reported and not queued. When the network fails, stdout says `Offline. Upstream was not checked.` and a previous online `logs/freshness-packs.json` is left in place.

### `ia outdated [--all] [--json]`

Same check for the saved model plan plus runtimes. `--all` checks the whole model catalog. It does not queue. A newer GitHub release or Hub sha is reported against the catalog pin. Offline output matches `ia packs outdated`. The report is `logs/freshness-catalog.json`.

### `ia licenses [--tier K0] [--from-plan] [--usb] [--all] [--write] [--json]`

Read-only unless `--write`. The default scope is what is on disk: knowledge packs present or partial, and inventory entries that match the catalog. `--tier` is the pack plan plus the model plan. `--from-plan` is the saved model plan. `--usb` is `usb-recipe.json`. `--all` is both catalogs. The text groups items by license, prints attribution, and flags non-commercial, no-derivatives, share-alike, use-restriction, and unverified licenses. iFixit is `cc-by-nc-sa-3.0`. `--write` saves `NOTICE` and `ATTRIBUTION` in the armory root. `--usb` uses the same report as `ia usb build` and `ia bag` (`usb <stick>`, the recipe timestamp). `ia usb build` writes those two files into the image payload and the armory root. IA records licenses. It does not grant them.

### `ia queue add <catalog-id>`

### `ia queue add --from-plan`

Queues the saved selection. If `plan.json` is missing or `selected` is empty, computes the active preset, writes `plan.json`, then queues that selection. Does not download. A second run reports that those items are already in the queue.

### `ia queue status --json` and `ia queue list --json`

Read `queue.json`.

### `ia queue start [--dry-run] [--json]`

`--dry-run` prints argv as shell lines and preflight errors. Without it, runs the jobs and waits until they finish. `queue.json` is rewritten as each job starts, reports progress, pauses, or fails. Hugging Face uses `hf download --local-dir`. Ollama uses `OLLAMA_HOST=127.0.0.1:11435` and `OLLAMA_MODELS=<armory>/weights/ollama`, and `ollama pull` waits until that port accepts connections. Git uses `git clone --mirror`. Ctrl+C pauses the run and stops the child process; partial files stay.

### `ia queue pause` and `ia queue resume`

Pause keeps partial HTTP files. Resume sets paused and failed jobs back to queued. Call `start` to continue.

### `ia run <catalog-id> [--runtime llama.cpp|ollama] [--alias name] [--port n] [--file path] [--host 127.0.0.1] [--dry-run] [--json]`

Launches the archived runtime for that model on `127.0.0.1` and writes `runs.json`. `--dry-run` prints argv, the environment ia sets, the binary under `runtimes/`, and the checksum check for each file. It does not spawn.

The model's `runtimes` list is tried in order. `llama.cpp` executes `llama-server` from `runtimes/bin/llama.cpp` (catalog id `git:ggml-org/llama.cpp:bin`) with `--host 127.0.0.1 --port 8080 -m <gguf> --alias <name>`. `ollama` executes `ollama serve` from `runtimes/bin/ollama` (catalog id `git:ollama/ollama:bin`) with `OLLAMA_HOST=127.0.0.1:11435` and `OLLAMA_MODELS=<armory>/weights/ollama`. Any other host is refused. A `PATH` binary is not used.

Fails with `not downloaded` when the binary, GGUF, Ollama tag, or blob is missing, and with `not verified` when `manifests/SHA256SUMS` has no row, the size differs, or a re-hash does not match. The runtime binary is always re-hashed. Weight files larger than 64 MB are checked by size. `ia verify` re-hashes those.

`--file` selects one GGUF inside the armory. `--alias` is the llama-server model name, or an ollanet alias for an Ollama tag. Default llama port is 8080. Default Ollama port is `archive_ollama.host` (11435).

### `ia run --list [--json]`

Reads `runs.json`. A pid that is gone is recorded as `exited`.

### `ia run --stop [run-id|catalog-id]`

Stops one running process, or every running process when the id is omitted. Does not delete files.

### `ia endpoints [--json]`

### `ia endpoints add <name> <url> [--model name] [--kind omlx] [--backend openai|ollama]`

### `ia endpoints remove <name>`

Lists running local endpoints and `endpoints.json`. `--json` is one document, schema `ia.endpoints/1`, with `endpoints`, `ollanet.hosts`, `ollanet.aliases`, `runs`, and `registered`. `ollanet.hosts` entries are `{ name, host, port, backend }` where `backend` is `openai` or `ollama`, matching ollanet's config. oMLX on port 8000 is `kind: "omlx"` and `backend: "openai"`. A running row with `kind` `kiwix` is listed and left out of `ollanet.hosts`. Paste `ollanet` into ollanet's config; ollanet does not read this file. Alias names cannot contain `:`.

### `ia verify [--json] [--failed] [--baseline] [--scope weights,runtimes,knowledge] [--quick] [--sample]`

Re-hashes `manifests/SHA256SUMS`, including `knowledge/`. Writes `logs/verify-last.json`. Exit 3 when a listed file is missing or changed. Extra files, partial downloads, and packs marked `trust_on_first_download` are reported and do not by themselves set exit 3. An empty manifest is not a failure and is not a clean baseline: `verdict` is `not_baselined`. `--baseline` rewrites `SHA256SUMS` for the files currently under `weights/`, `runtimes/`, and `knowledge/`, then verifies. With `--scope`, only those trees are replaced. It does not delete files. `--quick` compares sizes. `--sample` hashes files up to 1 MiB and one in sixteen larger files. `--json` includes a `packs` array: `verified`, `trust_on_first_download`, `changed`, `missing`, `partial`, or `unverified`.

### `ia kiwix [--port 8080] [--pack id;id] [--zim path;path] [--no-library] [--dry-run] [--json]`

### `ia kiwix --list` and `ia kiwix status`

### `ia kiwix --stop [run-id]`

Serves ZIM files already under `knowledge/` with the archived `kiwix-serve`. The binary is taken from `runtimes/bin` after it matches `manifests/SHA256SUMS`. A file on `PATH` is not used. An archive (`.tar.gz`, `.zip`) is not launched; extract the build for this machine first. `ia verify --baseline` records `weights/`, `runtimes/`, and `knowledge/`. A file with no manifest row is `not verified`.

The listen address is `127.0.0.1`. Any other `--host` is refused. The default port is 8080 because kiwix-serve's own default is 80. Flags match kiwix-tools 3.8.2: `--address=127.0.0.1`, `--port=8080`, and either `--library <file>` or the ZIM paths. `--library` is the default: `kiwix-manage LIBRARY add ZIM...` rewrites `logs/kiwix-library.xml`, then kiwix-serve is started with `--library`. `--no-library` passes the ZIM paths instead.

With no `--pack` and no `--zim`, every `.zim` under `knowledge/` is served. `--pack` limits that to one or more pack ids (`zim:wikipedia_en_all_mini;zim:ifixit_en_all`). `--dry-run` prints the commands and does not start a process. A missing binary or ZIM is `not downloaded`. A file with no manifest row, a size mismatch, or a bad hash is `not verified`. The server binary is re-hashed. A ZIM larger than 64 MB is checked by size.

`runs.json` (`ia.runs/1`) records the process, including runs started by `ia run`. `ia kiwix --list` prints the Kiwix rows. `ia kiwix --stop` stops them and leaves other runtimes alone. `kind` and `backend` are `kiwix`.

### `ia search <query> [--pack id;id] [--limit n] [--port n] [--no-start] [--json]`

Searches downloaded packs. `--json` is `ia.search/1`: `results[]` with `title`, `snippet`, `pack_id`, `kind`, `license` (`id`, `review`, `attribution`), `citation`, `score`, and `source` (`kiwix` or `keyword`). Higher `score` is better.

ZIM packs use the running `kiwix-serve` on `127.0.0.1`. The request is `GET /search?pattern=...&content=<book>&format=xml`. The book name is the ZIM file name with `.zim` removed, spaces turned into `_`, and `+` turned into `plus`. The citation is the `<link>` joined to that endpoint. If no server is running, search starts one for the ZIMs being queried and sets `started` true. `--no-start` does not launch a process; those packs are listed in `unserved`. A server that does not hold the book is `unserved` too. Search does not stop a server it started.

Other packs are a keyword scan of text under the pack directory, including `.zip`, `.tar`, and `.gz`, capped at 8 MB, 400 files, and 200 hits. `keyword_truncated` is true when the cap is hit. Map packs (`pmtiles`) are not searched. Nothing is embedded.

### `ia index status [--json]`

### `ia index build [--pack id;id] [--embedder id] [--max-chunks n] [--port n] [--dry-run] [--rebuild] [--json]`

Builds `indexes/semantic.sqlite` (`ia.index/1`). Each chunk is the lead of one article. ZIM articles are read from the file. Docs, HTML, and jsonl are read from the pack directory. Vectors come from a loopback embedding server: `llama-server --embedding` for the default `hf:Qwen/Qwen3-Embedding-0.6B-GGUF`, or Ollama when that catalog item's runtime is `ollama`. `--dry-run` prints chunk counts and a size and time estimate and does not start a server. An unchanged sha256 is `skip`. A partial pack is `resume`. `--rebuild` replaces the file. `--max-chunks` defaults to 1024. `ia search` fuses these hits with keyword and kiwix results. With no index, search does not change.

### `ia read <citation> [--json]`

Reads one citation from `ia search` and returns plain text, schema `ia.read/1`, with the pack id and license when the path or `/content/<book>/` URL matches a pack. HTML is reduced to text. An http citation must be loopback, and redirects are followed only while they stay there. A file citation must be under `knowledge/`. `#entry=` selects a file inside a zip or tar. `#line=` selects one line of a jsonl file. The text is capped at 48,000 characters.

### `ia export-script --shell bash|pwsh`

Prints a reviewable script. Does not run it. The default shell is bash. Pass `--shell pwsh` for PowerShell.

### `ia bag plan [--tier K0] [--stick 16gb|32gb|64gb | --budget 500mb] [--runtime llama.cpp|ollama] [--models n] [--model id] [--model-file path] [--packs K0|off] [--json]`

Writes `bag.json` (`ia.bag/1`) in the armory. The `recipe` field is an `ia.usb.recipe/1` document from the same planner as `ia usb plan`. `--stick` keeps the live-image reserves. `--budget` uses the payload reserve (no Debian rootfs). Does not copy and does not download.

### `ia bag --tier K0 --to <dir> [--stick 64gb | --budget 500mb] [--dry-run] [--json]`

Copies the selection into `<dir>`, keeping armory-relative paths. Writes `SHA256SUMS` (hash, size, relative path), `README.md`, `start.sh`, `start.ps1`, `NOTICE`, `ATTRIBUTION`, and `bag.json`. Hashes the copy again before it returns. A file that already matches is left in place. Refuses when a selected file is not in the armory, and refuses to write onto the armory root. With no `--stick` and no `--budget`, the size is the free space on the filesystem that holds `<dir>`. `--dry-run` prints the plan and does not copy.

`NOTICE` and `ATTRIBUTION` are the files `ia licenses --write --usb` and `ia usb build` write for the same recipe (`usb <stick>`, recipe timestamp). They are not a license grant.

### `ia bag verify --to <dir>`

Re-hashes the files named in that folder's `SHA256SUMS`. Exit 3 when a file is missing or changed. Extra files are left alone.

### `ia usb plan --stick 16gb|32gb|64gb [--ram 32] [--runtime llama.cpp|ollama] [--base debian-live|mint-xfce|payload] [--packs K0|off] [--models 2] [--model id] [--model-file path] [--json]`

Writes `usb-recipe.json` (`ia.usb.recipe/1`). Does not download and does not write a disk. The default base is a Debian bookworm disk image. `mint-xfce` remasters the pinned Linux Mint 22.3 Xfce ISO and cannot hold a file of 4 GiB or larger. `payload` is an ext4 filesystem that does not boot. Details and the burn steps are in `docs/usb.md`.

### `ia usb build [--dry-run] [--smoke] [--output file] [--bag dir]`

Reads `usb-recipe.json`, or `bag.json` inside `--bag`. The bag's files are the payload; the image is still written under the armory. Refuses when a selected file is not on disk. Does not write a physical device.

### `ia usb update [--replan] [--smoke]`

Rebuilds from the recipe. `--replan` selects again with the same stick, RAM, runtime, and base. A payload-only change rewrites the payload partition, or relinks the Mint ISO, and does not run debootstrap again when the base cache matches.

### `ia usb write --device /dev/sdX --confirm`

Runs `dd` onto that whole disk. Refuses a partition, a disk that holds `/`, a mounted disk, and a request without `--confirm`.

### `ia app [--root <dir>] [--port 7788] [--no-window]`

What the installed app runs. Opens the armory used last, or creates `IntelligenceArmory` in the home folder, serves it on `127.0.0.1`, and opens a window. If the app is already open, it opens another window on it. It stops the model and the library reader and exits after ten minutes with no window open and nothing downloading. The last armory is kept in `settings.json` in the per-user application folder, or in `IA_SETTINGS`.

When `hf`, `gh`, or `pmtiles` is not on the PATH, `ia queue start` does that download itself, to the same place.

### `ia serve [--host 127.0.0.1] [--port 7788] [--token secret] [--api-only]`

Local web UI and the JSON API in `APP_FACTS.md`. Non-loopback hosts require a token. `--api-only` serves the JSON API without the static UI, so a dev server can proxy `/api` before `apps/web/build` exists. `pnpm dev` uses that mode.

### `ia mcp`

MCP stdio. Content-Length framed JSON-RPC. Tools:

| Tool | Effect | Confirm |
| --- | --- | --- |
| `ia_scan` | scan, writes inventory.json | no |
| `ia_inventory` | read inventory | no |
| `ia_plan` | write plan.json | no |
| `ia_fit` | read-only | no |
| `ia_queue_add` | queue only | no |
| `ia_queue_start` | download | `confirm: true` required, otherwise an error and no download |
| `ia_queue_status` | read queue | no |
| `ia_verify` | re-hash, including knowledge packs. Optional `scope`, `quick`, `sample` | no |
| `ia_endpoints` | read runs and registered endpoints | no |
| `ia_packs` | list packs and whether each is on disk. Optional `tier`, `downloaded` | no |
| `ia_search` | search downloaded packs. Returns citations. May start kiwix-serve on 127.0.0.1. Optional `pack`, `limit`, `start` | no |
| `ia_read` | read one citation as text. Loopback or `knowledge/` only | no |
| `ia_index_status` | read the semantic index. Does not embed | no |

`ia_queue_start` also accepts `dry_run: true` together with `confirm: true`. `ia_endpoints` does not start or stop a runtime. `ia_search` does not download. Set `start` to false to refuse launching kiwix-serve. `ia_read` does not start a server.

## JSON shapes

Catalog item, pack item, inventory entry, plan, and armory config are documented by the files themselves and by `packages/core/src/types.ts`. The schemas are `ia.catalog/1`, `ia.packs/1`, `ia.packs.local/1`, `ia.packs.plan/1`, `ia.packs.list/1`, `ia.inventory/1`, `ia.plan/1`, `ia.armory/1`, `ia.queue/1`, `ia.catalog.local/1`, `ia.verify/1`, `ia.runs/1`, `ia.endpoints/1`, `ia.search/1`, `ia.read/1`, `ia.index/1`. Packs stay out of `ia.catalog/1`. A `runs.json` row with `kind` `kiwix` is listed by `ia endpoints` and left out of `ollanet.hosts`.
