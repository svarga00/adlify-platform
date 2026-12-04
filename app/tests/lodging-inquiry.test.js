// ============================================================================
// DANUBRA — dopyty majiteľom ubytovaní (danubra-lodging-inquiry-background)
// Spustenie:  node app/tests/lodging-inquiry.test.js
// ============================================================================
// Bez siete: Supabase je v pamäti, SMTP a IMAP sú podvrhnuté, odoslaná
// správa sa rozoberie mailparserom. Stráži sa:
//   * posiela len člen s právom a so schránkou, len to, čo je pripravené,
//   * e-mail ide na adresu z výsledku hľadania, nie na adresu z požiadavky,
//   * odoslaný dopyt má stav sent, Message-ID a riadok v Správach,
//   * chyba SMTP sa zapíše k dopytu a ďalšie idú ďalej,
//   * pripomienka ide v tom istom vlákne,
//   * nočná kontrola po 48 hodinách nastaví „bez odpovede" a nič neposiela.
// ============================================================================
const Module = require('module');
const fs = require('fs');
const path = require('path');
const { simpleParser } = require('mailparser');
const F = require('./fake-supabase.js');

process.env.MAIL_SECRET = 'test-mail-secret';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
process.env.URL = 'https://hub.example';
const S = require('../lib/mail/secret.js');

let passed = 0, failed = 0;
function ok(c, msg, extra) {
  if (c) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.log(`  ✗ ${msg}${extra ? `\n    ${extra}` : ''}`); }
}

const holder = { sb: null };
const proxy = { from: (...a) => holder.sb.from(...a), rpc: (...a) => holder.sb.rpc(...a), auth: { getUser: (...a) => holder.sb.auth.getUser(...a) } };
const smtp = { sent: [], failFor: null };
const imap = { appended: [] };
const origLoad = Module._load;
Module._load = function (request) {
  if (request === '@supabase/supabase-js') return { createClient: () => proxy };
  if (request === 'nodemailer') {
    return { createTransport: () => ({ sendMail: async (o) => { if (smtp.failFor && JSON.stringify(o.envelope).includes(smtp.failFor)) throw new Error('550 Mailbox unavailable'); smtp.sent.push(o); return { messageId: 'x' }; } }) };
  }
  if (request === 'imapflow') {
    return { ImapFlow: class { async connect() {} async list() { return [{ path: 'Sent', specialUse: '\\Sent' }]; }
      async append(folder, raw) { imap.appended.push({ folder, raw }); } async logout() {} } };
  }
  return origLoad.apply(this, arguments);
};
const realTimeout = global.setTimeout;
global.setTimeout = (fn, ms, ...a) => realTimeout(fn, Math.min(ms || 0, 1), ...a);

const ROOT = path.join(__dirname, '..', '..');
const fn = require(path.join(ROOT, 'netlify', 'functions', 'danubra-lodging-inquiry-background.js')).handler;

