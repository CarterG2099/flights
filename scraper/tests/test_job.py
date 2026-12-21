import io
import json

import job
import sources

OPTION = [{"price": 100, "airlines": ["Delta"], "segments": []}]


class FakeApi:
    """The Worker's queue: a claimed lookup isn't handed out again, and `later` batches are queued
    one at a time once everything before them has been answered, like a search's second pass."""

    def __init__(self, n, serpapi_remaining=200, later=()):
        self.queue = [{"key": f"k{i}", "kind": "rt", "airline": None} for i in range(n)]
        self.later = [[{"key": k, "kind": "rt", "airline": None} for k in batch] for batch in later]
        self.serpapi_remaining = serpapi_remaining
        self.posted = []
        self.claims = []
        self.waited = []
        self.unanswered = 0

    def work(self, limit, waited_min=0):
        self.claims.append(limit)
        self.waited.append(waited_min)
        claimed, self.queue = self.queue[:limit], self.queue[limit:]
        self.unanswered += len(claimed)
        return {"lookups": claimed, "serpapiRemaining": self.serpapi_remaining}

    def results(self, results, serpapi_calls):
        self.posted.append((list(results), serpapi_calls))
        self.unanswered -= len(results)
        if not self.queue and not self.unanswered and self.later:
            self.queue = self.later.pop(0)

    def all_results(self):
        return [r for batch, _ in self.posted for r in batch]

    def serpapi_calls(self):
        return sum(c for _, c in self.posted)


def ok(lookup):
    return OPTION


def blocked(lookup):
    raise sources.Blocked("429")


def run(api, scrape=ok, serpapi=ok, clock=None, backup=False):
    return job.run(api, scrape, serpapi, backup=backup, clock=clock or (lambda: 0), sleep=lambda s: None, log=lambda m: None)


def scripted(*answers):
    """A scraper that gives these answers in turn, raising the exceptions."""
    it = iter(answers)

    def scrape(lookup):
        r = next(it)
        if isinstance(r, Exception):
            raise r
        return r
    return scrape


def test_scrapes_every_lookup_and_reports_the_source():
    api = FakeApi(3)
    summary = run(api)
    assert summary == {"claimed": 3, "scraper": 3, "serpapi": 0, "failed": 0, "stopped": None}
    assert [r["source"] for r in api.all_results()] == ["scraper"] * 3
    assert api.serpapi_calls() == 0


def test_falls_back_to_serpapi_only_for_the_lookup_that_failed():
    api = FakeApi(3)
    calls = iter([OPTION, sources.Blocked("429"), OPTION])

    def flaky(lookup):
        r = next(calls)
        if isinstance(r, Exception):
            raise r
        return r

    run(api, scrape=flaky)
    assert [r["source"] for r in api.all_results()] == ["scraper", "serpapi", "scraper"]
    assert api.serpapi_calls() == 1


def test_reports_a_failure_when_both_sources_fail():
    api = FakeApi(1)
    summary = run(api, scrape=blocked, serpapi=blocked)
    assert api.all_results() == [{"key": "k0", "ok": False}]
    assert summary["failed"] == 1
    assert api.serpapi_calls() == 1  # a failed SerpApi call still uses up a search


def test_never_spends_more_serpapi_than_the_month_has_left():
    api = FakeApi(1, serpapi_remaining=0)
    used = []
    run(api, scrape=blocked, serpapi=lambda l: used.append(l) or OPTION)
    assert used == [] and api.all_results() == [{"key": "k0", "ok": False}]


def test_caps_serpapi_per_run(monkeypatch):
    monkeypatch.setattr(job, "STOP_AFTER_BLOCKS", 99)
    api = FakeApi(job.SERPAPI_MAX_PER_RUN + 5)
    run(api, scrape=blocked)
    assert api.serpapi_calls() == job.SERPAPI_MAX_PER_RUN


def test_works_without_a_serpapi_key():
    api = FakeApi(1)
    run(api, scrape=blocked, serpapi=None)
    assert api.all_results() == [{"key": "k0", "ok": False}]


