#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
NODE_BIN=""
for candidate in "$(command -v node 2>/dev/null || true)" /usr/local/bin/node /opt/homebrew/bin/node /usr/bin/node; do
  [ -n "$candidate" ] && [ -x "$candidate" ] || continue
  ver="$("$candidate" --version 2>/dev/null || true)"
  case "$ver" in
    v*)
      maj="$(printf '%s' "$ver" | sed 's/^v\([0-9]*\).*/\1/')"
      min="$(printf '%s' "$ver" | sed 's/^v[0-9]*\.\([0-9]*\).*/\1/')"
      if [ "$maj" -gt 22 ] 2>/dev/null || { [ "$maj" -eq 22 ] 2>/dev/null && [ "$min" -ge 12 ] 2>/dev/null; }; then
        NODE_BIN="$candidate"
        break
      fi
      ;;
  esac
done

if [ -z "$NODE_BIN" ]; then
  echo "安装失败：未找到可用的 Node.js（需要 >= 22.12.0）。" >&2
  exit 1
fi

exec "$NODE_BIN" "$SCRIPT_DIR/scripts/install.mjs" "$@"
