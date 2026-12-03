#!/bin/bash
# Installs the look-up tools into the bots' Linux space, each at one fixed version. Run as root:
#   bash install-lookups.sh
# What it adds, all owned by root so no bot can change it:
#   /usr/local/bin/yt-dlp, /usr/local/bin/deno   reading YouTube (yt-dlp needs Deno for YouTube's checks)
#   /opt/lh/lookups/last30days                   the last30days research engine (MIT), code only
#   /usr/local/bin/lookup, lookup-video        the only doors the bots are told about
#   /opt/lh/skills/research/lookups/SKILL.md     the short sheet that tells a bot how to use them
# The engine's own instruction sheet is NOT offered to the bots: it invites cookie reading, sign-ups,
# installers and publishing. The doors above run the engine with those switched off.
# Downloads are made by an unprivileged user, checked against the fixed sums below, then put in place.
set -euo pipefail
cd "$(dirname "$0")"
[ "$(id -u)" = 0 ]
[ "$(uname -m)" = x86_64 ] || { echo "The look-up tools are only set up for 64-bit Intel/AMD Linux." >&2; exit 2; }

YTDLP_VERSION="2026.11.23"
YTDLP_SHA256="e8665ed64d6b9172773e812f891fb707a0cb1ee8d9ef4fc1acb00cabee4c5256"
DENO_VERSION="v2.9.8"
DENO_SHA256="e890975bc2549807bbcc0b584ffafda72cc7c93349dd99c80483dd784f6c4609"
ENGINE_REPO="https://github.com/mvanhorn/last30days-skill.git"
ENGINE_COMMIT="f9dadcaf1797cf5ed38f2c1eb50841f37c2d46c7"
STAMP="yt-dlp $YTDLP_VERSION, deno $DENO_VERSION, last30days $ENGINE_COMMIT"

place_doors() {
  install -d -m 755 -o root -g root /opt/lh/skills /opt/lh/skills/research /opt/lh/skills/research/lookups
  install -m 755 -o root -g root lookups/lookup /usr/local/bin/lookup
  install -m 755 -o root -g root lookups/lookup-video /usr/local/bin/lookup-video
  install -m 644 -o root -g root lookups/SKILL.md /opt/lh/skills/research/lookups/SKILL.md
}
if [ "$(cat /opt/lh/lookups-version 2>/dev/null)" = "$STAMP" ] && [ -x /usr/local/bin/yt-dlp ] && [ -x /usr/local/bin/deno ] && [ -f /opt/lh/lookups/last30days/scripts/last30days.py ]; then
  place_doors
  echo "look-up tools already at: $STAMP"
  exit 0
fi

for tool in curl git python3 sha256sum runuser; do command -v "$tool" >/dev/null; done
work="$(mktemp -d /var/tmp/lookups.XXXXXX)"
trap 'rm -rf -- "$work"' EXIT
chown nobody:nogroup "$work"; chmod 700 "$work"
fetch() { runuser -u nobody -- env -i HOME="$work" PATH=/usr/bin:/bin "$@"; }
sum_is() { [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$2" ] || { echo "WRONG FILE: $1 is not the expected download." >&2; exit 3; }; }

fetch curl -fsSL --proto '=https' --max-time 300 -o "$work/yt-dlp" \
  "https://github.com/yt-dlp/yt-dlp/releases/download/$YTDLP_VERSION/yt-dlp"
sum_is "$work/yt-dlp" "$YTDLP_SHA256"
fetch curl -fsSL --proto '=https' --max-time 600 -o "$work/deno.zip" \
  "https://github.com/denoland/deno/releases/download/$DENO_VERSION/deno-x86_64-unknown-linux-gnu.zip"
sum_is "$work/deno.zip" "$DENO_SHA256"
# One plain file named "deno" is all that is taken out of the archive.
fetch python3 -I -c 'import sys, zipfile
z = zipfile.ZipFile(sys.argv[1]); names = z.namelist()
assert names == ["deno"], names
open(sys.argv[2], "wb").write(z.read("deno"))' "$work/deno.zip" "$work/deno"

# The engine: exactly one commit. Git names a commit by its contents, so the name is the check.
fetch git -c core.hooksPath=/dev/null -c core.symlinks=false init -q "$work/engine"
fetch git -C "$work/engine" -c core.hooksPath=/dev/null fetch -q --depth 1 "$ENGINE_REPO" "$ENGINE_COMMIT"
[ "$(fetch git -C "$work/engine" rev-parse FETCH_HEAD)" = "$ENGINE_COMMIT" ] || { echo "WRONG VERSION of the engine." >&2; exit 3; }
fetch git -C "$work/engine" -c core.hooksPath=/dev/null -c core.symlinks=false -c advice.detachedHead=false checkout -q FETCH_HEAD -- skills/last30days/scripts LICENSE
[ -z "$(find "$work/engine/skills" "$work/engine/LICENSE" -type l -print -quit)" ] || { echo "The engine must not contain file links." >&2; exit 3; }

install -m 755 -o root -g root "$work/yt-dlp" /usr/local/bin/yt-dlp
install -m 755 -o root -g root "$work/deno" /usr/local/bin/deno
# Finish the copy before putting it in use.
install -d -m 755 -o root -g root /opt/lh/lookups
staging="$(mktemp -d /opt/lh/lookups/new.XXXXXX)"
cp -R --no-preserve=all "$work/engine/skills/last30days/scripts" "$staging/scripts"
cp --no-preserve=all "$work/engine/LICENSE" "$staging/LICENSE"
find "$staging" -name '__pycache__' -prune -exec rm -rf -- {} +
chown -R root:root "$staging"; chmod -R u=rwX,go=rX "$staging"
rm -rf -- /opt/lh/lookups/old
[ ! -e /opt/lh/lookups/last30days ] || mv -T /opt/lh/lookups/last30days /opt/lh/lookups/old
mv -T "$staging" /opt/lh/lookups/last30days
rm -rf -- /opt/lh/lookups/old

place_doors

/usr/local/bin/yt-dlp --version >/dev/null
/usr/local/bin/deno --version >/dev/null
echo "$STAMP" > /opt/lh/lookups-version
chmod 644 /opt/lh/lookups-version
echo "look-up tools installed: $STAMP"
