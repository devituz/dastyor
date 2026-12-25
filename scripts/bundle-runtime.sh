#!/usr/bin/env bash
# Builds build/runtime: a portable CPython 3.12 with Dastyor's engine (engine/, and in it "Dastyor Helper.app") and the
# packages of runtime-requirements.txt. build-app.sh puts it into the app, so the installed app needs nothing else.
# Usage: scripts/bundle-runtime.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$ROOT/build"
RUNTIME="$BUILD/runtime"
[ "$(uname)" = "Darwin" ] || { echo "Dastyor runs on macOS only." >&2; exit 1; }
command -v uv >/dev/null || { echo "uv is needed: https://docs.astral.sh/uv/" >&2; exit 1; }
command -v cargo >/dev/null || { echo "Rust is needed: https://rustup.rs" >&2; exit 1; }

echo "Building the engine (Swift helper, Rust reader)."
rm -rf "$BUILD/wheels" "$BUILD/engine-venv"
uv venv -q --python 3.12 "$BUILD/engine-venv"
uv pip install -q --python "$BUILD/engine-venv" --group "$ROOT/engine/pyproject.toml:build"
(cd "$ROOT/engine" && "$BUILD/engine-venv/bin/python" -m build --wheel --no-isolation --outdir "$BUILD/wheels")
wheel="$(ls "$BUILD"/wheels/*.whl)"

echo "Installing it into a portable Python."
uv python install -q 3.12
python="$(uv python find --managed-python 3.12)"
python_home="$(cd "$(dirname "$python")/.." && pwd -P)"
rm -rf "$RUNTIME"
cp -Rp "$python_home" "$RUNTIME"
# Only what the list names, each file checked against its hash; then the engine, which may bring nothing of its own.
uv pip install -q --python "$RUNTIME/bin/python3" --break-system-packages --require-hashes --no-deps \
  -r "$ROOT/scripts/runtime-requirements.txt"
uv pip install -q --python "$RUNTIME/bin/python3" --break-system-packages --no-deps "$wheel"
uv pip check -q --python "$RUNTIME/bin/python3"

"$RUNTIME/bin/python3" -B -s "$ROOT/scripts/prune_runtime.py" "$RUNTIME"
# Hash-checked bytecode stays valid after copies reset file times, so Python never rewrites it in the app.
"$RUNTIME/bin/python3" -m compileall -q -f -j 0 -s "$RUNTIME" -p / --invalidation-mode unchecked-hash "$RUNTIME/lib"
PYTHONPATH="$ROOT/bridge" "$RUNTIME/bin/python3" -B -s "$ROOT/scripts/check_runtime.py"
echo "Runtime: $RUNTIME ($(du -sh "$RUNTIME" | cut -f1))"
