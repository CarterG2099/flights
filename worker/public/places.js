// Search and labels for the airport/place picker. Pure, so tests can run it
// against the real airports.json. `data` is that file: { airports, places }.
//   airports: { SLC: [name, city, placeKey] }
//   places:   { 'country:IT': { name, kind, in?, aliases?, airports: [...] } }

/** Lowercase, accents off: "Cancún" and "cancun" match. */
export function fold(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

const KIND_ORDER = { Anywhere: 0, Continent: 1, Country: 2, State: 3, Province: 3, Region: 3, Airport: 4 };

const WORD_BREAK = /[\s,.'()/-]+/;

/**
 * 0 is the best match; null is no match. A whole word beats part of one, so
 * "salt" finds Salt Lake City before Salta.
 */
function score(q, names) {
  let best = null;
  for (const n of names) {
    const f = fold(n);
    const s =
      f === q ? 0
      : f.startsWith(q) && (f.length === q.length || WORD_BREAK.test(f[q.length])) ? 1
      : f.startsWith(q) ? 2
      : f.split(WORD_BREAK).some((w) => w.startsWith(q)) ? 3
      : f.includes(q) ? 4
      : null;
    if (s !== null && (best === null || s < best)) best = s;
  }
  return best;
}

/**
 * Up to `limit` picks for what's been typed, best first. With `places` off,
 * only airports (for home and buddy-pass cities). `exclude` skips chips
 * already chosen.
 */
export function suggest(data, query, { places = true, exclude = [], limit = 8 } = {}) {
  const q = fold(query);
  if (!q) return [];
  const skip = new Set(exclude);
  const hits = [];

  for (const [code, [name, city]] of Object.entries(data.airports)) {
    if (skip.has(code)) continue;
    // A three-letter match on the code beats everything: "man" is Manchester first.
    const s = fold(code) === q ? -1 : score(q, [city, name]);
    if (s !== null) hits.push({ pick: code, s, kind: 'Airport', size: 1 });
  }
  if (places) {
    for (const [key, p] of Object.entries(data.places)) {
      if (skip.has(key)) continue;
      const s = score(q, [p.name, ...(p.aliases ?? [])]);
      if (s !== null) hits.push({ pick: key, s, kind: p.kind, size: p.airports.length });
    }
  }

  hits.sort((a, b) => a.s - b.s || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.size - a.size || a.pick.localeCompare(b.pick));
  return hits.slice(0, limit).map((h) => h.pick);
}

export function isPlace(pick) {
  return pick === 'anywhere' || pick.includes(':');
}

/** Airports a pick covers. A code the data doesn't know is still searched as typed. */
export function airportsOf(data, pick) {
  return isPlace(pick) ? (data.places[pick]?.airports ?? []) : [pick];
}

/** Short chip text: "SLC Salt Lake City", "Italy". */
export function chipLabel(data, pick) {
  if (isPlace(pick)) return data.places[pick]?.name ?? pick;
  const a = data.airports[pick];
  return a ? `${pick} ${a[1] || a[0]}` : pick;
}

/**
 * Where an airport is, for people who don't know the codes: "Salt Lake City, Utah",
 * "Barranquilla, Colombia". States and provinces are familiar; other regions aren't,
 * so abroad it's the country. Empty for a code the data doesn't know.
 */
export function whereIs(data, code) {
  const a = data.airports[code];
  if (!a) return '';
  const place = data.places[a[2]];
  const area = !place ? '' : place.kind === 'Region' ? place.in : place.name;
  return [a[1] || a[0], area].filter(Boolean).join(', ');
}

/** The grey line under a suggestion. */
export function detail(data, pick) {
  if (isPlace(pick)) {
    const p = data.places[pick];
    if (!p) return '';
    const n = p.airports.length;
    const where = p.in ? ` in ${p.in}` : '';
    return `${p.kind}${where} · ${n} airport${n === 1 ? '' : 's'}`;
  }
  const a = data.airports[pick];
  if (!a) return 'Airport code';
  const place = data.places[a[2]];
  const where = place ? (place.in ? `${place.name}, ${place.in}` : place.name) : '';
  return [a[0], where].filter(Boolean).join(' · ');
}
