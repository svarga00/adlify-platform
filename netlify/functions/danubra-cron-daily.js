// ============================================================================
// DANUBRA — denný cron (§7). Beží ~06:00 Europe/Bratislava.
// ============================================================================
// Robí:
//   - prechody stavov podľa dátumov (in_progress, ending_soon, completed)
//   - pripomienky platby (+2, +5 dní), alert (+7 dní)
//   - faktúry po splatnosti → overdue
//   - marketing_listings.renew_at do 7 dní → to_renew
//   - požiadavky bez odozvy > 24 h → alert
//   - ponuky po valid_until → expired
//   - záznamy z formulárov webov po lehote → anonymizované osobné údaje
//   - oslovené firmy bez odpovede po termíne → úloha „Pripomenúť sa firme X"
//   - v pondelok: overenie najdlhšie neoverených nových firiem na Google
//     Mapách (danubra-leads-refresh-background, 079) — len s OUTSCRAPER_API_KEY
//   - stav úhrad vystavených faktúr zo SuperFaktúry (092) — len s SF_API_KEY
//
// Idempotentné — opakované spustenie v ten istý deň nesmie duplikovať záznamy
// (upozornenia sa píšu s dennou značkou a pred zápisom sa kontrolujú).
//
// Ochrana: hlavička Authorization: Bearer ${CRON_SECRET}
// ============================================================================
const { createClient } = require('@supabase/supabase-js');
// Komu sa pripomenúť po e-maile oslovenia — pravidlá s testami (078).
const Outreach = require('../../app/lib/marketing/outreach.js');
// Týždenné overenie firiem (079): kedy a podpísaný kľúč pre funkciu na pozadí.
const Outscraper = require('../../app/lib/marketing/outscraper.js');
const Secret = require('../../app/lib/mail/secret.js');
// Stav úhrad zo SuperFaktúry (092) — tá istá služba ako tlačidlo „Synchronizovať".
const SfService = require('../../app/lib/billing/sf-service.js');

const supabase = createClient(
  process.env.SUPABASE_URL || 'https://eidkljfaeqvvegiponwl.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY
);

function todaySk() {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Bratislava', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const g = (t) => p.find(x => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
const addDays = (ymd, n) => {
  const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) =>
  Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);

function authorized(event) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  const h = event?.headers?.authorization || event?.headers?.Authorization || '';
  return h === `Bearer ${secret}`;
}

/** Zapíše systémový záznam, ak rovnaký dnes ešte nebol (idempotencia). */
async function noteOnce(entityType, entityId, key, body) {
  const today = todaySk();
  const tag = `[${key}:${today}]`;
  const { data: existing } = await supabase
    .from('danubra_activities')
    .select('id')
    .eq('entity_type', entityType).eq('entity_id', entityId)
    .ilike('body', `%${tag}%`).limit(1);
  if (existing && existing.length) return false;
  await supabase.from('danubra_activities').insert({
    entity_type: entityType, entity_id: entityId, type: 'system',
    body: `${body} ${tag}`,
  });
  return true;
}

/** Existuje tabuľka? Migrácie nemusia byť spustené všetky. */
async function tableExists(name) {
  const { error } = await supabase.from(name).select('id', { head: true, count: 'exact' }).limit(1);
  return !error;
}

/** Založí automatickú pripomienku, ak s rovnakým kľúčom ešte neexistuje. */
async function upsertAutoTask(t) {
  // Zámerne **bez** filtra na archived_at: úloha, ktorú človek archivoval,
  // sa nemá vrátiť ďalší deň znova (a source_key je jedinečný aj tak).
  const { data: existing } = await supabase
    .from('danubra_tasks').select('id, status').eq('source_key', t.source_key).maybeSingle();
  if (existing) return false;
  const { error } = await supabase.from('danubra_tasks').insert({
    ...t, level: 'auto', source: 'cron', status: 'open',
  });
  return !error;
}

