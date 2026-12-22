---
title: Search
---

## What

Search looks up a passage in the books and files you already stored. Each hit names the pack and the license. Read one hit when you need the words to quote. This is live lookup on this computer. The books answer from the drive.

## What for

The network is down and you need a page you can point at: which pack, which license, which words. Search is a lookup, and it does not download. For an answer in plain words, use [Ask](/docs/ask).

## How

Switch the app to **Advanced** and open Search. Type the words. The page names the pack and the place to quote when a pack is on disk.

![A search with its results and a passage](/screenshots/search.webp)

Pick a result to read the passage. Open the full page, or copy the words with their source.

**How search works here**, at the bottom of the page, says whether search by meaning is set up and lists any books it couldn’t search.

You need packs already on disk. For packaged books, search starts a reader on this computer if none is running.

## From the command line

**1. Search.**

```bash
ia search "solar still" --pack zim:wikipedia_en_all_mini --json
```

**2. Read one result.** Pass the citation the search printed.

```bash
ia read "http://127.0.0.1:8080/content/wikipedia_en_all_mini_2026-09/A/Solar_still" --json
```

A book hit is a local address. A document or text hit is a path under `knowledge/` in the archive.

**3. Build a meaning index when you want related passages, not only the words you typed.** The index stores the opening of each downloaded article. A meaning index finds passages that are about the same thing, even when the words differ.

```bash
ia index build --dry-run
ia index build --pack zim:wikipedia_en_all_mini
ia index status
```

The default is the small embedding model from the [Go-bag](/docs/bag), run on this computer. Pass `--embedder` to use another model from the catalog.

`--dry-run` prints the amount of work and does not start a server. A pack whose checksum has not changed is skipped. A stopped build resumes. `--rebuild` starts the file over. `ia index status` reports progress. It does not build the index.

When the index exists, search mixes those hits with the word search. When it does not, search stays a word search. Force the word search with:

```bash
ia search "solar still" --no-index
```

**4. Let an assistant on this computer call the archive.** `ia mcp` lets a local assistant search and read the archive. Search and read return the same citations as the commands above. The protocol name is in Reference.

| Tool | What it does | Confirm |
| --- | --- | --- |
| `ia_scan` | Scan. Writes the inventory. | no |
| `ia_inventory` | Read the inventory. | no |
| `ia_plan` | Write the model plan. | no |
| `ia_fit` | Report what a memory size would keep. | no |
| `ia_queue_add` | Add jobs. Does not download. | no |
| `ia_queue_start` | Download. | `confirm: true` required |
| `ia_queue_status` | Read the queue. | no |
| `ia_verify` | Check files, including knowledge packs. | no |
| `ia_endpoints` | Read runs and registered servers. | no |
| `ia_packs` | List packs and whether each is on disk. | no |
| `ia_search` | Search downloaded packs. | no |
| `ia_read` | Read one citation as text. | no |
| `ia_index_status` | Read the meaning index. Does not build it. | no |

There is no delete tool.

`ia_search` starts the book reader on this computer when no reader is running. Set `start` to false to refuse that. `ia_read` does not start a reader. Search does not stop a reader it started, and it does not download.

An `ia read` address must stay on this computer, including after any redirect. A file must sit inside `knowledge/` in the archive.

Map packs are not in this search. Place search is [Offline maps](/docs/maps).

## Reference

`ia mcp` speaks the Model Context Protocol on standard input and output.

`ia search --json` prints `ia.search/1`. A hit has title, snippet, pack id, kind, license (id, review, attribution), citation, score, and source (`kiwix` or `keyword`). A higher score ranks first.

`ia read` prints `ia.read/1`: plain text, plus the pack id and license when the path or address matches a pack. HTML is reduced to text. The text stops at 48,000 characters.

Word search stops at 8 MB, 400 files, and 200 hits. The report says when a cap was hit. Book search asks the reader one book at a time.

The index file is `indexes/semantic.sqlite`. The default embedding server listens on `127.0.0.1:8091`. `--max-chunks` defaults to 1024. Ollama is used when that model's catalog entry runs under Ollama.

`--no-start` on `ia search` queries only a reader that is already up.
