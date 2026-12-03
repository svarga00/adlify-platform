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
  console.log('\nPreťažený server');
  const NOM = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'nominatim-hotel.json'), 'utf8'));
  const mk = () => C.create({ ...fast, limits: { ...require('../sources.js').LIMITS, ...Osm.limits }, fetch: null });
  const run = async (handler) => {
    const seen = [];
    const client = C.create({ ...fast, limits: { ...require('../sources.js').LIMITS, ...Osm.limits }, fetch: async (u, o) => { seen.push(String(u)); return handler(String(u), o, seen.length); } });
    let list = null, err = null;
    try { list = await Osm.search(Q, client, { sleep: async () => {} }); } catch (e) { err = e; }
    return { list, err, seen, used: client.used() };
  };
  const json = (j, status = 200) => ({ ok: status < 400, status, json: async () => j });
  {
    const r = await run((u, o, n) => (n === 1 ? json({}, 504) : json(SAMPLE)));
    ok(r.list && r.list.length === 3 && r.seen.length === 2 && r.seen[1].includes('private.coffee'), 'keď hlavný server vráti 504, skúsi sa ďalší', r.seen.join(' '));
  }
  {
    const r = await run((u, o, n) => (n <= 4 ? json({}, 504) : json(SAMPLE)));
    ok(r.list && r.list.length === 3 && r.seen.length === 5 && r.seen[4] === Osm.MIRRORS[0], 'po všetkých zrkadlách sa hlavný server skúsi ešte raz', r.seen.join(' '));
  }
  {
    const r = await run((u) => (u.includes('nominatim') ? json(NOM) : json({}, 504)));
    ok(r.list && r.seen.filter(u => u.includes('interpreter')).length === 5 && r.seen.filter(u => u.includes('nominatim')).length === 3, 'keď Overpass neodpovie nikde, hľadá sa cez Nominatim (hotely, penzióny, apartmány)');
    eq(r.list.map(l => l.title), ['Hotel Lechpark', 'Pension Monteurzimmer Süd'], 'len ubytovanie s názvom v okruhu, každé raz (aj keď ho vrátia tri hľadania)');
    eq([r.list[0].url, r.list[0].address, r.list[0].postal_code, r.list[0].city, r.list[0].phone, r.list[0].capacity, r.list[1].email, r.list[1].city, r.list[1].url],
      ['https://www.openstreetmap.org/node/5001', 'Neuburger Straße 40', '86167', 'Augsburg', '+49 821 555 0303', 40, 'info@sued.example', 'Augsburg', 'https://www.openstreetmap.org/way/6002'],
      'adresa, kontakt a odkaz na originál aj zo zálohy');
    const u = new URL(r.seen.find(x => x.includes('nominatim')));
    const vb = u.searchParams.get('viewbox').split(',').map(Number);
    ok(u.searchParams.get('q') === '[hotel]' && u.searchParams.get('bounded') === '1' && vb[0] < Q.site.lng && vb[2] > Q.site.lng && vb[1] > Q.site.lat && vb[3] < Q.site.lat
      && Math.abs((vb[1] - vb[3]) * 111.2 - 50) < 1, 'obdĺžnik okolo stavby podľa okruhu (25 km na každú stranu)', u.search);
    eq(r.used, { page: 8, detail: 0 }, 'najviac 8 pokusov na jedno hľadanie');
  }
  {
    const r = await run((u) => (u.includes('nominatim') ? json([]) : json({}, 504)));
    eq(r.list, [], 'keď záloha odpovie, že v okolí nič nie je, je to prázdny výsledok, nie chyba');
  }
  {
    const r = await run((u) => json({}, u.includes('kumi') ? 429 : 504));
    ok(r.err && /skúste „Hľadať znova" o pár minút/.test(r.err.message) && /overpass-api\.de: chyba 504/.test(r.err.message) && /overpass\.kumi\.systems: chyba 429/.test(r.err.message)
      && /nominatim\.openstreetmap\.org/.test(r.err.message), 'keď nejde nič, chyba povie, čo robiť, a ktorý server čo odpovedal', r.err && r.err.message);
  }
  ok(/\[timeout:12\]\[maxsize:33554432\]/.test(Osm.query(Q)), 'dotaz si pýta málo času a pamäte — preťažený server ho pustí skôr', Osm.query(Q));
  void mk;

  console.log(`\n${passed} prešlo, ${failed} zlyhalo`);
  process.exit(failed ? 1 : 0);
})();
