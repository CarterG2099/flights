import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module served to the browser as-is
import * as pick from '../public/places.js';
// @ts-expect-error plain JS build script, run with node
import { ANYWHERE, buildPlaces, parseCsv } from '../scripts/places.mjs';
import { DATA, expand, normalizePick, pickName } from '../src/places';

const AIRPORTS_CSV = `"id","ident","type","name","continent","iso_country","iso_region","municipality","scheduled_service","iata_code"
1,"KSLC","large_airport","Salt Lake City International Airport","NA","US","US-UT","Salt Lake City","yes","SLC"
2,"KPVU","medium_airport","Provo Municipal Airport","NA","US","US-UT","Provo","yes","PVU"
3,"KBOI","medium_airport","Boise Air Terminal","NA","US","US-ID","Boise","yes","BOI"
4,"KSUN","medium_airport","Friedman Memorial Airport","NA","US","US-ID","Hailey","yes","SUN"
5,"EGCC","large_airport","Manchester Airport","EU","GB","GB-ENG","Manchester, Greater Manchester","yes","MAN"
6,"LFPG","large_airport","Charles de Gaulle International Airport","EU","FR","FR-IDF","Paris (Roissy-en-France)","yes","CDG"
7,"KXXX","small_airport","Tiny Strip","NA","US","US-UT","Nowhere","yes","XXX"
8,"KYYY","medium_airport","No Service Field","NA","US","US-UT","Nowhere","no","YYY"
9,"KZZZ","large_airport","No Code International","NA","US","US-UT","Nowhere","yes",""
10,"TQPF","medium_airport","Clayton J. Lloyd International Airport","NA","AI","AI-U-A","The Valley","yes","AXA"
11,"EGLL","large_airport","Heathrow ""London"" Airport","EU","GB","GB-ENG","London","yes","LHR"
`;
const COUNTRIES_CSV = `"id","code","name","continent","keywords"
1,"US","United States","NA","American airports"
2,"GB","United Kingdom","EU","Great Britain"
3,"FR","France","EU","Aéroports de France"
4,"AI","Anguilla","NA",""
`;
const REGIONS_CSV = `"id","code","name","iso_country"
1,"US-UT","Utah","US"
2,"US-ID","Idaho","US"
3,"GB-ENG","England","GB"
4,"FR-IDF","Île-de-France","FR"
5,"AI-U-A","(unassigned)","AI"
`;

describe('building airports.json', () => {
  const built = buildPlaces(AIRPORTS_CSV, COUNTRIES_CSV, REGIONS_CSV);

  it('keeps only medium and large airports with scheduled service and a code', () => {
    expect(Object.keys(built.airports).sort()).toEqual(['AXA', 'BOI', 'CDG', 'LHR', 'MAN', 'PVU', 'SLC', 'SUN']);
  });

  it('gives a state its major airports, or its medium ones when it has none', () => {
    expect(built.places['state:US-UT'].airports).toEqual(['SLC']);
    expect(built.places['state:US-ID'].airports).toEqual(['BOI', 'SUN']);
    expect(built.places['country:US'].airports).toEqual(['SLC']);
  });

  it('gives a continent only its major airports, even if that leaves a country out', () => {
    expect(built.places['continent:NA'].airports).toEqual(['SLC']);
    expect(built.places['continent:EU'].airports).toEqual(['CDG', 'LHR', 'MAN']);
  });

  it('labels places and says where they are', () => {
    expect(built.places['state:US-UT']).toMatchObject({ name: 'Utah', kind: 'State', in: 'United States' });
    expect(built.places['state:GB-ENG']).toMatchObject({ name: 'England', kind: 'Region', in: 'United Kingdom' });
    expect(built.places['country:GB']).toMatchObject({ name: 'United Kingdom', kind: 'Country', in: 'Europe' });
    expect(built.places['continent:EU']).toMatchObject({ name: 'Europe', kind: 'Continent' });
  });

  it('skips "(unassigned)" regions but keeps their airports in the country', () => {
    expect(built.places['state:AI-U-A']).toBeUndefined();
    expect(built.airports.AXA[2]).toBe('country:AI');
    expect(built.places['country:AI'].airports).toEqual(['AXA']);
  });

  it('keeps real nicknames and drops "airports of" phrases', () => {
    expect(built.places['country:GB'].aliases).toEqual(['Great Britain', 'UK', 'Britain']);
    expect(built.places['country:US'].aliases).toEqual(['USA', 'America']);
    expect(built.places['country:FR'].aliases).toBeUndefined();
  });

  it('cleans city names and reads quoted fields', () => {
    expect(built.airports.MAN).toEqual(['Manchester Airport', 'Manchester', 'state:GB-ENG']);
    expect(built.airports.CDG[1]).toBe('Paris');
    expect(built.airports.LHR[0]).toBe('Heathrow "London" Airport');
  });

  it('keeps Anywhere as the hand-picked gateway list', () => {
    expect(built.places.anywhere.airports).toEqual([...ANYWHERE].sort());
  });

  it('parses CRLF line endings and a missing final newline', () => {
    expect(parseCsv('"a","b"\r\n1,"x,y"\r\n2,z')).toEqual([{ a: '1', b: 'x,y' }, { a: '2', b: 'z' }]);
  });
});

