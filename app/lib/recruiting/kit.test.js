// ============================================================================
// Testy: podklady k náboru — kanály, bloky, čo ešte chýba
// Spustenie:  node app/lib/recruiting/kit.test.js
// ============================================================================
global.window = global;
const K = require('./kit');

let passed = 0, failed = 0;
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.log(`  ✗ ${msg}\n    čakal som: ${e}\n    dostal:    ${a}`); }
}
function ok(c, msg, extra) {
  if (c) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.log(`  ✗ ${msg}${extra ? `\n    ${extra}` : ''}`); }
}

const row = (channel, block, body) => ({ channel, block, body });

/** Kompletný kanál — všetky povinné bloky vyplnené, nič nedoplnené. */
function fullChannel(key) {
  return K.blocks(key).filter(b => b.must).map(b => row(key, b.key, `text ${b.key}`));
}

console.log('\nKANÁLY');
{
  eq(K.CHANNELS.map(c => c.key),
    ['web', 'bazos_cz', 'bazos_sk', 'fb_cz', 'fb_sk',
      'ads_cz', 'ads_sk', 'voice_cz', 'voice_sk', 'images'],
    'desať kanálov v poradí, v akom sa obsadzujú');
  // Reklama a voiceover sú per krajina: text pre Česko má inú reč aj iné
  // cielenie než ten pre Slovensko.
  eq(K.channel('ads_cz').lang, 'cs', 'česká reklama je po česky');
  eq(K.channel('ads_sk').lang, 'sk', 'slovenská po slovensky');
  ok(K.CHANNELS.every(c => c.title && c.lead),
    'každý kanál povie, čo to je a na čo si dať pozor');
  eq(K.channel('bazos_cz').lang, 'cs', 'Bazoš CZ je po česky');
  eq(K.channel('bazos_sk').lang, 'sk', 'Bazoš SK po slovensky');
  eq(K.channel('nic'), null, 'neznámy kanál vráti null, nie pád');
  ok(K.blocks('web').length >= 10, 'web má najviac blokov — je to podstránka, nie inzerát');
  ok(K.blocks('nic').length === 0, 'neznámy kanál nemá bloky');
  ok(K.CHANNELS.every(c => K.blocks(c.key).length > 0), 'každý kanál má aspoň jeden blok');
  ok(K.CHANNELS.every(c => K.blocks(c.key).some(b => b.must)),
    'a každý má aspoň jeden povinný — inak by sa „hotové" nedalo zmerať');
  ok(!!K.blockDef('bazos_sk', 'body'), 'blok sa dá nájsť podľa kanála a kľúča');
  eq(K.blockDef('bazos_sk', 'nic'), null, 'neznámy blok vráti null');
}

console.log('\nNEDOPLNENÉ ÚDAJE');
{
  eq(K.gaps(''), 0, 'prázdny text nemá čo dopĺňať');
  eq(K.gaps('Sadzba [XX] €/hod.'), 1, 'jedna značka');
  eq(K.gaps('Zvárač [XX] €/hod., pripravár [XX] €/hod., nástup [XX]'), 3,
    'tri značky v jednom riadku');
  eq(K.gaps('bez značiek'), 0, 'text bez značiek');
  eq(K.gaps(null), 0, 'null nespadne');
  // Pozor na podobné, ale iné zátvorky — tie sa dopĺňať nemajú.
  eq(K.gaps('[confident] Hľadáme partiu'), 0,
    'značka pre voiceover nie je nedoplnený údaj');
}

