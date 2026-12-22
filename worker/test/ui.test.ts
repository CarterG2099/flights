import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module served to the browser as-is
import * as ui from '../public/ui.js';
import type { Itinerary } from '../src/types';
import { seg } from './fixtures';

describe('formatting', () => {
  it('escapes anything that could become HTML', () => {
    expect(ui.esc('<img src=x onerror="a">&\'')).toBe('&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;');
    expect(ui.esc(null)).toBe('');
  });

  it('formats money, durations, days, and clock times', () => {
    expect(ui.money(1234.4)).toBe('$1,234');
    expect(ui.duration(780)).toBe('13h');
    expect(ui.duration(95)).toBe('1h 35m');
    expect(ui.day('2027-04-10')).toBe('Sat, Apr 10');
    expect(ui.clock('2027-04-10T00:05')).toBe('12:05am');
    expect(ui.clock('2027-04-10T13:00')).toBe('1:00pm');
    expect(ui.clock('2027-04-10T12:30')).toBe('12:30pm');
  });

  it('gives a rough wait time that grows with the search', () => {
    expect(ui.eta(2)).toBe('about 3 min');
    expect(ui.eta(700)).toBe('about 9 min');
    expect(ui.eta(1400)).toBe('about 16 min');
    expect(ui.eta(4000)).toBe('about 40 min');
    expect(ui.eta(8000)).toBe('about 1.5 hours');
  });
});

describe('searchBody', () => {
  const form = {
    name: '  Spring  ',
    origins: ['SLC', 'state:US-ID', 'continent:EU'],
    destinations: ['anywhere'],
    tripType: 'rt',
    leaveMode: 'exact',
    leaveDate: '2027-04-10',
    leaveFlex: '2',
    leaveDays: ['6'],
    retMode: 'months',
    retMonths: ['2027-04'],
    retDays: [],
    minNights: '',
    maxNights: '9',
    maxStops: '',
    maxHours: '18',
    hideSlow: 'on',
    hubBufferMin: '90',
    travelers: '2',
    buddyPass: true,
    standby: ['first', 'whole'],
    home: ['SLC'],
    hubs: ['DEN', 'LAX'],
    watch: false,
    targetPrice: '500',
  };

  it('turns form text into the API body', () => {
    expect(ui.searchBody(form)).toEqual({
      name: 'Spring',
      origins: ['SLC', 'state:US-ID', 'continent:EU'],
      destinations: ['anywhere'],
      tripType: 'rt',
      leave: { mode: 'exact', date: '2027-04-10', flex: 2, weekdays: [6] },
      ret: { mode: 'months', months: ['2027-04'], weekdays: [] },
      minNights: null,
      maxNights: 9,
      maxStops: null,
      maxHours: 18,
      hideSlow: true,
      hubBufferMin: 90,
      travelers: 2,
      buddyPass: true,
      standby: ['first', 'whole'],
      home: 'SLC',
      hubs: ['DEN', 'LAX'],
      watch: false,
      targetPrice: null,
    });
  });

  it('shows slow trips when the box is unticked', () => {
    expect(ui.searchBody({ ...form, hideSlow: undefined }).hideSlow).toBe(false);
  });

  it('sends no return or nights for one way, and keeps the target only on a watch', () => {
    const b = ui.searchBody({ ...form, tripType: 'ow', watch: true });
    expect([b.ret, b.minNights, b.maxNights]).toEqual([null, null, null]);
    expect(b.targetPrice).toBe(500);
  });

  it('sends empty lists and SLC home when the pickers are empty', () => {
    const b = ui.searchBody({ ...form, origins: [], destinations: undefined, home: [], hubs: [] });
    expect([b.origins, b.destinations, b.home, b.hubs]).toEqual([[], [], 'SLC', []]);
  });

  it('copies the picker lists rather than sharing them', () => {
    const origins = ['SLC'];
    ui.searchBody({ ...form, origins }).origins.push('BOI');
    expect(origins).toEqual(['SLC']);
  });

  it('keeps "nonstop only" as 0 rather than treating it as empty', () => {
    expect(ui.searchBody({ ...form, maxStops: '0' }).maxStops).toBe(0);
  });
});