describe('the real airports.json', () => {
  it('has every Anywhere airport and the counts a search relies on', () => {
    expect(DATA.places.anywhere!.airports.every((a) => a in DATA.airports)).toBe(true);
    expect(DATA.places['state:US-UT']!.airports).toEqual(['SLC']);
    expect(DATA.places['continent:EU']!.airports).toHaveLength(252);
  });
});

describe('suggestions', () => {
  const first = (q: string, opts = {}) => pick.suggest(DATA, q, opts)[0];

  it('puts an exact airport code first', () => {
    expect(first('man')).toBe('MAN');
    expect(first('DEN')).toBe('DEN');
  });

  it('finds places by name or nickname, ignoring accents and case', () => {
    expect(first('italy')).toBe('country:IT');
    expect(first('uk')).toBe('country:GB');
    expect(first('Europe')).toBe('continent:EU');
    expect(first('cancun')).toBe('CUN');
    expect(first('any')).toBe('anywhere');
  });

  it('ranks a whole word over part of one', () => {
    expect(first('salt')).toBe('SLC');
  });

  it('lists a state before its airports', () => {
    expect(pick.suggest(DATA, 'new york').slice(0, 2)).toEqual(['state:US-NY', 'JFK']);
  });

  it('offers only airports when places are off', () => {
    expect(pick.suggest(DATA, 'utah', { places: false })).toEqual([]);
    expect(first('italy', { places: false })).toBeUndefined();
  });

  it('leaves out what is already picked, stops at the limit, and ignores blank input', () => {
    expect(pick.suggest(DATA, 'man', { exclude: ['MAN'] })).not.toContain('MAN');
    expect(pick.suggest(DATA, 'italy', { exclude: ['country:IT'] })).not.toContain('country:IT');
    expect(pick.suggest(DATA, 'a', { limit: 3 })).toHaveLength(3);
    expect(pick.suggest(DATA, '   ')).toEqual([]);
  });
});

describe('labels', () => {
  it('names chips and describes suggestions', () => {
    expect(pick.chipLabel(DATA, 'SLC')).toBe('SLC Salt Lake City');
    expect(pick.chipLabel(DATA, 'country:IT')).toBe('Italy');
    expect(pick.chipLabel(DATA, 'QQQ')).toBe('QQQ');
    expect(pick.detail(DATA, 'SLC')).toBe('Salt Lake City International Airport · Utah, United States');
    expect(pick.detail(DATA, 'state:US-UT')).toBe('State in United States · 1 airport');
    expect(pick.detail(DATA, 'continent:EU')).toBe('Continent · 252 airports');
    expect(pick.detail(DATA, 'QQQ')).toBe('Airport code');
  });

  it('says where an airport is: city and state at home, city and country abroad', () => {
    expect(pick.whereIs(DATA, 'SLC')).toBe('Salt Lake City, Utah');
    expect(pick.whereIs(DATA, 'YYZ')).toBe('Toronto, Ontario');
    expect(pick.whereIs(DATA, 'BAQ')).toBe('Barranquilla, Colombia');
    expect(pick.whereIs(DATA, 'LHR')).toBe('London, United Kingdom');
    expect(pick.whereIs(DATA, 'AUA')).toBe('Oranjestad, Aruba'); // a country with no regions
    expect(pick.whereIs(DATA, 'AXR')).toBe('Arutua Airport, French Polynesia'); // no city listed
    expect(pick.whereIs(DATA, 'QQQ')).toBe('');
    expect(pick.whereIs({ airports: { QQA: ['Q Field', 'Qville', 'state:XX-1'] }, places: {} }, 'QQA')).toBe('Qville');
  });
});

describe('server-side picks', () => {
  it('accepts codes in any case and known places only', () => {
    expect(normalizePick(' slc ')).toBe('SLC');
    expect(normalizePick('country:IT')).toBe('country:IT');
    expect(normalizePick('COUNTRY:IT')).toBeNull();
    expect(normalizePick('toString')).toBeNull();
    expect(normalizePick('SALT')).toBeNull();
  });

  it('expands picks to airports once each, keeping order', () => {
    expect(expand(['MAN', 'state:US-UT', 'SLC', 'QQQ'])).toEqual(['MAN', 'SLC', 'QQQ']);
    expect(pickName('anywhere')).toBe('Anywhere');
    expect(pickName('BOI')).toBe('BOI');
  });
});
