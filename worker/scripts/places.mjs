// Turns the OurAirports CSVs into public/airports.json: every airport with
// scheduled passenger service and a code, and the airports each place covers.
// Pure, so the tests can feed it a few rows. scripts/airports.mjs runs it.

export const CONTINENTS = {
  AF: 'Africa',
  AS: 'Asia',
  EU: 'Europe',
  NA: 'North America',
  OC: 'Oceania',
  SA: 'South America',
};

/**
 * "Anywhere" is a hand-picked list of gateways with real long-haul service.
 * Every major airport in the world is 1,000+, which no search could afford.
 */
export const ANYWHERE = [
  // Europe
  'LHR', 'LGW', 'MAN', 'EDI', 'DUB', 'CDG', 'AMS', 'BRU', 'FRA', 'MUC', 'ZRH',
  'MAD', 'BCN', 'LIS', 'FCO', 'MXP', 'VCE', 'ATH', 'CPH', 'ARN', 'OSL', 'KEF',
  'PRG', 'VIE', 'BUD',
  // South America
  'BOG', 'MDE', 'CTG', 'LIM', 'CUZ', 'UIO', 'GYE', 'SCL', 'EZE', 'GRU', 'GIG', 'MVD',
  // Mexico, Central America, Caribbean
  'CUN', 'SJD', 'PVR', 'MEX', 'GDL', 'SJO', 'LIR', 'PTY', 'BZE', 'GUA', 'SJU', 'PUJ', 'MBJ', 'NAS', 'AUA',
  // Asia
  'NRT', 'HND', 'KIX', 'ICN', 'TPE', 'HKG', 'MNL', 'BKK', 'SGN', 'HAN', 'SIN', 'KUL', 'DPS',
  // Australia and the Pacific
  'SYD', 'MEL', 'BNE', 'AKL', 'NAN', 'PPT', 'HNL', 'OGG',
];

/** Names people type that the dataset doesn't list. */
const EXTRA_ALIASES = { US: ['USA', 'America'], GB: ['UK', 'Britain'] };

/** Keywords like "Aeroporti d'Italia" or "Luchthavens van Nederland" mean "airports of", not the country. */
const AIRPORT_WORDS = /airport|aero|luchthav|flughaf|lufthavn|flyplass|flygplats|lotnisk|letisk|bandara|terbang|byahe/i;

/** What to call a country's first-level divisions in the picker. */
const DIVISION = { US: 'State', CA: 'Province' };

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

/** Plain-letter nicknames from the dataset ("Great Britain", "UAE"), not "Mexican airports". */
function aliases(country) {
  const listed = country.keywords
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k && /^[A-Za-z .'-]+$/.test(k) && !AIRPORT_WORDS.test(k));
  return [...listed, ...(EXTRA_ALIASES[country.code] ?? [])];
}

/**
 * A place covers its major airports. A country or state with no major airport
 * covers its medium ones instead, so picking it is never empty.
 */
function cover(list) {
  const major = list.filter((a) => a.major);
  return (major.length ? major : list).map((a) => a.code).sort();
}

export function buildPlaces(airportsCsv, countriesCsv, regionsCsv) {
  const countries = new Map(parseCsv(countriesCsv).map((c) => [c.code, c]));
  const regions = new Map(parseCsv(regionsCsv).map((r) => [r.code, r]));

  const kept = parseCsv(airportsCsv)
    .filter((a) => a.scheduled_service === 'yes' && /^[A-Z]{3}$/.test(a.iata_code))
    .filter((a) => a.type === 'large_airport' || a.type === 'medium_airport')
    .filter((a) => a.continent in CONTINENTS && countries.has(a.iso_country))
    .map((a) => {
      const region = regions.get(a.iso_region);
      const hasState = region && !/unassigned/i.test(region.name);
      return {
        code: a.iata_code,
        name: a.name,
        // "Paris (Roissy-en-France)" and "Manchester, Greater Manchester" are just Paris and Manchester.
        city: a.municipality.split(',')[0].replace(/\s*\(.*$/, '').trim(),
        major: a.type === 'large_airport',
        continent: `continent:${a.continent}`,
        country: `country:${a.iso_country}`,
        state: hasState ? `state:${a.iso_region}` : null,
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  const groups = new Map();
  for (const a of kept) {
    for (const key of [a.continent, a.country, a.state]) {
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(a);
    }
  }

  const places = { anywhere: { name: 'Anywhere', kind: 'Anywhere', airports: [...ANYWHERE].sort() } };
  for (const [key, list] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const [type, code] = key.split(':');
    if (type === 'continent') {
      // Continents are the big net: every major airport, never the medium ones.
      places[key] = { name: CONTINENTS[code], kind: 'Continent', airports: list.filter((a) => a.major).map((a) => a.code).sort() };
    } else if (type === 'country') {
      const c = countries.get(code);
      const al = aliases(c);
      places[key] = { name: c.name, kind: 'Country', in: CONTINENTS[c.continent] ?? '', airports: cover(list), ...(al.length ? { aliases: al } : {}) };
    } else {
      const r = regions.get(code);
      places[key] = { name: r.name, kind: DIVISION[r.iso_country] ?? 'Region', in: countries.get(r.iso_country).name, airports: cover(list) };
    }
    if (places[key].airports.length === 0) delete places[key];
  }

  const airports = Object.fromEntries(kept.map((a) => [a.code, [a.name, a.city, a.state ?? a.country]]));
  return { airports, places };
}
