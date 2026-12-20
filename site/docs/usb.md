---
title: Live USB
---

## What

A live USB is a bootable image: a small Linux system, one model server, the models that fit the stick, and knowledge packs in the space left. The image is a file. Burning the stick is a separate step. It does not run unless you confirm it.

On boot you get a menu, a model server on that machine only, and the book reader when a book is on the image. There is no password and no remote login. This is a live system for the machine in front of you.

## What for

The computer is not yours to change, or you do not want to change it. You still want a model and the Pocket library from files you chose.

| Stick | What you get with llama.cpp, the default |
| --- | --- |
| 16 GB | Three small chat models: Qwen2.5-7B Instruct, Qwen3-4B, and Phi-4-mini. |
| 64 GB | Those three, the small embedding model, and the pocket Wikipedia. |

The default system is Debian. It can hold large files.

`--base mint-xfce` builds a Linux Mint desktop instead. Use it when you want a screen and a browser. The Mint image holds the small go-bag models. Put large practical models on the Debian image.

`--base payload` writes the files only. It does not boot.

## How

Open the app with `pnpm dev` and choose Stick.

1. Pick the stick size and the RAM of the computer you will boot.
2. Pick a home region if you want that place's map on the stick. A region adds the street map and its source file when they fit.
3. Read the bar. It shows reserve, models, packs, and maps. Remove a row if you do not want it. The bar leaves space free on purpose.
4. Readiness names one path. On Windows and macOS that path is Docker. On Linux, with the tools installed, the build runs on this machine.
5. Press Build. The log stays on the page. Cancel stops it. A failure says what to fix.
6. Write with balenaEtcher, or Rufus in DD Image mode. The image path is on the page. A built-in writer lists removable drives only, and it asks you to type the device name.

When the image already exists and only the packed files changed, press Update an existing image. That rewrites the payload when the base system is unchanged.

![Update an existing image](/screenshots/usb-update.webp)

Update sits beside Build. It does not write a disk.

The model server on the stick answers on that machine, port 8080. The book reader uses port 8081 when a book is packed.

![Stick size](/screenshots/usb-stick.webp)

The stick size and the RAM of the computer you will boot.

![Home region](/screenshots/usb-region.webp)

A region adds that place's map when it fits.

![Stick plan](/screenshots/usb-plan.webp)

The plan for a 32 GB stick, with the capacity bar and the lists.

![Readiness](/screenshots/usb-ready.webp)

Docker is the path on a machine that does not have the Linux build tools.

![Build](/screenshots/usb-build.webp)

The build log while the image is written.

![Write](/screenshots/usb-write.webp)

Etcher or Rufus is the step that touches a disk. The image path is ready to copy.

Two Debian builds are not promised to match byte for byte. The publisher's archive moves. Booting the image changes it, because the guest writes its own journal. The checksum beside the image is the fingerprint of the file you have.

The boot test on 16 December 2026 was a virtual machine, a computer running inside another computer. Boot your own image and confirm the menu before you trust the stick.

Redistribute Gemma and Llama 3.2 on this stick only under their own terms.

The catalogued Ollama release has no Linux program. Put a Linux `ollama` program in the archive before you build an Ollama image.

## From the command line

`ia usb plan` prints a short summary and the next step. `--verbose` prints the reserve, the lists, and the Docker lines.

```bash
ia usb plan --stick 32gb --region europe/france
ia usb build
ia usb update
ia usb write --device /dev/sdX --confirm
```

`ia usb plan` writes `usb-recipe.json`. `ia usb build` reads that file, or the recipe inside `--bag`, and writes `usb/ia-live.img` or `usb/ia-live.iso`, a sibling `.sha256`, and `usb-build.json`.

The Docker image is Node 22 and contains this repo. Mount the archive only. Under Git Bash, prefix the run line with `MSYS_NO_PATHCONV=1`.

```text
docker build -t ia-usb -f scripts/usb-builder.Dockerfile .
docker run --privileged --rm -v "$ARMORY":/armory ia-usb usb build --root /armory
```

A disk image is written with Rufus in DD mode, balenaEtcher, or `dd`. Rufus in ISO mode will not boot it. `ia usb write` refuses a partition, a disk that holds `/`, a mounted disk, and a run without `--confirm`.

```bash
sudo dd if=ia-live.img of=/dev/sdX bs=4M conv=fsync status=progress
```

The planner assumes 32 GB of RAM unless you pass `--ram`. The stick is not the computer. A model is eligible when its minimum memory is at or under the number you pass.

A stick sold as 16 GB is 16,000,000,000 bytes. The planner reserves the base system, the model program, and slack, then lets models use 70% of what remains, and at most `--models` chat models (default 3).

`--runtime ollama` on a 16 GB stick selects Granite 4.2 8B. The Linux program must be at `runtimes/bin/ollama/ollama`.

Do not mount a Windows checkout into the Docker image. Build from the image's own copy of this repo.

Notes and checksums from the 16 December 2026 virtual-machine boot are in `docs/usb.md` in the repository. Mint 22.3 is pinned in that note. That test did not boot Mint and did not write a physical stick.
