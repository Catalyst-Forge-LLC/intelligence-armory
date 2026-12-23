# APP_FACTS

Facts for the local web UI served by `ia serve`.

```yaml
bind_default: 127.0.0.1:7788
auth: none on loopback; Bearer token required for any other host
files_shared_with_cli: true
modes: [simple, advanced]  # saved per browser as localStorage "ia-mode"; simple is the default
simple_views: [Ask, Pack, Take it]
advanced_views: [Ask, Inventory, Planner, Programs, Search, Maps, Take it, Connect]
```

The UI and the CLI read and write the same JSON files. A plan a bot writes shows up in the planner. A scan the UI starts shows up in `ia inventory --json`.

## Views

### Ask (`/ask`)

`POST /api/ask` with `{ "question", "model"?, "history"? }` answers with one JSON object per line: `status`, `sources`, `thinking`, `token`, `done`, `error`. Search terms come from the question. Pages that share fewer than about 60% of them are dropped, unless the page title itself is one of the terms. Up to four passages go to the model. `done.cited` holds the page numbers the answer used, `done.stray` the figures in it that are on none of the pages, and `done.grounded` is false when the answer came from the model's memory.

A question that looks medical is handled apart. With no page there is no answer. With pages, the model's text is held until it is finished and sent only when it cites a page and has no stray figure. Otherwise `done.withheld` is true.

`books: false` skips the search, except for a medical question. `think: true` lets the model reason first. Reasoning arrives as `thinking` lines, with empty text for a medical question.

`files` takes up to six of `{ "name", "kind": "text", "text" }` or `{ "name", "kind": "image", "data" }`, where `data` is a base64 data address. The page extracts the text from PDF and `.docx` itself and shrinks pictures to 1280 px. File text becomes numbered passages ahead of any book pages, up to about 12,000 characters, and `sources.partial` names files that were read in part. Books are searched beside a file only for a medical question. A file with several medical words counts as one. Pictures go only to a model that can see: `sees` in `GET /api/ask` comes from Ollama's `/api/show`, an `mmproj` file beside the weights, or a running server's `/props`. Pictures are never sent for a medical question.

Chats are saved by the page to `chats/<id>.json` (`ia.chat/1`) through `POST /api/chats/save`, and listed by `GET /api/chats?q=`. `open`, `rename`, and `delete` take an `id`. Deleting all needs `all: true` and `confirm: true`. `ia` commands do not read them, and Take it does not copy them.

Papers are ordinary files under `papers/<group>/`. `ia serve` answers `/api/papers` itself: list, `file?id=`, `add?shelf=&name=` with the file as the body, `note`, `move`, and `delete`. It refuses any request that is not from this computer with a loopback host name, even when the server is shared. No `ia` command and no MCP tool reads them. Take it copies them only with `papers: true`.

`POST /api/ask` takes `papers`, a list of `{id, name, shelf, text}` the page has read in the browser. The server ranks the parts against the question in memory, passes at most 12,000 characters to the model, and writes no index. With `papers` present, books are searched only for a health question, and a question no paper matches gets no answer from memory.

`GET /api/ask` lists the models Ask can use: ones already running, GGUF models in the armory, and models in an Ollama running on `127.0.0.1:11434`. Cloud tags are left out. Ask starts `llama-server` from port 8092 with an 8192-token context, and `kiwix-serve` from port 8080. All addresses are loopback.

### Pack (`/pack`)

`POST /api/kit/plan` takes `needs` (`internet`, `offgrid`, `care`, `learn`, `work`) and `size` (`small`, `full`) and returns the model, packs, and programs with sizes. The model is the first on a fixed list that suits this computer's memory. `POST /api/kit/start` with `confirm: true` writes the same `queue.json` and starts it. Programs are unpacked and recorded in `manifests/SHA256SUMS` when the queue finishes. `POST /api/armory/open` with a `folder` moves the running app to an armory there, creating one if needed. It is refused while something is downloading.

`GET /api/kit/refresh` works offline: it reports the age of the kit and is `due` after 180 days without a download or a check. `/api/kit/refresh/check` goes online. `/api/kit/refresh/apply` queues newer copies beside the old ones.

`GET /api/app/update` says whether a newer version of the installed app exists, and `POST` takes `on` or `dismiss`. The installed app asks `api.github.com` for the latest release of this repository at most once a day, sends only a `User-Agent`, and keeps the answer in its own `settings.json`. Turning it off stops the request. A copy run from the source code never asks. This is the only request the app makes that nobody pressed a button for.