describe('dates on the form', () => {
  it('reads each mode of one side, and sends a blank date as null', () => {
    expect(ui.dateRule({ retMode: 'range', retStart: '2027-03-01', retEnd: '', retDays: ['0', '6'] }, 'ret')).toEqual({
      mode: 'range', start: '2027-03-01', end: null, weekdays: [0, 6],
    });
    expect(ui.dateRule({ leaveMode: 'months', leaveMonths: ['2027-03', '2027-04'] }, 'leave')).toEqual({
      mode: 'months', months: ['2027-03', '2027-04'], weekdays: [],
    });
    expect(ui.dateRule({}, 'leave')).toEqual({ mode: 'exact', date: null, flex: 0, weekdays: [] });
  });

  it('offers this month and the next twelve, across the new year', () => {
    const m = ui.upcomingMonths('2026-12-02');
    expect(m).toHaveLength(13);
    expect(m[0]).toEqual({ value: '2026-12', label: 'Dec ’26' });
    expect(m[1]).toEqual({ value: '2027-01', label: 'Jan ’27' });
    expect(m[12]!.value).toBe('2027-12');
  });

  it('adds days for the return-date prefill', () => {
    expect(ui.addDays('2027-12-28', 7)).toBe('2028-01-04');
  });
});

describe('whenText', () => {
  const base = { tripType: 'rt', minNights: null, maxNights: null };

  it('describes exact dates with their ± days', () => {
    expect(ui.whenText({ ...base, leave: { mode: 'exact', date: '2027-04-10', flex: 2, weekdays: [] }, ret: { mode: 'exact', date: '2027-04-20', flex: 0, weekdays: [] } }))
      .toBe('Leave Sat, Apr 10 ±2 · back Tue, Apr 20');
  });

  it('describes weekend trips across months', () => {
    const p = {
      ...base,
      leave: { mode: 'months', months: ['2027-03', '2027-04'], weekdays: [5, 6] },
      ret: { mode: 'months', months: ['2027-03', '2027-04'], weekdays: [0] },
      minNights: 1,
      maxNights: 2,
    };
    expect(ui.whenText(p)).toBe('Leave Mar ’27, Apr ’27, Fri or Sat only · back Mar ’27, Apr ’27, Sun only · 1–2 nights');
  });

  it('describes ranges, one way, and every kind of nights limit', () => {
    const range = { mode: 'range', start: '2027-06-01', end: '2027-07-31', weekdays: [1, 3, 5] };
    expect(ui.whenText({ ...base, tripType: 'ow', leave: range, ret: null })).toBe('Leave Jun 1 – Jul 31, Mon, Wed, or Fri only · one way');
    const rt = { ...base, leave: range, ret: { ...range, weekdays: [] } };
    expect(ui.whenText({ ...rt, minNights: 7, maxNights: 7 })).toMatch(/ · 7 nights$/);
    expect(ui.whenText({ ...rt, minNights: 1, maxNights: 1 })).toMatch(/ · 1 night$/);
    expect(ui.whenText({ ...rt, minNights: 5 })).toMatch(/ · 5\+ nights$/);
    expect(ui.whenText({ ...rt, maxNights: 9 })).toMatch(/ · up to 9 nights$/);
    expect(ui.whenText(rt)).toBe('Leave Jun 1 – Jul 31, Mon, Wed, or Fri only · back Jun 1 – Jul 31');
  });
});

