// ============================================================================
// Testy: dopyt majiteľovi ubytovania — text, príjemcovia, stav
// Spustenie:  node app/lib/lodging/inquiry.test.js
// ============================================================================
global.window = global;
require('../money.js');
const Q = require('./inquiry.js');

let passed = 0, failed = 0;
function eq(a, e, msg) {
  const x = JSON.stringify(a), y = JSON.stringify(e);
  if (x === y) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}\n    čakal som: ${y}\n    dostal:    ${x}`); }
}
function ok(c, msg, d) { if (c) { passed++; console.log(`  ✓ ${msg}`); } else { failed++; console.log(`  ✗ ${msg}${d ? `\n    ${d}` : ''}`); } }

const S = { date_from: '2027-01-18', date_to: '2027-02-01', persons: 4, requirements: { kitchen: true, van_parking: true, wifi: false } };
const CTX = { sender: 'Štefan Varga', company: 'DANUBRA s. r. o.', phone: '+421 910 523 958', email: 'info@danubra.eu' };

console.log('Text dopytu z hľadania');
{
  const m = Q.compose(Q.TEMPLATE, S, { title: 'Pension Lech', contact_name: 'Frau Müller' }, CTX);
  eq(m.subject, 'Anfrage Monteurunterkunft 18.01.2027–01.02.2027, 4 Personen', 'predmet s termínom a počtom osôb');
  ok(m.body.startsWith('Guten Tag Frau Müller,\n\nwir sind auf Ihre Unterkunft „Pension Lech" aufmerksam geworden und suchen eine Unterkunft für 4 Monteure im Zeitraum 18.01.2027 bis 01.02.2027 (14 Nächte).'),
    'oslovenie menom, názov ubytovania, termín, počet nocí', m.body.slice(0, 200));
  ok(m.body.includes('- den Preis pro Person und Nacht (inkl. Nebenkosten und Endreinigung),') && m.body.includes('- ob eine Rechnung auf unsere Firma ausgestellt werden kann.'), 'pýta sa na voľný termín, cenu a faktúru');
  ok(m.body.includes('kann.\n\nWichtig für uns: Küche, Parkplatz für Transporter.\n\nVielen Dank'), 'požiadavky z hľadania po nemecky (len zaškrtnuté)', m.body);
  ok(m.body.endsWith('Mit freundlichen Grüßen\nŠtefan Varga\nDANUBRA s. r. o.\n+421 910 523 958 · info@danubra.eu'), 'podpis: meno, firma, telefón a e-mail');
  eq(Q.leftovers(`${m.subject} ${m.body}`), [], 'žiadna nevyplnená premenná');

  const n = Q.compose(Q.TEMPLATE, { ...S, requirements: {} }, { title: 'Hotel X' }, { email: 'info@danubra.eu' });
  ok(n.body.startsWith('Guten Tag,\n') && n.body.includes('kann.\n\nVielen Dank') && !n.body.includes('Wichtig'), 'bez mena „Guten Tag,", bez požiadaviek žiadna veta navyše', n.body);
  ok(n.body.endsWith('DANUBRA Team\nDANUBRA\ninfo@danubra.eu'), 'bez telefónu neostane visieť oddeľovač; chýbajúce meno a firma majú náhradu', n.body.slice(-60));
  eq(Q.leftovers(Q.fill('Hallo {vorname}, {title}', { title: 'X' })), ['{vorname}'], 'neznáma premenná ostane viditeľná');
  const r = Q.compose(Q.REMINDER, S, { title: 'Pension Lech' }, CTX);
  ok(/^Erinnerung: Anfrage/.test(r.subject) && r.body.includes('vor einigen Tagen') && r.body.includes('„Pension Lech"'), 'pripomienka: krátka, s tým istým termínom');
}

console.log('\nKomu a ako');
{
  eq([Q.channelOf({ email: 'a@b.de', phone: '1' }), Q.channelOf({ mobile: '0171 1234567' }), Q.channelOf({ phone: '0821 5550', has_whatsapp: true }), Q.channelOf({ phone: '0821 5550' }), Q.channelOf({ email: 'zle' })],
    ['email', 'whatsapp', 'whatsapp', 'phone', null], 'e-mail má prednosť; mobil alebo príznak = WhatsApp; pevná linka = telefón');
  eq(Q.whatsappUrl('0171 / 123 45 67', 'Guten Tag & hallo'), 'https://wa.me/491711234567?text=Guten%20Tag%20%26%20hallo', 'odkaz na WhatsApp s predvyplneným textom');
  eq(Q.whatsappUrl('', 'x'), '', 'bez čísla žiadny odkaz');
  const R = [{ id: 'a', email: 'A@x.de' }, { id: 'b', email: 'a@x.de' }, { id: 'c', phone: '0821 1' }, { id: 'd' }, { id: 'e', email: 'e@x.de' }, { id: 'f', email: 'f@x.de' }];
  const now = Date.parse('2027-01-10T12:00:00Z');
  const I = [{ id: 'i1', result_id: 'e', status: 'sent', sent_at: '2027-01-10T08:00:00Z', created_at: '1' }, { id: 'i2', result_id: 'f', status: 'sent', sent_at: '2027-01-07T08:00:00Z', created_at: '1' }];
  const x = Q.recipients(R, I, { now });
  eq([x.email.map(r => r.id), x.other.map(r => r.id), x.none.map(r => r.id), x.skipped.map(s => `${s.r.id}:${s.why}`)],
    [['a'], ['c'], ['d'], ['b:duplicate', 'e:sent', 'f:no_reply']], 'e-mailom raz na adresu; bez e-mailu telefón; koho sme už oslovili, tomu nový dopyt nejde — ani po 48 hodinách');
  const y = Q.recipients(R, I, { now, reminder: true });
  eq([y.email.map(r => r.id), y.skipped.length], [['e', 'f'], 4], 'pripomienka len tým, čo dostali dopyt a neodpovedali');
}

console.log('\nStav');
{
  const now = Date.parse('2027-01-10T12:00:00Z');
  eq([Q.effective({ status: 'sent', sent_at: '2027-01-09T12:00:00Z' }, now), Q.effective({ status: 'sent', sent_at: '2027-01-08T11:00:00Z' }, now),
    Q.effective({ status: 'available', sent_at: '2027-01-01T00:00:00Z' }, now), Q.effective({ status: 'draft', error: 'SMTP' }, now), Q.effective({ status: 'draft' }, now), Q.effective(null, now)],
    ['sent', 'no_reply', 'available', 'failed', 'draft', null], 'po 48 hodinách bez odpovede; odpoveď ostáva; neodoslaný s chybou = neodišiel');
  const I = [{ result_id: 'a', status: 'available', created_at: '1' }, { result_id: 'a', status: 'sent', created_at: '2' }, { result_id: 'b', status: 'sent', created_at: '1' }, { result_id: 'b', status: 'no_reply', created_at: '0' }];
  eq([Q.lastOf(I, 'a').status, Q.lastOf(I, 'b').status, Q.lastOf(I, 'x')], ['available', 'sent', null], 'odpoveď majiteľa má prednosť pred novším dopytom; inak posledný');
  ok(Q.MAX_BATCH === 25 && Q.NO_REPLY_HOURS === 48 && Object.keys(Q.STATUS).every(k => Q.STATUS[k][0]), 'najviac 25 naraz, 48 hodín, každý stav má názov');
  ok(!Object.keys(Q.STATUS).includes('free') && !/frei ist\b.*\bja\b/.test(Q.TEMPLATE.body), '„voľné" vzniká len odpoveďou majiteľa');
}

console.log(`\n${passed} prešlo, ${failed} zlyhalo`);
process.exit(failed ? 1 : 0);