def test_lookups_that_break_the_parser_fail_alone_instead_of_ending_the_run():
    api = FakeApi(4)
    logged = []

    def breaks_on_second(lookup):
        if lookup["key"] == "k1":
            raise ValueError("not enough values to unpack")
        if lookup["key"] == "k2":
            raise TypeError("'NoneType' object is not subscriptable")
        return OPTION

    summary = job.run(api, breaks_on_second, ok, clock=lambda: 0, sleep=lambda s: None, log=logged.append)
    assert [r["ok"] for r in api.all_results()] == [True, False, False, True]
    assert summary == {"claimed": 4, "scraper": 2, "serpapi": 0, "failed": 2, "stopped": None}
    assert api.serpapi_calls() == 0  # a bug on our side is not a block, so no SerpApi search is spent
    assert any("k1" in m and "ValueError" in m for m in logged)


def test_routes_with_no_flights_neither_stop_the_run_nor_spend_serpapi():
    # A continent search has plenty of airport pairs nobody flies between.
    api = FakeApi(5)
    summary = run(api, scrape=scripted(sources.NoFares("none"), sources.NoFares("none"), sources.NoFares("none"), OPTION, OPTION))
    assert [r["ok"] for r in api.all_results()] == [False, False, False, True, True]
    # The Worker takes these at their word instead of asking again.
    assert [r.get("noFares") for r in api.all_results()] == [True, True, True, None, None]
    assert summary == {"claimed": 5, "scraper": 2, "serpapi": 0, "failed": 3, "stopped": None}
    assert api.serpapi_calls() == 0


def test_does_not_trust_no_flights_from_a_run_google_is_blocking():
    # What happened on 2026-12-21: empty pages for SLC to Atlanta alongside blocked ones.
    for trouble in (sources.Blocked("Verifying..."), sources.GoogleError("error 13")):
        api = FakeApi(4)
        run(api, scrape=scripted(sources.NoFares("none"), sources.NoFares("none"), trouble, OPTION), serpapi=None)
        assert [r.get("noFares") for r in api.all_results()] == [None, None, None, None]
        assert [r["ok"] for r in api.all_results()] == [False, False, False, True]


def test_trusts_no_flights_sent_before_the_trouble_started():
    # The first claim's empties were already sent when the second claim ran into a block.
    api = FakeApi(job.CLAIM + 1)
    answers = [sources.NoFares("none")] * job.CLAIM + [sources.Blocked("429")]
    run(api, scrape=scripted(*answers), serpapi=None)
    flags = [r.get("noFares") for r in api.all_results()]
    assert flags == [True] * job.CLAIM + [None]


def test_a_backup_run_waits_its_turn_and_never_reports_no_flights():
    api = FakeApi(3)
    run(api, scrape=scripted(sources.NoFares("none"), OPTION, sources.NoFares("none")), serpapi=None, backup=True)
    assert set(api.waited) == {job.BACKUP_WAIT_MIN}
    assert [r.get("noFares") for r in api.all_results()] == [None, None, None]
    assert [r["ok"] for r in api.all_results()] == [False, True, False]
    main = FakeApi(1)
    run(main)
    assert main.waited == [0, 0]


def test_a_route_with_no_flights_resets_the_block_streak():
    api = FakeApi(4)
    answers = iter([sources.Blocked("429"), sources.NoFares("none"), sources.Blocked("429"), OPTION])

    def scrape(lookup):
        r = next(answers)
        if isinstance(r, Exception):
            raise r
        return r

    assert run(api, scrape=scrape, serpapi=None)["stopped"] is None


def test_stops_when_google_blocks_twice_in_a_row():
    api = FakeApi(10)
    summary = run(api, scrape=blocked, serpapi=None)
    assert summary["stopped"] == "blocked"
    assert len(api.all_results()) == 2  # the rest time out on the Worker and are retried later


def test_stops_at_the_time_limit_and_claims_nothing_more():
    api = FakeApi(job.CLAIM * 3)
    now = [0]

    def slow(lookup):
        now[0] += job.MAX_RUN_SECONDS / 4 + 1  # the fourth lookup ends past the limit
        return OPTION

    summary = run(api, scrape=slow, clock=lambda: now[0])
    assert summary["stopped"] == "time"
    assert len(api.all_results()) == 4
    assert len(api.claims) == 1


