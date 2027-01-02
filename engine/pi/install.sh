#!/bin/sh
# Install as the user who can read the music and access ALSA.
set -eu
if [ "$(id -u)" = 0 ] || [ "$#" != 1 ] || [ ! -d "$1" ]; then
  echo 'Run as your regular user: ./install.sh MUSIC_DIRECTORY' >&2
  exit 1
fi
umask 077
music=$(realpath -- "$1")
cd "$(dirname "$0")"
base=$HOME/.local/share/kept-standalone
unit=$HOME/.config/systemd/user/kept-standalone.service
if [ -e "$base" ] || [ -e "$unit" ]; then
  echo 'Existing installation found. See README.md for updates.' >&2
  exit 1
fi
mkdir -p "$(dirname "$unit")" "$(dirname "$base")"
mkdir "$base"
cp -R web kept-engine start.sh update-runner.py version "$base/"
ln -s "$music" "$base/music"
password=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
test "${#password}" = 32
printf 'ND_DEVAUTOCREATEADMINPASSWORD=%s\n' "$password" > "$base/login"
cp kept-pi.service "$unit"
systemctl --user daemon-reload
systemctl --user enable --now kept-standalone.service
echo "Open http://127.0.0.1:4546 as admin. Find your password in $base/login."
