#!/bin/sh
# Run from a standalone bundle. Keep the caller's working directory for relative music paths.
set -eu
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then
  echo 'Usage: ./start.sh MUSIC_DIRECTORY' >&2
  exit 1
fi
umask 077
if [ "${KEPT_PAIRED_UPDATES:-}" = 1 ] && [ -z "${KEPT_UPDATE_CHANNEL:-}" ]; then
  exec python3 -I "$here/update-runner.py" "$1"
fi
export KEPT_AUDIO="${KEPT_AUDIO:-native}"
export ND_MUSICFOLDER="$1"
export KEPT_WEB="$here/web"
export ND_PORT="${ND_PORT:-4546}"
if [ -z "${ND_DEVAUTOCREATEADMINPASSWORD:-}" ]; then
  ND_DEVAUTOCREATEADMINPASSWORD=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  export ND_DEVAUTOCREATEADMINPASSWORD
  printf 'One-session password: %s\n' "$ND_DEVAUTOCREATEADMINPASSWORD"
fi
echo 'Use the listening URL as the server URL and admin as the username.'
exec "$here/kept-engine"
