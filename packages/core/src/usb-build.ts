import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import { access, chmod, cp, link, mkdir, readdir, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { trimChars } from "./html.js";
import { readLocal } from "./armory.js";
import { mergeCatalog, readCatalog } from "./catalog.js";
import { hashFile } from "./download.js";
import { nowIso, writeJson } from "./jsonfile.js";
import { licenseReportForRecipe, writeLicenseFiles } from "./licenses.js";
import { openPacks } from "./packs.js";
import { insideRoot, relForward } from "./paths.js";
import {
  burnInstructions,
  checkWriteDevice,
  decideUpdate,
  hostBuildHint,
  usbRepoDir,
  imageLayout,
  LLAMA_LINUX_ASSET,
  mintRemasterArgv,
  MINT_XFCE_PIN,
  parseUsbBuild,
  parseUsbRecipe,
  recipeBaseId,
  type UpdateAction,
  type UsbBuildRecord,
  type UsbRecipe,
  usbToolNames,
  type UsbPayloadPartition,
} from "./usb.js";
import {
  DEBIAN_MIRROR,
  DEBIAN_PACKAGES,
  DEBIAN_SUITE,
  ESP_GRUB_CFG,
  FSTAB,
  GRUB_CFG,
  GRUB_DEFAULT,
  IA_LIVE_UNIT,
  LIVE_STUB,
  liveStubSha256,
  MENU_STUB,
  mintOverlayFiles,
  payloadScripts,
  ROOT_PROFILE,
  SERIAL_AUTOLOGIN,
  TTY_AUTOLOGIN,
} from "./usb-live.js";
export interface ResolvedFile {
  source: string;
  rel: string;
  bytes: number;
}

export interface ResolvedPayload {
  files: ResolvedFile[];
  models: Array<{ rel: string; alias: string }>;
  zims: string[];
  llamaTar: string | null;
  llamaDir: string | null;
  ollamaBin: string | null;
  missing: string[];
}

function osMaterial(): string {
  return `${liveStubSha256()}\n${DEBIAN_PACKAGES.join("\n")}`;
}

export function layerId(recipe: UsbRecipe): string {
  return recipeBaseId(recipe, osMaterial());
}

async function walkFiles(dir: string, root: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (!insideRoot(root, abs)) continue;
    if (entry.isSymbolicLink()) {
      const target = await readlink(abs);
      const resolved = path.resolve(path.dirname(abs), target);
      if (!insideRoot(root, resolved)) continue;
      const info = await stat(abs);
      if (info.isDirectory()) files.push(...await walkFiles(abs, root));
      else if (info.isFile()) files.push(abs);
      continue;
    }
    if (entry.isDirectory()) files.push(...await walkFiles(abs, root));
    else if (entry.isFile()) files.push(abs);
  }
  return files;
}

function aliasOf(rel: string): string {
  const base = path.posix.basename(rel).replace(/\.gguf$/i, "");
  return trimChars(base.replace(/[^A-Za-z0-9._+-]+/g, "-"), "-") || "model";
}

/** Find the files a recipe names. Missing paths are reported, not created. */
export async function resolvePayload(root: string, recipe: UsbRecipe): Promise<ResolvedPayload> {
  const files: ResolvedFile[] = [];
  const models: Array<{ rel: string; alias: string }> = [];
  const zims: string[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();

  const add = async (source: string, rel: string) => {
    const key = rel.replace(/\\/g, "/");
    if (seen.has(key)) return;
    if (!insideRoot(root, source)) {
      missing.push(`${rel} escapes the armory`);
      return;
    }
    const info = await stat(source);
    seen.add(key);
    files.push({ source, rel: key, bytes: info.size });
    if (key.toLowerCase().endsWith(".gguf")) models.push({ rel: key, alias: aliasOf(key) });
    if (key.toLowerCase().endsWith(".zim")) zims.push(key);
  };

  for (const model of recipe.models) {
    if (model.source === "file") {
      const abs = path.resolve(root, model.path);
      try {
        await access(abs, constants.R_OK);
        const rel = `models/${path.posix.basename(model.path)}`;
        await add(abs, rel);
      } catch {
        missing.push(`${model.path} is not in the armory`);
      }
      continue;
    }
    const dir = path.resolve(root, model.path);
    const found = (await walkFiles(dir, root)).filter((file) => file.toLowerCase().endsWith(".gguf") || model.path === "weights/ollama");
    if (model.path === "weights/ollama") {
      const tree = await walkFiles(dir, root);
      if (tree.length === 0) missing.push(`${model.id} is not downloaded at ${model.path}. Queue it, then ia queue start.`);
      for (const file of tree) {
        const rel = path.posix.join("ollama", relForward(dir, file));
        await add(file, rel);
      }
      continue;
    }
    const gguf = found.filter((file) => file.toLowerCase().endsWith(".gguf"));
    if (gguf.length === 0) {
      missing.push(`${model.id} has no .gguf under ${model.path}. Queue it, then ia queue start.`);
      continue;
    }
    for (const file of gguf) {
      await add(file, `models/${path.basename(file)}`);
    }
  }

  for (const pack of recipe.packs) {
    const dir = path.resolve(root, pack.path);
    const tree = await walkFiles(dir, root);
    if (tree.length === 0) {
      missing.push(`${pack.id} is not downloaded at ${pack.path}. ia packs queue ${pack.id}, then ia queue start.`);
      continue;
    }
    for (const file of tree) {
      await add(file, path.posix.join(pack.path, relForward(dir, file)));
    }
  }

  let llamaTar: string | null = null;
  let llamaDir: string | null = null;
  if (recipe.runtime === "llama.cpp" && models.length > 0) {
    const base = path.join(root, "runtimes", "bin", "llama.cpp");
    const bins = await walkFiles(base, root);
    const server = bins.find((file) => path.basename(file) === "llama-server");
    const tar = bins.find((file) => path.basename(file) === LLAMA_LINUX_ASSET)
      ?? bins.find((file) => path.basename(file).startsWith("llama-") && file.endsWith("-bin-ubuntu-x64.tar.gz"));
    if (server) llamaDir = path.dirname(server);
    else if (tar) llamaTar = tar;
    else missing.push(`llama-server was not found under runtimes/bin/llama.cpp. Queue ${recipe.runner.catalog_id} and extract ${LLAMA_LINUX_ASSET}, or leave that archive in place.`);
  }

  let ollamaBin: string | null = null;
  if (recipe.runtime === "ollama") {
    const base = path.join(root, "runtimes", "bin", "ollama");
    const bins = await walkFiles(base, root);
    const bin = bins.find((file) => path.basename(file) === "ollama");
    if (bin) ollamaBin = bin;
    else if (models.length > 0 || recipe.models.length > 0) {
      missing.push("No Linux ollama binary at runtimes/bin/ollama/ollama. The catalogued release is OllamaSetup.exe and Ollama.dmg.");
    }
  }

  if (recipe.format === "iso") {
    for (const file of files) {
      if (file.bytes >= 4 * 1024 * 1024 * 1024 - 1) {
        missing.push(`${file.rel} is ${file.bytes} bytes, past the ISO 9660 single-file limit.`);
      }
    }
  }

  return { files, models, zims, llamaTar, llamaDir, ollamaBin, missing };
}

export async function commandExists(name: string): Promise<boolean> {
  if (!/^[a-z0-9.+_-]+$/.test(name)) return false;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    try {
      await access(file, constants.X_OK);
      if ((await stat(file)).isFile()) return true;
    } catch {
      // Not in this folder.
    }
  }
  return false;
}

