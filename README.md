# Intelligence Armory

<img src="design/logo/mark.png" width="200" alt="" />

Intelligence Armory (`ia`) is a local, offline-first tool for keeping a personal archive of open-weights models and the runtimes that run them. It answers four questions from plain files on disk: what is already here, what is worth keeping for this machine, did the bytes arrive intact, and can the stack still be installed if the upstream disappears.

It does not host models, run chat, fine-tune, quantize, or delete anything it finds. Duplicate cleanup is reported. Downloads go only into the armory root, and only when you ask.

## Layout

One directory you choose, for example `S:/IntelligenceArmory` or `~/IntelligenceArmory`:

```text
armory.json            roots, hardware preset, budget, catalog sources
catalog.json           merged catalog (the December 2026 seed, then whatever you sync)
catalog.local.json     your overrides and private entries; sync never overwrites this
inventory.json         last scan
plan.json              current selection
queue.json             download jobs
weights/hf/<org>/<repo>/
weights/ollama/        archive Ollama store, not your daily one
weights/loose/
runtimes/repos/        git clone --mirror
runtimes/bin/
runtimes/wheels/
manifests/SHA256SUMS   hash, size, relative path
logs/
```

Paths inside the armory are forward-slash and relative when they can be, so a copied root still resolves on Windows, macOS, or Linux. Secrets such as a Hugging Face token stay in the environment (`HF_TOKEN` or `HUGGING_FACE_HUB_TOKEN`), never in `armory.json`.

## Install

Node.js 20 or newer, and pnpm 10 (the version is pinned in the root `package.json` `packageManager` field).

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

## Use

```bash
ia init --root ~/IntelligenceArmory --scan "$HOME/.ollama/models;$HOME/.cache/huggingface"
ia scan --json
ia plan --preset 128gb --budget 5tb --masters keep --json
ia fit 12 --json
ia export-script --shell pwsh > get-armory.ps1
ia export-script --shell bash > get-armory.sh
ia queue add hf:openai/gpt-oss-120b
ia queue start --dry-run
ia queue start
ia verify --json
ia serve --host 127.0.0.1 --port 7788
ia mcp
```

`ia serve` binds to `127.0.0.1` unless you pass another host. Any non-loopback bind, including a Tailscale address, requires `--token`. Clients then send `Authorization: Bearer <token>`.

Every read and plan command accepts `--json` and writes logs to stderr, so stdout stays parseable. Exit codes: `0` ok, `1` error, `3` verify found missing or changed files, `4` queue preflight failed.

## Presets

| Preset | Run ceiling | What it keeps |
| --- | --- | --- |
| `12gb` | 10 GB | Recommended files that fit, plus Tier 1 BF16 masters if `--masters keep` |
| `24gb` | 22 GB | Same rule |
| `64gb` | 50 GB | Same rule |
| `128gb` | 112 GB | **128 GB Practical.** Also keeps recommended files up to 256 GB (twice the machine), so video models and FP8 MoE weights that need some offload stay in the plan |
| `unlimited` | none | Every downloadable catalog item that fits the disk budget |

With `--masters keep` and a 5 TB budget, `ia plan --preset 128gb` selects **1.81 TB** (1,806,660,000,000 bytes) from the bundled December 2026 catalog. Kimi-K3.1-Pro is deferred: `1.56 TB; Q4 still ~1.5 TB, beyond 128 GB`. Dropping masters removes the Qwen4-35B-A3B BF16 master, which sits just above the 112 GB run ceiling.

Sizes in the catalog are decimal gigabytes from the December 2026 survey. Entries whose upstream size was an estimate are marked `bytes_estimated`.

## What the scanner is careful about

- `OLLAMA_MODELS` can disagree with the running server. On the machine this catalog was surveyed from, the variable says `Z:\models` and the server serves `C:\Models`. IA records both and marks which store is actually served.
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

`ia verify` re-hashes `manifests/SHA256SUMS` and writes `logs/verify-last.json`. `ia init` starts that manifest empty. `ia verify --baseline` records checksums for the files currently under `weights/` and `runtimes/`.

## Catalog

The seed is the 132-item December 2026 survey in `data/sources/december-2026-survey.json`, converted by `scripts/import-catalog.py` into `packages/core/data/catalog.json`.

`catalog.local.json` can hide ids, override fields, or add private items. `ia catalog sync --file feed.json --sig feed.sig --public-key key.pem --accept` verifies an ed25519 signature before replacing `catalog.json`. Without `--accept` it only prints the diff. It never writes `catalog.local.json`.

## Agents

`TOOL_FACTS.md` is the CLI contract. `APP_FACTS.md` is the local web UI and JSON API. `ia mcp` speaks MCP over stdio. `ia_queue_start` does nothing unless the arguments include `confirm: true`. There is no delete tool.

## License

MIT. See [LICENSE](LICENSE). Model weights keep their own licenses. IA records the license id and a review flag; it does not grant one.
