#!/usr/bin/env bash
# Builds Dastyor.app with everything it needs inside.
# Usage: scripts/build-app.sh [--install] [--dmg]
#   --install  also copies the app to /Applications, replacing an older copy
#   --dmg      also makes a drag-to-Applications disk image
# Signing: DASTYOR_SIGN_IDENTITY names a certificate in the keychain; without one the app is ad-hoc signed, and macOS
# asks for its permissions again after each new build. The build never downloads anything it does not check by hash.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
install=0 dmg=0
for arg in "$@"; do
  case "$arg" in
    --install) install=1 ;;
    --dmg) dmg=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done
need() { echo "Building Dastyor needs $1." >&2; exit 1; }
[ "$(uname)" = "Darwin" ] || need "a Mac"
command -v cargo >/dev/null || need "Rust (https://rustup.rs)"
command -v npm >/dev/null || need "Node.js (https://nodejs.org)"
xcrun --find swift >/dev/null 2>&1 || need "the Command Line Tools (xcode-select --install)"
[ -d node_modules ] || npm ci

"$ROOT/scripts/bundle-runtime.sh"
python="$ROOT/build/runtime/bin/python3"
site="lib/python3.12/site-packages"
"$python" -B -s scripts/third_party_licenses.py --out build/THIRD_PARTY_LICENSES.txt \
  --standard-texts scripts/license-texts --overrides scripts/license-overrides.json \
  --cargo-manifest src-tauri/Cargo.toml --rust-target "$(rustc -vV | sed -n 's/^host: //p')" --node-root . \
  --python-site "build/runtime/$site" --python-site-label "bridge/runtime/$site"
# The program's messages name source files by a short path, not by this Mac's folders.
export RUSTFLAGS="--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=cargo --remap-path-prefix=$(rustc --print sysroot)=rust --remap-path-prefix=$ROOT=dastyor"
npx tauri build --bundles app --config src-tauri/tauri.licenses.conf.json

app="src-tauri/target/release/bundle/macos/Dastyor.app"
runtime="$app/Contents/Resources/bridge/runtime"
rm -rf "$runtime"
ditto build/runtime "$runtime"
PYTHONPATH="$app/Contents/Resources/bridge" "$runtime/bin/python3" -B -s scripts/check_runtime.py

# Inside out: the app's signature covers the helper and the engine's list of its files.
identity="${DASTYOR_SIGN_IDENTITY:--}"
resources="$runtime/$site/computer_use/_resources"
helper="$resources/os_adapter/macos/.build/Dastyor Helper.app"
codesign --force --sign "$identity" --identifier uz.delgo.dastyor.helper "$helper"
"$runtime/bin/python3" -B -s scripts/helper_hashes.py "$resources"
codesign --force --sign "$identity" --identifier uz.delgo.dastyor "$app"
codesign --verify --strict "$helper"
codesign --verify --strict "$app"
echo "App: $ROOT/$app ($(du -sh "$app" | cut -f1))"

if [ "$dmg" = 1 ]; then
  image="build/Dastyor_$(node -p "require('./src-tauri/tauri.conf.json').version")_$(uname -m).dmg"
  stage="$(mktemp -d)"
  trap 'rm -rf "$stage"' EXIT
  ditto "$app" "$stage/Dastyor.app"
  ln -s /Applications "$stage/Applications"
  rm -f "$image"
  hdiutil create -quiet -volname Dastyor -srcfolder "$stage" -format ULMO "$image"
  echo "Disk image: $ROOT/$image"
fi
if [ "$install" = 1 ]; then
  if pgrep -xq dastyor; then echo "Dastyor is running: quit it, then run this again." >&2; exit 1; fi
  rm -rf /Applications/Dastyor.app
  ditto "$app" /Applications/Dastyor.app
  echo "Installed: /Applications/Dastyor.app"
fi