export async function missingTools(base: UsbRecipe["base"]["id"]): Promise<string[]> {
  const missing: string[] = [];
  for (const name of usbToolNames(base)) {
    if (!(await commandExists(name))) missing.push(name);
  }
  return missing;
}

async function runQuiet(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = spawn(argv[0] ?? "false", argv.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const [code] = await once(child, "close") as [number | null];
  return { code: code ?? 1, stdout, stderr };
}

async function runVisible(argv: string[], cwd?: string): Promise<void> {
  const child = spawn(argv[0] ?? "false", argv.slice(1), { cwd, stdio: ["ignore", "inherit", "inherit"] });
  const [code] = await once(child, "close") as [number | null];
  if (code !== 0) throw new Error(`${argv[0]} exited ${code}`);
}

const ROOTFS_SCRIPT = `#!/bin/bash
set -euo pipefail
: "\${ROOTFS:?}" "\${SUITE:?}" "\${MIRROR:?}" "\${PACKAGES:?}" "\${CACHE_TAR:?}" "\${CACHE_BYTES:?}" "\${OVERLAY:?}"
SUDO=()
if [ "$(id -u)" -ne 0 ]; then SUDO=(sudo); fi
if [ -f "$CACHE_TAR" ]; then
  echo "ia usb: reusing base cache" >&2
  "\${SUDO[@]}" rm -rf "$ROOTFS"
  "\${SUDO[@]}" mkdir -p "$ROOTFS"
  "\${SUDO[@]}" tar -C "$ROOTFS" -xf "$CACHE_TAR"
  if [ ! -s "$CACHE_BYTES" ]; then
    bytes=$("\${SUDO[@]}" du -sb "$ROOTFS" | awk '{print $1}')
    printf '%s\\n' "$bytes" > "$CACHE_BYTES"
  fi
  exit 0
fi
"\${SUDO[@]}" rm -rf "$ROOTFS"
"\${SUDO[@]}" mkdir -p "$ROOTFS"
"\${SUDO[@]}" debootstrap --variant=minbase "$SUITE" "$ROOTFS" "$MIRROR"
printf '#!/bin/sh\\nexit 101\\n' | "\${SUDO[@]}" tee "$ROOTFS/usr/sbin/policy-rc.d" >/dev/null
"\${SUDO[@]}" chmod 755 "$ROOTFS/usr/sbin/policy-rc.d"
if [ -s /etc/resolv.conf ]; then
  "\${SUDO[@]}" cp -L /etc/resolv.conf "$ROOTFS/etc/resolv.conf" || true
fi
if [ ! -s "$ROOTFS/etc/resolv.conf" ]; then
  printf 'nameserver 1.1.1.1\\n' | "\${SUDO[@]}" tee "$ROOTFS/etc/resolv.conf" >/dev/null
fi
"\${SUDO[@]}" mkdir -p "$ROOTFS/etc/apt/apt.conf.d"
printf 'Acquire::ForceIPv4 "true";\\n' | "\${SUDO[@]}" tee "$ROOTFS/etc/apt/apt.conf.d/99force-ipv4" >/dev/null
"\${SUDO[@]}" mount --bind /dev "$ROOTFS/dev"
"\${SUDO[@]}" mount --bind /proc "$ROOTFS/proc"
"\${SUDO[@]}" mount --bind /sys "$ROOTFS/sys"
cleanup() {
  "\${SUDO[@]}" umount "$ROOTFS/sys" 2>/dev/null || true
  "\${SUDO[@]}" umount "$ROOTFS/proc" 2>/dev/null || true
  "\${SUDO[@]}" umount "$ROOTFS/dev" 2>/dev/null || true
}
trap cleanup EXIT
"\${SUDO[@]}" chroot "$ROOTFS" bash -lc "export DEBIAN_FRONTEND=noninteractive; apt-get update && apt-get install -y --no-install-recommends $PACKAGES"
"\${SUDO[@]}" cp -a "$OVERLAY"/. "$ROOTFS"/
"\${SUDO[@]}" chmod 755 "$ROOTFS/usr/local/lib/ia/start-runners.sh" "$ROOTFS/usr/local/bin/ia-menu"
"\${SUDO[@]}" chroot "$ROOTFS" passwd -d root
if [ -e "$ROOTFS/usr/lib/systemd/system/serial-getty@.service" ]; then
  "\${SUDO[@]}" mkdir -p "$ROOTFS/etc/systemd/system/getty.target.wants"
  "\${SUDO[@]}" ln -sfn /usr/lib/systemd/system/serial-getty@.service "$ROOTFS/etc/systemd/system/getty.target.wants/serial-getty@ttyS0.service"
fi
cleanup
trap - EXIT
"\${SUDO[@]}" tar -C "$ROOTFS" -cf "$CACHE_TAR" .
bytes=$("\${SUDO[@]}" du -sb "$ROOTFS" | awk '{print $1}')
printf '%s\\n' "$bytes" > "$CACHE_BYTES"
`;

const ASSEMBLE_SCRIPT = `#!/bin/bash
set -euo pipefail
: "\${IMG:?}" "\${IMG_BYTES:?}" "\${ROOTFS:?}" "\${PAYLOAD:?}" "\${ROOT_END_MIB:?}" "\${PAYLOAD_END_MIB:?}"
SUDO=()
if [ "$(id -u)" -ne 0 ]; then SUDO=(sudo); fi
truncate -s "$IMG_BYTES" "$IMG"
parted -s "$IMG" mklabel gpt
parted -s "$IMG" unit MiB mkpart bios 1 2
parted -s "$IMG" set 1 bios_grub on
parted -s "$IMG" unit MiB mkpart ESP fat32 2 66
parted -s "$IMG" set 2 esp on
parted -s "$IMG" unit MiB mkpart IA-ROOT ext4 66 "$ROOT_END_MIB"
parted -s "$IMG" unit MiB mkpart IA-PAYLOAD ext4 "$ROOT_END_MIB" "$PAYLOAD_END_MIB"
LOOP=$("\${SUDO[@]}" losetup -Pf --show "$IMG")
"\${SUDO[@]}" partprobe "$LOOP" || true
sleep 0.2
EXTRA_LOOPS=()
part_dev() {
  local n="$1" dest="$2" node line start end size bound
  node="\${LOOP}p\${n}"
  if [ -b "$node" ]; then
    printf -v "$dest" '%s' "$node"
    return
  fi
  line=$(parted -m -s "$IMG" unit B print | awk -F: -v n="$n" '$1 == n { print; exit }')
  if [ -z "$line" ]; then
    echo "ia usb: partition $n is not in $IMG" >&2
    exit 1
  fi
  start=$(printf '%s' "$line" | awk -F: '{ gsub(/B/, "", $2); print $2 }')
  end=$(printf '%s' "$line" | awk -F: '{ gsub(/B/, "", $3); print $3 }')
  size=$((end - start + 1))
  bound=$("\${SUDO[@]}" losetup -f --show -o "$start" --sizelimit "$size" "$IMG")
  EXTRA_LOOPS+=("$bound")
  echo "ia usb: $node did not appear. Using $bound at offset $start." >&2
  printf -v "$dest" '%s' "$bound"
}
part_dev 2 P2
part_dev 3 P3
part_dev 4 P4
MNT=$(mktemp -d)
cleanup() {
  "\${SUDO[@]}" umount "$MNT/opt/ia" 2>/dev/null || true
  "\${SUDO[@]}" umount "$MNT/boot/efi" 2>/dev/null || true
  "\${SUDO[@]}" umount "$MNT/sys" 2>/dev/null || true
  "\${SUDO[@]}" umount "$MNT/proc" 2>/dev/null || true
  "\${SUDO[@]}" umount "$MNT/dev" 2>/dev/null || true
  "\${SUDO[@]}" umount "$MNT" 2>/dev/null || true
  if [ "\${#EXTRA_LOOPS[@]}" -gt 0 ]; then
    local extra
    for extra in "\${EXTRA_LOOPS[@]}"; do "\${SUDO[@]}" losetup -d "$extra" 2>/dev/null || true; done
  fi
  if [ -n "\${LOOP:-}" ]; then "\${SUDO[@]}" losetup -d "$LOOP" 2>/dev/null || true; fi
  rmdir "$MNT" 2>/dev/null || true
}
trap cleanup EXIT
"\${SUDO[@]}" mkfs.vfat -F 32 -n IA-ESP "$P2"
"\${SUDO[@]}" mkfs.ext4 -F -L IA-ROOT "$P3"
"\${SUDO[@]}" mkfs.ext4 -F -L IA-PAYLOAD "$P4"
"\${SUDO[@]}" mkdir -p "$MNT"
"\${SUDO[@]}" mount "$P3" "$MNT"
"\${SUDO[@]}" mkdir -p "$MNT/boot/efi" "$MNT/opt/ia" "$MNT/boot/grub"
"\${SUDO[@]}" cp -a "$ROOTFS"/. "$MNT"/
ESP_MOUNTED=0
if "\${SUDO[@]}" mount "$P2" "$MNT/boot/efi"; then
  ESP_MOUNTED=1
else
  echo "ia usb: this kernel cannot mount vfat. The EFI partition is written with mtools." >&2
fi
KERNEL=""
INITRD=""
if [ -e "$MNT/boot/vmlinuz" ] || [ -L "$MNT/boot/vmlinuz" ]; then KERNEL=$(readlink -f "$MNT/boot/vmlinuz" || true); fi
if [ -e "$MNT/boot/initrd.img" ] || [ -L "$MNT/boot/initrd.img" ]; then INITRD=$(readlink -f "$MNT/boot/initrd.img" || true); fi
if [ -z "$KERNEL" ] || [ ! -e "$KERNEL" ]; then KERNEL=$(find "$MNT/boot" -maxdepth 1 -type f -name 'vmlinuz-*' -print -quit); fi
if [ -z "$INITRD" ] || [ ! -e "$INITRD" ]; then INITRD=$(find "$MNT/boot" -maxdepth 1 -type f -name 'initrd.img-*' -print -quit); fi
if [ -n "$KERNEL" ] && [ -e "$KERNEL" ]; then "\${SUDO[@]}" ln -sfn "$(basename "$KERNEL")" "$MNT/boot/vmlinuz"; fi
if [ -n "$INITRD" ] && [ -e "$INITRD" ]; then "\${SUDO[@]}" ln -sfn "$(basename "$INITRD")" "$MNT/boot/initrd.img"; fi
krel=\${KERNEL#"$MNT"}
irel=\${INITRD#"$MNT"}
if [ -z "$krel" ] || [ -z "$irel" ]; then
  echo "ia usb: kernel or initrd missing under $MNT/boot" >&2
  exit 1
fi
"\${SUDO[@]}" tee "$MNT/boot/grub/grub.cfg" >/dev/null <<EOF
serial --speed=115200 --unit=0 --word=8 --parity=no --stop=1
terminal_input console serial
terminal_output console serial
set timeout=1
set default=0
insmod part_gpt
insmod ext2
search --label IA-ROOT --set root
menuentry "Intelligence Armory" {
  linux $krel root=LABEL=IA-ROOT rw console=tty0 console=ttyS0,115200 systemd.gpt_auto=0 panic=10
  initrd $irel
}
EOF
"\${SUDO[@]}" mount "$P4" "$MNT/opt/ia"
"\${SUDO[@]}" cp -a "$PAYLOAD"/. "$MNT/opt/ia"/
"\${SUDO[@]}" mount --bind /dev "$MNT/dev"
"\${SUDO[@]}" mount --bind /proc "$MNT/proc"
"\${SUDO[@]}" mount --bind /sys "$MNT/sys"
"\${SUDO[@]}" chroot "$MNT" grub-install --target=i386-pc --boot-directory=/boot --modules="biosdisk part_gpt ext2" "$LOOP"
if [ "$ESP_MOUNTED" = 1 ]; then
  if ! "\${SUDO[@]}" chroot "$MNT" grub-install --target=x86_64-efi --efi-directory=/boot/efi --boot-directory=/boot --removable --no-nvram; then
    echo "ia usb: EFI grub-install failed. The image still boots from BIOS." >&2
  fi
  "\${SUDO[@]}" mkdir -p "$MNT/boot/efi/EFI/BOOT"
  if [ -f "$ESP_CFG" ]; then "\${SUDO[@]}" cp "$ESP_CFG" "$MNT/boot/efi/EFI/BOOT/grub.cfg"; fi
fi
sync
"\${SUDO[@]}" umount "$MNT/sys"
"\${SUDO[@]}" umount "$MNT/proc"
"\${SUDO[@]}" umount "$MNT/dev"
"\${SUDO[@]}" umount "$MNT/opt/ia"
if [ "$ESP_MOUNTED" = 1 ]; then "\${SUDO[@]}" umount "$MNT/boot/efi"; fi
"\${SUDO[@]}" umount "$MNT"
if [ "\${#EXTRA_LOOPS[@]}" -gt 0 ]; then
  for extra in "\${EXTRA_LOOPS[@]}"; do "\${SUDO[@]}" losetup -d "$extra"; done
fi
"\${SUDO[@]}" losetup -d "$LOOP"
LOOP=
echo "ia usb: writing the EFI system partition with mtools" >&2
EFI_CFG=$(mktemp)
EFI_BIN=$(mktemp)
ESP_IMG=$(mktemp)
cat > "$EFI_CFG" <<EFI_EOF
search --label IA-ROOT --set root
set timeout=1
menuentry "Intelligence Armory" {
  linux $krel root=LABEL=IA-ROOT rw console=tty0 console=ttyS0,115200 systemd.gpt_auto=0 panic=10
  initrd $irel
}
EFI_EOF
grub-mkstandalone -O x86_64-efi -o "$EFI_BIN" --locales="" --fonts="" \\
  --modules="part_gpt ext2 fat search search_label normal linux" \\
  --install-modules="part_gpt ext2 fat search search_label normal linux" \\
  "boot/grub/grub.cfg=$EFI_CFG"
dd if=/dev/zero of="$ESP_IMG" bs=1M count=64 status=none
mkfs.vfat -F 32 -n IA-ESP "$ESP_IMG" >/dev/null
mmd -i "$ESP_IMG" ::/EFI
mmd -i "$ESP_IMG" ::/EFI/BOOT
mcopy -i "$ESP_IMG" "$EFI_BIN" ::/EFI/BOOT/BOOTX64.EFI
mcopy -i "$ESP_IMG" "$EFI_CFG" ::/EFI/BOOT/grub.cfg
dd if="$ESP_IMG" of="$IMG" bs=1M seek=2 conv=notrunc status=none
rm -f "$EFI_CFG" "$EFI_BIN" "$ESP_IMG"
trap - EXIT
rmdir "$MNT" || true
`;

const PAYLOAD_REWRITE_SCRIPT = `#!/bin/bash
set -euo pipefail
: "\${IMG:?}" "\${PAYLOAD:?}" "\${PART:?}"
SUDO=()
if [ "$(id -u)" -ne 0 ]; then SUDO=(sudo); fi
LOOP=$("\${SUDO[@]}" losetup -Pf --show "$IMG")
"\${SUDO[@]}" partprobe "$LOOP" || true
sleep 0.3
EXTRA_LOOPS=()
part_dev() {
  local n="$1" dest="$2" node line start end size bound
  node="\${LOOP}p\${n}"
  if [ -b "$node" ]; then
    printf -v "$dest" '%s' "$node"
    return
  fi
  line=$(parted -m -s "$IMG" unit B print | awk -F: -v n="$n" '$1 == n { print; exit }')
  if [ -z "$line" ]; then
    echo "ia usb: partition $n is not in $IMG" >&2
    exit 1
  fi
  start=$(printf '%s' "$line" | awk -F: '{ gsub(/B/, "", $2); print $2 }')
  end=$(printf '%s' "$line" | awk -F: '{ gsub(/B/, "", $3); print $3 }')
  size=$((end - start + 1))
  bound=$("\${SUDO[@]}" losetup -f --show -o "$start" --sizelimit "$size" "$IMG")
  EXTRA_LOOPS+=("$bound")
  echo "ia usb: $node did not appear. Using $bound at offset $start." >&2
  printf -v "$dest" '%s' "$bound"
}
MNT=$(mktemp -d)
cleanup() {
  "\${SUDO[@]}" umount "$MNT" 2>/dev/null || true
  if [ "\${#EXTRA_LOOPS[@]}" -gt 0 ]; then
    local extra
    for extra in "\${EXTRA_LOOPS[@]}"; do "\${SUDO[@]}" losetup -d "$extra" 2>/dev/null || true; done
  fi
  if [ -n "\${LOOP:-}" ]; then "\${SUDO[@]}" losetup -d "$LOOP" 2>/dev/null || true; fi
  rmdir "$MNT" 2>/dev/null || true
}
trap cleanup EXIT
part_dev "$PART" part
"\${SUDO[@]}" mkfs.ext4 -F -L IA-PAYLOAD "$part"
"\${SUDO[@]}" mount "$part" "$MNT"
"\${SUDO[@]}" cp -a "$PAYLOAD"/. "$MNT"/
sync
"\${SUDO[@]}" umount "$MNT"
if [ "\${#EXTRA_LOOPS[@]}" -gt 0 ]; then
  for extra in "\${EXTRA_LOOPS[@]}"; do "\${SUDO[@]}" losetup -d "$extra"; done
fi
"\${SUDO[@]}" losetup -d "$LOOP"
LOOP=
trap - EXIT
rmdir "$MNT" || true
`;

async function writeScript(dir: string, name: string, body: string): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, body, { mode: 0o755 });
  await chmod(file, 0o755);
  return file;
}

