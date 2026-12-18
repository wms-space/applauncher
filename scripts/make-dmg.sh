#!/usr/bin/env bash
#
# Build a macOS .dmg from an existing .app bundle on Linux.
#
# This is a *repackaging* step: the .app itself must have been built on macOS
# (Tauri cannot compile a macOS binary on Linux). It is useful when you want to
# replace the web payload, icon or other files inside the bundle and recreate
# the DMG without a Mac.
#
# Requires:
#   - mkfs.hfsplus                      (Debian/Ubuntu: hfsprogs)
#   - hfsplus and dmg                   (mozilla/libdmg-hfsplus)
#
# See README.md for the one-time tool setup.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/make-dmg.sh <App.app> [options]

Options:
  -o, --out <file.dmg>    Output path (default: next to the .app)
  -n, --volume <name>    HFS+ volume name (default: app name)
  -h, --help             Show this help

Environment:
  MKFS_HFSPLUS   Override the mkfs.hfsplus binary
  HFSPLUS        Override the hfsplus binary
  DMG_TOOL       Override the dmg binary
EOF
}

APP=""
OUT=""
VOLUME=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -o | --out)
      OUT="${2:-}"
      shift 2
      ;;
    -n | --volume)
      VOLUME="${2:-}"
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    -*)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -n "$APP" ]]; then
        echo "error: unexpected argument: $1" >&2
        exit 1
      fi
      APP="$1"
      shift
      ;;
  esac
done

if [[ -z "$APP" ]]; then
  usage >&2
  exit 1
fi

if [[ ! -d "$APP" || "${APP##*.}" != "app" ]]; then
  echo "error: expected a .app bundle, got: $APP" >&2
  exit 1
fi

APP_BASENAME="$(basename "$APP")"
APP_NAME="${APP_BASENAME%.app}"
OUT="${OUT:-${APP%.app}.dmg}"
VOLUME="${VOLUME:-$APP_NAME}"

if [[ -f "$OUT" ]]; then
  echo "Replacing $OUT"
  rm -f "$OUT"
fi
mkdir -p "$(dirname "$OUT")"

find_tool() {
  local name="$1"
  if command -v "$name" >/dev/null 2>&1; then
    command -v "$name"
    return
  fi
  local dir
  for dir in /sbin /usr/sbin /usr/local/sbin /usr/bin /usr/local/bin; do
    if [[ -x "$dir/$name" ]]; then
      echo "$dir/$name"
      return
    fi
  done
}

MKFS_BIN="${MKFS_HFSPLUS:-$(find_tool mkfs.hfsplus)}"
HFSPLUS_BIN="${HFSPLUS:-$(find_tool hfsplus)}"
DMG_BIN="${DMG_TOOL:-$(find_tool dmg)}"

MISSING=()
[[ -z "$MKFS_BIN" ]] && MISSING+=("mkfs.hfsplus")
[[ -z "$HFSPLUS_BIN" ]] && MISSING+=("hfsplus")
[[ -z "$DMG_BIN" ]] && MISSING+=("dmg")

if [[ ${#MISSING[@]} -gt 0 ]]; then
  cat >&2 <<EOF
error: missing tools: ${MISSING[*]}

Debian/Ubuntu setup:
  sudo apt install hfsprogs cmake g++ zlib1g-dev
  git clone https://github.com/mozilla/libdmg-hfsplus
  cd libdmg-hfsplus
  cmake . && make && sudo make install

You can also point the script at local builds:
  MKFS_HFSPLUS=/path/to/mkfs.hfsplus \\
  HFSPLUS=/path/to/hfsplus \\
  DMG_TOOL=/path/to/dmg \\
  scripts/make-dmg.sh App.app
EOF
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/applauncher-dmg.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

HFS_ROOT="$WORK_DIR/root"
IMAGE="$WORK_DIR/image.img"
mkdir -p "$HFS_ROOT"

# Preserve permissions, symlinks and the executable bit of the bundle.
cp -a "$APP" "$HFS_ROOT/$APP_BASENAME"
ln -s /Applications "$HFS_ROOT/Applications"

USED_KB="$(du -sk "$HFS_ROOT" | awk '{print $1}')"
# 64 MiB covers HFS+ metadata and fragmentation for typical bundles.
SIZE_MB=$(( USED_KB / 1024 + 64 ))

echo "Creating ${SIZE_MB} MiB HFS+ image..."
dd if=/dev/zero of="$IMAGE" bs=1M count="$SIZE_MB" status=none
"$MKFS_BIN" -v "$VOLUME" "$IMAGE" >/dev/null

echo "Adding $APP_BASENAME to the image..."
"$HFSPLUS_BIN" "$IMAGE" addall "$HFS_ROOT" -s clone_link -m yes

echo "Compressing to $OUT..."
"$DMG_BIN" build "$IMAGE" "$OUT"

echo "Created $OUT ($(du -h "$OUT" | awk '{print $1}'))"
