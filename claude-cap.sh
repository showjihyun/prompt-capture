#!/usr/bin/env bash
# claude-cap - launch `claude` with request capture turned ON for this session.
# Safe by design: auto-starts the capture proxy only when needed and only this
# launched session is routed through it; your plain `claude` is untouched, so a
# stopped proxy can never break normal usage.
#
#   claude-cap [claude args...]   # start a captured session (proxy auto-starts)
#   claude-cap status             # is the proxy running? where does it log?
#   claude-cap stop               # stop the proxy (flushes cleanly)
#
# Captures append to ./api-capture/ in the current directory. Port via
# $CAPTURE_PORT (default 8788).

set -euo pipefail
PORT="${CAPTURE_PORT:-8788}"
SKILL="$HOME/.claude/skills/capture-prompt"
MARKER="$SKILL/.run-$PORT.dir"

is_up() { (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null && exec 3>&- 2>/dev/null; }
proxy_dir() { [ -f "$MARKER" ] && cat "$MARKER" || echo ""; }

case "${1:-}" in
  stop)
    if ! is_up; then echo "no capture proxy running on $PORT"; exit 0; fi
    if command -v curl >/dev/null 2>&1 && \
       curl -fsS -m 4 -X POST "http://127.0.0.1:$PORT/__capture_control/stop" >/dev/null 2>&1; then
      echo "capture proxy stopped (flushed) on $PORT"
    else
      pkill -f "serve.mjs --port $PORT" 2>/dev/null && echo "capture proxy stopped (forced) on $PORT" \
        || echo "could not stop proxy on $PORT"
    fi
    ;;
  status)
    if is_up; then echo "ON  - capture proxy on 127.0.0.1:$PORT -> $(proxy_dir)"
    else echo "OFF - no capture proxy on $PORT"; fi
    ;;
  *)
    here="$(pwd)/api-capture"
    if ! is_up; then
      nohup node "$SKILL/serve.mjs" --port "$PORT" >/dev/null 2>&1 &
      sleep 0.9
      is_up || { echo "Failed to start capture proxy on $PORT" >&2; exit 1; }
      echo "capture ON (proxy started on $PORT) -> $here"
    else
      dir="$(proxy_dir)"
      if [ -n "$dir" ] && [ "$dir" != "$here" ]; then
        echo "capture ON (reusing proxy on $PORT)"
        echo "  WARNING: this proxy logs to $dir"
        echo "  NOT the current directory. Run 'claude-cap stop' first to log here."
      else
        echo "capture ON (reusing proxy on $PORT) -> $here"
      fi
    fi
    ANTHROPIC_BASE_URL="http://127.0.0.1:$PORT" claude "$@"
    ;;
esac
