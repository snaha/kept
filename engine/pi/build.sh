#!/bin/bash
# Run in the ARM64 Bookworm builder from the source root.
set -euo pipefail
tools=$(cd "$(dirname "$0")" && pwd)
python3 "$tools/update-test.py"
arch=$1
version=$(python3 -c 'import json; print(json.load(open("desktop/package.json"))["version"])')
name=Kept-$version-pi-$arch
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
runner=()
case "$arch" in
  arm64) target=aarch64-unknown-linux-gnu ;;
  armv6)
    target=arm-unknown-linux-gnueabihf
    # Debian armhf targets ARMv7. Use Raspberry Pi OS Bookworm's ARMv6
    # libraries for both linking and emulation, pinned from its signed index.
    root=$stage/sysroot
    while read -r hash file; do
      curl --retry 3 --proto '=https' -fsSL "https://archive.raspbian.org/raspbian/$file" -o "$stage/lib.deb"
      echo "$hash  $stage/lib.deb" | sha256sum -c -
      dpkg-deb -x "$stage/lib.deb" "$root"
    done < "$tools/bookworm.sha256"
    libs=$root/usr/lib/arm-linux-gnueabihf
    ln -s libasound.so.2 "$libs/libasound.so"
    ln -s libsqlite3.so.0 "$libs/libsqlite3.so"
    export PKG_CONFIG_ALLOW_CROSS=1
    export PKG_CONFIG_LIBDIR=/usr/lib/aarch64-linux-gnu/pkgconfig
    export PKG_CONFIG_SYSROOT_DIR="$root"
    export CARGO_TARGET_ARM_UNKNOWN_LINUX_GNUEABIHF_LINKER=$stage/arm-gcc
    cat > "$stage/arm-gcc" <<LINK
#!/bin/sh
exec python3 -m ziglang cc -target arm-linux-gnueabihf.2.31 -mcpu=arm1176jzf_s -L"$libs" "\$@"
LINK
    chmod +x "$stage/arm-gcc"
    runner=(qemu-arm -cpu arm1176 -L "$root" -E LD_LIBRARY_PATH="$root/lib/arm-linux-gnueabihf:$libs")
    ;;
  *) exit 2 ;;
esac
cargo build --locked --manifest-path engine/Cargo.toml --profile pi --no-default-features --target "$target"
out=$stage/$name
mkdir "$out"
cp "engine/target/$target/pi/kept-engine" engine/start.sh "$tools"/{install.sh,kept-pi.service,README.md,update-runner.py} "$out/"
echo "$version" > "$out/version"
cp -r web "$out/"
find "$out/web" -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' \) -exec gzip -9k {} +
tar -C "$stage" -czf "$stage/$name.tar.gz" "$name"
mkdir "$stage/check"
tar -C "$stage/check" -xzf "$stage/$name.tar.gz"
python3 "$tools/smoke.py" "$stage/check/$name" "${runner[@]}"
mkdir -p engine/target/pi-release
mv "$stage/$name.tar.gz" engine/target/pi-release/
