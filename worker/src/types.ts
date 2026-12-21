export type TripType = 'rt' | 'ow';

/**
 * Where a buddy-pass trip flies Southwest standby: first (home to a hub, then
 * a ticket on), middle (a ticket to one hub, standby to another, a ticket on),
 * last (a ticket to a hub, then standby to the destination), or the whole way.
 */
export type Placement = 'first' | 'middle' | 'last' | 'whole';

/**
 * Which days a leave or return can be. `weekdays` (0 = Sunday) narrows any
 * mode to those days; empty means every day.
 */
export type DateRule =
  | { mode: 'exact'; date: string; flex: number; weekdays: number[] }
  | { mode: 'range'; start: string; end: string; weekdays: number[] }
  | { mode: 'months'; months: string[]; weekdays: number[] };

export interface SearchParams {
  name: string;
  /** Where buddy-pass trips start and end. */
  home: string;
  /** What was picked for From: airport codes and place keys like "state:US-UT". */
  originPicks: string[];
  /** What was picked for To: airport codes, place keys, or "anywhere". */
  destinationPicks: string[];
  /** Airports you'd buy a ticket from directly: originPicks expanded. */
  origins: string[];
  /** destinationPicks expanded. */
  destinations: string[];
  /** Southwest cities where the standby flight meets a paid one. */
  hubs: string[];
  tripType: TripType;
  leave: DateRule;
  /** Null for one way. */
  ret: DateRule | null;
  /** Nights between leaving and coming back; null is no limit. */
  minNights: number | null;
  maxNights: number | null;
  maxStops: number | null;
  maxHours: number | null;
  /** Leave out trips over twice the route's fastest or with more than one overnight layover. Older searches lack it, and count as on. */
  hideSlow?: boolean;
  /** Minutes at the hub between the standby and the paid flight, both ways. Older searches lack it, and get HUB_BUFFER_MIN. */
  hubBufferMin?: number;
  travelers: number;
  buddyPass: boolean;
  /** Where in a trip the Southwest standby flight can go. Older searches lack it, and get every placement. */
  standby?: Placement[];
  /** Per-person price that should always trigger an alert on a watch. */
  targetPrice: number | null;
  watch: boolean;
}

/** One Google Flights query. Its key is shared, so two searches never fetch the same thing twice. */
export interface Lookup {
  /** 'back' asks for the flights home after picking the outbound named in `via`. */
  kind: TripType | 'back';
  from: string;
  to: string;
  date: string;
  ret: string | null;
  maxStops: number | null;
  airline: string | null;
  /** For 'back': the outbound's flights, like "DL835 LA2483". */
  via?: string;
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
  /** The earliest standby flights that fit the time at the hub, so later ones are left to fall back on; null when the times aren't known. */
  suggested: Segment[] | null;
  /** Later Southwest flights that still fit if you're bumped from the suggested one; null when the times aren't known. */
  backups: number | null;
  /** How likely standby leaves you stuck: safe, tight or risky. */
  risk: 'safe' | 'tight' | 'risky';
  /** Cheapest Southwest ticket that day, per person: what it costs to buy a seat if standby fails. */
  backupPrice: number | null;
}

/** A ticket bought on one route. For round trips the price covers both ways. */
export interface PaidPart {
  kind: 'paid';
  from: string;
  to: string;
  date: string;
  ret: string | null;
  perPerson: number;
  airlines: string[];
  segments: Segment[];
  /** The flights home on this ticket, once fetched. */
  returnSegments: Segment[] | null;
  googleUrl: string;
}

/** Southwest standby on a buddy pass, `from` to `to` going and back again coming home. */
export interface StandbyPart {
  kind: 'standby';
  from: string;
  to: string;
  out: BuddyLeg;
  back: BuddyLeg | null;
}

export type TripPart = PaidPart | StandbyPart;

export interface Itinerary {
  kind: 'cash' | 'buddy';
  /** Where the standby goes; null for a ticket bought direct. */
  placement: Placement | null;
  /** Where the trip starts: one of your airports, or home for a standby first. */
  from: string;
  to: string;
  depart: string;
  ret: string | null;
  perPerson: number;
  total: number;
  airlines: string[];
  /** Stops going out, counting each change between standby and a ticket. */
  stops: number;
  durationMin: number;
  /** Every flight going out in order, standby included once its times are known. */
  segments: Segment[];
  /** Every flight home in order, once all of them are known; null on one-way trips and until then. */
  returnSegments: Segment[] | null;
  /** The tickets and the standby, in the order you fly them going out. */
  parts: TripPart[];
  /** Total saved against the cheapest ticket to the same destination from one of your own airports; null when there is none. */
  savings: number | null;
  /** The cheapest trip on the same flights search that "hide very slow trips" left out, when it costs less per person. */
  hiddenCheaper: { perPerson: number; durationMin: number } | null;
  /** When the oldest fare or Southwest schedule this trip rests on was fetched (ms); null for older saved results. */
  fetchedAt: number | null;
  googleUrl: string;
}
