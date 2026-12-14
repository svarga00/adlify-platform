// ============================================================================
// DANUBRA — príprava podkladov k náboru (danubra-analyze-brief → run)
// Spustenie:  node app/tests/analyze-brief.test.js
// ============================================================================
// Bez siete: Supabase je v pamäti, model je podvrhnutý (global.fetch). Stráži
// sa to, kvôli čomu sa podklady nedali pregenerovať „na čisto":
//   * značka [XX] patrí len k povinným údajom (sadzba, nástup, trvanie,
//     pozícia, miesto); čo sa nevie a povinné nie je, sa z textov vynechá,
//   * keď sú povinné údaje známe, v textoch neostane ani jedna značka,
//   * keď povinný údaj chýba, značky ostanú — aby bolo vidno, čo doplniť,
//   * poznámka „(v zadaní nie je)" nie je údaj a do zhrnutia sa nezapíše,
//   * odpovede kolegu na otázky a denný rozpočet idú modelu,
//   * otázky sa prepíšu aj na prázdny zoznam a nepýtajú sa na zodpovedané.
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
const { run } = require(path.join(ROOT, 'netlify', 'functions', 'danubra-analyze-brief.js'));

const model = { out: null, prompts: [] };
global.fetch = async (url, o) => {
  model.prompts.push(JSON.parse(o.body).messages.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n'));
  return { ok: true, status: 200, json: async () => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'report', input: model.out }] }) };
};
// Názov nástroja z funkcie — podvrhnutá odpoveď sa naň odvolá menom, ktoré funkcia čaká.
const toolName = () => { const m = model.prompts[0] && model.prompts[0].match(/ODPOVEDZ CEZ NÁSTROJ (\S+)\./); return m ? m[1] : 'report'; };

const BLOKY = (extra = {}) => [
  { channel: 'web', block: 'title', body: 'Elektrikár Nemecko, Ulm' },
  { channel: 'web', block: 'about', body: 'Stavba: [XX]\nČo už stojí a čo je na rade: [XX]\n\nNáplň práce: bytové inštalácie.' },
  { channel: 'web', block: 'faq', body: 'Na akej stavbe sa bude pracovať? Stavba a rozsah diela: [XX]. Upresníme pri telefonáte.' },
  { channel: 'bazos_sk', block: 'body', body: `- Miesto: Ulm\n- Stavba a rozsah diela: [XX]\n- Sadzba: ${extra.rate || '26 €/h'}` },
  { channel: 'ads_sk', block: 'setup', body: 'Jazyk: slovenčina. Denný rozpočet: [XX] Formáty: 1:1, 4:5.' },
  { channel: 'fb_sk', block: 'short', body: 'Hľadáme elektrikára do Ulmu.' },
];
const PLAN = (over = {}) => ({ id: 'p1', title: 'Nábor Ulm', brief: 'Domové inštalácie, treba nemčinára, auto a základné náradie', headcount: 1, city: 'Ulm',
  offer_rate: 26, start_date: '2027-01-04', trade_key: 'elektrikar', channels: [], analysis: {}, archived_at: null, ...over });
function reset(plan, assets = []) {
  holder.sb = F.create({
    danubra_recruitment_plans: [plan], danubra_settings: [{ id: 's', supplier: { name: 'DANUBRA s. r. o.', phone: '+421 910 523 958', email: 'info@danubra.eu' }, marketing: { monthly_budget: 300 } }],
    danubra_trades: [{ key: 'elektrikar', name_sk: 'Elektrikár', active: true }], danubra_plan_assets: assets, danubra_screening_questions: [],
  }, {});
  model.prompts = [];
  return holder.sb;
}
const facts = (o = {}) => ({ position: 'Elektrikár, bytové inštalácie', place: 'Ulm, Nemecko', form: 'Živnosť (SZČO), zmluva o dielo', rate: '26 €/h', start: '2027-01-04',
  duration: 'dlhodobá', contact: 'DANUBRA s. r. o., +421 910 523 958', ...o });
const live = (sb) => sb.db.danubra_plan_assets.filter(a => !a.archived_at);
const gaps = (sb) => live(sb).reduce((n, a) => n + (String(a.body).match(/\[XX\]/g) || []).length, 0);