console.log('\nSTAV KANÁLA');
{
  const s = K.channelState('bazos_sk', []);
  eq(s.state, 'prazdne', 'bez textov je kanál prázdny');
  ok(!s.ready, 'a nie je zverejniteľný');
  ok(s.missing.length >= 3, 'povie, čo všetko chýba', s.missing.join(', '));
  eq(s.done, 0, 'nič nie je napísané');
}
{
  const s = K.channelState('bazos_sk', [row('bazos_sk', 'title', 'Zvárač WIG – Nemecko')]);
  eq(s.state, 'rozrobene', 's jedným blokom je rozrobený');
  eq(s.done, 1, 'jeden blok hotový');
  ok(!s.ready, 'ale zverejniť sa nedá');
  ok(!s.missing.includes('Titulok'), 'titulok už nechýba', s.missing.join(', '));
}
{
  const s = K.channelState('bazos_sk', fullChannel('bazos_sk'));
  eq(s.state, 'hotove', 's vyplnenými povinnými blokmi je hotový');
  ok(s.ready, 'a dá sa zverejniť');
  eq(s.missing, [], 'nič nechýba');
}
{
  // Toto je ten dôležitý prípad: všetko napísané, ale sadzba nedoplnená.
  const rows = [...fullChannel('bazos_sk'),
    row('bazos_sk', 'body', 'Zvárač [XX] €/hod., nástup [XX]')];
  const s = K.channelState('bazos_sk', rows.filter((r, i, a) =>
    a.findIndex(x => x.block === r.block) === i ? true : false)
    .map(r => r.block === 'body'
      ? row('bazos_sk', 'body', 'Zvárač [XX] €/hod., nástup [XX]') : r));
  eq(s.gaps, 2, 'nedoplnené údaje sa spočítajú');
  eq(s.state, 'doplnit', 'a kanál je „treba doplniť", nie hotový');
  ok(!s.ready, 'inzerát s nedoplnenou sadzbou nie je zverejniteľný',
    'ľudia zavolajú a nikto im nevie povedať sadzbu');
}
{
  // Archivovaný text sa nepočíta — nič sa nemaže, ale staré verzie neplatia.
  const rows = fullChannel('bazos_sk').map(r => ({ ...r, archived_at: '2026-10-01' }));
  eq(K.channelState('bazos_sk', rows).done, 0, 'archivovaný text sa neráta');
}
{
  // Texty iného kanála nesmú kanál „vyplniť".
  eq(K.channelState('bazos_sk', fullChannel('bazos_cz')).done, 0,
    'české texty nevyplnia slovenský Bazoš');
}

console.log('\nVŠETKY KANÁLY NARAZ');
{
  const st = K.state([]);
  eq(st.length, 10, 'desať stavov');
  ok(st.every(c => !c.ready), 'na začiatku nie je zverejniteľný ani jeden');
}
{
  const rows = [...fullChannel('bazos_sk'), ...fullChannel('bazos_cz')];
  const st = K.state(rows);
  eq(st.filter(c => c.ready).map(c => c.key), ['bazos_cz', 'bazos_sk'],
    'hotové sú presne tie dva kanály');
}

console.log('\nJEDNA VETA DO ZOZNAMU');
{
  eq(K.summary([]).text, 'Podklady ešte nie sú', 'bez podkladov sa to povie rovno');
  eq(K.summary([]).tone, 'todo', 'a je to vec na spravenie');
}
{
  const s = K.summary(fullChannel('bazos_sk'));
  ok(/1 z 10 kanálov hotových/.test(s.text), 'inak koľko kanálov je hotových', s.text);
}
{
  const rows = [...fullChannel('bazos_sk'),
    row('bazos_cz', 'title', 'Svářeč [XX] €')];
  const s = K.summary(rows);
  ok(/1 údaj treba doplniť/.test(s.text), 'nedoplnené údaje sú vo vete', s.text);
  eq(s.tone, 'warn', 'a je to upozornenie');
  eq(s.gaps, 1, 'aj v číslach');
}
{
  const vsetko = K.CHANNELS.flatMap(c => fullChannel(c.key));
  const s = K.summary(vsetko);
  eq(s.tone, 'ok', 'keď je hotové všetko, je to v poriadku');
  eq(s.ready, 10, 'desať kanálov');
}

console.log('\nPRED ZVEREJNENÍM');
{
  const ch = K.checklist({}, []);
  ok(ch.some(x => x.key === 'rate'), 'bez sadzby v nábore to pripomenie');
  ok(ch.some(x => x.key === 'start'), 'aj bez dátumu nástupu');
  ok(ch.filter(x => !x.done).length >= 3, 'a vymenuje prázdne kanály');
  ok(ch.every(x => x.text), 'každá položka má text');
  ok(ch.filter(x => !x.done).every(x => x.why), 'a tá nehotová aj dôvod');
}
{
  const plan = { offer_rate: 22, start_date: '2026-11-03' };
  const rows = [...fullChannel('bazos_sk'), row('bazos_sk', 'body', 'od [XX] €')];
  const ch = K.checklist(plan, rows.map(r => r.block === 'body'
    ? row('bazos_sk', 'body', 'od [XX] €') : r));
  ok(!ch.some(x => x.key === 'rate'), 'vyplnená sadzba sa už nepýta');
  const g = ch.find(x => x.key === 'gaps');
  ok(g, 'nedoplnené údaje sú prvé na zozname');
  ok(/1 nedoplnené miesto \(suma\)/.test(g.text) && /vynechať/.test(g.why), 'a je povedané, čo chýba a čo s tým', g.text);
}
{
  const vsetko = K.CHANNELS.flatMap(c => fullChannel(c.key));
  const ch = K.checklist({ offer_rate: 22, start_date: '2026-11-03' }, vsetko);
  ok(ch.every(x => x.done), 'pri hotovom nábore je celý zoznam odškrtnutý');
  eq(ch.length, 10, 'a je v ňom desať kanálov');
}

