#!/usr/bin/env bash
set -euo pipefail

# desktop-vision.sh - Multi-monitor and window capture tool for Wayland / Hyprland using grim & hyprctl

if [[ "${BASH_SOURCE[0]}" == */* ]]; then
  _src_dir="${BASH_SOURCE[0]%/*}"
  SCRIPT_DIR="$(cd "${_src_dir:-/}" && pwd)"
else
  SCRIPT_DIR="$(pwd)"
fi
# shellcheck source=./common.sh
source "$SCRIPT_DIR/common.sh"

usage() {
  echo "Usage: $0 {screen|focused|monitor|window|info} [args...] [--scale <f>] [--format <png|jpeg|ppm>] [--quality <0-100>] [--compression <0-9>] [--cursor]" >&2
}

CMD="${1:-help}"
if [ "$CMD" = "help" ] || [ "$CMD" = "--help" ] || [ "$CMD" = "-h" ]; then
  usage
  exit 0
fi
shift || true

SCALE="${GRIM_SCALE:-}"
FORMAT=""
QUALITY=""
COMPRESSION="${GRIM_PNG_LEVEL:-}"
INCLUDE_CURSOR=0
POSITIONAL=()

while [ $# -gt 0 ]; do
  case "$1" in
    --scale)
      SCALE="${2:?Error: --scale requires a factor (e.g. 0.5 or 1)}"
      shift 2
      ;;
    --format)
      FORMAT="${2:?Error: --format requires png, jpeg, or ppm}"
      shift 2
      ;;
    --quality)
      QUALITY="${2:?Error: --quality requires 0-100 (JPEG only)}"
      shift 2
      ;;
    --compression)
      COMPRESSION="${2:?Error: --compression requires 0-9 (PNG only)}"
      shift 2
      ;;
    --cursor)
      INCLUDE_CURSOR=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    --)
      shift
      POSITIONAL+=("$@")
      break
      ;;
    -*)
      echo "Error: unknown option '$1'" >&2
      usage
      exit 1
      ;;
    *)
      POSITIONAL+=("$1")
      shift
      ;;
  esac
done

run_grim() {
  local out_file="$1"
  shift
  local fmt="$FORMAT"
  if [ -z "$fmt" ]; then
    case "${out_file,,}" in
      *.jpg|*.jpeg) fmt="jpeg" ;;
      *.ppm) fmt="ppm" ;;
      *) fmt="png" ;;
    esac
  fi

  local grim_args=(-t "$fmt")
  if [ -n "$SCALE" ]; then
    grim_args+=(-s "$SCALE")
  fi
  if [ "$INCLUDE_CURSOR" -eq 1 ]; then
    grim_args+=(-c)
  fi
  if [ -n "$QUALITY" ]; then
    if [ "$fmt" != "jpeg" ]; then
      echo "Error: --quality applies only to JPEG output; use --compression (0-9) for PNG" >&2
      exit 1
    fi
    grim_args+=(-q "$QUALITY")
  fi
  if [ -n "$COMPRESSION" ]; then
    if [ "$fmt" != "png" ]; then
      echo "Error: --compression applies only to PNG output" >&2
      exit 1
    fi
    grim_args+=(-l "$COMPRESSION")
  fi

  mkdir -p "$(dirname "$out_file")"
  grim "$@" "${grim_args[@]}" "$out_file"
}

resolve_window_geom() {
  local target="${1:-}"
  if [ -z "$target" ]; then
    hyprctl activewindow -j | jq -r '"\(.at[0]),\(.at[1]) \(.size[0])x\(.size[1])"'
    return 0
  fi

  local addr
  addr=$(resolve_window_addr "$target")
  hyprctl clients -j | jq -r --arg a "$addr" '.[] | select(.address == $a) | "\(.at[0]),\(.at[1]) \(.size[0])x\(.size[1])"'
}

case "$CMD" in
  screen)
    check_deps grim
    OUT_FILE="${POSITIONAL[0]:?Error: output image path required}"
    run_grim "$OUT_FILE"
    echo "CAPTURED_SCREEN: $OUT_FILE"
    ;;

  focused)
    check_deps grim hyprctl jq
    OUT_FILE="${POSITIONAL[0]:?Error: output image path required}"
    MON=$(hyprctl monitors -j | jq -r '.[] | select(.focused == true) | .name' | head -n 1)
    if [ -z "$MON" ] || [ "$MON" == "null" ]; then
      MON=$(hyprctl monitors -j | jq -r '.[0].name')
    fi
    run_grim "$OUT_FILE" -o "$MON"
    echo "CAPTURED_FOCUSED_MONITOR: $OUT_FILE (monitor: $MON)"
    ;;

  monitor)
    check_deps grim
    OUT_FILE="${POSITIONAL[0]:?Error: output image path required}"
    MON="${POSITIONAL[1]:?Error: monitor name required (e.g. eDP-1 or HDMI-A-1)}"
    run_grim "$OUT_FILE" -o "$MON"
    echo "CAPTURED_MONITOR: $OUT_FILE (monitor: $MON)"
    ;;

  window)
    check_deps grim hyprctl jq
    OUT_FILE="${POSITIONAL[0]:?Error: output image path required}"
    TARGET="${POSITIONAL[1]:-}"
    GEOM=$(resolve_window_geom "$TARGET")

    if [ -z "$GEOM" ] || [ "$GEOM" == "null" ]; then
      echo "Error: window geometry not found for '$TARGET'" >&2
      exit 1
    fi

    run_grim "$OUT_FILE" -g "$GEOM"
    echo "CAPTURED_WINDOW: $OUT_FILE (geometry: $GEOM)"
    ;;

  info)
    check_deps hyprctl jq
    hyprctl monitors -j | jq -r '.[] | "Monitor: \(.name) | Resolution: \(.width)x\(.height)@\(.refreshRate | floor)Hz | Scale: \(.scale) | Active WS: \(.activeWorkspace.id) | Focused: \(.focused)"'
    ;;

  *)
    usage
    exit 1
    ;;
esac