describe('standbyLines', () => {
  const delta = (over: object = {}) => ({
    kind: 'paid', from: 'DEN', to: 'MAN', segments: [seg('DEN', 'MAN', '2027-04-10T16:00', '2027-04-11T07:00', 540)], returnSegments: null, ...over,
  });
  const trip = (out: object, back: object | null): Itinerary =>
    ({ parts: [{ kind: 'standby', from: 'SLC', to: 'DEN', out, back }, delta()] }) as unknown as Itinerary;
  const wn = (from: string, to: string, dep: string, arr: string, no = '1234') => seg(from, to, dep, arr, 90, 'WN', no);

  const offDay = { offDay: true, suggested: null, backups: 0, risk: 'tight', backupPrice: null };

  it('names the standby flight to take, the time it leaves, the fallbacks, and the rating', () => {
    const lines = ui.standbyLines(
      trip(
        { date: '2027-04-10', flights: 3, offDay: false, suggested: [wn('SLC', 'DEN', '2027-04-10T11:30', '2027-04-10T13:00')], backups: 2, risk: 'safe', backupPrice: 89 },
        { date: '2027-04-20', flights: 1, offDay: false, suggested: null, backups: null, risk: 'tight', backupPrice: null },
      ),
    );
    expect(lines.map((l: { text: string }) => l.text)).toEqual([
      'Standby SLC → DEN Sat, Apr 10: take WN 1234 at 11:30am, landing 1:00pm, 3h before your 4:00pm flight. 2 later flights also work if you are bumped.',
      'Going: Safe. If standby fails, a Southwest seat is about $89 per person.',
      'Standby DEN → SLC Tue, Apr 20: 1 Southwest flight. Check the times fit your other flight.',
      'Coming home: Tight.',
    ]);
    expect(lines.map((l: { warn: boolean }) => l.warn)).toEqual([false, false, true, true]);
  });

  it('says when no later flight would work, and warns on a risky leg', () => {
    const [out, rating] = ui.standbyLines(
      trip({ date: '2027-04-10', flights: 1, offDay: false, suggested: [wn('SLC', 'DEN', '2027-04-10T11:30', '2027-04-10T13:00')], backups: 0, risk: 'risky', backupPrice: null }, null),
    );
    expect(out!.text).toMatch(/No later flight works if you are bumped\.$/);
    expect(rating).toMatchObject({ text: 'Going: Risky.', warn: true });
  });

  it('says one later flight in the singular', () => {
    const [out] = ui.standbyLines(
      trip({ date: '2027-04-10', flights: 2, offDay: false, suggested: [wn('SLC', 'DEN', '2027-04-10T11:30', '2027-04-10T13:00')], backups: 1, risk: 'tight', backupPrice: null }, null),
    );
    expect(out!.text).toMatch(/1 later flight also works if you are bumped\.$/);
  });

  it('says plainly when standby has to be the day before or the day after', () => {
    const [out, , back] = ui.standbyLines(trip({ date: '2027-04-09', flights: 1, ...offDay }, { date: '2027-04-21', flights: 2, ...offDay }));
    expect(out!.text).toBe('Standby SLC → DEN the day before (Fri, Apr 9): 1 Southwest flight that day.');
    expect(back!.text).toBe('Standby DEN → SLC the next day (Wed, Apr 21): 2 Southwest flights that day. Check the times fit your other flight.');
  });

  it('names the flight the day before and the night at the hub it means', () => {
    const [out] = ui.standbyLines(
      trip({ date: '2027-04-09', flights: 2, offDay: true, suggested: [wn('SLC', 'DEN', '2027-04-09T18:00', '2027-04-09T19:30')], backups: 1, risk: 'safe', backupPrice: null }, null),
    );
    expect(out!.text).toBe("Standby SLC → DEN the day before (Fri, Apr 9): take WN 1234 at 6:00pm, landing 7:30pm. That's a night in DEN before your flight. 1 later flight also works if you are bumped.");
  });

  it('has no return lines on a one-way trip', () => {
    expect(ui.standbyLines(trip({ date: '2027-04-09', flights: 1, ...offDay }, null))).toHaveLength(2);
  });

  it('leaves out the rating for results saved before there was one', () => {
    const [, rating] = ui.standbyLines(trip({ date: '2027-04-09', flights: 1, offDay: true, suggested: null }, null));
    expect(rating!.text).toBe('');
  });

  it('has nothing to say about a ticket bought direct', () => {
    expect(ui.standbyLines({ parts: [delta()] } as unknown as Itinerary)).toEqual([]);
  });

  const leg = (suggested: object[]) => ({ date: '2027-04-10', flights: 1, offDay: false, suggested, backups: 0, risk: 'risky', backupPrice: null });

  it('names each flight of a standby with a connection, and where it changes', () => {
    const t = { parts: [{ kind: 'standby', from: 'SLC', to: 'SAV', out: leg([wn('SLC', 'DEN', '2027-04-10T07:00', '2027-04-10T08:30', '11'), wn('DEN', 'SAV', '2027-04-10T10:00', '2027-04-10T15:00', '22')]), back: null }] };
    const [out] = ui.standbyLines(t as unknown as Itinerary);
    expect(out!.text).toBe('Standby SLC → SAV Sat, Apr 10: take WN 11, then WN 22 via DEN at 7:00am, landing 3:00pm. No later flight works if you are bumped.');
  });

  it('times a standby last from when the ticket before it lands', () => {
    const toHub = { kind: 'paid', from: 'SLC', to: 'ATL', segments: [seg('SLC', 'ATL', '2027-04-10T06:00', '2027-04-10T12:00', 240)], returnSegments: null };
    const t = { parts: [toHub, { kind: 'standby', from: 'ATL', to: 'SAV', out: leg([wn('ATL', 'SAV', '2027-04-10T14:00', '2027-04-10T15:00')]), back: null }] };
    const [out] = ui.standbyLines(t as unknown as Itinerary);
    expect(out!.text).toBe('Standby ATL → SAV Sat, Apr 10: take WN 1234 at 2:00pm, landing 3:00pm, 2h after you land at 12:00pm. No later flight works if you are bumped.');
  });

  it('times a standby in the middle against both tickets', () => {
    const toHub = { kind: 'paid', from: 'SLC', to: 'DEN', segments: [seg('SLC', 'DEN', '2027-04-10T06:00', '2027-04-10T08:00', 120)], returnSegments: null };
    const t = { parts: [toHub, { kind: 'standby', from: 'DEN', to: 'ATL', out: leg([wn('DEN', 'ATL', '2027-04-10T09:00', '2027-04-10T14:00')]), back: null }, { ...delta(), from: 'ATL', segments: [seg('ATL', 'MAN', '2027-04-10T16:00', '2027-04-11T06:00', 480)] }] };
    const [out] = ui.standbyLines(t as unknown as Itinerary);
    expect(out!.text).toBe('Standby DEN → ATL Sat, Apr 10: take WN 1234 at 9:00am, landing 2:00pm, 1h after you land at 8:00am, 2h before your 4:00pm flight. No later flight works if you are bumped.');
  });
});

