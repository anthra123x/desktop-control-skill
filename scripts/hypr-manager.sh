#!/usr/bin/env bash
set -euo pipefail

# hypr-manager.sh - Deterministic window, workspace, and browser control for Hyprland 0.57 (CachyOS)

CMD="${1:-help}"

resolve_browser_bin() {
  if [ -n "${CDP_BROWSER_BIN:-}" ] && [ -x "${CDP_BROWSER_BIN}" ]; then
    echo "${CDP_BROWSER_BIN}"
    return 0
  fi
  for candidate in /usr/bin/brave "$(command -v brave || true)" "$(command -v google-chrome || true)" "$(command -v chromium || true)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done
  echo "Error: no supported Chromium/Brave binary found" >&2
  exit 1
}

resolve_addr() {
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

case "$CMD" in
  list)
    hyprctl clients -j | jq -r '.[] | "\(.address)\tWS:\(.workspace.id)\tClass:\(.class)\tTitle:\(.title | .[0:60])"'
    ;;

  list-json)
    hyprctl clients -j
    ;;

  monitors)
    hyprctl monitors -j | jq -r '.[] | "\(.name)\t\(.width)x\(.height)@\(.refreshRate | floor)Hz\tWS:\(.activeWorkspace.id)\tFocused:\(.focused)"'
    ;;

  workspaces)
    hyprctl workspaces -j | jq -r 'sort_by(.id) | .[] | "WS:\(.id)\tName:\(.name)\tMonitor:\(.monitor)\tWindows:\(.windows)"'
    ;;

  active)
    echo "=== Active Workspace ==="
    hyprctl activeworkspace -j | jq -r '"ID: \(.id) | Name: \(.name) | Monitor: \(.monitor) | Windows: \(.windows)"'
    echo "=== Active Window ==="
    hyprctl activewindow -j | jq -r '"Address: \(.address) | Class: \(.class) | Title: \(.title | .[0:70])"'
    ;;

  move)
    TARGET_WS="${2:?Error: target workspace required (e.g. 3)}"
    ADDR=$(resolve_addr "${3:?Error: target window address (0x...), class, or title required}")
    hyprctl dispatch "hl.dsp.window.move({ window = hl.get_window(\"address:$ADDR\"), workspace = $TARGET_WS })"
    ;;

  focus-window)
    ADDR=$(resolve_addr "${2:?Error: target window address (0x...), class, or title required}")
    hyprctl dispatch "hl.dsp.focus({ window = hl.get_window(\"address:$ADDR\") })"
    ;;

  focus-ws)
    TARGET_WS="${2:?Error: target workspace required}"
    hyprctl dispatch "hl.dsp.focus({ workspace = $TARGET_WS })"
    ;;

  close)
    ADDR=$(resolve_addr "${2:?Error: target window address (0x...), class, or title required}")
    hyprctl dispatch "hl.dsp.window.close({ window = hl.get_window(\"address:$ADDR\") })"
    ;;

  ensure-browser)
    PORT="${2:-9222}"
    TARGET_WS="${3:-}"
    if curl -sf "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
      echo "CDP_READY: port=$PORT"
      exit 0
    fi
    BIN=$(resolve_browser_bin)
    "$BIN" "--remote-debugging-port=${PORT}" --new-window "about:blank" >/dev/null 2>&1 &
    for _ in {1..40}; do
      if curl -sf "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
        if [ -n "$TARGET_WS" ]; then
          ADDR=$(hyprctl clients -j | jq -r '[.[] | select(.class == "brave-browser" or .class == "google-chrome" or .class == "chromium")][-1].address // ""')
          if [ -n "$ADDR" ]; then
            hyprctl dispatch "hl.dsp.window.move({ window = hl.get_window(\"address:$ADDR\"), workspace = $TARGET_WS })" >/dev/null 2>&1 || true
          fi
        fi
        echo "CDP_LAUNCHED: bin=$BIN port=$PORT"
        exit 0
      fi
      sleep 0.25
    done
    echo "Error: browser CDP on port $PORT did not respond in 10s" >&2
    exit 1
    ;;

  isolate)
    URL="${2:?Error: URL required}"
    TARGET_WS="${3:?Error: target workspace required}"
    BIN=$(resolve_browser_bin)

    BEFORE=$(hyprctl clients -j | jq -r '.[].address')

    "$BIN" --new-window "$URL" >/dev/null 2>&1 &

    NEW_ADDR=""
    for _ in {1..25}; do
      sleep 0.2
      AFTER=$(hyprctl clients -j | jq -r '.[].address')
      DIFF=$(comm -13 <(echo "$BEFORE" | sort) <(echo "$AFTER" | sort))
      if [ -n "$DIFF" ]; then
        NEW_ADDR=$(echo "$DIFF" | head -n 1)
        break
      fi
    done

    if [ -n "$NEW_ADDR" ]; then
      hyprctl dispatch "hl.dsp.window.move({ window = hl.get_window(\"address:$NEW_ADDR\"), workspace = $TARGET_WS })" >/dev/null 2>&1
      echo "ISOLATED_OK: address=$NEW_ADDR workspace=$TARGET_WS"
    else
      echo "ISOLATED_FALLBACK: opened in active browser session"
    fi
    ;;

  *)
    echo "Usage: $0 {list|list-json|monitors|workspaces|active|move <ws> <target>|focus-window <target>|focus-ws <ws>|close <target>|ensure-browser [port] [ws]|isolate <url> <ws>}"
    exit 1
    ;;
esac
