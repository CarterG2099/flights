import { describe, expect, it } from 'vitest';
import { DEFAULT_HUBS } from '../src/config';
import { DATA } from '../src/places';
import { parseSearch } from '../src/validate';

const TODAY = '2027-01-01';
const ok = { origins: ['slc'], destinations: ['man'], departDate: '2027-04-10', nights: 10 };

function error(body: object): string {
  const r = parseSearch(body, TODAY);
  if (r.ok) throw new Error('expected an error');
  return r.error;
}

describe('parseSearch', () => {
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
      flexDays: 0,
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
    [{ ...ok, departDate: '2026-12-31' }, 'Departure date is in the past'],
    [{ ...ok, departDate: 'soon' }, 'Pick a departure date'],
    [{ ...ok, flexDays: 4 }, '± days must be 0 to 3'],
    [{ ...ok, nights: 0 }, 'Nights must be 1 to 60'],
    [{ ...ok, nights: undefined }, 'Nights must be 1 to 60'],
    [{ ...ok, maxStops: 3 }, 'Max stops must be 0, 1, or 2'],
    [{ ...ok, travelers: 10 }, 'Travelers must be 1 to 9'],
    [{ ...ok, targetPrice: 1.5 }, 'Target price must be a whole dollar amount'],
  ])('rejects %j', (body, message) => {
    expect(error(body)).toBe(message);
  });

  it('does not need nights for one-way', () => {
    expect(parseSearch({ ...ok, tripType: 'ow', nights: undefined }, TODAY).ok).toBe(true);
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
