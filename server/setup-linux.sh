#!/usr/bin/env bash
# Sets up the error report server on Ubuntu or Debian (Lubuntu, Linux Mint, Raspberry Pi OS…) and publishes it
# with Tailscale Funnel. Run it again at any time: it only does what is still missing, and installs a new
# version of error-report-server.js. From the folder with error-report-server.js and wfo-error-reports.service:
#
#   sudo bash setup-linux.sh
set -euo pipefail
cd "$(dirname "$0")"
[ "$(id -u)" -eq 0 ] || { echo "Run it with sudo: sudo bash $0"; exit 1; }
PORT=8787

step() { printf '\n== %s\n' "$1"; }
node_ok() { command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 18 ]; }

step "1/4 Node.js and curl"
missing=()
node_ok || missing+=(nodejs)
command -v curl >/dev/null || missing+=(curl)
if [ ${#missing[@]} -gt 0 ]; then
  apt-get update
  apt-get install -y "${missing[@]}"
fi
node_ok || { echo "Node.js 18 or later is needed; this system's packages give $(node -v 2>/dev/null || echo none). Install Node.js LTS from nodejs.org, then run this again."; exit 1; }
echo "Node.js $(node -v)"

step "2/4 The report server, started with the computer"
install -d -m 755 /opt/wfo-reports
install -m 644 error-report-server.js /opt/wfo-reports/error-report-server.js
install -m 644 wfo-error-reports.service /etc/systemd/system/wfo-error-reports.service
# "sudo wfo-reports" shows the newest reports ("sudo wfo-reports 50" for more).
printf '#!/bin/sh\nexec env REPORTS_DIR=/var/lib/wfo-reports node /opt/wfo-reports/error-report-server.js list "${1:-10}"\n' > /usr/local/bin/wfo-reports
chmod 755 /usr/local/bin/wfo-reports
systemctl daemon-reload
systemctl enable wfo-error-reports >/dev/null 2>&1
systemctl restart wfo-error-reports
for _ in $(seq 1 20); do curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break; sleep 0.5; done
if ! curl -fsS "http://127.0.0.1:$PORT/health"; then
  echo "The server did not start:"
  journalctl -u wfo-error-reports -n 20 --no-pager
  exit 1
fi
echo "  <- the server answers on this computer"

step "3/4 Tailscale"
command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh
if ! tailscale status >/dev/null 2>&1; then
  echo "Open the link below and sign in (Google, Microsoft or GitHub account)."
  tailscale up
fi
tailscale status | head -1

step "4/4 Tailscale Funnel (public HTTPS address)"
echo "The first time, open the link it prints and approve Funnel for your tailnet."
tailscale funnel --bg "$PORT"
tailscale funnel status
echo
echo "Done. Check https://<the address above>/health from a phone on mobile data: it should show {\"ok\":true}."
echo "The extension's report address is that address followed by /report."
