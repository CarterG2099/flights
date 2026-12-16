"""Where fares come from: the free Google Flights scraper, and SerpApi as the backup.

Both return the same shape the Worker stores:
    {"price": int, "airlines": [str], "segments": [{from, to, dep, arr, durationMin, airline, flightNo}]}
For a round trip the price is the whole round trip and the segments are the outbound flight;
for the flights home ("back" lookups) the segments are the return flight.
"""

import json
import re
import urllib.parse
import urllib.request
from unittest import mock

SERPAPI_URL = "https://serpapi.com/search.json"


class Blocked(Exception):
    """The source refused or failed the request, as opposed to finding no flights."""


class NoFares(Exception):
    """The source answered but listed no fares. Not a sign of being blocked, and not worth asking
    again: a continent search asks about plenty of airport pairs nobody flies between."""


class GoogleError(Exception):
    """Google sent an error page in place of the flights. Not a block, but worth asking again."""


def _hhmm(date, time):
    # Google drops trailing zeros and leaves a zero hour empty: 7:00 is [7], 0:30 is [None, 30].
    y, m, d = date
    hh, mm = (list(time or []) + [None, None])[:2]
    hh, mm = hh or 0, mm or 0
    return f"{y:04d}-{m:02d}-{d:02d}T{hh:02d}:{mm:02d}"


def normalize_scraper(flights):
    """fast_flights results (Flights objects) to the Worker's shape. Unpriced results are dropped."""
    out = []
    for f in flights:
        if not f.price or f.price <= 0 or not f.flights:
            continue
        out.append({
            "price": int(f.price),
            "airlines": list(f.airlines),
            "segments": [
                {
                    "from": s.from_airport.code,
                    "to": s.to_airport.code,
                    "dep": _hhmm(s.departure.date, s.departure.time),
                    "arr": _hhmm(s.arrival.date, s.arrival.time),
                    "durationMin": int(s.duration),
                    "airline": s.airline_code,
                    "flightNo": s.flight_number,
                }
                for s in f.flights
            ],
        })
    return out


def fetch_scraper(lookup):
    """Free path. Raises Blocked when Google refuses or sends a page we can't read, GoogleError
    when it sends its error page, NoFares when it lists no fares."""
    if lookup["kind"] == "back":
        return fetch_return(lookup)
    return accept_empty(lookup, normalize_scraper(_search(_query(lookup))))


def fetch_return(lookup):
    """The flights home for a round trip, once the outbound named in lookup["via"] (like
    "DL835 LA2483") is picked: the same round-trip search, then Google's page for that pick.
    Raises NoFares when the outbound is gone or Google won't show what follows it."""
    from fast_flights import fetcher
    from fast_flights.querying import select_flight

    query = _query({**lookup, "kind": "rt"})
    outbound = next((f for f in _search(query) if _flight_codes(f) == lookup["via"]), None)
    if outbound is None:
        raise NoFares(f"outbound {lookup['via']} is no longer listed")

    def one_way_instead(*args, **kwargs):
        raise NoFares("Google would not show the flights home for this outbound")

    # When Google won't serve the page for the picked outbound, the library quietly searches the
    # way home on its own, which prices one-way tickets rather than this round trip. Refuse that.
    try:
        with mock.patch.object(fetcher, "_get_directional_leg_results", one_way_instead):
            found = fetcher.get_return_flights(select_flight(query, outbound))
    except NoFares:
        raise
    except Exception as e:
        raise Blocked(f"scraper: {type(e).__name__}: {e}") from e
    return accept_empty(lookup, normalize_scraper(found))


def _flight_codes(f):
    return " ".join(f"{s.airline_code}{s.flight_number}" for s in f.flights)


def _query(lookup):
    from fast_flights import FlightQuery, Passengers, create_query

    airlines = [lookup["airline"]] if lookup["airline"] else None
    legs = [FlightQuery(date=lookup["date"], from_airport=lookup["from"], to_airport=lookup["to"],
                        max_stops=lookup["maxStops"], airlines=airlines)]
    if lookup["kind"] == "rt":
        legs.append(FlightQuery(date=lookup["ret"], from_airport=lookup["to"], to_airport=lookup["from"],
                                max_stops=lookup["maxStops"], airlines=airlines))
    return create_query(
        flights=legs,
        trip="round-trip" if lookup["kind"] == "rt" else "one-way",
        seat="economy",
        passengers=Passengers(adults=1),
        language="en-US",
        currency="USD",
    )


