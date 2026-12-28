// ============================================================================
// DANUBRA — pripomienky k textom náboru (app/lib/recruiting/revise.js)
// Spustenie:  node app/lib/recruiting/revise.test.js
// ============================================================================
const R = require('./revise.js');
const K = require('./kit.js');

let passed = 0, failed = 0;
function ok(c, msg, extra) {
  if (c) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.log(`  ✗ ${msg}${extra ? `\n    ${extra}` : ''}`); }
}
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg, `${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
const row = (channel, block, body, o = {}) => ({ id: `${channel}-${block}`, channel, block, body, source: 'ai', ...o });

console.log('Obrázky: česky aj slovensky');
{
  const keys = K.blocks('images').map(b => b.key);
  ok(['pt_1x1_cz', 'pt_4x5_cz', 'pt_9x16_cz', 'canva_cz'].every(k => keys.includes(k)), 'prompty s textom aj texty do Canvy majú českú verziu', keys.join(' '));
  eq(K.blocks('images').filter(b => b.must).map(b => b.key), ['p_1x1', 'p_4x5'], 'povinné ostali len dva prompty bez textu — staršie nábory neprestanú byť hotové');
  eq([R.langOf('images', 'p_1x1'), R.langOf('images', 'pt_1x1_cz'), R.langOf('images', 'canva'), R.langOf('images', 'canva_cz'), R.langOf('fb_cz', 'short'), R.langOf('web', 'title')],
    ['en', 'en', 'sk', 'cs', 'cs', 'sk'], 'prompt je po anglicky, texty podľa bloku a kanála');
  const pravidla = R.imageRules('[XX]');
  ok(/110 až 160\s+slovami/.test(pravidla) && /Aspect ratio/.test(pravidla) && /Avoid:/.test(pravidla), 'pravidlá žiadajú dlhý, konkrétny prompt s kompozíciou a pomerom strán');
  ok(/pt_1x1_cz/.test(pravidla) && /canva_cz po česky/.test(pravidla), 'a hovoria, čo má byť po česky');

  // Zoznam blokov vo funkcii musí sedieť s obrazovkou — inak by sa český text zahodil.
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', '..', 'netlify', 'functions', 'danubra-analyze-brief.js'), 'utf8');
  const zFunkcie = src.match(/images: \[([^\]]+)\]/)[1].replace(/[\s']/g, '').split(',');
  eq(zFunkcie, keys, 'funkcia pozná tie isté bloky obrázkov ako obrazovka');
  ok(src.includes('${R.imageRules(CHYBA)}'), 'a píše ich podľa tých istých pravidiel');
}

console.log('\nČo sa upravuje');
{
  const rows = [
    row('images', 'p_1x1', 'Photo of a welder.'),
    row('images', 'p_4x5', 'Photo of a welder, portrait.', { approved_at: '2026-12-01' }),
    row('images', 'canva', 'Nadpis: Zvárač Nemecko', { source: 'human' }),
    row('images', 'p_9x16', '   '),
    row('images', 'file_1', '', { file_path: 'x.png' }),
    row('images', 'pt_1x1', 'starý', { archived_at: '2026-12-01' }),
    row('web', 'title', 'Zvárač'),
  ];
  const all = R.targets({ rows, channel: 'images' });
  eq(all.list.map(t => t.key), ['p_1x1'], 'ku kanálu: len vyplnené texty od appky');
  eq(all.skipped.map(t => t.key), ['p_4x5', 'canva'], 'čo človek schválil alebo napísal, ostane');
  const one = R.targets({ rows, channel: 'images', block: 'canva' });
  eq(one.list.map(t => [t.key, t.lang]), [['canva', 'sk']], 'k jednému textu: aj schválený — človek ho označil sám');
  eq(R.targets({ rows, channel: 'images', block: 'p_1x1', text: 'Neuložená úprava.' }).list[0].body, 'Neuložená úprava.', 'vychádza sa z textu na obrazovke, aj keď nie je uložený');
  eq(R.targets({ rows, channel: 'images', block: 'p_9x16' }).list, [], 'prázdny text sa neupravuje');
  eq(R.targets({ rows, channel: 'images', block: 'nic' }).list, [], 'neznámy blok tiež nie');
}

console.log('\nNapísať kanál nanovo');
{
  const rows = [row('images', 'p_1x1', 'Photo of a welder.'), row('images', 'canva', 'Nadpis: Zvárač', { approved_at: '2026-12-01' }), row('images', 'file_1', '', { file_path: 'x.png' })];
  const t = R.targets({ rows, channel: 'images', fill: true });
  eq(t.list.map(x => x.key), K.blocks('images').map(b => b.key).filter(k => k !== 'canva'), 'píšu sa všetky miesta kanála vrátane prázdnych (českých), okrem schváleného');
  eq(t.skipped.map(x => x.key), ['canva'], 'schválený text ostane');
  ok(t.list.find(x => x.key === 'pt_1x1_cz').body === '' && t.list.find(x => x.key === 'canva_cz').lang === 'cs', 'prázdne miesto je prázdne a vie, že má byť po česky');
  const p = R.instructions({ plan: { analysis: { position: 'Zvárač' } }, channel: 'images', list: t.list, rewrite: true });
  ok(p.includes('BLOK pt_1x1_cz') && p.includes('(prázdny — napíš ho)') && p.includes('Vráť VŠETKY bloky') && p.includes('110 až 160') && !p.includes('PRIPOMIENKA KOLEGU'),
    'zadanie žiada všetky bloky podľa pravidiel a pripomienku nevyžaduje');
  ok(R.instructions({ channel: 'images', list: t.list, rewrite: true, note: 'bez prilby' }).includes('PRIPOMIENKA KOLEGU (platí):\nbez prilby'), 'keď pripomienka je, platí aj pri písaní nanovo');
  eq(R.clean({ blocks: [{ block: 'pt_1x1_cz', body: 'Photo with headline "Svářeč Německo".' }, { block: 'canva', body: 'Nadpis: iný' }] }, t.list),
    [{ block: 'pt_1x1_cz', body: 'Photo with headline "Svářeč Německo".' }], 'prázdne miesto sa doplní, schválený text sa neprepíše ani keby ho model poslal');
  eq(R.REWRITE, ['images'], 'celý kanál sa takto píše len pri obrázkoch — ostatné kanály majú pravidlá v celej príprave');
}

console.log('\nFotka k inzerátu na Bazoši');
{
  for (const ch of ['bazos_cz', 'bazos_sk']) {
    const b = K.blocks(ch);
    ok(b.some(x => x.key === 'image' && x.kind === 'prompt' && !x.must) && b.some(x => x.key === 'image_text' && x.kind === 'prompt' && !x.must),
      `${ch} má prompt na fotku bez textu aj s textom — nepovinné, staršie nábory ostanú hotové`);
    eq(b.filter(x => x.must).map(x => x.key), ['title', 'meta', 'body'], `${ch}: povinné ostali titulok, rubrika a text`);
  }
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', '..', 'netlify', 'functions', 'danubra-analyze-brief.js'), 'utf8');
  for (const ch of ['bazos_cz', 'bazos_sk']) {
    eq(src.match(new RegExp(`${ch}: \\[([^\\]]+)\\]`))[1].replace(/[\s']/g, '').split(','), K.blocks(ch).map(x => x.key), `funkcia pozná tie isté bloky ${ch} ako obrazovka`);
  }
  const pravidla = R.imageRules('[XX]');
  ok(/Aspect ratio 4:3/.test(pravidla) && /malý náhľad/.test(pravidla) && /bazos_cz česky/.test(pravidla), 'pravidlá: na šírku 4:3, jeden motív do malého náhľadu, nápis v jazyku kanála');

  ok(R.canRewrite('bazos_cz', 'image') && R.canRewrite('bazos_sk', 'image_text') && R.canRewrite('images') && R.canRewrite('images', 'p_1x1'), 'prompt na obrázok sa dá napísať jedným klikom v každom kanáli');
  ok(!R.canRewrite('bazos_cz') && !R.canRewrite('bazos_cz', 'body') && !R.canRewrite('web', 'title') && !R.canRewrite('bazos_cz', 'nic'), 'text inzerátu ani celý Bazoš takto nie — tie má celá príprava');

  const rows = [row('bazos_cz', 'title', 'Elektrikář Německo 26 €/h'), row('bazos_cz', 'body', 'Hledáme elektrikáře do Ulmu.')];
  eq(R.targets({ rows, channel: 'bazos_cz', block: 'image' }).list, [], 'prázdny prompt sa bežnou pripomienkou neupravuje');
  const t = R.targets({ rows, channel: 'bazos_cz', block: 'image_text', fill: true }).list;
  eq(t.map(x => [x.key, x.lang, x.textLang, x.body]), [['image_text', 'en', 'cs', '']], 'ale dá sa napísať prvýkrát: prompt po anglicky, nápis po česky');
  const p = R.instructions({ plan: { analysis: { position: 'Elektrikár', rate: '26 €/h' } }, channel: 'bazos_cz', list: t, rewrite: true });
  ok(p.includes('BLOK image_text ·') && !p.includes('bazos_cz / image_text') && p.includes('nápisy v obrázku česky') && p.includes('(prázdny — napíš ho)') && p.includes('Aspect ratio 4:3') && p.includes('26 €/h'),
    'zadanie pre Bazoš má pravidlá fotky, jazyk nápisu a fakty', p.slice(-500));
  eq(R.targets({ rows: [], channel: 'images', block: 'pt_1x1_cz', fill: true }).list[0].textLang, 'cs', 'české prompty v Obrázkoch majú nápis po česky');
  eq(R.targets({ rows: [], channel: 'images', block: 'p_1x1', fill: true }).list[0].textLang, null, 'prompt bez textu nápis nemá');
  ok(!R.instructions({ channel: 'bazos_cz', list: R.targets({ rows, channel: 'bazos_cz', block: 'body' }).list, note: 'kratšie' }).includes('Aspect ratio'), 'pri texte inzerátu pravidlá obrázkov nie sú');
}

console.log('\nMiesto na odpoveď a štýl z iných obrázkov');
{
  ok(R.maxTokens([{ body: '' }]) >= 8000, 'aj na jeden prázdny prompt má model dosť miesta — s tesným limitom sa prvý prompt na Bazoš nedokončil', String(R.maxTokens([{ body: '' }])));
  ok(R.maxTokens(Array.from({ length: 11 }, () => ({ body: 'x'.repeat(1500) }))) === 24000 && R.maxTokens([]) === 8000, 'celý kanál má strop, prázdny zoznam nespadne');

  const a = { _notes: [
    { key: 'images/pt_9x16_cz', note: 'rukavice kvôli BOZP' }, { key: 'images/*', note: 'menej kvetín' }, { key: 'images/canva', note: 'kratší nadpis' },
    { key: 'bazos_cz/image_text', note: 'väčšia sadzba' }, { key: 'bazos_cz/body', note: 'kratší inzerát' }, { key: 'bazos_sk/image', note: 'bez prilby' }, { key: 'bazos_cz/*', note: 'vykať' },
  ] };
  eq(R.styleNotes(a, 'bazos_cz', 'image_text'), ['rukavice kvôli BOZP', 'menej kvetín', 'bez prilby'],
    'pre prompt na Bazoš platí, čo kolega žiadal pri iných obrázkoch — nie pri textoch a nie to, čo už má medzi vlastnými');
  eq(R.styleNotes({}, 'bazos_cz', 'image'), [], 'bez pripomienok nič');

  const rows = [
    row('images', 'pt_4x5_cz', 'CZ starší', { created_at: '2026-12-14T18:14:00Z' }), row('images', 'pt_9x16_cz', 'CZ doladený', { created_at: '2026-12-14T18:55:00Z' }),
    row('images', 'pt_9x16', 'SK', { created_at: '2026-12-14T18:14:00Z' }), row('images', 'p_4x5', 'bez textu', { created_at: '2026-12-14T18:14:00Z' }),
    row('images', 'canva_cz', 'Nadpis: x', { created_at: '2026-12-14T19:00:00Z' }), row('images', 'pt_1x1_cz', 'archív', { created_at: '2026-12-14T19:30:00Z', archived_at: '2026-12-14T19:31:00Z' }),
  ];
  const cil = (ch, b) => R.targets({ rows: [], channel: ch, block: b, fill: true }).list[0];
  eq(R.reference(rows, cil('bazos_cz', 'image_text')), { title: 'Prompt 9:16 — s textom CZ', body: 'CZ doladený' }, 'vzor je český prompt, na ktorom sa pracovalo naposledy');
  eq(R.reference(rows, cil('bazos_sk', 'image_text')).body, 'SK', 'pre slovenský Bazoš slovenský');
  eq(R.reference(rows, cil('bazos_cz', 'image')).body, 'bez textu', 'pre prompt bez textu ten bez textu');
  eq([R.reference([], cil('bazos_cz', 'image')), R.reference(rows, { kind: 'text' })], [null, null], 'keď nie je z čoho, vzor nie je');
  const p = R.instructions({ channel: 'bazos_cz', list: [cil('bazos_cz', 'image_text')], rewrite: true, style: ['rukavice kvôli BOZP'], reference: { title: 'Prompt 9:16 — s textom CZ', body: 'CZ doladený' } });
  ok(p.includes('- rukavice kvôli BOZP') && p.includes('CZ doladený') && p.includes('Prompt 9:16 — s textom CZ'), 'štýl aj vzor sú v zadaní');
}

console.log('\nZadanie pre model');
{
  const plan = { title: 'Zvárači Stuttgart', headcount: 2, analysis: { position: 'Zvárač TIG', place: 'Stuttgart', rate: '28 €/h', project: '(stavba v zadaní nie je)', housing: '[XX]' } };
  const list = R.targets({ rows: [row('images', 'p_1x1', 'Photo of a welder.'), row('images', 'canva_cz', 'Nadpis: Svářeč Německo')], channel: 'images' }).list;
  const p = R.instructions({ plan, channel: 'images', list, note: 'starší chlap, viac vidno halu', earlier: ['žiadna prilba'] });
  ok(p.includes('starší chlap, viac vidno halu') && p.includes('- žiadna prilba'), 'pripomienka aj staršie pripomienky sú v zadaní');
  ok(p.includes('BLOK p_1x1') && p.includes('jazyk: anglicky') && p.includes('BLOK canva_cz') && p.includes('jazyk: česky'), 'každý text má kľúč a jazyk');
  ok(p.includes('Zvárač TIG') && p.includes('28 €/h') && !p.includes('stavba v zadaní nie je') && !/Ubytovanie:/.test(p), 'fakty áno, poznámky a nedoplnené údaje nie');
  ok(p.includes('110 až 160') && p.includes('Pripomienka kolegu má prednosť'), 'pri obrázkoch dostane pravidlá promptu a vie, že pripomienka má prednosť');
  const web = R.instructions({ plan, channel: 'web', list: R.targets({ rows: [row('web', 'title', 'Zvárač')], channel: 'web' }).list, note: 'kratšie' });
  ok(!web.includes('110 až 160'), 'pri iných kanáloch pravidlá obrázkov nie sú');
}

console.log('\nČo z odpovede smie do databázy');
{
  const list = R.targets({ rows: [row('images', 'p_1x1', 'Photo of a welder.'), row('images', 'p_4x5', 'Portrait of a welder.'), row('images', 'canva', 'Nadpis: Zvárač')], channel: 'images' }).list;
  const out = { blocks: [
    { block: 'p_1x1', body: '  Photo of an older welder in a hall.  ' },
    { block: 'p_4x5', body: 'Portrait of a welder.' },
    { block: 'canva', body: 'Nadpis: Zvárač\nPilulka: [XX]', changed: true },
    { block: 'p_9x16', body: 'O tento sme nežiadali.' },
    { block: 'p_1x1', body: 'Druhýkrát ten istý.' },
    { block: 'web', body: 'x' }, null, { block: 'canva' },
  ] };
  eq(R.clean(out, list), [{ block: 'p_1x1', body: 'Photo of an older welder in a hall.' }],
    'len žiadané bloky, raz, zmenené — a bez značky [XX] (po jej vynechaní je text ten istý, takže sa nezapíše)');
  eq(R.clean({ blocks: [{ block: 'p_1x1', body: 'Nový.', changed: false }] }, list), [], '„netýka sa“ sa nezapíše');
  eq(R.clean({ blocks: [{ block: 'canva', body: 'Nadpis: Zvárač Nemecko\nPilulka: [XX]' }] }, list), [{ block: 'canva', body: 'Nadpis: Zvárač Nemecko' }], 'značka sa z nového textu vynechá');
  eq(R.clean({ blocks: [{ block: 'p_1x1', body: 'x'.repeat(R.MAX_BODY + 1) }] }, list), [], 'nezmyselne dlhý text sa nezapíše');
  eq([R.clean(null, list), R.clean({}, list), R.clean({ blocks: 'x' }, list)], [[], [], []], 'pokazená odpoveď nič nezapíše');
}

console.log('\nÚprava sa nesmie zahodiť kvôli tvaru kľúča');
{
  // Ostrý prípad z 28. 12.: pripomienka k textu inzerátu na Bazoši SK prebehla,
  // ale nič sa nezmenilo — model vrátil kľúč aj s kanálom a appka ho nespoznala.
  const rows = [row('bazos_sk', 'body', 'Nástup: 30. 11. 2026\nKontakt: Partner und Service s. r. o., +421 910 523 958, info@punds.eu'), row('bazos_sk', 'title', 'Montážnik Nemecko')];
  const one = R.targets({ rows, channel: 'bazos_sk', block: 'body' }).list;
  const novy = 'Nástup: 4. 1. 2027\nKontakt: DANUBRA s. r. o., +421 910 523 958, +421 910 523 858';
  for (const kluc of ['body', 'bazos_sk / body', 'bazos_sk/body', 'BLOK body', ' body ', 'Text inzerátu']) {
    eq(R.clean({ blocks: [{ block: kluc, body: novy }] }, one), [{ block: 'body', body: novy }], `kľúč „${kluc}" sa spozná`);
  }
  const all = R.targets({ rows, channel: 'bazos_sk' }).list;
  eq(R.clean({ blocks: [{ block: 'bazos_sk / body', body: novy }, { block: 'bazos_sk / title', body: 'Montážnik Nemecko 27 €/h' }] }, all).map(x => x.block), ['body', 'title'], 'aj pri viacerých textoch naraz');
  eq(R.clean({ blocks: [{ block: 'niečo iné', body: novy }, { block: 'title', body: 'x' }] }, all).map(x => x.block), ['title'], 'pri viacerých textoch sa neznámy kľúč neháda');
  const p = R.instructions({ plan: { analysis: { contact: 'Partner und Service s. r. o., info@punds.eu' } }, channel: 'bazos_sk', list: one, note: 'obe čísla a začiatok 4.1.2027',
    supplier: { name: 'DANUBRA s. r. o.', phone: '+421 910 523 958', email: 'info@danubra.eu' }, context: ['telefónne čísla môžeme dať obe +421 910 523 958 +421 910 523 858'] });
  ok(p.includes('--- BLOK body ·') && !p.includes('BLOK bazos_sk'), 'v zadaní je kľúč holý, bez kanála');
  ok(p.includes('NAŠA FIRMA A KONTAKT DNES: DANUBRA s. r. o., +421 910 523 958, info@danubra.eu') && p.includes('firma sa\npremenovala'), 'model dostane dnešný názov a kontakt firmy a vie, že starý má nahradiť');
  ok(p.includes('- telefónne čísla môžeme dať obe +421 910 523 958 +421 910 523 858') && p.includes('len na pochopenie'), 'a vie, ktoré „obe čísla" kolega myslí — z pripomienky pri inom texte');
  eq(R.contextNotes({ _notes: [{ key: 'images/*', note: 'obe čísla 958 a 858' }, { key: 'bazos_sk/body', note: 'kratšie' }, { key: 'bazos_sk/*', note: 'vykať' }, { key: 'web/title', note: 'bez mesta' }] }, 'bazos_sk', 'body'),
    ['obe čísla 958 a 858', 'bez mesta'], 'súvislosti sú pripomienky z iných miest, nie tie vlastné');
  eq([R.reasonOf({ reason: '  Neviem,   ktoré čísla myslíte. ' }), R.reasonOf({}), R.reasonOf(null), R.reasonOf({ reason: 5 })], ['Neviem, ktoré čísla myslíte.', '', '', ''], 'dôvod, prečo sa nič nezmenilo, sa dá ukázať človeku');
}

