#!/bin/sh
# Adds Intelligence Armory to your apps menu, for you only. No administrator needed.
#   ./install.sh            install, or update
#   ./install.sh --remove   take the app out (your armory stays)
set -eu
data="${XDG_DATA_HOME:-$HOME/.local/share}"
to="$data/intelligence-armory-app"
menu="$data/applications/intelligence-armory.desktop"
icon="$data/icons/hicolor/512x512/apps/intelligence-armory.png"

stop() {
  for exe in /proc/[0-9]*/exe; do
    if [ "$(readlink "$exe" 2>/dev/null || true)" = "$to/node" ]; then
      pid=${exe#/proc/}
      kill "${pid%/exe}" 2>/dev/null || true
    fi
  done
}

if [ "${1:-}" = --remove ]; then
  stop
  rm -rf "$to" "$menu" "$icon"
  echo "Intelligence Armory is gone from this computer. Your armory folder is still there."
  exit 0
fi

from=$(dirname "$(readlink -f "$0")")
if [ "$from" = "$to" ]; then
  echo "This copy is already installed. To update, run install.sh from the new download."
  exit 1
fi
stop
rm -rf "$to.new"
mkdir -p "$data/applications" "$(dirname "$icon")"
cp -R "$from" "$to.new"
rm -rf "$to"
mv "$to.new" "$to"
cp "$to/icon.png" "$icon"
# The quotes keep a home folder with a space in it working.
sed "s|^Exec=.*|Exec=\"$to/intelligence-armory\"|; s|^Icon=.*|Icon=$icon|" "$to/intelligence-armory.desktop" > "$menu"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$data/applications" >/dev/null 2>&1 || true
echo "Done. Look for Intelligence Armory in your apps menu."
