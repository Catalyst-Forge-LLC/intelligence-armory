# Live USB

`ia usb` builds a bootable image from an armory recipe: a small Linux system, one runner (`llama-server` or Ollama), the models that fit a stick, and knowledge packs in the space that is left. The image is a file. Burning it is a separate, confirmed step.

```bash
ia usb plan --stick 32gb --json
ia usb build
ia usb update
ia usb write --device /dev/sdX --confirm
```

`ia usb plan` writes `usb-recipe.json` (`ia.usb.recipe/1`). `ia usb build` reads that file and writes `usb/ia-live.img` or `usb/ia-live.iso`, a sibling `.sha256`, and `usb-build.json`. The recipe is the input that makes a later build the same selection. The `.sha256` is the hash of the image you burn. Two Debian rootfs builds are not promised to be byte-identical; Debian's archive moves.

## What was chosen

Three ways to put an armory on a stick:

| Approach | What you get | Cost |
| --- | --- | --- |
| Remaster a pinned Mint Xfce ISO | A light desktop, browser, and the Mint live session, with our files added | The ISO is ISO 9660. One file cannot be 4 GiB or larger. Rebuilding the squashfs is the slow part; the payload can be relinked without unsquashing again. |
| Build a live system with debootstrap | A small Debian bookworm system we can actually boot and update | No Mint desktop. The payload is an ext4 partition, so model files can pass 4 GiB and `ia usb update` can rewrite that partition without debootstrap. |
| Stock ISO plus a data partition | Ventoy or a second partition holds the models. The stock ISO is untouched. | The stock system does not start llama-server. Someone still has to wire boot. |

The default is **debian-live**, a GPT disk image:

1. 1 MiB BIOS boot
2. 64 MiB EFI system partition
3. ext4 `IA-ROOT` — Debian bookworm minbase, a kernel, grub, curl, Python, and kiwix-tools
4. ext4 `IA-PAYLOAD` — models, packs, the runner, and the scripts that start them

