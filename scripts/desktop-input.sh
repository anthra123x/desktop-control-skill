#!/usr/bin/env bash
set -euo pipefail

# desktop-input.sh - Native Wayland window focus + keyboard/clipboard input via wtype & hypr-manager

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CMD="${1:-help}"

maybe_focus() {
  local target="${1:-}"
  if [ -n "$target" ] && [ "$target" != "-" ] && [ "$target" != "active" ]; then
    "$SCRIPT_DIR/hypr-manager.sh" focus-window "$target" >/dev/null
    sleep 0.12
  fi
}

case "$CMD" in
  type)
    TARGET="${2:?Error: target window (0x..., class, title, or '-' for current focus) required}"
    TEXT="${3:?Error: text required}"
    maybe_focus "$TARGET"
    wtype -- "$TEXT"
    echo "TYPED_OK"
    ;;

  paste)
    TARGET="${2:?Error: target window (0x..., class, title, or '-' for current focus) required}"
    TEXT="${3:?Error: text required}"
    CHORD="${4:-ctrl+v}"
    maybe_focus "$TARGET"
    printf '%s' "$TEXT" | wl-copy
    "$0" key - "$CHORD" >/dev/null
    echo "PASTED_OK"
    ;;

  key)
    TARGET="${2:?Error: target window (0x..., class, title, or '-' for current focus) required}"
    COMBO="${3:?Error: key or modifier+key combo required (e.g. Return, ctrl+l, ctrl+shift+v)}"
    maybe_focus "$TARGET"

    IFS='+' read -r -a PARTS <<< "$COMBO"
    WTYPE_ARGS=()
    MOD_RELEASE=()
    LAST_IDX=$((${#PARTS[@]} - 1))

    for idx in "${!PARTS[@]}"; do
      part="${PARTS[$idx]}"
      if [ "$idx" -lt "$LAST_IDX" ]; then
        WTYPE_ARGS+=(-M "$part")
        MOD_RELEASE+=(-m "$part")
      else
        WTYPE_ARGS+=(-k "$part")
      fi
    done

    wtype "${WTYPE_ARGS[@]}" "${MOD_RELEASE[@]}"
    echo "KEY_OK: $COMBO"
    ;;

  *)
    echo "Usage: $0 {type <target|-> <text>|paste <target|-> <text> [ctrl+v]|key <target|-> <combo>}"
    exit 1
    ;;
esac

