// ============================================================================
// Testy: hľadanie ubytovania — jeden beh od stavby po výsledky
// Spustenie:  node app/lib/lodging/hunt.test.js
// ============================================================================
// Bez siete a bez databázy: zdroje, mapa adries, trasy aj cache sú podvrhnuté.
// ============================================================================
global.window = global;
require('../money.js');
const H = require('./hunt.js');

let passed = 0, failed = 0;
function eq(a, e, msg) {
  const x = JSON.stringify(a), y = JSON.stringify(e);
  if (x === y) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}\n    čakal som: ${y}\n    dostal:    ${x}`); }
}
function ok(c, msg, d) { if (c) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}${d ? `\n    ${d}` : ''}`); } }

const SITE = { lat: 48.3705, lng: 10.8978, label: 'Augsburg' };
const SEARCH = { id: 's1', site_address: 'Augsburg', date_from: '2027-01-18', date_to: '2027-02-01', persons: 4, radius_km: 25,
  max_price_pppn: null, max_drive_min: 20, requirements: {}, sources: [] };
const src = (id, list, fail) => ({ id, label: id, calls: 0, async search() { this.calls++; if (fail) throw new Error(fail); return list; } });
const A = { title: 'Monteurzimmer Lech', phone: '0821 5550101', lat: 48.38, lng: 10.90, price: '18', price_unit: 'person_night', capacity: 6, url: 'https://a.example/1' };
const A2 = { title: 'Zimmer Lech (iný portál)', mobile: '+49 821 555 0101', url: 'https://b.example/7', email: 'lech@x.de' };
const B = { title: 'Pension Stadtbergen', address: 'Bauernstr. 3', postal_code: '86391', city: 'Stadtbergen', price: '90', price_unit: 'unit_night', capacity: 3, url: 'https://b.example/8' };
const FAR = { title: 'Hotel München', lat: 48.137, lng: 11.575, url: 'https://a.example/far' };

function deps(over = {}) {
  const log = { geocode: [], matrix: [], progress: [], cacheSet: [] };
  return { log,
    geocode: async (a) => { log.geocode.push(a); return /Bauernstr/.test(a) ? { lat: 48.36, lng: 10.84 } : /Augsburg/.test(a) ? SITE : null; },
    matrix: async (site, pts) => { log.matrix.push(pts); return pts.map((p, i) => (p ? { km: 5 + i * 10, minutes: 9 + i * 15 } : null)); },
    client: () => ({}),
    cacheGet: async () => null,
    cacheSet: async (s, k, l) => { log.cacheSet.push([s, k, l.length]); },
    progress: async (p) => { log.progress.push(p); },
    ...over };
}

