#!/bin/bash
# Double-click this file (macOS) to set up and open your office.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install the LTS version from https://nodejs.org, then double-click Start.command again."
  read -r -p "Press Enter to close…"
  exit 1
fi
node scripts/setup.mjs --start