### Take it (`/take`)

`POST /api/carry/plan` and `/api/carry/start` copy chosen models, packs, and programs to an armory in another folder. Each file is hashed as it is read, compared with the manifest, and hashed again from the destination. Nothing is deleted. The installed Windows app copies itself too. In Advanced, `/usb` and `/bag` are tabs here.

### Inventory (`/inventory`)

Reads `inventory.json` via `GET /api/inventory`. Shows unique bytes, the logical sum (shared Ollama blobs counted per tag), which Ollama store is actually served, and the mismatch banner when `OLLAMA_MODELS` and the running server disagree.

Flags are shown as written: duplicates, format overlaps, cloud proxies, broken symlinks, datasets. Unreadable paths are listed with their error code and are not shown as 0 bytes.

A Knowledge section lists packs already under `knowledge/`, from `GET /api/packs/held`. Each row shows the size on disk, the catalog size, and the license id. Non-commercial, no-derivatives, share-alike, and use-restriction licenses are badged. Packs with `license.review` are badged. iFixit is `cc-by-nc-sa-3.0` (non-commercial, share-alike). When `logs/freshness-packs.json` is an online check, a pack it marks outdated shows an update badge. The page does not contact upstream. When `logs/verify-last.json` has a `packs` row for that id, the status is that verify status (`verified`, `trust_on_first_download`, `changed`, `missing`, `partial`, `unverified`). The list does not hash the files again. A pack that is only queued still shows queued, downloading, paused, or failed. The scan button reloads the list. It does not move files.

`POST /api/scan` scans `armory.json` `roots.scan` and rewrites `inventory.json`. It does not modify the stores.

### Planner (`/planner`)

Hardware presets, with the selection size on each toggle: 12 GB, 24 GB, 64 GB, 128 GB, No limit. Masters keep/drop. Sort default, largest, smallest. A disk budget bar compares selected bytes with the budget and, when the platform can say, free space on the armory volume.

Deferred rows stay in the table with their reason. Badges: gated, license review, estimate, Ollama cloud proxy, master, quant.

`POST /api/plan` writes `plan.json`. PowerShell and bash buttons call `GET /api/script?shell=pwsh|bash` and show the script. The page does not run it.

### Knowledge, on the Planner

Tier buttons K0 Pocket, K1 Practical, K2 Deep, and K3 Archive. Each tier includes the one below it. Sizes on the buttons are the full tier, before the disk budget cuts anything. None clears the selection. Checking or unchecking a pack switches to that explicit list.

The combined bar is the model plan plus the knowledge selection, drawn against the same disk budget. It also shows free space on the armory volume and the reserve. K3 plus the 128 GB Practical model plan fits an 8 TB budget. License ids are badged on every pack. `license.review` is flagged. iFixit is `cc-by-nc-sa-3.0` and is badged non-commercial and share-alike.

The queue button calls `POST /api/packs/queue` with the tier or the explicit ids. The server refuses when the bytes still to download, plus `budget.reserve_bytes`, are larger than the free space it can see. The button does not download. Start stays on the Queue page and still requires confirm. Jobs land in `queue.json` with `pack_id` set, and the queue shows that id.

### Queue (`/queue`, the Downloads tab of Planner)

Lists `queue.json`. Add by catalog id or from the current plan. `ia init` writes `plan.json` with an empty selection, and `GET /api/plan` only computes the active preset in memory, so Add from plan fills that file in before queueing when the saved selection is missing or empty. The page reports how many jobs were added, that they were already queued, or that the plan has no selection. Dry run shows the exact commands and preflight lines. Start is disabled until the confirm box is ticked; the request sends `confirm: true`. With `confirm: true` the server launches the run in the background and returns immediately: `202` and `{ "running": true, "queue": ... }` when a run starts, or `200` with `already_running: true` when that armory is already downloading. The page polls `GET /api/queue` about every 1.5 seconds while a job is `running`. Running and paused jobs show bytes, a percent, a progress bar, and the latest log line. Done jobs show the final size without the bar or the log line. Failed jobs show the error and any partial size. Targets and log lines truncate, with the full text on hover and a copy control. Pause stops queued work and terminates the active child process. Partial files are kept. Every button surfaces a failure instead of failing silently.

