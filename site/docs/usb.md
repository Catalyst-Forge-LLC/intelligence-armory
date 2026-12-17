---
title: Live USB
---

Build a bootable image from an archive recipe. The image is a file: a small Linux system, one model server, the models that fit the stick, and knowledge packs in the space left.

Burning the stick is a separate step. It does not run unless you confirm it.

## What you need

- The small models already downloaded. Download the pocket packs too, if you want books on the stick.
- Linux tools to build the image. On Windows or macOS, use Docker or WSL. Planning works wherever Node runs.
- The stick, and a second look at the device name before you burn.

## What this gives you

A machine can boot the stick and work from the files you packed. No account. No network.

On boot: a menu, a model server on that machine only, and the book reader when a book is on the image. There is no password and no remote login. This is a live system for the machine in front of you.

| Stick | What you get with llama.cpp, the default |
| --- | --- |
| 16 GB | Three small chat models: Qwen2.5-7B Instruct, Qwen3-4B, and Phi-4-mini. |
| 64 GB | Those three, the small embedding model, and the pocket Wikipedia. |

The default system is Debian. It can hold large files.

`--base mint-xfce` builds a Linux Mint desktop instead. Use it when you want a screen and a browser. The Mint image holds the small go-bag models. Put large practical models on the Debian image.

`--base payload` writes the files only. It does not boot.

## Why it matters

Use the stick on a computer you do not administer, or do not want to change. The files are the ones you packed. The network is not required.

## What to do

**1. Write the recipe.**

```bash
ia usb plan --stick 32gb --region europe/france --json
```

32 GB is a valid stick size. The command prints what fits. `--region` saves a home or travel region into that recipe. Repeat the flag, or pass a comma-separated list. The region is packed when it fits. See [Offline maps](/docs/maps). `ia bag` can copy that same selection into a folder first. See [Go-bag](/docs/bag).

**2. Build the image.** This does not open a disk.

```bash
ia usb build
```

**3. When the packed files change and the base system has not, update the packed files.**

```bash
ia usb update
```

**4. Burn only when the device is the stick.**

```bash
ia usb write --device /dev/sdX --confirm
```

## On boot

The model server binds to this computer, port 8080. When the archive holds a Linux Ollama program, Ollama binds to this computer, port 11434. The book reader uses port 8081 when a book is on the image.

The console logs in and opens a menu. It prints `IA_LIVE_READY` when the server answers. Build with `--smoke` to add one test call. The console then prints `IA_SMOKE_OK` or `IA_SMOKE_FAIL`.

## Burn

`ia usb build` prints the burn commands. It does not open a disk.

**1. Debian disk image.** Rufus in DD Image mode, balenaEtcher, or `dd`. Rufus in ISO mode will not boot this file.

**2. Mint image.** Rufus in ISO mode, balenaEtcher, or `dd`.

**3. Or let the tool run `dd`.** The device must be a whole disk (`/dev/sdb`, `/dev/nvme0n1`), not a partition. The command refuses a disk that holds `/`, a disk with a mounted partition, or a run with no `--confirm`.

```bash
sudo dd if=ia-live.img of=/dev/sdX bs=4M conv=fsync status=progress
```

## Windows and macOS

Plan on any machine where Node runs. Build in Docker or in WSL.

**Docker.** The image is Node 22 and contains this repo. Mount the archive only.

```text
docker build -t ia-usb -f scripts/usb-builder.Dockerfile .
docker run --privileged --rm -v "$ARMORY":/armory ia-usb usb build --root /armory
```

Under Git Bash, prefix the run line with `MSYS_NO_PATHCONV=1`. The container is privileged because the disk image is assembled with mounts and a bootloader install.

**WSL.** Clone the repo into your Linux home (`~/intelligence-armory`) and install dependencies there. Do not build from a checkout under `/mnt`. The archive folder can stay on `/mnt`.

rsync, used by some knowledge packs, is not part of this image build. Windows does not include it. WSL can run it.

## Caution

Confirm the device name before you burn. A wrong disk is overwritten.

Two Debian builds are not promised to match byte for byte. The publisher's archive moves. Booting the image changes it, because the guest writes its own journal. The checksum beside the image is the fingerprint of the file you have.

The boot test on 16 December 2026 was a virtual machine. Boot your own image and confirm the menu before you trust the stick.

Redistribute Gemma and Llama 3.2 on this stick only under their own terms.

The catalogued Ollama release has no Linux program. Put a Linux `ollama` program in the archive before you build an Ollama image.

## Reference

`ia usb plan` writes `usb-recipe.json`. `ia usb build` reads that file, or the recipe inside `--bag`, and writes `usb/ia-live.img` or `usb/ia-live.iso`, a sibling `.sha256`, and `usb-build.json`.

The planner assumes 32 GB of RAM unless you pass `--ram`. The stick is not the computer. A model is eligible when its minimum memory is at or under the number you pass.

A stick sold as 16 GB is 16,000,000,000 bytes. The planner reserves the base system, the model program, and slack, then lets models use 70% of what remains, and at most `--models` chat models (default 3).

`--runtime ollama` on a 16 GB stick selects Granite 4.2 8B. The Linux program must be at `runtimes/bin/ollama/ollama`.

Do not mount a Windows checkout into the Docker image. Build from the image's own copy of this repo.

Notes and checksums from the 16 December 2026 virtual-machine boot are in `docs/usb.md` in the repository. Mint 22.3 is pinned in that note. That test did not boot Mint and did not write a physical stick.
