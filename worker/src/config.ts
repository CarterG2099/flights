import type { Placement } from './types';

/**
 * Big Southwest cities with plenty of onward flights. These are starting
 * suggestions only: the app checks Southwest's actual schedule from home and
 * drops a city with no Southwest flight that day.
 */
export const DEFAULT_HUBS = ['DEN', 'LAX', 'LAS', 'PHX', 'SFO', 'SEA', 'ORD', 'ATL'];

export const SOUTHWEST = 'WN';

/** Every place a standby flight can go in a trip; new searches try them all. */
export const PLACEMENTS: Placement[] = ['first', 'middle', 'last', 'whole'];

/** The GitHub repo and workflow the Worker starts to fetch fares. */
export const SCRAPER_REPO = 'CarterG2099/flights';
export const SCRAPER_WORKFLOW = 'scrape.yml';

/** Where the site lives; AI connectors are given tokens for `${SITE}/mcp` and nowhere else. */
export const SITE = 'https://flights.cartergividen.com';

/**
 * Default time at the hub between the Southwest standby flight and the paid one,
 * both ways: the standby must land this long before the paid flight leaves, and
 * leave this long after the flight home lands. Each search can set its own.
 */
export const HUB_BUFFER_MIN = 60;

/**
 * A search from more than two airports first prices every destination from
 * just two: your own and the first of these it uses, roughly the hubs with the
 * most flights abroad. Only places with fares from those get every airport.
 * In a real South America search, Los Angeles alone found fares to 39 of the
 * 40 places any airport did, and 45 of 85 places had none from anywhere.
 */
export const SCOUT_HUBS = ['LAX', 'SFO', 'ORD', 'ATL', 'DEN', 'SEA', 'PHX', 'LAS'];

/** In the second pass, only this many of the cheapest routes get every date checked. */
export const REFINE_TOP_ROUTES = 5;

/** The first pass tries at most this many date pairs on each route... */
export const MAX_SAMPLES = 3;

/** ...and fewer when that would cost more than this many lookups. */
export const PHASE1_BUDGET = 1500;

/** The second pass checks at most this many date pairs on each chosen route, spread across the dates. */
export const MAX_PAIRS_PER_ROUTE = 30;

/** A fetched fare is reused by any search for this long. */
export const FRESH_MS = 6 * 60 * 60 * 1000;

/** How often a watched search re-runs. */
export const WATCH_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** A lookup claimed by the scraper and never answered goes back in the queue after this. */
export const CLAIM_TIMEOUT_MS = 30 * 60 * 1000;

export const MAX_ATTEMPTS = 3;

/**
 * Refuse searches that would take the scraper most of a day. High enough for
 * a whole continent with buddy pass on (Asia: 416 airports × 9 starting points).
 */
export const MAX_LOOKUPS_PER_SEARCH = 4000;

/** SerpApi's free plan is 250 a month; leave headroom for manual testing. */
export const SERPAPI_MONTHLY_CAP = 200;

/** A watch alerts when the best price beats the last alerted price by this much. */
export const DROP_ALERT_FRACTION = 0.05;

/** Trips kept per search, for the results filters to narrow down. */
export const MAX_RESULTS = 100;

/** The cheapest this many trips get their flights home looked up; each costs two Google pages. */
export const FLIGHTS_HOME_TOP = 30;


/** Opening a finished search rechecks this many of its best trips... */
export const RECHECK_TOP = 5;

/** ...at most once in this long... */
export const RECHECK_COOLDOWN_MS = 60 * 60 * 1000;

/** ...and not while the scraper already has this much waiting. */
export const RECHECK_BUSY_LIMIT = 200;

/** With "hide very slow trips" on, a trip may take at most this many times the route's fastest... */
export const SLOW_FACTOR = 2;

/** ...and have at most this many overnight layovers. */
export const MAX_OVERNIGHTS = 1;

/** A layover this long that crosses midnight is a night in an airport or a hotel. */
export const OVERNIGHT_MIN = 4 * 60;
