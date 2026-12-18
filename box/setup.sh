#!/bin/bash
# One-time (and repeatable) setup of the bots' Linux space. Run as root from the folder
# holding wsl.conf and boot.sh:   bash setup.sh
# It installs ordinary Ubuntu packages and Node (install-node.sh: one fixed, checked download), puts the lock-down
# files in place, and makes the group every bot user belongs to. Hermes itself is installed by install-hermes.sh.
set -euo pipefail
cd "$(dirname "$0")"
export DEBIAN_FRONTEND=noninteractive

apt-get update -q
# The second line is for making and reading documents on the bots' computers: PDFs (PyMuPDF, pypdf, reportlab, qpdf,
# poppler-utils), Word and Excel files, and pictures; pip and venv let a bot add anything else in its own home.
# All are Ubuntu's own packages (public/THIRD-PARTY.md, Components installed separately).
apt-get install -y -q --no-install-recommends \
  iptables iproute2 procps curl ca-certificates git python3 xz-utils tar psmisc \
  python3-pip python3-venv python3-fitz python3-pypdf python3-reportlab python3-pil python3-docx python3-openpyxl qpdf poppler-utils

getent group lhbots >/dev/null || groupadd --system lhbots

install -d -m 755 -o root -g root /opt/lh
install -m 644 -o root -g root wsl.conf /etc/wsl.conf
install -m 700 -o root -g root boot.sh /opt/lh/boot.sh
[ -f /opt/lh/toolbox-port ] || echo 3090 > /opt/lh/toolbox-port
chmod 644 /opt/lh/toolbox-port
# Tavi's card-number check, which each bot's engine runs before its browser and terminal calls (src/hq/engines/hermes.ts
# CARD_HOOK). Read-only to everyone; the engine lets a call through if it is missing.
install -d -m 755 -o root -g root /opt/lh/hooks
install -m 755 -o root -g root hooks/card-hold.py /opt/lh/hooks/card-hold.py

# The bots' sheet for building something he asks for (builds/SKILL.md). The engine reads it through
# skills.external_dirs, only when a build comes up; root's own, so no bot can change it.
install -d -m 755 -o root -g root /opt/lh/skills /opt/lh/skills/software /opt/lh/skills/software/builds
install -m 644 -o root -g root builds/SKILL.md /opt/lh/skills/software/builds/SKILL.md

# Node, for what a bot builds when he asks (18 December 2026): most asks are small web pages and tools, and a coding
# helper without Node wastes turns. Its own step: Node 22 (long-term support), the official build from nodejs.org at
# one fixed version, checked against its published sum before it is unpacked (install-node.sh says what and where).
# A failed download or a wrong sum leaves nothing half-installed and the rest of the setup going; the bots' sheet for
# builds tells them to check what is here and build with it.
bash install-node.sh || echo "Node was not installed this time; the bots build without it. Run the setup again later to add it." >&2

# nobody gets sudo in here
rm -f /etc/sudoers.d/* 2>/dev/null || true
if getent group sudo >/dev/null; then
  for u in $(getent group sudo | awk -F: '{print $4}' | tr ',' ' '); do gpasswd -d "$u" sudo >/dev/null || true; done
fi

echo "setup done: restart the space (wsl --terminate lh-bots) for wsl.conf and boot.sh to take effect"
