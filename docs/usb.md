# Live USB

`ia usb` builds a bootable image from an armory recipe: a small Linux system, one runner (`llama-server` or Ollama), the models that fit a stick, and knowledge packs in the space that is left. The image is a file. Burning it is a separate, confirmed step.

```bash
ia usb plan --stick 32gb --json
ia usb build
ia usb update
ia usb write --device /dev/sdX --confirm
```

`ia usb plan` writes `usb-recipe.json` (`ia.usb.recipe/1`). `ia bag` uses that same planner and can copy the selection into a folder; `ia usb build --bag <dir>` then reads the copy. See [bag.md](bag.md). `ia usb build` reads the recipe and writes `usb/ia-live.img` or `usb/ia-live.iso`, a sibling `.sha256`, and `usb-build.json`. The recipe is the input that makes a later build the same selection. The `.sha256` is the hash of the image you burn. Two Debian rootfs builds are not promised to be byte-identical; Debian's archive moves.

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

Mint stays available because a desktop and a browser are what "open the chat UI" means on a machine with a screen. The practical catalog's GGUFs are still too big for ISO 9660. The smallest recommended llama.cpp file is `hf:OS-Software/Ternary-Bonsai-2-27B-Uncensored-Heretic-GGUF` at 14.7 GB, and the smallest Ollama tag is `ollama:granite4.2:8b` at 5.3 GB. UDF hybrids do not fix the 4 GiB limit: Linux mounts the ISO 9660 tree. The go-bag files below are each under 4 GiB, so a Mint remaster can hold the ones the planner selects. Other catalog models go on the disk image.

## Stick math

Sizes are decimal, same as the catalog. A stick sold as 16 GB is 16,000,000,000 bytes, not 16 GiB.

Reserved before any model or pack:

- debian-live base: 1.5 GB (planner reserve; the build measures the real rootfs)
- mint-xfce base: the ISO size plus 64 MB of remaster slack
- llama.cpp runner: 80 MB. This is the extracted CPU archive `llama-b13146-bin-ubuntu-x64.tar.gz` (23,896,132 bytes) from catalog id `git:ggml-org/llama.cpp:bin`. CUDA, Vulkan, Windows, and macOS archives in that release are not copied.
- Ollama runner: 200 MB placeholder. The catalogued release is `OllamaSetup.exe` and `Ollama.dmg` only. A Linux `ollama` binary has to be at `runtimes/bin/ollama/ollama`.
- Slack: 5% of the stick (at least 256 MB) plus 64 MB

Models may use 70% of what remains, and at most `--models` chat models (default 3). Go-bag chat GGUFs are filled first, largest file that still fits, up to that cap. One go-bag embedding is added after those chat models when it fits the same 70% budget. It does not take a chat slot. `--models 0` skips the embedding as well as the automatic chat fill. Other catalog models are considered only after the go-bag, small chat categories first (`general-llm`, `compact`, `coding`), then the rest, then `uncensored`. That is the same fit-or-defer loop as `applyBudget`, not the 128 GB practical preset. A USB stick is a disk budget. The go-bag entries are `recommended: false` and category `go-bag`, so the 1.81 TB Practical plan does not select them.

RAM is an assumption, default 32 GB, because the stick is not the machine. A model is eligible when `memory_gb.min` is at or under `--ram`. `ia usb plan` says when nothing in the catalog fits.

The image is sized to its contents unless `--full-stick` is set. A content-sized image dd'd onto a larger stick boots and leaves the rest of the stick unused. `--full-stick` allocates the planned size (the file is sparse) so a later payload is more likely to fit in the existing partition.

## Go-bag models