`--base mint-xfce` remasters [Linux Mint 22.3 Xfce](https://mirrors.kernel.org/linuxmint/stable/22.3/linuxmint-22.3-xfce-64bit.iso) (`45a835b5dddaf40e84d776549e0b19b3fbd49673b6cc6434ebddbfcd217df776`, 3,033,710,592 bytes). Checksums were read from the kernel.org `sha256sum.txt` for that directory. Mint 27 was still a beta when this was pinned. The remaster keeps Mint's boot image (`xorriso -boot_image any replay`), replaces `casper/filesystem.squashfs` with one that starts the runner, and stores models and packs at `/ia` so they are not inside the squashfs.

`--base payload` writes only the ext4 payload. It does not boot.

Mint stays available because a desktop and a browser are what "open the chat UI" means on a machine with a screen. It is not the default, because **every GGUF in the December 2026 catalog is larger than 4 GiB**. The smallest llama.cpp file is `hf:OS-Software/Ternary-Bonsai-2-27B-Uncensored-Heretic-GGUF` at 14.7 GB. The smallest Ollama tag is `ollama:granite4.2:8b` at 5.3 GB. Neither fits in an ISO 9660 file. UDF hybrids do not fix this: Linux mounts the ISO 9660 tree. A Mint stick can hold packs whose files are under 4 GiB, and a `--model-file` that is too. Catalog models go on the disk image.

## Stick math

Sizes are decimal, same as the catalog. A stick sold as 16 GB is 16,000,000,000 bytes, not 16 GiB.

Reserved before any model or pack:

- debian-live base: 1.5 GB (planner reserve; the build measures the real rootfs)
- mint-xfce base: the ISO size plus 64 MB of remaster slack
- llama.cpp runner: 80 MB. This is the extracted CPU archive `llama-b13146-bin-ubuntu-x64.tar.gz` (23,896,132 bytes) from catalog id `git:ggml-org/llama.cpp:bin`. CUDA, Vulkan, Windows, and macOS archives in that release are not copied.
- Ollama runner: 200 MB placeholder. The catalogued release is `OllamaSetup.exe` and `Ollama.dmg` only. A Linux `ollama` binary has to be at `runtimes/bin/ollama/ollama`.
- Slack: 5% of the stick (at least 256 MB) plus 64 MB

Models may use 70% of what remains, and at most `--models` of them (default 2). Packs use `makePackPlan` on the leftover, default tier K0. The model order is small chat GGUFs first (`general-llm`, `compact`, `coding`), then other categories, then `uncensored`. That is the same fit-or-defer loop as `applyBudget`, not the 128 GB practical preset. A USB stick is a disk budget.

RAM is an assumption, default 32 GB, because the stick is not the machine. A model is eligible when `memory_gb.min` is at or under `--ram`. `ia usb plan` says when nothing in the catalog fits.

The image is sized to its contents unless `--full-stick` is set. A content-sized image dd'd onto a larger stick boots and leaves the rest of the stick unused. `--full-stick` allocates the planned size (the file is sparse) so a later payload is more likely to fit in the existing partition.

## On boot

The rootfs stub waits for `/opt/ia/start.sh` and runs it. That script lives on the payload, so changing it does not rebuild Debian.

- llama.cpp: `llama-server --host 127.0.0.1 --port 8080 --parallel 1`. One model is loaded with `-m`. Several models use `--models-dir`. The binary's own web UI is `http://127.0.0.1:8080`.
- Ollama: `OLLAMA_HOST=127.0.0.1:11434` and `OLLAMA_MODELS=/opt/ia/ollama`.
- ZIMs: `kiwix-serve` on `127.0.0.1:8081` when the binary is installed and a `.zim` is on the payload. The flags are `kiwixServeArgs` from `ia kiwix` (`--address=127.0.0.1`, never the default of every interface). The port is 8081 because llama-server already has 8080; `ia kiwix` itself uses 8080. Debian installs `kiwix-tools`. Mint uses it when the remastered system has it on `PATH`.
- tty1 and the serial console auto-login as root and open a menu: chat in the terminal, a shell, or power off. The terminal chat posts to the runner on localhost. There is no password and no SSH daemon. This is a live image, not a multi-user server.
- Mint also has an Xfce autostart entry that opens the chat UI.

`IA_LIVE_READY` is printed on the console when the runner answers its health URL. `--smoke` adds one `/completion` call and prints `IA_SMOKE_OK` or `IA_SMOKE_FAIL`.

## Update

`ia usb update` keeps the recipe's selection. `--replan` runs the planner again with the same stick, RAM, runtime, base, and pack tier.

| What changed | What runs |
| --- | --- |
| Payload files only, and they fit the existing payload partition | `mkfs.ext4` on that partition and a copy. No debootstrap. |
| Mint payload only | The cached squashfs is reused. xorriso relinks the ISO. |
| Payload no longer fits, or the OS stub / package list changed | The cached rootfs is reused when the base id matches; otherwise debootstrap runs again. |
| Base pin or image format changed | Full rebuild. |

The base id is the profile, the Mint checksum or `debian-bookworm-minbase`, the package list, and the rootfs stub. Payload scripts are not part of it.

## Burning

`ia usb build` prints the commands. It does not open a disk.

- Disk image: Rufus in **DD Image mode**, balenaEtcher, or `sudo dd if=ia-live.img of=/dev/sdX bs=4M conv=fsync status=progress`. ISO mode in Rufus will not boot this file.
- Mint ISO: Rufus in ISO mode, balenaEtcher, or the same `dd` line.
- `ia usb write --device /dev/sdX --confirm` runs that `dd`. The device must be a whole disk (`/dev/sdb`, `/dev/nvme0n1`), not a partition. It is refused when it holds `/`, when any of its partitions are mounted, or when `--confirm` is missing.

## Windows and macOS

debootstrap, parted, xorriso, and squashfs-tools are Linux tools. `ia usb plan` works anywhere Node runs. `ia usb build` on Windows or macOS should run in WSL or in Docker:

```bash
docker build -t ia-usb -f scripts/usb-builder.Dockerfile .
docker run --privileged --rm \
  -v "$ARMORY":/armory \
  -v "$PWD":/src \
  -w /src \
  ia-usb \
  node packages/cli/dist/main.js usb build --root /armory
```

The container is privileged because the image is assembled with loop mounts and `grub-install`.

## Try it

From a built checkout, with an armory that already has the CPU llama.cpp archive and a GGUF:

```bash
pnpm ia init --root ~/IntelligenceArmory
# runtimes/bin/llama.cpp/llama-b13146-bin-ubuntu-x64.tar.gz
# weights/loose/stories15M.gguf   (or any GGUF that fits)
pnpm ia usb plan --root ~/IntelligenceArmory --stick 16gb --packs off \
  --model-file weights/loose/stories15M.gguf
pnpm ia usb build --root ~/IntelligenceArmory --smoke
qemu-system-x86_64 -m 2048 -drive file=~/IntelligenceArmory/usb/ia-live.img,format=raw -display none -serial file:serial.log
```

A 16 GB plan with the default llama.cpp runtime selects **no catalog model**. The smallest catalog GGUF does not fit after the OS reserve. Use `--model-file`, `--runtime ollama` (and a Linux binary), or a 32 GB or 64 GB stick. A 64 GB plan at the default 32 GB RAM selects `hf:unsloth/Inkling-2-Mini-GGUF` and `hf:unsloth/Qwen3.8-27B-GGUF`, then K0 packs that fit, including the 14 GB Wikipedia intro ZIM, which is why that image is a disk image.

Pack files have to be downloaded first (`ia packs queue`, then `ia queue start`). The build stops and names anything the recipe asked for that is not on disk.

## What was verified

Unit tests cover the planner, the ISO 9660 cutoff, the partition layout, the update decision, and the refusal to write a disk.

On this machine (2026-12-16) a real image was built and booted:

- `ia usb plan --stick 16gb --packs off --model-file weights/loose/stories15M.gguf` selected that file and no catalog model.
- `ia usb build --smoke` wrote a 1,526,726,656 byte GPT image. The Debian rootfs measured 1,039,853,976 bytes. The planner reserves 1.5 GB, which covers it.
- QEMU (`qemu-system-x86_64 -m 2048 -display none`) showed the GRUB entry "Intelligence Armory", booted kernel 6.1.0-50-amd64, and the serial log contained `IA_LIVE_READY runtime=llama.cpp url=http://127.0.0.1:8080` and `IA_SMOKE_OK`. The smoke call was `POST /completion` on llama-server. The model was `stories15M-q4_0.gguf` (19,077,344 bytes) from the public ggml-org/models repo. The runner was `llama-b13146-bin-ubuntu-x64.tar.gz`. The image sha256 before the guest wrote its own journal was `8e4923d603d7df2f9a9c557a559dd5dca5c4fb1e78685bcab3cc003c8d0ba274`.
- `ia usb update` printed `base unchanged; rewriting the payload partition only` and did not run debootstrap. A second QEMU boot of that image printed `IA_LIVE_READY` again. That image's sha256 is `a01c7382323fd16685261342f53fc0efd19f6b73539f27d386e687a57cbdb81c`.

## What was not verified

- Linux Mint 22.3 was not downloaded or booted. The pin is the sha256 from `https://mirrors.kernel.org/linuxmint/stable/22.3/sha256sum.txt` and the size from the Content-Length on `https://pub.linuxmint.io` (3,033,710,592 bytes).
- No physical USB stick was written.
- Ollama was not started. The catalogued release has no Linux binary.
- No catalog GGUF was packed. The smallest is 5.3 GB (Ollama) or 14.7 GB (a GGUF file llama-server can open).
- `kiwix-tools` is installed in the Debian rootfs, and no ZIM was on this image, so kiwix-serve was not started.
- This kernel (6.12.115+) cannot mount vfat, so the EFI bootloader was not installed. QEMU used BIOS. When `mount` of the ESP succeeds, the same script also runs `grub-install --target=x86_64-efi`.
- A second Debian build is not promised to match these hashes. The `.sha256` is the image you have, not a reproducible build id. Booting the image changes it, because the guest writes a journal.
