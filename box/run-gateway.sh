#!/bin/bash
set -euo pipefail
export HERMES_HOME=/srv/lh/team
export HERMES_GATEWAY_LOCK_DIR=/srv/lh/team/locks
# Nothing fetched or installed by the engine itself: no default plugins, no live plugin list, no library for a missing
# feature (pm/install.py lazy_installs_allowed reads this before any settings file).
export HERMES_DISABLE_LAZY_INSTALLS=1
mkdir -p "$HERMES_GATEWAY_LOCK_DIR"
cd /srv/lh/team
exec /opt/hermes/.local/bin/hermes gateway run --no-supervise
