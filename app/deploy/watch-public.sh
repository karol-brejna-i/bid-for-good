#!/usr/bin/env bash
# Dead-man's switch probe for the public auction URL (runs on a monitoring host).
# Pings Healthchecks.io: success -> /auction-public, failure -> /auction-public/fail.
# Silent on success so cron mail stays quiet.
#
# Example install (on the monitoring host):
#   sudo install -m 755 watch-public.sh /usr/local/bin/auction-watch-public.sh
#   sudoedit /etc/auction-watch.env  # Set HC_PING_KEY and WATCH_URL.
#   sudo chmod 600 /etc/auction-watch.env
#   echo '* * * * * root /usr/bin/flock -n /run/auction-watch.lock /usr/local/bin/auction-watch-public.sh' | sudo tee /etc/cron.d/auction-watch
# Test: auction-watch-public.sh --self-test   (sends /fail, waits 60 s, sends success)
#
# Env: WATCH_ENV_FILE (default /etc/auction-watch.env), WATCH_URL, HC_BASE.
# The ping key never appears on a command line: curl reads url/data from a config on stdin.
set -u
ENV_FILE=${WATCH_ENV_FILE:-/etc/auction-watch.env}
HC_BASE=${HC_BASE:-https://hc-ping.com}
SLUG=auction-public

if [ ! -r "$ENV_FILE" ]; then echo "watch-public: cannot read $ENV_FILE" >&2; exit 1; fi
# shellcheck disable=SC1090
. "$ENV_FILE"
if [ -z "${HC_PING_KEY:-}" ]; then echo "watch-public: HC_PING_KEY is not set in $ENV_FILE" >&2; exit 1; fi
if [ -z "${WATCH_URL:-}" ]; then echo "watch-public: WATCH_URL is not set" >&2; exit 1; fi

# ping <suffix> [body]
ping_hc() {
  local suffix=$1 body=${2:-}
  body=${body//\\/\\\\}
  body=${body//\"/\\\"}
  body=${body//$'\n'/ }
  body=${body//$'\r'/ }
  curl -fsS -m 10 --retry 3 -o /dev/null -K - >/dev/null 2>&1 <<CFG
url = "$HC_BASE/$HC_PING_KEY/$SLUG$suffix"
data-raw = "$body"
CFG
}

if [ "${1:-}" = "--self-test" ]; then
  echo "self-test: sending /fail ($SLUG)"
  ping_hc /fail "self-test" && echo "self-test: fail ping accepted" || echo "self-test: fail ping NOT accepted"
  echo "self-test: waiting 60 s"
  sleep 60
  echo "self-test: sending success ($SLUG)"
  ping_hc "" "self-test" && echo "self-test: success ping accepted" || echo "self-test: success ping NOT accepted"
  exit 0
fi

err=""
ok=0
for attempt in 1 2 3; do
  if err=$(curl -fsS -m 10 -o /dev/null "$WATCH_URL" 2>&1); then ok=1; break; fi
  [ "$attempt" -lt 3 ] && sleep 5
done

if [ "$ok" = 1 ]; then
  ping_hc "" "" || true
else
  ping_hc /fail "$(printf '%s' "$err" | head -c 100)" || true
fi
exit 0