console.log('\nNEDOPLNENÉ MIESTA: ČO TO JE A AKO ICH VYNECHAŤ');
{
  const rows = [row('web', 'about', 'Stavba: [XX]\nRozsah diela: [XX]\n\nNáplň práce: inštalácie.'),
    row('fb_sk', 'long', 'Zákazka je dlhodobá, nástup 4. 1. 2027.  Stavba a rozsah diela: [XX]  Ponúkame Vám:\n- 26 €/h'),
    row('bazos_sk', 'body', '- Miesto: Ulm\n- Stavba a rozsah diela: [XX]\n- Forma: živnosť'),
    row('ads_sk', 'setup', 'Cielenie: SK. Jazyk: slovenčina. Denný rozpočet: [XX] Formáty: 1:1, 4:5. Tlačidlo: Odoslať správu'),
    row('web', 'faq', 'Na akej stavbe sa bude pracovať? Stavba a rozsah diela: [XX]. Upresníme pri telefonáte.'),
    row('bazos_cz', 'title', 'Elektrikář Ulm, [XX] €/h')];
  const g = K.gapList(rows);
  eq(g[0], { label: 'Stavba a rozsah diela', count: 3, where: ['Facebook SK', 'Bazoš SK', 'Web (danubra.eu)'] }, 'čo chýba, je povedané slovami — a kde všade');
  eq(g.map(x => x.label).sort(), ['Denný rozpočet', 'Rozsah diela', 'Stavba', 'Stavba a rozsah diela', 'sadzba'], 'každé nedoplnené miesto má meno');
  eq(K.gapList([row('web', 'about', 'hotový text')]), [], 'bez značiek prázdny zoznam');

  eq(K.dropGaps(rows[0].body), 'Náplň práce: inštalácie.', 'riadky „štítok: [XX]" zmiznú celé');
  eq(K.dropGaps(rows[1].body), 'Zákazka je dlhodobá, nástup 4. 1. 2027.  Ponúkame Vám:\n- 26 €/h', 'z odseku zmizne len „štítok: [XX]", zvyšok vety ostane');
  eq(K.dropGaps(rows[2].body), '- Miesto: Ulm\n- Forma: živnosť', 'odrážka so značkou zmizne, ostatné ostanú');
  eq(K.dropGaps(rows[3].body), 'Cielenie: SK. Jazyk: slovenčina. Formáty: 1:1, 4:5. Tlačidlo: Odoslať správu', 'susedný údaj v tom istom riadku ostane');
  eq(K.dropGaps(rows[4].body), 'Na akej stavbe sa bude pracovať? Upresníme pri telefonáte.', 'otázka a zvyšok odpovede ostanú');
  eq(K.dropGaps('Práca začína o [XX] hodine. Sadzba je 26 €/h.'), 'Sadzba je 26 €/h.', 'veta so značkou uprostred zmizne celá');
  eq(K.dropGaps('Text bez značky.\n\nDruhý odsek.'), 'Text bez značky.\n\nDruhý odsek.', 'text bez značky sa nemení');
  ok(rows.every(r => K.gaps(K.dropGaps(r.body)) === 0), 'po vynechaní neostane ani jedna značka');
  eq(K.dropGaps('[confident] Hľadáme elektrikára.'), '[confident] Hľadáme elektrikára.', 'značky pre voiceover nie sú nedoplnený údaj');
}