describe('needsHomeScreen', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
  const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15';
  const pixel = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Mobile Safari/537.36';

  it('asks iPhone and iPad users in Safari to add to the Home Screen first', () => {
    expect(ui.needsHomeScreen(iphone, false)).toBe(true);
    expect(ui.needsHomeScreen(ipad, false)).toBe(true);
  });

  it('does not ask once opened from the Home Screen, or on Android or a Mac', () => {
    expect(ui.needsHomeScreen(iphone, true)).toBe(false);
    expect(ui.needsHomeScreen(pixel, false)).toBe(false);
    expect(ui.needsHomeScreen(mac, false)).toBe(false);
  });
});

describe('vapidKeyBytes', () => {
  it('decodes base64url without padding', () => {
    expect([...ui.vapidKeyBytes('-_8')]).toEqual([251, 255]);
  });
});

describe('seenAgo', () => {
  const now = Date.parse('2027-01-01T12:00:00Z');
  const ago = (min: number) => ui.seenAgo(now - min * 60000, now);

  it('says how long ago a price was fetched, in the largest sensible unit', () => {
    expect(ago(1)).toBe('price seen just now');
    expect(ago(2)).toBe('price seen 2 min ago');
    expect(ago(59)).toBe('price seen 59 min ago');
    expect(ago(60)).toBe('price seen 1 h ago');
    expect(ago(47 * 60)).toBe('price seen 47 h ago');
    expect(ago(48 * 60)).toBe('price seen 2 days ago');
  });

  it('says nothing for results saved before prices had a time', () => {
    expect(ui.seenAgo(null, now)).toBe('');
  });
});

