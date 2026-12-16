/**
 * Big Southwest cities with plenty of onward flights. These are starting
 * suggestions only: the app checks Southwest's actual schedule from home and
 * drops a city with no Southwest flight that day.
 */
export const DEFAULT_HUBS = ['DEN', 'LAX', 'LAS', 'PHX', 'SFO', 'SEA', 'ORD', 'ATL'];

export const SOUTHWEST = 'WN';

/** The GitHub repo and workflow the Worker starts to fetch fares. */
export const SCRAPER_REPO = 'CarterG2099/flights';
export const SCRAPER_WORKFLOW = 'scrape.yml';

/** Where the site lives; AI connectors are given tokens for `${SITE}/mcp` and nowhere else. */
export const SITE = 'https://flights.cartergividen.com';

/**
 * Standby flight to a hub must land this long before the paid flight leaves.
 * Generous on purpose: missing one standby flight should still leave a later one.
 */
export const BUDDY_BUFFER_MIN = 180;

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

export const MAX_RESULTS = 30;
