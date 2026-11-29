#!/usr/bin/env bash
set -euo pipefail

# desktop-input.sh - Native Wayland window focus + keyboard/scroll/clipboard input via wtype & hypr-manager

if [[ "${BASH_SOURCE[0]}" == */* ]]; then
  _src_dir="${BASH_SOURCE[0]%/*}"
  SCRIPT_DIR="$(cd "${_src_dir:-/}" && pwd)"
else
  SCRIPT_DIR="$(pwd)"
fi
# shellcheck source=./common.sh
source "$SCRIPT_DIR/common.sh"

CMD="${1:-help}"

if [ "$CMD" = "help" ] || [ "$CMD" = "--help" ] || [ "$CMD" = "-h" ]; then
  echo "Usage: $0 {type <target|-> <text>|paste <target|-> <text> [shift+Insert]|key <target|-> <combo>|scroll <target|-> <down|up|left|right|page-down|page-up|home|end> [steps] [delay_ms]}" >&2
  exit 0
fi

check_deps wtype hyprctl jq

sleep_ms() {
  local ms="${1:-50}"
  if ! [[ "$ms" =~ ^[0-9]+$ ]]; then
    ms=50
  fi
  if [ "$ms" -gt 0 ]; then
    sleep "$(printf '%d.%03d' $((ms / 1000)) $((ms % 1000)))"
  fi
}

maybe_focus() {
  local target="${1:-}"
  if [ -n "$target" ] && [ "$target" != "-" ] && [ "$target" != "active" ]; then
    local addr active_addr
    addr=$(resolve_window_addr "$target")
    "$SCRIPT_DIR/hypr-manager.sh" focus-window "$addr" >/dev/null

    # Wait for Hyprland activewindow to reflect target address (up to ~500ms) instead of fixed blind sleep.
    for _ in {1..20}; do
      active_addr=$(hyprctl activewindow -j 2>/dev/null | jq -r '.address // ""' || true)
      if [ "$active_addr" = "$addr" ]; then
        break
      fi
      sleep 0.025
    done
    sleep_ms "${FOCUS_DELAY_MS:-50}"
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
    check_deps wl-copy
    TARGET="${2:?Error: target window (0x..., class, title, or '-' for current focus) required}"
    TEXT="${3:?Error: text required}"
    # Shift+Insert avoids wtype -M ctrl modifier drop under Hyprland/Chromium Wayland Ozone.
    CHORD="${4:-shift+Insert}"
    maybe_focus "$TARGET"
    printf '%s' "$TEXT" | wl-copy >/dev/null 2>&1
    # Allow Wayland compositor selection ownership to propagate before dispatching paste chord.
    sleep 0.08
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

  scroll)
    TARGET="${2:?Error: target window (0x..., class, title, or '-' for current focus) required}"
    DIR="${3:?Error: direction required (down|up|left|right|page-down|page-up|home|end)}"
    STEPS="${4:-3}"
    STEP_DELAY_MS="${5:-25}"

    if ! [[ "$STEPS" =~ ^[1-9][0-9]*$ ]]; then
      echo "Error: steps must be a positive integer (got '$STEPS')" >&2
      exit 1
    fi
    if ! [[ "$STEP_DELAY_MS" =~ ^[0-9]+$ ]]; then
      echo "Error: delay_ms must be a non-negative integer (got '$STEP_DELAY_MS')" >&2
      exit 1
    fi

    case "${DIR,,}" in
      down) KEYSYM="Down" ;;
      up) KEYSYM="Up" ;;
      left) KEYSYM="Left" ;;
      right) KEYSYM="Right" ;;
      page-down|pagedown|pgdn) KEYSYM="Page_Down" ;;
      page-up|pageup|pgup) KEYSYM="Page_Up" ;;
      home) KEYSYM="Home" ;;
      end) KEYSYM="End" ;;
      *)
        echo "Error: unsupported scroll direction '$DIR' (expected down|up|left|right|page-down|page-up|home|end)" >&2
        exit 1
        ;;
    esac

    maybe_focus "$TARGET"
    WTYPE_ARGS=()
    for ((i = 0; i < STEPS; i++)); do
      if [ "$i" -gt 0 ] && [ "$STEP_DELAY_MS" -gt 0 ]; then
        WTYPE_ARGS+=(-s "$STEP_DELAY_MS")
      fi
      WTYPE_ARGS+=(-k "$KEYSYM")
    done

    wtype "${WTYPE_ARGS[@]}"
    echo "SCROLL_OK: direction=$DIR key=$KEYSYM steps=$STEPS"
    ;;

  *)
    echo "Usage: $0 {type <target|-> <text>|paste <target|-> <text> [shift+Insert]|key <target|-> <combo>|scroll <target|-> <down|up|left|right|page-down|page-up|home|end> [steps] [delay_ms]}" >&2
    exit 1
    ;;
esac