describe('flightLegs', () => {
  const out = [
    seg('PDX', 'DEN', '2026-12-31T06:00', '2026-12-31T09:30', 150, 'F9', '4184'),
    seg('DEN', 'ATL', '2026-12-31T10:40', '2026-12-31T15:57', 197, 'F9', '1235'),
  ];
  const home = [
    seg('ATL', 'LAX', '2027-01-03T23:50', '2027-01-04T01:50', 300, 'DL', '2478'),
    seg('LAX', 'PDX', '2027-01-04T03:57', '2027-01-04T06:18', 141, 'AS', '1106'),
  ];
  const trip = (over: object) => ({ depart: '2026-12-31', ret: '2027-01-03', segments: out, returnSegments: home, ...over }) as unknown as Itinerary;

  it('gives each way its day, takeoff and landing, and how long, where it stops and the flight numbers', () => {
    expect(ui.flightLegs(trip({}))).toEqual([
      { label: 'Going', day: 'Thu, Dec 31', leaves: '6:00am', from: 'PDX', lands: '3:57pm', to: 'ATL', landsDay: '', details: '6h 57m · 1 stop in DEN · Frontier F9 4184, F9 1235' },
      { label: 'Return', day: 'Sun, Jan 3', leaves: '11:50pm', from: 'ATL', lands: '6:18am', to: 'PDX', landsDay: 'Mon, Jan 4', details: '9h 28m · 1 stop in LAX · Delta DL 2478, Alaska AS 1106' },
    ]);
  });

  it('says nonstop for one flight, and lists every stop', () => {
    const nonstop = [seg('SEA', 'ATL', '2026-12-31T08:00', '2026-12-31T16:10', 310, 'DL', '554')];
    const two = [...out.slice(0, 1), seg('DEN', 'ORD', '2026-12-31T10:40', '2026-12-31T14:00', 140, 'F9', '9'), seg('ORD', 'ATL', '2026-12-31T15:00', '2026-12-31T18:00', 120, 'F9', '10')];
    expect(ui.flightLegs(trip({ segments: nonstop, ret: null }))).toEqual([
      { label: 'Going', day: 'Thu, Dec 31', leaves: '8:00am', from: 'SEA', lands: '4:10pm', to: 'ATL', landsDay: '', details: '5h 10m · Nonstop · Delta DL 554' },
    ]);
    expect(ui.flightLegs(trip({ segments: two, ret: null }))[0].details).toBe('9h · 2 stops in DEN, ORD · Frontier F9 4184, F9 9, F9 10');
  });

  it('says when a way is not known yet', () => {
    expect(ui.flightLegs(trip({ segments: [], returnSegments: null }))).toEqual([
      { label: 'Going', day: 'Thu, Dec 31', pending: 'Flight times not known yet' },
      { label: 'Return', day: 'Sun, Jan 3', pending: 'Flights home not looked up yet' },
    ]);
  });
});

describe('flightNumbers', () => {
  it("names each airline where it changes, and shows an airline it doesn't know by its code", () => {
    const segs = [
      seg('GEG', 'SEA', '2026-12-31T06:00', '2026-12-31T07:00', 60, 'QX', '2101'),
      seg('SEA', 'ORD', '2026-12-31T08:00', '2026-12-31T14:00', 240, 'AS', '22'),
      seg('ORD', 'ATL', '2026-12-31T15:00', '2026-12-31T18:00', 120, 'AS', '23'),
      seg('ATL', 'SAV', '2026-12-31T19:00', '2026-12-31T20:00', 60, 'ZZ', '9'),
    ];
    expect(ui.flightNumbers(segs)).toBe('Horizon QX 2101, Alaska AS 22, AS 23, ZZ 9');
  });
});