(async () => {
  // Prvé volanie len zistí meno nástroja, ktoré funkcia používa.
  reset(PLAN()); model.out = { facts: facts(), blocks: BLOKY() };
  try { await run('p1'); } catch (e) { /* meno nástroja nesedelo — zistí sa z promptu */ }
  const NAME = toolName();
  const realFetch = global.fetch;
  global.fetch = async (url, o) => { const r = await realFetch(url, o); const j = await r.json(); j.content[0].name = NAME; return { ...r, json: async () => j }; };

  console.log('Povinné údaje sú známe → texty bez značiek');
  {
    const sb = reset(PLAN());
    model.out = { facts: facts({ project: '(stavba, jej stav a rozsah diela v zadaní nie sú)', condition: 'Nemčina, auto. Čas začiatku práce: [XX].' }), blocks: BLOKY(),
      ask: ['Aká je to stavba?', 'V koľkej hodine sa začína práca?'] };
    const r = await run('p1');
    ok(gaps(sb) === 0, 'v textoch neostala ani jedna značka', live(sb).map(a => a.body).join(' | '));
    const by = Object.fromEntries(live(sb).map(a => [`${a.channel}/${a.block}`, a.body]));
    ok(by['web/about'] === 'Náplň práce: bytové inštalácie.' && by['web/faq'] === 'Na akej stavbe sa bude pracovať? Upresníme pri telefonáte.'
      && by['bazos_sk/body'] === '- Miesto: Ulm\n- Sadzba: 26 €/h' && by['ads_sk/setup'] === 'Jazyk: slovenčina. Formáty: 1:1, 4:5.',
      'vynechal sa len neznámy údaj, ostatné texty ostali', JSON.stringify(by));
    const a = sb.db.danubra_recruitment_plans[0].analysis;
    ok(!a.project && !a.condition, 'poznámka ani nepovinný údaj so značkou sa do zhrnutia nezapíše', JSON.stringify([a.project, a.condition]));
    ok(JSON.stringify(a._ask) === JSON.stringify(['Aká je to stavba?', 'V koľkej hodine sa začína práca?']) && r.dropped === 5 && r.ask === 2, 'otázky sú uložené, vynechané miesta spočítané', JSON.stringify([a._ask, r.dropped]));
  }

  console.log('\nPovinný údaj chýba → značky ostanú, aby ich bolo vidno');
  {
    const sb = reset(PLAN({ offer_rate: null }));
    model.out = { facts: facts({ rate: '[XX] €/h' }), blocks: BLOKY({ rate: '[XX] €/h' }) };
    await run('p1');
    ok(gaps(sb) >= 5 && live(sb).some(a => a.body.includes('Sadzba: [XX] €/h')), 'bez sadzby texty značky majú — inzerát bez sadzby sa nesmie tváriť hotový');
    ok(sb.db.danubra_recruitment_plans[0].analysis.rate === '[XX] €/h', 'povinný údaj so značkou ostáva v zhrnutí viditeľný');
  }

  console.log('\nČo ide modelu');
  {
    reset(PLAN({ analysis: { ...facts(), project: '(v zadaní nie je)', _human: { rate: true },
      _answers: { 'Aká je to stavba?': 'Bytový dom, 24 bytov, novostavba', 'Kedy sa začína?': ' ' } } }));
    model.out = { facts: facts(), blocks: BLOKY() };
    await run('p1', { regen: true });
    const p = model.prompts[0];
    ok(/Značku \[XX\] píš LEN za tieto údaje/.test(p) && /VŠETKO OSTATNÉ, čo nevieš, VYNECHAJ/.test(p) && /skopírovať a zverejniť bez úprav/.test(p), 'pravidlo: značka len pri povinných údajoch, ostatné vynechať');
    ok(/ODPOVEDE KOLEGU NA OTÁZKY[\s\S]*Aká je to stavba\? — Bytový dom, 24 bytov, novostavba/.test(p) && !/Kedy sa začína\? —/.test(p), 'odpovede kolegu idú modelu, prázdne nie');
    ok(/Denný rozpočet platenej reklamy: 10 €/.test(p), 'denný rozpočet z Nastavení (300 € mesačne → 10 € denne)');
    ok(!/Projekt: \(v zadaní nie je\)/.test(p) && /Sadzba pre živnostníka: 26 €\/h \(potvrdil človek\)/.test(p), 'stará poznámka sa modelu neposiela ako údaj; potvrdené údaje áno');
    reset(PLAN({ budget: 420 })); model.out = { facts: facts(), blocks: BLOKY() };
    await run('p1');
    ok(/Denný rozpočet platenej reklamy: 30 €/.test(model.prompts[0]), 'rozpočet náboru má prednosť (420 € na 14 dní → 30 € denne)');
  }

  console.log('\nPregenerovanie');
  {
    const old = [{ id: 'a1', plan_id: 'p1', channel: 'web', block: 'about', body: 'Stavba: [XX]', source: 'ai', approved_at: null, archived_at: null },
      { id: 'a2', plan_id: 'p1', channel: 'fb_sk', block: 'short', body: 'Môj vlastný text', source: 'human', approved_at: '2026-12-01', archived_at: null }];
    const sb = reset(PLAN({ analysis: { ...facts(), project: '(stavba v zadaní nie je)', _ask: ['Stará otázka?', 'Aká je to stavba?'], _answers: { 'Aká je to stavba?': 'Bytový dom' } } }), old);
    model.out = { facts: facts({ project: 'Bytový dom, novostavba' }), blocks: BLOKY(), ask: ['Aká je to stavba?'] };
    await run('p1', { regen: true });
    const a = sb.db.danubra_recruitment_plans[0].analysis;
    ok(a.project === 'Bytový dom, novostavba' && a._predtym && a._predtym.project === '(stavba v zadaní nie je)', 'stará poznámka sa nahradí údajom a odloží sa, nič sa nestratí');
    ok(JSON.stringify(a._ask) === '[]', 'otázky sa prepíšu — zodpovedaná sa už nepýta, stará nevisí', JSON.stringify(a._ask));
    ok(live(sb).find(x => x.block === 'short').body === 'Môj vlastný text' && sb.db.danubra_plan_assets.find(x => x.id === 'a1').archived_at, 'čo napísal človek, ostáva; návrh appky sa nahradí');
    ok(gaps(sb) === 0, 'po pregenerovaní bez značiek');
  }

  console.log('\nKam v Česku inzerovať');
  {
    reset(PLAN()); model.out = { facts: facts(), blocks: BLOKY() };
    await run('p1');
    const p = model.prompts[0];
    ok(p.includes('KAM V ČESKU INZEROVAŤ') && p.includes('1. Karlovarský kraj — Karlovy Vary, PSČ 360 01') && p.includes('Pre Slovensko (bazos_sk) ostáva lokalita Zahraničie'),
      'model dostane kraje podľa mesta náboru (Ulm) a vie, že Slovensko ostáva Zahraničie', (p.match(/KAM V ČESKU[\s\S]{0,500}/) || [''])[0]);

    // Súradnice zákazky majú prednosť pred mestom v nábore — stavba pri Drážďanoch.
    const sb = reset(PLAN({ subcontract_id: 'z1', city: 'Ulm' }));
    sb.db.danubra_subcontracts = [{ id: 'z1', lat: 51.05, lng: 13.74, site_city: 'Dresden' }];
    model.out = { facts: facts(), blocks: BLOKY() };
    await run('p1');
    ok(/Začať: \n1\. Ústecký kraj/.test(model.prompts[0]), 'pri zákazke so súradnicami sa berie miesto stavby', (model.prompts[0].match(/KAM V ČESKU[\s\S]{0,400}/) || [''])[0]);
    ok(!('_site' in sb.db.danubra_recruitment_plans[0]), 'pomocný údaj o mieste sa do náboru nezapíše');
  }

  console.log(`\n${passed} prešlo, ${failed} padlo`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`  ✗ test spadol: ${e.stack}`); console.log('\n0 prešlo, 1 padlo'); process.exit(1); });
