// ============================================================================
// DANUBRA — kam v Česku inzerovať
// ============================================================================
// Na Slovensku sa inzerát dáva do lokality „Zahraničie" a je to jedno. V Česku
// nie: Bazoš chce PSČ, facebookové skupiny sú po mestách a platená reklama sa
// cieli na kraj. „Celé Česko" znamená, že inzerát vidí Praha, kde za prácou do
// Nemecka nejazdí skoro nikto, a nevidí ho Cheb, odkiaľ sa jazdí bežne.
//
// Táto knižnica z miesta stavby zoradí české kraje — podľa dvoch vecí:
//
//   * **ako ďaleko je to na stavbu** (týždenné turnusy: kto má domov o 250 km
//     bližšie, príde skôr a vydrží dlhšie),
//   * **kde je zvykom jazdiť za prácou do Nemecka** — pohraničie a kraje
//     s vyššou nezamestnanosťou. Je to naša skúsenosť zapísaná číslom 0–3
//     (`pool`), nie štatistika; keď sa ukáže, že to sedí inak, mení sa tu.
//
// Je to **odporúčanie**, nie pravidlo: appka nič nezverejňuje, len povie, kde
// začať a kam to rozšíriť, keď sa prvý týždeň nikto neozve.
//
// Miesto stavby sa berie zo súradníc zákazky; keď nie sú, z názvu mesta
// (zoznam väčších nemeckých a rakúskych miest nižšie). Keď sa nenájde ani to,
// poradie je len podľa `pool` a obrazovka to povie.
//
// Čisté funkcie, žiadna sieť. Testy: node app/lib/recruiting/regions.test.js
// ============================================================================
(function () {
  // `towns` sú okresné mestá, kde sa oplatí hľadať facebookové skupiny a kam
  // sa dá na Bazoši lokalita prepnúť, keď krajské mesto nezaberie.
  const KRAJE = [
    { key: 'karlovarsky', name: 'Karlovarský kraj', city: 'Karlovy Vary', psc: '360 01', lat: 50.231, lng: 12.872, pool: 3, border: true,
      towns: ['Cheb', 'Sokolov'] },
    { key: 'ustecky', name: 'Ústecký kraj', city: 'Ústí nad Labem', psc: '400 01', lat: 50.661, lng: 14.032, pool: 3, border: true,
      towns: ['Most', 'Chomutov', 'Teplice', 'Děčín'] },
    { key: 'plzensky', name: 'Plzeňský kraj', city: 'Plzeň', psc: '301 00', lat: 49.748, lng: 13.378, pool: 2, border: true,
      towns: ['Tachov', 'Domažlice', 'Klatovy'] },
    { key: 'jihocesky', name: 'Jihočeský kraj', city: 'České Budějovice', psc: '370 01', lat: 48.975, lng: 14.474, pool: 2, border: true,
      towns: ['Prachatice', 'Český Krumlov', 'Písek'] },
    { key: 'liberecky', name: 'Liberecký kraj', city: 'Liberec', psc: '460 01', lat: 50.767, lng: 15.056, pool: 2, border: true,
      towns: ['Česká Lípa', 'Jablonec nad Nisou'] },
    { key: 'moravskoslezsky', name: 'Moravskoslezský kraj', city: 'Ostrava', psc: '702 00', lat: 49.821, lng: 18.263, pool: 3, border: false,
      towns: ['Karviná', 'Havířov', 'Opava', 'Frýdek-Místek'] },
    { key: 'olomoucky', name: 'Olomoucký kraj', city: 'Olomouc', psc: '779 00', lat: 49.594, lng: 17.251, pool: 2, border: false,
      towns: ['Přerov', 'Šumperk', 'Jeseník'] },
    { key: 'zlinsky', name: 'Zlínský kraj', city: 'Zlín', psc: '760 01', lat: 49.227, lng: 17.671, pool: 2, border: false,
      towns: ['Vsetín', 'Uherské Hradiště', 'Kroměříž'] },
    { key: 'jihomoravsky', name: 'Jihomoravský kraj', city: 'Brno', psc: '602 00', lat: 49.195, lng: 16.607, pool: 2, border: true,
      towns: ['Znojmo', 'Hodonín', 'Břeclav'] },
    { key: 'vysocina', name: 'Kraj Vysočina', city: 'Jihlava', psc: '586 01', lat: 49.396, lng: 15.591, pool: 1, border: false,
      towns: ['Třebíč', 'Žďár nad Sázavou'] },
    { key: 'kralovehradecky', name: 'Královéhradecký kraj', city: 'Hradec Králové', psc: '500 02', lat: 50.210, lng: 15.825, pool: 1, border: false,
      towns: ['Trutnov', 'Náchod'] },
    { key: 'pardubicky', name: 'Pardubický kraj', city: 'Pardubice', psc: '530 02', lat: 50.034, lng: 15.781, pool: 1, border: false,
      towns: ['Chrudim', 'Svitavy'] },
    { key: 'stredocesky', name: 'Středočeský kraj', city: 'Kladno', psc: '272 01', lat: 50.147, lng: 14.103, pool: 1, border: false,
      towns: ['Příbram', 'Mladá Boleslav', 'Kolín'] },
    { key: 'praha', name: 'Praha', city: 'Praha', psc: '110 00', lat: 50.076, lng: 14.438, pool: 0, border: false, towns: [] },
  ];

  // Mestá, podľa ktorých sa pozná, kde stavba je. Súradnice sú na desatiny
  // kilometra zbytočné — ide o to, či je to bližšie k Chebu alebo k Ostrave.
  // Za lomkou sú iné zápisy toho istého mesta (slovensky, bez prehlásky).
  const CITIES = [
    ['Berlin/Berlín', 52.52, 13.405], ['Hamburg', 53.551, 9.994], ['München/Muenchen/Mníchov/Mnichov', 48.137, 11.576],
    ['Köln/Koeln/Kolín nad Rýnom', 50.938, 6.96], ['Frankfurt', 50.11, 8.682], ['Stuttgart', 48.776, 9.183],
    ['Düsseldorf/Duesseldorf', 51.228, 6.773], ['Leipzig/Lipsko', 51.34, 12.375], ['Dortmund', 51.514, 7.465], ['Essen', 51.456, 7.012],
    ['Bremen/Brémy', 53.079, 8.802], ['Dresden/Drážďany', 51.051, 13.738], ['Hannover', 52.376, 9.739],
    ['Nürnberg/Nuernberg/Norimberg/Norimberk', 49.452, 11.077], ['Duisburg', 51.435, 6.763], ['Bochum', 51.482, 7.216],
    ['Wuppertal', 51.256, 7.151], ['Bielefeld', 52.03, 8.532], ['Bonn', 50.737, 7.098], ['Münster/Muenster', 51.961, 7.626],
    ['Mannheim', 49.488, 8.467], ['Karlsruhe', 49.007, 8.404], ['Augsburg', 48.371, 10.898], ['Wiesbaden', 50.083, 8.24],
    ['Mönchengladbach/Moenchengladbach', 51.185, 6.442], ['Gelsenkirchen', 51.518, 7.086], ['Aachen/Cáchy', 50.776, 6.084],
    ['Braunschweig', 52.269, 10.521], ['Chemnitz/Saská Kamenica', 50.828, 12.921], ['Kiel', 54.323, 10.123], ['Halle (Saale)/Halle an der Saale/Halle Saale', 51.483, 11.97],
    ['Magdeburg', 52.131, 11.64], ['Freiburg', 47.999, 7.842], ['Krefeld', 51.339, 6.586], ['Mainz/Mohuč', 49.993, 8.247],
    ['Lübeck/Luebeck', 53.866, 10.687], ['Erfurt', 50.985, 11.03], ['Oberhausen', 51.47, 6.852], ['Rostock', 54.092, 12.099],
    ['Kassel', 51.313, 9.48], ['Hagen', 51.361, 7.475], ['Saarbrücken/Saarbruecken', 49.24, 6.997], ['Potsdam/Postupim', 52.391, 13.065],
    ['Hamm', 51.674, 7.815], ['Ludwigshafen', 49.477, 8.445], ['Oldenburg', 53.144, 8.214], ['Osnabrück/Osnabrueck', 52.28, 8.047],
    ['Leverkusen', 51.046, 6.994], ['Heidelberg', 49.399, 8.672], ['Darmstadt', 49.873, 8.651], ['Solingen', 51.171, 7.083],
    ['Regensburg/Rezno/Řezno', 49.013, 12.102], ['Paderborn', 51.719, 8.757], ['Ingolstadt', 48.766, 11.426],
    ['Würzburg/Wuerzburg', 49.792, 9.953], ['Neu-Ulm', 48.393, 10.011], ['Ulm', 48.401, 9.988], ['Heilbronn', 49.142, 9.21],
    ['Pforzheim', 48.892, 8.695], ['Wolfsburg', 52.423, 10.787], ['Göttingen/Goettingen', 51.541, 9.916], ['Reutlingen', 48.492, 9.204],
    ['Koblenz', 50.357, 7.589], ['Bremerhaven', 53.54, 8.586], ['Erlangen', 49.59, 11.004], ['Trier/Trevír', 49.75, 6.637],
    ['Jena', 50.927, 11.589], ['Fürth/Fuerth', 49.477, 10.989], ['Passau/Pasov', 48.567, 13.432], ['Landshut', 48.537, 12.152],
    ['Rosenheim', 47.856, 12.123], ['Bamberg', 49.898, 10.903], ['Bayreuth', 49.946, 11.578], ['Hof', 50.313, 11.913],
    ['Weiden', 49.677, 12.156], ['Cham', 49.218, 12.666], ['Deggendorf', 48.841, 12.957], ['Straubing', 48.881, 12.574],
    ['Kempten', 47.726, 10.314], ['Konstanz/Kostnica', 47.66, 9.175], ['Friedrichshafen', 47.654, 9.479], ['Zwickau', 50.718, 12.496],
    ['Plauen', 50.495, 12.138], ['Görlitz/Goerlitz', 51.153, 14.988], ['Bautzen', 51.181, 14.424], ['Cottbus', 51.757, 14.329],
    ['Gera', 50.878, 12.083], ['Schweinfurt', 50.049, 10.228], ['Aschaffenburg', 49.974, 9.149], ['Amberg', 49.445, 11.858],
    ['Papenburg', 53.077, 7.404], ['Lingen', 52.523, 7.323], ['Flensburg', 54.784, 9.437], ['Schwerin', 53.636, 11.401],
    ['Neubrandenburg', 53.557, 13.261], ['Dessau', 51.836, 12.243], ['Siegen', 50.874, 8.024], ['Fulda', 50.555, 9.68],
    ['Gießen/Giessen', 50.584, 8.678], ['Marburg', 50.81, 8.771], ['Kaiserslautern', 49.444, 7.769], ['Offenbach', 50.096, 8.776],
    ['Tübingen/Tuebingen', 48.521, 9.058], ['Esslingen', 48.742, 9.305], ['Ludwigsburg', 48.894, 9.195],
    ['Villingen-Schwenningen', 48.06, 8.459], ['Ravensburg', 47.782, 9.611], ['Memmingen', 47.984, 10.181],
    // Rakúsko — jazdí sa aj tam a poradie krajov je úplne iné než pri Nemecku.
    ['Wien/Viedeň/Vídeň', 48.208, 16.373], ['Linz/Linec', 48.306, 14.286], ['Salzburg/Salzburg', 47.811, 13.055],
    ['Graz/Štajerský Hradec', 47.071, 15.439], ['Innsbruck', 47.269, 11.404], ['Klagenfurt', 46.624, 14.308],
    ['Wels', 48.157, 14.025], ['St. Pölten/Sankt Pölten/St. Poelten', 48.205, 15.626],
  ];

  const norm = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  // Dlhšie názvy skôr — „Neu-Ulm" sa nesmie nájsť ako „Ulm".
  const INDEX = CITIES.flatMap(([names, lat, lng]) => names.split('/').map((n, i) => ({ n: norm(n), label: names.split('/')[0], lat, lng, i })))
    .sort((a, b) => b.n.length - a.n.length);

  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

  /**
   * Kde je stavba.
   * @param {Object} o  { lat, lng, city, place, title }  — súradnice zákazky majú prednosť
   * @returns {{ lat, lng, label, from: 'coords'|'city' } | null}
   */
  function locate({ lat, lng, city, place, title } = {}) {
    const la = num(lat), ln = num(lng);
    if (la !== null && ln !== null && la > 40 && la < 60 && ln > 2 && ln < 25) {
      return { lat: la, lng: ln, label: String(city || place || '').trim() || 'stavba', from: 'coords' };
    }
    // V názve náboru sa hľadajú len dlhšie mená: „Hof", „Essen" alebo „Hamm"
    // sú aj obyčajné slová a v názve by sa našli omylom.
    for (const [text, min] of [[city, 3], [place, 3], [title, 6]]) {
      const t = ` ${norm(text)} `;
      if (t.trim().length < 3) continue;
      const hit = INDEX.find(c => c.n.length >= min && t.includes(` ${c.n} `));
      if (hit) return { lat: hit.lat, lng: hit.lng, label: hit.label, from: 'city' };
    }
    return null;
  }

  /** Vzdušná vzdialenosť v km. */
  function km(a, b) {
    const r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.sqrt(x));
  }

  // O koľko „bližšie" je kraj, v ktorom je zvykom jazdiť za prácou — v km za
  // jeden bod `pool`. S 80 km vyjde pri Bavorsku Karlovarsko pred Plzeň a pri
  // stavbe na severe Nemecka sa hore dostane aj Ostravsko.
  const POOL_KM = 80;

  const PRECO_POOL = {
    3: 'za prácou do zahraničia sa odtiaľto jazdí bežne, práce doma je menej',
    2: 'za prácou do zahraničia sa odtiaľto jazdí',
    1: 'práce je doma dosť, ozve sa menej ľudí',
    0: 'za prácou do zahraničia odtiaľto nejazdí skoro nikto',
  };

  /**
   * Zoradené kraje pre jeden nábor.
   * @param {Object|null} site  výsledok `locate()`
   * @returns {{ known, site, top, next, rest }}  kraj: { key, name, city, psc, towns, km, why }
   */
  function recommend(site) {
    const known = !!(site && num(site.lat) !== null && num(site.lng) !== null);
    const list = KRAJE.map((k, i) => {
      const d = known ? Math.round(km(site, k) / 10) * 10 : null;
      const score = known ? d - k.pool * POOL_KM : -k.pool * 1000 + i;
      const why = [
        d != null ? `asi ${d} km od stavby` : null,
        k.border ? 'pohraničie' : null,
        PRECO_POOL[k.pool],
      ].filter(Boolean).join(' · ');
      return { key: k.key, name: k.name, city: k.city, psc: k.psc, towns: k.towns.slice(), km: d, why, score };
    }).sort((a, b) => a.score - b.score);
    return { known, site: known ? site : null, top: list.slice(0, 3), next: list.slice(3, 6), rest: list.slice(6) };
  }

  /** Mestá, v ktorých hľadať facebookové skupiny — krajské a okresné z prvých oblastí. */
  function towns(rec, limit = 8) {
    const out = [];
    for (const k of [...((rec && rec.top) || [])]) { out.push(k.city, ...k.towns.slice(0, 2)); }
    return [...new Set(out)].slice(0, limit);
  }

  /** To isté ako text pre model, ktorý píše podklady (rubrika na Bazoši, cielenie reklamy). */
  function text(rec) {
    if (!rec || !rec.top || !rec.top.length) return '';
    const riadok = (k, i) => `${i + 1}. ${k.name} — ${k.city}, PSČ ${k.psc}${k.towns.length ? `; okresy ${k.towns.join(', ')}` : ''}`;
    return `Začať: \n${rec.top.map(riadok).join('\n')}\nPotom rozšíriť: ${rec.next.map(k => k.name).join(', ')}`;
  }

  const API = { KRAJE, CITIES, POOL_KM, locate, km, recommend, towns, text, norm };
  if (typeof window !== 'undefined') window.DanubraRegions = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
