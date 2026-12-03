import io
import json

import job
import sources

OPTION = [{"price": 100, "airlines": ["Delta"], "segments": []}]


class FakeApi:
    def __init__(self, n, serpapi_remaining=200):
        self.lookups = [{"key": f"k{i}", "airline": None} for i in range(n)]
        self.serpapi_remaining = serpapi_remaining
        self.posted = []

    def work(self, limit):
        return {"lookups": self.lookups[:limit], "serpapiRemaining": self.serpapi_remaining}

    def results(self, results, serpapi_calls):
        self.posted.append((list(results), serpapi_calls))

    def all_results(self):
        return [r for batch, _ in self.posted for r in batch]

    def serpapi_calls(self):
        return sum(c for _, c in self.posted)


def ok(lookup):
    return OPTION


def blocked(lookup):
    raise sources.Blocked("429")


def run(api, scrape=ok, serpapi=ok, clock=None):
    return job.run(api, scrape, serpapi, clock=clock or (lambda: 0), sleep=lambda s: None, log=lambda m: None)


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
    answers = iter([sources.NoFares("none"), sources.NoFares("none"), sources.NoFares("none"), OPTION, sources.Blocked("429")])

    def scrape(lookup):
        r = next(answers)
        if isinstance(r, Exception):
            raise r
        return r

    summary = run(api, scrape=scrape)
    assert [r["ok"] for r in api.all_results()] == [False, False, False, True, True]
    # The Worker gives up on these sooner than on other failures.
    assert [r.get("noFares") for r in api.all_results()] == [True, True, True, None, None]
    assert [r.get("source") for r in api.all_results()][-1] == "serpapi"
    assert summary == {"claimed": 5, "scraper": 1, "serpapi": 1, "failed": 3, "stopped": None}
    assert api.serpapi_calls() == 1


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


def test_stops_at_the_time_limit():
    api = FakeApi(5)
    ticks = iter([0, 0, 10, job.MAX_RUN_SECONDS + 1, job.MAX_RUN_SECONDS + 2])
    summary = run(api, clock=lambda: next(ticks))
    assert summary["stopped"] == "time"
    assert len(api.all_results()) == 2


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
