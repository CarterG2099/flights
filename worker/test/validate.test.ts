import { describe, expect, it } from 'vitest';
import { DEFAULT_HUBS } from '../src/config';
import { DATA } from '../src/places';
import { estimate, parseSearch } from '../src/validate';
import { exact } from './fixtures';

const TODAY = '2027-01-01';
const ok = { origins: ['slc'], destinations: ['man'], leave: { mode: 'exact', date: '2027-04-10' }, ret: { mode: 'exact', date: '2027-04-20' } };
const range = (start: string, end: string) => ({ mode: 'range', start, end });

function error(body: object): string {
  const r = parseSearch(body, TODAY);
  if (r.ok) throw new Error('expected an error');
  return r.error;
}

describe('parseSearch', () => {
  it('hides very slow trips unless told not to', () => {
    const on = parseSearch(ok, TODAY);
    const off = parseSearch({ ...ok, hideSlow: false }, TODAY);
    expect(on.ok && on.params.hideSlow).toBe(true);
    expect(off.ok && off.params.hideSlow).toBe(false);
  });

  it('gives an hour at the hub unless told otherwise, and refuses more than 12 hours', () => {
    const at = (hubBufferMin: unknown) => {
      const r = parseSearch({ ...ok, hubBufferMin }, TODAY);
      return r.ok ? r.params.hubBufferMin : r.error;
    };
    expect(at(undefined)).toBe(60);
    expect(at(null)).toBe(60);
    expect(at(0)).toBe(0);
    expect(at(180)).toBe(180);
    expect(at(721)).toBe('Time at the hub must be 0 to 720 minutes');
    expect(at(-1)).toBe('Time at the hub must be 0 to 720 minutes');
  });

  it('fills defaults and uppercases airports', () => {
    const r = parseSearch(ok, TODAY);
    expect(r.ok && r.params).toMatchObject({
      originPicks: ['SLC'],
      destinationPicks: ['MAN'],
      origins: ['SLC'],
      destinations: ['MAN'],
      home: 'SLC',
      hubs: DEFAULT_HUBS,
      tripType: 'rt',
      leave: exact('2027-04-10'),
      ret: exact('2027-04-20'),
      minNights: null,
      maxNights: null,
      travelers: 1,
      buddyPass: false,
      maxStops: null,
      name: 'SLC to MAN',
    });
  });

  it('accepts buddy pass with no origins of your own', () => {
    expect(parseSearch({ ...ok, origins: [], buddyPass: true }, TODAY).ok).toBe(true);
  });

  it.each([
    [{ ...ok, origins: ['SALT'] }, "SALT isn't an airport code or a place we know"],
    [{ ...ok, destinations: ['country:XX'] }, "country:XX isn't an airport code or a place we know"],
    [{ ...ok, destinations: ['constructor'] }, "constructor isn't an airport code or a place we know"],
    [{ ...ok, origins: 'SLC' }, 'From must be a list of airports or places'],
    [{ ...ok, origins: [] }, 'Add at least one airport to fly from'],
    [{ ...ok, destinations: [] }, 'Add a destination airport or place'],
    [{ ...ok, hubs: ['state:US-CO'] }, 'state:US-CO is not a 3-letter airport code'],
    [{ ...ok, leave: undefined }, 'Pick when to leave'],
    [{ ...ok, leave: { mode: 'someday' } }, 'Pick when to leave'],
    [{ ...ok, ret: undefined }, 'Pick when to return'],
    [{ ...ok, leave: { mode: 'exact', date: '2026-12-31' } }, 'The leave dates are all in the past'],
    [{ ...ok, leave: { mode: 'exact', date: 'soon' } }, 'Pick a leave date'],
    [{ ...ok, leave: { mode: 'exact', date: '2027-02-30' } }, 'Pick a leave date'],
    [{ ...ok, leave: { mode: 'exact', date: '2027-04-10', flex: 4 } }, '± days must be 0 to 3'],
    [{ ...ok, leave: { mode: 'exact', date: '2027-04-10', weekdays: [7] } }, 'Pick leave days of the week from Sunday to Saturday'],
    [{ ...ok, leave: { mode: 'exact', date: '2027-04-10', weekdays: [1] } }, 'No leave dates fall on those days of the week'],
    [{ ...ok, ret: { mode: 'range', start: '2027-04-20' } }, 'Pick the first and last return dates'],
    [{ ...ok, ret: range('2027-05-01', '2027-04-20') }, 'The last return date is before the first'],
    [{ ...ok, leave: range('2027-01-02', '2028-01-04') }, 'Keep the leave dates within a year'],
    [{ ...ok, leave: { mode: 'months', months: [] } }, 'Pick at least one leave month'],
    [{ ...ok, leave: { mode: 'months', months: ['2027-13'] } }, 'Pick at least one leave month'],
    [{ ...ok, leave: { mode: 'months', months: Array.from({ length: 14 }, (_, i) => `20${27 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`) } }, 'Pick at most 13 leave months'],
    [{ ...ok, minNights: 0 }, 'Nights must be 1 to 365'],
    [{ ...ok, minNights: 9, maxNights: 3 }, 'Fewest nights is more than most nights'],
    [{ ...ok, ret: { mode: 'exact', date: '2027-04-01' } }, 'No return date comes after a leave date with those nights. Check the dates.'],
    [{ ...ok, minNights: 20 }, 'No return date comes after a leave date with those nights. Check the dates.'],
    [{ ...ok, maxStops: 3 }, 'Max stops must be 0, 1, or 2'],
    [{ ...ok, travelers: 10 }, 'Travelers must be 1 to 9'],
    [{ ...ok, targetPrice: 1.5 }, 'Target price must be a whole dollar amount'],
  ])('rejects %j', (body, message) => {
    expect(error(body)).toBe(message);
  });

  it('ignores the return and nights for one way', () => {
    const r = parseSearch({ ...ok, tripType: 'ow', ret: 'whatever', minNights: 'x' }, TODAY);
    expect(r.ok && [r.params.ret, r.params.minNights, r.params.maxNights]).toEqual([null, null, null]);
  });

  it('takes a weekend-trips search, with weekdays tidied', () => {
    const r = parseSearch(
      { ...ok, leave: { mode: 'months', months: ['2027-04', '2027-03', '2027-03'], weekdays: [6, 5, 6] }, ret: { mode: 'months', months: ['2027-03', '2027-04'], weekdays: [0] }, maxNights: 2 },
      TODAY,
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.params.leave).toEqual({ mode: 'months', months: ['2027-03', '2027-04'], weekdays: [5, 6] });
    expect(r.params.maxNights).toBe(2);
  });

  it('accepts dates that are partly past, since the past ones are just skipped', () => {
    expect(parseSearch({ ...ok, leave: { mode: 'exact', date: '2027-01-01', flex: 3 } }, TODAY).ok).toBe(true);
  });

  it('estimates the samples, the refine pass, and the date combinations', () => {
    const r = parseSearch({ ...ok, leave: { mode: 'exact', date: '2027-04-10', flex: 2 }, ret: { mode: 'exact', date: '2027-04-20', flex: 2 } }, TODAY);
    if (!r.ok) throw new Error(r.error);
    // One route (buddy pass off), 25 pairs: 3 sampled, all 25 refined, so 22 more.
    expect(estimate(r.params, TODAY)).toEqual({ lookups: 3, pairs: 25, samples: 3, refine: 25, later: 22 });
  });

  it('expands places into airports and keeps what was picked', () => {
    const r = parseSearch({ ...ok, origins: ['state:US-UT', 'BOI'], destinations: ['country:IT', 'man', 'FCO'] }, TODAY);
    if (!r.ok) throw new Error(r.error);
    const italy = DATA.places['country:IT']!.airports;
    expect(r.params.originPicks).toEqual(['state:US-UT', 'BOI']);
    expect(r.params.origins).toEqual(['SLC', 'BOI']);
    expect(r.params.destinationPicks).toEqual(['country:IT', 'MAN', 'FCO']);
    // FCO is in Italy too, so it's only searched once.
    expect(r.params.destinations).toEqual([...italy, 'MAN']);
    expect(r.params.name).toBe('Utah to Italy, MAN, FCO');
  });

  it('drops a pick made twice', () => {
    const r = parseSearch({ ...ok, destinations: ['MAN', 'man', 'continent:EU', 'continent:EU'] }, TODAY);
    expect(r.ok && r.params.destinationPicks).toEqual(['MAN', 'continent:EU']);
  });

  it('tries standby everywhere unless told where, in the usual order, and refuses anything else', () => {
    const at = (standby: unknown, buddyPass = true) => {
      const r = parseSearch({ ...ok, buddyPass, standby }, TODAY);
      return r.ok ? r.params.standby : r.error;
    };
    expect(at(undefined)).toEqual(['first', 'middle', 'last', 'whole']);
    expect(at(['whole', 'first'])).toEqual(['first', 'whole']);
    expect(at(['sideways'])).toBe('Standby can go first, middle, last, whole');
    expect(at('first')).toBe('Standby can go first, middle, last, whole');
    expect(at([])).toBe('Pick at least one place for the Southwest standby to go');
    expect(at([], false)).toEqual([]);
  });

  it('allows a whole continent with buddy pass on', () => {
    // Asia, the biggest: 416 airports times home + 8 default hubs, under the 4,000 limit.
    const r = parseSearch({ ...ok, destinations: ['continent:AS'], buddyPass: true }, TODAY);
    expect(r.ok).toBe(true);
  });

  it('refuses a search too big to finish in a day', () => {
    // Asia and Europe: 668 airports times 9 starting points is over 4,000.
    expect(error({ ...ok, destinations: ['continent:AS', 'continent:EU'], buddyPass: true })).toMatch(/limit is 4000/);
  });
});
