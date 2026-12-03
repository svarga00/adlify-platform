// ============================================================================
// Testy: hľadanie ubytovania — cesta z ubytovaní na stavbu (matica)
// Spustenie:  node app/lib/lodging/routing.test.js
// ============================================================================
const RT = require('./routing.js');

let passed = 0, failed = 0;
function eq(a, e, msg) {
  const x = JSON.stringify(a), y = JSON.stringify(e);
  if (x === y) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}\n    čakal som: ${y}\n    dostal:    ${x}`); }
}
function ok(c, msg, d) { if (c) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}${d ? `\n    ${d}` : ''}`); } }

const SITE = { lat: 48.3705, lng: 10.8978 };
const A = { lat: 48.4011, lng: 10.8703 }, B = { lat: 48.3601, lng: 10.9052 };
const res = (json, okk = true, status = 200) => ({ ok: okk, status, json: async () => json });

(async () => {
  console.log('OSRM (bez kľúča)');
  const url = RT.osrmUrl(SITE, [A, B]);
  ok(url.startsWith('https://router.project-osrm.org/table/v1/driving/10.897800,48.370500;10.870300,48.401100;10.905200,48.360100?'), 'stavba je bod 0, súradnice lng,lat', url);
  ok(url.includes('sources=1;2') && url.includes('destinations=0') && url.includes('annotations=distance,duration'), 'z ubytovaní na stavbu, vzdialenosť aj čas');
  eq(RT.pickOsrm({ code: 'Ok', distances: [[5230.4], [null]], durations: [[612], [null]] }, 2), [{ km: 5.2, minutes: 10 }, null], 'metre a sekundy → km a minúty; bez cesty null');
  eq(RT.pickOsrm({ code: 'NoTable' }, 2), null, 'chybová odpoveď sa nečíta ako nula');

  console.log('\nOpenRouteService (s kľúčom)');
  const b = RT.orsBody(SITE, [A, B]);
  eq([b.locations[0], b.sources, b.destinations, b.metrics], [[10.8978, 48.3705], [1, 2], [0], ['distance', 'duration']], 'telo dotazu: [lng, lat], zdroje 1…n, cieľ 0');
  eq(RT.pickOrs({ distances: [[1500], [42000]], durations: [[180], [2400]] }, 2), [{ km: 1.5, minutes: 3 }, { km: 42, minutes: 40 }], 'odpoveď ORS');

  console.log('\nPoskytovateľ');
  {
    const calls = [];
    const p = RT.provider({ env: {}, fetch: async (u, o) => { calls.push([u, o]); return res({ code: 'Ok', distances: [[1000], [2000]], durations: [[60], [120]] }); } });
    const out = await p.matrix(SITE, [A, null, B, { lat: 0, lng: 0 }]);
    eq(p.id, 'osrm', 'bez kľúča OSRM');
    eq(out, [{ km: 1, minutes: 1 }, null, { km: 2, minutes: 2 }, null], 'jedno volanie pre všetky; bod bez súradníc ostane null na svojom mieste');
    eq(calls.length, 1, 'jedno maticové volanie');
    ok(!String(calls[0][0]).includes('key') && !JSON.stringify(calls[0][1].headers).includes('Authorization'), 'OSRM bez kľúča v adrese aj hlavičke');
  }
  {
    const calls = [];
    const p = RT.provider({ env: { ORS_API_KEY: 'tajny' }, fetch: async (u, o) => { calls.push([u, o]); return res({ distances: [[1000]], durations: [[60]] }); } });
    await p.matrix(SITE, [A]);
    eq([p.id, calls[0][0], calls[0][1].headers.Authorization, calls[0][1].method], ['ors', RT.ORS, 'tajny', 'POST'], 's kľúčom ORS; kľúč ide v hlavičke zo servera');
  }
  {
    const many = Array.from({ length: 200 }, (_, i) => ({ lat: 48.3 + i / 1000, lng: 10.8 }));
    let n = 0;
    const p = RT.provider({ env: {}, fetch: async (u) => { n++; const k = u.split('sources=')[1].split('&')[0].split(';').length; return res({ code: 'Ok', distances: Array(k).fill([1000]), durations: Array(k).fill([60]) }); } });
    const out = await p.matrix(SITE, many);
    ok(n === 3 && out.every(x => x && x.km === 1), 'veľa ubytovaní sa rozdelí na dávky po 90', `volaní ${n}`);
  }
  {
    const p = RT.provider({ env: {}, fetch: async () => res({}, false, 429) });
    let err = null; try { await p.matrix(SITE, [A]); } catch (e) { err = e; }
    ok(err && /neodpovedala \(429\)/.test(err.message), 'výpadok služby je chyba so zrozumiteľnou správou', err && err.message);
    eq(await RT.provider({ env: {}, fetch: async () => { throw new Error('nemá sa volať'); } }).matrix(null, [A]), [null], 'bez súradníc stavby sa nič nevolá');
  }

  console.log(`\n${passed} prešlo, ${failed} zlyhalo`);
  process.exit(failed ? 1 : 0);
})();
