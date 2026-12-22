import { createHash } from "node:crypto";
import { trimChars } from "./html.js";
import { shellJoin } from "./commands.js";
import { kiwixServeArgs } from "./kiwix.js";
import { llamaServerArgv, ollamaServeArgv, ollamaServeEnv } from "./run.js";
import type { UsbRecipe } from "./usb.js";
import { bashQuote } from "./usb.js";

/**
 * Packages installed into the Debian bookworm root. grub-pc is omitted on
 * purpose: its postinst asks which disk to install to. grub-install runs
 * later, against the image file.
 * kiwix-tools is always installed so adding a ZIM later does not rebuild Debian.
 */
export const DEBIAN_PACKAGES = [
  "linux-image-amd64",
  "systemd-sysv",
  "udev",
  "kmod",
  "ca-certificates",
  "curl",
  "libssl3",
  "libgomp1",
  "libstdc++6",
  "python3-minimal",
  "e2fsprogs",
  "grub-pc-bin",
  "grub-efi-amd64-bin",
  "grub2-common",
  "grub-common",
  "kiwix-tools",
] as const;

export const DEBIAN_MIRROR = "http://deb.debian.org/debian";
export const DEBIAN_SUITE = "bookworm";

/** Stable stub in the rootfs. The real runner is /opt/ia/start.sh on the payload. */
export const LIVE_STUB = `#!/bin/sh
set -eu
i=0
while [ "$i" -lt 30 ]; do
  if [ -x /opt/ia/start.sh ]; then
    exec /opt/ia/start.sh
  fi
  i=$((i + 1))
  sleep 1
done
echo "IA_LIVE_FAIL start.sh missing" | tee /dev/console /dev/ttyS0 >/dev/null || echo "IA_LIVE_FAIL start.sh missing"
exit 1
`;

export const MENU_STUB = `#!/bin/sh
if [ -x /opt/ia/menu.sh ]; then
  exec /opt/ia/menu.sh
fi
echo "Intelligence Armory payload is not mounted."
exec /bin/bash
`;

export const ROOT_PROFILE = `if [ -f "$HOME/.bashrc" ]; then
  . "$HOME/.bashrc"
fi
if [ -z "\${IA_MENU:-}" ]; then
  case "$(tty 2>/dev/null || true)" in
    /dev/tty1|/dev/ttyS0)
      IA_MENU=1
      export IA_MENU
      /usr/local/bin/ia-menu || true
      ;;
  esac
fi
`;

export const IA_LIVE_UNIT = `[Unit]
Description=Intelligence Armory live runners
After=local-fs.target
RequiresMountsFor=/opt/ia

[Service]
Type=simple
ExecStart=/usr/local/lib/ia/start-runners.sh
Restart=on-failure
RestartSec=2

[Install]
WantedBy=multi-user.target
`;

export const SERIAL_AUTOLOGIN = `[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin root --keep-baud 115200,38400,9600 %I $TERM
`;

export const TTY_AUTOLOGIN = `[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin root --noclear %I $TERM
`;

export const GRUB_DEFAULT = `GRUB_DEFAULT=0
GRUB_TIMEOUT=1
GRUB_TIMEOUT_STYLE=menu
GRUB_TERMINAL_INPUT="console serial"
GRUB_TERMINAL_OUTPUT="console serial"
GRUB_SERIAL_COMMAND="serial --speed=115200 --unit=0 --word=8 --parity=no --stop=1"
GRUB_CMDLINE_LINUX="console=tty0 console=ttyS0,115200 systemd.gpt_auto=0 rw panic=10"
GRUB_CMDLINE_LINUX_DEFAULT=""
GRUB_DISABLE_OS_PROBER=true
`;

export const FSTAB = `LABEL=IA-ROOT / ext4 defaults 0 1
LABEL=IA-PAYLOAD /opt/ia ext4 defaults,nofail 0 2
LABEL=IA-ESP /boot/efi vfat defaults,nofail 0 2
`;

export const GRUB_CFG = `serial --speed=115200 --unit=0 --word=8 --parity=no --stop=1
terminal_input console serial
terminal_output console serial
set timeout=1
set default=0
insmod all_video
insmod gfxterm
insmod ext2
insmod part_gpt
search --label IA-ROOT --set root
menuentry "Intelligence Armory" {
  linux /boot/vmlinuz root=LABEL=IA-ROOT rw console=tty0 console=ttyS0,115200 systemd.gpt_auto=0 panic=10
  initrd /boot/initrd.img
}
`;