describe('standby home once the flight home is known', () => {
  const trip = (back: object) =>
    ({
      parts: [
        { kind: 'standby', from: 'SLC', to: 'DEN', out: { date: '2027-04-09', flights: 1, offDay: true, suggested: null, backups: 0, risk: 'tight', backupPrice: null }, back },
        {
          kind: 'paid', from: 'DEN', to: 'MAN',
          segments: [seg('DEN', 'MAN', '2027-04-10T16:00', '2027-04-11T07:00', 540)],
          returnSegments: [seg('MAN', 'DEN', '2027-04-20T08:00', '2027-04-20T12:00', 600)],
        },
      ],
    }) as unknown as Itinerary;
  const wn = seg('DEN', 'SLC', '2027-04-20T15:00', '2027-04-20T16:30', 90, 'WN', '77');

  it('names the flight to take and how long after landing it leaves', () => {
    const lines = ui.standbyLines(trip({ date: '2027-04-20', flights: 2, offDay: false, suggested: [wn], backups: 1, risk: 'tight', backupPrice: 79 }));
    expect(lines.slice(2).map((l: { text: string }) => l.text)).toEqual([
      'Standby DEN → SLC Tue, Apr 20: take WN 77 at 3:00pm, landing 4:30pm, 3h after you land at 12:00pm. 1 later flight also works if you are bumped.',
      'Coming home: Tight. If standby fails, a Southwest seat is about $79 per person.',
    ]);
  });

  it('says so when it means a night at the hub', () => {
    const next = { ...wn, dep: '2027-04-21T07:00', arr: '2027-04-21T08:30' };
    const [, , line] = ui.standbyLines(trip({ date: '2027-04-21', flights: 1, offDay: true, suggested: [next], backups: 0, risk: 'tight', backupPrice: null }));
    expect(line).toEqual({
      text: "Standby DEN → SLC the next day (Wed, Apr 21): take WN 77 at 7:00am, landing 8:30am. That's a night in DEN first. No later flight works if you are bumped.",
      warn: true,
    });
  });
});

