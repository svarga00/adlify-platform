// ============================================================================
// DANUBRA — hľadanie ubytovania na pozadí (danubra-lodging-hunt-background)
// Spustenie:  node app/tests/lodging-hunt.test.js
// ============================================================================
// Bez siete: Supabase je v pamäti (fake-supabase.js), mapa adries, zdroj
// ubytovaní aj trasy sú podvrhnuté cez global.fetch. Stráži sa:
//   * hľadanie spustí len člen s právom na Ubytovania alebo Zákazky,
//   * výsledky majú cenu, km a minúty alebo dôvod, prečo chýbajú,
//   * výpadok zdroja skončí stavom done s chybou v source_errors, nie pádom,
//   * nenájdená adresa stavby skončí stavom failed so zrozumiteľnou vetou,
//   * adresy a výsledky zdroja idú do cache a druhýkrát sa nepýtajú,
//   * migrácia 097 nepúšťa anonyma a cache nechá len serveru,
//   * adresa a kontakt ubytovania sa nedostanú do verejných výstupov.
// ============================================================================
const Module = require('module');
const fs = require('fs');
const path = require('path');
const F = require('./fake-supabase.js');

process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
delete process.env.ORS_API_KEY;

let passed = 0, failed = 0;
function ok(c, msg, extra) {
  if (c) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.log(`  ✗ ${msg}${extra ? `\n    ${extra}` : ''}`); }
}

const holder = { sb: null };
const proxy = { from: (...a) => holder.sb.from(...a), rpc: (...a) => holder.sb.rpc(...a), auth: { getUser: (...a) => holder.sb.auth.getUser(...a) } };
const origLoad = Module._load;
Module._load = function (request) {
  if (request === '@supabase/supabase-js') return { createClient: () => proxy };
  return origLoad.apply(this, arguments);
};
// Čakanie medzi požiadavkami (2 s na zdroj, 1 s na mapu adries) v teste nečaká.
const realTimeout = global.setTimeout;
global.setTimeout = (fn, ms, ...a) => realTimeout(fn, Math.min(ms || 0, 1), ...a);

const ROOT = path.join(__dirname, '..', '..');
const HF = require(path.join(ROOT, 'netlify', 'functions', 'danubra-lodging-hunt-background.js'));
// Weby ubytovaní sa v teste nesťahujú zo siete — stránku dodá `pages`.
const pages = { calls: [], html: '<html><head><meta property="og:image" content="/img/haus.jpg"><title>Monteurzimmer Lechhausen</title></head><body></body></html>' };
const fn = (event) => HF.handle(event, { fetchPage: async (url) => { pages.calls.push(url); return pages.html ? { ok: true, url, html: pages.html, headers: {} } : { ok: false, url, error: 'Stránka vrátila chybu 500.' }; } });
const OSM = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'lib', 'lodging', 'sources', 'fixtures', 'osm-augsburg.json'), 'utf8'));
const NOM = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'lib', 'lodging', 'sources', 'fixtures', 'nominatim-hotel.json'), 'utf8'));

const net = { calls: [], overpass: 'ok', nominatim: 'ok', osrm: 'ok' };
global.fetch = async (url, o = {}) => {
  const u = String(url);
  net.calls.push(u);
  const json = (j, status = 200) => ({ ok: status < 400, status, json: async () => j });
  if (u.includes('nominatim.openstreetmap.org')) {
    // Záložné hľadanie ubytovania (q=[hotel] v obdĺžniku) — iné než hľadanie adresy.
    if (/q=%5B/.test(u)) return net.overpass === 'fallback' ? json(NOM) : json({}, 503);
    if (net.nominatim === 'none' || /Xyzabc/.test(decodeURIComponent(u))) return json([]);
    return json([{ lat: '48.3705', lon: '10.8978', display_name: 'Augsburg, Bayern, Deutschland' }]);
  }
  if (u.includes('overpass') || u.includes('maps.mail.ru')) return net.overpass === 'ok' ? json(OSM) : json({}, 504);
  if (u.includes('router.project-osrm.org')) {
    if (net.osrm !== 'ok') return json({}, 502);
    const n = u.split('sources=')[1].split('&')[0].split(';').length;
    return json({ code: 'Ok', distances: Array.from({ length: n }, (_, i) => [3000 + i * 4000]), durations: Array.from({ length: n }, (_, i) => [420 + i * 600]) });
  }
  throw new Error(`nečakaná adresa v teste: ${u}`);
};

