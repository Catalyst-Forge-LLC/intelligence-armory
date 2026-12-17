---
title: Live USB
---

`ia usb` builds a bootable image from an armory recipe: a small Linux system, one runner (`llama-server` or Ollama), the models that fit a stick, and knowledge packs in the space that is left. The image is a file. Burning it is a separate, confirmed step.

```bash
ia usb plan --stick 32gb --json
ia usb build
ia usb update
ia usb write --device /dev/sdX --confirm
```

`ia usb plan` writes `usb-recipe.json` (`ia.usb.recipe/1`). `ia usb build` reads that file, or `bag.json` inside `--bag`, and writes `usb/ia-live.img` or `usb/ia-live.iso`, a sibling `.sha256`, and `usb-build.json`. The build does not open a disk. `ia bag` copies the same kind of selection into a folder first. See [Go-bag](/docs/bag).

The `.sha256` is the hash of the image you have. Two Debian rootfs builds are not promised to be byte-identical. Debian's archive moves. Booting the image changes it, because the guest writes a journal.

## What was chosen

The default is **debian-live**, a GPT disk image: 1 MiB BIOS boot, a 64 MiB EFI system partition, an ext4 `IA-ROOT` (Debian bookworm minbase), and an ext4 `IA-PAYLOAD`.

`--base mint-xfce` remasters Linux Mint 22.3 Xfce (`45a835b5dddaf40e84d776549e0b19b3fbd49673b6cc6434ebddbfcd217df776`, 3,033,710,592 bytes). One file on that ISO cannot be 4 GiB or larger. `--base payload` writes only the ext4 payload. It does not boot.

The smallest recommended llama.cpp file in the practical catalog is 14.7 GB, and the smallest Ollama tag in that note is `ollama:granite4.2:8b` at 5.3 GB. Those do not go on the Mint ISO. The go-bag GGUFs are each under 4 GiB.

A stick sold as 16 GB is 16,000,000,000 bytes. The planner reserves the base (1.5 GB for debian-live, measured again at build time), the runner (80 MB for the pinned llama.cpp CPU archive, or a 200 MB placeholder for Ollama), and slack (5% of the stick, at least 256 MB, plus 64 MB). Models may use 70% of what remains, and at most `--models` chat models (default 3). A 16 GB llama.cpp plan selects Qwen2.5-7B Instruct IQ4_XS, Qwen3-4B Q4_K_M, and Phi-4-mini Q4_K_M. The embedding does not fit that budget. A 64 GB plan keeps those three, adds the embedding, and still has room for the Wikipedia mini ZIM.

The go-bag entries are `recommended: false`, so the 1.81 TB Practical plan does not select them.

## On boot

BIOS grub is `grub-install --target=i386-pc`. The EFI partition is a FAT image written with mtools and `grub-mkstandalone -O x86_64-efi`, with filesystem modules preloaded so `search --label IA-ROOT` can run. llama-server binds `127.0.0.1:8080`. Ollama, when a Linux binary is actually in the archive, binds `127.0.0.1:11434`. `kiwix-serve` uses `127.0.0.1:8081` when a `.zim` is on the payload. tty1 auto-logins as root and opens a menu. There is no password and no SSH daemon. This is a live image, not a multi-user server.

`IA_LIVE_READY` is printed when the runner answers its health URL. `--smoke` adds one `/completion` call and prints `IA_SMOKE_OK` or `IA_SMOKE_FAIL`.

## Burning

`ia usb build` prints the commands. It does not open a disk.

- Disk image: Rufus in **DD Image mode**, balenaEtcher, or `sudo dd if=ia-live.img of=/dev/sdX bs=4M conv=fsync status=progress`. ISO mode in Rufus will not boot this file.
- Mint ISO: Rufus in ISO mode, balenaEtcher, or the same `dd` line.
- `ia usb write --device /dev/sdX --confirm` runs that `dd`. The device must be a whole disk (`/dev/sdb`, `/dev/nvme0n1`), not a partition. It is refused when it holds `/`, when any of its partitions are mounted, or when `--confirm` is missing.

## Windows and macOS

`ia usb plan` works anywhere Node runs. `ia usb build` needs Linux tools. On Windows or macOS, build the image in Docker. The image is Node 22 and installs this repo itself. Mount only the armory. Do not mount the host checkout: Windows `node_modules` are junctions the container cannot follow, and Node 20 has no `node:sqlite`.

```text
docker build -t ia-usb -f scripts/usb-builder.Dockerfile .
docker run --privileged --rm -v "$ARMORY":/armory ia-usb usb build --root /armory
```

Under Git Bash, prefix the run line with `MSYS_NO_PATHCONV=1`. The container is privileged because the disk image is assembled with mounts and grub-install.

In WSL, clone the repo into `~/intelligence-armory` and run `pnpm install` there. A checkout under `/mnt` keeps Windows `node_modules`, and those links do not work in WSL. The armory directory can stay on `/mnt`. rsync, used by some knowledge packs and not by this image build, is also absent from Windows. WSL can run it.

## What was verified

Unit tests cover the planner, the ISO 9660 cutoff, the partition layout, the update decision, and the refusal to write a disk.

On 2026-12-16 a real image was built and booted in QEMU only.

- `ia usb build --smoke` with `stories15M.gguf` wrote a 1,526,726,656 byte GPT image. The Debian rootfs measured 1,039,853,976 bytes. The planner reserves 1.5 GB, which covers it. QEMU (`qemu-system-x86_64 -m 2048`) showed the GRUB entry "Intelligence Armory", booted kernel 6.1.0-50-amd64, and the serial log contained `IA_LIVE_READY runtime=llama.cpp url=http://127.0.0.1:8080` and `IA_SMOKE_OK`.
- `ia usb update` printed `base unchanged; rewriting the payload partition only` and did not run debootstrap. A second QEMU boot printed `IA_LIVE_READY` again.
- A later 16 GB-class plan with only `hf:Qwen/Qwen3-0.6B-GGUF` (639,446,688 bytes) wrote a 2,147,483,648 byte image. An earlier image, before filesystem modules were preloaded, booted under BIOS QEMU and then failed under OVMF with `error: no such device: IA-ROOT`. The rebuilt image, modules preloaded, printed `IA_LIVE_READY` and `IA_SMOKE_OK` under both BIOS QEMU and OVMF (`OVMF_CODE_4M.fd`, machine `q35`).

Hashes of those images are in `docs/usb.md` in the repository. A second Debian build is not promised to match them.

## What was not verified

- No physical USB stick was written. BIOS and UEFI were both QEMU.
- Linux Mint 22.3 was not downloaded or booted. The pin is the sha256 from the kernel.org `sha256sum.txt` and the size from the Content-Length on `pub.linuxmint.io`.
- Ollama was not started. The catalogued release has no Linux binary. The runner needs `runtimes/bin/ollama/ollama`.
- No practical-plan GGUF was packed. Those files start at 14.7 GB.
- `kiwix-tools` is installed in the Debian rootfs. No ZIM was on the proof images, so kiwix-serve was not started.
- The host kernel used for that write (6.12.115+) cannot mount vfat. The EFI partition is written with mtools instead.
