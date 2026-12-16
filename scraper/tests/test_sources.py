import io
import json
from types import SimpleNamespace as NS

import pytest

import sources


def sw_lookup(**over):
    return {"key": "k", "kind": "ow", "from": "SLC", "to": "DEN", "date": "2027-04-10", "ret": None,
            "maxStops": 0, "airline": "WN", **over}


def cash_lookup(**over):
    return {"key": "k", "kind": "rt", "from": "DEN", "to": "MAN", "date": "2027-04-10", "ret": "2027-04-20",
            "maxStops": None, "airline": None, **over}


def scraped(price, segments, airlines=("Delta",)):
    return NS(price=price, airlines=list(airlines), flights=segments)


def scraped_seg(frm, to, dep, arr, duration, code="DL", number="40"):
    return NS(from_airport=NS(code=frm), to_airport=NS(code=to), departure=NS(date=dep[0], time=dep[1]),
              arrival=NS(date=arr[0], time=arr[1]), duration=duration, airline_code=code, flight_number=number)


class TestScraperResults:
    def test_converts_segments_with_zero_padded_local_times(self):
        out = sources.normalize_scraper([
            scraped(612, [scraped_seg("DEN", "MAN", ((2027, 4, 10), (16, 5)), ((2027, 4, 11), (8, 0)), 535)]),
        ])
        assert out == [{
            "price": 612,
            "airlines": ["Delta"],
            "segments": [{"from": "DEN", "to": "MAN", "dep": "2027-04-10T16:05", "arr": "2027-04-11T08:00",
                          "durationMin": 535, "airline": "DL", "flightNo": "40"}],
        }]

    def test_reads_times_google_shortens(self):
        # Google leaves off zero minutes, and leaves the hour empty just after midnight.
        seg = scraped_seg("SLC", "LIM", ((2027, 5, 8), [7]), ((2027, 5, 9), [None, 30]), 600)
        late = scraped_seg("LIM", "CUZ", ((2027, 5, 9), []), ((2027, 5, 9), None), 80)
        out = sources.normalize_scraper([scraped(900, [seg, late])])
        assert [(s["dep"], s["arr"]) for s in out[0]["segments"]] == [
            ("2027-05-08T07:00", "2027-05-09T00:30"),
            ("2027-05-09T00:00", "2027-05-09T00:00"),
        ]

    def test_drops_results_without_a_price_or_flights(self):
        seg = scraped_seg("A", "B", ((2027, 1, 1), (1, 0)), ((2027, 1, 1), (2, 0)), 60)
        assert sources.normalize_scraper([scraped(0, [seg]), scraped(None, [seg]), scraped(100, [])]) == []


class TestEmptyAnswers:
    def test_no_southwest_flight_that_day_is_a_real_answer(self):
        assert sources.accept_empty(sw_lookup(), []) == []

    def test_no_fares_at_all_on_an_open_search_counts_as_a_failure_but_not_a_block(self):
        with pytest.raises(sources.NoFares):
            sources.accept_empty(cash_lookup(), [])
        assert not issubclass(sources.NoFares, sources.Blocked)