const SEARCH = { id: 's1', site_address: 'Augsburg', date_from: '2027-01-18', date_to: '2027-02-01', persons: 4, radius_km: 25,
  requirements: {}, sources: ['osm', 'monteurzimmer'], status: 'queued', archived_at: null, created_by: 'u-admin' };
function reset(over = {}) {
  holder.sb = F.create({
    danubra_members: [{ user_id: 'u-admin', role: 'admin', active: true }, { user_id: 'u-rec', role: 'recruiter', active: true, modules: ['recruiting'] },
      { user_id: 'u-sub', role: 'custom', active: true, modules: ['subcontracts'] }],
    danubra_accommodation_searches: [{ ...SEARCH }], danubra_accommodation_results: [], danubra_geocode_cache: [], danubra_accommodation_source_cache: [],
    ...over,
  }, { users: { admin: { id: 'u-admin' }, rec: { id: 'u-rec' }, sub: { id: 'u-sub' } } });
  net.calls = []; net.overpass = 'ok'; net.nominatim = 'ok'; net.osrm = 'ok'; pages.calls = [];
  return holder.sb;
}
const call = (jwt, body = { search_id: 's1' }) => fn({ httpMethod: 'POST', headers: jwt ? { authorization: `Bearer ${jwt}` } : {}, body: JSON.stringify(body) });
const S1 = (sb) => sb.db.danubra_accommodation_searches[0];