def _search(query):
    """Google's results for a search, as fast_flights Flights objects."""
    # These two calls are what fast_flights.get_flights does for a one-way or round-trip search;
    # making them separately keeps the page, so a failure can say what Google actually sent.
    from fast_flights import fetcher, parser

    try:
        html = fetcher.fetch_flights_html(query)
    except Exception as e:  # the library raises on blocks and HTTP errors
        raise Blocked(f"scraper: {type(e).__name__}: {e}") from e
    try:
        found = parser.parse(html)
    except Exception as e:
        # Google sometimes answers with an error in place of the flight list (seen from GitHub's
        # servers). Asked again later it usually lists fares, but it isn't a refusal either.
        error = re.search(r"key: 'ds:1',\s*data:\[(\d+),null,\[\[\"type\.googleapis\.com/[\w.]+\.ErrorResponse\"", html)
        if error:
            raise GoogleError(f"Google answered with error {error.group(1)}") from e
        raise Blocked(f"scraper: {type(e).__name__}: {e}; {page_hint(html)}") from e
    return found


def page_hint(html):
    """A short look at a page the library couldn't read, for the run log."""
    start = html.find("key: 'ds:1'")
    if start < 0:
        title = re.search(r"<title>(.*?)</title>", html, re.S)
        return f"page is {len(html)} chars with no flight data, title {title.group(1).strip()[:100] if title else None!r}"
    end = html.find("</script>", start)
    block = html[start:end if end >= 0 else len(html)]
    return f"flight data is {len(block)} chars: {block[:300]!r} ... {block[-200:]!r}"


def accept_empty(lookup, options):
    """No Southwest flight on a route that day is a real answer. No fares at all between two
    airports is reported as such, so the Worker can tell it from a lookup that failed."""
    if not options and not lookup["airline"]:
        raise NoFares("no fares returned for an open search")
    return options


# SerpApi `stops`: 0 any, 1 nonstop, 2 one stop or fewer, 3 two stops or fewer.
def _serp_stops(max_stops):
    return 0 if max_stops is None else max_stops + 1


def serpapi_params(lookup, api_key):
    p = {
        "engine": "google_flights",
        "departure_id": lookup["from"],
        "arrival_id": lookup["to"],
        "outbound_date": lookup["date"],
        "type": "1" if lookup["kind"] == "rt" else "2",
        "stops": str(_serp_stops(lookup["maxStops"])),
        "adults": "1",
        "currency": "USD",
        "hl": "en",
        "api_key": api_key,
    }
    if lookup["kind"] == "rt":
        p["return_date"] = lookup["ret"]
    if lookup["airline"]:
        p["include_airlines"] = lookup["airline"]
    return p


def normalize_serpapi(body):
    out = []
    for item in (body.get("best_flights") or []) + (body.get("other_flights") or []):
        price = item.get("price")
        legs = item.get("flights") or []
        if not isinstance(price, (int, float)) or price <= 0 or not legs:
            continue
        segments = []
        for s in legs:
            flight_no = s.get("flight_number") or ""
            airline_code, _, number = flight_no.partition(" ")
            segments.append({
                "from": s["departure_airport"]["id"],
                "to": s["arrival_airport"]["id"],
                "dep": s["departure_airport"]["time"].replace(" ", "T"),
                "arr": s["arrival_airport"]["time"].replace(" ", "T"),
                "durationMin": int(s.get("duration") or 0),
                "airline": airline_code,
                "flightNo": number,
            })
        out.append({
            "price": int(price),
            "airlines": list(dict.fromkeys(s.get("airline", "") for s in legs if s.get("airline"))),
            "segments": segments,
        })
    return out


def fetch_serpapi(lookup, api_key, opener=urllib.request.urlopen):
    url = f"{SERPAPI_URL}?{urllib.parse.urlencode(serpapi_params(lookup, api_key))}"
    try:
        with opener(url, timeout=60) as res:
            body = json.load(res)
    except Exception as e:
        raise Blocked(f"serpapi: {type(e).__name__}: {e}") from e
    if body.get("error") and "hasn't returned any results" not in body["error"]:
        raise Blocked(f"serpapi: {body['error']}")
    return accept_empty(lookup, normalize_serpapi(body))