describe('result filters', () => {
  const leg = (from: string, to: string, stops: number, date = '2027-04-10') =>
    Array.from({ length: stops + 1 }, (_, i) => seg(i === 0 ? from : `X${i}`, i === stops ? to : `X${i + 1}`, `${date}T${String(8 + i * 3).padStart(2, '0')}:00`, `${date}T${String(10 + i * 3).padStart(2, '0')}:00`, 120));
  const risk = (r: string) => ({ risk: r });
  const standby = (out: object, back: object | null) => ({ kind: 'standby', out, back }) as never;
  const trip = (over: Partial<Itinerary> & { id: string }) =>
    ({ kind: 'cash', to: 'MAN', depart: '2027-04-10', perPerson: 500, total: 1000, savings: null, segments: leg('SLC', 'MAN', 0), returnSegments: null, parts: [], ...over }) as unknown as Itinerary & { id: string };
  const trips = [
    trip({ id: 'cheap-lima', to: 'LIM', total: 800, perPerson: 400, depart: '2027-04-12', segments: leg('SLC', 'LIM', 1) }),
    trip({ id: 'buddy-safe', kind: 'buddy', total: 900, perPerson: 450, savings: 300, parts: [standby(risk('safe'), risk('safe'))] }),
    trip({ id: 'buddy-tight', kind: 'buddy', total: 950, perPerson: 475, savings: 500, depart: '2027-04-09', parts: [standby(risk('safe'), risk('tight'))] }),
    trip({ id: 'buddy-risky', kind: 'buddy', total: 990, perPerson: 495, savings: 100, parts: [{ kind: 'paid', from: 'SLC', to: 'SFO' } as never, standby(risk('risky'), null)] }),
    trip({ id: 'slow-home', total: 1100, perPerson: 550, returnSegments: leg('MAN', 'SLC', 2, '2027-04-20') }),
  ];
  const ids = (f: object) => ui.filterTrips(trips, { ...ui.NO_FILTERS, ...f }).map((t: { id: string }) => t.id);

  it('shows everything, cheapest first, with no filters', () => {
    expect(ids({})).toEqual(['cheap-lima', 'buddy-safe', 'buddy-tight', 'buddy-risky', 'slow-home']);
  });

  it('narrows to one destination and one kind of trip', () => {
    expect(ids({ to: 'LIM' })).toEqual(['cheap-lima']);
    expect(ids({ kind: 'cash' })).toEqual(['cheap-lima', 'slow-home']);
    expect(ids({ kind: 'buddy', to: 'MAN' })).toEqual(['buddy-safe', 'buddy-tight', 'buddy-risky']);
  });

  it('applies stops and hours each way, the trip home included once it is known', () => {
    expect(ids({ maxStops: '0' })).toEqual(['buddy-safe', 'buddy-tight', 'buddy-risky']);
    expect(ids({ maxStops: '1' })).toEqual(['cheap-lima', 'buddy-safe', 'buddy-tight', 'buddy-risky']);
    // A one-stop leg here is 2h + a 1h layover + 2h = 5h; the two-stop way home is 8h.
    expect(ids({ maxHours: '5' })).toEqual(['cheap-lima', 'buddy-safe', 'buddy-tight', 'buddy-risky']);
    expect(ids({ maxHours: '4' })).toEqual(['buddy-safe', 'buddy-tight', 'buddy-risky']);
    expect(ids({ maxHours: '8' })).toContain('slow-home');
  });

  it('caps the price per person', () => {
    expect(ids({ maxPrice: '450' })).toEqual(['cheap-lima', 'buddy-safe']);
  });

  it('hides risky or anything less than safe standby, leaving tickets bought direct alone', () => {
    expect(ids({ standby: 'noRisky' })).toEqual(['cheap-lima', 'buddy-safe', 'buddy-tight', 'slow-home']);
    expect(ids({ standby: 'safe' })).toEqual(['cheap-lima', 'buddy-safe', 'slow-home']);
  });

  it('sorts by flying time, savings, or date', () => {
    expect(ids({ sort: 'fastest' })).toEqual(['buddy-safe', 'buddy-tight', 'buddy-risky', 'cheap-lima', 'slow-home']);
    expect(ids({ sort: 'savings' })).toEqual(['buddy-tight', 'buddy-safe', 'buddy-risky', 'cheap-lima', 'slow-home']);
    expect(ids({ sort: 'date' })).toEqual(['buddy-tight', 'buddy-safe', 'buddy-risky', 'slow-home', 'cheap-lima']);
  });

  it('breaks ties by price, whatever order the trips came in', () => {
    const reversed = [...trips].reverse();
    const order = (sort: string) => ui.filterTrips(reversed, { ...ui.NO_FILTERS, sort }).map((t: { id: string }) => t.id);
    expect(order('date')).toEqual(['buddy-tight', 'buddy-safe', 'buddy-risky', 'slow-home', 'cheap-lima']);
    expect(order('price')).toEqual(['cheap-lima', 'buddy-safe', 'buddy-tight', 'buddy-risky', 'slow-home']);
    expect(order('fastest')).toEqual(['buddy-safe', 'buddy-tight', 'buddy-risky', 'cheap-lima', 'slow-home']);
  });

  it('rates speed by the slower way, so a trip home not yet known does not make a trip look quicker', () => {
    const known = trip({ id: 'known', total: 2000, segments: leg('SLC', 'MAN', 1), returnSegments: leg('MAN', 'SLC', 1, '2027-04-20') });
    const unknown = trip({ id: 'unknown', total: 1000, segments: leg('SLC', 'MAN', 2) }); // 8h out; 5h each way beats it
    const quick = trip({ id: 'quick', total: 3000, segments: leg('SLC', 'MAN', 0), returnSegments: leg('MAN', 'SLC', 0, '2027-04-20') });
    expect(ui.filterTrips([unknown, known, quick], { ...ui.NO_FILTERS, sort: 'fastest' }).map((t: { id: string }) => t.id)).toEqual(['quick', 'known', 'unknown']);
  });

  it('leaves the trips it was given in their order', () => {
    const before = trips.map((t) => t.id);
    ui.filterTrips(trips, { ...ui.NO_FILTERS, sort: 'date' });
    expect(trips.map((t) => t.id)).toEqual(before);
  });

  it('measures a leg from first takeoff to last landing, across time zones', () => {
    // SLC 09:00 to JFK 15:00 local is 4h flying; 2h at JFK; JFK to LHR is 7h.
    expect(ui.legMinutes([seg('SLC', 'JFK', '2027-04-10T09:00', '2027-04-10T15:00', 240), seg('JFK', 'LHR', '2027-04-10T17:00', '2027-04-11T05:00', 420)])).toBe(13 * 60);
  });
});

