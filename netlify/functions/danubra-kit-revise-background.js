// ============================================================================
// DANUBRA — úprava textov náboru podľa pripomienky (na pozadí)
// ============================================================================
//   POST { planId, channel, block?, note, text?, rewrite?, job }
//
//   block   kľúč jedného textu; bez neho sa upravujú všetky texty kanála,
//           ktoré napísala appka (čo človek napísal alebo schválil, ostane)
//   text    text z obrazovky, keď ho človek upravil a ešte neuložil
//   rewrite napísať nanovo podľa pravidiel a doplniť prázdne miesta:
//           celý kanál Obrázky a prompty, alebo jeden prompt na obrázok
//           v ktoromkoľvek kanáli (Bazoš); pripomienka je nepovinná
//   job     značka z prehliadača — podľa nej appka spozná svoj výsledok
//
// Jeden text je hotový za pár sekúnd, celý kanál (jedenásť promptov) aj za
// minútu. Bežná funkcia by skončila skôr, preto beží na pozadí: Netlify
// hneď odpovie 202 a výsledok sa zapíše do náboru (`analysis._revise`).
// Appka sa každé dve sekundy pozrie, či je hotovo (`Kit.runRevise`).
//
// Čo sa zapíše:
//   * nový text ako návrh od appky (source 'ai', neschválený). Stará verzia
//     sa nemaže — odloží sa do archívu;
//   * pripomienka do `analysis._notes` (len sa pridáva), aby ju dostalo aj
//     ďalšie celé pregenerovanie.
//
// Pravidlá — čo sa upravuje, čo sa modelu povie a čo z odpovede smie do
// databázy — sú v app/lib/recruiting/revise.js. Nič sa nezverejňuje ani
// neposiela; text si človek prečíta a skopíruje sám.
//
// Env: ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
//      CLAUDE_MODEL_TEXT (voliteľné, predvolene claude-sonnet-5-5)
// ============================================================================
const { createClient } = require('@supabase/supabase-js');
const AI = require('../../app/lib/ai.js');
const K = require('../../app/lib/recruiting/kit.js');
const R = require('../../app/lib/recruiting/revise.js');

const supabase = createClient(
  process.env.SUPABASE_URL || 'https://eidkljfaeqvvegiponwl.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY
);
const guard = require('../../app/lib/server-guard.js')(supabase);
const MODEL = process.env.CLAUDE_MODEL_TEXT || 'claude-sonnet-5-5';

/** Stav behu do náboru — appka podľa `id` spozná svoj výsledok. */
async function setJob(planId, job) {
  const { data } = await supabase.from('danubra_recruitment_plans')
    .select('analysis').eq('id', planId).maybeSingle();
  const analysis = { ...((data && data.analysis) || {}), _revise: job };
  await supabase.from('danubra_recruitment_plans').update({ analysis }).eq('id', planId);
}

async function ask(prompt, list) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('Chýba kľúč k modelu — pripomienky teraz nefungujú.');
  const maxTokens = R.maxTokens(list);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(AI.body({ model: MODEL, tool: R.TOOL, prompt, maxTokens })),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(AI.errorText(data, res.status, 'Úprava textu'));
  if (data.stop_reason === 'max_tokens') throw new Error(list.length > 1
    ? 'Odpoveď bola príliš dlhá a nedokončila sa. Nič som nezmenil — skúste to po jednom texte.'
    : 'Odpoveď sa nedokončila. Nič som nezmenil — skúste to ešte raz.');
  if (data.stop_reason === 'refusal') throw new Error('Model úpravu odmietol. Nič som nezmenil.');
  const out = AI.pickTool(data, R.TOOL.name);
  if (!out) throw new Error('Model nevrátil upravené texty. Nič som nezmenil.');
  return out;
}

/**
 * Upraví texty podľa pripomienky a zapíše ich.
 * @returns {Promise<{ changed: string[], same: number, skipped: number }>}
 */
