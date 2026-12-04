// ============================================================================
// DANUBRA — hľadanie ubytovania: jednotné výsledky z rôznych zdrojov
// ============================================================================
// Každý zdroj (app/lib/lodging/sources) vráti inzeráty v tvare RawListing.
// Tu sa z nich stane to, čo vidí človek v tabuľke:
//
//   cena      vždy EUR za osobu a noc; cena za izbu, byt, týždeň či mesiac sa
//             prepočíta a označí „prepočítané"; bez ceny = „na dopyt" (null)
//   príznaky  čiastočná kapacita, nevyhovuje min. pobyt, nad rozpočet, ďaleko,
//             chýba požiadavka — ponuka sa kvôli nim NEVYRAĎUJE, len označí
//   duplicity to isté ubytovanie z viacerých zdrojov sa zlúči podľa telefónu,
//             inak podľa adresy a PSČ; odkazy na všetky inzeráty ostanú
//
// Peniaze sa počítajú v celých centoch (app/lib/money.js), do databázy idú
// ako text pre numeric — nikdy float.
//
// RawListing (čo vracia konektor):
//   { source, url, title, address, postal_code, city, lat, lng,
//     price ('18,50' | 18.5 | null), price_unit (UNITS), price_raw (text z inzerátu),
//     capacity (lôžka), min_stay_nights,
//     amenities { separate_beds, kitchen, wifi, van_parking, washing_machine: true | false },
//     contact_name, phone, mobile, email, has_whatsapp, website, image_url }
//
// Testy: node app/lib/lodging/normalize.test.js
// ============================================================================
(function () {
  const M = (typeof window !== 'undefined' && window.Money) || (typeof require === 'function' ? require('../money.js') : null);

  /** Požiadavky z formulára (kľúč v amenities, názov v appke, nemecky do dopytu). */
  const REQUIREMENTS = [
    ['separate_beds', 'Oddelené postele', 'Einzelbetten'],
    ['kitchen', 'Kuchyňa', 'Küche'],
    ['wifi', 'WLAN', 'WLAN'],
    ['van_parking', 'Parkovanie pre dodávku', 'Parkplatz für Transporter'],
    ['washing_machine', 'Práčka', 'Waschmaschine'],
  ];

  /** Jednotky ceny, ako ich portály uvádzajú: [za koho, za koľko nocí]. */
  const UNITS = {
    person_night: ['person', 1], person_week: ['person', 7], person_month: ['person', 30],
    room_night: ['unit', 1], unit_night: ['unit', 1], unit_week: ['unit', 7], unit_month: ['unit', 30],
  };

  const FLAGS = {
    partial_capacity: ['Čiastočná kapacita', 'amber', 'Ubytovanie nemá miesto pre všetkých — treba ho skombinovať s ďalším.'],
    min_stay: ['Nevyhovuje min. pobyt', 'amber', 'Majiteľ chce dlhší pobyt, než je termín. Dá sa na to spýtať v dopyte.'],
    over_budget: ['Nad rozpočet', 'amber', 'Cena za osobu a noc je vyššia než zadané maximum.'],
    too_far: ['Dlhý dojazd', 'amber', 'Cesta autom na stavbu trvá dlhšie než zadané maximum.'],
    missing_requirements: ['Chýba požiadavka', 'amber', 'Inzerát výslovne uvádza, že niečo z požiadaviek nemá.'],
    requirements_unknown: ['Vybavenie neuvedené', 'gray', 'Inzerát nehovorí, či má všetko z požiadaviek — treba sa spýtať.'],
    no_coords: ['Bez polohy', 'gray', 'Adresu ubytovania sa nepodarilo nájsť na mape, preto chýba vzdialenosť.'],
    no_route: ['Bez trasy', 'gray', 'Služba na výpočet trasy neodpovedala alebo cestu nenašla.'],
  };

  const clean = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
  const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };

  /** Počet nocí medzi dvoma dátumami (YYYY-MM-DD). */
  function nights(from, to) {
    const a = Date.parse(`${String(from).slice(0, 10)}T00:00:00Z`), b = Date.parse(`${String(to).slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
    return Math.max(0, Math.round((b - a) / 864e5));
  }

  /**
   * Cena na osobu a noc v centoch.
   * @param {Object} l  RawListing (price, price_unit, capacity)
   * @param {number} persons  počet osôb z hľadania
   * @returns {{ cents: number|null, derived: boolean }}
   */
  function pricePppn(l = {}, persons = 1) {
    if (l.price == null || l.price === '') return { cents: null, derived: false };
    let cents;
    try { cents = M.toCents(l.price); } catch (e) { return { cents: null, derived: false }; }
    if (!(cents > 0)) return { cents: null, derived: false };
    const u = UNITS[l.price_unit] || UNITS.person_night;
    const cap = int(l.capacity);
    // Cena za izbu alebo byt sa delí počtom ľudí, ktorí v nej budú: toľko,
    // koľko hľadáme, najviac koľko sa ich zmestí.
    const heads = u[0] === 'unit' ? Math.max(1, Math.min(int(persons) || 1, cap || int(persons) || 1)) : 1;
    const den = BigInt(heads) * BigInt(u[1]);
    return { cents: Number(M.divRound(BigInt(cents), den)), derived: den !== 1n };
  }

  /** Odhad celkovej ceny: cena za osobu × počet osôb × počet nocí (centy). */
  function total(cents, persons, n) {
    if (cents == null || !(int(persons) > 0) || !(n > 0)) return null;
    return cents * int(persons) * n;
  }

  // ── Duplicity ─────────────────────────────────────────────────────────────
  /** Telefón na porovnanie: len číslice, nemecká predvoľba („0171 …" = „+49 171 …"). */
  function phoneKey(p) {
    let d = clean(p).replace(/[^\d+]/g, '');
    if (!d) return '';
    if (d.startsWith('00')) d = `+${d.slice(2)}`;
    if (d.startsWith('0')) d = `+49${d.slice(1)}`;
    if (!d.startsWith('+')) d = `+${d}`;
    d = `+${d.slice(1).replace(/\+/g, '')}`;
    return d.length >= 9 ? d : '';
  }
  const fold = (s) => clean(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss');
  /** Adresa na porovnanie: „Hauptstraße 12a" = „Hauptstr. 12 A". Bez ulice sa neporovnáva. */
  function addrKey(address, postal) {
    const a = fold(address).replace(/strasse|str\./g, 'str').replace(/[^a-z0-9]/g, '');
    const z = clean(postal).replace(/\D/g, '');
    return a.length >= 4 && /\d/.test(a) && z ? `${z}|${a}` : '';
  }

  const first = (...v) => v.find(x => x != null && x !== '') ?? null;
  /** Zlúči dva inzeráty toho istého ubytovania; `a` má prednosť, `b` dopĺňa. */
  function mergeTwo(a, b) {
    const am = { ...(b.amenities || {}) };
    for (const [k, v] of Object.entries(a.amenities || {})) if (v === true || am[k] == null) am[k] = v;
    for (const [k, v] of Object.entries(b.amenities || {})) if (v === true) am[k] = true;
    const withPrice = a.price != null && a.price !== '' ? a : (b.price != null && b.price !== '' ? b : a);
    const links = [...(a.source_links || []), ...(b.source_links || [])];
    return {
      ...b, ...a,
      title: first(a.title, b.title), address: first(a.address, b.address), postal_code: first(a.postal_code, b.postal_code),
      city: first(a.city, b.city), lat: first(a.lat, b.lat), lng: first(a.lat != null ? a.lng : null, b.lng),
      price: withPrice.price ?? null, price_unit: withPrice.price_unit ?? null, price_raw: withPrice.price_raw ?? null,
      capacity: first(a.capacity, b.capacity), min_stay_nights: first(a.min_stay_nights, b.min_stay_nights),
      contact_name: first(a.contact_name, b.contact_name), phone: first(a.phone, b.phone), mobile: first(a.mobile, b.mobile),
      email: first(a.email, b.email), has_whatsapp: !!(a.has_whatsapp || b.has_whatsapp), amenities: am,
      source_links: links.filter((x, i) => x && x.url && links.findIndex(y => y && y.url === x.url) === i),
    };
  }

  /**
   * Zlúči duplicity medzi zdrojmi. Kľúč je telefón (pevná linka alebo mobil),
   * inak adresa s PSČ. Poradie ostáva podľa prvého výskytu.
   */
  function merge(listings) {
    const out = [];
    const byKey = new Map();
    for (const raw of listings || []) {
      if (!raw || !clean(raw.title)) continue;
      const l = { ...raw, source_links: raw.source_links || linksOf(raw) };
      const keys = [phoneKey(l.phone) && `t:${phoneKey(l.phone)}`, phoneKey(l.mobile) && `t:${phoneKey(l.mobile)}`,
        addrKey(l.address, l.postal_code) && `a:${addrKey(l.address, l.postal_code)}`].filter(Boolean);
      const hit = keys.map(k => byKey.get(k)).find(i => i != null);
      if (hit != null) out[hit] = mergeTwo(out[hit], l);
      else out.push(l);
      const at = hit != null ? hit : out.length - 1;
      for (const k of keys) if (!byKey.has(k)) byKey.set(k, at);
    }
    return out;
  }

  /** Odkazy jedného inzerátu: inzerát na portáli a vlastný web ubytovania. */
  function linksOf(l) {
    const ok = (u) => /^https?:\/\//i.test(clean(u));
    return [ok(l.url) ? { source: l.source || 'web', url: clean(l.url) } : null,
      ok(l.website) && clean(l.website) !== clean(l.url) ? { source: 'web', url: clean(l.website) } : null].filter(Boolean);
  }

  // ── Riadok výsledku ───────────────────────────────────────────────────────
  /**
   * Inzerát → riadok do danubra_accommodation_results (bez vzdialenosti).
   * @param {Object} l  zlúčený RawListing
   * @param {Object} q  { persons, date_from, date_to, max_price_pppn, requirements }
   */
  function toResult(l, q = {}) {
    const n = nights(q.date_from, q.date_to);
    const persons = int(q.persons) || 1;
    const p = pricePppn(l, persons);
    const cap = int(l.capacity), min = int(l.min_stay_nights);
    const flags = [];
    if (cap && cap < persons) flags.push('partial_capacity');
    if (min && n && min > n) flags.push('min_stay');
    let max = null;
    try { max = q.max_price_pppn != null && q.max_price_pppn !== '' ? M.toCents(q.max_price_pppn) : null; } catch (e) { max = null; }
    if (p.cents != null && max != null && max > 0 && p.cents > max) flags.push('over_budget');
    const want = Object.entries(q.requirements || {}).filter(([k, v]) => v && REQUIREMENTS.some(r => r[0] === k)).map(([k]) => k);
    const am = l.amenities && typeof l.amenities === 'object' ? l.amenities : {};
    if (want.some(k => am[k] === false)) flags.push('missing_requirements');
    else if (want.some(k => am[k] !== true)) flags.push('requirements_unknown');
    const tot = total(p.cents, cap && cap < persons ? cap : persons, n);
    return {
      title: clean(l.title).slice(0, 200), address: clean(l.address) || null, postal_code: clean(l.postal_code) || null,
      city: clean(l.city) || null,
      lat: Number.isFinite(Number(l.lat)) && l.lat != null ? Number(l.lat) : null,
      lng: Number.isFinite(Number(l.lng)) && l.lng != null ? Number(l.lng) : null,
      price_pppn: p.cents != null ? M.toNumeric(p.cents) : null, price_is_derived: p.derived,
      price_raw: clean(l.price_raw).slice(0, 200) || null, price_total: tot != null ? M.toNumeric(tot) : null,
      capacity: cap, min_stay_nights: min,
      amenities: Object.fromEntries(Object.entries(am).filter(([k, v]) => REQUIREMENTS.some(r => r[0] === k) && typeof v === 'boolean')),
      contact_name: clean(l.contact_name).slice(0, 120) || null, phone: clean(l.phone).slice(0, 40) || null,
      mobile: clean(l.mobile).slice(0, 40) || null, email: clean(l.email).toLowerCase().slice(0, 160) || null,
      has_whatsapp: !!l.has_whatsapp, source_links: (l.source_links || linksOf(l)).slice(0, 12),
      image_url: /^https:\/\/\S+$/i.test(clean(l.image_url)) ? clean(l.image_url).slice(0, 600) : null,
      distance_km: null, drive_min: null, flags,
    };
  }

  /**
   * Doplní vzdialenosť a príznaky k nej.
   * @param {Object} r      riadok z toResult
   * @param {Object|null} route  { km, minutes } alebo null
   * @param {Object} q      { max_drive_min }
   */
  function withRoute(r, route, q = {}) {
    const flags = (r.flags || []).filter(f => !['no_coords', 'no_route', 'too_far'].includes(f));
    if (r.lat == null || r.lng == null) return { ...r, distance_km: null, drive_min: null, flags: [...flags, 'no_coords'] };
    if (!route || !Number.isFinite(route.km) || !Number.isFinite(route.minutes)) return { ...r, distance_km: null, drive_min: null, flags: [...flags, 'no_route'] };
    const max = int(q.max_drive_min);
    if (max && route.minutes > max) flags.push('too_far');
    return { ...r, distance_km: (Math.round(route.km * 10) / 10).toFixed(1), drive_min: Math.round(route.minutes), flags };
  }

  /** Prečo chýba vzdialenosť — veta do tabuľky. */
  function routeWhy(r) {
    const f = (r && r.flags) || [];
    if (f.includes('no_coords')) return 'adresa sa nenašla na mape';
    if (f.includes('no_route')) return 'trasa sa nedala vypočítať';
    return '';
  }

  const API = { REQUIREMENTS, UNITS, FLAGS, nights, pricePppn, total, phoneKey, addrKey, merge, mergeTwo, linksOf, toResult, withRoute, routeWhy };
  if (typeof window !== 'undefined') window.DanubraLodgingNormalize = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
