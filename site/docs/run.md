---
title: Run
---

## What

Run starts a model you already stored. It listens on this computer only. You point Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client at that address, and you chat with the model from that client.

## What for

The model is on disk. The network is optional. You want the program from the archive, not from whatever happens to be installed today, so the same archive still starts after a download site is gone. The archive keeps the model and the runner ready to launch, so you can start the model and chat with it from the client you already run.

## How

You need the model file in the archive, and the matching program. The catalog says whether that model runs under llama.cpp or under Ollama. Those are the two programs that start a stored model. After the server is up, Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, and other OpenAI-compatible or MCP clients can talk to it.

To ask a stored model something, open [Ask](/docs/ask). It starts the model for you. To run a model for another app, switch to **Advanced** and open **Programs**.

1. Enter the catalog id of a model you already stored.
2. Start it. The page records the address.
3. Point Unsloth, Ollama, Open WebUI, LM Studio, llama.cpp, or another OpenAI-compatible or MCP client at that address.
4. Stop a run from the same page. Stop does not delete files.

The Programs page also shows the check that the files still match, and any server you recorded on another machine. Registered servers stay remote. The page does not start them.

## From the command line

**1. Print the command first.**

```bash
ia run hf:unsloth/Qwen4-35B-A3B-GGUF --alias qwen4 --dry-run
```

The dry run prints the arguments, the environment the tool sets, the program path inside the archive, and which files were checked. It does not start the program.

**2. Start it.** Run the same command without `--dry-run`.

**3. List what is running.**

```bash
ia run --list
```

A process that has already exited is marked exited.

**4. Stop.** Stop does not delete files.

```bash
ia run --stop
ia run --stop <id>
```

The first stops every running process. The second stops one, by run id or by catalog id.

**5. Record a server on another machine you already run.**

```bash
ia endpoints add workstation http://workstation.local:8000/v1 --model qwen4 --kind omlx
ia endpoints --json
```

`ia endpoints` lists local servers the archive started and servers you registered. It does not start or stop them.

To use the list with [ollanet](https://ollanet.dev), copy the hosts and aliases from the JSON into ollanet's config. ollanet does not read the archive's endpoint file. A Kiwix reader is listed and left out of the ollanet hosts. Kiwix serves books, not models.

## Reference

The listener is this computer only. A program on your PATH is not used. If the check fails, the run does not start. Extract the program archive for this operating system before you run. A zip that is still zipped is not a program. Secrets are not written into the run record.

llama.cpp runs `llama-server` from `runtimes/bin/llama.cpp`. Ollama runs from `runtimes/bin/ollama`, with its model store at `weights/ollama` and its port at 11435. That store is the archive copy, not a daily Ollama on port 11434.

Before a start, the program is checked against `manifests/SHA256SUMS`. Weight files at or under 64 MB are checked again. Larger weights must already have a checksum row, and the size must match. A missing file is not downloaded. A file with no checksum, a size mismatch, or a bad hash is not verified.

`ia endpoints --json` is the document `ia.endpoints/1`, with `endpoints`, `ollanet.hosts`, `ollanet.aliases`, `runs`, and `registered`. oMLX, llama-server, vLLM, LM Studio, Unsloth, and Open WebUI are recorded as OpenAI-compatible when they speak that protocol. Archive Ollama is recorded as Ollama, and its URL is still the OpenAI base. Aliases are a machine name plus a model name. Names that contain a colon are skipped.

GGUF in a catalog id is the model-file format llama.cpp reads.