console.log('\nPOVINNÉ ÚDAJE A POZNÁMKY NAMIESTO ÚDAJA');
{
  eq([K.isNote('(stavba, jej stav a rozsah diela v zadaní nie sú)'), K.isNote('neuvedené'), K.isNote('—'), K.isNote('Nie je známe.')], [true, true, true, true], 'poznámka namiesto údaja sa pozná');
  eq([K.isNote('Bytový dom, 24 bytov'), K.isNote('Novostavba; statika v zadaní nie je potrebná'), K.isNote('')], [false, false, false], 'skutočný údaj nie je poznámka');
  const st = K.factsState({ project: '(stavba v zadaní nie je)', position: 'Elektrikár' });
  eq([st.find(f => f.key === 'project').filled, st.find(f => f.key === 'project').body], [false, ''], 'poznámka v zhrnutí sa ráta ako prázdne pole');
  const full = { position: 'Elektrikár', place: 'Ulm', form: 'Živnosť', rate: '26 €/h', start: '2027-01-04', duration: 'dlhodobá', contact: 'DANUBRA' };
  eq(K.mustState(full), { ok: true, missing: [] }, 'bez projektu, podmienky a ubytovania je zhrnutie úplné');
  eq(K.mustState({ ...full, rate: '[XX] €/h', start: '' }).missing.map(m => m.title), ['Sadzba pre živnostníka', 'Nástup'], 'chýbajúce povinné údaje sú vymenované');
}

console.log('\nČO JE S PODKLADMI NA RADE');
{
  const full = { position: 'Elektrikár', place: 'Ulm', form: 'Živnosť', rate: '26 €/h', start: '2027-01-04', duration: 'dlhodobá', contact: 'DANUBRA' };
  const vsetko = K.CHANNELS.flatMap(c => fullChannel(c.key));
  const P = (o = {}) => ({ brief: 'Domové inštalácie v Ulme', analyzed_at: '2026-12-09', analysis: { ...full, _brief: 'Domové inštalácie v Ulme' }, ...o });
  eq(K.nextStep({ brief: ' ' }, []).key, 'brief', 'bez zadania: napísať zadanie');
  eq(K.nextStep({ brief: 'x', analysis: {} }, []).key, 'prepare', 'zadanie je, podklady nie: pripraviť');
  const m = K.nextStep(P({ analysis: { ...full, rate: '', start: '[XX]' } }), vsetko);
  eq([m.key, m.field, m.hot], ['must', 'rate', true], 'chýba povinný údaj: doplniť — a vie sa, ktoré pole');
  ok(/Doplňte 2 údaje: sadzba pre živnostníka, nástup/.test(m.title), 'údaje sú vymenované', m.title);
  eq(K.nextStep(P({ analysis: { ...full, _brief: 'Domové inštalácie v Ulme', _dirty: true } }), vsetko).key, 'regen', 'zhrnutie zmenené: pregenerovať');
  eq(K.nextStep(P({ brief: 'Domové inštalácie v Ulme, 2 ľudia' }), vsetko).key, 'regen', 'zadanie zmenené: pregenerovať');
  const g = K.nextStep(P(), [...vsetko.filter(r => !(r.channel === 'web' && r.block === 'about')), row('web', 'about', 'Stavba: [XX]\nRozsah diela: [XX]')]);
  eq([g.key, g.labels], ['gaps', ['Stavba', 'Rozsah diela']], 'značky v textoch: povie, čo chýba');
  ok(/ostali 2 nedoplnené miesta/.test(g.title) && /vynechať/.test(g.what) && /stavba, rozsah diela/.test(g.what), 'a čo s tým', `${g.title} | ${g.what}`);
  eq(K.nextStep(P(), vsetko.filter(r => r.channel !== 'voice_sk')).key, 'channels', 'chýba kanál: povie ktorý');
  eq(K.nextStep(P(), vsetko).key, 'done', 'všetko je: hotovo');
  eq(K.nextStep(P({ analysis: { ...full, _brief: 'Domové inštalácie v Ulme', project: '(stavba v zadaní nie je)' } }), vsetko).key, 'done', 'prázdny projekt ani poznámka v ňom nič neblokuje');

  eq(K.questions({ _ask: ['Aká je to stavba?', 'Kedy sa začína?'], _answers: { 'Aká je to stavba?': 'Bytový dom', 'Stará otázka?': 'áno', 'Prázdna?': ' ' } }),
    [{ q: 'Aká je to stavba?', a: 'Bytový dom' }, { q: 'Kedy sa začína?', a: '' }, { q: 'Stará otázka?', a: 'áno' }], 'otázky appky a zodpovedané staršie otázky spolu; prázdne odpovede nie');
  eq(K.questions({}), [], 'bez otázok prázdny zoznam');
}

