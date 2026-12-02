import type { FareOption, SearchParams, Segment } from '../src/types';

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

export function params(over: Partial<SearchParams> = {}): SearchParams {
  return {
    name: 'Test',
    home: 'SLC',
    originPicks: ['SLC'],
    destinationPicks: ['MAN'],
    origins: ['SLC'],
    destinations: ['MAN'],
    hubs: ['DEN'],
    departDate: '2027-04-10',
    flexDays: 0,
    tripType: 'rt',
    nights: 10,
    maxStops: null,
    maxHours: null,
    travelers: 2,
    buddyPass: true,
    targetPrice: null,
    watch: false,
    ...over,
  };
}
