import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLAIM_TIMEOUT_MS, SERPAPI_MONTHLY_CAP, WATCH_INTERVAL_MS } from '../src/config';
import { claimWork, createSearch, deleteSearch, getSearch, ingest, progress, type LookupResult } from '../src/store';
import type { FareOption, Itinerary, Lookup } from '../src/types';
import { exact, nonstop, params, southwest } from './fixtures';

const T0 = Date.parse('2027-01-01T12:00:00Z');
const OWNER = 'carter@example.com';

beforeEach(async () => {
  await env.DB.batch(
    ['searches', 'search_lookups', 'lookups', 'push_subscriptions', 'serpapi_usage'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

/** Stands in for the scraper: claims a batch and answers every lookup with `answer`. */
async function scrape(now: number, answer: (l: Lookup) => FareOption[] | null, serpapiCalls = 0) {
  const work = await claimWork(env.DB, 500, now);
  const results: LookupResult[] = work.lookups.map((l) => {
    const options = answer(l);
    return options === null ? { key: l.key, ok: false } : { key: l.key, ok: true, source: 'scraper', options };
  });
  const notices = await ingest(env.DB, results, serpapiCalls, now);
  return { work, notices: [...work.notices, ...notices] };
}

/** Fares for the Manchester example: SLC is expensive, Denver is cheap, Southwest flies SLC<->DEN every day. */
function manchester(denPrice = 600) {
  return (l: Lookup): FareOption[] => {
    if (l.airline === 'WN') {
      return [southwest(l.from, l.to, `${l.date}T07:00`, `${l.date}T08:30`)];
    }
    const price = l.from === 'DEN' ? denPrice : 1400;
    return [nonstop(price, l.from, l.to, `${l.date}T16:00`)];
  };
}

async function results(id: string): Promise<Itinerary[]> {
  const s = await getSearch(env.DB, id);
  return JSON.parse(s!.results ?? '[]') as Itinerary[];
}

describe('a search from start to finish', () => {
  it('samples dates, then the rest and Southwest schedules, then ranks the buddy trip first', async () => {
    const { id, notices: atStart } = await createSearch(env.DB, OWNER, params({ leave: exact('2027-04-10', 2) }), T0);
    expect(atStart).toEqual([]);
    expect((await getSearch(env.DB, id))!.phase).toBe(1);

    const first = await scrape(T0, manchester());
    // Three sample leave dates (the 8th, 10th, and 12th) on each of the two routes.
    expect(first.work.lookups.map((l) => `${l.from}>${l.to}@${l.date}`).sort()).toEqual([
      'DEN>MAN@2027-04-08', 'DEN>MAN@2027-04-10', 'DEN>MAN@2027-04-12',
      'SLC>MAN@2027-04-08', 'SLC>MAN@2027-04-10', 'SLC>MAN@2027-04-12',
    ]);
    expect(first.notices).toEqual([]);
    expect((await getSearch(env.DB, id))!.phase).toBe(2);

    const second = await scrape(T0, manchester());
    expect(second.work.lookups.some((l) => l.airline === 'WN')).toBe(true);
    expect(second.work.lookups.filter((l) => l.airline === null).map((l) => l.date).sort()).toEqual([
      '2027-04-09', '2027-04-09', '2027-04-11', '2027-04-11',
    ]);
    expect(second.notices).toEqual([
      { owner: OWNER, title: 'Results ready: Test', body: 'Cheapest is $600 per person.', url: `/#/search/${id}` },
    ]);

    const s = await getSearch(env.DB, id);
    expect(s).toMatchObject({ status: 'done', best_per_person: 600, alerted_per_person: 600, last_run_at: T0 });
    const [best] = await results(id);
    expect(best).toMatchObject({ kind: 'buddy', from: 'DEN', total: 1200, savings: 1600 });
    expect(await progress(env.DB, id)).toEqual({ done: expect.any(Number), total: expect.any(Number) });
    const pr = await progress(env.DB, id);
    expect(pr.done).toBe(pr.total);
  });

  it('reuses fares another search fetched recently and finishes without the scraper', async () => {
    await createSearch(env.DB, OWNER, params(), T0);
    await scrape(T0, manchester());
    await scrape(T0, manchester());

    const again = await createSearch(env.DB, 'mom@example.com', params({ name: 'Mom' }), T0 + 60_000);
    expect(again.notices).toHaveLength(1);
    expect(again.notices[0]!.owner).toBe('mom@example.com');
    expect((await getSearch(env.DB, again.id))!.status).toBe('done');
    expect((await claimWork(env.DB, 500, T0 + 60_000)).lookups).toEqual([]);
  });

  it('gives up on a lookup after three failures so the search still finishes', async () => {
    const { id } = await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    for (let i = 0; i < 2; i++) {
      await scrape(T0, () => null);
      expect((await getSearch(env.DB, id))!.status).toBe('running');
    }
    const last = await scrape(T0, () => null);
    expect(last.notices[0]!.body).toBe('No flights matched. Try looser limits or more dates.');
    expect((await getSearch(env.DB, id))!.status).toBe('done');
  });

  describe('a route Google lists no fares for', () => {
    // SLC and BOI to MAN and LHR: four routes, one date each.
    const twoByTwo = () => params({ buddyPass: false, origins: ['SLC', 'BOI'], destinations: ['MAN', 'LHR'] });
    type Row = { status: string; attempts: number; result: string | null; fetched_at: number | null };
    const row = async (key: string) => (await env.DB.prepare('SELECT status, attempts, result, fetched_at FROM lookups WHERE key = ?').bind(key).first<Row>())!;

    /** Claims everything once and returns a key per route, e.g. `keys['SLC>MAN']`. */
    async function claimAll(now = T0): Promise<Record<string, string>> {
      const keys: Record<string, string> = {};
      for (const l of (await claimWork(env.DB, 500, now)).lookups) keys[`${l.from}>${l.to}`] = l.key;
      return keys;
    }
    const fares = (key: string, from: string, to: string): LookupResult => ({ key, ok: true, source: 'scraper', options: [nonstop(900, from, to, '2027-04-10T12:00')] });
    const empty = (key: string): LookupResult => ({ key, ok: false, noFares: true });

    it('is recorded as no flights at once when neither airport has fares anywhere yet', async () => {
      await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      await ingest(env.DB, [empty(k['BOI>MAN']!)], 0, T0);
      expect(await row(k['BOI>MAN']!)).toMatchObject({ status: 'failed', attempts: 1, result: '[]', fetched_at: T0 });
    });

    it('is recorded as no flights at once when only one of its airports has fares', async () => {
      await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      await ingest(env.DB, [fares(k['SLC>MAN']!, 'SLC', 'MAN')], 0, T0);
      await ingest(env.DB, [empty(k['BOI>MAN']!), empty(k['SLC>LHR']!)], 0, T0);
      expect((await row(k['BOI>MAN']!)).status).toBe('failed'); // MAN sells, BOI doesn't yet
      expect((await row(k['SLC>LHR']!)).status).toBe('failed'); // SLC sells, LHR doesn't yet
    });

    it('is retried, up to three tries, when both its airports have fares on other routes', async () => {
      await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      await ingest(env.DB, [fares(k['SLC>MAN']!, 'SLC', 'MAN'), fares(k['BOI>LHR']!, 'BOI', 'LHR')], 0, T0);
      await ingest(env.DB, [empty(k['SLC>LHR']!)], 0, T0);
      expect(await row(k['SLC>LHR']!)).toMatchObject({ status: 'queued', attempts: 1 });
      for (let i = 0; i < 2; i++) {
        await claimWork(env.DB, 500, T0);
        await ingest(env.DB, [empty(k['SLC>LHR']!)], 0, T0);
      }
      expect(await row(k['SLC>LHR']!)).toMatchObject({ status: 'failed', attempts: 3, result: '[]' });
      // Three tries is the most it ever gets, even if more fares turn up.
      await ingest(env.DB, [fares(k['BOI>MAN']!, 'BOI', 'MAN')], 0, T0);
      expect(await row(k['SLC>LHR']!)).toMatchObject({ status: 'failed', attempts: 3 });
    });

    it('does not count an answer that came back with no flights as fares', async () => {
      await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      const none = (key: string): LookupResult => ({ key, ok: true, source: 'scraper', options: [] });
      await ingest(env.DB, [none(k['SLC>MAN']!), none(k['BOI>LHR']!), empty(k['SLC>LHR']!)], 0, T0);
      expect((await row(k['SLC>LHR']!)).status).toBe('failed');
    });

    it('counts fares that arrive in the same batch', async () => {
      await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      await ingest(env.DB, [empty(k['SLC>LHR']!), fares(k['SLC>MAN']!, 'SLC', 'MAN'), fares(k['BOI>LHR']!, 'BOI', 'LHR')], 0, T0);
      expect(await row(k['SLC>LHR']!)).toMatchObject({ status: 'queued', attempts: 1 });
    });

    it('goes back in the queue when fares turn up later for both its airports', async () => {
      await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      await ingest(env.DB, [empty(k['BOI>MAN']!)], 0, T0);
      await ingest(env.DB, [fares(k['SLC>MAN']!, 'SLC', 'MAN')], 0, T0 + 1000);
      expect((await row(k['BOI>MAN']!)).status).toBe('failed'); // only MAN has fares so far
      await ingest(env.DB, [fares(k['BOI>LHR']!, 'BOI', 'LHR')], 0, T0 + 2000);
      expect(await row(k['BOI>MAN']!)).toMatchObject({ status: 'queued', attempts: 1, result: null, fetched_at: null });
      expect((await claimWork(env.DB, 500, T0 + 3000)).lookups.map((l) => l.key)).toContain(k['BOI>MAN']);
    });

    it('waits for both airports whichever turns up first', async () => {
      await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      await ingest(env.DB, [empty(k['BOI>MAN']!)], 0, T0);
      await ingest(env.DB, [fares(k['BOI>LHR']!, 'BOI', 'LHR')], 0, T0 + 1000);
      expect((await row(k['BOI>MAN']!)).status).toBe('failed'); // only BOI has fares so far
      await ingest(env.DB, [fares(k['SLC>MAN']!, 'SLC', 'MAN')], 0, T0 + 2000);
      expect((await row(k['BOI>MAN']!)).status).toBe('queued');
    });

    it('is not reopened for a search that has already finished', async () => {
      // Other dates, so the later search doesn't share this lookup.
      const first = await createSearch(env.DB, OWNER, params({ buddyPass: false, origins: ['BOI'], destinations: ['MAN'], leave: exact('2027-05-01'), ret: exact('2027-05-10') }), T0);
      const k = await claimAll();
      await ingest(env.DB, [empty(k['BOI>MAN']!)], 0, T0);
      expect((await getSearch(env.DB, first.id))!.status).toBe('done');
      await createSearch(env.DB, OWNER, twoByTwo(), T0 + 1000);
      const k2 = await claimAll(T0 + 1000);
      await ingest(env.DB, [fares(k2['SLC>MAN']!, 'SLC', 'MAN'), fares(k2['BOI>LHR']!, 'BOI', 'LHR')], 0, T0 + 2000);
      expect((await row(k['BOI>MAN']!)).status).toBe('failed');
    });

    it('keeps three tries for other failures', async () => {
      await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      await ingest(env.DB, [{ key: k['BOI>MAN']!, ok: false }], 0, T0);
      expect(await row(k['BOI>MAN']!)).toMatchObject({ status: 'queued', attempts: 1 });
    });
  });

  it('sends a failed lookup to the back of the queue, so the next run starts on fresh ones', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false, destinations: ['MAN', 'LHR', 'CDG'] }), T0);
    const first = await claimWork(env.DB, 1, T0);
    await ingest(env.DB, [{ key: first.lookups[0]!.key, ok: false }], 0, T0 + 1000);
    const next = await claimWork(env.DB, 3, T0 + 2000);
    expect(next.lookups.map((l) => l.key)).toHaveLength(3);
    expect(next.lookups[2]!.key).toBe(first.lookups[0]!.key);
  });

  it('hands a claimed lookup out again only after the claim times out', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    expect((await claimWork(env.DB, 500, T0)).lookups).toHaveLength(1);
    expect((await claimWork(env.DB, 500, T0 + CLAIM_TIMEOUT_MS - 1)).lookups).toHaveLength(0);
    expect((await claimWork(env.DB, 500, T0 + CLAIM_TIMEOUT_MS + 1)).lookups).toHaveLength(1);
  });

  it('respects the batch size', async () => {
    await createSearch(env.DB, OWNER, params({ destinations: ['MAN', 'LHR', 'CDG'] }), T0);
    expect((await claimWork(env.DB, 2, T0)).lookups).toHaveLength(2);
    expect((await claimWork(env.DB, 2, T0)).lookups).toHaveLength(2);
    expect((await claimWork(env.DB, 2, T0)).lookups).toHaveLength(2);
    expect((await claimWork(env.DB, 2, T0)).lookups).toHaveLength(0);
  });

  it('deletes a search and the record of what it needed', async () => {
    const { id } = await createSearch(env.DB, OWNER, params(), T0);
    await deleteSearch(env.DB, id);
    expect(await getSearch(env.DB, id)).toBeNull();
    expect(await progress(env.DB, id)).toEqual({ done: 0, total: 0 });
  });
});

