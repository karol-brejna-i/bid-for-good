#!/usr/bin/env bash
# Manage the auction app's tmux sessions.
# Usage: scripts/tmux.sh {start|stop|restart|status}
set -euo pipefail

cd "$(dirname "$0")/.."

APP_SESSION=bid-app
MAIL_SESSION=bid-app-mail

has_session() {
  tmux has-session -t "=$1" 2>/dev/null
}

start() {
  if has_session "$APP_SESSION"; then
    echo "$APP_SESSION is already running"
  else
    tmux new-session -d -s "$APP_SESSION" -c "$PWD" "npm start; echo 'server exited'; read"
    echo "started $APP_SESSION on http://127.0.0.1:${PORT:-8130}"
  fi

  if has_session "$MAIL_SESSION"; then
    echo "$MAIL_SESSION is already running"
  else
    tmux new-session -d -s "$MAIL_SESSION" -c "$PWD" \
      "mkdir -p data/mail && touch data/mail/outbox.log && tail -n 50 -f data/mail/outbox.log"
    echo "started $MAIL_SESSION"
  fi
}

stop() {
  for s in "$APP_SESSION" "$MAIL_SESSION"; do
    if has_session "$s"; then
      tmux kill-session -t "=$s"
      echo "stopped $s"
    fi
  done
}

restart() {
  stop
  start
}

status() {
  tmux ls 2>/dev/null | grep -E '^bid-app(-mail)?:' || echo "no bid-app sessions"
  curl -fsS "http://127.0.0.1:${PORT:-8130}/api/health" || echo down
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  restart) restart ;;
  status) status ;;
  *)
    echo "usage: $0 {start|stop|restart|status}" >&2
    exit 2
    ;;
esac