/** EFI removable media looks for grub.cfg beside the bootloader. */
export const ESP_GRUB_CFG = `search --label IA-ROOT --set root
set prefix=($root)/boot/grub
configfile $prefix/grub.cfg
`;

export const MINT_AUTOSTART = `[Desktop Entry]
Type=Application
Name=Intelligence Armory
Comment=Open the local model chat
Exec=xdg-open http://127.0.0.1:8080
Terminal=false
X-GNOME-Autostart-enabled=true
`;

export function liveStubSha256(): string {
  return createHash("sha256").update(LIVE_STUB).update(MENU_STUB).update(IA_LIVE_UNIT).digest("hex");
}

export interface PayloadScripts {
  "start.sh": string;
  "menu.sh": string;
  "chat.py": string;
  "live.env": string;
}

export interface LiveLayout {
  /** Payload-relative path of each GGUF. */
  models: Array<{ file: string; alias: string }>;
  zims: string[];
  runtime: UsbRecipe["runtime"];
  smoke: boolean;
  llamaBin: string;
  ollamaBin: string | null;
}

const CHAT_PY = `import json, sys, urllib.request

runtime = sys.argv[1]
url = sys.argv[2]
model = sys.argv[3] if len(sys.argv) > 3 else ""
print("Terminal chat. Empty line or /quit returns to the menu.")
while True:
    try:
        line = input("you> ")
    except EOFError:
        break
    if line.strip() in ("", "/quit"):
        break
    if runtime == "ollama":
        body = json.dumps({"model": model, "prompt": line, "stream": False}).encode()
        target = url.rstrip("/") + "/api/generate"
        key = "response"
    else:
        body = json.dumps({"prompt": line, "n_predict": 256}).encode()
        target = url.rstrip("/") + "/completion"
        key = "content"
    req = urllib.request.Request(target, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=600) as resp:
        data = json.loads(resp.read().decode())
    print(data.get(key, ""))
`;

function aliasFor(file: string): string {
  const base = file.split("/").pop() ?? "model";
  const stem = base.replace(/\.gguf$/i, "");
  const cleaned = trimChars(stem.replace(/[^A-Za-z0-9._+-]+/g, "-"), "-");
  return cleaned || "model";
}

