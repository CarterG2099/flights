/**
 * Gateway airports per region. A region search checks every one of these, so
 * each list is the airports with real long-haul service, not every airport.
 */
export const REGIONS: Record<string, { label: string; airports: string[] }> = {
  europe: {
    label: 'Europe',
    airports: [
      'LHR', 'LGW', 'MAN', 'EDI', 'DUB', 'CDG', 'AMS', 'BRU', 'FRA', 'MUC', 'ZRH',
      'MAD', 'BCN', 'LIS', 'FCO', 'MXP', 'VCE', 'ATH', 'CPH', 'ARN', 'OSL', 'KEF',
      'PRG', 'VIE', 'BUD',
    ],
  },
  'south-america': {
    label: 'South America',
    airports: ['BOG', 'MDE', 'CTG', 'LIM', 'CUZ', 'UIO', 'GYE', 'SCL', 'EZE', 'GRU', 'GIG', 'MVD'],
  },
  'latin-america': {
    label: 'Mexico, Central America & Caribbean',
    airports: ['CUN', 'SJD', 'PVR', 'MEX', 'GDL', 'SJO', 'LIR', 'PTY', 'BZE', 'GUA', 'SJU', 'PUJ', 'MBJ', 'NAS', 'AUA'],
  },
  asia: {
    label: 'Asia',
    airports: ['NRT', 'HND', 'KIX', 'ICN', 'TPE', 'HKG', 'MNL', 'BKK', 'SGN', 'HAN', 'SIN', 'KUL', 'DPS'],
  },
  oceania: {
    label: 'Australia & Pacific',
    airports: ['SYD', 'MEL', 'BNE', 'AKL', 'NAN', 'PPT', 'HNL', 'OGG'],
  },
};

/** "Anywhere" is every region above. */
export const ANYWHERE = 'anywhere';

/**
 * Big Southwest cities with plenty of onward flights. These are starting
 * suggestions only: the app checks Southwest's actual schedule from home and
 * drops a city with no Southwest flight that day.
 */
export const DEFAULT_HUBS = ['DEN', 'LAX', 'LAS', 'PHX', 'SFO', 'SEA', 'ORD', 'ATL'];

export const SOUTHWEST = 'WN';

/**
 * Standby flight to a hub must land this long before the paid flight leaves.
 * Generous on purpose: missing one standby flight should still leave a later one.
 */
export const BUDDY_BUFFER_MIN = 180;

/** In the second pass, only this many of the cheapest routes get the ±days treatment. */
export const REFINE_TOP_ROUTES = 5;

/** A fetched fare is reused by any search for this long. */
export const FRESH_MS = 6 * 60 * 60 * 1000;

/** How often a watched search re-runs. */
export const WATCH_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** A lookup claimed by the scraper and never answered goes back in the queue after this. */
export const CLAIM_TIMEOUT_MS = 30 * 60 * 1000;

export const MAX_ATTEMPTS = 3;

/** Refuse searches that would take the scraper most of a day. */
export const MAX_LOOKUPS_PER_SEARCH = 1500;

/** SerpApi's free plan is 250 a month; leave headroom for manual testing. */
export const SERPAPI_MONTHLY_CAP = 200;

/** A watch alerts when the best price beats the last alerted price by this much. */
export const DROP_ALERT_FRACTION = 0.05;

export const MAX_RESULTS = 30;
