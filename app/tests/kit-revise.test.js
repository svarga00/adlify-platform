// ============================================================================
// DANUBRA — úprava textov náboru podľa pripomienky
// (danubra-kit-revise-background → run)
// Spustenie:  node app/tests/kit-revise.test.js
// ============================================================================
// Bez siete: Supabase je v pamäti, model je podvrhnutý (global.fetch).
// Stráži sa:
//   * upraví sa len to, o čo človek žiadal; schválené texty kanála ostanú,
//   * stará verzia sa nemaže — ide do archívu, nová je návrh od appky,
//   * pripomienka sa zapíše do náboru (len sa pridáva) a staršie idú modelu,
//   * keď model zlyhá alebo vráti nezmysel, nič sa nezmení,
//   * celé pregenerovanie pripomienky dostane tiež.
// ============================================================================
const Module = require('module');
const path = require('path');
const F = require('./fake-supabase.js');

process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
process.env.ANTHROPIC_API_KEY = 'test-key';

let passed = 0, failed = 0;
function ok(c, msg, extra) {
  if (c) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.log(`  ✗ ${msg}${extra ? `\n    ${extra}` : ''}`); }
}

const holder = { sb: null };
const proxy = { from: (...a) => holder.sb.from(...a), rpc: (...a) => holder.sb.rpc(...a), auth: { getUser: (...a) => holder.sb.auth.getUser(...a) } };
const origLoad = Module._load;
Module._load = function (request) {
  if (request === '@supabase/supabase-js') return { createClient: () => proxy };
  return origLoad.apply(this, arguments);
};
const ROOT = path.join(__dirname, '..', '..');
const { run } = require(path.join(ROOT, 'netlify', 'functions', 'danubra-kit-revise-background.js'));
const Brief = require(path.join(ROOT, 'netlify', 'functions', 'danubra-analyze-brief.js'));