export function payloadScripts(layout: LiveLayout): PayloadScripts {
  const models = layout.models.map((model) => ({
    file: model.file,
    alias: model.alias || aliasFor(model.file),
  }));
  const llamaUrl = "http://127.0.0.1:8080";
  const ollamaUrl = "http://127.0.0.1:11434";
  // ia kiwix defaults to 8080. The live image keeps that port for llama-server.
  const liveKiwixPort = 8081;
  const kiwixUrl = layout.zims.length ? `http://127.0.0.1:${liveKiwixPort}` : "";
  const url = layout.runtime === "ollama" ? ollamaUrl : llamaUrl;
  const env = [
    `RUNTIME=${bashQuote(layout.runtime)}`,
    `URL=${bashQuote(url)}`,
    `LLAMA_URL=${bashQuote(llamaUrl)}`,
    `OLLAMA_URL=${bashQuote(ollamaUrl)}`,
    `KIWIX_URL=${bashQuote(kiwixUrl)}`,
    `SMOKE=${layout.smoke ? "1" : "0"}`,
    `LLAMA_BIN=${bashQuote(layout.llamaBin)}`,
    `OLLAMA_BIN=${bashQuote(layout.ollamaBin ?? "")}`,
    `FIRST_MODEL=${bashQuote(models[0]?.alias ?? "")}`,
    `ZIM_COUNT=${layout.zims.length}`,
  ].join("\n") + "\n";

  const kiwixLine = layout.zims.length
    ? shellJoin(["kiwix-serve", ...kiwixServeArgs(liveKiwixPort, null, layout.zims.map((file) => `/opt/ia/${file}`))], {})
    : "";
  const llamaHead = llamaServerArgv(layout.llamaBin, "/opt/ia/models", 8080, "router").slice(0, 5);
  const llamaLine = models.length > 1
    ? shellJoin([...llamaHead, "--parallel", "1", "--cors-origins", "localhost", "--models-dir", "/opt/ia/models"], {})
    : models.length === 1
      ? shellJoin([...llamaServerArgv(layout.llamaBin, `/opt/ia/${models[0].file}`, 8080, models[0].alias), "--parallel", "1", "--cors-origins", "localhost"], {})
      : "";
  const ollamaEnv = ollamaServeEnv("/opt/ia/ollama", 11434);
  const ollamaLine = shellJoin(ollamaServeArgv(layout.ollamaBin ?? "/opt/ia/bin/ollama"), ollamaEnv);
  const runnerBlock = layout.runtime === "ollama"
    ? `if [ -z "$OLLAMA_BIN" ] || [ ! -x "$OLLAMA_BIN" ]; then
  log "IA_LIVE_FAIL ollama binary missing"
  exit 1
fi
${ollamaLine} >/var/log/ia-runner.log 2>&1 &
pid=$!
health="$OLLAMA_URL/api/tags"`
    : llamaLine
      ? `if [ ! -x "$LLAMA_BIN" ]; then
  log "IA_LIVE_FAIL llama-server missing"
  exit 1
fi
${llamaLine} >/var/log/ia-runner.log 2>&1 &
pid=$!
health="$LLAMA_URL/health"`
      : `log "IA_LIVE_READY runtime=none url=none"
exec sleep infinity`;

  const start = `#!/bin/sh
set -eu
. /opt/ia/live.env
log() {
  printf '%s\\n' "$1" | tee /dev/console /dev/ttyS0 >/dev/null 2>&1 || printf '%s\\n' "$1"
}
if [ -n "$KIWIX_URL" ] && command -v kiwix-serve >/dev/null 2>&1; then
  ${kiwixLine} >/var/log/ia-kiwix.log 2>&1 &
fi
${runnerBlock}
ready=0
i=0
while [ "$i" -lt 180 ]; do
  if curl -sf "$health" >/dev/null 2>&1; then
    ready=1
    break
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    log "IA_LIVE_FAIL runner exited"
    exit 1
  fi
  i=$((i + 1))
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  log "IA_LIVE_FAIL health timeout"
  exit 1
fi
log "IA_LIVE_READY runtime=$RUNTIME url=$URL"
if [ "$SMOKE" = "1" ] && [ "$RUNTIME" = "llama.cpp" ]; then
  code=$(curl -s -o /tmp/ia-smoke.json -w "%{http_code}" "$LLAMA_URL/completion" \\
    -H "Content-Type: application/json" \\
    -d '{"prompt":"Once upon a time","n_predict":16}' || true)
  if [ "$code" = "200" ] && grep -q '"content"' /tmp/ia-smoke.json 2>/dev/null; then
    log "IA_SMOKE_OK"
  else
    log "IA_SMOKE_FAIL $code"
  fi
fi
wait "$pid"
`;

  const menu = `#!/bin/sh
. /opt/ia/live.env 2>/dev/null || true
printf '%s\\n' "Intelligence Armory live" "" "  Chat UI   \${URL:-not started}" "  Kiwix     \${KIWIX_URL:-not bundled}" "" "  1  Chat in this terminal" "  2  Shell" "  q  Power off" ""
while true; do
  printf '> '
  IFS= read -r choice || exit 0
  case "$choice" in
    1)
      if [ "\${RUNTIME:-}" = "ollama" ]; then
        python3 /opt/ia/chat.py ollama "\${OLLAMA_URL}" "\${FIRST_MODEL}"
      else
        python3 /opt/ia/chat.py llama.cpp "\${LLAMA_URL}" "\${FIRST_MODEL}"
      fi
      ;;
    2) /bin/bash ;;
    q) poweroff ;;
  esac
done
`;

  return {
    "start.sh": start,
    "menu.sh": menu,
    "chat.py": CHAT_PY,
    "live.env": env,
  };
}

export function mintOverlayFiles(): Record<string, string> {
  return {
    "etc/systemd/system/ia-live.service": IA_LIVE_UNIT,
    "usr/local/lib/ia/start-runners.sh": LIVE_STUB,
    "usr/local/bin/ia-menu": MENU_STUB,
    "etc/xdg/autostart/ia-live.desktop": MINT_AUTOSTART,
    "etc/systemd/system/getty@tty1.service.d/autologin.conf": TTY_AUTOLOGIN,
  };
}
