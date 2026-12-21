#!/bin/sh
# One scraper run from this Mac, the main scraper: Google answers a home connection where it
# blocks GitHub's machines. launchd starts it every 2 minutes while the Mac is awake, and never
# twice at once; with nothing queued it exits straight away. Keys live outside the repo, in
# ~/.config/flights/scraper.env (FLIGHTS_API, SCRAPER_TOKEN, CF_ACCESS_CLIENT_ID,
# CF_ACCESS_CLIENT_SECRET, and optionally SERPAPI_KEY).
set -eu
cd "$(dirname "$0")"
set -a
. "$HOME/.config/flights/scraper.env"
set +a
if [ -z "${SCRAPER_TOKEN:-}" ] || [ -z "${CF_ACCESS_CLIENT_ID:-}" ] || [ -z "${CF_ACCESS_CLIENT_SECRET:-}" ]; then
  echo "$(date '+%F %T') keys missing in ~/.config/flights/scraper.env; not running"
  exit 0
fi
printf '%s ' "$(date '+%F %T')"
exec .venv/bin/python job.py
