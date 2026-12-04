// ============================================================================
// Testy: hľadanie ubytovania — cena na osobu a noc, príznaky, duplicity
// Spustenie:  node app/lib/lodging/normalize.test.js
// ============================================================================
global.window = global;
require('../money.js');
const NZ = require('./normalize.js');

let passed = 0, failed = 0;
function eq(a, e, msg) {
  const x = JSON.stringify(a), y = JSON.stringify(e);
  if (x === y) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}\n    čakal som: ${y}\n    dostal:    ${x}`); }
}
function ok(c, msg, d) { if (c) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}${d ? `\n    ${d}` : ''}`); } }

console.log('Noci');
eq(NZ.nights('2027-01-18', '2027-02-01'), 14, '18.1. – 1.2. je 14 nocí');
eq(NZ.nights('2027-01-18', '2027-01-18'), 0, 'ten istý deň = 0 nocí');
eq(NZ.nights('x', '2027-01-18'), 0, 'neplatný dátum = 0');

console.log('\nCena na osobu a noc');
eq(NZ.pricePppn({ price: '18,50', price_unit: 'person_night' }, 4), { cents: 1850, derived: false }, 'cena za osobu a noc ostáva');
eq(NZ.pricePppn({ price: '18.50' }, 4), { cents: 1850, derived: false }, 'bez jednotky sa berie ako osoba/noc');
eq(NZ.pricePppn({ price: 60, price_unit: 'room_night', capacity: 3 }, 4), { cents: 2000, derived: true }, 'izba za 60 € pre 4 ľudí s 3 lôžkami: delí sa kapacitou');
eq(NZ.pricePppn({ price: 60, price_unit: 'unit_night', capacity: 6 }, 4), { cents: 1500, derived: true }, 'byt za 60 € s 6 lôžkami: delí sa počtom osôb z hľadania');
eq(NZ.pricePppn({ price: 100, price_unit: 'unit_night' }, 3), { cents: 3333, derived: true }, 'bez kapacity sa delí počtom osôb, zaokrúhlené na cent');
eq(NZ.pricePppn({ price: '140', price_unit: 'person_week' }, 4), { cents: 2000, derived: true }, 'týždenná cena za osobu / 7');
eq(NZ.pricePppn({ price: '1.800,00 €', price_unit: 'unit_month', capacity: 4 }, 4), { cents: 1500, derived: true }, 'mesačný nájom bytu / 30 / osoby (nemecký zápis sumy)');
eq(NZ.pricePppn({ price: null }, 4), { cents: null, derived: false }, 'bez ceny = na dopyt');
eq(NZ.pricePppn({ price: 'auf Anfrage' }, 4), { cents: null, derived: false }, 'nečitateľná cena = na dopyt, nie chyba');
eq(NZ.pricePppn({ price: 0 }, 4), { cents: null, derived: false }, 'nula nie je cena');
eq(NZ.total(1850, 4, 14), 103600, 'odhad spolu: 18,50 × 4 osoby × 14 nocí = 1 036,00 €');
eq(NZ.total(null, 4, 14), null, 'bez ceny nie je odhad');

console.log('\nRiadok výsledku a príznaky');
const Q = { persons: 4, date_from: '2027-01-18', date_to: '2027-02-01', max_price_pppn: '20', requirements: { kitchen: true, wifi: true, van_parking: false } };
{
  const r = NZ.toResult({ source: 'x', url: 'https://x.example/1', title: ' Zimmer  Müller ', price: '25', price_unit: 'person_night', capacity: 2,
    min_stay_nights: 30, amenities: { kitchen: true, wifi: false, sauna: true }, email: 'A@B.de', website: 'https://mueller.example' }, Q);
  eq([r.price_pppn, r.price_is_derived, r.price_total], ['25.00', false, '700.00'], 'cena ako text pre numeric; odhad pri čiastočnej kapacite len za tých, čo sa zmestia');
  eq(r.flags, ['partial_capacity', 'min_stay', 'over_budget', 'missing_requirements'], 'čiastočná kapacita, min. pobyt, nad rozpočet, chýba požiadavka');
  eq(r.amenities, { kitchen: true, wifi: false }, 'do vybavenia idú len sledované požiadavky');
  ok(r.title === 'Zimmer Müller' && r.email === 'a@b.de', 'názov a e-mail očistené');
  eq(r.source_links, [{ source: 'x', url: 'https://x.example/1' }, { source: 'web', url: 'https://mueller.example' }], 'odkaz na inzerát aj na vlastný web');
  ok(typeof r.price_pppn === 'string' && !('description' in r) && !('photos' in r), 'žiadny float, žiadny popis ani fotky');
}
{
  const r = NZ.toResult({ title: 'Pension', capacity: 6, amenities: { kitchen: true } }, Q);
  eq([r.price_pppn, r.price_total, r.flags], [null, null, ['requirements_unknown']], 'bez ceny „na dopyt"; neuvedené vybavenie sa označí, nevyradí');
  eq(NZ.toResult({ title: 'P', amenities: { kitchen: true, wifi: true } }, Q).flags, [], 'všetko sedí = bez príznakov');
  eq(NZ.toResult({ title: 'P', price: 20 }, Q).flags.includes('over_budget'), false, 'presne na hranici rozpočtu nie je nad rozpočet');
}

