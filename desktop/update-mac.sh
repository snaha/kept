#!/bin/sh
# Runs outside Electron so the old engine, profile lock and app bundle are
# released before replacement. Never elevate or touch the user's library.
set -eu
parent=$1
app=$2
stage=$3
cache=$4
nonce=$5
version=$6
ack="$cache/ready-$nonce"
old="$stage/previous.app"
program=Contents/MacOS/Kept
wait_for_exit() {
  count=0
  while kill -0 "$1" 2>/dev/null; do
    count=$((count+1))
    [ "$count" -lt 60 ] || return 1
    sleep 1
  done
}
# The existing app still owns its profile until shutdown completes.
while kill -0 "$parent" 2>/dev/null; do sleep 1; done
reopen() {
  trap - EXIT
  printf '%s' "$version" > "$cache/rolled-back" || true
  rm -rf "$stage/Kept.app" "$stage/rejected.app" || true
  rmdir "$stage" || true
  exec "$app/$program" >/dev/null 2>&1
}
trap reopen EXIT
cd "$(dirname "$app")"
test -d "$stage/Kept.app"
test ! -e "$old"
mv "$app" "$old"
restore() {
  trap - EXIT
  if [ -e "$app" ]; then mv "$app" "$stage/rejected.app"; fi
  mv "$old" "$app"
  reopen
}
trap restore EXIT
mv "$stage/Kept.app" "$app"
KEPT_UPDATE_NONCE="$nonce" "$app/$program" >/dev/null 2>&1 &
child=$!
count=0
accept_receipt() {
  if [ -f "$ack" ] && [ "$(cat "$ack")" = "$version" ]; then
    trap - EXIT
    rm -f "$ack" "$cache/rolled-back"
    rm -rf "$old"
    rmdir "$stage" || true
    exit 0
  fi
}
while kill -0 "$child" 2>/dev/null; do
  accept_receipt
  count=$((count+1))
  if [ "$count" -ge 120 ]; then
    kill -TERM "$child" 2>/dev/null || true
    # Never move a running app if graceful shutdown failed.
    wait_for_exit "$child" || { trap - EXIT; exit 1; }
    break
  fi
  sleep 1
done
accept_receipt
exit 1