const BODY = 'Guten Tag,\n\nwir suchen eine Unterkunft für 4 Monteure vom 18.01.2027 bis 01.02.2027.\n\nMit freundlichen Grüßen\nDANUBRA';
const inq = (id, result_id, o = {}) => ({ id, result_id, channel: 'email', subject: 'Anfrage Monteurunterkunft 18.01.2027–01.02.2027, 4 Personen', body: BODY, status: 'draft', sent_at: null, archived_at: null, ...o });
function reset(over = {}) {
  holder.sb = F.create({
    danubra_members: [{ user_id: 'u-admin', role: 'admin', active: true }, { user_id: 'u-rec', role: 'recruiter', active: true, modules: ['recruiting'] },
      { user_id: 'u-sub', role: 'custom', active: true, modules: ['subcontracts'] }],
    danubra_mailboxes: [{ id: 'mb1', name: 'Info', email: 'info@danubra.eu', display_name: 'DANUBRA', smtp_host: 'smtp.x', smtp_port: 465, imap_host: 'imap.x',
      username: 'info@danubra.eu', secret_enc: S.encrypt('heslo'), active: true, sent_folder: 'Sent', signature_card: {} }],
    danubra_mailbox_access: [], danubra_settings: [{ id: 's1', supplier: { name: 'DANUBRA s. r. o.' } }],
    danubra_accommodation_results: [{ id: 'r1', title: 'Pension Lech', email: 'Info@Lech.example', contact_name: 'Frau Müller', archived_at: null },
      { id: 'r2', title: 'Zimmer Süd', email: 'sued@x.example', archived_at: null }, { id: 'r3', title: 'Hotel ohne Mail', email: null, archived_at: null }],
    danubra_accommodation_inquiries: [inq('i1', 'r1'), inq('i2', 'r2'), inq('i3', 'r3')],
    danubra_mail_messages: [], danubra_workers: [], danubra_partners: [], danubra_leads: [],
    ...over,
  }, { users: { admin: { id: 'u-admin' }, rec: { id: 'u-rec' }, sub: { id: 'u-sub' } } });
  smtp.sent = []; smtp.failFor = null; imap.appended = [];
  return holder.sb;
}
const call = (jwt, body = { inquiry_ids: ['i1', 'i2', 'i3'], mailbox_id: 'mb1' }) => fn({ httpMethod: 'POST', headers: jwt ? { authorization: `Bearer ${jwt}` } : {}, body: JSON.stringify(body) });
const I = (sb, id) => sb.db.danubra_accommodation_inquiries.find(x => x.id === id);

