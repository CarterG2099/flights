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

export function airports(text) {
  return String(text || '')
    .split(/[\s,]+/)
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
}

const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

/** The form's values (strings and checkboxes) to the body POST /api/searches expects. */
export function searchBody(f) {
  const rt = f.tripType !== 'ow';
  return {
    name: f.name.trim(),
    origins: airports(f.origins),
    destinations: airports(f.destinations),
    regions: f.regions,
    departDate: f.departDate,
    flexDays: Number(f.flexDays || 0),
    tripType: rt ? 'rt' : 'ow',
    nights: rt ? num(f.nights) : null,
    maxStops: num(f.maxStops),
    maxHours: num(f.maxHours),
    travelers: Number(f.travelers || 1),
    buddyPass: Boolean(f.buddyPass),
    home: airports(f.home)[0] || 'SLC',
    hubs: airports(f.hubs),
    watch: Boolean(f.watch),
    targetPrice: f.watch ? num(f.targetPrice) : null,
  };
}

/**
 * Rough wall-clock time: lookups are spaced 2-5 seconds apart, runs start
 * every 10 minutes, and a big search has a smaller second pass after the first.
 */
export function eta(lookups) {
  const minutes = Math.ceil(10 + (lookups * 3.5 * 1.3) / 60);
  if (minutes < 60) return `about ${minutes} min`;
  const hours = Math.round((minutes / 60) * 2) / 2;
  return `about ${hours} hour${hours === 1 ? '' : 's'}`;
}

/** What to tell someone about the standby legs of a buddy-pass trip. */
export function standbyLines(t, home) {
  const b = t.buddy;
  const lines = [];
  const outFlights = `${b.out.flights} Southwest flight${b.out.flights === 1 ? '' : 's'}`;
  if (b.out.offDay) {
    lines.push({ text: `Standby ${home} → ${b.hub} the day before (${day(b.out.date)}): ${outFlights} that day.`, warn: false });
  } else {
    const s = b.out.suggested;
    lines.push({
      text: `Standby ${home} → ${b.hub} ${day(b.out.date)}: ${outFlights} land in time. Latest is WN ${s.flightNo}, landing ${clock(s.arr)}, ` +
        `${duration(minutesBetween(s.arr, t.segments[0].dep))} before your ${clock(t.segments[0].dep)} flight.`,
      warn: false,
    });
  }
  if (b.back) {
    const backFlights = `${b.back.flights} Southwest flight${b.back.flights === 1 ? '' : 's'}`;
    lines.push(
      b.back.offDay
        ? { text: `Standby ${b.hub} → ${home} the next day (${day(b.back.date)}): ${backFlights}.`, warn: true }
        : { text: `Standby ${b.hub} → ${home} ${day(b.back.date)}: ${backFlights}. Check your return lands early enough to make one.`, warn: true },
    );
  }
  return lines;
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
