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
    expect(ui.eta(2)).toBe('about 11 min');
    expect(ui.eta(700)).toBe('about 1 hour');
    expect(ui.eta(1400)).toBe('about 2 hours');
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
    travelers: '2',
    buddyPass: true,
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
      travelers: 2,
      buddyPass: true,
      home: 'SLC',
      hubs: ['DEN', 'LAX'],
      watch: false,
      targetPrice: null,
    });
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
  const trip = (out: object, back: object | null): Itinerary =>
    ({
      segments: [seg('DEN', 'MAN', '2027-04-10T16:00', '2027-04-11T07:00', 540)],
      buddy: { hub: 'DEN', out, back },
    }) as unknown as Itinerary;

  it('names the latest standby flight and the time it leaves before the paid one', () => {
    const [out, back] = ui.standbyLines(
      trip(
        { date: '2027-04-10', flights: 3, offDay: false, suggested: seg('SLC', 'DEN', '2027-04-10T11:30', '2027-04-10T13:00', 90, 'WN', '1234') },
        { date: '2027-04-20', flights: 1, offDay: false, suggested: null },
      ),
      'SLC',
    );
    expect(out.text).toBe(
      'Standby SLC → DEN Sat, Apr 10: 3 Southwest flights land in time. Latest is WN 1234, landing 1:00pm, 3h before your 4:00pm flight.',
    );
    expect(back).toEqual({
      text: 'Standby DEN → SLC Tue, Apr 20: 1 Southwest flight. Check your return lands early enough to make one.',
      warn: true,
    });
  });

  it('says plainly when standby has to be the day before or the day after', () => {
    const [out, back] = ui.standbyLines(
      trip({ date: '2027-04-09', flights: 1, offDay: true, suggested: null }, { date: '2027-04-21', flights: 2, offDay: true, suggested: null }),
      'SLC',
    );
    expect(out.text).toBe('Standby SLC → DEN the day before (Fri, Apr 9): 1 Southwest flight that day.');
    expect(back.text).toBe('Standby DEN → SLC the next day (Wed, Apr 21): 2 Southwest flights.');
  });

  it('has no return line on a one-way trip', () => {
    expect(ui.standbyLines(trip({ date: '2027-04-09', flights: 1, offDay: true, suggested: null }, null), 'SLC')).toHaveLength(1);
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
