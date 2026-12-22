#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
suffix=
if [ "${KEPT_HIGH_REFRESH:-}" = 1 ]; then suffix=" 120"; fi
app=".local-app/Kept Lite${suffix}.app"
contents="$app/Contents"
resources="$contents/Resources"
mkdir -p "$resources" "$contents/MacOS"
pnpm build:engine
pnpm build:frontend
set --
if [ -n "$suffix" ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  clang -fobjc-arc -mmacosx-version-min=14.0 -c macos/high-refresh.m -o "$tmp/refresh.o"
  set -- -D KEPT_HIGH_REFRESH -import-objc-header macos/high-refresh.h "$tmp/refresh.o"
fi
swiftc "$@" -target "$(uname -m)-apple-macosx14.0" -Osize lite/main.swift -o "$contents/MacOS/kept-lite.new-$$"
# Replace the signed executables instead of overwriting them in place.
mv -f "$contents/MacOS/kept-lite.new-$$" "$contents/MacOS/kept-lite"
cp bin/kept-engine "$resources/kept-engine.new-$$"
mv -f "$resources/kept-engine.new-$$" "$resources/kept-engine"
cp build/icon-mac.icns "$resources/"
rsync -a --delete dist/ "$resources/web/"
cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>kept-lite</string>
<key>CFBundleIdentifier</key><string>dev.musicapp.lite.prototype</string>
<key>CFBundleName</key><string>Kept Lite</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>icon-mac.icns</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --deep --sign - "$app"
codesign --verify --strict --deep "$app"
