// ============================================================================
// DANUBRA — hľadanie ubytovania pre stavbu (na pozadí)
// ============================================================================
// Appka založí hľadanie (`danubra_accommodation_searches`, stav queued)
// a zavolá túto funkciu s { search_id }. Tá:
//
//   1. overí, kto volá (člen appky s právom na Ubytovania alebo Zákazky),
//   2. nájde stavbu na mape, prejde vybrané zdroje, zlúči duplicity,
//      prepočíta ceny, dopočíta cestu na stavbu a k najbližším ubytovaniam
//      s vlastným webom doplní náhľadový obrázok (app/lib/lodging/hunt.js),
//   3. zapíše výsledky a stav done; chyby zdrojov sú v source_errors.
//      failed je len vtedy, keď sa nenájde adresa stavby alebo beh spadne.
//
// Spúšťa sa len na vyžiadanie človekom — nič plošné ani plánované. Pravidlá
// pre zdroje (tempo, počty stránok, cache 24 h) sú v app/lib/lodging/sources.
// Stav priebežne číta appka z riadku hľadania (progress).
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ORS_API_KEY (voliteľné —
//      bez neho sa trasy počítajú cez verejný OSRM)
// ============================================================================
const { createClient } = require('@supabase/supabase-js');
const Hunt = require('../../app/lib/lodging/hunt.js');
const S = require('../../app/lib/lodging/sources.js');
const Sources = require('../../app/lib/lodging/sources/index.js');
const Client = require('../../app/lib/lodging/sources/client.js');
const Routing = require('../../app/lib/lodging/routing.js');
const R = require('../../app/lib/route.js');
const SM = require('../../app/lib/marketing/sitemeta.js');

const supabase = createClient(
  process.env.SUPABASE_URL || 'https://eidkljfaeqvvegiponwl.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY
);
const guard = require('../../app/lib/server-guard.js')(supabase);

const UA = Client.UA;
const T = 'danubra_accommodation_searches';
const pauza = (ms) => new Promise(r => setTimeout(r, ms));
const normQ = (a) => String(a || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 300);

/** Adresa → súradnice: najprv cache, potom Nominatim (1 dotaz za sekundu). */
function geocoder() {
  let last = 0;
  return async function geocode(address) {
    const q = normQ(address);
    if (q.length < 3) return null;
    const { data: hit } = await supabase.from('danubra_geocode_cache').select('lat,lng,label,created_at').eq('query', q).maybeSingle();
    if (hit && hit.lat != null && hit.lng != null) return { lat: Number(hit.lat), lng: Number(hit.lng), label: hit.label || '' };
    // Nenájdená adresa sa nepýta znova 30 dní.
    if (hit && Date.now() - Date.parse(hit.created_at) < 30 * 864e5) return null;
    let found = null;
    for (const v of R.variants(address).slice(0, 2)) {
      const wait = 1100 - (Date.now() - last);
      if (wait > 0) await pauza(wait);
      last = Date.now();
      try {
        const res = await fetch(R.geocodeUrl(v), { headers: { 'User-Agent': UA, 'Accept-Language': 'de,sk;q=0.8' } });
        if (res.ok) found = R.pickPlace(await res.json());
      } catch (e) { found = null; }
      if (found) break;
    }
    await supabase.from('danubra_geocode_cache').upsert({ query: q, lat: found ? found.lat : null, lng: found ? found.lng : null,
      label: found ? found.label : null, created_at: new Date().toISOString() }, { onConflict: 'query' });
    return found;
  };
}

/**
 * Náhľadový obrázok (og:image) z vlastného webu ubytovania. Stránku sťahuje
 * tá istá bezpečná cesta ako náhľady firiem (overená adresa, žiadne vnútorné
 * siete, najviac 3 presmerovania). Obrázok sa nekopíruje — vráti sa adresa.
 */
async function previewOf(url, fetchPage) {
  const r = await fetchPage(url);
  if (!r || !r.ok) return null;
  const m = SM.extract(r.html, r.url);
  return { image: m.og_image || null };
}
const defaultFetchPage = (url) => {
  const Urls = require('./danubra-leads-from-urls-background.js');
  return Urls.fetchPage(url, { request: (u) => Urls.requestOnce(u, { timeoutMs: 6000, maxBytes: 700000 }) });
};

async function handle(event, d = {}) {
  const fetchPage = d.fetchPage || defaultFetchPage;
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch { return; }
  const id = body.search_id;
  if (!id) return;

  // Len člen appky s právom na Ubytovania alebo Zákazky (Supabase je spoločný s Adlify).
  const g = await guard.check(event, { key: ['accommodations', 'subcontracts'] });
  if (!g.ok) return;

  const { data: s } = await supabase.from(T).select('*').eq('id', id).is('archived_at', null).maybeSingle();
  if (!s || s.status !== 'queued') return;
  await supabase.from(T).update({ status: 'running', started_at: new Date().toISOString(), error: null, source_errors: {}, progress: { step: 'site' } }).eq('id', id);

  try {
    const routing = Routing.provider({ env: process.env, fetch, userAgent: UA });
    const out = await Hunt.run({
      search: s,
      connectors: Sources.forIds(s.sources),
      deps: {
        geocode: geocoder(),
        matrix: (site, points) => routing.matrix(site, points),
        // Limity sú pre všetky zdroje rovnaké; zdroj si smie povedať vlastný počet pokusov (OSM).
        client: (sid) => Client.create({ fetch, limits: { ...S.LIMITS, ...((Sources.CONNECTORS[sid] || {}).limits || {}) } }),
        cacheGet: async (source, key) => {
          const { data } = await supabase.from('danubra_accommodation_source_cache').select('listings,fetched_at')
            .eq('source', source).eq('cache_key', key).maybeSingle();
          return data && Date.now() - Date.parse(data.fetched_at) < S.LIMITS.cacheHours * 36e5 ? data.listings : null;
        },
        cacheSet: async (source, key, listings) => {
          await supabase.from('danubra_accommodation_source_cache').upsert({ source, cache_key: key, listings, fetched_at: new Date().toISOString() },
            { onConflict: 'source,cache_key' });
        },
        preview: (url) => previewOf(url, fetchPage),
        progress: async (p) => { await supabase.from(T).update({ progress: p }).eq('id', id); },
      },
    });

    // Opakovaný beh toho istého hľadania staré výsledky nahradí (archivuje ich spúšťač 066).
    const rows = out.results.map(r => ({ ...r, search_id: id, created_by: s.created_by || g.user.id }));
    for (let i = 0; i < rows.length; i += 50) {
      const { error } = await supabase.from('danubra_accommodation_results').insert(rows.slice(i, i + 50));
      if (error) throw new Error(`Výsledky sa nepodarilo zapísať: ${error.message}`);
    }
    await supabase.from(T).update({ status: 'done', finished_at: new Date().toISOString(), site_lat: out.site.lat, site_lng: out.site.lng,
      site_label: out.site.label || s.site_label || null, source_errors: out.source_errors, progress: { ...out.progress, routing: routing.id } }).eq('id', id);
  } catch (e) {
    await supabase.from(T).update({ status: 'failed', finished_at: new Date().toISOString(),
      error: String((e && e.message) || e).slice(0, 500) }).eq('id', id);
    console.error('lodging-hunt', id, e);
  }
};

exports.handle = handle;
exports.handler = (event) => handle(event);