describe('watches', () => {
  async function watched(target: number | null = null) {
    const { id } = await createSearch(env.DB, OWNER, params({ watch: true, buddyPass: false, targetPrice: target }), T0);
    await scrape(T0, () => [nonstop(1000, 'SLC', 'MAN', '2027-04-10T09:00')]);
    return id;
  }
  const later = T0 + WATCH_INTERVAL_MS + 1;
  const priced = (price: number) => () => [nonstop(price, 'SLC', 'MAN', '2027-04-10T09:00')];

  it('does not re-run before the interval', async () => {
    await watched();
    expect((await claimWork(env.DB, 500, T0 + WATCH_INTERVAL_MS - 1)).lookups).toEqual([]);
  });

  it('re-runs when due and alerts on a drop of at least 5%', async () => {
    const id = await watched();
    const { notices } = await scrape(later, priced(950));
    expect(notices).toEqual([
      { owner: OWNER, title: 'Price drop: Test', body: 'Now $950 per person (was $1000).', url: `/#/search/${id}` },
    ]);
    expect((await getSearch(env.DB, id))!.alerted_per_person).toBe(950);
  });

  it('stays quiet on a smaller drop or a rise', async () => {
    const id = await watched();
    expect((await scrape(later, priced(951))).notices).toEqual([]);
    expect((await scrape(later + WATCH_INTERVAL_MS + 1, priced(1300))).notices).toEqual([]);
    expect((await getSearch(env.DB, id))!.alerted_per_person).toBe(1000);
  });

  it('alerts the first time the price reaches the target, even on a small drop', async () => {
    await watched(990);
    const { notices } = await scrape(later, priced(990));
    expect(notices.map((n) => n.title)).toEqual(['Price drop: Test']);
  });

  it('does not re-run a search that is not a watch', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    await scrape(T0, priced(1000));
    expect((await claimWork(env.DB, 500, later)).lookups).toEqual([]);
  });
});

describe('SerpApi budget', () => {
  it('counts backup calls against this month only', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    await scrape(T0, () => [], 3);
    expect((await claimWork(env.DB, 1, T0)).serpapiRemaining).toBe(SERPAPI_MONTHLY_CAP - 3);
    expect((await claimWork(env.DB, 1, Date.parse('2027-02-01T00:00:00Z'))).serpapiRemaining).toBe(SERPAPI_MONTHLY_CAP);
  });
});
