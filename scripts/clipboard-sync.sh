#!/usr/bin/env bash
set -euo pipefail

# clipboard-sync.sh - Native Wayland clipboard manager using wl-copy/wl-paste

CMD="${1:-paste}"

case "$CMD" in
  copy)
    if [ $# -ge 2 ]; then
      printf '%s' "$2" | wl-copy
    else
      wl-copy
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
    wl-copy --clear
    echo "CLIPBOARD_CLEARED"
    ;;

  *)
    echo "Usage: $0 {copy [text]|paste|paste-clean|clear}"
    exit 1
    ;;
esac