class TestScraperPages:
    """fetch_scraper with Google's page swapped for a canned one."""

    @pytest.fixture
    def page(self, monkeypatch):
        import fast_flights.fetcher
        box = {}
        monkeypatch.setattr(fast_flights.fetcher, "fetch_flights_html", lambda q, **kw: box["html"])
        return box

    def test_an_unreadable_page_shows_its_data_block_in_the_error(self, page):
        filler = ",".join(["null"] * 400)
        page["html"] = ("<html><script class=\"ds:1\">AF_initDataCallback({key: 'ds:1', hash: '9', "
                        f"data:[[null,[1,2]],0,\"tok\"],[{filler}]], sideChannel: {{\"a\":1,\"b\":2}}}});</script></html>")
        with pytest.raises(sources.Blocked) as e:
            sources.fetch_scraper(cash_lookup())
        message = str(e.value)
        assert "JSONDecodeError" in message
        assert "data:[[null,[1,2]],0" in message  # how it starts
        assert 'sideChannel: {"a":1,"b":2}' in message  # and how it ends
        assert len(message) < 800  # without the whole page

    def test_google_answering_with_an_error_response_is_its_own_failure_to_retry(self, page):
        # What GitHub's servers got for 436 requests on 2026-12-03; 87 of those lookups had fares when asked again.
        page["html"] = ("<html><script class=\"ds:1\">AF_initDataCallback({key: 'ds:1',  data:[13,null,"
                        "[[\"type.googleapis.com/travel.frontend.flights.ErrorResponse\",[[null,[[1,2,3],null,null,"
                        "null,null,[[0]]],0,\"x\",\"y\"],0]]]],errorHasStatus: true,});</script></html>")
        with pytest.raises(sources.GoogleError, match="error 13"):
            sources.fetch_scraper(cash_lookup())
        assert not issubclass(sources.GoogleError, (sources.Blocked, sources.NoFares))

    def test_a_page_without_flight_data_shows_its_title_in_the_error(self, page):
        page["html"] = "<html><head><title>Before you continue to Google</title></head><body>consent</body></html>"
        with pytest.raises(sources.Blocked) as e:
            sources.fetch_scraper(cash_lookup())
        assert "Before you continue to Google" in str(e.value)

    def test_a_failed_request_is_a_block(self, monkeypatch):
        import fast_flights.fetcher

        def refuse(q, **kw):
            raise RuntimeError("429 Too Many Requests")
        monkeypatch.setattr(fast_flights.fetcher, "fetch_flights_html", refuse)
        with pytest.raises(sources.Blocked, match="429"):
            sources.fetch_scraper(cash_lookup())

    def test_a_readable_page_with_no_fares_is_no_fares(self, page, monkeypatch):
        import fast_flights.parser
        page["html"] = "<html></html>"
        monkeypatch.setattr(fast_flights.parser, "parse", lambda html: [])
        with pytest.raises(sources.NoFares):
            sources.fetch_scraper(cash_lookup())


class TestSerpApiRequest:
    def test_round_trip_with_any_stops(self):
        p = sources.serpapi_params(cash_lookup(), "KEY")
        assert p["type"] == "1" and p["return_date"] == "2027-04-20" and p["stops"] == "0"
        assert "include_airlines" not in p

    def test_one_way_southwest_nonstop(self):
        p = sources.serpapi_params(sw_lookup(), "KEY")
        assert p["type"] == "2" and "return_date" not in p
        assert p["stops"] == "1"  # SerpApi: 1 = nonstop only
        assert p["include_airlines"] == "WN"

    @pytest.mark.parametrize("max_stops,serp", [(None, "0"), (0, "1"), (1, "2"), (2, "3")])
    def test_stop_limits_map_to_serpapi_codes(self, max_stops, serp):
        assert sources.serpapi_params(cash_lookup(maxStops=max_stops), "K")["stops"] == serp


SERP_BODY = {
    "best_flights": [{
        "price": 640,
        "flights": [
            {"departure_airport": {"id": "DEN", "time": "2027-04-10 16:00"},
             "arrival_airport": {"id": "JFK", "time": "2027-04-10 21:30"},
             "duration": 210, "airline": "Delta", "flight_number": "DL 1234"},
            {"departure_airport": {"id": "JFK", "time": "2027-04-10 23:00"},
             "arrival_airport": {"id": "MAN", "time": "2027-04-11 11:00"},
             "duration": 420, "airline": "Delta", "flight_number": "DL 40"},
        ],
    }],
    "other_flights": [{"flights": [], "price": 500}, {"price": None, "flights": [{}]}],
}


class TestSerpApiResults:
    def test_converts_best_and_other_flights(self):
        [o] = sources.normalize_serpapi(SERP_BODY)
        assert o["price"] == 640 and o["airlines"] == ["Delta"]
        assert o["segments"][0] == {"from": "DEN", "to": "JFK", "dep": "2027-04-10T16:00", "arr": "2027-04-10T21:30",
                                    "durationMin": 210, "airline": "DL", "flightNo": "1234"}
        assert o["segments"][1]["flightNo"] == "40"

    def opener(self, body):
        return lambda url, timeout: io.BytesIO(json.dumps(body).encode())

    def test_fetch_parses_a_good_response(self):
        assert len(sources.fetch_serpapi(cash_lookup(), "K", opener=self.opener(SERP_BODY))) == 1

    def test_no_results_message_is_an_empty_answer_not_an_error(self):
        body = {"error": "Google Flights hasn't returned any results for this query."}
        assert sources.fetch_serpapi(sw_lookup(), "K", opener=self.opener(body)) == []

    def test_other_errors_are_failures(self):
        with pytest.raises(sources.Blocked, match="Invalid API key"):
            sources.fetch_serpapi(sw_lookup(), "K", opener=self.opener({"error": "Invalid API key."}))

    def test_network_errors_are_failures(self):
        def broken(url, timeout):
            raise OSError("connection reset")
        with pytest.raises(sources.Blocked, match="connection reset"):
            sources.fetch_serpapi(sw_lookup(), "K", opener=broken)