(async () => {
  console.log('Kto smie posielať');
  {
    let sb = reset(); await call(null);
    ok(smtp.sent.length === 0 && I(sb, 'i1').status === 'draft', 'bez prihlásenia nič neodíde');
    sb = reset(); await call('rec');
    ok(smtp.sent.length === 0 && I(sb, 'i1').status === 'draft', 'člen bez práva na Ubytovania ani Zákazky nie');
    sb = reset(); await call('sub');
    ok(smtp.sent.length === 0 && /schránky nemáte prístup/.test(I(sb, 'i1').error || ''), 's právom, ale bez prístupu ku schránke nie — a je napísané prečo', I(sb, 'i1').error);
    sb = reset(); await call('admin', { inquiry_ids: ['i1'] });
    ok(smtp.sent.length === 0, 'bez schránky nič');
  }

  console.log('\nOdoslanie viacerým naraz');
  {
    const sb = reset(); await call('admin');
    ok(smtp.sent.length === 2, 'dva e-maily — každému majiteľovi zvlášť', String(smtp.sent.length));
    const p = await simpleParser(smtp.sent[0].raw);
    ok(smtp.sent[0].envelope.to.join() === 'info@lech.example' && smtp.sent[0].envelope.from === 'info@danubra.eu', 'na e-mail z výsledku hľadania, zo schránky info@danubra.eu');
    ok(p.subject === 'Anfrage Monteurunterkunft 18.01.2027–01.02.2027, 4 Personen' && p.text.includes('wir suchen eine Unterkunft für 4 Monteure'), 'presne ten text, ktorý človek potvrdil');
    const a = I(sb, 'i1');
    ok(a.status === 'sent' && a.sent_at && a.sent_by === 'u-admin' && a.to_email === 'info@lech.example' && a.mailbox_id === 'mb1' && a.message_id === p.messageId && a.mail_message_id && a.error === null,
      'dopyt je odoslaný: kedy, kto, komu, Message-ID a riadok v Správach', JSON.stringify(a));
    ok(sb.db.danubra_mail_messages.length === 2 && sb.db.danubra_mail_messages[0].direction === 'out' && imap.appended.length === 2, 'e-maily sú v Správach aj v Odoslaných schránky');
    ok(I(sb, 'i3').status === 'draft' && /nemá platný e-mail/.test(I(sb, 'i3').error), 'ubytovanie bez e-mailu sa nepošle a je napísané prečo');
    smtp.sent = [];
    await call('admin');
    ok(smtp.sent.length === 0, 'odoslaný dopyt druhým volaním neodíde znova');
  }
  {
    const sb = reset({ danubra_accommodation_inquiries: [inq('i1', 'r1', { to_email: 'utocnik@zle.example' })] });
    await call('admin', { inquiry_ids: ['i1'], mailbox_id: 'mb1', to: 'utocnik@zle.example' });
    ok(smtp.sent.length === 1 && smtp.sent[0].envelope.to.join() === 'info@lech.example', 'adresa z požiadavky ani z rozpísaného dopytu sa nepoužije — len e-mail ubytovania');
  }
  {
    const many = Array.from({ length: 40 }, (_, k) => inq(`m${k}`, 'r1'));
    reset({ danubra_accommodation_inquiries: many });
    await call('admin', { inquiry_ids: many.map(m => m.id), mailbox_id: 'mb1' });
    ok(smtp.sent.length === 25, 'najviac 25 e-mailov na jedno odoslanie', String(smtp.sent.length));
  }

  console.log('\nChyby');
  {
    const sb = reset(); smtp.failFor = 'lech.example'; await call('admin');
    ok(I(sb, 'i1').status === 'draft' && /550 Mailbox unavailable/.test(I(sb, 'i1').error) && I(sb, 'i2').status === 'sent', 'chyba SMTP sa zapíše k dopytu a ďalší e-mail odíde');
  }
  {
    const sb = reset({ danubra_accommodation_inquiries: [inq('i1', 'r1', { body: 'Guten Tag {contact_name}, wir suchen eine Unterkunft für Monteure.' }), inq('i2', 'r2', { subject: '' })] });
    await call('admin', { inquiry_ids: ['i1', 'i2'], mailbox_id: 'mb1' });
    ok(smtp.sent.length === 0 && /nevyplnené premenné/.test(I(sb, 'i1').error) && /predmet alebo text/.test(I(sb, 'i2').error), 'text s nevyplnenou premennou alebo bez predmetu neodíde');
  }

  console.log('\nPripomienka');
  {
    const sb = reset({ danubra_accommodation_inquiries: [inq('i0', 'r1', { status: 'no_reply', sent_at: '2027-01-01T08:00:00Z', message_id: '<prvy@danubra.eu>' }),
      inq('i9', 'r1', { reminder_of: 'i0', subject: 'Erinnerung: Anfrage Monteurunterkunft' })] });
    await call('admin', { inquiry_ids: ['i0', 'i9'], mailbox_id: 'mb1' });
    const p = await simpleParser(smtp.sent[0].raw);
    ok(smtp.sent.length === 1 && p.inReplyTo === '<prvy@danubra.eu>' && I(sb, 'i9').status === 'sent' && I(sb, 'i0').status === 'no_reply', 'pripomienka ide v tom istom vlákne; starý dopyt sa neposiela znova');
  }

  console.log('\nNočná kontrola a pravidlá');
  {
    const cron = fs.readFileSync(path.join(ROOT, 'netlify', 'functions', 'danubra-cron-daily.js'), 'utf8');
    const blok = cron.slice(cron.indexOf('── 7c.'), cron.indexOf('── 8.'));
    ok(/update\(\{ status: 'no_reply' \}\)/.test(blok) && /\.eq\('status', 'sent'\)/.test(blok) && /48 \* 3600 \* 1000/.test(blok) && !/sendAndStore|sendMail|fetch\(/.test(blok),
      'po 48 hodinách sa nastaví „bez odpovede" — a nič sa pri tom neposiela');
    const src = fs.readFileSync(path.join(ROOT, 'netlify', 'functions', 'danubra-lodging-inquiry-background.js'), 'utf8');
    ok(!/schedule|cron/i.test(src) && /status === 'draft'/.test(src), 'funkcia posiela len pripravené dopyty na vyžiadanie, nie je plánovaná');
    const sql = fs.readFileSync(path.join(ROOT, 'app', 'database', 'migrations', '099_dopyty_ubytovanie.sql'), 'utf8');
    ok(/quoted_price_pppn numeric\(10,2\)/.test(sql) && /message_id text/.test(sql) && /reminder_of uuid/.test(sql), '099: cena od majiteľa je numeric(10,2), Message-ID a väzba pripomienky');
  }

  console.log(`\n${passed} prešlo, ${failed} padlo`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`  ✗ test spadol: ${e.stack}`); console.log('\n0 prešlo, 1 padlo'); process.exit(1); });
