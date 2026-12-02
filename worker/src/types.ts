export type TripType = 'rt' | 'ow';

export interface SearchParams {
  name: string;
  /** Where buddy-pass trips start and end. */
  home: string;
  /** Airports you'd buy a ticket from directly (drive there, or live there). */
  origins: string[];
  destinations: string[];
  regions: string[];
  /** Southwest cities to try flying standby to before the paid flight. */
  hubs: string[];
  departDate: string;
  flexDays: number;
  tripType: TripType;
  nights: number;
  maxStops: number | null;
  maxHours: number | null;
  travelers: number;
  buddyPass: boolean;
  /** Per-person price that should always trigger an alert on a watch. */
  targetPrice: number | null;
  watch: boolean;
}

/** One Google Flights query. Its key is shared, so two searches never fetch the same thing twice. */
export interface Lookup {
  kind: TripType;
  from: string;
  to: string;
  date: string;
  ret: string | null;
  maxStops: number | null;
  airline: string | null;
}

export interface Segment {
  from: string;
  to: string;
  /** Local time at the departure airport, `YYYY-MM-DDTHH:MM`. */
  dep: string;
  /** Local time at the arrival airport. */
  arr: string;
  durationMin: number;
  airline: string;
  flightNo: string;
}

/** One bookable option. For round trips the price is the whole round trip and the segments are the outbound leg. */
export interface FareOption {
  price: number;
  airlines: string[];
  segments: Segment[];
}

export interface BuddyLeg {
  date: string;
  /** Southwest flights that day; more flights means better standby odds. */
  flights: number;
  /** True when the standby flight is the day before (or after, coming home). */
  offDay: boolean;
  /** Latest same-day standby flight that still leaves the connection buffer. */
  suggested: Segment | null;
}

export interface Itinerary {
  kind: 'cash' | 'buddy';
  from: string;
  to: string;
  depart: string;
  ret: string | null;
  perPerson: number;
  total: number;
  airlines: string[];
  stops: number;
  durationMin: number;
  segments: Segment[];
  buddy: { hub: string; out: BuddyLeg; back: BuddyLeg | null } | null;
  /** Total saved against the cheapest trip bought straight from one of your own airports. */
  savings: number | null;
  googleUrl: string;
}