console.log('\nZHRNUTIE ZÁKAZKY');
{
  eq(K.FACTS.map(f => f.key),
    ['position', 'place', 'project', 'form', 'condition', 'housing', 'rate', 'start', 'duration', 'contact'],
    'desať polí zhrnutia — nástup a trvanie zvlášť');
  eq(K.isoDatum('26.10.2026'), '2026-10-26', 'slovenský dátum sa prečíta');
  eq(K.isoDatum('2026-10-26'), '2026-10-26', 'aj ISO');
  eq(K.isoDatum('1. 3. 2027'), '2027-03-01', 'aj s medzerami a bez núl');
  eq(K.isoDatum('[XX] (denný začiatok 6:30)'), '', 'čas nie je dátum');
  eq(K.trvanie('8 týždňov'), { weeks: 8, longTerm: false }, 'počet týždňov');
  eq(K.trvanie('dlhodobá'), { weeks: null, longTerm: true }, 'dlhodobá');
  eq(K.trvanie('[XX]'), { weeks: null, longTerm: false }, 'nevyplnené');
  eq(K.trvanieText({ weeks: 1 }), '1 týždeň', 'jeden týždeň');
  eq(K.trvanieText({ weeks: 3 }), '3 týždne', 'tri týždne');
  eq(K.trvanieText({ weeks: 12 }), '12 týždňov', 'dvanásť týždňov');
  eq(K.trvanieText({ longTerm: true, weeks: 5 }), 'dlhodobá', 'dlhodobá má prednosť');
  eq(K.trvanieText({}), '', 'nič');

  // Štítky v doplnkoch: klik pridá, druhý klik odoberie, vlastný text ostane.
  eq(K.toggleItem('', 'splatnosť 14 dní'), 'splatnosť 14 dní', 'do prázdneho poľa');
  eq(K.toggleItem('Prvá faktúra so skoršou úhradou', 'splatnosť 14 dní'),
    'Prvá faktúra so skoršou úhradou, splatnosť 14 dní', 'za vlastný text');
  eq(K.toggleItem('Prvá faktúra so skoršou úhradou, splatnosť 14 dní', 'splatnosť 14 dní'),
    'Prvá faktúra so skoršou úhradou', 'druhý klik odoberie');
  eq(K.toggleItem('doprava hradená;  Záloha pred prvou výplatou', 'záloha pred prvou výplatou'),
    'doprava hradená', 'bez ohľadu na veľké písmená a oddeľovač');
  eq(K.hasItem('faktúra raz za mesiac, splatnosť 7 dní', 'splatnosť 7 dní'), true, 'štítok je zapnutý');
  eq(K.hasItem('splatnosť 14 dní', 'splatnosť 7 dní'), false, 'iný nie');
  eq(K.hasItem('', 'x'), false, 'prázdne pole nespadne');
  ok(K.FACTS.filter(f => f.must).length >= 6, 'väčšina je povinná');
  ok(!K.FACTS.find(f => f.key === 'project').must, 'projekt povinný nie je — bez neho sa stavba z textov vynechá');
  const st = K.factsState({ position: 'Zvárač WIG (2×)', rate: '[XX] €/hod.' });
  eq(st.find(f => f.key === 'position').filled, true, 'vyplnené pole je vyplnené');
  eq(st.find(f => f.key === 'place').filled, false, 'nevyplnené nie');
  eq(st.find(f => f.key === 'rate').gaps, 1, 'a nedoplnený údaj je vidieť aj tu');
  eq(K.factsState({}).length, 10, 'prázdna analýza nespadne');
  eq(K.factsState().length, 10, 'ani žiadna');
}

// ── Otázka bez odpovede nesmie v texte ostať visieť ────────────────────────
{
  eq(K.dropGaps('Aká je to stavba? [XX]\nKto platí ubytovanie? DANUBRA.'),
    'Kto platí ubytovanie? DANUBRA.', 'otázka s nedoplnenou odpoveďou ide preč celá');
  eq(K.dropGaps('Aká je to stavba?\n[XX]\n\nKto platí ubytovanie?\nDANUBRA.'),
    'Kto platí ubytovanie?\nDANUBRA.', 'aj keď je odpoveď na vlastnom riadku');
  eq(K.gapList([{ channel: 'web', block: 'faq', body: 'Aká je to stavba? [XX]' }])[0].label,
    'aká je to stavba', 'a v zozname chýbajúceho ju pomenuje otázka, nie slovo „údaj"');
}

console.log(`\n${passed} prešlo, ${failed} zlyhalo\n`);
process.exit(failed ? 1 : 0);
