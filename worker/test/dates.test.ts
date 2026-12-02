import { describe, expect, it } from 'vitest';
import { addDays, datePairs, datesFor, daysBetween, refinePairs, samplesPerRoute, spread, weekday } from '../src/dates';
import { exact, params } from './fixtures';

const TODAY = '2027-01-01';
const SAT = 6;
const SUN = 0;

describe('day math', () => {
  it('adds days across month and year ends', () => {
    expect(addDays('2027-01-31', 1)).toBe('2027-02-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(daysBetween('2027-02-27', '2027-03-01')).toBe(2);
    expect(daysBetween('2028-02-27', '2028-03-01')).toBe(3);
  });

  it('knows the day of the week', () => {
    expect(weekday('2027-04-10')).toBe(SAT);
    expect(weekday('2027-04-11')).toBe(SUN);
  });
});

describe('datesFor', () => {
  it('spreads an exact date by ± days', () => {
    expect(datesFor(exact('2027-04-10', 1))).toEqual(['2027-04-09', '2027-04-10', '2027-04-11']);
    expect(datesFor(exact('2027-04-10'))).toEqual(['2027-04-10']);
  });

  it('lists every day of a range, ends included', () => {
    const d = datesFor({ mode: 'range', start: '2027-02-27', end: '2027-03-02', weekdays: [] });
    expect(d).toEqual(['2027-02-27', '2027-02-28', '2027-03-01', '2027-03-02']);
  });

  it('lists whole months in order, whatever order they were picked, with real month lengths', () => {
    const d = datesFor({ mode: 'months', months: ['2028-02', '2027-12'], weekdays: [] });
    expect(d).toHaveLength(31 + 29);
    expect(d[0]).toBe('2027-12-01');
    expect(d[30]).toBe('2027-12-31');
    expect(d[d.length - 1]).toBe('2028-02-29');
  });

  it('keeps only the chosen weekdays', () => {
    const d = datesFor({ mode: 'months', months: ['2027-04'], weekdays: [SAT] });
    expect(d).toEqual(['2027-04-03', '2027-04-10', '2027-04-17', '2027-04-24']);
    expect(datesFor(exact('2027-04-10', 3, [SUN]))).toEqual(['2027-04-11']);
  });
});

describe('datePairs', () => {
  it('pairs Saturday leaves with the Sunday after them for weekend trips', () => {
    const p = params({
      leave: { mode: 'months', months: ['2027-04'], weekdays: [SAT] },
      ret: { mode: 'months', months: ['2027-04', '2027-05'], weekdays: [SUN] },
      maxNights: 2,
    });
    expect(datePairs(p, TODAY)).toEqual([
      { depart: '2027-04-03', ret: '2027-04-04' },
      { depart: '2027-04-10', ret: '2027-04-11' },
      { depart: '2027-04-17', ret: '2027-04-18' },
      { depart: '2027-04-24', ret: '2027-04-25' },
    ]);
  });

  it('crosses independent ± days on leave and return', () => {
    const p = params({ leave: exact('2027-04-10', 1), ret: exact('2027-04-20', 1) });
    expect(datePairs(p, TODAY)).toHaveLength(9);
  });

  it('needs at least one night, and keeps inside the nights range', () => {
    const p = params({ leave: exact('2027-04-10', 3), ret: exact('2027-04-10', 3), minNights: 2, maxNights: 3 });
    const pairs = datePairs(p, TODAY);
    expect(pairs.length).toBeGreaterThan(0);
    for (const { depart, ret } of pairs) {
      expect(daysBetween(depart, ret!)).toBeGreaterThanOrEqual(2);
      expect(daysBetween(depart, ret!)).toBeLessThanOrEqual(3);
    }
    expect(datePairs(params({ leave: exact('2027-04-10'), ret: exact('2027-04-10') }), TODAY)).toEqual([]);
  });

  it('drops leave dates before today, and has no return for one way', () => {
    expect(datePairs(params({ leave: exact('2027-01-01', 2) }), TODAY).map((x) => x.depart)).toEqual(['2027-01-01', '2027-01-02', '2027-01-03']);
    expect(datePairs(params({ tripType: 'ow', ret: null, leave: exact('2027-04-10', 1) }), TODAY)).toEqual([
      { depart: '2027-04-09', ret: null },
      { depart: '2027-04-10', ret: null },
      { depart: '2027-04-11', ret: null },
    ]);
  });
});

describe('sampling', () => {
  it('spreads picks evenly and takes the middle when it can only take one', () => {
    const xs = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    expect(spread(xs, 1)).toEqual([4]);
    expect(spread(xs, 3)).toEqual([1, 4, 7]);
    expect(spread(xs, 20)).toEqual(xs);
  });

  it('samples up to three pairs a route, fewer when routes are many or pairs are few', () => {
    expect(samplesPerRoute(9, 10)).toBe(3);
    expect(samplesPerRoute(2, 10)).toBe(2);
    expect(samplesPerRoute(9, 600)).toBe(2);
    expect(samplesPerRoute(9, 2268)).toBe(1);
    expect(samplesPerRoute(0, 10)).toBe(0);
  });

  it('refines at most 30 pairs per route', () => {
    const p = params({ leave: { mode: 'range', start: '2027-03-01', end: '2027-05-31', weekdays: [] }, ret: { mode: 'range', start: '2027-03-01', end: '2027-06-30', weekdays: [] } });
    expect(datePairs(p, TODAY).length).toBeGreaterThan(1000);
    expect(refinePairs(p, TODAY)).toHaveLength(30);
  });
});