describe('formFields', () => {
  const saved = (over: object) =>
    ({
      name: 'Spring', home: 'SLC', originPicks: ['SLC', 'state:US-ID'], destinationPicks: ['continent:EU'], origins: ['SLC', 'BOI'], destinations: ['MAN'],
      hubs: ['DEN', 'LAX'], tripType: 'rt', leave: { mode: 'exact', date: '2027-04-10', flex: 2, weekdays: [6] }, ret: { mode: 'months', months: ['2027-04'], weekdays: [] },
      minNights: null, maxNights: 9, maxStops: 1, maxHours: 18, hideSlow: false, hubBufferMin: 90, travelers: 3, buddyPass: true, standby: ['middle', 'whole'], targetPrice: 450, watch: true, ...over,
    }) as never;
  const back = (p: never) => ui.searchBody(ui.formFields(p));

  it('turns a saved search back into the form, so saving it unchanged sends the same settings', () => {
    expect(back(saved({}))).toEqual({
      name: 'Spring', origins: ['SLC', 'state:US-ID'], destinations: ['continent:EU'], tripType: 'rt',
      leave: { mode: 'exact', date: '2027-04-10', flex: 2, weekdays: [6] }, ret: { mode: 'months', months: ['2027-04'], weekdays: [] },
      minNights: null, maxNights: 9, maxStops: 1, maxHours: 18, hideSlow: false, hubBufferMin: 90, travelers: 3, buddyPass: true,
      standby: ['middle', 'whole'], home: 'SLC', hubs: ['DEN', 'LAX'], watch: true, targetPrice: 450,
    });
  });

  it('keeps date ranges, one-way trips, and older searches saved before newer settings existed', () => {
    const ranged = back(saved({ leave: { mode: 'range', start: '2027-04-01', end: '2027-04-30', weekdays: [5, 6] }, tripType: 'ow', ret: null }));
    expect(ranged).toMatchObject({ leave: { mode: 'range', start: '2027-04-01', end: '2027-04-30', weekdays: [5, 6] }, tripType: 'ow', ret: null });
    const older = back(saved({ hideSlow: undefined, hubBufferMin: undefined, standby: undefined, watch: false, targetPrice: null }));
    expect(older).toMatchObject({ hideSlow: true, hubBufferMin: 60, standby: ['first', 'middle', 'last', 'whole'], watch: false, targetPrice: null });
  });

  it('fills the form fields by their names, with numbers as text the way inputs hold them', () => {
    expect(ui.formFields(saved({}))).toMatchObject({ leaveMode: 'exact', leaveDate: '2027-04-10', leaveFlex: '2', leaveDays: ['6'], retMode: 'months', retMonths: ['2027-04'], minNights: '', maxNights: '9', travelers: '3', home: ['SLC'] });
  });
});

describe('listPrice', () => {
  it('shows the cheapest per person, a free trip included, and says when nothing matched', () => {
    expect(ui.listPrice({ status: 'done', bestPerPerson: 0 })).toBe('<strong>$0</strong> <span class="muted small">/ person</span>');
    expect(ui.listPrice({ status: 'done', bestPerPerson: 812 })).toContain('$812');
    expect(ui.listPrice({ status: 'done', bestPerPerson: null })).toContain('No matches');
    expect(ui.listPrice({ status: 'running', bestPerPerson: 0 })).toContain('Searching');
  });
});

describe('blockedNote', () => {
  it('says nothing when few lookups failed', () => {
    expect(ui.blockedNote({ done: 10, total: 10, failed: 1 }, 3)).toBe('');
    expect(ui.blockedNote({ done: 0, total: 0, failed: 0 }, 0)).toBe('');
  });

  it('warns that results may be incomplete once a fifth of the lookups failed', () => {
    expect(ui.blockedNote({ done: 10, total: 10, failed: 2 }, 3)).toBe('Google blocked 2 of 10 lookups, so cheaper trips may be missing. Try Search again later.');
  });

  it('says an empty result probably is not the real answer', () => {
    expect(ui.blockedNote({ done: 4, total: 4, failed: 4 }, 0)).toBe(
      "No flights found, but Google blocked 4 of 4 lookups, so this probably isn't the real answer. Try Search again later.",
    );
  });
});