(async () => {
  console.log('Beh hľadania');
  {
    const d = deps();
    const out = await H.run({ search: SEARCH, connectors: [src('a', [A, FAR]), src('b', [A2, B])], deps: d });
    eq(out.site, SITE, 'stavba sa nájde podľa adresy');
    eq(out.results.map(r => r.title), ['Monteurzimmer Lech', 'Pension Stadtbergen'], 'duplicita zlúčená, ubytovanie mimo okruhu vypadlo, zoradené podľa dojazdu');
    const [x, y] = out.results;
    eq([x.price_pppn, x.price_is_derived, x.price_total, x.email, x.source_links.map(l => l.url)], ['18.00', false, '1008.00', 'lech@x.de', ['https://a.example/1', 'https://b.example/7']],
      'cena na osobu a noc, odhad spolu, kontakt a odkazy z oboch zdrojov');
    eq([y.price_pppn, y.price_is_derived, y.flags], ['30.00', true, ['partial_capacity', 'too_far']], 'cena za byt prepočítaná a označená; čiastočná kapacita a dlhý dojazd');
    eq([x.distance_km, x.drive_min, y.distance_km, y.drive_min], ['5.0', 9, '15.0', 24], 'km a minúty na stavbu pri každom výsledku');
    ok(d.log.matrix.length === 1 && d.log.matrix[0].length === 2, 'vzdialenosti jedným maticovým volaním');
    eq(d.log.geocode, ['Augsburg', 'Bauernstr. 3, 86391 Stadtbergen'], 'adresu bez súradníc dohľadá, ostatné nie');
    eq(out.source_errors, {}, 'bez chýb');
    ok(d.log.cacheSet.length === 2 && d.log.progress.some(p => p.a && p.a.state === 'running') && d.log.progress.at(-1).step === 'done' && d.log.progress.at(-1).a.count === 2,
      'výsledky zdrojov idú do cache a priebeh hovorí, ktorý zdroj beží');
    ok(!out.results.some(r => 'available' in r || r.flags.includes('available')), 'z inzerátu nikdy nevznikne „voľné"');
  }

  console.log('\nVýpadky');
  {
    const out = await H.run({ search: SEARCH, connectors: [src('a', [A]), src('b', [], 'Zdroj odpovedal chybou 503')], deps: deps() });
    eq([out.results.length, out.source_errors], [1, { b: 'Zdroj odpovedal chybou 503' }], 'výpadok jedného zdroja: výsledky z druhého a chyba v source_errors, žiadny pád');
    eq(out.progress.b.state, 'error', 'priebeh ukáže, ktorý zdroj zlyhal');
  }
  {
    const out = await H.run({ search: SEARCH, connectors: [src('a', [], 'x'), src('b', [], 'y')], deps: deps() });
    eq([out.results, Object.keys(out.source_errors)], [[], ['a', 'b']], 'keď zlyhajú všetky zdroje, hľadanie skončí bez výsledkov, nie pádom');
  }
  {
    const out = await H.run({ search: SEARCH, connectors: [src('a', [A, { title: 'Bez adresy' }])], deps: deps({ matrix: async () => { throw new Error('Služba na trasy neodpovedala (502)'); } }) });
    eq(out.results.map(r => [r.title, r.distance_km, r.flags]), [['Bez adresy', null, ['no_coords']], ['Monteurzimmer Lech', null, ['no_route']]],
      'bez trás ostanú výsledky s dôvodom, prečo km a minúty chýbajú');
    eq(out.source_errors.routing, 'Služba na trasy neodpovedala (502)', 'chyba trás je zapísaná');
  }
  {
    let err = null;
    try { await H.run({ search: { ...SEARCH, site_address: 'Xyzabc 99' }, connectors: [src('a', [A])], deps: deps() }); } catch (e) { err = e; }
    ok(err && err.code === 'site_not_found' && /PSČ/.test(err.message), 'nenájdená adresa stavby je zrozumiteľná chyba', err && err.message);
  }

  console.log('\nNáhľadové obrázky');
  {
    const asked = [];
    const W = (n, o = {}) => ({ title: `Pension ${n}`, lat: 48.37 + n / 1000, lng: 10.9, website: `https://pension${n}.example/`, url: `https://www.openstreetmap.org/node/${n}`, source: 'osm', ...o });
    const list = [W(1), W(2, { website: 'https://www.booking.com/hotel/de/x.html' }), W(3, { website: null }), W(4, { website: 'https://www.monteurzimmer.de/zimmer/1' }), W(5)];
    const d = deps({ preview: async (u) => { asked.push(u); if (/pension5/.test(u)) throw new Error('web spadol'); return { image: /pension1/.test(u) ? 'https://pension1.example/foto.jpg' : 'http://nezabezpecene.example/x.jpg' }; } });
    const out = await H.run({ search: { ...SEARCH, max_drive_min: null }, connectors: [src('osm', list)], deps: d });
    eq(asked.sort(), ['https://pension1.example/', 'https://pension5.example/'], 'obrázok sa hľadá len na vlastnom webe ubytovania — nie na portáli, rezervačnom systéme ani bez webu');
    eq(out.results.map(r => [r.title, r.image_url]).sort(), [['Pension 1', 'https://pension1.example/foto.jpg'], ['Pension 2', null], ['Pension 3', null], ['Pension 4', null], ['Pension 5', null]],
      'uloží sa len adresa obrázka (https); spadnutý web hľadanie nezhodí');
    eq([out.progress.images, out.source_errors], [1, {}], 'priebeh povie, koľko obrázkov sa našlo; chyba webu nie je chyba hľadania');
    const many = Array.from({ length: 40 }, (_, i) => W(100 + i));
    const d2 = deps({ preview: async (u) => { asked.push(u); return null; } });
    asked.length = 0;
    await H.run({ search: { ...SEARCH, max_drive_min: null }, connectors: [src('osm', many)], deps: d2 });
    eq(asked.length, 24, 'obrázky len pre 24 najbližších ubytovaní');
    asked.length = 0;
    await H.run({ search: SEARCH, connectors: [src('osm', [W(1)])], deps: deps() });
    eq(asked.length, 0, 'bez náhľadovej služby sa nič nesťahuje');
  }

  console.log('\nCache a limity');
  {
    const a = src('a', [A]);
    const out = await H.run({ search: SEARCH, connectors: [a], deps: deps({ cacheGet: async () => [B] }) });
    eq([a.calls, out.results.map(r => r.title), out.progress.a.state], [0, ['Pension Stadtbergen'], 'cached'], 'ten istý dopyt do 24 hodín sa na zdroj nepýta znova');
  }
  {
    const many = Array.from({ length: 40 }, (_, i) => ({ title: `Zimmer ${i}`, address: `Gasse ${i + 1}`, postal_code: '86150', city: 'Augsburg' }));
    const d = deps({ geocode: async (a) => { d.log.geocode.push(a); return a === 'Augsburg' ? SITE : { lat: 48.37, lng: 10.9 }; } });
    const out = await H.run({ search: SEARCH, connectors: [src('a', many)], deps: d });
    eq([d.log.geocode.length - 1, out.results.filter(r => r.flags.includes('no_coords')).length], [30, 10], 'adries sa dohľadá najviac 30, zvyšok ostane „bez polohy"');
  }
  {
    const s = { ...SEARCH, site_lat: 48.3705, site_lng: 10.8978 };
    const d = deps();
    await H.run({ search: s, connectors: [src('a', [A])], deps: d });
    eq(d.log.geocode, [], 'stavba so súradnicami (zo zákazky) sa znova nehľadá');
  }

  console.log(`\n${passed} prešlo, ${failed} zlyhalo`);
  process.exit(failed ? 1 : 0);
})();