async function linkOrCopy(source: string, dest: string): Promise<void> {
  await mkdir(path.dirname(dest), { recursive: true });
  try {
    await link(source, dest);
  } catch {
    await cp(source, dest);
  }
}

async function stagePayload(dir: string, resolved: ResolvedPayload, recipe: UsbRecipe, smoke: boolean): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const file of resolved.files) {
    await linkOrCopy(file.source, path.join(dir, file.rel));
  }
  let llamaBin = "/opt/ia/bin/llama/llama-server";
  if (resolved.llamaDir) {
    const binDir = path.join(dir, "bin", "llama");
    await rm(binDir, { recursive: true, force: true });
    await cp(resolved.llamaDir, binDir, { recursive: true });
    const server = path.join(binDir, "llama-server");
    try {
      await access(server);
    } catch {
      throw new Error(`llama-server was not at the top of ${resolved.llamaDir}`);
    }
    await chmod(server, 0o755);
    llamaBin = "/opt/ia/bin/llama/llama-server";
  } else if (resolved.llamaTar) {
    const binDir = path.join(dir, "bin", "llama");
    await mkdir(binDir, { recursive: true });
    await runVisible(["tar", "-xzf", resolved.llamaTar, "-C", binDir, "--strip-components=1"]);
    await chmod(path.join(binDir, "llama-server"), 0o755);
  }
  let ollamaBin: string | null = null;
  if (resolved.ollamaBin) {
    const dest = path.join(dir, "bin", "ollama");
    await linkOrCopy(resolved.ollamaBin, dest);
    await chmod(dest, 0o755);
    ollamaBin = "/opt/ia/bin/ollama";
  }
  const scripts = payloadScripts({
    models: resolved.models.map((model) => ({ file: model.rel, alias: model.alias })),
    zims: resolved.zims,
    runtime: recipe.runtime,
    smoke,
    llamaBin,
    ollamaBin,
  });
  for (const [name, body] of Object.entries(scripts)) {
    const file = path.join(dir, name);
    await writeFile(file, body, { mode: 0o755 });
    await chmod(file, 0o755);
  }
  await writeFile(path.join(dir, "recipe.json"), JSON.stringify(recipe, null, 2) + "\n");
}

