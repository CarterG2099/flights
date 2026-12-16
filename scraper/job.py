"""One run: keep taking lookups from the Worker, fetching fares and sending them back until the
queue is empty or the time is up.

Started by the Worker while there is work. Environment:
    FLIGHTS_API             e.g. https://flights.example.workers.dev
    SCRAPER_TOKEN           shared secret with the Worker
    CF_ACCESS_CLIENT_ID     Access service token, so the request gets past Access
    CF_ACCESS_CLIENT_SECRET
    SERPAPI_KEY             optional; without it there is no backup
"""

import json
import os
import random
import sys
import time
import urllib.request

import sources

# Small claims, taken again and again: a run that stops early leaves few lookups locked, a
# search's second pass, queued once the first pass's results are in, starts in the same run, and
# the scrapers running side by side each get a share of a small search.
CLAIM = 20
POST_EVERY = 20
MAX_RUN_SECONDS = 25 * 60
# Seconds between requests. Fetching takes about 0.3 s; 2-5 s here made waiting 90% of a run.
PAUSE = (0.5, 1.5)
SERPAPI_MAX_PER_RUN = 10
# Two blocks in a row means Google has noticed us; stop and let the next run try.
STOP_AFTER_BLOCKS = 2


class Api:
    def __init__(self, base, token, access_id, access_secret, opener=urllib.request.urlopen):
        self.base = base.rstrip("/")
        self.opener = opener
        self.headers = {
            "Authorization": f"Bearer {token}",
            "CF-Access-Client-Id": access_id,
            "CF-Access-Client-Secret": access_secret,
            "Content-Type": "application/json",
            "User-Agent": "flights-scraper",
        }

    def _call(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(f"{self.base}{path}", data=data, method=method, headers=self.headers)
        with self.opener(req, timeout=60) as res:
            return json.load(res)

    def work(self, limit):
        return self._call("GET", f"/api/scraper/work?limit={limit}")

    def results(self, results, serpapi_calls):
        return self._call("POST", "/api/scraper/results", {"results": results, "serpapiCalls": serpapi_calls})


def run(api, scrape, serpapi, *, clock=time.monotonic, sleep=time.sleep, log=print):
    """Returns a summary dict. `scrape(lookup)` and `serpapi(lookup)` return options or raise
    sources.Blocked; `serpapi` is None when there is no key."""
    started = clock()
    pending, serp_calls_unsent = [], 0
    summary = {"claimed": 0, "scraper": 0, "serpapi": 0, "failed": 0, "stopped": None}
    serp_budget = None
    blocks_in_a_row = 0
    fetched_any = False

    def flush():
        nonlocal pending, serp_calls_unsent
        if pending or serp_calls_unsent:
            api.results(pending, serp_calls_unsent)
        pending, serp_calls_unsent = [], 0

    def stop_reason():
        if clock() - started > MAX_RUN_SECONDS:
            return "time"
        if blocks_in_a_row >= STOP_AFTER_BLOCKS:
            return "blocked"
        return None

    while summary["stopped"] is None:
        summary["stopped"] = stop_reason()
        if summary["stopped"]:
            break
        work = api.work(CLAIM)
        lookups = work["lookups"]
        if not lookups:
            break
        if serp_budget is None:
            serp_budget = min(SERPAPI_MAX_PER_RUN, work.get("serpapiRemaining", 0)) if serpapi else 0
        summary["claimed"] += len(lookups)

        for lookup in lookups:
            summary["stopped"] = stop_reason()
            if summary["stopped"]:
                break
            if fetched_any:
                sleep(random.uniform(*PAUSE))  # spaced out like a person clicking around
            fetched_any = True
            key = lookup["key"]
            try:
                pending.append({"key": key, "ok": True, "source": "scraper", "options": scrape(lookup)})
                summary["scraper"] += 1
                blocks_in_a_row = 0
            except sources.NoFares as e:
                log(f"{key}: {e}")
                summary["failed"] += 1
                pending.append({"key": key, "ok": False, "noFares": True})
                blocks_in_a_row = 0
            except sources.GoogleError as e:
                log(f"{key}: {e}")
                summary["failed"] += 1
                pending.append({"key": key, "ok": False})
                blocks_in_a_row = 0
            except sources.Blocked as scrape_err:
                blocks_in_a_row += 1
                result = {"key": key, "ok": False}
                if lookup["kind"] == "back":
                    log(f"{key}: {scrape_err}")  # SerpApi can't pick up a search Google started
                elif serp_budget > 0:
                    serp_budget -= 1
                    serp_calls_unsent += 1
                    try:
                        result = {"key": key, "ok": True, "source": "serpapi", "options": serpapi(lookup)}
                        summary["serpapi"] += 1
                    except sources.Blocked as serp_err:
                        log(f"{key}: {scrape_err}; {serp_err}")
                else:
                    log(f"{key}: {scrape_err}; no SerpApi budget left")
                if not result["ok"]:
                    summary["failed"] += 1
                pending.append(result)
            except Exception as e:  # a reply we can't read; skipping it beats losing the rest of the batch
                log(f"{key}: {type(e).__name__}: {e}")
                summary["failed"] += 1
                pending.append({"key": key, "ok": False})
            if len(pending) >= POST_EVERY:
                flush()
        # Sent before claiming again, so the Worker can queue a search's next pass.
        flush()
    # Lookups left unprocessed stay claimed; the Worker hands them out again after 30 minutes.
    return summary


def main():
    env = os.environ
    api = Api(env["FLIGHTS_API"], env["SCRAPER_TOKEN"], env["CF_ACCESS_CLIENT_ID"], env["CF_ACCESS_CLIENT_SECRET"])
    key = env.get("SERPAPI_KEY")
    serpapi = (lambda l: sources.fetch_serpapi(l, key)) if key else None
    summary = run(api, sources.fetch_scraper, serpapi)
    print(json.dumps(summary))
    return 0


if __name__ == "__main__":
    sys.exit(main())
