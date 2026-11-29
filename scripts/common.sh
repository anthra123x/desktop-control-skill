#!/usr/bin/env bash
# Shared dependency validation and Hyprland window/dispatcher helpers.

check_deps() {
  local missing=()
  local cmd
  for cmd in "$@"; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      missing+=("$cmd")
    fi
  done
  if [ ${#missing[@]} -gt 0 ]; then
    echo "Error: missing required tools: ${missing[*]}" >&2
    exit 1
  fi
}

resolve_window_addr() {
  local target="${1:?Error: window address (0x...), class, or title query required}"
  if [[ "$target" =~ ^0x[0-9a-fA-F]+$ ]]; then
    echo "$target"
    return 0
  fi
  if [[ "$target" =~ ^[0-9a-fA-F]{8,}$ ]]; then
    echo "0x$target"
    return 0
  fi

  local addr
  addr=$(hyprctl clients -j | jq -r --arg q "$target" '
    ($q | ascii_downcase) as $ql |
    (
      [.[] | select((.class | ascii_downcase) == $ql or (.title | ascii_downcase) == $ql)][0].address
    ) // (
      [.[] | select((.class | ascii_downcase | contains($ql)) or (.title | ascii_downcase | contains($ql)))][0].address
    ) // ""
  ')
  if [ -z "$addr" ] || [ "$addr" == "null" ]; then
    echo "Error: target window matching '$target' not found" >&2
    exit 1
  fi
  echo "$addr"
}

hypr_is_lua_dsp() {
  local version maj min
  version=$(hyprctl version -j 2>/dev/null | jq -r '.version // ""' || true)
  if [[ "$version" =~ ^v?([0-9]+)\.([0-9]+) ]]; then
    maj="${BASH_REMATCH[1]}"
    min="${BASH_REMATCH[2]}"
    if [ "$maj" -gt 0 ] || { [ "$maj" -eq 0 ] && [ "$min" -ge 57 ]; }; then
      return 0
    fi
  fi
  return 1
}

hypr_dispatch_action() {
  local action="${1:?action required}"
  local arg1="${2:-}"
  local arg2="${3:-}"

  if hypr_is_lua_dsp; then
    case "$action" in
      move)
        hyprctl dispatch "hl.dsp.window.move({ window = hl.get_window(\"address:$arg1\"), workspace = $arg2 })"
        ;;
      focus-window)
        hyprctl dispatch "hl.dsp.focus({ window = hl.get_window(\"address:$arg1\") })"
        ;;
      focus-ws)
        hyprctl dispatch "hl.dsp.focus({ workspace = $arg1 })"
        ;;
      close)
        hyprctl dispatch "hl.dsp.window.close({ window = hl.get_window(\"address:$arg1\") })"
        ;;
      *)
        echo "Error: unknown hypr action '$action'" >&2
        return 1
        ;;
    esac
  else
    case "$action" in
      move)
        hyprctl dispatch movetoworkspacesilent "$arg2,address:$arg1"
        ;;
      focus-window)
        hyprctl dispatch focuswindow "address:$arg1"
        ;;
      focus-ws)
        hyprctl dispatch workspace "$arg1"
        ;;
      close)
        hyprctl dispatch closewindow "address:$arg1"
        ;;
      *)
        echo "Error: unknown hypr action '$action'" >&2
        return 1
        ;;
    esac
  fi
}

