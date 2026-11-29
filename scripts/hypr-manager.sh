#!/usr/bin/env bash
set -euo pipefail

# hypr-manager.sh - Deterministic window, workspace, and browser control for Hyprland (0.57+ Lua & legacy fallback)

if [[ "${BASH_SOURCE[0]}" == */* ]]; then
  _src_dir="${BASH_SOURCE[0]%/*}"
  SCRIPT_DIR="$(cd "${_src_dir:-/}" && pwd)"
else
  SCRIPT_DIR="$(pwd)"
fi
# shellcheck source=./common.sh
source "$SCRIPT_DIR/common.sh"

CMD="${1:-help}"

if [ "$CMD" != "help" ] && [ "$CMD" != "--help" ] && [ "$CMD" != "-h" ]; then
  check_deps hyprctl jq
fi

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
    ADDR=$(resolve_window_addr "${3:?Error: target window address (0x...), class, or title required}")
    hypr_dispatch_action move "$ADDR" "$TARGET_WS"
    ;;

  focus-window)
    ADDR=$(resolve_window_addr "${2:?Error: target window address (0x...), class, or title required}")
    hypr_dispatch_action focus-window "$ADDR"
    ;;

  focus-ws)
    TARGET_WS="${2:?Error: target workspace required}"
    hypr_dispatch_action focus-ws "$TARGET_WS"
    ;;

  close)
    ADDR=$(resolve_window_addr "${2:?Error: target window address (0x...), class, or title required}")
    hypr_dispatch_action close "$ADDR"
    ;;

  ensure-browser)
    check_deps curl
    PORT="${2:-9222}"
    TARGET_WS="${3:-}"
    if curl -sf "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
      echo "CDP_READY: port=$PORT"
      exit 0
    fi
    BIN=$(resolve_browser_bin)
    "$BIN" "--remote-debugging-port=${PORT}" --new-window "about:blank" </dev/null >/dev/null 2>&1 &
    for _ in {1..40}; do
      if curl -sf "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
        if [ -n "$TARGET_WS" ]; then
          ADDR=$(hyprctl clients -j | jq -r '[.[] | select(.class == "brave-browser" or .class == "google-chrome" or .class == "chromium")][-1].address // ""')
          if [ -n "$ADDR" ]; then
            hypr_dispatch_action move "$ADDR" "$TARGET_WS" >/dev/null 2>&1 || true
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
    check_deps comm
    URL="${2:?Error: URL required}"
    TARGET_WS="${3:?Error: target workspace required}"
    BIN=$(resolve_browser_bin)

    BEFORE=$(hyprctl clients -j | jq -r '.[].address')

    "$BIN" --new-window "$URL" </dev/null >/dev/null 2>&1 &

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
      hypr_dispatch_action move "$NEW_ADDR" "$TARGET_WS" >/dev/null 2>&1
      echo "ISOLATED_OK: address=$NEW_ADDR workspace=$TARGET_WS"
    else
      echo "ISOLATED_FALLBACK: opened in active browser session"
    fi
    ;;

  *)
    echo "Usage: $0 {list|list-json|monitors|workspaces|active|move <ws> <target>|focus-window <target>|focus-ws <ws>|close <target>|ensure-browser [port] [ws]|isolate <url> <ws>}" >&2
    exit $([ "$CMD" = "help" ] || [ "$CMD" = "--help" ] || [ "$CMD" = "-h" ] && echo 0 || echo 1)
    ;;
esac
