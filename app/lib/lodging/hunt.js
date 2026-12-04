// ============================================================================
// DANUBRA — hľadanie ubytovania: jeden beh hľadania (server)
// ============================================================================
// Čistá réžia bez databázy a bez siete — tie dodá volajúci (`deps`), aby sa
// celý beh dal vyskúšať v teste:
//
//   1. stavba → súradnice (deps.geocode, s cache)
//   2. každý zdroj: cache 24 h, inak konektor s ohľaduplným klientom;
//      chyba zdroja sa zapíše a ide sa ďalej — hľadanie kvôli nej nepadá
//   3. zlúčenie duplicít, cena na osobu a noc, príznaky (normalize.js)
//   4. ubytovania bez súradníc sa dohľadajú podľa adresy (najviac 30)
//   5. cesta z každého ubytovania na stavbu jedným maticovým volaním
//   6. náhľadový obrázok z VLASTNÉHO webu ubytovania (najbližších 24);
//      obrázok sa nekopíruje, ukladá sa len jeho adresa
//
// Inzerát nikdy neznamená „voľné" — to vzniká až po odpovedi majiteľa.
//
// Testy: node app/lib/lodging/hunt.test.js
// ============================================================================
const NZ = require('./normalize.js');
const S = require('./sources.js');
const N = require('./nearby.js');

class HuntError extends Error {
  constructor(code, message) { super(message); this.name = 'HuntError'; this.code = code; }
}

const MAX_RESULTS = 120;
const MAX_GEOCODE = 30;
const MAX_IMAGES = 24;      // najbližších ubytovaní s vlastným webom
const IMAGE_PARALLEL = 4;
const msg = (e) => String((e && e.message) || e || 'Neznáma chyba').slice(0, 600);
const hasPoint = (p) => p && p.lat != null && p.lng != null && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));

/** Odkaz na vlastný web ubytovania (nie portál, nie mapa), ak ho výsledok má. */
function ownLink(r) {
  const l = (r.source_links || []).find(x => x && x.source === 'web' && S.ownSite(x.url));
  return l ? l.url : null;
}

