#!/bin/sh
# Stands in for launcher.c when the app folder is built away from a Mac.
here=$(cd "$(dirname "$0")/../Resources" && pwd)
exec "$here/node" "$here/app/dist/main.js" app --detach "$@"