exports.handler = async (event) => {
  if (!authorized(event)) {
    return { statusCode: 401, body: JSON.stringify({ error: 'Neautorizované' }) };
  }
  const today = todaySk();
  const s = { today, toInProgress: 0, toEndingSoon: 0, toCompleted: 0,
    paymentReminders: 0, overdue: 0, listings: 0, staleRequests: 0, expiredOffers: 0,
    autoTasks: 0, purgedRecordings: 0, errors: [] };

  try {
    // ── 1. Prechody stavov podľa dátumov ────────────────────────────────────
    const { data: orders } = await supabase
      .from('danubra_orders').select('*')
      .in('status', ['awaiting_payment', 'paid', 'owner_confirmed', 'in_progress', 'ending_soon']);

    for (const o of orders || []) {
      // pobyt začal
      if (['paid', 'owner_confirmed'].includes(o.status) && o.date_from <= today && o.date_to >= today) {
        await supabase.from('danubra_orders').update({ status: 'in_progress' }).eq('id', o.id);
        await noteOnce('order', o.id, 'in_progress', 'Pobyt začal — zákazka je medzi prebiehajúcimi');
        s.toInProgress++;
        o.status = 'in_progress';
      }
      // končí čoskoro (≤ 7 dní)
      if (o.status === 'in_progress' && daysBetween(today, o.date_to) <= 7 && o.date_to >= today) {
        await supabase.from('danubra_orders').update({ status: 'ending_soon' }).eq('id', o.id);
        await noteOnce('order', o.id, 'ending_soon',
          `Pobyt končí ${o.date_to} — ponúknuť predĺženie`);
        s.toEndingSoon++;
        o.status = 'ending_soon';
      }
      // ukončené
      if (['in_progress', 'ending_soon'].includes(o.status) && o.date_to < today) {
        await supabase.from('danubra_orders').update({ status: 'completed' }).eq('id', o.id);
        // uzavri otvorené segmenty ku dňu odchodu
        const { data: segs } = await supabase
          .from('danubra_order_service_periods').select('id, period_to').eq('order_id', o.id);
        for (const seg of (segs || [])) {
          if (seg.period_to == null) {
            await supabase.from('danubra_order_service_periods')
              .update({ period_to: o.date_to }).eq('id', seg.id);
          }
        }
        await noteOnce('order', o.id, 'completed', 'Pobyt ukončený — segmenty služby uzavreté');
        s.toCompleted++;
        continue;
      }
      // pripomienky platby: +2, +5, alert +7
      if (o.status === 'awaiting_payment' && o.accepted_at) {
        const since = String(o.accepted_at).slice(0, 10);
        const age = daysBetween(since, today);
        if ([2, 5].includes(age)) {
          if (await noteOnce('order', o.id, `payrem${age}`,
            `Pripomienka platby (${age}. deň) — poplatok stále neuhradený`)) s.paymentReminders++;
        } else if (age >= 7) {
          if (await noteOnce('order', o.id, 'payalert',
            `Poplatok neuhradený ${age} dní — rozhodnúť o zrušení`)) s.paymentReminders++;
        }
      }
    }

    // ── 2. Faktúry po splatnosti ────────────────────────────────────────────
    const { data: late } = await supabase
      .from('danubra_invoices').select('id, invoice_number, client_id, due_date, order_id')
      // Vystavené aj odoslané — odoslaná je pri faktúrach v2 najčastejší
      // stav a bez nej sa „po splatnosti" ukázalo, až keď niekto otvoril
      // obrazovku Faktúry (DanubraInvoice.becameOverdue robí to isté).
      .in('status', ['issued', 'sent']).lt('due_date', today);
    for (const inv of late || []) {
      await supabase.from('danubra_invoices').update({ status: 'overdue' }).eq('id', inv.id);
      if (inv.order_id) {
        await noteOnce('order', inv.order_id, 'overdue',
          `Faktúra ${inv.invoice_number} je po splatnosti (${inv.due_date})`);
      }
      s.overdue++;
    }

    // ── 3. Inzeráty na obnovenie (do 7 dní) ─────────────────────────────────
    const { data: listings } = await supabase
      .from('danubra_marketing_listings').select('id, platform, renew_at')
      .eq('status', 'active').lte('renew_at', addDays(today, 7))
      // Service role obchádza RLS — archivované riadky (migrácia 066) treba vynechať ručne.
      .is('archived_at', null);
    for (const l of listings || []) {
      await supabase.from('danubra_marketing_listings').update({ status: 'to_renew' }).eq('id', l.id);
      s.listings++;
    }

    // ── 4. Požiadavky bez odozvy > 24 h ─────────────────────────────────────
    const cutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { data: stale } = await supabase
      .from('danubra_order_requests').select('id, order_id, title, created_at')
      .eq('status', 'new').lt('created_at', cutoff);
    for (const r of stale || []) {
      if (await noteOnce('order', r.order_id, `req${r.id.slice(0, 8)}`,
        `Požiadavka „${r.title}" čaká viac ako 24 hodín`)) s.staleRequests++;
    }

    // ── 4b. Automatické pripomienky (úroveň 2) ──────────────────────────────
    // Generujú sa z dátumových polí naprieč modulmi. Idempotencia je zaistená
    // jedinečným source_key, takže opakované spustenie nič nezduplikuje.
    if (await tableExists('danubra_tasks')) {
      const horizon = addDays(today, 45);

      // A1 pracovníkov, ktoré končia
      const { data: docs } = await supabase
        .from('danubra_worker_documents')
        .select('id, worker_id, kind, valid_to')
        .eq('kind', 'a1').not('valid_to', 'is', null).lte('valid_to', horizon)
        .is('archived_at', null);
      for (const d of (docs || [])) {
        const { data: w } = await supabase
          .from('danubra_workers').select('full_name, status').eq('id', d.worker_id)
          .is('archived_at', null).maybeSingle();
        if (!w || !['ready', 'deployed'].includes(w.status)) continue;
        const expired = d.valid_to < today;
        await upsertAutoTask({
          source_key: `a1:${d.id}:${d.valid_to}`,
          source_field: 'danubra_worker_documents.valid_to',
          title: expired ? `A1 pre ${w.full_name} je neplatné` : `Požiadať o nové A1 pre ${w.full_name}`,
          description: `Platnosť ${expired ? 'skončila' : 'končí'} ${d.valid_to}. `
            + 'Sociálna poisťovňa vystavuje A1 až 45 dní.',
          entity_type: 'worker', entity_id: d.worker_id, entity_label: w.full_name,
          priority: 'high', due_date: expired ? today : addDays(d.valid_to, -45),
        });
      }

      // firemné compliance položky pred koncom platnosti
      const { data: comp } = await supabase
        .from('danubra_compliance').select('id, kind, valid_to, scope')
        .eq('scope', 'company').not('valid_to', 'is', null).lte('valid_to', horizon)
        .is('archived_at', null);
      const KIND_LABEL = {
        freistellung_48b: 'Freistellungsbescheinigung §48b', ust_idnr: 'USt-IdNr',
        soka_registration: 'Registrácia SOKA-BAU', handwerksrolle: 'Oznámenie §9 HwO',
        insurance: 'Betriebshaftpflicht',
      };
      for (const c of (comp || [])) {
        await upsertAutoTask({
          source_key: `compliance:${c.id}:${c.valid_to}`,
          source_field: 'danubra_compliance.valid_to',
          title: `Obnoviť ${KIND_LABEL[c.kind] || c.kind}`,
          description: `Platnosť končí ${c.valid_to}.`,
          entity_type: null, entity_id: null, entity_label: null,
          priority: 'high', due_date: addDays(c.valid_to, -30),
        });
      }

      // inzeráty na obnovenie
      const { data: lst } = await supabase
        .from('danubra_marketing_listings').select('id, platform, renew_at')
        .eq('status', 'to_renew').not('renew_at', 'is', null).is('archived_at', null);
      for (const l of (lst || [])) {
        await upsertAutoTask({
          source_key: `listing:${l.id}:${l.renew_at}`,
          source_field: 'danubra_marketing_listings.renew_at',
          title: `Obnoviť inzerát ${l.platform || ''}`.trim(),
          description: `Platnosť končí ${l.renew_at}.`,
          entity_type: null, entity_id: null, entity_label: null,
          priority: 'normal', due_date: l.renew_at,
        });
      }

      // kandidáti bez prvej reakcie
      if (await tableExists('danubra_candidates')) {
        const { data: cands } = await supabase
          .from('danubra_candidates').select('id, full_name, received_at')
          .eq('status', 'new').is('first_contact_at', null).is('archived_at', null);
        for (const c of (cands || [])) {
          await upsertAutoTask({
            source_key: `candidate:${c.id}`,
            source_field: 'danubra_candidates.first_contact_at',
            title: `Ozvať sa kandidátovi ${c.full_name}`,
            description: 'Cieľ je prvá reakcia do desiatich minút od prijatia.',
            entity_type: 'candidate', entity_id: c.id, entity_label: c.full_name,
            priority: 'high', due_date: today,
          });
        }
      }
    }

    // ── 5. Expirované ponuky ────────────────────────────────────────────────
    const { data: offers } = await supabase
      .from('danubra_offers').select('id').eq('status', 'sent').lt('valid_until', today)
      .is('archived_at', null);
    for (const o of offers || []) {
      await supabase.from('danubra_offers').update({ status: 'expired' }).eq('id', o.id);
      s.expiredOffers++;
    }

    // ── 6. Nábory, ktoré nestíhajú ──────────────────────────────────────────
    // Termín nástupu sa blíži a ľudí nie je dosť. Toto je moment, keď sa buď
    // pritlačí na nábor, alebo sa s odberateľom preloží začiatok — obe sa dajú
    // len vopred.
    if (await tableExists('danubra_recruitment_plans')) {
      const { data: plans } = await supabase
        .from('danubra_recruitment_plans')
        .select('id, title, headcount, deadline, start_date').eq('status', 'active')
        .is('archived_at', null);
      for (const p of plans || []) {
        const due = p.deadline || p.start_date;
        if (!due) continue;
        const left = daysBetween(today, due);
        if (left > 10 || left < -30) continue;
        const { data: mine } = await supabase
          .from('danubra_candidates').select('id, status').eq('plan_id', p.id)
          .is('archived_at', null);
        const have = (mine || []).filter(c => ['ready', 'placed'].includes(c.status)).length;
        if (have >= (p.headcount || 0)) continue;
        await upsertAutoTask({
          source_key: `plan:${p.id}:${due}`,
          source_field: 'danubra_recruitment_plans.deadline',
          title: `Nábor ${p.title} nestíha — chýba ${p.headcount - have} z ${p.headcount}`,
          description: left >= 0
            ? `Do termínu zostáva ${left} dní. Buď pridať kanál, alebo preložiť nástup s odberateľom.`
            : `Termín bol pred ${-left} dňami a ľudia stále nie sú.`,
          entity_type: null, entity_id: null, entity_label: null,
          priority: left <= 3 ? 'high' : 'normal', due_date: today,
        });
      }
    }

    // ── 7. Retencia nahrávok hovorov ────────────────────────────────────────
    // Sľúbili sme, že nahrávku po dohodnutej lehote zmažeme — musí sa to stať
    // samo, nie „keď si niekto spomenie". Prepis a zachytené dohody ostávajú,
    // maže sa zvuk, teda ten najcitlivejší kus.
    // Zámerne **bez** filtra na archived_at: lehota zo súhlasu platí aj pre
    // archivovanú nahrávku — zvuk sa po nej musí zmazať tak či tak (GDPR).
    if (await tableExists('danubra_call_recordings')) {
      const { data: expired } = await supabase
        .from('danubra_call_recordings').select('id, audio_path')
        .lte('delete_after', today).neq('status', 'deleted');
      for (const r of expired || []) {
        if (r.audio_path) {
          const { error } = await supabase.storage.from('danubra-calls').remove([r.audio_path]);
          if (error) { s.errors.push(`storage ${r.id}: ${error.message}`); continue; }
        }
        await supabase.from('danubra_call_recordings').update({
          status: 'deleted', audio_path: null, audio_url: null,
          deleted_at: new Date().toISOString(),
        }).eq('id', r.id);
        s.purgedRecordings++;
      }
    }
    // ── 7b. Oslovenie bez odpovede → úloha „Pripomenúť sa" (078) ────────
    // Keď nadíde termín pripomenutia a firma neodpísala (ani sa neodhlásila,
    // e-mail sa doručil), vznikne úloha pri firme. Kľúč `outreach:<id>:<krok>`
    // = jedna úloha na jeden e-mail; po odoslaní pripomenutia sa uzavrie sama.
    if (await tableExists('danubra_outreach')) {
      const { data: due } = await supabase.from('danubra_outreach')
        .select('id, lead_id, step, status, subject, sent_at, next_followup_at, replied_at, bounced_at, unsubscribed_at, archived_at')
        .eq('status', 'sent').is('replied_at', null).is('archived_at', null)
        .not('next_followup_at', 'is', null).lte('next_followup_at', new Date().toISOString()).limit(500);
      const leadIds = [...new Set((due || []).map(o => o.lead_id))];
      if (leadIds.length) {
        const [{ data: leads }, { data: all }, { data: cfgRows }] = await Promise.all([
          supabase.from('danubra_leads').select('id, name, city, status, archived_at').in('id', leadIds),
          // Všetky e-maily tých firiem — pripomína sa len podľa posledného.
          supabase.from('danubra_outreach').select('id, lead_id, step, status, sent_at, next_followup_at, replied_at, bounced_at, unsubscribed_at, archived_at')
            .in('lead_id', leadIds).is('archived_at', null),
          supabase.from('danubra_settings').select('marketing').limit(1),
        ]);
        const cfg = Outreach.settings(cfgRows && cfgRows[0] && cfgRows[0].marketing);
        for (const { outreach: o, lead } of Outreach.followupsDue(all || [], leads || [], new Date(), cfg)) {
          const step = Number(o.step) || 1;
          const kde = lead.city ? ` (${lead.city})` : '';
          const ok = await upsertAutoTask({
            source_key: `outreach:${o.id}:${step}`,
            source_field: 'danubra_outreach.next_followup_at',
            title: `Pripomenúť sa firme ${lead.name}${kde}`,
            description: `${step === 1 ? 'Prvý e-mail' : `${step}. e-mail`} „${o.subject || ''}" odišiel ${String(o.sent_at || '').slice(0, 10)} `
              + 'a firma zatiaľ neodpísala. V Marketingu pri firme kliknite „Pripomenúť sa" — krátka správa pôjde v tom istom vlákne. '
              + 'Ak firma nemá záujem, nastavte jej stav Nemá záujem.',
            entity_type: 'lead', entity_id: lead.id, entity_label: lead.name,
            priority: 'normal', due_date: today,
          });
          if (ok) s.outreachTasks = (s.outreachTasks || 0) + 1;
        }
      }
    }
    // ── 7c. Dopyt majiteľovi ubytovania bez odpovede 48 hodín (097, 099) ───
    // Len stav — pripomienku pošle človek z hľadania, nič neodchádza samo.
    if (await tableExists('danubra_accommodation_inquiries')) {
      const { error } = await supabase.from('danubra_accommodation_inquiries').update({ status: 'no_reply' })
        .eq('status', 'sent').lt('sent_at', new Date(Date.now() - 48 * 3600 * 1000).toISOString()).is('archived_at', null);
      if (error) console.error('dopyty ubytovanie:', error.message);
    }

    // ── 8. Lehota uchovania záznamov z formulárov webov (GDPR) ──────────
    // Záznam formulára z danubra.sk / danubra.eu drží kópiu osobných údajov,
    // odtlačok IP a prehliadač. Po lehote (90 dní, migrácia 073) ich
    // databáza anonymizuje — riadok ostáva kvôli štatistike, údaj sám je
    // v Kandidátoch / Dopytoch. Kým migrácia 073 nie je spustená, funkcia
    // chýba — zapíše sa to, ale cron nepadá.
    {
      const { data, error } = await supabase.rpc('danubra_web_submissions_anonymize', {});
      if (error) {
        if (error.code === 'PGRST202' || /does not exist|Could not find the function/i.test(error.message || '')) {
          s.webLogAnonymized = 'chýba migrácia 073';
        } else s.errors.push(`web log: ${error.message}`);
      } else s.webLogAnonymized = data || 0;
    }

    // ── 9. Aktuálnosť nových firiem (raz týždenne) ──────────────────────
    // V pondelok sa spustí funkcia na pozadí, ktorá overí najdlhšie
    // neoverené firmy na Google Mapách (funguje / zatvorená, telefón, web,
    // hodnotenie), či web odpovedá a či má e-mail poštový server. Cron
    // smie bežať len pár sekúnd, preto ju len spustí s podpísaným kľúčom.
    if (process.env.OUTSCRAPER_API_KEY && Outscraper.isRefreshDay(today)
        && Outscraper.weeklyLimit(process.env.OUTSCRAPER_REFRESH_WEEKLY) > 0) {
      const site = process.env.URL || 'https://adlify-app.netlify.app';
      try {
        await fetch(`${site}/.netlify/functions/danubra-leads-refresh-background`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-danubra-cron': Secret.cronToken(new Date(), undefined, 'leads-refresh') },
          body: '{}',
        });
        s.leadsRefresh = 'spustené';
      } catch (e) { s.errors.push(`leads refresh: ${e.message}`); }
    }

    // ── 10. SuperFaktúra: stav úhrad (092, 093) ─────────────────────────
    // Len keď sú kľúče nastavené a nastavenie to nevyplo. Nič sa neprepisuje
    // naslepo: „zaplatená" len pri úplnej úhrade v SuperFaktúre a len keď
    // platbu ešte nespárovala Banka; ostatné rozdiely idú do histórie faktúry.
    // Účet má limit 1000 požiadaviek denne (093): synchronizácia beží len raz
    // za deň (cron_sync_at v danubra_sf_usage), číta zoznam po 100 dokladoch,
    // preskočí faktúry synchronizované za posledných 20 h a skončí, keď sa
    // minie jej denný rozpočet (SF_SYNC_BUDGET).
    if (process.env.SF_EMAIL && process.env.SF_API_KEY) {
      try {
        const { data: cfg } = await supabase.from('danubra_settings').select('superfaktura').limit(1);
        const sfCfg = ((cfg || [])[0] || {}).superfaktura || {};
        if (sfCfg.sync_daily === false) s.sfSync = 'vypnuté v nastaveniach';
        else {
          const svc = SfService.createService({ supabase, env: process.env });
          const claim = await svc.claimDailySync();
          if (!claim.ok) {
            s.sfSync = claim.reason === 'done' ? 'dnes už prebehla'
              : claim.reason === 'missing' ? 'chýba migrácia 093 — synchronizácia sa nespustila' : 'počítadlo nedostupné — synchronizácia sa nespustila';
          } else {
            const r = await svc.syncAll({});
            const b = r.body || {};
            s.sfSync = { checked: b.checked, paid: b.paid, partial: b.partial, mismatch: b.mismatch, env: b.environment,
              requests: b.requests, skipped_recent: b.skipped_recent, pending: b.pending, budget_stopped: b.budget_stopped || undefined,
              used_today: b.usage && b.usage.used };
            if (b.error) s.errors.push(`superfaktura: ${b.error}`);
            for (const e of (b.errors || []).slice(0, 5)) s.errors.push(`superfaktura: ${e}`);
          }
        }
      } catch (e) { s.errors.push(`superfaktura: ${e.message}`); }
    }

    // ── Úlohy z pravidiel ───────────────────────────────────────────────
    // v1 mala tieto pravidlá zadrôtované priamo tu. Teraz sú to riadky
    // v danubra_task_rules a dajú sa pridať bez zásahu do kódu.
    // Motor si sám ustráži, aby to isté pravidlo nad tým istým záznamom
    // nevyrobilo úlohu druhýkrát.
    {
      const { data, error } = await supabase.rpc('danubra_run_task_rules', {});
      if (error) s.errors.push(`task rules: ${error.message}`);
      else s.tasksFromRules = data || 0;
    }

    // ── Opakované náklady ───────────────────────────────────────────────
    // Mesačné ubytovanie sa nezadáva dvanásťkrát ručne. Funkcia je
    // idempotentná — čo už existuje, nevznikne druhýkrát.
    {
      const { data, error } = await supabase.rpc('danubra_generate_recurring_costs', {});
      if (error) s.errors.push(`recurring costs: ${error.message}`);
      else s.recurringCosts = data || 0;
    }
  } catch (err) {
    s.fatal = err.message;
    console.error('[danubra-daily]', err);
  }

  console.log('[danubra-cron-daily]', JSON.stringify(s));
  return { statusCode: 200, body: JSON.stringify(s) };
};

// 04:00 UTC ≈ 06:00 SK v lete, 05:00 v zime — pred začiatkom pracovného dňa
exports.config = { schedule: '0 4 * * *' };
