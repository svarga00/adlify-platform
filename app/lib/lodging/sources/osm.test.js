// ============================================================================
// Testy: zdroj ubytovaní OpenStreetMap — na uloženej odpovedi, bez internetu
// Spustenie:  node app/lib/lodging/sources/osm.test.js
// ============================================================================
const fs = require('fs');
const path = require('path');
const Osm = require('./osm.js');
const C = require('./client.js');

let passed = 0, failed = 0;
function eq(a, e, msg) {
  const x = JSON.stringify(a), y = JSON.stringify(e);
  if (x === y) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}\n    čakal som: ${y}\n    dostal:    ${x}`); }
}
function ok(c, msg, d) { if (c) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}${d ? `\n    ${d}` : ''}`); } }

const SAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'osm-augsburg.json'), 'utf8'));
const Q = { site: { lat: 48.3705, lng: 10.8978 }, radius_km: 25 };
const fast = { sleep: async () => {}, now: () => 0 };

(async () => {
  console.log('OpenStreetMap — uložená odpoveď');
  {
    const calls = [];
    const client = C.create({ ...fast, fetch: async (u, o) => { calls.push([u, o]); return { ok: true, status: 200, json: async () => SAMPLE }; } });
    const list = await Osm.search(Q, client);
    eq(list.map(l => l.title), ['Monteurzimmer Lechhausen', 'Hotel am Rathaus', 'Ferienwohnung Gersthofen'], 'ubytovania s názvom, Monteurzimmer prvé; bez názvu a reštaurácia vypadnú');
    const m = list[0];
    eq([m.source, m.url, m.address, m.postal_code, m.city, m.phone, m.email, m.capacity, m.website],
      ['osm', 'https://www.openstreetmap.org/node/1001', 'Neuburger Straße 12a', '86167', 'Augsburg', '+49 821 555 0101', 'info@lechhausen.example', 8, 'https://lechhausen.example'],
      'adresa, kontakt, lôžka a odkaz na originál');
    eq([m.price, m.price_unit], [null, null], 'cenu OSM nemá — ostáva „na dopyt", nevymýšľa sa');
    ok(Number.isFinite(list[1].lat) && list[1].phone === '0821 555 0202', 'plocha (way) má stred a telefón z contact:phone');
    ok(calls.length === 1 && calls[0][1].method === 'POST' && /around%3A25000%2C48\.370500%2C10\.897800/.test(calls[0][1].body), 'jedna požiadavka, okruh z hľadania', calls[0] && calls[0][1].body);
    ok(!list.some(l => 'description' in l || 'photos' in l), 'žiadne popisy ani fotografie');
  }
  {
    let n = 0;
    const client = C.create({ ...fast, fetch: async () => { n++; if (n === 1) throw new Error('prvé zrkadlo spadlo'); return { ok: true, status: 200, json: async () => SAMPLE }; } });
    eq((await Osm.search(Q, client)).length, 3, 'keď jedno zrkadlo mapy spadne, skúsi sa ďalšie');
  }
  {
    const client = C.create({ ...fast, fetch: async () => ({ ok: false, status: 504 }) });
    let err = null; try { await Osm.search(Q, client); } catch (e) { err = e; }
    ok(err && /Mapa ubytovaní neodpovedá/.test(err.message) && client.used().page === 3, 'keď nejde žiadne, je to chyba zdroja (najviac 3 požiadavky)', err && err.message);
  }

  console.log(`\n${passed} prešlo, ${failed} zlyhalo`);
  process.exit(failed ? 1 : 0);
})();
