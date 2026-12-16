---
title: Run and endpoints
---

`ia run` starts a model the catalog already maps to a runtime. The model's `runtimes` field decides. It is not a chat app and not an inference engine. The process listens on `127.0.0.1` only. A binary on `PATH` is not used.

```bash
ia run hf:unsloth/Qwen4-35B-A3B-GGUF --alias qwen4 --dry-run
ia run --list
ia run --stop
```

`--dry-run` prints the argv, the environment ia sets, the armory-relative binary path, and which files were checked. It does not spawn. Secrets are not copied into `runs.json`.

## Which binary

`llama.cpp` runs `llama-server` from `runtimes/bin/llama.cpp` (the `git:ggml-org/llama.cpp:bin` release, extracted for this machine). `ollama` runs the `ollama` binary from `runtimes/bin/ollama` (the `git:ollama/ollama:bin` archive), with `OLLAMA_HOST=127.0.0.1:11435` and `OLLAMA_MODELS` pointed at `weights/ollama`. That is the archive store, not your daily Ollama on port 11434.

The runtime binary is re-hashed against `manifests/SHA256SUMS`. Weight files at or under 64 MB are re-hashed. Larger weights must already have a checksum row and the size must match. A missing file is `not downloaded`. A file with no checksum, a size mismatch, or a bad hash is `not verified`. A `.zip` in `runtimes/bin/` is not a binary. Extract the archive for this OS.

`ia run --list` marks a dead pid as `exited`. `ia run --stop` stops every running process. `ia run --stop <id>` stops one, by run id or catalog id. Stop does not delete files.

## Endpoints, and ollanet

`ia endpoints --json` lists OpenAI-compatible bases (`…/v1`) for running local processes and for servers you registered. The document is `ia.endpoints/1`, with `endpoints`, `ollanet.hosts`, `ollanet.aliases`, `runs`, and `registered`.

```bash
ia endpoints add sam-macbook http://sams-macbook-pro:8000/v1 --model qwen4 --kind omlx
ia endpoints --json
```

oMLX, llama-server, vLLM, and LM Studio are `backend: "openai"` in the `ollanet` object. That is the shape [ollanet](https://ollanet.dev) stores under `config.hosts`: `name`, `host`, `port`, `backend`. Aliases match ollanet's alias map (`machine` plus `model`) and skip names that contain a colon.

ollanet does not read `endpoints.json`. Paste `ollanet.hosts` and `ollanet.aliases` into its config. Archive Ollama is `backend: "ollama"` on port 11435, and its `url` is still the OpenAI `/v1` base.

A `runs.json` row with `kind` `kiwix` is listed and left out of `ollanet.hosts`. Kiwix is not an OpenAI server. `ia endpoints` does not start or stop a runtime.

The Runtimes page shows the same runs and the registered remotes. There is no chat box. Start takes a catalog id. Registered servers are remote: the page does not start them.
