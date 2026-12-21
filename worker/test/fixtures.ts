import type { DateRule, FareOption, SearchParams, Segment } from '../src/types';

export function seg(from: string, to: string, dep: string, arr: string, durationMin: number, airline = 'DL', flightNo = '100'): Segment {
  return { from, to, dep, arr, durationMin, airline, flightNo };
}

export function opt(price: number, segments: Segment[], airlines = ['Delta']): FareOption {
  return { price, airlines, segments };
}

/** A one-segment fare departing at `dep`, for tests that only care about price and time. */
export function nonstop(price: number, from: string, to: string, dep: string, durationMin = 600): FareOption {
  const arr = new Date(Date.parse(`${dep}:00Z`) + durationMin * 60000).toISOString().slice(0, 16);
  return opt(price, [seg(from, to, dep, arr, durationMin)]);
}

export function southwest(from: string, to: string, dep: string, arr: string): FareOption {
  return opt(99, [seg(from, to, dep, arr, 90, 'WN', '1234')], ['Southwest']);
}

export function exact(date: string, flex = 0, weekdays: number[] = []): DateRule {
  return { mode: 'exact', date, flex, weekdays };
}

export function params(over: Partial<SearchParams> = {}): SearchParams {
  return {
    name: 'Test',
    home: 'SLC',
    originPicks: ['SLC'],
    destinationPicks: ['MAN'],
    origins: ['SLC'],
    destinations: ['MAN'],
    hubs: ['DEN'],
    tripType: 'rt',
    leave: exact('2027-04-10'),
    ret: exact('2027-04-20'),
    minNights: null,
    maxNights: null,
    maxStops: null,
    maxHours: null,
    travelers: 2,
    buddyPass: true,
    // Tests of one placement name it; this keeps older tests on the standby first that they were written for.
    standby: ['first'],
    targetPrice: null,
    watch: false,
    ...over,
  };
}