console.log('\nObrázok');
{
  eq(NZ.toResult({ title: 'P', image_url: ' https://x.example/a.jpg ' }, Q).image_url, 'https://x.example/a.jpg', 'adresa obrázka (https) sa uloží');
  eq([NZ.toResult({ title: 'P', image_url: 'http://x.example/a.jpg' }, Q).image_url, NZ.toResult({ title: 'P', image_url: 'javascript:alert(1)' }, Q).image_url, NZ.toResult({ title: 'P' }, Q).image_url],
    [null, null, null], 'nezabezpečená alebo neplatná adresa sa neuloží');
}

console.log('\nVzdialenosť');
{
  const r = NZ.toResult({ title: 'P', lat: 48.37, lng: 10.89 }, { ...Q, requirements: {} });
  const a = NZ.withRoute(r, { km: 12.34, minutes: 18.4 }, { max_drive_min: 15 });
  eq([a.distance_km, a.drive_min, a.flags], ['12.3', 18, ['too_far']], 'km na desatinu ako text, minúty celé, dlhý dojazd označený');
  eq(NZ.withRoute(r, { km: 5, minutes: 9 }, { max_drive_min: 15 }).flags, [], 'v limite bez príznaku');
  const b = NZ.withRoute(r, null, {});
  eq([b.distance_km, b.flags, NZ.routeWhy(b)], [null, ['no_route'], 'trasa sa nedala vypočítať'], 'bez trasy: dôvod, nie prázdne pole');
  const c = NZ.withRoute(NZ.toResult({ title: 'P' }, { ...Q, requirements: {} }), { km: 1, minutes: 1 }, {});
  eq([c.flags, NZ.routeWhy(c)], [['no_coords'], 'adresa sa nenašla na mape'], 'bez súradníc: dôvod');
  ok(Object.keys(NZ.FLAGS).every(k => NZ.FLAGS[k][0] && NZ.FLAGS[k][2]), 'každý príznak má názov a vysvetlenie');
}

console.log('\nDuplicity medzi zdrojmi');
{
  eq(NZ.phoneKey('0821 / 555-0101'), '+498215550101', 'nemecké číslo s nulou');
  eq(NZ.phoneKey('+49 (821) 555 0101'), '+498215550101', 'to isté s predvoľbou');
  eq(NZ.phoneKey('0049 821 5550101'), '+498215550101', 'to isté s 0049');
  eq(NZ.phoneKey('12'), '', 'krátke číslo nie je kľúč');
  eq(NZ.addrKey('Hauptstraße 12a', '86150'), NZ.addrKey('Hauptstr. 12 A', '86150'), '„Hauptstraße 12a" = „Hauptstr. 12 A"');
  eq(NZ.addrKey('Augsburg', '86150'), '', 'adresa bez čísla domu nie je kľúč');
  const m = NZ.merge([
    { source: 'a', url: 'https://a.example/1', title: 'Monteurzimmer Müller', phone: '0821 5550101', address: 'Hauptstr. 1', postal_code: '86150', amenities: { kitchen: true } },
    { source: 'b', url: 'https://b.example/9', title: 'Zimmer Müller Augsburg', mobile: '+49 821 555 0101', price: '18', price_unit: 'person_night', email: 'm@x.de', amenities: { wifi: true, kitchen: false } },
    { source: 'c', url: 'https://c.example/3', title: 'Pension Lech', address: 'Lechstraße 5', postal_code: '86153' },
    { source: 'a', url: 'https://a.example/7', title: 'Pension am Lech', address: 'Lechstr. 5', postal_code: '86153', capacity: 6 },
    { source: 'a', url: 'https://a.example/8', title: 'Iné', address: 'Lechstr. 5', postal_code: '86999' },
    { title: '' },
  ]);
  eq(m.length, 3, 'šesť inzerátov → tri ubytovania (telefón, adresa + PSČ; prázdny vypadne)');
  eq([m[0].title, m[0].price, m[0].email, m[0].source_links.map(l => l.source)], ['Monteurzimmer Müller', '18', 'm@x.de', ['a', 'b']],
    'zlúčené podľa telefónu: prvý názov, cena a e-mail z druhého, oba odkazy');
  eq(m[0].amenities, { wifi: true, kitchen: true }, 'vybavenie: „áno" z ktoréhokoľvek zdroja vyhráva');
  eq([m[1].capacity, m[1].source_links.length], [6, 2], 'zlúčené podľa adresy a PSČ, kapacita doplnená');
  eq(m[2].title, 'Iné', 'rovnaká ulica s iným PSČ je iné ubytovanie');
}

console.log(`\n${passed} prešlo, ${failed} zlyhalo`);
process.exit(failed ? 1 : 0);
