#!/usr/bin/env bash
set -euo pipefail

# clipboard-sync.sh - Native Wayland clipboard manager (text & binary/image) using wl-copy/wl-paste

if [[ "${BASH_SOURCE[0]}" == */* ]]; then
  _src_dir="${BASH_SOURCE[0]%/*}"
  SCRIPT_DIR="$(cd "${_src_dir:-/}" && pwd)"
else
  SCRIPT_DIR="$(pwd)"
fi
# shellcheck source=./common.sh
source "$SCRIPT_DIR/common.sh"

CMD="${1:-paste}"

if [ "$CMD" = "help" ] || [ "$CMD" = "--help" ] || [ "$CMD" = "-h" ]; then
  echo "Usage: $0 {copy [text]|paste|paste-clean|clear|types|copy-image <file> [mime]|paste-image <out> [mime]}" >&2
  exit 0
fi

check_deps wl-copy wl-paste

case "$CMD" in
  copy)
    # Redirect wl-copy stdout/stderr so its background selection daemon does not hold caller pipes open.
    if [ $# -ge 2 ]; then
      printf '%s' "$2" | wl-copy >/dev/null 2>&1
    else
      wl-copy >/dev/null 2>&1
    fi
    echo "COPIED_TO_CLIPBOARD"
    ;;

  paste)
    wl-paste
    ;;

  paste-clean)
    wl-paste --no-newline
    ;;

  clear)
    wl-copy --clear >/dev/null 2>&1
    echo "CLIPBOARD_CLEARED"
    ;;

  types)
    wl-paste --list-types
    ;;

  copy-image)
    FILE_PATH="${2:?Error: image file path required}"
    MIME_TYPE="${3:-image/png}"
    if [ ! -f "$FILE_PATH" ]; then
      echo "Error: image file does not exist: $FILE_PATH" >&2
      exit 1
    fi
    wl-copy --type "$MIME_TYPE" < "$FILE_PATH" >/dev/null 2>&1
    echo "COPIED_IMAGE: $FILE_PATH ($MIME_TYPE)"
    ;;

  paste-image)
    OUT_FILE="${2:?Error: output image path required}"
    MIME_TYPE="${3:-image/png}"
    mkdir -p "$(dirname "$OUT_FILE")"
    if ! wl-paste --type "$MIME_TYPE" > "$OUT_FILE"; then
      rm -f "$OUT_FILE"
      exit 1
    fi
    echo "PASTED_IMAGE: $OUT_FILE ($MIME_TYPE)"
    ;;

  *)
    echo "Usage: $0 {copy [text]|paste|paste-clean|clear|types|copy-image <file> [mime]|paste-image <out> [mime]}" >&2
    exit 1
    ;;
esac
