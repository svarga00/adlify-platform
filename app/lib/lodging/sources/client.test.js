// ============================================================================
// Testy: hľadanie ubytovania — pravidlá pre všetky zdroje (tempo a limity)
// Spustenie:  node app/lib/lodging/sources/client.test.js
// ============================================================================
const C = require('./client.js');
const S = require('../sources.js');

let passed = 0, failed = 0;
function eq(a, e, msg) {
  const x = JSON.stringify(a), y = JSON.stringify(e);
  if (x === y) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}\n    čakal som: ${y}\n    dostal:    ${x}`); }
}
function ok(c, msg, d) { if (c) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}${d ? `\n    ${d}` : ''}`); } }

(async () => {
  console.log('Pravidlá zdrojov');
  eq([S.LIMITS.minGapMs, S.LIMITS.maxPages, S.LIMITS.maxDetails, S.LIMITS.cacheHours], [2000, 3, 30, 24], '1 požiadavka za 2 s, 3 stránky, 30 detailov, cache 24 h');

  // Čas je podvrhnutý: `sleep` ho posunie, nič naozaj nečaká.
  let t = 0; const times = [], slept = [], seen = [];
  const client = C.create({ fetch: async (u, o) => { times.push(t); seen.push([u, o]); t += 300; return { ok: true, status: 200 }; },
    sleep: async (ms) => { slept.push(ms); t += ms; }, now: () => t });
  await Promise.all([client.get('https://x.example/1'), client.get('https://x.example/2'), client.get('https://x.example/3')]);
  eq(times, [0, 2000, 4000], 'tri požiadavky pustené naraz idú za sebou, každé 2 sekundy');
  ok(slept.length === 2 && slept.every(ms => ms > 0 && ms <= 2000), 'čaká sa len toľko, koľko chýba do 2 s', JSON.stringify(slept));
  ok(/DANUBRA-Hub/.test(seen[0][1].headers['User-Agent']) && /info@danubra\.eu/.test(seen[0][1].headers['User-Agent']), 'predstaví sa menom a kontaktom');

  let err = null; try { await client.get('https://x.example/4'); } catch (e) { err = e; }
  ok(err && err.name === 'LimitError' && err.kind === 'page' && seen.length === 3, 'štvrtá stránka výsledkov sa už nepýta');
  for (let i = 0; i < 30; i++) await client.get(`https://x.example/d${i}`, { kind: 'detail' });
  err = null; try { await client.get('https://x.example/d30', { kind: 'detail' }); } catch (e) { err = e; }
  ok(err && err.name === 'LimitError' && err.kind === 'detail', '31. detail sa už nepýta');
  eq(client.used(), { page: 3, detail: 30 }, 'počítadlá');
  ok(times.every((x, i) => i === 0 || x - times[i - 1] >= 2000), 'rozostup platí aj medzi stránkami a detailmi');

  const bad = C.create({ fetch: async () => ({ ok: false, status: 503 }), sleep: async () => {}, now: () => 0 });
  err = null; try { await bad.get('https://x.example/'); } catch (e) { err = e; }
  ok(err && /chybou 503/.test(err.message), 'chyba zdroja je zrozumiteľná');
  const two = C.create({ fetch: async (u) => { if (u.endsWith('a')) throw new Error('spadlo'); return { ok: true, status: 200 }; }, sleep: async () => {}, now: () => 0 });
  const r = await Promise.allSettled([two.get('https://x.example/a'), two.get('https://x.example/b')]);
  eq(r.map(x => x.status), ['rejected', 'fulfilled'], 'chyba jednej požiadavky nezastaví ďalšiu');

  console.log('\nZoznam zdrojov');
  eq(S.active(), ['osm'], 'zapnutý je len zdroj s overenými podmienkami');
  eq(S.pick(['monteurzimmer', 'osm', 'neexistuje']), ['osm'], 'nezapnutý ani neznámy zdroj sa nespustí, ani keď príde z formulára');
  eq(S.pick([]), ['osm'], 'prázdny výber = všetky zapnuté');
  ok(S.SOURCES.filter(s => !s.active).every(s => /zakazujú automatický prístup/.test(s.note) && s.forbidden && /^https:\/\//.test(s.url)), 'pri vypnutom zdroji je napísané prečo a kde si ho otvoriť ručne');
  const doc = require('fs').readFileSync(require('path').join(__dirname, '..', '..', '..', '..', 'docs', 'accommodation-sources.md'), 'utf8');
  ok(S.SOURCES.every(s => doc.includes(s.label.split(' ')[0])) && S.SOURCES.filter(s => s.forbidden).every(s => !require('./index.js').CONNECTORS[s.id]),
    'každý zdroj má zápis v docs/accommodation-sources.md a zakázaný portál nemá konektor');
  const k = (o) => S.cacheKey({ site: { lat: 48.3706, lng: 10.8978 }, radius_km: 25, date_from: '2027-01-18', date_to: '2027-02-01', persons: 4, ...o });
  ok(k({}) === k({ site: { lat: 48.3707, lng: 10.8979 } }) && k({}) !== k({ persons: 5 }) && k({}) !== k({ radius_km: 30 }) && k({}) !== k({ date_to: '2027-02-02' }),
    'kľúč cache: to isté miesto, okruh, termín a počet osôb');

  console.log('\nVlastný web ubytovania a portály');
  ok(S.ownSite('https://www.pension-lech.de/') && S.ownSite('http://hotel-rathaus.example/zimmer'), 'vlastný web ubytovania áno');
  ok(['https://www.monteurzimmer.de/x', 'https://pension.de/x', 'https://mein-monteurzimmer.de/x', 'https://www.kleinanzeigen.de/s-anzeige/1', 'https://www.booking.com/hotel/x',
    'https://www.airbnb.de/rooms/1', 'https://m.facebook.com/x', 'https://www.google.com/maps/x', 'ftp://x.example/', 'nie je adresa', ''].every(u => !S.ownSite(u)),
    'portály, rezervačné systémy a siete sa nikdy nečítajú');
  ok(S.ownSite('https://pension.de.example/') && S.ownSite('https://meine-pension.de/'), 'podobná doména nie je portál');
  eq([S.sourceOfUrl('https://www.monteurzimmer.de/de/zimmer/1'), S.sourceOfUrl('https://mein-monteurzimmer.de/x'), S.sourceOfUrl('https://www.kleinanzeigen.de/s-anzeige/1'), S.sourceOfUrl('https://pension-lech.de/')],
    ['monteurzimmer', 'mein-monteurzimmer', 'kleinanzeigen', 'web'], 'ručne vložený odkaz sa označí menom portálu');

  console.log(`\n${passed} prešlo, ${failed} zlyhalo`);
  process.exit(failed ? 1 : 0);
})();