(async () => {
  console.log('Kto smie hľadať');
  {
    let sb = reset(); await call(null);
    ok(S1(sb).status === 'queued' && net.calls.length === 0, 'bez prihlásenia sa nič nespustí a nikam sa nevolá');
    sb = reset(); await call('rec');
    ok(S1(sb).status === 'queued' && net.calls.length === 0, 'člen bez práva na Ubytovania ani Zákazky nie');
    sb = reset(); await call('sub');
    ok(S1(sb).status === 'done', 'člen s právom na Zákazky áno', JSON.stringify(S1(sb)));
  }

  console.log('\nHľadanie „Augsburg, 4 osoby, 14 nocí"');
  {
    const sb = reset(); await call('admin');
    const s = S1(sb), rows = sb.db.danubra_accommodation_results;
    ok(s.status === 'done' && s.finished_at && s.started_at && s.site_lat === 48.3705 && s.site_lng === 10.8978, 'stav done, stavba má súradnice', JSON.stringify(s));
    ok(rows.length === 3 && rows.every(r => r.search_id === 's1'), 'výsledky sú zapísané k hľadaniu', String(rows.length));
    ok(rows.every(r => (r.distance_km != null && r.drive_min != null) || r.flags.some(f => ['no_coords', 'no_route'].includes(f))), 'každý výsledok má km a minúty alebo dôvod, prečo chýbajú');
    ok(rows.every(r => typeof r.distance_km === 'string' && Number.isInteger(r.drive_min)), 'km ako text pre numeric, minúty celé číslo');
    ok(rows.every(r => r.price_pppn === null && r.price_is_derived === false), 'OpenStreetMap nemá ceny — „na dopyt", nič vymyslené');
    ok(rows.every(r => Array.isArray(r.source_links) && r.source_links[0].url.startsWith('https://www.openstreetmap.org/')), 'pri každom je odkaz na originál');
    ok(JSON.stringify(s.source_errors) === '{}' && s.progress.osm.state === 'done' && s.progress.osm.count === 3 && s.progress.routing === 'osrm', 'priebeh: zdroj hotový, trasy cez OSRM', JSON.stringify(s.progress));
    ok(!('monteurzimmer' in s.progress), 'nezapnutý zdroj (portál bez overených podmienok) sa nespustil, hoci prišiel z formulára');
    ok(net.calls.filter(u => u.includes('router.project-osrm.org')).length === 1, 'vzdialenosti jedným maticovým volaním');
    ok(sb.db.danubra_geocode_cache.length === 1 && sb.db.danubra_geocode_cache[0].query === 'augsburg' && sb.db.danubra_accommodation_source_cache.length === 1, 'adresa stavby aj výsledky zdroja sú v cache');
    ok(!rows.some(r => 'description' in r || 'photos' in r || 'available' in r), 'bez popisov, skopírovaných fotiek a bez stavu „voľné"');
    const lech = rows.find(r => r.title === 'Monteurzimmer Lechhausen');
    ok(pages.calls.length === 1 && pages.calls[0] === 'https://lechhausen.example' && lech.image_url === 'https://lechhausen.example/img/haus.jpg'
      && rows.filter(r => r.image_url).length === 1 && s.progress.images === 1,
      'náhľadový obrázok: len adresa z vlastného webu ubytovania, ostatné bez obrázka', JSON.stringify([pages.calls, rows.map(r => r.image_url), s.progress]));

    // To isté hľadanie znova: nič sa nepýta mapy adries ani zdroja.
    sb.db.danubra_accommodation_searches.push({ ...SEARCH, id: 's2' });
    net.calls = [];
    await call('admin', { search_id: 's2' });
    ok(sb.db.danubra_accommodation_searches[1].status === 'done' && sb.db.danubra_accommodation_searches[1].progress.osm.state === 'cached'
      && !net.calls.some(u => u.includes('nominatim') || u.includes('overpass')), 'ten istý dopyt do 24 hodín ide z cache', net.calls.join(' '));
    net.calls = [];
    await call('admin');
    ok(net.calls.length === 0, 'hotové hľadanie sa druhým volaním nespustí znova');
  }

  console.log('\nVýpadky');
  {
    const sb = reset(); net.overpass = 'down'; await call('admin');
    const s = S1(sb);
    ok(s.status === 'done' && /Mapa ubytovaní teraz neodpovedá/.test(s.source_errors.osm || '') && /overpass-api\.de: chyba 504/.test(s.source_errors.osm)
      && sb.db.danubra_accommodation_results.length === 0, 'výpadok zdroja: stav done s chybou v source_errors (aj s menami serverov), nie pád', JSON.stringify(s));
    ok(sb.db.danubra_accommodation_source_cache.length === 0, 'chyba zdroja sa do cache nezapíše — ďalšie hľadanie to skúsi znova');
  }
  {
    const sb = reset(); net.overpass = 'fallback'; await call('admin');
    const s = S1(sb), rows = sb.db.danubra_accommodation_results;
    ok(s.status === 'done' && JSON.stringify(s.source_errors) === '{}' && rows.length === 2 && rows.every(r => r.drive_min != null),
      'preťažený Overpass: výsledky prídu zo zálohy (Nominatim), s cestou na stavbu', JSON.stringify([s.source_errors, rows.length]));
  }
  {
    const sb = reset(); net.osrm = 'down'; await call('admin');
    const s = S1(sb), rows = sb.db.danubra_accommodation_results;
    ok(s.status === 'done' && rows.length === 3 && rows.every(r => r.distance_km === null && r.flags.includes('no_route')) && /trasy/.test(s.source_errors.routing || ''),
      'výpadok trás: výsledky ostanú, s príznakom „bez trasy" a chybou v source_errors', JSON.stringify(s.source_errors));
  }
  {
    const sb = reset({ danubra_accommodation_searches: [{ ...SEARCH, site_address: 'Xyzabc 99' }] }); await call('admin');
    const s = S1(sb);
    ok(s.status === 'failed' && /Adresu stavby sa nepodarilo nájsť/.test(s.error) && sb.db.danubra_accommodation_results.length === 0, 'nenájdená adresa stavby: failed so zrozumiteľnou vetou', JSON.stringify(s));
    ok(sb.db.danubra_geocode_cache.some(c => c.lat === null), 'aj nenájdená adresa sa zapíše, aby sa nepýtala stále');
  }

  {
    const sb = reset(); pages.html = null; await call('admin');
    ok(S1(sb).status === 'done' && sb.db.danubra_accommodation_results.length === 3 && sb.db.danubra_accommodation_results.every(r => r.image_url == null)
      && JSON.stringify(S1(sb).source_errors) === '{}', 'web ubytovania, ktorý neodpovie, hľadanie nezhodí — výsledok je len bez obrázka');
    pages.html = '<html><head><meta property="og:image" content="/img/haus.jpg"></head></html>';
  }

  console.log('\nMigrácia 097 a interné údaje');
  {
    const sql = fs.readFileSync(path.join(ROOT, 'app', 'database', 'migrations', '097_hladanie_ubytovania.sql'), 'utf8');
    const T = ['danubra_accommodation_searches', 'danubra_accommodation_results', 'danubra_accommodation_inquiries'];
    ok(T.every(t => sql.includes(`'${t}'`)) && /enable row level security/.test(sql) && /danubra_members_only/.test(sql) && /revoke all on %I from anon/.test(sql)
      && /danubra_module_read/.test(sql), 'tabuľky majú RLS: len členovia s právom modulu, anonym nič');
    ok(/array\['danubra_geocode_cache', 'danubra_accommodation_source_cache'\][\s\S]*revoke all on %I from authenticated/.test(sql), 'cache číta a píše len server');
    ok(!/\b(real|float|double precision)\b[^\n]*price|price[^\n]*\b(real|float|double precision)\b/i.test(sql) && (sql.match(/price_\w+\s+numeric\(10,2\)/g) || []).length >= 3,
      'sumy sú numeric(10,2), nikdy float');
    ok(T.every(t => new RegExp(`create table if not exists ${t} \\([\\s\\S]*?created_by\\s+uuid`).test(sql)), 'tabuľky majú id, created_at, created_by');
    const sql98 = fs.readFileSync(path.join(ROOT, 'app', 'database', 'migrations', '098_obrazok_ubytovania.sql'), 'utf8');
    ok(/add column if not exists image_url text/.test(sql98) && /image_url ~\* '\^https:\/\/'/.test(sql98) && /added_manually boolean not null default false/.test(sql98),
      '098: obrázok je len adresa (https), ručne pridaná ponuka je označená');

    // Adresa a kontakt ubytovania sú interné: tabuľku výsledkov smie čítať len
    // modul hľadania a jeho funkcia — nie dokumenty, balíky pre pracovníka ani weby.
    const hits = [];
    (function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) { if (!['node_modules', 'tests', 'fixtures', 'migrations', '.git'].includes(e.name)) walk(f); continue; }
        if (!/\.(js|html)$/.test(e.name) || /\.test\.js$/.test(e.name)) continue;
        if (/accommodation_results|accommodation_inquiries/.test(fs.readFileSync(f, 'utf8'))) hits.push(path.relative(ROOT, f));
      }
    })(ROOT);
    const allowed = ['netlify/functions/danubra-lodging-hunt-background.js', 'app/js/modules/lodging-search.js', 'app/lib/lodging/normalize.js',
      // dopyty majiteľom (099) a nočná kontrola „bez odpovede" — interné, nič z nich nejde von
      'netlify/functions/danubra-lodging-inquiry-background.js', 'netlify/functions/danubra-cron-daily.js'];
    ok(hits.every(h => allowed.includes(h)), 'výsledky hľadania nečíta žiadny dokument, balík pre pracovníka ani web', hits.filter(h => !allowed.includes(h)).join(', '));
  }

  console.log(`\n${passed} prešlo, ${failed} padlo`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`  ✗ test spadol: ${e.stack}`); console.log('\n0 prešlo, 1 padlo'); process.exit(1); });
