// ============================================================================
// DANUBRA — hľadanie ubytovania: dopyt majiteľovi (text, príjemcovia, stav)
// ============================================================================
// Z hľadania (termín, počet ľudí, požiadavky) vznikne nemecký dopyt, ktorý
// človek pred odoslaním vidí a môže upraviť. Posiela sa viacerým majiteľom
// naraz — každému zvlášť, s jeho menom a názvom ubytovania.
//
//   šablóna     predmet a text s premennými v zložených zátvorkách
//   premenné    {date_from} {date_to} {nights} {persons} {title} {contact_name}
//               {requirements} {sender_name} {company_name} {company_phone}
//               {company_email}
//   príjemcovia e-mailom tí, čo majú e-mail; ostatným telefón alebo WhatsApp
//               s tým istým textom
//   stav        draft → sent → available | unavailable; po 48 hodinách bez
//               odpovede no_reply a ponúkne sa pripomienka
//
// Nič sa neposiela samo: e-mail odíde až po potvrdení v náhľade.
// „Voľné" vzniká len odpoveďou majiteľa, nikdy z inzerátu.
//
// Testy: node app/lib/lodging/inquiry.test.js
// ============================================================================
(function () {
  const NZ = (typeof window !== 'undefined' && window.DanubraLodgingNormalize) || (typeof require === 'function' ? require('./normalize.js') : null);

  const NO_REPLY_HOURS = 48;
  const MAX_BATCH = 25;          // najviac príjemcov na jedno odoslanie

  const STATUS = {
    draft: ['Čaká na odoslanie', 'gray'], sent: ['Odoslaný', 'blue'], available: ['Voľné', 'green'],
    unavailable: ['Obsadené', 'red'], no_reply: ['Bez odpovede', 'amber'], failed: ['Neodišiel', 'red'],
  };

  const TEMPLATE = {
    subject: 'Anfrage Monteurunterkunft {date_from}–{date_to}, {persons} Personen',
    body: [
      'Guten Tag{contact_name},',
      '',
      'wir sind auf Ihre Unterkunft „{title}" aufmerksam geworden und suchen eine Unterkunft für {persons} Monteure im Zeitraum {date_from} bis {date_to} ({nights} Nächte).',
      '',
      'Könnten Sie uns bitte mitteilen:',
      '- ob die Unterkunft in diesem Zeitraum frei ist,',
      '- den Preis pro Person und Nacht (inkl. Nebenkosten und Endreinigung),',
      '- ob eine Rechnung auf unsere Firma ausgestellt werden kann.',
      '{requirements}',
      'Vielen Dank im Voraus für Ihre Rückmeldung.',
      '',
      'Mit freundlichen Grüßen',
      '{sender_name}',
      '{company_name}',
      '{company_phone} · {company_email}',
    ].join('\n'),
  };

  const REMINDER = {
    subject: 'Erinnerung: Anfrage Monteurunterkunft {date_from}–{date_to}, {persons} Personen',
    body: [
      'Guten Tag{contact_name},',
      '',
      'vor einigen Tagen haben wir bei Ihnen wegen der Unterkunft „{title}" für {persons} Monteure vom {date_from} bis {date_to} angefragt. Ist die Unterkunft in diesem Zeitraum noch frei, und zu welchem Preis pro Person und Nacht?',
      '',
      'Eine kurze Antwort genügt uns – auch eine Absage hilft bei der Planung.',
      '',
      'Vielen Dank und freundliche Grüße',
      '{sender_name}',
      '{company_name}',
      '{company_phone} · {company_email}',
    ].join('\n'),
  };

  const clean = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
  /** „2027-01-18" → „18.01.2027" */
  function deDate(d) {
    const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
  }

  /** Veta o požiadavkách z hľadania — po nemecky, len keď nejaké sú. */
  function requirementsText(req) {
    const want = (NZ ? NZ.REQUIREMENTS : []).filter(r => req && req[r[0]]).map(r => r[2]);
    return want.length ? `\nWichtig für uns: ${want.join(', ')}.\n` : '';
  }

  /**
   * Premenné pre jedného príjemcu.
   * @param {Object} search  riadok hľadania
   * @param {Object} result  riadok výsledku (title, contact_name)
   * @param {Object} ctx     { sender, company, phone, email } — kto píše
   */
  function vars(search = {}, result = {}, ctx = {}) {
    const name = clean(result.contact_name);
    return {
      date_from: deDate(search.date_from), date_to: deDate(search.date_to),
      nights: String(NZ ? NZ.nights(search.date_from, search.date_to) : ''),
      persons: String(parseInt(search.persons, 10) || ''),
      title: clean(result.title),
      // „Guten Tag Frau Müller," alebo len „Guten Tag," keď meno nepoznáme.
      contact_name: name ? ` ${name}` : '',
      requirements: requirementsText(search.requirements),
      sender_name: clean(ctx.sender) || 'DANUBRA Team', company_name: clean(ctx.company) || 'DANUBRA',
      company_phone: clean(ctx.phone), company_email: clean(ctx.email),
    };
  }

  /** Doplní premenné; neznáme zátvorky nechá, aby ich bolo v náhľade vidno. */
  function fill(tpl, v) {
    return String(tpl || '').replace(/\{([a-z_]+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(v, k) ? v[k] : m))
      .replace(/ · (\n|$)/g, '$1').replace(/(^|\n) · /g, '$1').replace(/\n{3,}/g, '\n\n').trim();
  }
  /** Premenné, ktoré v texte ostali nevyplnené (preklep v šablóne). */
  const leftovers = (text) => [...new Set(String(text || '').match(/\{[a-z_]+\}/g) || [])];

  /** Predmet a text pre jedného príjemcu. */
  function compose(tpl, search, result, ctx) {
    const v = vars(search, result, ctx);
    return { subject: fill(tpl.subject, v).replace(/\s+/g, ' ').slice(0, 300), body: fill(tpl.body, v) };
  }

  const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(clean(e));
  /** Číslo pre odkaz na WhatsApp (len číslice, nemecká predvoľba). */
  function waNumber(p) { const k = NZ ? NZ.phoneKey(p) : ''; return k ? k.slice(1) : ''; }
  function whatsappUrl(phone, text) {
    const n = waNumber(phone);
    return n ? `https://wa.me/${n}?text=${encodeURIComponent(String(text || ''))}` : '';
  }

  /** Ako sa dá majiteľ osloviť: e-mail, inak WhatsApp/telefón, inak nijako. */
  function channelOf(r = {}) {
    if (emailOk(r.email)) return 'email';
    if (clean(r.mobile) || clean(r.phone)) return r.has_whatsapp || clean(r.mobile) ? 'whatsapp' : 'phone';
    return null;
  }

  /**
   * Rozdelí vybrané výsledky: komu ide e-mail, komu treba volať alebo písať
   * na WhatsApp a koho sa osloviť nedá. Koho sme už oslovili a čaká sa na
   * odpoveď, toho druhýkrát neosloví (len pripomienkou).
   * @param {Object[]} results     vybrané výsledky
   * @param {Object[]} inquiries   doterajšie dopyty k nim
   */
  function recipients(results, inquiries = [], { reminder = false, now = Date.now() } = {}) {
    const out = { email: [], other: [], none: [], skipped: [] };
    const seen = new Set();
    for (const r of results || []) {
      const last = lastOf(inquiries, r.id);
      const st = last ? effective(last, now) : null;
      // Koho sme už oslovili, tomu nový dopyt nejde — ani po 48 hodinách; na to je pripomienka.
      if (!reminder && st && ['sent', 'draft', 'available', 'unavailable', 'no_reply'].includes(st)) { out.skipped.push({ r, why: st }); continue; }
      if (reminder && st !== 'no_reply' && st !== 'sent') { out.skipped.push({ r, why: st || 'none' }); continue; }
      const ch = channelOf(r);
      if (ch === 'email') {
        const key = clean(r.email).toLowerCase();
        if (seen.has(key)) { out.skipped.push({ r, why: 'duplicate' }); continue; }
        seen.add(key); out.email.push(r);
      } else if (ch) out.other.push(r);
      else out.none.push(r);
    }
    return out;
  }

  /** Posledný dopyt k výsledku (odpoveď má prednosť pred čakajúcim). */
  function lastOf(inquiries, resultId) {
    const list = (inquiries || []).filter(i => i && i.result_id === resultId && !i.archived_at)
      .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
    return list.find(i => i.status === 'available') || list.find(i => i.status === 'unavailable') || list[list.length - 1] || null;
  }

  /** Stav tak, ako ho vidí človek: odoslaný dopyt starší než 48 h je „bez odpovede". */
  function effective(inq, now = Date.now()) {
    if (!inq) return null;
    if (inq.status === 'draft' && inq.error) return 'failed';
    if (inq.status === 'sent' && inq.sent_at && now - Date.parse(inq.sent_at) > NO_REPLY_HOURS * 36e5) return 'no_reply';
    return inq.status;
  }

  const API = { NO_REPLY_HOURS, MAX_BATCH, STATUS, TEMPLATE, REMINDER, deDate, requirementsText, vars, fill, leftovers, compose,
    emailOk, waNumber, whatsappUrl, channelOf, recipients, lastOf, effective };
  if (typeof window !== 'undefined') window.DanubraLodgingInquiry = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
