// ============================================================================
// DANUBRA — hľadanie ubytovania: zoznam zdrojov (pre formulár aj server)
// ============================================================================
// Zdroj = portál alebo databáza, z ktorej sa berú ubytovania. Konektory sú
// v app/lib/lodging/sources/<id>.js so spoločným rozhraním:
//
//   AccommodationSource { id, label, async search(q, client) → RawListing[] }
//
// Tu je len zoznam a stav každého zdroja — aby formulár vedel, čo ponúknuť,
// a aby bolo na jednom mieste napísané, prečo niektorý zdroj nebeží.
// Zdroj sa zapne (`active: true`) až keď:
//   1. sú prečítané jeho robots.txt a podmienky a automatický prístup
//      nezakazujú (zápis v docs/accommodation-sources.md),
//   2. má konektor s testom na uloženej vzorke HTML.
// Zdroj s `forbidden: true` automatický prístup výslovne zakazuje — konektor
// sa naň nepíše; appka naň vie len odkázať, aby si ho človek otvoril sám.
//
// Pravidlá pre všetky zdroje (LIMITS) stráži app/lib/lodging/sources/client.js.
// ============================================================================
(function () {
  const LIMITS = Object.freeze({
    minGapMs: 2000,     // najviac 1 požiadavka za 2 sekundy na jeden zdroj
    maxPages: 3,        // najviac 3 stránky výsledkov na jedno hľadanie
    maxDetails: 30,     // najviac 30 detailov inzerátov na jedno hľadanie
    cacheHours: 24,     // výsledky toho istého dopytu platia 24 hodín
    timeoutMs: 15000,   // jedna požiadavka
  });

  // Podmienky portálov sú prečítané (3. 12. 2026, docs/accommodation-sources.md):
  // všetky štyri zakazujú automatický prístup bez písomného súhlasu. Konektor
  // preto nemajú a `active` ostáva false, kým súhlas nie je.
  const NO = (kde) => `Podmienky portálu (${kde}) zakazujú automatický prístup bez písomného súhlasu.`;
  const SOURCES = [
    { id: 'osm', label: 'OpenStreetMap', active: true,
      note: 'Hotely, penzióny a apartmány z otvorenej mapy. Ceny v nej nie sú — sú „na dopyt".' },
    { id: 'monteurzimmer', label: 'monteurzimmer.de', active: false, forbidden: true, url: 'https://www.monteurzimmer.de/', note: NO('§ 4 Nutzungsbedingungen') },
    { id: 'pension', label: 'pension.de', active: false, forbidden: true, url: 'https://www.pension.de/', note: NO('§ 4 Nutzungsbedingungen') },
    { id: 'mein-monteurzimmer', label: 'mein-monteurzimmer.de', active: false, forbidden: true, url: 'https://mein-monteurzimmer.de/', note: NO('AGB, bod 7') },
    { id: 'kleinanzeigen', label: 'kleinanzeigen.de', active: false, forbidden: true, url: 'https://www.kleinanzeigen.de/', note: NO('§ 5 Nutzungsbedingungen') },
  ];

  // Náhľadový obrázok sa berie len z VLASTNÉHO webu ubytovania. Portály,
  // rezervačné systémy a sociálne siete sa nečítajú — majú vlastné podmienky.
  const NO_PREVIEW = ['monteurzimmer.de', 'pension.de', 'mein-monteurzimmer.de', 'kleinanzeigen.de', 'deinzimmer.de', 'booking.com', 'airbnb.',
    'expedia.', 'hotels.com', 'hrs.de', 'hrs.com', 'trivago.', 'tripadvisor.', 'fewo-direkt.de', 'traum-ferienwohnungen.de', 'facebook.com', 'instagram.com',
    'google.', 'openstreetmap.org', 'wikipedia.org', 'wikidata.org', 'youtube.com', 'linktr.ee'];
  const hostOf = (u) => { try { return new URL(String(u)).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };
  /** Je to vlastný web ubytovania (nie portál ani sieť)? */
  function ownSite(url) {
    const h = hostOf(url);
    if (!h || !/^https?:\/\//i.test(String(url))) return false;
    return !NO_PREVIEW.some(x => (x.endsWith('.') ? h.includes(x) : h === x || h.endsWith(`.${x}`)));
  }
  /** Zdroj odkazu podľa domény: portál, ktorý poznáme, inak „web". */
  function sourceOfUrl(url) {
    const h = hostOf(url);
    const s = SOURCES.find(x => x.url && (h === hostOf(x.url) || h.endsWith(`.${hostOf(x.url)}`)));
    return s ? s.id : 'web';
  }

  const byId = (id) => SOURCES.find(s => s.id === id) || null;
  const active = () => SOURCES.filter(s => s.active).map(s => s.id);
  const label = (id) => (id === 'web' ? 'web' : (byId(id) || {}).label || id);
  /** Zdroje z formulára: len známe a zapnuté; prázdny výber = všetky zapnuté. */
  function pick(ids) {
    const want = (Array.isArray(ids) ? ids : []).filter(id => byId(id) && byId(id).active);
    return want.length ? [...new Set(want)] : active();
  }

  /**
   * Kľúč cache pre zdroj a dopyt. Ten istý dopyt = to isté miesto (na ~100 m),
   * okruh, termín a počet osôb.
   */
  function cacheKey(q = {}) {
    const r = (n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(3) : '');
    return [r(q.site && q.site.lat), r(q.site && q.site.lng), Number(q.radius_km) || 25, String(q.date_from || '').slice(0, 10),
      String(q.date_to || '').slice(0, 10), Number(q.persons) || 1].join('|');
  }

  const API = { LIMITS, SOURCES, NO_PREVIEW, byId, active, label, pick, cacheKey, ownSite, sourceOfUrl, hostOf };
  if (typeof window !== 'undefined') window.DanubraLodgingSources = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
