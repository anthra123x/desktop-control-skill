#!/usr/bin/env bash
set -euo pipefail

# desktop-vision.sh - Multi-monitor and window capture tool for Wayland / Hyprland using grim & hyprctl

CMD="${1:-help}"

resolve_window_geom() {
  local target="${1:-}"
  if [ -z "$target" ]; then
    hyprctl activewindow -j | jq -r '"\(.at[0]),\(.at[1]) \(.size[0])x\(.size[1])"'
    return 0
  fi

  local addr="$target"
  if [[ "$addr" =~ ^[0-9a-fA-F]{8,}$ ]]; then
    addr="0x$addr"
  fi

  if [[ "$addr" =~ ^0x[0-9a-fA-F]+$ ]]; then
    hyprctl clients -j | jq -r --arg a "$addr" '.[] | select(.address == $a) | "\(.at[0]),\(.at[1]) \(.size[0])x\(.size[1])"'
    return 0
  fi

  hyprctl clients -j | jq -r --arg q "$target" '
    ($q | ascii_downcase) as $ql |
    ([.[] | select((.class | ascii_downcase | contains($ql)) or (.title | ascii_downcase | contains($ql)))][0]) // empty |
    "\(.at[0]),\(.at[1]) \(.size[0])x\(.size[1])"
  '
}

case "$CMD" in
  screen)
    OUT_FILE="${2:?Error: output PNG path required}"
    mkdir -p "$(dirname "$OUT_FILE")"
    grim "$OUT_FILE"
    echo "CAPTURED_SCREEN: $OUT_FILE"
    ;;

  focused)
    OUT_FILE="${2:?Error: output PNG path required}"
    mkdir -p "$(dirname "$OUT_FILE")"
    MON=$(hyprctl monitors -j | jq -r '.[] | select(.focused == true) | .name' | head -n 1)
    if [ -z "$MON" ] || [ "$MON" == "null" ]; then
      MON=$(hyprctl monitors -j | jq -r '.[0].name')
    fi
    grim -o "$MON" "$OUT_FILE"
    echo "CAPTURED_FOCUSED_MONITOR: $OUT_FILE (monitor: $MON)"
    ;;

  monitor)
    OUT_FILE="${2:?Error: output PNG path required}"
    MON="${3:?Error: monitor name required (e.g. eDP-1 or HDMI-A-1)}"
    mkdir -p "$(dirname "$OUT_FILE")"
    grim -o "$MON" "$OUT_FILE"
    echo "CAPTURED_MONITOR: $OUT_FILE (monitor: $MON)"
    ;;

  window)
    OUT_FILE="${2:?Error: output PNG path required}"
    TARGET="${3:-}"
    mkdir -p "$(dirname "$OUT_FILE")"
    GEOM=$(resolve_window_geom "$TARGET")

    if [ -z "$GEOM" ] || [ "$GEOM" == "null" ]; then
      echo "Error: window geometry not found for '$TARGET'" >&2
      exit 1
    fi

    grim -g "$GEOM" "$OUT_FILE"
    echo "CAPTURED_WINDOW: $OUT_FILE (geometry: $GEOM)"
    ;;

  info)
    hyprctl monitors -j | jq -r '.[] | "Monitor: \(.name) | Resolution: \(.width)x\(.height)@\(.refreshRate | floor)Hz | Scale: \(.scale) | Active WS: \(.activeWorkspace.id) | Focused: \(.focused)"'
    ;;

  *)
    echo "Usage: $0 {screen <out.png>|focused <out.png>|monitor <out.png> <name>|window <out.png> [addr/class/title]|info}"
    exit 1
    ;;
esac