### Programs (`/runtimes`)

Catalog items whose kind is `runtime` or `repo`: llama.cpp, Ollama, vLLM, ComfyUI, whisper.cpp, kiwix-tools, the wheelhouse, and the mirrored apps. Above that list, the page shows running processes from `runs.json` and registered remotes from `endpoints.json`. Start takes a catalog id and calls `POST /api/runs/start`. Stop calls `POST /api/runs/stop` with the run id. A stopped or failed model run can be started again. A Kiwix row is listed there too; `ia kiwix` starts it, and Stop calls the same runs endpoint. Registered servers are remote: the page does not start them. Chat is on Ask.

The page polls `GET /api/endpoints` about every 1.5 seconds while a run is `starting`.

### Maps (`/maps`)

MapLibre GL draws a PMTiles archive from `GET /api/maps`. The style, glyphs (`/map-assets/fonts/...`), and sprites (`/map-assets/sprites/v4/...`) are files shipped with the UI. The asset path is not `/maps`, so it does not collide with this page. The page does not request a tile CDN. Search calls `GET /api/maps/search` and flies to a hit. The corner line is `© OpenStreetMap contributors`, ODbL. An empty armory shows the `ia maps extract` command instead of a map. Below the map, search a Geofabrik region, add or remove it, and see the pinned PBF size and the estimated tile size. With none saved, the page suggests adding a home region.

Verify runs `POST /api/verify` and shows the report in `logs/verify-last.json`.

The verdict is `not_baselined` when `manifests/SHA256SUMS` has no entries (that file starts empty). `clean` means every recorded file matched. Extras alone, after a baseline exists, are `untracked`. `changed` and `missing` are failures. The page shows those four counts separately, groups untracked files by folder, and formats `checked_at` in local time.

`POST /api/verify/baseline` with `{"confirm": true}` rewrites `manifests/SHA256SUMS` for the files currently under `weights/`, `runtimes/`, and `knowledge/`, then verifies. Without `confirm: true` it returns 400 and does not write. Files are not deleted. `POST /api/verify` accepts optional `scope` (`"knowledge"` or `"weights,runtimes,knowledge"`), `quick`, and `sample`. Pass one of `quick` or `sample`. The report's `packs` array is one row per downloaded knowledge pack.

## HTTP API

All bodies are JSON, except `GET /api/maps/tiles`, which is the PMTiles byte range. Errors are `{ "error": "..." }` with a 4xx status.

