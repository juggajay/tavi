#!/bin/bash
# Node 22 (long-term support) for what the bots build when he asks: the official Linux x64 build from nodejs.org, one
# fixed version, checked against its published sum before anything is unpacked. Run as root by setup.sh:
#   bash install-node.sh
# What it adds, all owned by root so no bot can change it:
#   /opt/lh/node/node-v22.24.0-linux-x64          Node and the npm that comes with it
#   /usr/local/bin/node, npm, npx                  links to them
# Nothing changes until the download is checked and unpacked in full: a failed download or a wrong sum stops here,
# leaves the computer as it was, and setup.sh carries on without Node (the bots' build sheet checks what is there).
set -euo pipefail
cd "$(dirname "$0")"
[ "$(id -u)" = 0 ]
[ "$(uname -m)" = x86_64 ] || { echo "Node is only set up for 64-bit Intel/AMD Linux here." >&2; exit 2; }

NODE_VERSION="v22.24.0"
NODE_FILE="node-$NODE_VERSION-linux-x64.tar.xz"
NODE_SHA256="d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2"
NODE_URL="https://nodejs.org/dist/$NODE_VERSION/$NODE_FILE"
NODE_DIR="/opt/lh/node/node-$NODE_VERSION-linux-x64"
UNPACK="/opt/lh/node/.unpack"

link() { for name in node npm npx; do ln -sfn "$NODE_DIR/bin/$name" "/usr/local/bin/$name"; done; }
if [ -x "$NODE_DIR/bin/node" ] && [ "$("$NODE_DIR/bin/node" --version)" = "$NODE_VERSION" ]; then
  link
  echo "Node already at $NODE_VERSION"
  exit 0
fi

for tool in curl sha256sum tar xz runuser; do command -v "$tool" >/dev/null; done
work="$(mktemp -d /var/tmp/node.XXXXXX)"
trap 'rm -rf -- "$work" "$UNPACK"' EXIT
chown nobody:nogroup "$work"; chmod 700 "$work"
# The download is made by a user with no rights, and checked before root touches it.
fetch() { runuser -u nobody -- env -i HOME="$work" PATH=/usr/bin:/bin "$@"; }
fetch curl -fsSL --proto '=https' --max-time 900 -o "$work/$NODE_FILE" "$NODE_URL"
[ "$(sha256sum "$work/$NODE_FILE" | cut -d' ' -f1)" = "$NODE_SHA256" ] || { echo "WRONG FILE: the Node download is not the expected one." >&2; exit 3; }

# Unpacked beside its place, then moved in whole: an unpack that stops leaves nothing in use.
install -d -m 755 -o root -g root /opt/lh/node
rm -rf -- "$UNPACK"
install -d -m 700 -o root -g root "$UNPACK"
tar -xJf "$work/$NODE_FILE" -C "$UNPACK" --no-same-owner
[ "$(ls -A "$UNPACK")" = "node-$NODE_VERSION-linux-x64" ] || { echo "The Node download did not hold the one expected folder." >&2; exit 3; }
[ "$("$UNPACK/node-$NODE_VERSION-linux-x64/bin/node" --version)" = "$NODE_VERSION" ] || { echo "The unpacked Node is not $NODE_VERSION." >&2; exit 3; }
chown -R root:root "$UNPACK/node-$NODE_VERSION-linux-x64"
chmod -R go-w "$UNPACK/node-$NODE_VERSION-linux-x64"
chmod 755 "$UNPACK/node-$NODE_VERSION-linux-x64"
rm -rf -- "$NODE_DIR"
mv "$UNPACK/node-$NODE_VERSION-linux-x64" "$NODE_DIR"
link
echo "Node $NODE_VERSION installed"
