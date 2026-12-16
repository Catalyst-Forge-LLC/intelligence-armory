---
title: Search, index, and MCP
---

`ia search` ranks hits across packs that are already on disk. It is not a chat window. It does not download a pack. Every hit includes the pack id and the license recorded for that pack.

```bash
ia search "solar still" --pack zim:wikipedia_en_all_mini --json
ia read "http://127.0.0.1:8080/content/wikipedia_en_all_mini_2026-09/A/Solar_still" --json
```

`--json` prints `ia.search/1`. A result has `title`, `snippet`, `pack_id`, `kind`, `license` (`id`, `review`, `attribution`), `citation`, `score`, and `source` (`kiwix` or `keyword`). Higher `score` is better.

A ZIM hit is a loopback `kiwix-serve` URL. The request is `GET /search?pattern=...&content=<book>&format=xml`, one book at a time. When a ZIM is present and no Kiwix server is running, search starts `kiwix-serve` on `127.0.0.1` and records it in `runs.json`. `--no-start` only queries a server that is already up. Search does not stop a server it started.

A doc, dataset, or text hit is a path under `knowledge/`. The keyword scan is capped at 8 MB, 400 files, and 200 hits. `keyword_truncated` is true when the cap is hit. Map packs (`pmtiles`) are not searched this way. Place search is [Offline maps](/docs/maps).

`ia read <citation>` returns plain text (`ia.read/1`) so a caller can quote the hit, with the pack id and license when the path or URL matches a pack. HTML is reduced to text. An http citation must be loopback, and redirects are followed only while they stay there. A file citation must be under `knowledge/`. The text is capped at 48,000 characters.

## Semantic index

`ia index build` is optional. It embeds the lead of each downloaded article into `indexes/semantic.sqlite` (sqlite-vec, schema `ia.index/1`). The default embedder is the go-bag `hf:Qwen/Qwen3-Embedding-0.6B-GGUF`, via `llama-server --embedding` on `127.0.0.1:8091`, unless you pass `--embedder`. Ollama is used when that catalog item's runtime is `ollama`.

```bash
ia index build --dry-run
ia index build --pack zim:wikipedia_en_all_mini
ia index status
ia search "solar still" --no-index
```

ZIM articles are read from the file. Docs, HTML, and jsonl are read from the pack directory. `--max-chunks` defaults to 1024. `--dry-run` prints chunk counts and a size and time estimate and does not start a server. A pack is skipped when its sha256 is unchanged. A stopped build resumes. `--rebuild` replaces the file. `ia index status` reports progress and a stale hash. It does not embed.

When `indexes/semantic.sqlite` exists, `ia search` fuses those hits with kiwix and keyword hits. When the file is absent, search is the keyword path and does not change. `--no-index` forces that keyword path.

## MCP

`ia mcp` speaks MCP over stdio. Content-Length framed JSON-RPC. `ia_search` and `ia_read` return the same citations as the CLI. `ia_index_status` reads the semantic index and does not embed. `ia_queue_start` does nothing unless the arguments include `confirm: true`. There is no delete tool.

| Tool | Effect | Confirm |
| --- | --- | --- |
| `ia_scan` | scan, writes inventory.json | no |
| `ia_inventory` | read inventory | no |
| `ia_plan` | write plan.json | no |
| `ia_fit` | read-only | no |
| `ia_queue_add` | queue only | no |
| `ia_queue_start` | download | `confirm: true` required |
| `ia_queue_status` | read queue | no |
| `ia_verify` | re-hash, including knowledge packs | no |
| `ia_endpoints` | read runs and registered endpoints | no |
| `ia_packs` | list packs and whether each is on disk | no |
| `ia_search` | search downloaded packs, with citations | no |
| `ia_read` | read one citation as text | no |
| `ia_index_status` | read the semantic index | no |

`ia_search` may start `kiwix-serve` on `127.0.0.1`. Set `start` to false to refuse that. `ia_read` does not start a server. `ia_search` does not download.