const model = { out: null, prompts: [], status: 200, stop: 'tool_use', tool: 'upravene_texty', max: [] };
global.fetch = async (url, o) => {
  const b = JSON.parse(o.body);
  model.prompts.push(b.messages.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'));
  model.tool = b.tools[0].name; model.max.push(b.max_tokens);
  if (model.status !== 200) return { ok: false, status: model.status, json: async () => ({ error: { message: 'preťažené' } }) };
  return { ok: true, status: 200, json: async () => ({ stop_reason: model.stop, content: [{ type: 'tool_use', name: model.tool, input: model.out }] }) };
};

const asset = (block, body, o = {}) => ({ id: `a-${block}`, plan_id: 'p1', channel: 'images', block, title: block, body, source: 'ai', approved_at: null, archived_at: null, ...o });
const ASSETS = () => [
  asset('p_1x1', 'Photo of a metalworker at a band saw, square 1:1'),
  asset('p_4x5', 'Photo of a metalworker checking a drawing, portrait 4:5'),
  asset('canva', 'Nadpis: Zámočník Nemecko', { source: 'human', approved_at: '2026-12-10T10:00:00Z' }),
  { ...asset('title', 'Zámočník Nemecko'), id: 'w-title', channel: 'web' },
];
const PLAN = (analysis = {}) => ({ id: 'p1', title: 'Zámočníci Ulm', brief: 'Zámočníci do haly v Ulme', headcount: 2, city: 'Ulm', trade_key: 'zamocnik', channels: [], archived_at: null,
  analysis: { position: 'Zámočník', place: 'Ulm, Nemecko', rate: '27 €/h', form: 'Živnosť', start: '2027-01-11', duration: 'dlhodobá', contact: '+421 910 523 958', ...analysis } });
function reset(plan = PLAN(), assets = ASSETS()) {
  holder.sb = F.create({ danubra_recruitment_plans: [plan], danubra_plan_assets: assets,
    danubra_settings: [{ id: 's', supplier: { name: 'DANUBRA s. r. o.', phone: '+421 910 523 958' }, marketing: {} }],
    danubra_trades: [{ key: 'zamocnik', name_sk: 'Zámočník', active: true }], danubra_screening_questions: [] }, {});
  model.prompts = []; model.status = 200; model.stop = 'tool_use';
  return holder.sb;
}
const live = (sb, ch = 'images') => sb.db.danubra_plan_assets.filter(a => !a.archived_at && a.channel === ch);
const of = (sb, block) => live(sb).find(a => a.block === block);
const fails = async (fn) => { try { await fn(); return null; } catch (e) { return String(e.message); } };

(async () => {
  console.log('Pripomienka k jednému promptu');
  {
    const sb = reset();
    model.out = { blocks: [{ block: 'p_1x1', body: 'Photorealistic photo of an older metalworker in a wide factory hall, square 1:1' }, { block: 'p_4x5', body: 'O tento nikto nežiadal.' }] };
    const r = await run({ planId: 'p1', channel: 'images', block: 'p_1x1', note: 'starší chlap, viac vidno halu', userId: 'u1' });
    ok(JSON.stringify(r) === JSON.stringify({ changed: ['p_1x1'], same: 0, skipped: 0, why: '' }), 'upravil sa práve ten jeden text', JSON.stringify(r));
    const n = of(sb, 'p_1x1');
    ok(n.body.includes('older metalworker') && n.source === 'ai' && !n.approved_at && n.created_by === 'u1', 'nový text je návrh od appky', JSON.stringify(n));
    const stary = sb.db.danubra_plan_assets.find(a => a.id === 'a-p_1x1');
    ok(stary && stary.archived_at && stary.body.includes('band saw'), 'stará verzia je v archíve, nie zmazaná');
    ok(of(sb, 'p_4x5').body.includes('checking a drawing'), 'iný text sa nezmenil, aj keď ho model poslal');
    ok(live(sb).filter(a => a.block === 'p_1x1').length === 1, 'na jednom mieste je práve jeden živý text');
    const a = sb.db.danubra_recruitment_plans[0].analysis;
    ok(a._notes.length === 1 && a._notes[0].key === 'images/p_1x1' && a._notes[0].note === 'starší chlap, viac vidno halu' && a._notes[0].by === 'u1' && a.rate === '27 €/h',
      'pripomienka je zapísaná v nábore a zhrnutie ostalo', JSON.stringify(a._notes));
    ok(model.prompts[0].includes('starší chlap, viac vidno halu') && model.prompts[0].includes('BLOK p_1x1') && !model.prompts[0].includes('BLOK p_4x5'), 'modelu išiel len ten jeden text');
  }

  console.log('\nPripomienka ku všetkým textom kanála');
  {
    const sb = reset(PLAN({ _notes: [{ key: 'images/*', note: 'žiadna prilba', at: '2026-12-13T10:00:00Z' }] }));
    model.out = { blocks: [{ block: 'p_1x1', body: 'Two metalworkers at a band saw, square 1:1' }, { block: 'p_4x5', body: 'Photo of a metalworker checking a drawing, portrait 4:5', changed: false },
      { block: 'canva', body: 'Nadpis: Dvaja zámočníci' }] };
    const r = await run({ planId: 'p1', channel: 'images', note: 'chcem tam dvoch ľudí' });
    ok(JSON.stringify(r) === JSON.stringify({ changed: ['p_1x1'], same: 1, skipped: 1, why: '' }), 'zmenil sa jeden, jeden ostal rovnaký, schválený sa preskočil', JSON.stringify(r));
    ok(of(sb, 'canva').body === 'Nadpis: Zámočník Nemecko' && of(sb, 'canva').source === 'human', 'text, ktorý človek schválil, appka neprepísala');
    ok(!model.prompts[0].includes('BLOK canva') && model.prompts[0].includes('BLOK p_4x5'), 'a modelu ho ani neposlala');
    ok(model.prompts[0].includes('- žiadna prilba'), 'staršia pripomienka ku kanálu platí ďalej');
    const notes = sb.db.danubra_recruitment_plans[0].analysis._notes;
    ok(notes.length === 2 && notes[1].key === 'images/*' && notes[0].note === 'žiadna prilba', 'nová pripomienka sa pridala, stará ostala');
    ok(sb.db.danubra_plan_assets.find(a => a.id === 'w-title' && !a.archived_at), 'iný kanál ostal nedotknutý');
  }

  console.log('\nNeuložená úprava na obrazovke');
  {
    const sb = reset();
    model.out = { blocks: [{ block: 'canva', body: 'Nadpis: Zámočník do Nemecka\nPilulka: 27 €/h' }] };
    const r = await run({ planId: 'p1', channel: 'images', block: 'canva', note: 'pridaj sadzbu', text: 'Nadpis: Zámočník do Nemecka' });
    ok(r.changed[0] === 'canva' && model.prompts[0].includes('Nadpis: Zámočník do Nemecka'), 'k jednému textu sa dá aj keď je schválený, a vychádza sa z textu na obrazovke');
    ok(of(sb, 'canva').body.includes('27 €/h') && of(sb, 'canva').source === 'ai', 'výsledok je nový návrh');
  }

  console.log('\nNapísať obrázky nanovo — doplní české a prepíše krátke');
  {
    const sb = reset();
    model.out = { blocks: [
      { block: 'p_1x1', body: 'Photorealistic editorial photograph of a metalworker at a band saw, detailed. Aspect ratio 1:1.' },
      { block: 'pt_1x1_cz', body: 'Same scene with headline "Zámečník Německo" and pill "27 €/h". Aspect ratio 1:1.' },
      { block: 'canva_cz', body: 'Nadpis: Zámečník Německo\nPilulka: 27 €/h' },
      { block: 'canva', body: 'Nadpis: prepísaný schválený' },
    ] };
    const r = await run({ planId: 'p1', channel: 'images', rewrite: true, userId: 'u1' });
    ok(JSON.stringify(r.changed) === JSON.stringify(['p_1x1', 'pt_1x1_cz', 'canva_cz']) && r.skipped === 1, 'prepísal krátky prompt a doplnil české texty', JSON.stringify(r));
    ok(of(sb, 'pt_1x1_cz').body.includes('Zámečník Německo') && of(sb, 'canva_cz').source === 'ai' && of(sb, 'canva_cz').title === 'Texty do Canvy CZ', 'české texty pribudli ako návrh, s názvom bloku');
    ok(of(sb, 'canva').body === 'Nadpis: Zámočník Nemecko', 'schválený slovenský text ostal');
    ok(model.prompts[0].includes('BLOK pt_9x16_cz') && model.prompts[0].includes('(prázdny — napíš ho)') && !model.prompts[0].includes('BLOK canva ·'), 'model dostal aj prázdne miesta, schválený text nie');
    ok(!sb.db.danubra_recruitment_plans[0].analysis._notes, 'bez pripomienky sa žiadna nezapíše');
    ok(/Pregenerovať podklady/.test(await fails(() => run({ planId: 'p1', channel: 'web', rewrite: true }))), 'iný kanál sa takto nanovo nepíše');
  }

  console.log('\nPrompt na fotku inzerátu na Bazoši');
  {
    const bz = (block, body, o = {}) => ({ ...asset(block, body, o), id: `b-${block}`, channel: 'bazos_cz' });
    const sb = reset(PLAN({ _notes: [{ key: 'images/pt_9x16_cz', note: 'rukavice kvôli BOZP', at: '2026-12-14T18:24:00Z' }] }),
      [...ASSETS(), bz('title', 'Zámečník Německo 27 €/h'), bz('body', 'Hledáme zámečníky do Ulmu.', { source: 'human', approved_at: '2026-12-10T10:00:00Z' }),
        asset('pt_9x16_cz', 'Doladený český prompt s rukavicami a nápisom "Zámečník Německo".', { created_at: '2026-12-14T18:55:00Z' })]);
    model.max = [];
    model.out = { blocks: [{ block: 'image_text', body: 'Photorealistic photo of a metalworker, headline "Zámečník Německo", pill "27 €/h". Aspect ratio 4:3.' }, { block: 'body', body: 'Prepísaný inzerát.' }] };
    const r = await run({ planId: 'p1', channel: 'bazos_cz', block: 'image_text', rewrite: true, userId: 'u1' });
    const n = live(sb, 'bazos_cz').find(a => a.block === 'image_text');
    ok(r.changed[0] === 'image_text' && n && n.body.includes('Aspect ratio 4:3') && n.source === 'ai' && n.title === 'Prompt na fotku inzerátu 4:3 — s textom', 'prázdny prompt sa napíše ako návrh', JSON.stringify([r, n]));
    ok(live(sb, 'bazos_cz').find(a => a.block === 'body').body === 'Hledáme zámečníky do Ulmu.', 'text inzerátu ostal, aj keď ho model poslal');
    ok(model.prompts[0].includes('BLOK image_text ·') && model.prompts[0].includes('nápisy v obrázku česky') && model.prompts[0].includes('Aspect ratio 4:3') && !model.prompts[0].includes('BLOK body ·'),
      'model dostal len ten prompt, s pravidlami pre Bazoš');
    ok(model.max[0] >= 8000, 'a dosť miesta na odpoveď — s tesným limitom sa prvý ostrý pokus nedokončil', String(model.max[0]));
    ok(model.prompts[0].includes('- rukavice kvôli BOZP') && model.prompts[0].includes('Doladený český prompt s rukavicami'), 'drží sa toho, čo si kolega doladil v Obrázkoch — pripomienok aj hotového promptu');
    ok(/Pregenerovať podklady/.test(await fails(() => run({ planId: 'p1', channel: 'bazos_cz', block: 'body', rewrite: true })))
      && /Pregenerovať podklady/.test(await fails(() => run({ planId: 'p1', channel: 'bazos_cz', rewrite: true }))), 'text inzerátu ani celý Bazoš sa takto nanovo nepíše');
    // Pripomienka k hotovému promptu funguje ako pri každom inom texte.
    model.prompts = []; model.out = { blocks: [{ block: 'image_text', body: 'Photo of two metalworkers, headline "Zámečník Německo". Aspect ratio 4:3.' }] };
    const r2 = await run({ planId: 'p1', channel: 'bazos_cz', block: 'image_text', note: 'dvaja ľudia' });
    ok(r2.changed[0] === 'image_text' && live(sb, 'bazos_cz').filter(a => a.block === 'image_text').length === 1 && model.prompts[0].includes('110 až 160'),
      'a dá sa pripomienkovať — s tými istými pravidlami promptu');
  }

  console.log('\nText inzerátu na Bazoši — ostrý prípad z 28. 12.');
  {
    const bz = (block, body) => ({ ...asset(block, body), id: `s-${block}`, channel: 'bazos_sk' });
    const stare = 'Hľadáme 2 živnostníkov.\n- Nástup: 30. 11. 2026\n- Stavba: [XX]\n\nKontakt: Partner und Service s. r. o., +421 910 523 958, info@punds.eu';
    const sb = reset(PLAN({ contact: 'Partner und Service s. r. o., +421 910 523 958, info@punds.eu',
      _notes: [{ key: 'images/*', note: 'telefonne cisla mozeme dat obe +421 910 523 958 +421 910 523 858', at: '2026-12-28T12:54:00Z' }] }), [...ASSETS(), bz('body', stare)]);
    // Model vráti kľúč aj s kanálom — presne tak sa úprava predtým zahodila.
    model.out = { blocks: [{ block: 'bazos_sk / body', body: 'Hľadáme živnostníkov.\n- Nástup: 4. 1. 2027\n- Stavba: [XX]\n\nKontakt: DANUBRA s. r. o., +421 910 523 958, +421 910 523 858, info@danubra.eu' }] };
    const r = await run({ planId: 'p1', channel: 'bazos_sk', block: 'body', note: 'obe cisla a začiatok 4.1.2027', userId: 'u1' });
    const n = live(sb, 'bazos_sk').find(a => a.block === 'body');
    ok(JSON.stringify(r.changed) === JSON.stringify(['body']) && r.why === '', 'úprava sa zapísala, aj keď model vrátil kľúč s kanálom', JSON.stringify(r));
    ok(n.body.includes('4. 1. 2027') && n.body.includes('+421 910 523 858') && n.body.includes('DANUBRA s. r. o.') && !n.body.includes('[XX]') && !n.body.includes('punds'),
      'nový text má dátum, obe čísla, dnešný názov firmy a nedoplnené miesto je preč', n.body);
    ok(sb.db.danubra_plan_assets.find(a => a.id === 's-body').archived_at, 'starý text je v archíve');
    const p = model.prompts[0];
    ok(p.includes('NAŠA FIRMA A KONTAKT DNES: DANUBRA s. r. o., +421 910 523 958') && p.includes('- telefonne cisla mozeme dat obe +421 910 523 958 +421 910 523 858') && p.includes('--- BLOK body ·'),
      'model dostal dnešný kontakt firmy a vie, ktoré dve čísla sa myslia');

    // Keď model naozaj nič nezmení, povie prečo — a človek to uvidí.
    model.out = { blocks: [], reason: 'Neviem, ktoré druhé číslo myslíte.' };
    const r2 = await run({ planId: 'p1', channel: 'bazos_sk', block: 'body', note: 'pridaj to číslo' });
    ok(r2.changed.length === 0 && r2.why === 'Neviem, ktoré druhé číslo myslíte.', 'dôvod, prečo sa nič nezmenilo, ide na obrazovku', JSON.stringify(r2));
  }

  console.log('\nKeď to nejde, nič sa nezmení');
  {
    let sb = reset(); const pred = JSON.stringify(sb.db.danubra_plan_assets);
    model.status = 529;
    ok((await fails(() => run({ planId: 'p1', channel: 'images', block: 'p_1x1', note: 'kratšie' }))) !== null && JSON.stringify(sb.db.danubra_plan_assets) === pred
      && !sb.db.danubra_recruitment_plans[0].analysis._notes, 'chyba modelu: texty aj pripomienky ostali');
    sb = reset(); model.stop = 'max_tokens'; model.out = { blocks: [{ block: 'p_1x1', body: 'Polovičný te' }] };
    ok(/nedokončila/.test(await fails(() => run({ planId: 'p1', channel: 'images', block: 'p_1x1', note: 'kratšie' }))) && of(sb, 'p_1x1').body.includes('band saw'), 'nedokončená odpoveď sa nezapíše');
    sb = reset(); model.out = { blocks: [] };
    const r = await run({ planId: 'p1', channel: 'images', block: 'p_1x1', note: 'kratšie' });
    ok(r.changed.length === 0 && r.same === 1 && of(sb, 'p_1x1').id === 'a-p_1x1' && sb.db.danubra_recruitment_plans[0].analysis._notes.length === 1,
      'keď model nič nezmení, text ostáva — pripomienka sa aj tak zapamätá');
    sb = reset();
    ok(/čo sa má zmeniť/.test(await fails(() => run({ planId: 'p1', channel: 'images', block: 'p_1x1', note: ' a ' }))), 'prázdna pripomienka sa odmietne');
    ok(/Neznámy kanál/.test(await fails(() => run({ planId: 'p1', channel: 'nic', note: 'kratšie' }))), 'neznámy kanál sa odmietne');
    ok(/Neznámy text/.test(await fails(() => run({ planId: 'p1', channel: 'images', block: 'nic', note: 'kratšie' }))), 'neznámy text sa odmietne');
    ok(/prázdny/.test(await fails(() => run({ planId: 'p1', channel: 'images', block: 'p_9x16', note: 'kratšie' }))), 'prázdny text niet ako upraviť');
    ok(/nenašiel/.test(await fails(() => run({ planId: 'x', channel: 'images', note: 'kratšie' }))), 'neznámy nábor sa odmietne');
    ok(model.prompts.length === 0, 'a model sa pri tom vôbec nevolal');
    sb = reset(PLAN(), ASSETS().map(a => ({ ...a, approved_at: '2026-12-10T10:00:00Z' })));
    ok(/schválili sami/.test(await fails(() => run({ planId: 'p1', channel: 'images', note: 'kratšie' }))), 'kanál, kde je všetko schválené, povie, čo spraviť');
  }

  console.log('\nCelé pregenerovanie pripomienky pozná');
  {
    reset(PLAN({ _notes: [{ key: 'images/p_1x1', note: 'starší chlap, viac vidno halu', at: '2026-12-14T10:00:00Z' }, { key: 'images/*', note: 'žiadna prilba', at: '2026-12-14T11:00:00Z' }] }));
    model.out = { facts: {}, blocks: [] };
    try { await Brief.run('p1', { regen: true }); } catch (e) { /* odpoveď je prázdna — ide len o zadanie */ }
    const p = model.prompts[0] || '';
    ok(p.includes('PRIPOMIENKY KOLEGU K TEXTOM') && p.includes('starší chlap, viac vidno halu') && p.includes('žiadna prilba'), 'pripomienky idú aj do celého pregenerovania', p.slice(-600));
    ok(p.includes('pt_1x1_cz') && p.includes('canva_cz') && p.includes('110 až 160'), 'a zadanie pozná české bloky aj pravidlá podrobného promptu');
  }

  console.log(`\n${passed} prešlo, ${failed} padlo\n`);
  process.exit(failed ? 1 : 0);
})();
