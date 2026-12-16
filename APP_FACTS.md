# APP_FACTS

Facts for the local web UI served by `ia serve`.

```yaml
bind_default: 127.0.0.1:7788
auth: none on loopback; Bearer token required for any other host
files_shared_with_cli: true
views: [Inventory, Planner, Queue, Runtimes]
```

The UI and the CLI read and write the same JSON files. A plan a bot writes shows up in the planner. A scan the UI starts shows up in `ia inventory --json`.

## Views

### Inventory (`/`)

Reads `inventory.json` via `GET /api/inventory`. Shows unique bytes, the logical sum (shared Ollama blobs counted per tag), which Ollama store is actually served, and the mismatch banner when `OLLAMA_MODELS` and the running server disagree.

Flags are shown as written: duplicates, format overlaps, cloud proxies, broken symlinks, datasets. Unreadable paths are listed with their error code and are not shown as 0 bytes.

`POST /api/scan` scans `armory.json` `roots.scan` and rewrites `inventory.json`. It does not modify the stores.

### Planner (`/planner`)

Hardware presets, with the selection size on each toggle: 12 GB, 24 GB, 64 GB, 128 GB Practical, Unlimited. Masters keep/drop. Sort default, largest, smallest. A disk budget bar compares selected bytes with the budget and, when the platform can say, free space on the armory volume.

Deferred rows stay in the table with their reason. Badges: gated, license review, estimate, Ollama cloud proxy, master, quant.

`POST /api/plan` writes `plan.json`. PowerShell and bash buttons call `GET /api/script?shell=pwsh|bash` and show the script. The page does not run it.

### Queue (`/queue`)

Lists `queue.json`. Add by catalog id or from the current plan. `ia init` writes `plan.json` with an empty selection, and `GET /api/plan` only computes the active preset in memory, so Add from plan fills that file in before queueing when the saved selection is missing or empty. The page reports how many jobs were added, that they were already queued, or that the plan has no selection. Dry run shows the exact commands and preflight lines. Start is disabled until the confirm box is ticked; the request sends `confirm: true`. With `confirm: true` the server launches the run in the background and returns immediately: `202` and `{ "running": true, "queue": ... }` when a run starts, or `200` with `already_running: true` when that armory is already downloading. The page polls `GET /api/queue` about every 1.5 seconds while a job is `running`. Running and paused jobs show bytes, a percent, a progress bar, and the latest log line. Done jobs show the final size without the bar or the log line. Failed jobs show the error and any partial size. Targets and log lines truncate, with the full text on hover and a copy control. Pause stops queued work and terminates the active child process. Partial files are kept. Every button surfaces a failure instead of failing silently.

### Runtimes (`/runtimes`)

Catalog items whose kind is `runtime` or `repo`: llama.cpp, Ollama, vLLM, ComfyUI, whisper.cpp, kiwix-tools, the wheelhouse, and the mirrored apps. Above that list, the page shows running processes from `runs.json` and registered remotes from `endpoints.json`. Start takes a catalog id and calls `POST /api/runs/start`. Stop calls `POST /api/runs/stop` with the run id. A stopped or failed model run can be started again. A Kiwix row is listed there too; `ia kiwix` starts it, and Stop calls the same runs endpoint. Registered servers are remote: the page does not start them. There is no chat box.

The page polls `GET /api/endpoints` about every 1.5 seconds while a run is `starting`.

Verify runs `POST /api/verify` and shows the report in `logs/verify-last.json`.

The verdict is `not_baselined` when `manifests/SHA256SUMS` has no entries (that file starts empty). `clean` means every recorded file matched. Extras alone, after a baseline exists, are `untracked`. `changed` and `missing` are failures. The page shows those four counts separately, groups untracked files by folder, and formats `checked_at` in local time.

`POST /api/verify/baseline` with `{"confirm": true}` rewrites `manifests/SHA256SUMS` for the files currently under `weights/`, `runtimes/`, and `knowledge/`, then verifies. Without `confirm: true` it returns 400 and does not write. Files are not deleted. `POST /api/verify` accepts optional `scope` (`"knowledge"` or `"weights,runtimes,knowledge"`), `quick`, and `sample`. Pass one of `quick` or `sample`. The report's `packs` array is one row per downloaded knowledge pack.

## HTTP API

All bodies are JSON. Errors are `{ "error": "..." }` with a 4xx status.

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
| GET | `/api/packs/plan?tier=K0` | packs, plan.json or the active preset, armory budget | nothing. `tier` defaults to K0. `budget` accepts the same sizes as `ia plan` |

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
