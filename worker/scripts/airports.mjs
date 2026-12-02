// Rebuilds public/airports.json from a folder holding OurAirports' CSVs
// (public domain, github.com/davidmegginson/ourairports-data):
//   mkdir -p /tmp/oa && cd /tmp/oa
//   for f in airports countries regions; do
//     curl -sfSLO https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/$f.csv
//   done
//   node scripts/airports.mjs /tmp/oa
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPlaces } from './places.mjs';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node scripts/airports.mjs <folder with airports.csv, countries.csv, regions.csv>');
  process.exit(1);
}
const read = (f) => readFileSync(join(dir, f), 'utf8');
const data = buildPlaces(read('airports.csv'), read('countries.csv'), read('regions.csv'));
const out = new URL('../public/airports.json', import.meta.url);
writeFileSync(out, JSON.stringify(data));
console.log(`${Object.keys(data.airports).length} airports, ${Object.keys(data.places).length} places → public/airports.json`);