console.log('\nPripomienky sa pamätajú');
{
  let a = R.addNote({ rate: '28 €/h' }, { channel: 'images', block: 'p_1x1', note: '  starší   chlap ', by: 'u1', at: '2026-12-14T10:00:00Z' });
  a = R.addNote(a, { channel: 'images', note: 'viac vidno halu', at: '2026-12-14T11:00:00Z' });
  a = R.addNote(a, { channel: 'images', block: 'p_1x1', note: 'bez prilby', at: '2026-12-14T12:00:00Z' });
  a = R.addNote(a, { channel: 'web', block: 'title', note: '' });
  eq(a._notes.map(n => [n.key, n.note]), [['images/p_1x1', 'starší chlap'], ['images/*', 'viac vidno halu'], ['images/p_1x1', 'bez prilby']], 'pripomienky sa len pridávajú, prázdna sa nezapíše');
  ok(a.rate === '28 €/h', 'zvyšok zhrnutia ostáva');
  eq(R.notesFor(a, 'images', 'p_1x1').map(n => n.note), ['starší chlap', 'viac vidno halu', 'bez prilby'], 'k textu platia jeho pripomienky aj tie ku kanálu');
  eq(R.notesFor(a, 'images', 'p_4x5').map(n => n.note), ['viac vidno halu'], 'k inému textu len tie ku kanálu');
  eq(R.lastNote(a, 'images', 'p_1x1').note, 'bez prilby', 'posledná pripomienka k textu');
  eq(R.lastNote(a, 'images', null).note, 'viac vidno halu', 'a posledná ku kanálu');
  eq(R.lastNote(a, 'web', 'title'), null, 'kde žiadna nie je, nie je');
  const regen = R.notesForRegen({ ...a, _notes: [...a._notes, { key: 'zly/kanal', note: 'x' }, { key: 'images/nic', note: 'y' }] });
  ok(regen.includes('images / p_1x1 (Prompt 1:1 — bez textu):\n  - starší chlap\n  - bez prilby') && regen.includes('images — všetky texty kanála:\n  - viac vidno halu')
    && !regen.includes('zly') && !regen.includes('- y'), 'pre celé pregenerovanie sú zoskupené podľa miesta, neznáme miesta sa vynechajú', regen);
  eq(R.notesForRegen({}), '', 'bez pripomienok je to prázdne');
  eq(R.noteText('x'.repeat(5000)).length, R.MAX_NOTE, 'pripomienka má rozumnú dĺžku');
}

console.log(`\n${passed} prešlo, ${failed} padlo\n`);
process.exit(failed ? 1 : 0);