/** Adresa ubytovania na dohľadanie súradníc. */
function addressOf(l) {
  const a = [l.address, [l.postal_code, l.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return l.address || l.postal_code ? a : '';
}

/**
 * @param {Object} o {
 *   search      riadok danubra_accommodation_searches,
 *   connectors  [{ id, label, search(q, client) }],
 *   deps: {
 *     geocode(address) → { lat, lng, label } | null,
 *     matrix(site, points) → [{ km, minutes } | null],
 *     client(sourceId) → klient zdroja (sources/client.js),
 *     cacheGet(sourceId, key) → RawListing[] | null,  cacheSet(sourceId, key, listings),
 *     preview(url) → { image } | null  náhľad z vlastného webu ubytovania (nepovinné),
 *     progress(obj)  priebeh pre appku (nepovinné) } }
 * @returns {{ site, results, source_errors, progress }}
 * @throws HuntError('site_not_found') keď sa nenájde adresa stavby
 */
async function run({ search, connectors = [], deps = {} }) {
  const progress = {};
  const tell = async (patch) => { Object.assign(progress, patch); if (deps.progress) { try { await deps.progress({ ...progress }); } catch (e) { /* priebeh nie je podmienka */ } } };
  const source_errors = {};

  // 1. Stavba
  await tell({ step: 'site' });
  let site = hasPoint({ lat: search.site_lat, lng: search.site_lng }) ? { lat: Number(search.site_lat), lng: Number(search.site_lng), label: search.site_label || '' } : null;
  if (!site) site = await deps.geocode(search.site_address);
  if (!hasPoint(site)) throw new HuntError('site_not_found', 'Adresu stavby sa nepodarilo nájsť na mape. Skúste ju napísať s PSČ a mestom.');

  const q = { site, address: search.site_address, date_from: search.date_from, date_to: search.date_to,
    nights: NZ.nights(search.date_from, search.date_to), persons: search.persons, radius_km: search.radius_km || 25,
    max_price_pppn: search.max_price_pppn, max_drive_min: search.max_drive_min, requirements: search.requirements || {} };
  const key = S.cacheKey(q);

  // 2. Zdroje — každý svojím tempom, všetky naraz; chyba jedného neruší ostatné.
  await tell({ step: 'sources', ...Object.fromEntries(connectors.map(c => [c.id, { state: 'running' }])) });
  const lists = await Promise.all(connectors.map(async (c) => {
    try {
      const cached = deps.cacheGet ? await deps.cacheGet(c.id, key) : null;
      if (Array.isArray(cached)) { await tell({ [c.id]: { state: 'cached', count: cached.length } }); return cached; }
      const found = (await c.search(q, deps.client ? deps.client(c.id) : null)) || [];
      const list = found.filter(l => l && l.title).map(l => ({ ...l, source: l.source || c.id }));
      if (deps.cacheSet) { try { await deps.cacheSet(c.id, key, list); } catch (e) { /* cache nie je podmienka */ } }
      await tell({ [c.id]: { state: 'done', count: list.length } });
      return list;
    } catch (e) {
      source_errors[c.id] = msg(e);
      await tell({ [c.id]: { state: 'error', error: msg(e) } });
      return [];
    }
  }));

  // 3. Jednotné výsledky
  await tell({ step: 'normalize' });
  let merged = NZ.merge(lists.flat());

  // 4. Súradnice ubytovaní bez polohy (adresa → mapa), najviac MAX_GEOCODE
  let asked = 0;
  for (const l of merged) {
    if (hasPoint(l) || asked >= MAX_GEOCODE) continue;
    const a = addressOf(l);
    if (!a) continue;
    asked++;
    try { const p = await deps.geocode(a); if (hasPoint(p)) { l.lat = p.lat; l.lng = p.lng; } } catch (e) { /* ostane bez polohy */ }
  }
  // Mimo okruhu hľadania (vzdušnou čiarou) do výsledkov nepatrí; bez polohy ostáva.
  merged = merged.filter(l => !hasPoint(l) || N.distanceKm(site, { lat: Number(l.lat), lng: Number(l.lng) }) <= q.radius_km * 1.15)
    .slice(0, MAX_RESULTS);

  // 5. Cesta na stavbu
  await tell({ step: 'routes' });
  const rows = merged.map(l => NZ.toResult(l, q));
  let routes = rows.map(() => null), routeError = null;
  try { routes = await deps.matrix(site, rows.map(r => (hasPoint(r) ? { lat: r.lat, lng: r.lng } : null))); }
  catch (e) { routeError = msg(e); source_errors.routing = routeError; }
  const results = rows.map((r, i) => NZ.withRoute(r, routes[i] || null, q))
    .sort((a, b) => (a.drive_min ?? 1e9) - (b.drive_min ?? 1e9) || String(a.title).localeCompare(String(b.title), 'de'));

  // 6. Náhľadové obrázky — len z vlastného webu ubytovania, nikdy z portálu.
  if (deps.preview) {
    const todo = results.filter(r => !r.image_url && ownLink(r)).slice(0, MAX_IMAGES);
    if (todo.length) {
      await tell({ step: 'images' });
      let at = 0, found = 0;
      await Promise.all(Array.from({ length: Math.min(IMAGE_PARALLEL, todo.length) }, async () => {
        while (at < todo.length) {
          const r = todo[at++];
          try {
            const p = await deps.preview(ownLink(r));
            if (p && /^https:\/\/\S+$/i.test(String(p.image || ''))) { r.image_url = String(p.image).slice(0, 600); found++; }
          } catch (e) { /* bez obrázka — nie je to chyba hľadania */ }
        }
      }));
      await tell({ images: found });
    }
  }

  await tell({ step: 'done', count: results.length });
  return { site, results, source_errors, progress };
}

module.exports = { run, HuntError, addressOf, ownLink, MAX_RESULTS, MAX_GEOCODE, MAX_IMAGES };