/** Credits for the files on the stick. The same text is kept at the armory root. */
async function writeUsbNotices(root: string, recipe: UsbRecipe, dir: string): Promise<void> {
  const catalog = mergeCatalog(await readCatalog(path.join(root, "catalog.json")), await readLocal(root));
  const packs = (await openPacks(root)).packs;
  const report = licenseReportForRecipe(catalog, packs, recipe);
  await writeLicenseFiles(dir, report);
  await writeLicenseFiles(root, report);
}

async function dirBytes(dir: string): Promise<number> {
  const result = await runQuiet(["du", "-sb", dir]);
  if (result.code !== 0) throw new Error(`du failed for ${dir}`);
  const bytes = Number(result.stdout.trim().split(/\s+/)[0]);
  if (!Number.isFinite(bytes)) throw new Error(`Could not measure ${dir}`);
  return bytes;
}

async function writeOverlay(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  const files: Record<string, string> = {
    "etc/hostname": "ia-live\n",
    "etc/fstab": FSTAB,
    "etc/default/grub": GRUB_DEFAULT,
    "boot/grub/grub.cfg": GRUB_CFG,
    "etc/systemd/system/ia-live.service": IA_LIVE_UNIT,
    "usr/local/lib/ia/start-runners.sh": LIVE_STUB,
    "usr/local/bin/ia-menu": MENU_STUB,
    "root/.profile": ROOT_PROFILE,
    "etc/systemd/system/serial-getty@ttyS0.service.d/autologin.conf": SERIAL_AUTOLOGIN,
    "etc/systemd/system/getty@tty1.service.d/autologin.conf": TTY_AUTOLOGIN,
  };
  for (const [rel, body] of Object.entries(files)) {
    const file = path.join(dir, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body);
  }
  const wants = path.join(dir, "etc/systemd/system/multi-user.target.wants");
  await mkdir(wants, { recursive: true });
  await writeFile(path.join(wants, "ia-live.service"), "");
  await rm(path.join(wants, "ia-live.service"));
  await symlink("../ia-live.service", path.join(wants, "ia-live.service"));
}

