// ============================================================================
// DANUBRA — kam v Česku inzerovať (app/lib/recruiting/regions.js)
// Spustenie:  node app/lib/recruiting/regions.test.js
// ============================================================================
const G = require('./regions.js');

let passed = 0, failed = 0;
function ok(c, msg, extra) {
  if (c) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.log(`  ✗ ${msg}${extra ? `\n    ${extra}` : ''}`); }
}
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg, `${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
const top = (o) => G.recommend(G.locate(o)).top.map(k => k.key);

console.log('Kde je stavba');
{
  eq(G.locate({ lat: 48.4, lng: 9.99, city: 'Ulm' }), { lat: 48.4, lng: 9.99, label: 'Ulm', from: 'coords' }, 'súradnice zákazky majú prednosť');
  eq(G.locate({ lat: '48.40', lng: '9.99' }).from, 'coords', 'súradnice môžu prísť ako text z databázy');
  eq(G.locate({ lat: 0, lng: 0, city: 'Ulm' }).from, 'city', 'nezmyselné súradnice sa neberú — hľadá sa mesto');
  eq([G.locate({ city: 'München' }).label, G.locate({ city: 'Mníchov' }).label, G.locate({ place: 'muenchen, Nemecko' }).label, G.locate({ city: 'MNICHOV' }).label],
    ['München', 'München', 'München', 'München'], 'mesto sa nájde po nemecky, slovensky, česky aj bez prehlásky');
  eq(G.locate({ city: 'Neu-Ulm' }).label, 'Neu-Ulm', '„Neu-Ulm" nie je „Ulm"');
  eq(G.locate({ place: 'Ulm, Nemecko' }).label, 'Ulm', 'mesto zo zhrnutia zákazky');
  eq(G.locate({ city: '', place: '', title: 'Zvárači Stuttgart — jar' }).label, 'Stuttgart', 'keď inde nie je, aj z názvu náboru');
  eq(G.locate({ title: 'Tummel — obsluha píly, Halle 3, Hof' }), null, 'krátke slová v názve (Hof, Halle) sa za mesto nepovažujú');
  eq(G.locate({ city: 'Hof' }).label, 'Hof', 'v poli Mesto áno');
  eq([G.locate({ city: 'Lixenried' }), G.locate({}), G.locate()], [null, null, null], 'neznáme miesto je neznáme');
  ok(G.CITIES.every(([n, la, ln]) => n && la > 46 && la < 55.5 && ln > 5.5 && ln < 17), 'všetky mestá ležia v Nemecku alebo Rakúsku');
  ok(new Set(G.CITIES.flatMap(([n]) => n.split('/').map(G.norm))).size >= G.CITIES.length, 'každé mesto má aspoň jeden vlastný zápis');
}

console.log('\nPoradie krajov');
{
  eq(top({ city: 'Ulm' }), ['karlovarsky', 'plzensky', 'ustecky'], 'Ulm: západné pohraničie');
  eq(top({ city: 'München' }).slice(0, 2).sort(), ['karlovarsky', 'plzensky'], 'Mníchov: Karlovarský a Plzeňský');
  ok(top({ city: 'München' }).includes('jihocesky'), 'a pri juhu Bavorska aj Jihočeský');
  eq(top({ city: 'Dresden' })[0], 'ustecky', 'Drážďany: Ústecký je za hranicou');
  ok(top({ city: 'Dresden' }).includes('liberecky'), 'a Liberecký tiež');
  eq(top({ city: 'Wien' })[0], 'jihomoravsky', 'Viedeň: Jihomoravský');
  ok(!top({ city: 'Wien' }).includes('karlovarsky'), 'a západ Čiech tam nie je');
  const vsetky = G.recommend(G.locate({ city: 'Ulm' }));
  eq(vsetky.top.length + vsetky.next.length + vsetky.rest.length, 14, 'v zozname je všetkých štrnásť krajov');
  ok(![...vsetky.top, ...vsetky.next].some(k => k.key === 'praha'), 'Praha sa neodporúča — za prácou do zahraničia odtiaľ nejazdí skoro nikto');
  const k = vsetky.top[0];
  ok(k.name === 'Karlovarský kraj' && k.city === 'Karlovy Vary' && k.psc === '360 01' && k.towns.includes('Cheb') && k.km > 200 && k.km < 400 && /km od stavby/.test(k.why) && /pohraničie/.test(k.why),
    'pri kraji je mesto, PSČ, okresy, vzdialenosť a dôvod', JSON.stringify(k));
  ok(G.KRAJE.every(x => /^\d{3} \d{2}$/.test(x.psc) && x.lat > 48.5 && x.lat < 51.1 && x.lng > 12 && x.lng < 19 && x.pool >= 0 && x.pool <= 3), 'každý kraj má PSČ, polohu v Česku a váhu 0–3');
}

console.log('\nKeď miesto stavby nepoznáme');
{
  const r = G.recommend(null);
  ok(r.known === false && r.site === null && r.top.length === 3 && r.top.every(x => x.km === null && !/km od stavby/.test(x.why)), 'poradie je všeobecné a nič netvrdí o vzdialenosti', JSON.stringify(r.top));
  eq(r.top.map(x => x.key), ['karlovarsky', 'ustecky', 'moravskoslezsky'], 'hore sú kraje, kde sa za prácou do zahraničia jazdí najviac');
  ok(G.recommend({ lat: null, lng: null }).known === false && G.recommend({}).known === false, 'prázdne súradnice nie sú miesto');
}

console.log('\nPre obrazovku a pre model');
{
  const r = G.recommend(G.locate({ city: 'Ulm' }));
  eq(G.towns(r).slice(0, 3), ['Karlovy Vary', 'Cheb', 'Sokolov'], 'mestá na hľadanie skupín: krajské a okresné z prvých oblastí');
  ok(G.towns(r).length <= 8 && new Set(G.towns(r)).size === G.towns(r).length, 'bez opakovania a s rozumnou dĺžkou');
  const t = G.text(r);
  ok(t.includes('1. Karlovarský kraj — Karlovy Vary, PSČ 360 01; okresy Cheb, Sokolov') && t.includes('Potom rozšíriť:') && t.includes('Jihočeský kraj'), 'text pre model má poradie, PSČ a kam rozšíriť', t);
  eq([G.text(null), G.text({})], ['', ''], 'bez odporúčania je text prázdny');
}

console.log(`\n${passed} prešlo, ${failed} padlo\n`);
process.exit(failed ? 1 : 0);
