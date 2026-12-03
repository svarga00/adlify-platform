// ============================================================================
// DANUBRA — zdroj ubytovaní: OpenStreetMap
// ============================================================================
// Hotely, penzióny, hostely a apartmány v okruhu stavby z otvorenej mapy.
// Dáta sú pod licenciou ODbL (© prispievatelia OpenStreetMap).
//
// Dve cesty k tým istým dátam:
//   1. Overpass API — jedna požiadavka vráti všetko v okruhu. Verejné servery
//      bývajú preťažené (chyba 504/429), preto sa skúsia zrkadlá za sebou
//      a hlavný server ešte raz po krátkej pauze.
//   2. Nominatim (záloha, keď Overpass neodpovie nikde) — tri hľadania
//      v obdĺžniku okolo stavby: hotely, penzióny, apartmány.
//
// OSM nemá ceny ani obsadenosť: cena je „na dopyt", kapacita len tam, kde ju
// niekto zapísal. Kontakt (telefón, e-mail, web) je z mapy, ak tam je.
//
// Nie je to portál s inzerátmi — limit „3 stránky výsledkov" tu znamená počet
// pokusov; tento zdroj ich má najviac 8 (5× Overpass, 3× Nominatim), stále
// najviac jeden za 2 sekundy.
//
// Test: node app/lib/lodging/sources/osm.test.js (uložené odpovede, bez internetu)
// ============================================================================
const N = require('../nearby.js');

const id = 'osm';
const label = 'OpenStreetMap';
const limits = { maxPages: 8 };

/** Verejné servery Overpass API; prvý je hlavný. */
const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
/** Kľúčové slová Nominatimu pre druhy ubytovania (hľadanie „[hotel]" v obdĺžniku). */
const KINDS = ['hotel', 'guest house', 'apartment'];
const host = (u) => { try { return new URL(u).hostname; } catch (e) { return u; } };
const clean = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();

/** Miesto z nearby.parse → RawListing. */
function toListing(p) {
  return {
    source: id, url: `https://www.openstreetmap.org/${p.osm}`,
    title: p.name, address: p.address, postal_code: p.postcode, city: p.city, lat: p.lat, lng: p.lng,
    price: null, price_unit: null, price_raw: null,
    capacity: p.beds || null, min_stay_nights: null, amenities: {},
    contact_name: null, phone: p.phone, mobile: null, email: p.email, has_whatsapp: false, website: p.website,
    kind: p.typeLabel, monteur: !!p.monteur,
  };
}

/**
 * Dotaz pre Overpass. Krátky čas a malá pamäť: preťažený server pustí skôr
 * dotaz, ktorý si pýta málo.
 */
function query(q) {
  return N.overpassQuery({ lat: q.site.lat, lng: q.site.lng, radiusKm: q.radius_km, limit: 120, timeout: 12 })
    .replace('];(', '][maxsize:33554432];(');
}

// ── Nominatim (záloha) ──────────────────────────────────────────────────────
/** Adresa hľadania jedného druhu ubytovania v obdĺžniku okolo stavby. */
function nominatimUrl(kind, q) {
  const r = Math.min(Math.max(Number(q.radius_km) || 10, 1), 50);
  const dLat = r / 111.2, dLng = r / (111.2 * Math.max(0.2, Math.cos((q.site.lat * Math.PI) / 180)));
  const f = (n) => Number(n).toFixed(5);
  const p = new URLSearchParams({ format: 'jsonv2', q: `[${kind}]`, bounded: '1', limit: '40', addressdetails: '1', extratags: '1', dedupe: '1',
    viewbox: `${f(q.site.lng - dLng)},${f(q.site.lat + dLat)},${f(q.site.lng + dLng)},${f(q.site.lat - dLat)}` });
  return `${NOMINATIM}?${p.toString()}`;
}

/** Odpoveď Nominatimu → RawListing[] (len ubytovanie s názvom, v okruhu). */
function parseNominatim(json, q) {
  const out = [];
  for (const e of Array.isArray(json) ? json : []) {
    if (!e || e.category !== 'tourism' || !N.TYPES[e.type]) continue;
    const lat = Number(e.lat), lng = Number(e.lon);
    const name = clean(e.name);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (N.distanceKm(q.site, { lat, lng }) > (Number(q.radius_km) || 10)) continue;
    const a = e.address || {}, t = e.extratags || {};
    const osmType = { node: 'node', way: 'way', relation: 'relation', N: 'node', W: 'way', R: 'relation' }[e.osm_type] || 'node';
    out.push(toListing({
      osm: `${osmType}/${e.osm_id}`, name, typeLabel: N.TYPES[e.type], monteur: /monteur|arbeiter|handwerker/i.test(name),
      lat, lng, address: [clean(a.road), clean(a.house_number)].filter(Boolean).join(' ') || null, postcode: clean(a.postcode) || null,
      city: clean(a.city || a.town || a.village || a.municipality) || null,
      phone: clean(t.phone || t['contact:phone']) || null, email: clean(t.email || t['contact:email']) || null,
      website: clean(t.website || t['contact:website'] || t.url) || null, beds: Number(t.beds) || null,
    }));
  }
  return out;
}

/**
 * @param {Object} q       { site: { lat, lng }, radius_km }
 * @param {Object} client  klient zdroja (sources/client.js)
 * @param {Object} o       { pauseMs } pauza pred druhým pokusom na hlavnom serveri
 */
async function search(q, client, { pauseMs = 6000, sleep = (ms) => new Promise(r => setTimeout(r, ms)) } = {}) {
  const errs = [];
  const body = `data=${encodeURIComponent(query(q))}`;
  // 1. Overpass: zrkadlá za sebou, potom hlavný server ešte raz.
  const tries = [...MIRRORS, MIRRORS[0]];
  for (let i = 0; i < tries.length; i++) {
    if (i === MIRRORS.length) await sleep(pauseMs);
    try {
      const res = await client.post(tries[i], body, { kind: 'page', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' } });
      // Bez názvu sa majiteľ nedá osloviť ani nájsť — také miesta nemajú cenu.
      return N.parse(await res.json(), q.site).filter(p => p.named).map(toListing);
    } catch (e) {
      errs.push(`${host(tries[i])}: ${(e && e.message) || e}`);
      if (e && e.name === 'LimitError') break;
    }
  }
  // 2. Nominatim: tri druhy ubytovania v obdĺžniku okolo stavby.
  const found = [];
  let okAny = false;
  for (const kind of KINDS) {
    try {
      const res = await client.get(nominatimUrl(kind, q), { kind: 'page', headers: { Accept: 'application/json' } });
      found.push(...parseNominatim(await res.json(), q));
      okAny = true;
    } catch (e) {
      errs.push(`${host(NOMINATIM)} [${kind}]: ${(e && e.message) || e}`);
      if (e && e.name === 'LimitError') break;
    }
  }
  if (okAny) {
    const seen = new Set();
    return found.filter(l => (seen.has(l.url) ? false : seen.add(l.url)));
  }
  const short = [...new Set(errs.map(x => x.replace('Zdroj odpovedal chybou ', 'chyba ')))].slice(0, 6).join('; ');
  throw new Error(`Mapa ubytovaní teraz neodpovedá — skúste „Hľadať znova" o pár minút (${short})`);
}

module.exports = { id, label, limits, search, toListing, query, nominatimUrl, parseNominatim, MIRRORS, KINDS };