function outputPath(root: string, recipe: UsbRecipe, requested?: string): string {
  if (requested) return path.resolve(requested);
  const name = recipe.format === "iso" ? "ia-live.iso" : "ia-live.img";
  return path.join(root, "usb", name);
}

export interface BuildOptions {
  root: string;
  recipe: UsbRecipe;
  output?: string;
  smoke?: boolean;
  dryRun?: boolean;
  /** When set, a previous build can be updated instead of reassembled. */
  previous?: UsbBuildRecord | null;
  action?: UpdateAction;
  /**
   * Directory whose layout matches the armory paths in the recipe.
   * `ia bag` writes that layout. The image is still written under `root`.
   */
  payloadRoot?: string;
}

export async function buildUsb(opts: BuildOptions): Promise<{ record: UsbBuildRecord; text: string }> {
  const recipe = opts.recipe;
  if (!recipe.buildable) throw new Error(recipe.block ?? "This recipe cannot be built");
  const missing = await missingTools(recipe.base.id);
  if (missing.length && !opts.dryRun) {
    throw new Error(hostBuildHint({
      platform: process.platform,
      missing,
      base: recipe.base.id,
      armoryRoot: path.resolve(opts.root),
      repoDir: usbRepoDir(),
      msystem: process.env.MSYSTEM,
    }) ?? `Missing tools: ${missing.join(", ")}`);
  }
  const resolved = await resolvePayload(opts.payloadRoot ?? opts.root, recipe);
  const image = outputPath(opts.root, recipe, opts.output);
  const lines = [
    `base ${recipe.base.id}`,
    `format ${recipe.format}`,
    `models ${resolved.models.length}`,
    `files ${resolved.files.length}`,
    `image ${image}`,
    opts.smoke ? "smoke completion enabled" : "smoke completion off",
    opts.action ? `action ${opts.action}` : "action build",
  ];
  if (opts.dryRun || missing.length) {
    if (resolved.missing.length) {
      lines.push("Missing files:");
      for (const line of resolved.missing) lines.push(`- ${line}`);
    }
    lines.push("NOTICE and ATTRIBUTION are written into the image with the payload.");
    lines.push("Dry run. No image was written and no disk was touched.");
    return {
      record: {
        schema: "ia.usb.build/1",
        image: relForward(opts.root, image),
        sha256: "",
        bytes: 0,
        format: recipe.format,
        base_id: layerId(recipe),
        os_sha256: osMaterial(),
        built_at: nowIso(),
        smoke: opts.smoke === true,
        bootable: recipe.bootable,
      },
      text: `${lines.join("\n")}\n`,
    };
  }
  if (resolved.missing.length) {
    throw new Error(`The stick is missing files:\n${resolved.missing.map((line) => `- ${line}`).join("\n")}`);
  }

  await mkdir(path.dirname(image), { recursive: true });
  const work = path.join(opts.root, "usb", "work");
  await mkdir(work, { recursive: true });
  const staging = path.join(work, "payload");
  await stagePayload(staging, resolved, recipe, opts.smoke === true);
  await writeUsbNotices(opts.root, recipe, staging);
  const payloadBytes = await dirBytes(staging);

  if (recipe.base.id === "payload") {
    const bytes = payloadBytes + 64 * 1024 * 1024;
    await runVisible(["truncate", "-s", String(bytes), image]);
    await runVisible(["mke2fs", "-q", "-t", "ext4", "-d", staging, "-L", "IA-PAYLOAD", "-F", image]);
    return finish(opts.root, recipe, image, false, undefined, undefined, lines);
  }

  if (recipe.base.id === "mint-xfce") {
    await buildMint(opts.root, recipe, image, staging, work, opts.action === "payload");
    return finish(opts.root, recipe, image, recipe.bootable, undefined, undefined, lines);
  }

  const base = layerId(recipe);
  const cacheDir = path.join(opts.root, "usb", "cache");
  await mkdir(cacheDir, { recursive: true });
  const cacheTar = path.join(cacheDir, `${base}.tar`);
  const cacheBytes = path.join(cacheDir, `${base}.bytes`);
  let action = opts.action;
  if (!action && opts.previous) {
    const decision = decideUpdate(opts.previous, {
      baseId: base,
      format: recipe.format,
      osSha256: osMaterial(),
    }, payloadBytes);
    action = decision.action;
    lines.push(decision.reasons[0] ?? action);
  }
  if (action === "payload" && opts.previous?.payload_partition && opts.previous.format === "img" && recipe.base.id === "debian-live") {
    const part = opts.previous.payload_partition;
    const previousImage = path.resolve(opts.root, opts.previous.image);
    if (payloadBytes + 64 * 1024 * 1024 <= part.size_bytes && await exists(previousImage)) {
      const rewrite = await writeScript(work, "payload.sh", PAYLOAD_REWRITE_SCRIPT);
      await runVisibleWithEnv(rewrite, {
        IMG: previousImage,
        PAYLOAD: staging,
        PART: String(part.number),
      });
      return finish(opts.root, recipe, previousImage, true, part, cacheTar, lines, opts.smoke === true);
    }
    lines.push("payload partition is too small; reassembling the image from the cached rootfs");
  }

  const rootfs = path.join(work, "rootfs");
  const overlay = path.join(work, "overlay");
  if (action === "rebuild-all") await rm(cacheTar, { force: true });
  await writeOverlay(overlay);
  const script = await writeScript(work, "rootfs.sh", ROOTFS_SCRIPT);
  await runVisibleWithEnv(script, {
    ROOTFS: rootfs,
    SUITE: DEBIAN_SUITE,
    MIRROR: DEBIAN_MIRROR,
    PACKAGES: DEBIAN_PACKAGES.join(" "),
    CACHE_TAR: cacheTar,
    CACHE_BYTES: cacheBytes,
    OVERLAY: overlay,
  });
  const rootBytes = Number((await readFile(cacheBytes, "utf8")).trim());
  if (!Number.isFinite(rootBytes) || rootBytes <= 0) throw new Error("Base cache did not record a size");

  const layout = imageLayout({
    rootBytes,
    payloadBytes,
    stickBytes: recipe.stick_bytes,
    fullStick: recipe.full_stick,
  });
  const rootPart = layout.partitions.find((part) => part.role === "root");
  const payloadPart = layout.partitions.find((part) => part.role === "payload");
  if (!rootPart || !payloadPart) throw new Error("image layout is missing a partition");
  const espCfg = path.join(work, "esp-grub.cfg");
  await writeFile(espCfg, ESP_GRUB_CFG);
  const assemble = await writeScript(work, "assemble.sh", ASSEMBLE_SCRIPT);
  await runVisibleWithEnv(assemble, {
    IMG: image,
    IMG_BYTES: String(layout.totalBytes),
    ROOTFS: rootfs,
    PAYLOAD: staging,
    ROOT_END_MIB: String(rootPart.endMib),
    PAYLOAD_END_MIB: String(payloadPart.endMib),
    ESP_CFG: espCfg,
  });
  const partition: UsbPayloadPartition = {
    number: payloadPart.number,
    start_mib: payloadPart.startMib,
    end_mib: payloadPart.endMib,
    size_bytes: payloadPart.sizeBytes,
  };
  await runVisible(["sudo", "rm", "-rf", rootfs]);
  return finish(opts.root, recipe, image, true, partition, cacheTar, lines, opts.smoke === true);
}