async function run({ planId, channel, block = null, note, text = null, rewrite = false, userId = null }) {
  const pripomienka = R.noteText(note);
  const nanovo = !!rewrite;
  if (!planId) throw new Error('Chýba nábor.');
  if (!K.channel(channel)) throw new Error('Neznámy kanál.');
  if (block && !K.blockDef(channel, block)) throw new Error('Neznámy text.');
  if (nanovo && !R.canRewrite(channel, block)) throw new Error('Toto sa nanovo píše len cez „Pregenerovať podklady".');
  if (!nanovo && pripomienka.length < 3) throw new Error('Napíšte, čo sa má zmeniť.');

  const { data: plan, error: ep } = await supabase
    .from('danubra_recruitment_plans').select('*').eq('id', planId).maybeSingle();
  if (ep) throw new Error(ep.message);
  if (!plan) throw new Error('Nábor sa nenašiel.');

  const { data: rows, error: er } = await supabase.from('danubra_plan_assets')
    .select('*').eq('plan_id', planId).eq('channel', channel).is('archived_at', null).limit(200);
  if (er) throw new Error(er.message);

  const t = R.targets({ rows: rows || [], channel, block, fill: nanovo,
    text: typeof text === 'string' ? text.slice(0, R.MAX_BODY) : null });
  if (!t.list.length) {
    throw new Error(t.skipped.length
      ? 'Všetky texty v kanáli ste napísali alebo schválili sami — tie appka bez Vás neprepisuje. Napíšte pripomienku ku konkrétnemu textu.'
      : 'Nie je čo upraviť — text je prázdny. Najprv pripravte podklady.');
  }

  const earlier = R.notesFor(plan.analysis, channel, block).map(n => n.note).slice(-8);
  // Prompt na obrázok mimo kanála Obrázky (Bazoš) sa má držať toho, čo si
  // kolega v Obrázkoch už doladil — štýlu z pripomienok aj hotovej scény.
  let style = [], reference = null;
  if (channel !== 'images' && t.list.some(x => x.kind === 'prompt')) {
    style = R.styleNotes(plan.analysis, channel, block).slice(-8);
    const { data: obrazky } = await supabase.from('danubra_plan_assets')
      .select('*').eq('plan_id', planId).eq('channel', 'images').is('archived_at', null).limit(200);
    reference = R.reference(obrazky || [], t.list.find(x => x.kind === 'prompt'));
  }
  // Firma sa premenovala a staršie texty nesú starý názov a e-mail — úprava
  // má vždy písať dnešný kontakt z Nastavení.
  const { data: cfg } = await supabase.from('danubra_settings').select('supplier').limit(1).maybeSingle();
  // Čo kolega napísal pri iných textoch (napr. ktoré dve čísla), len na pochopenie.
  const context = style.length ? [] : R.contextNotes(plan.analysis, channel, block).slice(-6);
  const out = await ask(R.instructions({ plan, channel, list: t.list, note: pripomienka, earlier, rewrite: nanovo, style, reference,
    supplier: (cfg && cfg.supplier) || null, context }), t.list);
  const nove = R.clean(out, t.list);
  const why = nove.length ? '' : R.reasonOf(out);

  const changed = [];
  for (const n of nove) {
    const target = t.list.find(x => x.key === n.block);
    const old = target && target.row;
    // Na jedno miesto smie byť len jeden živý text — najprv starý do archívu.
    if (old) {
      const { error } = await supabase.from('danubra_plan_assets')
        .update({ archived_at: new Date().toISOString() }).eq('id', old.id);
      if (error) throw new Error(error.message);
    }
    const { error: ei } = await supabase.from('danubra_plan_assets').insert({
      plan_id: planId, channel, block: n.block, title: target.title, body: n.body,
      source: 'ai', approved_at: null, created_by: userId,
    });
    if (ei) {
      // Nový sa nezapísal — starý sa vráti, nábor neostane bez textu.
      if (old) await supabase.from('danubra_plan_assets').update({ archived_at: null }).eq('id', old.id);
      throw new Error(ei.message);
    }
    changed.push(n.block);
  }

  // Pripomienka sa zapamätá aj vtedy, keď model nič nezmenil — kolega ju
  // povedal a ďalšie pregenerovanie ju má poznať.
  if (!pripomienka) return { changed, same: t.list.length - changed.length, skipped: t.skipped.length, why };
  const { data: fresh } = await supabase.from('danubra_recruitment_plans')
    .select('analysis').eq('id', planId).maybeSingle();
  const analysis = R.addNote((fresh && fresh.analysis) || plan.analysis || {},
    { channel, block, note: pripomienka, by: userId });
  await supabase.from('danubra_recruitment_plans').update({ analysis }).eq('id', planId);

  return { changed, same: t.list.length - changed.length, skipped: t.skipped.length, why };
}

exports.handler = async (event) => {
  let b = {};
  try { b = JSON.parse(event.body || '{}'); } catch { return; }
  if (!b.planId || !b.job) return;
  // Platený model + zápis do náboru — len člen s prístupom k náboru.
  const g = await guard.check(event, { key: ['hiring', 'ads', 'contracts'] });
  if (!g.ok) return;

  const started_at = new Date().toISOString();
  const kde = { channel: b.channel, block: b.block || null };
  await setJob(b.planId, { id: b.job, status: 'running', started_at, ...kde });
  try {
    const out = await run({ planId: b.planId, channel: b.channel, block: b.block || null,
      note: b.note, text: b.text, rewrite: !!b.rewrite, userId: g.user && g.user.id });
    await setJob(b.planId, { id: b.job, status: 'done', started_at, finished_at: new Date().toISOString(), ...kde, ...out });
  } catch (e) {
    await setJob(b.planId, { id: b.job, status: 'error', started_at, finished_at: new Date().toISOString(),
      ...kde, error: String((e && e.message) || e).slice(0, 400) });
  }
};

exports.run = run;
