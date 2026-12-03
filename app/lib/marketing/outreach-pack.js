// ============================================================================
// DANUBRA — e-mail oslovenia a prezentácia na serveri (len Node)
// ============================================================================
// Jedno miesto, kde sa z firmy, hľadania, Nastavení a schránky poskladá to,
// čo firma dostane — rovnako pri odoslaní (danubra-outreach-send) aj pri
// náhľade a stiahnutí prezentácie (danubra-outreach-preview). Keby to bolo
// v každej funkcii zvlášť, náhľad by časom ukazoval niečo iné, než odíde.
//
//   context      firma + hľadanie, z ktorého prišla + Nastavenia
//   contactOf    kto firmu oslovuje (vizitka schránky, inak člen appky)
//   presentation PDF prispôsobené remeslu a regiónu
//   email        celé HTML + text v dizajne DANUBRA (s odhlásením)
//
// Testy: node app/tests/outreach-layout.test.js
// ============================================================================
const M = require('../mail/mail.js');
const O = require('./outreach.js');
const Pitch = require('./pitch.js');
const E = require('./outreach-email.js');
const R = require('./presentation.js');

/** Firma, hľadanie a Nastavenia. Chýbajúce hľadanie (staršia firma) nevadí. */
async function context(supabase, lead) {
  const [cfgQ, sQ] = await Promise.all([
    supabase.from('danubra_settings').select('supplier,marketing').order('created_at').limit(1),
    lead && lead.seed_search_id
      ? supabase.from('danubra_lead_searches').select('id,params,seeds,created_at').eq('id', lead.seed_search_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const row0 = (cfgQ && cfgQ.data && cfgQ.data[0]) || {};
  // Firmám ide vždy linka pre firmy (O.firmSupplier) — v pätičke e-mailu, v {telefon} aj v prezentácii.
  return { supplier: O.firmSupplier(row0.supplier, row0.marketing), marketing: row0.marketing || {}, search: (sQ && sQ.data) || null };
}

/**
 * Kto firmu oslovuje — do prezentácie (meno, funkcia, e-mail). Telefón sa
 * z vizitky neberie: firmám dávame len linku pre firmy (supplier.phone po
 * O.firmSupplier). Schránka so starou adresou (punds) sa v prezentácii
 * neukáže — namiesto nej e-mail firmy z Nastavení.
 */
function contactOf(mb = {}, member = null, supplier = null) {
  const c = (mb && mb.signature_card) || {};
  const box = String((mb && mb.email) || '').trim();
  const firm = String((supplier && supplier.email) || '').trim();
  return {
    // Meno z vizitky len keď je vizitka zapnutá — inak ten, kto píše.
    name: String((c.enabled && c.name) || O.personName(member && member.full_name) || c.name || '').trim(),
    role: String(c.role || '').trim(), phone: '', email: O.legacyBox(box) && firm ? firm : box,
  };
}

function pitchFor({ lead, search, marketing, lang = 'de', trade = null }) {
  return Pitch.pitch({ lead, search, marketing, lang, trade });
}

/** PDF prezentácia. @returns {{ buffer, fileName, size, pages, meta }} */
function presentation({ lead, search, marketing, supplier, contact, pitch = null, date = new Date() }) {
  const P = pitch || pitchFor({ lead, search, marketing });
  const r = R.build({ pitch: P, lead, supplier, contact, date });
  return { ...r, meta: { kind: 'presentation', name: r.fileName, size: r.size, pages: r.pages, trade: P.trade.key, region: P.region.name || null } };
}

/**
 * E-mail v dizajne DANUBRA.
 * @param {Object} o { lead, search, marketing, supplier, mb (schránka), body (text z okna, aj s „-- podpis"),
 *                     subject, lang, step, unsubscribeUrl, assets, attachment: { name, pages } | null, pitch,
 *                     sender (meno toho, kto píše — do podpisu, keď schránka žiadny nemá) }
 */
function email({ lead, search, marketing, supplier, mb = {}, body = '', subject = '', lang = 'de', step = 1, unsubscribeUrl = '', assets = '', attachment = null, pitch = null, sender = '' }) {
  const P = pitch || pitchFor({ lead, search, marketing, lang });
  const parts = E.splitSignature(body);
  // Podpis: linka pre firmy namiesto čísla z vizitky; bez podpisu schránky meno toho, kto píše.
  const signature = E.signatureOf(mb, M, parts.signature, assets, { phone: O.firmPhone(marketing), name: O.personName(sender), lang });
  return { ...E.build({ lang, subject, body: parts.text, pitch: P, supplier, signature, replyTo: mb.email || '', unsubscribeUrl, assets, attachment, step }), pitch: P };
}

/** Priložiť prezentáciu? Výslovná voľba z okna, inak k prvému e-mailu áno, k pripomenutiu nie. */
function wantsAttachment(flag, step, marketing) {
  if (flag === true || flag === false) return flag;
  return Number(step) <= 1 && Pitch.texts(marketing).attach_default;
}

module.exports = { context, contactOf, pitchFor, presentation, email, wantsAttachment, O };