async function runVisibleWithEnv(script: string, env: Record<string, string>): Promise<void> {
  const child = spawn("bash", [script], { env: { ...process.env, ...env }, stdio: ["ignore", "inherit", "inherit"] });
  const [code] = await once(child, "close") as [number | null];
  if (code !== 0) throw new Error(`bash ${path.basename(script)} exited ${code}`);
}

async function buildMint(root: string, recipe: UsbRecipe, image: string, payload: string, work: string, reuseSquash: boolean): Promise<void> {
  const pin = recipe.base.pin;
  if (pin.sha256 !== MINT_XFCE_PIN.sha256 || pin.url !== MINT_XFCE_PIN.url) {
    throw new Error("The recipe's Mint pin does not match the pinned Linux Mint 22.3 Xfce image.");
  }
  const cache = path.join(root, "usb", "cache");
  await mkdir(cache, { recursive: true });
  const iso = path.join(cache, MINT_XFCE_PIN.filename);
  if (!(await fileMatches(iso, MINT_XFCE_PIN.sha256))) {
    await runVisible(["curl", "-fL", "--continue-at", "-", "-o", iso, MINT_XFCE_PIN.url]);
    if (!(await fileMatches(iso, MINT_XFCE_PIN.sha256))) {
      throw new Error(`Mint ISO checksum did not match ${MINT_XFCE_PIN.sha256}`);
    }
  }
  const squash = path.join(cache, `mint-${MINT_XFCE_PIN.sha256.slice(0, 12)}.squashfs`);
  const sizeFile = path.join(cache, `mint-${MINT_XFCE_PIN.sha256.slice(0, 12)}.size`);
  if (!reuseSquash || !(await exists(squash))) {
    const extracted = path.join(work, "filesystem.squashfs");
    const rootfs = path.join(work, "mint-root");
    await runVisible(["xorriso", "-osirrox", "on", "-indev", iso, "-extract", "/casper/filesystem.squashfs", extracted]);
    await rm(rootfs, { recursive: true, force: true });
    await runVisible(["sudo", "unsquashfs", "-d", rootfs, extracted]);
    const overlay = path.join(work, "mint-overlay");
    await rm(overlay, { recursive: true, force: true });
    for (const [rel, body] of Object.entries(mintOverlayFiles())) {
      const file = path.join(overlay, rel);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, body);
    }
    const wants = path.join(overlay, "etc/systemd/system/multi-user.target.wants");
    await mkdir(wants, { recursive: true });
    await symlink("../ia-live.service", path.join(wants, "ia-live.service"));
    await runVisible(["sudo", "cp", "-a", `${overlay}/.`, `${rootfs}/`]);
    await rm(squash, { force: true });
    await runVisible(["sudo", "mksquashfs", rootfs, squash, "-comp", "xz", "-noappend"]);
    const bytes = await dirBytes(rootfs);
    await writeFile(sizeFile, `${bytes}\n`);
  }
  const argv = mintRemasterArgv({
    sourceIso: iso,
    outIso: image,
    squashfs: squash,
    sizeFile,
    payloadDir: payload,
  });
  await runVisible(argv);
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function fileMatches(file: string, sha256: string): Promise<boolean> {
  if (!(await exists(file))) return false;
  return (await hashFile(file)) === sha256;
}

