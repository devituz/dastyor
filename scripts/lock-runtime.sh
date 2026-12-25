#!/usr/bin/env bash
# Pins every Python package of the app's runtime, with its hashes: runtime-requirements.in -> runtime-requirements.txt.
set -euo pipefail
cd "$(dirname "$0")"
uv pip compile --quiet --universal --python-version 3.12 --generate-hashes --no-annotate \
  --custom-compile-command "scripts/lock-runtime.sh" runtime-requirements.in -o runtime-requirements.txt
echo "Pinned $(grep -c '==' runtime-requirements.txt) packages in scripts/runtime-requirements.txt"
