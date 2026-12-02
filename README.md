# Flights

A family flight finder. Give it airports or whole regions, dates (± a few
days), and limits on stops and hours, and it finds the cheapest trips two ways:

- **Buy direct** from your own airports (SLC, or anywhere you'd drive to).
- **Buddy pass**: fly Southwest standby from home to a bigger city first
  (Denver, LAX, …), then buy the cheap flight from there. Like SLC → DEN on a
  pass, then Delta DEN → MAN for a fraction of SLC → MAN.

Searches can be **watched**: re-checked every 6 hours, with a phone
notification when the price drops 5% or more, or falls below a target.

Everything runs on free tiers: a Cloudflare Worker with D1 (site, API,
notifications), Cloudflare Access (Google login for the family), and GitHub
Actions (fetching fares).

## How it works

```
phone/browser ──Access (Google login)──▶ Worker ──▶ D1
                                           ▲  │
             every 10 min, GitHub Actions  │  └─▶ web push ─▶ phones
             scraper/job.py ───────────────┘
             (free Google Flights scraper, SerpApi as backup)
```

1. A search is saved in D1 and broken into **lookups**: one Google Flights
   query each (route + dates + stop limit + airline). Lookups are shared, so
   two searches never fetch the same fare twice within 6 hours.
2. **Pass 1** checks the exact date for every starting airport against every
   destination. **Pass 2** takes the 5 cheapest routes (plus the cheapest from
   each of your own airports, so there's a fair "buy direct" price), tries the
   ± days, and fetches Southwest's nonstop schedule home↔hub around each date.
   This keeps an "anywhere" search to hundreds of lookups, not thousands.
3. The scraper job claims a batch, fetches each lookup with
   [`faster-flights`](https://pypi.org/project/faster-flights/) (free), and
   falls back to [SerpApi](https://serpapi.com/google-flights-api) when
   Google blocks or errors. SerpApi's free plan is 250 searches a month; the
   app caps itself at 200 a month and 10 per run.
4. When nothing a search needs is still waiting, the Worker builds the trips:
   - A **buddy-pass trip** needs a Southwest nonstop home→hub landing at least
     3 hours before the paid flight leaves (or any Southwest flight the day
     before), and one hub→home on the return day (or the day after).
   - Round-trip prices are real round-trip fares. Round-trip results only
     describe the outbound flight, so the return standby is matched by day,
     and the app tells you to check your landing time.
5. The owner gets a push notification when results are ready, and again for a
   watch's price drop.

Southwest has shown its fares on Google Flights since 2024, so one data
source covers Southwest and everyone else. Buddy-pass seat availability
(load) is **not** used: that lives in Southwest's employee tools, and the app
never logs into anything. Check loads before you go.

## Layout

- `worker/`: the Worker (TypeScript), the page (`worker/public/`, plain JS),
  D1 migrations, tests.
- `scraper/`: the fare-fetching job (Python), tests.
- `.github/workflows/`: `scrape.yml` (every 10 minutes) and `test.yml`.

## Tests

```bash
cd worker && npm install && npm run typecheck && npm test   # runs inside workerd with a local D1
cd scraper && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/python -m pytest
```

## Run it locally

```bash
cd worker
cat > .dev.vars <<'EOF'
DEV_USER_EMAIL=cgividen20@gmail.com
SCRAPER_TOKEN=local-dev-token
EOF
npx wrangler d1 migrations apply flights --local
npm run dev             # http://localhost:8787
```

`DEV_USER_EMAIL` stands in for the Access login. The Worker only honors it
on `localhost`, and `.dev.vars` is never deployed.

## Setting it up (once)

All `npm run cf…` commands use the project's own Cloudflare login in
`.wrangler-auth/` (gitignored), the same pattern as givisnap. The account is
**cgividen20@gmail.com** (`2dcd8a72…`), already set in `wrangler.jsonc`.

1. **Log in to Cloudflare**
   ```bash
   cd worker && npm install
   npm run cf:login && npm run cf:whoami      # must show cgividen20@gmail.com
   ```
2. **Database**
   ```bash
   npm run cf -- d1 create flights            # paste the database_id into wrangler.jsonc
   npm run cf -- d1 migrations apply flights --remote
   ```
3. **Notification keys and the scraper secret**
   ```bash
   node scripts/vapid.mjs                     # public key → wrangler.jsonc VAPID_PUBLIC_KEY
   npm run cf -- secret put VAPID_PRIVATE_KEY # paste the private key
   openssl rand -hex 32                       # keep this; it goes to GitHub too
   npm run cf -- secret put SCRAPER_TOKEN
   npm run deploy
   ```
4. **Cloudflare Access** (Zero Trust dashboard, free up to 50 users)
   - Settings → Authentication: add **Google** as a login method.
   - Workers & Pages → flights → Settings → Domains & Routes → workers.dev:
     **enable Cloudflare Access**. This creates an Access application.
   - On that application:
     - Policy "Family": Action *Allow*, Include *Emails*: each family address.
     - Policy "Scraper": Action *Service Auth*, Include *Service Token*: a
       new token (Access → Service Auth → Create). Save its ID and secret.
   - Copy the application's **AUD tag** and your **team domain**
     (`<team>.cloudflareaccess.com`) into `wrangler.jsonc` as
     `ACCESS_AUD` / `ACCESS_TEAM_DOMAIN`, then `npm run deploy` again.
   - Put the same family emails, comma-separated, in the `ALLOWED_EMAILS`
     secret (`npm run cf -- secret put ALLOWED_EMAILS`). It's a secret so the
     public repo has no family addresses. The Worker checks both lists, so a
     mistake in one fails closed.
5. **GitHub** (public repo, so Actions minutes are unlimited). Add repository
   secrets: `FLIGHTS_API` (the workers.dev URL), `SCRAPER_TOKEN`,
   `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`, and optionally
   `SERPAPI_KEY` (free account at serpapi.com). Nothing secret is in the repo.
6. Run **Fetch fares** once by hand (Actions → Fetch fares → Run workflow) to
   check it end to end.

## Phones

- **Android:** open the site in Chrome, tap *Turn on notifications*.
  Optionally *Add to Home screen*.
- **iPhone/iPad (iOS 16.4+):** Safari → Share → *Add to Home Screen*, open
  Flights from the Home Screen, sign in, then tap *Turn on notifications*.
  iOS only delivers web push to Home Screen apps, and the page says so.

## Limits worth knowing

- The scraper is unofficial and against Google's terms. If Google changes its
  pages or blocks GitHub's IPs, runs fall back to SerpApi until its monthly
  budget runs out, then lookups fail and are retried. A run stops after two
  blocks in a row.
- A continent search takes hours: it checks every major airport there (Europe
  has 252), and lookups are spaced 2–5 seconds apart so Google doesn't
  notice. The form shows an estimate before you search, and refuses anything
  over 4,000 lookups.
- The airport picker's list is `worker/public/airports.json`, built from
  [OurAirports](https://ourairports.com/data/) (public domain) by
  `worker/scripts/airports.mjs`; its header says how to rebuild it.
- Default buddy-pass cities are DEN, LAX, LAS, PHX, SFO, SEA, ORD, ATL. The
  app drops any city Southwest doesn't fly nonstop from home on that day.
- Prices are per person for 1 adult, multiplied by travelers. Google
  sometimes prices groups differently.
