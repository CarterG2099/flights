// Pure helpers for the page, kept apart from the DOM so they can be tested.

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function money(n) {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

export function duration(min) {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** `2027-04-10` → `Sat, Apr 10`, without the browser's time zone moving the day. */
export function day(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function clock(localDateTime) {
  const [h, m] = localDateTime.slice(11, 16).split(':').map(Number);
  const suffix = h >= 12 ? 'pm' : 'am';
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}${suffix}`;
}

const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

const list = (v) => (Array.isArray(v) ? [...v] : []);

export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** `2027-01` → `Jan ’27`. */
export function monthLabel(ym) {
  return `${MONTHS[Number(ym.slice(5, 7)) - 1]} ’${ym.slice(2, 4)}`;
}

/** This month and the next ones, for the month chips: [{ value: '2026-12', label: 'Dec ’26' }, …]. */
export function upcomingMonths(today, n = 13) {
  let y = Number(today.slice(0, 4));
  let m = Number(today.slice(5, 7));
  const out = [];
  for (let i = 0; i < n; i++) {
    const value = `${y}-${String(m).padStart(2, '0')}`;
    out.push({ value, label: monthLabel(value) });
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/**
 * One side of "when" from the form. Fields are named after the side:
 * leaveMode, leaveDate, leaveFlex, leaveStart, leaveEnd, leaveMonths, leaveDays.
 */
/**
 * A saved search's settings as form values, the other way from searchBody:
 * what the form starts with when a search is edited or duplicated.
 */
/** Where standby can go; a search saved before the choice existed tries them all, as the server does. */
const ALL_PLACEMENTS = ['first', 'middle', 'last', 'whole'];

export function formFields(p) {
  const side = (name, r) => {
    const fields = { [`${name}Mode`]: r?.mode ?? 'exact', [`${name}Days`]: (r?.weekdays ?? []).map(String), [`${name}Months`]: [] };
    if (r?.mode === 'range') return { ...fields, [`${name}Start`]: r.start, [`${name}End`]: r.end };
    if (r?.mode === 'months') return { ...fields, [`${name}Months`]: [...r.months] };
    return { ...fields, [`${name}Date`]: r?.date ?? '', [`${name}Flex`]: String(r?.flex ?? 0) };
  };
  const text = (v) => (v === null || v === undefined ? '' : String(v));
  return {
    name: p.name,
    origins: [...p.originPicks],
    destinations: [...p.destinationPicks],
    tripType: p.tripType,
    ...side('leave', p.leave),
    ...side('ret', p.ret),
    minNights: text(p.minNights),
    maxNights: text(p.maxNights),
    maxStops: text(p.maxStops),
    maxHours: text(p.maxHours),
    hideSlow: p.hideSlow !== false,
    hubBufferMin: text(p.hubBufferMin ?? 60),
    travelers: String(p.travelers),
    buddyPass: p.buddyPass,
    standby: [...(p.standby ?? ALL_PLACEMENTS)],
    home: [p.home],
    hubs: [...p.hubs],
    watch: p.watch,
    targetPrice: text(p.targetPrice),
  };
}

export function dateRule(f, side) {
  const weekdays = list(f[`${side}Days`]).map(Number);
  const mode = f[`${side}Mode`];
  if (mode === 'range') return { mode, start: f[`${side}Start`] || null, end: f[`${side}End`] || null, weekdays };
  if (mode === 'months') return { mode, months: list(f[`${side}Months`]), weekdays };
  return { mode: 'exact', date: f[`${side}Date`] || null, flex: Number(f[`${side}Flex`] || 0), weekdays };
}

function shortDay(iso) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function orList(xs) {
  if (xs.length <= 1) return xs.join('');
  if (xs.length === 2) return `${xs[0]} or ${xs[1]}`;
  return `${xs.slice(0, -1).join(', ')}, or ${xs[xs.length - 1]}`;
}

/** `Sat, Apr 10 ±2`, `Mar 1 – May 31`, `Mar ’27, Apr ’27`, each maybe with `, Fri or Sat only`. */
export function ruleText(r) {
  const base =
    r.mode === 'exact' ? `${day(r.date)}${r.flex ? ` ±${r.flex}` : ''}`
    : r.mode === 'range' ? `${shortDay(r.start)} – ${shortDay(r.end)}`
    : r.months.map(monthLabel).join(', ');
  return r.weekdays.length ? `${base}, ${orList(r.weekdays.map((d) => DAYS[d]))} only` : base;
}

function nightsText(min, max) {
  if (min !== null && min === max) return ` · ${min} night${min === 1 ? '' : 's'}`;
  if (min !== null && max !== null) return ` · ${min}–${max} nights`;
  if (min !== null) return ` · ${min}+ nights`;
  if (max !== null) return ` · up to ${max} night${max === 1 ? '' : 's'}`;
  return '';
}

/** The line under a search's name: when it leaves and comes back. */
export function whenText(p) {
  const leave = `Leave ${ruleText(p.leave)}`;
  if (!p.ret) return `${leave} · one way`;
  return `${leave} · back ${ruleText(p.ret)}${nightsText(p.minNights, p.maxNights)}`;
}

/**
 * The form's values to the body POST /api/searches expects. Fields from a
 * picker (origins, destinations, home, hubs) arrive as lists of picks.
 */
export function searchBody(f) {
  const rt = f.tripType !== 'ow';
  return {
    name: f.name.trim(),
    origins: list(f.origins),
    destinations: list(f.destinations),
    tripType: rt ? 'rt' : 'ow',
    leave: dateRule(f, 'leave'),
    ret: rt ? dateRule(f, 'ret') : null,
    minNights: rt ? num(f.minNights) : null,
    maxNights: rt ? num(f.maxNights) : null,
    maxStops: num(f.maxStops),
    maxHours: num(f.maxHours),
    hideSlow: Boolean(f.hideSlow),
    hubBufferMin: num(f.hubBufferMin),
    travelers: Number(f.travelers || 1),
    buddyPass: Boolean(f.buddyPass),
    standby: list(f.standby),
    home: list(f.home)[0] || 'SLC',
    hubs: list(f.hubs),
    watch: Boolean(f.watch),
    targetPrice: f.watch ? num(f.targetPrice) : null,
  };
}

/** How many scrapers share the work; the jobs in .github/workflows/scrape.yml. */
const SCRAPERS = 3;

/**
 * Rough wall-clock time: a run starts within a couple of minutes, lookups
 * take about 1.3 seconds each, some are asked twice, and the scrapers split them.
 */
export function eta(lookups) {
  const minutes = Math.ceil(2 + (lookups * 1.3 * 1.3) / 60 / SCRAPERS);
  if (minutes < 60) return `about ${minutes} min`;
  const hours = Math.round((minutes / 60) * 2) / 2;
  return `about ${hours} hour${hours === 1 ? '' : 's'}`;
}

/** Names for the airline codes Google gives each flight; others show as the code alone. */
const AIRLINE_NAMES = {
  AA: 'American', AS: 'Alaska', B6: 'JetBlue', DL: 'Delta', F9: 'Frontier', G4: 'Allegiant', HA: 'Hawaiian',
  NK: 'Spirit', SY: 'Sun Country', UA: 'United', WN: 'Southwest', AC: 'Air Canada', WS: 'WestJet',
  AM: 'Aeromexico', Y4: 'Volaris', LA: 'LATAM', AV: 'Avianca', CM: 'Copa', BA: 'British Airways',
  AF: 'Air France', KL: 'KLM', LH: 'Lufthansa', OO: 'SkyWest', '9E': 'Endeavor', YX: 'Republic',
  MQ: 'Envoy', OH: 'PSA', QX: 'Horizon', YV: 'Mesa', G7: 'GoJet', ZW: 'Air Wisconsin', C5: 'CommuteAir',
};

/** "Frontier F9 4184, F9 1235": each flight, with the airline's name wherever it changes. */
export function flightNumbers(segs) {
  return segs
    .map((s, i) => {
      const name = i === 0 || segs[i - 1].airline !== s.airline ? AIRLINE_NAMES[s.airline] : undefined;
      return `${name ? `${name} ` : ''}${s.airline} ${s.flightNo}`.trim();
    })
    .join(', ');
}

/**
 * Each way of a trip, for the card: a heading with the day, the takeoff and
 * landing, and a line of how long, where it stops and the flight numbers.
 * A way whose flights aren't known yet says so instead.
 */
export function flightLegs(t) {
  const legs = [leg('Going', t.depart, t.segments, 'Flight times not known yet')];
  if (t.ret) legs.push(leg('Return', t.ret, t.returnSegments, 'Flights home not looked up yet'));
  return legs;
}

function leg(label, date, segs, unknown) {
  if (!segs || !segs.length) return { label, day: day(date), pending: unknown };
  const first = segs[0];
  const last = segs[segs.length - 1];
  const via = segs.slice(0, -1).map((s) => s.to).join(', ');
  const stops = segs.length === 1 ? 'Nonstop' : `${segs.length - 1} stop${segs.length === 2 ? '' : 's'} in ${via}`;
  const landsDay = last.arr.slice(0, 10) !== first.dep.slice(0, 10) ? day(last.arr.slice(0, 10)) : '';
  return {
    label,
    day: day(first.dep.slice(0, 10)),
    leaves: clock(first.dep),
    from: first.from,
    lands: clock(last.arr),
    to: last.to,
    landsDay,
    details: `${duration(legMinutes(segs))} · ${stops} · ${flightNumbers(segs)}`,
  };
}

/** "price seen 3 h ago", from when a fare was fetched (ms) and now (ms). */
export function seenAgo(at, now) {
  if (!at) return '';
  const min = Math.max(0, Math.round((now - at) / 60000));
  if (min < 2) return 'price seen just now';
  if (min < 60) return `price seen ${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 48) return `price seen ${hours} h ago`;
  return `price seen ${Math.round(hours / 24)} days ago`;
}

/**
 * What to tell someone about the standby on a buddy-pass trip: which Southwest
 * flight to try each way, how it fits the tickets either side, and the odds.
 */
export function standbyLines(t) {
  const i = t.parts.findIndex((x) => x.kind === 'standby');
  if (i < 0) return [];
  const sb = t.parts[i];
  const before = t.parts[i - 1];
  const after = t.parts[i + 1];
  const lines = [legLine(sb.from, sb.to, sb.out, before?.segments.at(-1).arr, after?.segments[0].dep, false), riskLine('Going', sb.out)];
  if (sb.back) {
    // Coming home the order flips: the ticket after the standby going out lands first.
    const lands = after ? after.returnSegments?.at(-1).arr ?? null : undefined;
    const leaves = before ? before.returnSegments?.[0].dep ?? null : undefined;
    lines.push(legLine(sb.to, sb.from, sb.back, lands, leaves, true), riskLine('Coming home', sb.back));
  }
  return lines;
}

/**
 * One standby leg. `lands` is when the ticket before it lands and `leaves`
 * when the one after it takes off: undefined when there's no such ticket,
 * null when its times aren't known yet.
 */
function legLine(from, to, leg, lands, leaves, home) {
  const count = `${leg.flights} Southwest flight${leg.flights === 1 ? '' : 's'}`;
  const night = !leg.offDay ? '' : lands ? ` That's a night in ${from} first.` : leaves ? ` That's a night in ${to} before your flight.` : '';
  const when = leg.offDay ? `${lands || !leaves ? 'the next day' : 'the day before'} (${day(leg.date)})` : day(leg.date);
  if (!leg.suggested) {
    const check = lands === null || leaves === null ? ' Check the times fit your other flight.' : '';
    return { text: `Standby ${from} → ${to} ${when}: ${count}${leg.offDay ? ' that day' : ''}.${check}`, warn: Boolean(check) || (home && leg.offDay) };
  }
  const first = leg.suggested[0];
  const last = leg.suggested[leg.suggested.length - 1];
  const flights = leg.suggested.map((s) => `WN ${s.flightNo}`).join(', then ');
  const via = leg.suggested.length > 1 ? ` via ${leg.suggested.slice(0, -1).map((s) => s.to).join(' and ')}` : '';
  const gaps = [];
  if (lands && !leg.offDay) gaps.push(`${duration(minutesBetween(lands, first.dep))} after you land at ${clock(lands)}`);
  if (leaves && !leg.offDay) gaps.push(`${duration(minutesBetween(last.arr, leaves))} before your ${clock(leaves)} flight`);
  const later =
    leg.backups === 0 ? 'No later flight works if you are bumped.'
    : `${leg.backups} later flight${leg.backups === 1 ? '' : 's'} also work${leg.backups === 1 ? 's' : ''} if you are bumped.`;
  return {
    text: `Standby ${from} → ${to} ${when}: take ${flights}${via} at ${clock(first.dep)}, landing ${clock(last.arr)}${gaps.length ? `, ${gaps.join(', ')}` : ''}.${night} ${later}`,
    warn: home && leg.offDay,
  };
}

const RISK_WORDS = { safe: 'Safe', tight: 'Tight', risky: 'Risky' };

/** "Going: Tight. If standby fails, a Southwest seat is about $89 per person." Legs saved before ratings existed have none. */
function riskLine(which, leg) {
  if (!leg.risk) return { text: '', warn: false };
  const seat = leg.backupPrice ? ` If standby fails, a Southwest seat is about ${money(leg.backupPrice)} per person.` : '';
  return { text: `${which}: ${RISK_WORDS[leg.risk]}.${seat}`, warn: leg.risk !== 'safe', risk: leg.risk };
}

function minutesBetween(a, b) {
  return (Date.parse(`${b}:00Z`) - Date.parse(`${a}:00Z`)) / 60000;
}

/** iPhones only deliver web push to a site added to the Home Screen and opened from there. */
export function needsHomeScreen(userAgent, standalone) {
  const ios = /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && /Mobile/.test(userAgent));
  return ios && !standalone;
}

export function vapidKeyBytes(base64url) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// ---------- result filters ----------

/** Minutes from a leg's first takeoff to its last landing: flying plus layovers, whatever the time zones. */
export function legMinutes(segs) {
  let total = 0;
  segs.forEach((s, i) => {
    total += s.durationMin;
    if (i > 0) total += minutesBetween(segs[i - 1].arr, s.dep);
  });
  return total;
}

const RISK_ORDER = { safe: 0, tight: 1, risky: 2 };

/** The worse standby rating of a buddy trip's two legs; null for a ticket bought direct. */
export function worstRisk(t) {
  const sb = t.parts.find((x) => x.kind === 'standby');
  if (!sb) return null;
  const risks = [sb.out.risk, sb.back?.risk].filter(Boolean);
  return risks.sort((a, b) => RISK_ORDER[b] - RISK_ORDER[a])[0] ?? null;
}

export const NO_FILTERS = { to: '', kind: '', maxStops: '', maxHours: '', maxPrice: '', standby: '', sort: 'price' };

/**
 * The trips that pass the filters, in the order asked for. Stops and hours
 * apply each way, to the flights home too once they are known; the price is
 * per person; the standby filter leaves tickets bought direct alone.
 */
export function filterTrips(trips, f) {
  const maxStops = num(f.maxStops);
  const maxMin = num(f.maxHours) === null ? null : num(f.maxHours) * 60;
  const maxPrice = num(f.maxPrice);
  const legs = (t) => [t.segments, t.returnSegments].filter((segs) => segs && segs.length);
  const kept = trips.filter((t) => {
    if (f.to && t.to !== f.to) return false;
    if (f.kind && t.kind !== f.kind) return false;
    if (maxStops !== null && legs(t).some((segs) => segs.length - 1 > maxStops)) return false;
    if (maxMin !== null && legs(t).some((segs) => legMinutes(segs) > maxMin)) return false;
    if (maxPrice !== null && t.perPerson > maxPrice) return false;
    const risk = worstRisk(t);
    if (f.standby === 'noRisky' && risk === 'risky') return false;
    if (f.standby === 'safe' && risk !== null && risk !== 'safe') return false;
    return true;
  });
  // The slower way, so a trip whose flights home aren't known yet doesn't look quicker for it.
  const flying = (t) => Math.max(...legs(t).map(legMinutes));
  const order = {
    price: (a, b) => a.total - b.total,
    fastest: (a, b) => flying(a) - flying(b) || a.total - b.total,
    savings: (a, b) => (b.savings ?? -Infinity) - (a.savings ?? -Infinity) || a.total - b.total,
    date: (a, b) => a.depart.localeCompare(b.depart) || a.total - b.total,
  }[f.sort] ?? (() => 0);
  return kept.sort(order);
}

/** A search's price on the list: the cheapest per person, which is $0 when standby goes the whole way. */
export function listPrice(s) {
  if (s.status === 'running') return '<span class="muted">Searching…</span>';
  if (s.bestPerPerson === null || s.bestPerPerson === undefined) return '<span class="muted">No matches</span>';
  return `<strong>${money(s.bestPerPerson)}</strong> <span class="muted small">/ person</span>`;
}

/** Above this share of failed lookups, a search's results are flagged as incomplete. */
export const BLOCKED_SHARE = 0.2;

/**
 * A warning when Google blocked enough of a search that what it shows can't
 * be trusted, or '' when it didn't. `found` is how many trips were found.
 */
export function blockedNote(progress, found) {
  const { failed = 0, total = 0 } = progress;
  if (!total || failed / total < BLOCKED_SHARE) return '';
  const share = `Google blocked ${failed} of ${total} lookups`;
  return found
    ? `${share}, so cheaper trips may be missing. Try Search again later.`
    : `No flights found, but ${share}, so this probably isn't the real answer. Try Search again later.`;
}