def test_does_not_claim_more_when_time_runs_out_on_a_claim_s_last_lookup():
    api = FakeApi(job.CLAIM * 2)
    now = [0]

    def slow(lookup):
        now[0] += job.MAX_RUN_SECONDS / (job.CLAIM - 0.5)  # the claim's last lookup ends just past the limit
        return OPTION

    assert run(api, scrape=slow, clock=lambda: now[0])["stopped"] == "time"
    assert len(api.claims) == 1 and len(api.all_results()) == job.CLAIM


def test_keeps_claiming_until_the_queue_is_empty():
    api = FakeApi(job.CLAIM * 2 + 3)
    summary = run(api)
    assert summary == {"claimed": job.CLAIM * 2 + 3, "scraper": job.CLAIM * 2 + 3, "serpapi": 0, "failed": 0, "stopped": None}
    assert len(api.all_results()) == job.CLAIM * 2 + 3
    assert api.claims == [job.CLAIM] * 4  # the last claim finds nothing left


def test_claims_a_little_at_a_time():
    # A run that stops early leaves its unfinished claim locked for 30 minutes.
    assert 0 < job.CLAIM <= 25


def test_picks_up_a_search_s_second_pass_in_the_same_run():
    api = FakeApi(3, later=[["p2a", "p2b"]])
    run(api)
    assert [r["key"] for r in api.all_results()] == ["k0", "k1", "k2", "p2a", "p2b"]


def test_waits_about_a_second_between_requests_and_not_before_the_first():
    api = FakeApi(job.CLAIM + 5)
    waits = []
    job.run(api, ok, ok, clock=lambda: 0, sleep=waits.append, log=lambda m: None)
    assert len(waits) == job.CLAIM + 4
    assert all(job.PAUSE[0] <= w <= job.PAUSE[1] for w in waits)
    assert job.PAUSE[0] >= 0.5 and job.PAUSE[1] <= 1.5


def test_google_s_error_page_is_retried_by_the_worker_but_is_not_a_block():
    api = FakeApi(4)
    # Between two blocks, so a run that counted it as a block would stop.
    answers = iter([sources.Blocked("429"), sources.GoogleError("error 13"), sources.Blocked("429"), OPTION])

    def scrape(lookup):
        r = next(answers)
        if isinstance(r, Exception):
            raise r
        return r

    summary = run(api, scrape=scrape, serpapi=None)
    assert summary["stopped"] is None
    assert api.all_results()[1] == {"key": "k1", "ok": False}  # no noFares flag, so the Worker tries again
    assert summary["failed"] == 3


def test_sends_results_in_batches_so_progress_shows_up():
    api = FakeApi(job.POST_EVERY * 2 + 1)
    run(api)
    assert [len(b) for b, _ in api.posted] == [job.POST_EVERY, job.POST_EVERY, 1]


def test_api_sends_both_the_scraper_token_and_the_access_service_token():
    seen = {}

    def opener(req, timeout):
        seen["url"], seen["headers"], seen["body"] = req.full_url, dict(req.header_items()), req.data
        return io.BytesIO(b'{"saved": 1}')

    api = job.Api("https://flights.test/", "tok", "cid", "csecret", opener=opener)
    api.results([{"key": "k", "ok": False}], 2)
    assert seen["url"] == "https://flights.test/api/scraper/results"
    assert seen["headers"]["Authorization"] == "Bearer tok"
    assert seen["headers"]["Cf-access-client-id"] == "cid"
    assert seen["headers"]["Cf-access-client-secret"] == "csecret"
    assert json.loads(seen["body"]) == {"results": [{"key": "k", "ok": False}], "serpapiCalls": 2}


def test_never_spends_serpapi_on_the_flights_home():
    api = FakeApi(1)
    api.queue[0]["kind"] = "back"
    used = []
    summary = run(api, scrape=blocked, serpapi=lambda l: used.append(l) or OPTION)
    assert used == [] and api.serpapi_calls() == 0
    assert api.all_results() == [{"key": "k0", "ok": False}] and summary["failed"] == 1


def test_api_asks_for_work_saying_how_long_it_has_waited():
    urls = []

    def opener(req, timeout):
        urls.append(req.full_url)
        return io.BytesIO(b'{"lookups": []}')

    api = job.Api("https://flights.test", "tok", "cid", "csecret", opener=opener)
    api.work(20)
    api.work(20, 15)
    assert urls == ["https://flights.test/api/scraper/work?limit=20&waited=0", "https://flights.test/api/scraper/work?limit=20&waited=15"]