These are small chat and embedding GGUFs pinned on 2026-12-16 from Hugging Face LFS (revision and sha256 are the repo's, not a local guess). Each file is under 4 GiB. `license.review` is true when redistribution is allowed only under extra terms.

| Catalog id | File | Bytes | License | Review |
| --- | --- | --- | --- | --- |
| `hf:Qwen/Qwen3-0.6B-GGUF` | `Qwen3-0.6B-Q8_0.gguf` | 639,446,688 | apache-2.0 | no |
| `hf:unsloth/SmolLM2-1.7B-Instruct-GGUF` | `SmolLM2-1.7B-Instruct-Q4_K_M.gguf` | 1,055,609,504 | apache-2.0 | no |
| `hf:unsloth/gemma-3-1b-it-GGUF` | `gemma-3-1b-it-Q4_K_M.gguf` | 806,058,272 | gemma | yes |
| `hf:unsloth/Llama-3.2-1B-Instruct-GGUF` | `Llama-3.2-1B-Instruct-Q4_K_M.gguf` | 807,694,368 | llama3.2 | yes |
| `hf:unsloth/Phi-4-mini-instruct-GGUF` | `Phi-4-mini-instruct-Q4_K_M.gguf` | 2,491,874,272 | mit | no |
| `hf:Qwen/Qwen3-4B-GGUF` | `Qwen3-4B-Q4_K_M.gguf` | 2,497,280,256 | apache-2.0 | no |
| `hf:bartowski/Qwen2.5-7B-Instruct-GGUF` | `Qwen2.5-7B-Instruct-IQ4_XS.gguf` | 4,218,473,152 | apache-2.0 | no |
| `hf:Qwen/Qwen3-Embedding-0.6B-GGUF` | `Qwen3-Embedding-0.6B-Q8_0.gguf` | 639,150,592 | apache-2.0 | no |

The official Qwen 0.6B and embedding repos publish Q8_0, not a Q4. Qwen2.5-7B Q4_K_M is 4,683,074,240 bytes, past the ISO 9660 limit, so the go-bag pins IQ4_XS. Gemma and Llama 3.2 allow redistribution only with their own terms (Gemma Terms of Use, Llama 3.2 Community License and acceptable-use policy). The others are Apache-2.0 or MIT.

A 16 GB llama.cpp plan selects the three largest that fit the model budget: Qwen2.5-7B Instruct IQ4_XS, Qwen3-4B Q4_K_M, and Phi-4-mini Q4_K_M. The embedding does not fit that budget. A 64 GB plan keeps those three, adds the embedding, and still has room for the Wikipedia mini ZIM.

## On boot

The rootfs stub waits for `/opt/ia/start.sh` and runs it. That script lives on the payload, so changing it does not rebuild Debian.

BIOS grub is installed with `grub-install --target=i386-pc`. The EFI system partition is a FAT image written with `mtools` (`mmd` / `mcopy`) and `grub-mkstandalone -O x86_64-efi`, then copied into the image at the 2 MiB ESP offset. That path does not mount vfat, so a kernel without the vfat driver can still build a bootable EFI partition. The standalone binary preloads `part_gpt`, `ext2`, `fat`, `search`, `search_label`, `normal`, and `linux`. Without that preload, GRUB looks for those modules under `/boot/grub/x86_64-efi` on a disk it has not opened, and `search --label IA-ROOT` fails. The embedded config then loads the same kernel the BIOS menu uses. When the kernel does not publish `/dev/loop0pN` (a Docker `/dev` does not), each partition is bound with `losetup --offset --sizelimit` instead. BIOS `grub-install` embeds `biosdisk`, `part_gpt`, and `ext2` so that prefix still finds `IA-ROOT` when the root filesystem was mounted from an offset loop.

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

`ia usb plan` works anywhere Node runs. `ia usb build` needs Linux tools, so on Windows or macOS it prints pasteable commands instead of building. Each command is on its own line. The armory root and the repo directory are filled in with forward slashes.

A debian-live image needs these Debian packages: debootstrap, parted, e2fsprogs, dosfstools, tar, mtools, grub-common, grub-efi-amd64-bin, grub-pc-bin. `grub-mkstandalone` comes from grub-common, and the EFI modules it reads come from grub-efi-amd64-bin. grub-pc-bin is the BIOS platform. A mint-xfce image needs xorriso and squashfs-tools. A payload image needs e2fsprogs. The printed package sentence matches that list.

The Docker image is `node:22-bookworm`. It copies this repo, ignores `node_modules`, `dist`, `.git`, and armory data, and runs `corepack pnpm install --frozen-lockfile` and `pnpm build` inside the image. The run line mounts only the armory. A host checkout's `node_modules` are Windows junctions, and Node 20 has no `node:sqlite`.

Under Git Bash or MSYS (`MSYSTEM` is set) the Docker run line starts with `MSYS_NO_PATHCONV=1`, so `/armory` is left alone. Otherwise the Windows line is the PowerShell form, with the volume written as one quoted `-v "S:/armory:/armory"` argument. macOS gets an ordinary Docker line.

The container is privileged because the disk image is assembled with mounts and grub-install.

```text
docker build -t ia-usb -f "D:/src/intelligence-armory/scripts/usb-builder.Dockerfile" "D:/src/intelligence-armory"
MSYS_NO_PATHCONV=1 docker run --privileged --rm -v "D:/IntelligenceArmory":/armory ia-usb usb build --root /armory
wsl
git clone https://github.com/Catalyst-Forge-LLC/intelligence-armory.git ~/intelligence-armory
cd ~/intelligence-armory
corepack enable
pnpm install
sudo apt install debootstrap parted e2fsprogs dosfstools tar mtools grub-common grub-efi-amd64-bin grub-pc-bin
pnpm ia usb build --root "/mnt/d/IntelligenceArmory"
```

Clone into the WSL home directory. A checkout under `/mnt` keeps the Windows `node_modules`, and those links do not work in WSL. The armory can stay on `/mnt`.

`scripts/usb-builder.Dockerfile` installs the Debian packages above, plus xorriso and squashfs-tools for a Mint remaster. `package.json` pins pnpm with `packageManager`, and corepack activates that pin. `engines.node` is `>=22.13.0`. `ia maps` and `ia index` check that version and say so. `ia usb` does not load `node:sqlite` at startup.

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

A 16 GB llama.cpp plan selects the three go-bag chat models named above. `--models 0 --model hf:Qwen/Qwen3-0.6B-GGUF` selects only that file, which is what the boot proof below used. A 64 GB plan adds the embedding and K0 packs that fit, including the Wikipedia mini ZIM. `--runtime ollama` still selects `ollama:granite4.2:8b` on a 16 GB stick and needs a Linux binary at `runtimes/bin/ollama/ollama`.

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
- No practical-plan GGUF was packed. Those files start at 14.7 GB.
- `kiwix-tools` is installed in the Debian rootfs. No ZIM was on the proof images, so kiwix-serve was not started.
- This kernel (6.12.115+) cannot mount vfat. The EFI partition is written with mtools instead. See the go-bag boot below for the OVMF result.
- A second Debian build is not promised to match these hashes. The `.sha256` is the image you have, not a reproducible build id. Booting the image changes it, because the guest writes a journal.

## Go-bag boot

On this machine (2026-12-16) a 16 GB-class plan was built with one real go-bag model and booted from both BIOS and UEFI:

- `ia usb plan --stick 16gb --packs off --models 0 --model hf:Qwen/Qwen3-0.6B-GGUF` selected only `hf:Qwen/Qwen3-0.6B-GGUF` (639,446,688 bytes). `sha256sum` of the downloaded `Qwen3-0.6B-Q8_0.gguf` matched `9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031`.
- `ia usb build --smoke` reused the cached Debian rootfs and wrote a content-sized GPT image of 2,147,483,648 bytes (not a full 16 GB `--full-stick` file). sha256 `15807fbdf08a7d919ab9cfcf8d12b1e31e50c27f96ac6c0395ad9eb2252bea7a` before any guest boot. The build log said the kernel cannot mount vfat, then `writing the EFI system partition with mtools`. The ESP label is `IA-ESP` and it contains `EFI/BOOT/BOOTX64.EFI` (1,138,688 bytes) plus `grub.cfg`.
- An earlier image from the same recipe, before filesystem modules were preloaded, booted under BIOS QEMU (`IA_LIVE_READY` and `IA_SMOKE_OK`, sha256 `6083023d6e501a4e41f422a44f3804adfbecf3e6abb2e5d47cf9a6d7e5dcb529`). OVMF on that image started GRUB and then reported `error: no such device: IA-ROOT`.
- The image above was rebuilt with `--modules` preloaded. Copies were booted so the recorded sha256 stayed the as-built hash. OVMF (`OVMF_CODE_4M.fd`, machine `q35`) loaded `Boot0001 "UEFI QEMU HARDDISK QM00001"` and the serial log contained `IA_LIVE_READY runtime=llama.cpp url=http://127.0.0.1:8080` and `IA_SMOKE_OK`. BIOS QEMU (`qemu-system-x86_64 -m 2048 -drive file=...,format=raw -display none`) of another copy printed the same two lines.
