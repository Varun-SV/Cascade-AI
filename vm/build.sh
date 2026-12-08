#!/bin/sh
# Builds Cascade's Linux VM sandbox image: a 32-bit Alpine userland (bash,
# coreutils, Python 3) as an initramfs, and Alpine's virt kernel, for v86 in the
# browser. Runs inside an i386/alpine container (see .github/workflows/vm-image.yml):
#   docker run --rm --platform linux/386 -v "$PWD/vm:/vm:ro" -v "$PWD/out:/out" i386/alpine:3.21 sh /vm/build.sh
set -eu
ROOT=/rootfs
OUT=/out
PACKAGES="busybox musl python3 bash coreutils findutils grep sed gawk diffutils tar gzip xz bzip2 file less jq bc"

apk add --no-cache cpio gzip linux-virt

mkdir -p "$ROOT/etc/apk"
cp /etc/apk/repositories "$ROOT/etc/apk/repositories"
apk add --root "$ROOT" --initdb --keys-dir /etc/apk/keys --no-cache $PACKAGES
chroot "$ROOT" /bin/busybox --install -s

# What Python ships that a sandbox has no use for: smaller to download, quicker to boot.
for d in ensurepip idlelib tkinter turtledemo lib2to3 pydoc_data test unittest/test; do
  rm -rf "$ROOT"/usr/lib/python3*/"$d"
done
find "$ROOT/usr/lib" -name '__pycache__' -type d -prune -exec rm -rf {} +
rm -rf "$ROOT/var/cache/apk"/* "$ROOT/usr/share/man" "$ROOT/usr/share/doc" "$ROOT/usr/share/info"

install -D -m 0755 /vm/init "$ROOT/init"
install -D -m 0644 /vm/agent.py "$ROOT/opt/cascade/agent.py"
mkdir -p "$ROOT/home/sandbox" "$ROOT/proc" "$ROOT/sys" "$ROOT/dev" "$ROOT/tmp"
echo 'root:x:0:0:root:/home/sandbox:/bin/bash' > "$ROOT/etc/passwd"

mkdir -p "$OUT"
(cd "$ROOT" && find . | cpio -o -H newc --quiet | gzip -9) > "$OUT/initramfs.cpio.gz"
cp /boot/vmlinuz-virt "$OUT/bzImage"
apk info -v linux-virt python3 > "$OUT/VERSIONS" 2>/dev/null || true
ls -la "$OUT"
