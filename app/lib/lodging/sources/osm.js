// ============================================================================
// DANUBRA — zdroj ubytovaní: OpenStreetMap (Overpass API)
// ============================================================================
// Hotely, penzióny, hostely a apartmány v okruhu stavby z otvorenej mapy.
// Dáta sú pod licenciou ODbL (© prispievatelia OpenStreetMap) a Overpass API
// je verejné — stačí sa predstaviť a nepreťažovať ho. Jedno hľadanie = jedna
// požiadavka.
//
// OSM nemá ceny ani obsadenosť: cena je „na dopyt", kapacita len tam, kde ju
// niekto zapísal. Kontakt (telefón, e-mail, web) je z mapy, ak tam je.
//
// Test: node app/lib/lodging/sources/osm.test.js (uložená odpoveď, bez internetu)
// ============================================================================
const N = require('../nearby.js');

const id = 'osm';
const label = 'OpenStreetMap';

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
 * @param {Object} q       { site: { lat, lng }, radius_km }
 * @param {Object} client  klient zdroja (sources/client.js)
 */
async function search(q, client) {
  const query = N.overpassQuery({ lat: q.site.lat, lng: q.site.lng, radiusKm: q.radius_km, limit: 120, timeout: 20 });
  let err = null;
  // Zrkadlá za sebou (nie naraz): prvé, ktoré odpovie, stačí. Každé sa ráta ako stránka.
  for (const url of N.OVERPASS.slice(0, 3)) {
    try {
      const res = await client.post(url, `data=${encodeURIComponent(query)}`, { kind: 'page', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      const places = N.parse(await res.json(), q.site);
      // Bez názvu sa majiteľ nedá osloviť ani nájsť — také miesta nemajú cenu.
      return places.filter(p => p.named).map(toListing);
    } catch (e) { err = e; if (e && e.name === 'LimitError') break; }
  }
  throw new Error(`Mapa ubytovaní neodpovedá${err && err.message ? ` (${err.message})` : ''}`);
}

module.exports = { id, label, search, toListing };