| Method | Path | Reads | Writes |
| --- | --- | --- | --- |
| GET | `/api/health` | nothing | nothing |
| GET | `/api/armory` | armory.json | nothing |
| GET | `/api/catalog` | catalog.json + catalog.local.json | nothing |
| GET | `/api/inventory` | inventory.json | nothing |
| POST | `/api/scan` | the filesystem | inventory.json |
| GET | `/api/plan` | catalog, inventory, plan settings | nothing (recomputes in memory) |
| POST | `/api/plan` | catalog, inventory | plan.json, armory.json preset/budget/masters/sort |
| GET | `/api/fit?gb=12` | catalog, inventory | nothing |
| GET | `/api/queue` | queue.json | nothing |
| POST | `/api/queue/add` | catalog, plan | queue.json. Also plan.json and armory.json when the saved selection is missing or empty. The response is the queue plus `added` and `planned` counts; those counts are not stored in queue.json |
| POST | `/api/queue/start` | queue | with `{"confirm": true}` starts downloads in the background (202, or 200 if that root is already running) and writes queue.json as each job changes. `{"dry_run": true}` does not download. `ia queue start` on the CLI still waits until the run finishes |
| POST | `/api/queue/pause` | queue | queue.json |
| POST | `/api/queue/resume` | queue | queue.json |
| GET | `/api/verify` | logs/verify-last.json | nothing. The response adds `verdict` when the saved report predates that field |
| POST | `/api/verify` | manifests/SHA256SUMS and archived files | logs/verify-last.json |
| POST | `/api/verify/baseline` | archived files under weights/, runtimes/, and knowledge/ | manifests/SHA256SUMS and logs/verify-last.json. Requires `{"confirm": true}` |
| GET | `/api/runs` | runs.json | updates a dead pid to `exited` |
| POST | `/api/runs/start` | catalog, manifests/SHA256SUMS, runtimes/bin, weights | runs.json and a loopback process. Requires `catalog_id`. `{"dry_run": true}` does not spawn. Without dry_run the response is 202 while the process is `starting` |
| POST | `/api/runs/stop` | runs.json | runs.json. `{"id": "<run-id>"}` stops one. An empty body stops every running process. Does not delete files |
| GET | `/api/endpoints` | runs.json, endpoints.json | updates a dead pid to `exited` |
| POST | `/api/endpoints/add` | endpoints.json | endpoints.json. Requires `name` and `url` |
| POST | `/api/endpoints/remove` | endpoints.json | endpoints.json. Requires `name` |
| GET | `/api/script?shell=bash` | plan, catalog | nothing |
| GET | `/api/packs` | packs.json + packs.local.json, or the bundled packs catalog when packs.json is missing | nothing |
| GET, POST | `/api/packs/plan` | packs, plan.json or the active preset, armory budget, free space, files under knowledge/ | nothing. `tier` defaults to K0. `budget` accepts the same sizes as `ia plan`. POST `{ "ids": ["zim:ifixit_en_all"] }` plans that list instead of a tier. The body adds `selection`, `tier_totals`, `disk_free_bytes`, `reserve_bytes`, `space`, and `on_disk`. `tier_totals` are the full tier sizes, not the budget-fitted ones. `space.fits` is false when the selection still needs more than the free space plus reserve |
| GET | `/api/maps` | packs, `knowledge/pmtiles`, `knowledge/maps/geocoder.sqlite` | nothing |
| GET | `/api/maps/search?q=` | the geocoder sqlite | nothing. A missing index is 200 with `index: null` |
| GET | `/api/maps/tiles?id=` | one `.pmtiles` file under `knowledge/pmtiles` | nothing. Not JSON. Honors `Range` and answers `206`. `id` is a pack id or a path `knowledge/pmtiles/...pmtiles` |
| GET | `/api/maps/regions` | `armory.json` `map_regions` | nothing. Empty list includes a suggestion |
| GET | `/api/maps/regions/search?q=` | bundled Geofabrik region index | nothing |
| POST | `/api/maps/regions/add` | Geofabrik `-latest` redirect and `.md5` | `armory.json`. Requires `id`. Pins the dated PBF. Does not download it |
| POST | `/api/maps/regions/remove` | `armory.json` | `armory.json`. Requires `id`. Does not delete files |
| GET | `/api/packs/held` | packs, queue.json, files under knowledge/, logs/verify-last.json | nothing. Packs with nothing on disk, no queue job, and no verify row are omitted. `verify` is the saved per-pack status when the last report has one. It does not re-hash |
| POST | `/api/packs/queue` | packs, plan, queue, free space | queue.json, unless `dry_run` is true or free space is short. Body is `{ "tier": "K1" }` or `{ "ids": ["zim:ifixit_en_all"] }`, optional `budget`. Missing both is 400. Not enough free space is 409 and does not write the queue. `{}` is 400 |

`POST /api/plan` body fields: `preset`, `budget` (`5tb`, `20gb`, or a byte count), `masters` (`keep` or `drop`), `sort` (`default`, `largest`, `smallest`).

The plan response includes `preset_totals`, `selected`, `deferred`, `totals`, and `free_bytes` when `statfs` works. `free_bytes` is not stored in `plan.json`.

## Binding

```bash
ia serve --host 127.0.0.1 --port 7788
ia serve --host 100.x.y.z --port 7788 --token "$(openssl rand -hex 16)"
```

The token is saved in `armory.json` `server.token` because you passed it on purpose. Do not commit that file if the token is in it. Loopback requests are not asked for the token. Every other host is.

Static files come from `apps/web/build` after `pnpm build`. Override with `IA_WEB_DIST`.

## Local development

`pnpm dev` runs `ia serve --api-only` beside the Vite dev server. Vite proxies `/api` to `IA_API_ORIGIN`, which defaults to `http://127.0.0.1:7788` (`IA_HOST` and `IA_PORT` change that default). The UI hot-reloads on port 5173 (`IA_WEB_PORT`) before `apps/web/build` exists. The API is the compiled CLI. A change under `packages/core/src` or `packages/cli/src` rebuilds it and restarts that process.

When no armory root is configured, `pnpm dev` initializes `.ia-dev/` and keeps going. `pnpm serve` is `ia serve` for the built UI and still needs an existing root. `pnpm preview` serves the production web build and uses the same `/api` proxy.
