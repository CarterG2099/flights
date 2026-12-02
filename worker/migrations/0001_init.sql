-- A family member's saved search. Results are stored as JSON because they are
-- only ever read whole, by the page showing that search.
CREATE TABLE searches (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  params TEXT NOT NULL,
  status TEXT NOT NULL,              -- running | done
  phase INTEGER NOT NULL,            -- 1 = exact date, 2 = ±days and Southwest schedules
  results TEXT,
  best_per_person INTEGER,
  alerted_per_person INTEGER,        -- price in the last notification, so a watch only alerts on a real drop
  created_at INTEGER NOT NULL,
  last_run_at INTEGER
);

CREATE TABLE search_lookups (
  search_id TEXT NOT NULL,
  key TEXT NOT NULL,
  phase INTEGER NOT NULL,
  PRIMARY KEY (search_id, key)
);
CREATE INDEX search_lookups_key ON search_lookups (key);

-- One Google Flights query, shared by every search that needs it.
CREATE TABLE lookups (
  key TEXT PRIMARY KEY,
  params TEXT NOT NULL,
  status TEXT NOT NULL,              -- queued | claimed | done | failed
  result TEXT,
  source TEXT,                       -- scraper | serpapi
  attempts INTEGER NOT NULL DEFAULT 0,
  queued_at INTEGER,
  claimed_at INTEGER,
  fetched_at INTEGER
);
CREATE INDEX lookups_status ON lookups (status, queued_at);

CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE serpapi_usage (
  month TEXT PRIMARY KEY,            -- YYYY-MM
  calls INTEGER NOT NULL
);
