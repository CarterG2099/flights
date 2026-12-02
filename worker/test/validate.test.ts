import { describe, expect, it } from 'vitest';
import { DEFAULT_HUBS } from '../src/config';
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
    [{ ...ok, origins: ['SALT'] }, 'SALT is not a 3-letter airport code'],
    [{ ...ok, origins: 'SLC' }, 'From must be a list of airport codes'],
    [{ ...ok, origins: [] }, 'Add at least one airport to fly from'],
    [{ ...ok, destinations: [] }, 'Add a destination airport or region'],
    [{ ...ok, regions: ['mars'] }, 'Unknown region mars'],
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

  it('refuses a search too big to finish in a day', () => {
    // 14 origins + 8 default hubs = 22 starting points, times 73 airports for anywhere = 1606.
    const origins = ['SLC', 'BOI', 'PVU', 'OGD', 'IDA', 'TWF', 'SGU', 'JAC', 'BZN', 'MSO', 'GEG', 'RNO', 'SMF', 'FAT'];
    expect(error({ ...ok, origins, regions: ['anywhere'], buddyPass: true })).toMatch(/limit is 1500/);
  });
});