async function finish(
  root: string,
  recipe: UsbRecipe,
  image: string,
  bootable: boolean,
  partition: UsbPayloadPartition | undefined,
  cacheTar: string | undefined,
  lines: string[],
  smoke = false,
): Promise<{ record: UsbBuildRecord; text: string }> {
  const sha = await hashFile(image);
  const info = await stat(image);
  const name = path.basename(image);
  await writeFile(image + ".sha256", `${sha}  ${name}\n`);
  const record: UsbBuildRecord = {
    schema: "ia.usb.build/1",
    image: insideRoot(root, image) ? relForward(root, image) : image,
    sha256: sha,
    bytes: info.size,
    format: recipe.format,
    base_id: layerId(recipe),
    os_sha256: osMaterial(),
    built_at: nowIso(),
    smoke,
    bootable,
    payload_partition: partition,
    cache_tar: cacheTar && insideRoot(root, cacheTar) ? relForward(root, cacheTar) : cacheTar,
  };
  await writeJson(path.join(root, "usb-build.json"), record);
  const text = [
    ...lines,
    `sha256 ${sha}`,
    `bytes ${info.size}`,
    "",
    burnInstructions(name, recipe.format, bootable),
  ].join("\n");
  return { record, text: `${text}\n` };
}

export async function readUsbBuild(root: string): Promise<UsbBuildRecord | null> {
  try {
    return parseUsbBuild(JSON.parse(await readFile(path.join(root, "usb-build.json"), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readUsbRecipe(root: string): Promise<UsbRecipe> {
  return parseUsbRecipe(JSON.parse(await readFile(path.join(root, "usb-recipe.json"), "utf8")));
}

/**
 * System disks are the whole-disk parents of the sources mounted on `/`.
 * `findmnt` output is the source string, which may be a partition.
 */
export async function systemDisks(): Promise<{ disks: string[]; mounted: string[] }> {
  const result = await runQuiet(["findmnt", "-nro", "SOURCE"]);
  const mounted = result.code === 0
    ? result.stdout.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("/dev/"))
    : [];
  const disks = new Set<string>();
  for (const source of mounted) {
    const nvme = /^(\/dev\/nvme\d+n\d+)p\d+$/.exec(source);
    const mmc = /^(\/dev\/mmcblk\d+)p\d+$/.exec(source);
    const sd = /^(\/dev\/(?:sd|vd|xvd)[a-z])\d+$/.exec(source);
    if (nvme?.[1]) disks.add(nvme[1]);
    else if (mmc?.[1]) disks.add(mmc[1]);
    else if (sd?.[1]) disks.add(sd[1]);
  }
  return { disks: [...disks], mounted };
}

export async function writeImage(opts: { root: string; device: string; confirm: boolean }): Promise<{ ok: boolean; message: string }> {
  const record = await readUsbBuild(opts.root);
  const image = record ? path.resolve(opts.root, record.image) : "ia-live.img";
  const live = await systemDisks();
  const check = checkWriteDevice({
    device: opts.device,
    confirm: opts.confirm,
    imagePath: image,
    systemDisks: live.disks,
    mounted: live.mounted,
  });
  if (!check.ok) return { ok: false, message: check.message };
  if (!record) return { ok: false, message: "No usb-build.json. Run ia usb build first." };
  await runVisible(check.argv);
  return { ok: true, message: check.message };
}

export async function buildFromArmory(opts: {
  root: string;
  smoke?: boolean;
  dryRun?: boolean;
  output?: string;
  replan?: boolean;
  action?: UpdateAction;
}): Promise<{ record: UsbBuildRecord; text: string }> {
  const recipe = await readUsbRecipe(opts.root);
  const previous = await readUsbBuild(opts.root);
  return buildUsb({
    root: opts.root,
    recipe,
    smoke: opts.smoke,
    dryRun: opts.dryRun,
    output: opts.output,
    previous,
    action: opts.action,
  });
}

export const scriptsForTest = {
  rootfs: ROOTFS_SCRIPT,
  assemble: ASSEMBLE_SCRIPT,
  payload: PAYLOAD_REWRITE_SCRIPT,
};