class TestFlightsHome:
    """A "back" lookup searches the round trip again, picks the outbound it names, and asks Google
    what follows it. The library's network calls are stood in for; what Google sends is the test."""

    OUT = [scraped(1159, [scraped_seg("DEN", "LAX", ([2027, 4, 10], [9, 40]), ([2027, 4, 10], [10, 40]), 60, "DL", "835"),
                          scraped_seg("LAX", "MAN", ([2027, 4, 10], [22, 15]), ([2027, 4, 11], [16]), 600, "VS", "8")]),
           scraped(1300, [scraped_seg("DEN", "MAN", ([2027, 4, 10], [16]), ([2027, 4, 11], [8]), 540, "UA", "22")])]
    HOME = [scraped(1159, [scraped_seg("MAN", "DEN", ([2027, 4, 20], [11]), ([2027, 4, 20], [14, 5]), 545, "UA", "23")])]

    @pytest.fixture
    def google(self, monkeypatch):
        import fast_flights.fetcher
        import fast_flights.parser
        import fast_flights.querying
        box = {"outbound": self.OUT, "home": self.HOME, "picked": None, "query": None}
        monkeypatch.setattr(fast_flights.fetcher, "fetch_flights_html", lambda q, **kw: box.update(query=q) or "<html>")
        monkeypatch.setattr(fast_flights.parser, "parse", lambda html: box["outbound"])
        monkeypatch.setattr(fast_flights.querying, "select_flight", lambda q, f: box.update(picked=f) or ("selected", f))

        def get_return_flights(rq, **kw):
            assert rq == ("selected", box["picked"])
            if box["home"] is None:  # what the library does when Google won't serve the picked page
                return fast_flights.fetcher._get_directional_leg_results(rq, 1)
            if isinstance(box["home"], Exception):
                raise box["home"]
            return box["home"]

        monkeypatch.setattr(fast_flights.fetcher, "get_return_flights", get_return_flights)
        return box

    def lookup(self, via="DL835 VS8"):
        return cash_lookup(kind="back", via=via)

    def test_picks_the_named_outbound_and_returns_the_flights_home(self, google):
        options = sources.fetch_scraper(self.lookup())
        assert google["picked"] is self.OUT[0]
        assert options == [{"price": 1159, "airlines": ["Delta"], "segments": [
            {"from": "MAN", "to": "DEN", "dep": "2027-04-20T11:00", "arr": "2027-04-20T14:05", "durationMin": 545,
             "airline": "UA", "flightNo": "23"}]}]

    def test_searches_the_same_round_trip(self, google):
        sources.fetch_scraper(self.lookup())
        assert google["query"].url() == sources._query(cash_lookup()).url()
        assert google["query"].url() != sources._query(cash_lookup(kind="ow")).url()

    def test_matches_the_whole_outbound_not_just_its_first_flight(self, google):
        with pytest.raises(sources.NoFares, match="DL835 VS9 is no longer listed"):
            sources.fetch_scraper(self.lookup("DL835 VS9"))
        assert google["picked"] is None

    def test_refuses_the_one_way_search_the_library_falls_back_to(self, google):
        google["home"] = None
        with pytest.raises(sources.NoFares, match="would not show the flights home"):
            sources.fetch_scraper(self.lookup())

    def test_no_flights_home_listed_is_no_fares(self, google):
        google["home"] = []
        with pytest.raises(sources.NoFares):
            sources.fetch_scraper(self.lookup())

    def test_a_refusal_on_the_way_home_is_a_block(self, google):
        google["home"] = RuntimeError("429 Too Many Requests")
        with pytest.raises(sources.Blocked, match="429"):
            sources.fetch_scraper(self.lookup())
