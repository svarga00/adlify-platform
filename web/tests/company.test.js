// ============================================================================
// DANUBRA web — firma a telefón sú na jednom mieste (web/shared/company.js)
// Spustenie:  node web/tests/company.test.js
// ============================================================================
// Stráži, že na webe ani v e-mailoch z webu neostala stará firma
// (Partner und Service s. r. o., Nové Zámky) ani linka pre remeselníkov:
// firma je DANUBRA s. r. o., Trnava, a telefón je všade +421 910 523 958.
// ============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { handle } = require('../server');
const { SITES, path: pathOf } = require('../shared/sites');
const { COMPANY, ADDR, PHONE } = require('../shared/company');
const Mails = require('../emails');
const C = require('../content');

let passed = 0, failed = 0;
const ok = (c, name, detail) => { if (c) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.log(`  ✗ ${name}${detail ? ` — ${String(detail).slice(0, 400)}` : ''}`); } };
const deps = { ads: async () => [] };
const get = (p) => handle({ method: 'GET', host: 'adlify-app.netlify.app', path: p, query: {}, acceptLanguage: '' }, deps);

// Stará firma, staré sídlo, starý register a linka, ktorá na web nepatrí.
const OLD = /Partner und Service|Podz[aá]msk|57553921|2122816839|69265\/N|940 ?71|Nov[ýeé]\w* Z[aá]m[kc]|Érsekújv|Нове Замки|Nitr[ae]\b|Nyitra|523 ?858/;

(async () => {
  console.log('Jedno miesto');
  ok(COMPANY.name === 'DANUBRA s. r. o.' && ADDR === 'Ulica Jozefa Adamca 9983/24, 917 01 Trnava' && COMPANY.ico === '57839875' && COMPANY.icdph === `SK${COMPANY.dic}`, 'firma, sídlo a IČO');
  ok(PHONE === '+421 910 523 958' && C.DEFAULTS.contacts.sk.phone1 === PHONE && C.DEFAULTS.contacts.eu.phone === PHONE && C.DEFAULTS.contacts.whatsapp === PHONE, 'jeden telefón na oboch weboch aj na WhatsAppe');

  console.log('\nZdrojové súbory webu');
  const zle = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (!['tests', 'vendor', 'node_modules'].includes(e.name)) walk(f); continue; }
      if (!/\.(js|md|html|css|json|txt)$/.test(e.name)) continue;
      fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => { const m = l.match(OLD); if (m) zle.push(`${path.relative(path.join(__dirname, '..'), f)}:${i + 1} „${m[0]}"`); });
    }
  })(path.join(__dirname, '..'));
  ok(zle.length === 0, 'v zdrojoch webu nie je stará firma, mesto ani číslo', zle.slice(0, 8).join('; '));

  console.log('\nStránky vo všetkých jazykoch');
  for (const key of ['sk', 'eu']) {
    const site = SITES[key];
    const routes = key === 'sk' ? ['home', 'about', 'contact', 'privacy'] : ['home', 'about', 'contact', 'privacy', 'imprint'];
    const bad = [], missing = [];
    for (const lang of site.langs) {
      for (const r of routes) {
        let p; try { p = pathOf(site, lang, r); } catch (e) { p = null; }
        if (!p) continue;
        const res = await get(`${site.prefix}${p}`);
        if (res.status !== 200) { missing.push(`${lang}/${r}: ${res.status}`); continue; }
        const m = String(res.body).match(OLD);
        if (m) bad.push(`${lang}/${r} „${m[0]}"`);
        if (['contact', 'privacy', 'imprint'].includes(r) && !(res.body.includes(COMPANY.name) && res.body.includes(COMPANY.street))) missing.push(`${lang}/${r}: chýba firma alebo sídlo`);
        if (r === 'contact' && !(res.body.includes(PHONE) && res.body.includes(`tel:${PHONE.replace(/\s/g, '')}`))) missing.push(`${lang}/${r}: chýba telefón`);
      }
    }
    ok(bad.length === 0, `danubra.${key}: žiadna stará firma, mesto ani číslo`, bad.join('; '));
    ok(missing.length === 0, `danubra.${key}: kontakt, ochrana údajov a Impressum majú DANUBRA s. r. o., sídlo a telefón`, missing.join('; '));
  }
  const sk = (await get('/danubra-sk/sk/kontakt')).body;
  ok((sk.match(/wa\.me\/421910523958/g) || []).length >= 1 && !/wa\.me\/421910523858/.test(sk), 'WhatsApp vedie na to isté číslo');

  console.log('\nE-maily z webu');
  const a = Mails.confirmApply({ lang: 'sk', name: 'Ján', ref: 'A1', assets: 'https://x/web/public' });
  ok(!OLD.test(a.html) && !OLD.test(a.text) && a.text.includes(`${COMPANY.name} · ${ADDR}`) && a.text.includes(PHONE), 'potvrdenie prihlášky: nová firma, sídlo a telefón');
  const e = Mails.confirmEnquiry ? Mails.confirmEnquiry({ lang: 'de', company: 'Firma GmbH', name: 'Max', trades: [], ref: 'B2', assets: 'https://x/web/public', contact: {} }) : null;
  ok(!e || (!OLD.test(e.html) && !OLD.test(e.text) && e.text.includes(`${COMPANY.name} · ${ADDR}`)), 'potvrdenie dopytu: nová firma a sídlo');

  console.log(`\n${passed} prešlo, ${failed} zlyhalo`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`  ✗ test spadol: ${e.stack}`); console.log('\n0 prešlo, 1 zlyhalo'); process.exit(1); });
