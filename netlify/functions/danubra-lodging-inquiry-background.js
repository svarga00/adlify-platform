// ============================================================================
// DANUBRA — dopyty majiteľom ubytovaní: odoslanie zo schránky (na pozadí)
// ============================================================================
// Človek v appke označí ubytovania, v náhľade si prečíta a upraví nemecký
// dopyt a potvrdí odoslanie. Appka pre každého príjemcu založí riadok
// `danubra_accommodation_inquiries` (stav draft, s hotovým predmetom
// a textom) a zavolá túto funkciu s { inquiry_ids, mailbox_id }. Tá:
//
//   1. overí, kto volá (člen s právom na Ubytovania alebo Zákazky) a či smie
//      do schránky,
//   2. každý čakajúci dopyt pošle na e-mail z výsledku hľadania — nie na
//      adresu z požiadavky, aby sa cez funkciu nedalo písať hocikomu,
//   3. zapíše stav sent, Message-ID a riadok v Správach; chybu SMTP zapíše
//      k dopytu a pokračuje ďalším.
//
// Nič sa neposiela samo — funkcia posiela len to, čo človek potvrdil.
// Najviac 25 e-mailov na jedno volanie, jeden za 2 sekundy. Odchádza tou
// istou cestou ako Správy (app/lib/mail/server.js → sendAndStore): SMTP
// schránky, kópia v Odoslaných, odpoveď príde do schránky.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, MAIL_SECRET
// ============================================================================
const { createClient } = require('@supabase/supabase-js');
const INQ = require('../../app/lib/lodging/inquiry.js');
const M = require('../../app/lib/mail/mail.js');

const supabase = createClient(
  process.env.SUPABASE_URL || 'https://eidkljfaeqvvegiponwl.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY
);
const srv = require('../../app/lib/mail/server.js')(supabase);
const guard = require('../../app/lib/server-guard.js')(supabase);

const T = 'danubra_accommodation_inquiries';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const pauza = (ms) => new Promise(r => setTimeout(r, ms));
const fail = (id, error) => supabase.from(T).update({ error: String(error).slice(0, 300) }).eq('id', id);

exports.handler = async (event) => {
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch { return; }
  const ids = [...new Set((Array.isArray(body.inquiry_ids) ? body.inquiry_ids : []).filter(x => typeof x === 'string'))].slice(0, INQ.MAX_BATCH);
  if (!ids.length || !body.mailbox_id) return;

  const g = await guard.check(event, { key: ['accommodations', 'subcontracts'] });
  if (!g.ok) return;

  const { data: rows } = await supabase.from(T).select('*').in('id', ids).is('archived_at', null);
  const todo = (rows || []).filter(i => i.status === 'draft' && i.channel === 'email' && !i.sent_at);
  if (!todo.length) return;

  const mb = await srv.mailbox(body.mailbox_id);
  if (!mb || !mb.active || !await srv.canUse(g.user.id, mb.id)) {
    for (const i of todo) await fail(i.id, 'Do tejto schránky nemáte prístup.');
    return;
  }
  const { data: results } = await supabase.from('danubra_accommodation_results').select('id,title,email,contact_name')
    .in('id', todo.map(i => i.result_id)).is('archived_at', null);
  const byId = new Map((results || []).map(r => [r.id, r]));
  const { data: cfg } = await supabase.from('danubra_settings').select('supplier').order('created_at').limit(1);
  const address = mb.signature_card && mb.signature_card.enabled ? M.addressLine(cfg && cfg[0] && cfg[0].supplier) : '';
  const assets = `${process.env.URL || 'https://adlify-app.netlify.app'}/web/public`;

  let first = true;
  for (const i of todo) {
    const r = byId.get(i.result_id);
    const to = r && INQ.emailOk(r.email) ? String(r.email).trim().toLowerCase() : '';
    const subject = String(i.subject || '').replace(/\s+/g, ' ').trim();
    const text = String(i.body || '').trim();
    if (!to) { await fail(i.id, 'Ubytovanie nemá platný e-mail.'); continue; }
    if (!subject || text.length < 20) { await fail(i.id, 'Dopyt nemá predmet alebo text.'); continue; }
    if (INQ.leftovers(`${subject} ${text}`).length) { await fail(i.id, 'V texte ostali nevyplnené premenné.'); continue; }
    if (!first) await pauza(2000);
    first = false;
    // Pripomienka ide v tom istom vlákne ako pôvodný dopyt.
    let inReplyTo = null;
    if (i.reminder_of) {
      const { data: prev } = await supabase.from(T).select('message_id').eq('id', i.reminder_of).maybeSingle();
      inReplyTo = (prev && prev.message_id) || null;
    }
    try {
      const sent = await srv.sendAndStore(mb, {
        user: g.user, to: [{ address: to, name: (r.contact_name || r.title || '').slice(0, 120) }], subject, text,
        html: M.bodyHtml(text, mb, assets, address), inReplyTo, references: inReplyTo, links: {},
      });
      await supabase.from(T).update({ status: 'sent', sent_at: sent.sentAt, sent_by: g.user.id, to_email: to, mailbox_id: mb.id,
        message_id: sent.messageId, mail_message_id: sent.id, error: null }).eq('id', i.id);
    } catch (e) {
      await fail(i.id, srv.smtpError(e));
    }
  }
};
