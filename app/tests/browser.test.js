// ============================================================================
// DANUBRA — test v skutočnom prehliadači
// Spustenie:  node app/tests/browser.test.js
// ============================================================================
// `smoke.js` načíta skripty v stubovanom prostredí a overí, že sa appka
// poskladá. Jednu vec ale chytiť nevie: **či sa niečo vôbec zobrazí.**
//
// Prihlasovacia obrazovka aj appka sú v HTML skryté a odkrýva ich až kód.
// Keď sa predtým čokoľvek pokazí, stránka zostane úplne biela a bez hlášky.
//
// Test preto beží nad **nasadeným usporiadaním**: servíruje koreň repozitára
// a uplatní presmerovania z `netlify.toml`, presne ako Netlify. Prvá verzia
// tohto testu načítavala rovno `app/index.html` — a práve preto prehliadla
// chybu, pre ktorú bola stránka biela: koreň „/" sa prepisoval na obsah
// `/app/index.html`, ale adresa zostala „/", takže sa relatívne cesty
// vyhodnotili o úroveň vyššie a **všetko skončilo na 404**.
//
// Testovať treba to, čo je nasadené, nie pohodlný podadresár.
//
// Bez `playwright-core` sa preskočí — nie je to dôvod zhodiť `npm test`
// na stroji, kde prehliadač nie je.
// ============================================================================
const fs = require('fs');
const path = require('path');
const http = require('http');

const APP = path.join(__dirname, '..');           // app/
const REPO = path.join(APP, '..');                // koreň repozitára

let chromium;
try {
  chromium = require('playwright-core').chromium;
} catch {
  console.log('Prehliadačový test preskočený — playwright-core nie je nainštalovaný.');
  console.log('Nainštaluj ho cez `npm i -D playwright-core`, ak ho chceš spúšťať.');
  console.log('\n0 prešlo, 0 padlo (preskočené)');
  process.exit(0);
}

/** Kde je Chromium. Netlify aj tento kontajner ho majú v /opt/pw-browsers. */
function findChromium() {
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
  if (!fs.existsSync(base)) return null;
  for (const dir of fs.readdirSync(base)) {
    for (const rel of ['chrome-linux/chrome', 'chrome-linux/headless_shell', 'chrome-linux64/chrome', 'chrome-headless-shell-linux64/chrome-headless-shell']) {
      const p = path.join(base, dir, rel);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png',
  // Písmo. Bez správneho typu ho prehliadač odmietne a test by tvrdil, že
  // rozhranie vyzerá inak, hoci v prevádzke vyzerá správne.
  '.woff2': 'font/woff2',
};

/** Presmerovania z netlify.toml, aby test nebežal na inom nastavení než ostro. */
function readRedirects() {
  const toml = fs.readFileSync(path.join(REPO, 'netlify.toml'), 'utf8');
  const out = [];
  const re = /\[\[redirects\]\][^[]*?from\s*=\s*"([^"]+)"[^[]*?to\s*=\s*"([^"]+)"[^[]*?status\s*=\s*(\d+)/g;
  let m;
  while ((m = re.exec(toml))) out.push({ from: m[1], to: m[2], status: Number(m[3]) });
  return out;
}

/**
 * Pravidlo pre danú cestu, vrátane hviezdičky (`/danubra/*` → `/app/:splat`).
 * Bez nej by test presmerovanie starých odkazov vôbec neoveril.
 */
function matchRedirect(redirects, rel) {
  for (const r of redirects) {
    if (r.from === rel) return { ...r, to: r.to.replace(':splat', '') };
    if (r.from.endsWith('/*')) {
      const base = r.from.slice(0, -1);                 // "/danubra/*" → "/danubra/"
      if (rel.startsWith(base)) {
        return { ...r, to: r.to.replace(':splat', rel.slice(base.length)) };
      }
    }
  }
  return null;
}

function serve(redirects) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let rel = decodeURIComponent(req.url.split('?')[0]);

      const r = matchRedirect(redirects, rel);
      if (r) {
        if (r.status >= 300 && r.status < 400) {
          res.writeHead(r.status, { Location: r.to });
          return res.end();
        }
        rel = r.to;   // prepis (200) — adresa sa nemení
      }
      // Netlify servíruje index.html pre adresár.
      if (rel.endsWith('/')) rel += 'index.html';

      const file = path.join(REPO, rel);
      if (!file.startsWith(REPO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); return res.end('nenájdené');
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(fs.readFileSync(file));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

let passed = 0, failed = 0;
function ok(c, msg, extra) {
  if (c) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.log(`  ✗ ${msg}${extra ? '\n    ' + extra : ''}`); }
}

console.log('Prehliadač');

(async () => {
  const exe = findChromium();
  if (!exe) {
    console.log('Prehliadačový test preskočený — Chromium sa nenašiel.');
    console.log('\n0 prešlo, 0 padlo (preskočené)');
    process.exit(0);
  }

  const redirects = readRedirects();
  const { server, port } = await serve(redirects);
  const base = `http://127.0.0.1:${port}`;
  // Vstupná adresa je koreň — presne to, čo si človek napíše do prehliadača.
  const url = `${base}/`;
  const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });

  try {
    // ── Appka sa spustí a niečo ukáže ─────────────────────────────────────
    {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(String(e.message || e)));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1500);

      const state = await page.evaluate(() => ({
        text: (document.body.innerText || '').trim(),
        loginHidden: document.getElementById('login-screen').hidden,
        hasDanubra: typeof window.Danubra === 'object',
      }));

      ok(errors.length === 0, 'pri načítaní nie je ani jedna chyba', errors.join('; '));
      ok(state.hasDanubra, 'appka sa zaregistrovala');
      // Toto je ten test, ktorý stubovaný smoke chytiť nevie.
      ok(state.text.length > 0, 'stránka nie je prázdna',
        `body.innerText je prázdny — biela stránka`);
      ok(!state.loginHidden, 'prihlasovacia obrazovka je viditeľná');
      ok(state.text.includes('Prihlásiť sa'), 'a dá sa na nej prihlásiť');
      await page.close();
    }

    // ── Každá vstupná adresa musí fungovať ────────────────────────────────
    // Koreň, adresár bez lomky aj priama cesta. Keď sa relatívne cesty
    // vyhodnotia o úroveň vyššie, stránka je biela a nič to nepovie.
    for (const entry of ['/', '/app', '/app/', '/app/index.html']) {
      const page = await browser.newPage();
      const notFound = [];
      page.on('response', r => { if (r.status() === 404) notFound.push(r.url()); });
      await page.goto(base + entry, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1200);
      const text = (await page.evaluate(() => (document.body.innerText || '').trim()));

      ok(text.includes('Prihlásiť sa'), `adresa „${entry}" appku zobrazí`,
        notFound.length ? `404: ${notFound.slice(0, 3).map(u => u.replace(base, '')).join(', ')}` : 'prázdna stránka');
      ok(notFound.length === 0, `adresa „${entry}" nemá ani jeden 404`,
        notFound.slice(0, 5).map(u => u.replace(base, '')).join(', '));
      await page.close();
    }

    // ── Staré odkazy musia fungovať ──────────────────────────────────────
    // Appka bývala v /danubra/. Ten odkaz má človek v záložkách, v histórii
    // aj v poslanej správe — a keď spadne na „Page not found", vyzerá to, že
    // appka je preč. Presne to sa stalo hneď po premenovaní.
    for (const entry of ['/danubra', '/danubra/', '/danubra/index.html']) {
      const page = await browser.newPage();
      const notFound = [];
      page.on('response', r => { if (r.status() === 404) notFound.push(r.url()); });
      await page.goto(base + entry, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1200);
      const text = (await page.evaluate(() => (document.body.innerText || '').trim()));

      ok(/\/app\//.test(page.url()), `starý odkaz „${entry}" skončí v appke`,
        `skončil som na ${page.url().replace(base, '') || '/'}`);
      ok(text.includes('Prihlásiť sa'), `a „${entry}" naozaj zobrazí appku`,
        notFound.length ? `404: ${notFound.slice(0, 3).map(u => u.replace(base, '')).join(', ')}` : text.slice(0, 60));
      await page.close();
    }

    // ── Koreň musí fungovať aj bez presmerovaní od Netlify ───────────────
    // Presmerovanie z `netlify.toml` je rýchlejšie, lebo sa vybaví na hrane
    // siete. Spoľahnúť sa naň ale nedá: Netlify raz deploy spracoval bez
    // presmerovaní (hlásenie „No redirect rules processed", hoci sa
    // `netlify.toml` medzi commitmi nezmenil) a koreň spadol na Internal
    // Server Error — appka bola nasadená a v poriadku, len sa k nej nedalo
    // dostať.
    //
    // Preto sa tu servíruje **bez** presmerovaní a koreň musí človeka do
    // appky pustiť aj tak, cez statický `index.html` v koreni repozitára.
    {
      const bare = await serve([]);                 // žiadne presmerovania
      const bareUrl = `http://127.0.0.1:${bare.port}`;
      const page = await browser.newPage();
      const notFound = [];
      page.on('response', r => { if (r.status() === 404) notFound.push(r.url()); });

      await page.goto(bareUrl + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1500);
      const text = (await page.evaluate(() => (document.body.innerText || '').trim()));
      const where = page.url();

      ok(/\/app\/?$/.test(where), 'koreň pustí do appky aj bez presmerovaní',
        `skončil som na ${where.replace(bareUrl, '') || '/'}`);
      ok(text.includes('Prihlásiť sa'), 'a naozaj sa zobrazí prihlásenie',
        notFound.length ? `404: ${notFound.slice(0, 3).map(u => u.replace(bareUrl, '')).join(', ')}` : text.slice(0, 80));

      await page.close();
      bare.server.close();
    }

    // ── Zlyhaný dotaz sa nesmie tváriť ako prázdna tabuľka ────────────────
    // „Žiadni pracovníci" a „nepodarilo sa spojiť s databázou" sú dve úplne
    // rôzne správy. Keby appka ukázala prvú namiesto druhej, človek by sa
    // rozhodoval podľa dát, ktoré nikdy nedorazili.
    {
      const page = await browser.newPage();
      await page.addInitScript(() => {
        window.__failQueries = true;
      });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1200);
      // Podstrčíme chybu do DB.list a vykreslíme obrazovku znova.
      const text = await page.evaluate(async () => {
        DB.list = async (table) => {
          const err = { message: 'TypeError: Failed to fetch' };
          DB._note(table, err);
          return { data: null, error: err };
        };
        Danubra.user = { email: 'test@danubra.eu' };
        document.getElementById('app').hidden = false;
        Danubra.route = 'workers';
        Danubra.renderRoute();
        await new Promise(r => setTimeout(r, 900));
        return (document.getElementById('view').innerText || '').trim();
      });

      ok(text.includes('nenačítala'), 'zlyhaný dotaz sa ohlási');
      ok(text.includes('neznamená, že záznamy nemáte'),
        'a povie, že prázdno neznamená prázdno');
      ok(text.includes('danubra_workers'), 'aj ktorá tabuľka zlyhala');
      await page.close();
    }

    // ── Spadnutá obrazovka nenechá prázdno ────────────────────────────────
    {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1200);
      const text = await page.evaluate(async () => {
        Danubra.views.workers = () => { throw new Error('umelá chyba obrazovky'); };
        Danubra.user = { email: 'test@danubra.eu' };
        document.getElementById('app').hidden = false;
        Danubra.route = 'workers';
        Danubra.renderRoute();
        await new Promise(r => setTimeout(r, 500));
        return (document.getElementById('view').innerText || '').trim();
      });

      ok(text.includes('nepodarilo zobraziť'), 'spadnutá obrazovka to povie');
      ok(text.includes('umelá chyba obrazovky'), 'aj s textom chyby');
      ok(text.includes('Späť na prehľad'), 'a ponúkne cestu von');
      await page.close();
    }

    // ── Keď chýba knižnica, appka to povie ────────────────────────────────
    // Blokátor reklám, firemná sieť, výpadok — nech je príčina akákoľvek,
    // človek musí vidieť text, nie bielu plochu.
    {
      const page = await browser.newPage();
      await page.route('**/vendor/supabase-js*.js', r => r.abort());
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(800);
      const text = (await page.evaluate(() => (document.body.innerText || '').trim()));

      ok(text.length > 0, 'bez knižnice stránka nezostane biela');
      ok(text.includes('nespustila'), 'a povie, že sa appka nespustila');
      ok(text.includes('supabase-js'), 'aj čo presne chýba');
      ok(text.includes('Načítať znova'), 'a ponúkne, čo skúsiť');
      await page.close();
    }

    // ── Keď zlyhá štart, appka to tiež povie ──────────────────────────────
    {
      const page = await browser.newPage();
      await page.addInitScript(() => {
        document.addEventListener('DOMContentLoaded', () => {
          if (window.Danubra) {
            window.Danubra.init = async () => { throw new Error('test chyby pri štarte'); };
          }
        }, true);
      });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(800);
      const text = (await page.evaluate(() => (document.body.innerText || '').trim()));

      ok(text.includes('nespustila'), 'chyba pri štarte sa ukáže, nezostane biela');
      ok(text.includes('test chyby pri štarte'), 'aj s textom chyby');
      await page.close();
    }

    // ── Appka nevisí na cudzom serveri ────────────────────────────────────
    // Keby ju zhodilo to, že je nedostupný unpkg alebo iná cudzia doména,
    // bola by to tá istá chyba znova.
    {
      const page = await browser.newPage();
      const external = [];
      await page.route('**/*', (route) => {
        const u = route.request().url();
        if (!u.startsWith(`http://127.0.0.1:${port}`) && !u.startsWith('data:')) {
          external.push(u);
          return route.abort();
        }
        route.continue();
      });
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1500);
      const text = (await page.evaluate(() => (document.body.innerText || '').trim()));

      ok(text.includes('Prihlásiť sa'),
        'appka sa spustí aj bez prístupu na cudzie servery',
        `zablokované: ${external.slice(0, 4).join(', ')}`);
      // Písma sú jediné, čo smie chýbať — bez nich sa použije systémové.
      const scripts = external.filter(u => u.endsWith('.js'));
      ok(scripts.length === 0, 'žiadny skript sa neťahá z cudzieho servera',
        scripts.join(', '));
      await page.close();
    }

    // ── Každá obrazovka sa otvorí ────────────────────────────────────────
    // Testy inak načítavajú knižnice cez `require`, kde sa globálne názvy
    // neprepisujú. Chyba, keď si dve knižnice vezmú to isté meno, preto
    // existuje **len v prehliadači** — a takto sa prejavila: tlač faktúry
    // padala na „DanubraDocs.invoice is not a function", hoci `npm test`
    // bol celý zelený.
    {
      const page = await browser.newPage();
      const chyby = [];
      let kde = 'štart';
      page.on('pageerror', e => chyby.push(`${kde}: ${e.message}`));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1200);

      // Bez dát, ale s prihláseným človekom — ide o to, či sa obrazovka
      // vôbec poskladá, nie čo je na nej.
      await page.evaluate(() => {
        DB.list = async () => ({ data: [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
      });

      const routes = await page.evaluate(() =>
        Danubra.allNav().map(x => x[0]).filter(r => Danubra.routeAvailable(r)));
      ok(routes.length >= 15, `dá sa prejsť ${routes.length} obrazoviek`);

      for (const r of routes) {
        kde = r;
        await page.evaluate((x) => Danubra.go(x), r);
        await page.waitForTimeout(220);
      }
      ok(chyby.length === 0, 'žiadna obrazovka nespadne',
        chyby.slice(0, 4).join('\n    '));

      // Dokumenty sú to, čo bolo rozbité — každý sa musí dať vykresliť.
      kde = 'dokumenty';
      const docs = await page.evaluate(() => {
        const out = {};
        const sup = { name: 'Firma', iban: 'SK1' }, cli = { name: 'Klient' };
        const skus = (n, f) => {
          try { const h = f(); out[n] = h && h.length > 500 ? 'ok' : 'prázdne'; }
          catch (e) { out[n] = e.message; }
        };
        skus('faktúra', () => DanubraPapers.invoice(
          { invoice: { invoice_number: '1', total: 100 }, items: [], client: cli, supplier: sup }));
        skus('ponuka', () => DanubraPapers.quote(
          { quote: { quote_number: '1', title: 'T', charge_rate: 30, headcount: 2, hours_per_month: 160 },
            client: cli, supplier: sup }));
        skus('zmluva', () => DanubraPapers.werkvertrag(
          { contract: { contract_number: '1', title: 'T', price_model: 'fixed',
            fixed_price: 1000, scope: 'S' }, client: cli, supplier: sup }));
        skus('potvrdenie objednávky', () => DanubraPapers.orderConfirmation(
          { order: { order_number: '1' }, client: cli, accommodation: {}, supplier: sup }));
        skus('výzva na platbu', () => DanubraPapers.paymentRequest(
          { order: { order_number: '1' }, client: cli, supplier: sup, dueDate: '2026-10-01' }));
        skus('pokyny na ubytovanie', () => DanubraPapers.handover(
          { order: { order_number: '1' }, client: cli, data: {}, supplier: sup }));
        skus('potvrdenie majiteľovi', () => DanubraPapers.ownerConfirmation(
          { order: { order_number: '1' }, accommodation: {}, persons: [], supplier: sup }));
        return out;
      });
      const zle = Object.entries(docs).filter(([, v]) => v !== 'ok');
      ok(zle.length === 0, `každý dokument sa vykreslí (${Object.keys(docs).length})`,
        zle.map(([k, v]) => `${k}: ${v}`).join(', '));

      await page.close();
    }

    // ── Vysvetlivky ───────────────────────────────────────────────────────
    // Text je v `lib/explain.js` a testuje sa zvlášť. Tu ide o to, či sa okno
    // naozaj otvorí a či v ňom to „prečo" aj dole vidieť — je to posledná
    // sekcia a práve tá, kvôli ktorej to celé je.
    {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(900);

      const out = await page.evaluate(() => {
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        Help.open('card.money');
        const card = document.querySelector('#ui-modal .modal-card');
        const heads = [...document.querySelectorAll('#ui-modal .hx-sec h4')]
          .map(h => h.textContent.trim());
        return {
          text: card ? card.innerText : '',
          heads,
          btn: Help.btn('screen.workers').length,
          nic: Help.btn('nieco-cudzie').length,
        };
      });

      ok(out.text.length > 400, 'vysvetlivka sa otvorí a má čo povedať',
        `${out.text.length} znakov`);
      ok(out.heads.some(h => h.includes('Čo to je')), 'je v nej „čo to je"');
      ok(out.heads.some(h => h.includes('Ako sa to počíta')), 'aj „ako sa to počíta"');
      ok(out.heads.some(h => h.includes('Prečo je to takto')), 'aj „prečo je to takto"');
      ok(out.btn > 0, 'obrazovka má tlačidlo „?"');
      ok(out.nic === 0, 'a k neznámej téme sa tlačidlo nevykreslí vôbec');

      // Register: jedno miesto, kde je vidieť všetko naraz.
      const idx = await page.evaluate(() => {
        UI.closeModal();
        Help.index();
        return document.querySelectorAll('#ui-modal .hx-item').length;
      });
      ok(idx >= 30, `register ponúka všetky vysvetlivky (${idx})`);
      await page.close();
    }

    // ── Nasadenie bez dokladov ────────────────────────────────────────────
    // Pravidlo drží trigger v databáze (migrácia 033), ale človek sa o ňom má
    // dozvedieť pri výbere človeka, nie až chybou po vyplnení deviatich polí.
    // Tento test overuje presne to, čo sa nedá overiť bez prehliadača:
    // že sa blokátor v okne naozaj vykreslí, že neponúka výnimku tam, kde
    // nepomôže, a že zapísaná výnimka ho odomkne.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const dnes = new Date().toISOString().slice(0, 10);
        const DATA = {
          subcontracts: [{ id: 'sc1', title: 'Stavba Ulm', work_type: 'construction',
            status: 'active', date_from: dnes, partner_id: 'p1' }],
          partners: [{ id: 'p1', name: 'GU Ulm GmbH', country: 'DE' }],
          workers: [{ id: 'w1', full_name: 'Bez dokladov', status: 'ready',
            legal_form: 'szco', regulated_trade: false }],
          worker_documents: [],
          assignments: [], overrides: [],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const res = {};
        return (async () => {
          await Sub.load();
          Sub.addAsg('sc1');
          const card = document.querySelector('#ui-modal .modal-card');
          res.stop = card.innerText.includes('Takto to nepustím');
          res.a1 = card.innerText.includes('Formulár A1');
          res.ovr = card.innerText.includes('Chcem to povoliť aj tak');
          res.risk = card.innerText.includes('Zoll');

          // Koordinátor výnimku nedostane — právo má len administrátor.
          Danubra.me = { role: 'coordinator', active: true };
          document.getElementById('asg-blocker').innerHTML =
            Sub.asgBlockerHtml('sc1', 'w1', dnes);
          res.koord = !document.getElementById('asg-blocker').innerText
            .includes('Chcem to povoliť aj tak');
          res.komu = document.getElementById('asg-blocker').innerText
            .includes('len administrátor');
          Danubra.me = { role: 'admin', active: true };

          // Zapísaná výnimka blokátor odomkne.
          Sub.overrides = [
            { id: 'o1', entity_type: 'worker', entity_id: 'w1', rule_key: 'missing_a1',
              reason: 'A1 je podané, klient tlačí.' },
            { id: 'o2', entity_type: 'worker', entity_id: 'w1', rule_key: 'missing_document',
              reason: 'A1 je podané, klient tlačí.' },
            { id: 'o3', entity_type: 'worker', entity_id: 'w1', rule_key: 'missing_trade_licence',
              reason: 'A1 je podané, klient tlačí.' },
            { id: 'o4', entity_type: 'worker', entity_id: 'w1', rule_key: 'missing_contract',
              reason: 'A1 je podané, klient tlačí.' },
          ];
          document.getElementById('asg-blocker').innerHTML =
            Sub.asgBlockerHtml('sc1', 'w1', dnes);
          const po = document.getElementById('asg-blocker').innerText;
          res.odomkne = po.includes('Nič neblokuje');
          res.vidno = po.includes('povolené výnimkou');
          UI.closeModal();
          return res;
        })();
      });

      ok(out.stop, 'nasadenie bez dokladov okno zastaví');
      ok(out.a1, 'a povie, že chýba A1');
      ok(out.ovr, 'administrátorovi ponúkne výnimku');
      ok(out.risk, 'aj s tým, čo tým riskuje');
      ok(out.koord, 'koordinátorovi výnimku neponúkne');
      ok(out.komu, 'ale povie mu, kto ju povoliť môže');
      ok(out.odomkne, 'zapísaná výnimka nasadenie odomkne');
      ok(out.vidno, 'a zostane vidieť, že to prešlo výnimkou');
      ok(chyby.length === 0, 'pri tom nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }







    // ── Zaškolenie za hodinu ──────────────────────────────────────────────
    // Zadanie: „posadím tam hocikoho a za hodinu vie robiť kvalitné nábory."
    // Podstatná je posledná časť — cvičný hovor. Testuje sa to, čo by inak
    // ticho pokazilo celé zaškolenie: keby appka ukázala samé dobré odpovede,
    // človek sa naučí kývať, prejde a appka mu povie, že môže volať.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const DATA = {
          trades: [{ key: 'trockenbau', name_sk: 'Sadrokartonár', name_de: 'Trockenbauer' }],
          screening_questions: Array.from({ length: 8 }, (_, i) => ({
            id: `q${i}`, trade_key: 'trockenbau', question_sk: `Otázka ${i}?`,
            good_answer: `Dobrá odpoveď ${i}`, red_flag_answer: `Zlá odpoveď ${i}`,
            weight: 2, active: true })),
          trade_basics: [{ code: 'polier', title: 'Kto je Polier',
            body: 'Majster stavby.', sort_order: 1, active: true }],
          recruitment_plans: [], candidates: [], subcontracts: [], ads: [],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        try { localStorage.removeItem('danubra_onboarding'); } catch {}

        const res = {};
        return (async () => {
          Hire.loaded = false; Hire.learn = false; Learn.loaded = false;
          Danubra.go('hiring');
          await new Promise(r => setTimeout(r, 400));
          res.vyzva = document.getElementById('view').innerText.replace(/\s+/g, ' ');

          Learn.open();
          await new Promise(r => setTimeout(r, 400));
          res.cesta = document.getElementById('view').innerText.replace(/\s+/g, ' ');
          res.krokov = document.getElementById('view').querySelectorAll('.flow-step').length;

          // Cvičný hovor
          Learn.save({ trade: 'trockenbau' });
          Learn.go('practice');
          await new Promise(r => setTimeout(r, 300));
          res.kola = Learn.practice.deck.length;
          res.dobrych = Learn.practice.deck.filter(x => x.accept).length;
          res.predOdhalenim = document.getElementById('view').innerText.replace(/\s+/g, ' ');

          // Rozhodni zle a over, že to appka povie
          const prve = Learn.practice.deck[0];
          Learn.answerPractice(!prve.accept);
          await new Promise(r => setTimeout(r, 250));
          res.poZlom = document.getElementById('view').innerText.replace(/\s+/g, ' ');

          // Prejdi celé cvičenie so správnymi odpoveďami
          Learn.startPractice();
          await new Promise(r => setTimeout(r, 150));
          while (Learn.practice.i < Learn.practice.deck.length) {
            Learn.answerPractice(Learn.practice.deck[Learn.practice.i].accept);
            Learn.nextPractice();
          }
          await new Promise(r => setTimeout(r, 250));
          res.zaver = document.getElementById('view').innerText.replace(/\s+/g, ' ');
          return res;
        })();
      });

      ok(out.vyzva.includes('Ste tu prvýkrát'),
        'nábor ponúkne zaškolenie tomu, kto ním neprešiel', out.vyzva.slice(0, 160));
      ok(out.vyzva.includes('Hodina'), 'a povie, koľko to zaberie');
      ok(out.krokov === 5, 'zaškolenie má päť krokov', `${out.krokov}`);
      ok(out.cesta.includes('Cvičný hovor'), 'vrátane cvičného hovoru');
      ok(out.cesta.includes('zostáva 60 minút'), 'a koľko času zostáva',
        out.cesta.slice(0, 200));

      ok(out.kola === 8, 'cvičný hovor má osem kôl', `${out.kola}`);
      ok(Math.abs(out.dobrych - 4) <= 1,
        'polovica odpovedí je dobrá a polovica zlá — inak sa človek naučí kývať',
        `dobrých ${out.dobrych} z ${out.kola}`);
      ok(out.predOdhalenim.includes('Kandidát odpovie'),
        'ukáže sa odpoveď kandidáta');
      ok(out.predOdhalenim.includes('Beriem to')
        && out.predOdhalenim.includes('zbystrím'),
        'a človek sa rozhoduje, či ju prijíma');
      ok(!out.predOdhalenim.includes('Rozhodli ste správne'),
        'pred rozhodnutím appka neprezradí odpoveď');
      ok(out.poZlom.includes('Toto bolo inak'),
        'pri zlom rozhodnutí to appka povie');

      ok(out.zaver.includes('100 %'), 'na konci je výsledok',
        out.zaver.slice(0, 200));
      ok(out.zaver.includes('vyrovnane'), 'aj to, ako človek posudzuje');
      ok(chyby.length === 0, 'pri tom nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Jedno miesto na nábor ─────────────────────────────────────────────
    // Nábor bol rozsypaný na šesť položiek v menu a kto naberal, musel
    // vedieť, na ktorej má byť. „Nábor" je teraz vstup: čo treba teraz,
    // čo beží, koho hľadám — a odtiaľ sa chodí na zvyšok.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const davno = new Date(Date.now() - 45 * 60000).toISOString();
        const DATA = {
          recruitment_plans: [{ id: 'p1', title: 'Murári na Stuttgart', trade_key: 'murar',
            headcount: 4, status: 'active', city: 'Stuttgart', offer_rate: 17, client_rate: 27 }],
          trades: [{ key: 'murar', name_sk: 'Murár', active: true }],
          screening_questions: [],
          candidates: [
            { id: 'c1', full_name: 'Róbert Slávik', status: 'new', received_at: davno, ad_id: 'ad1' },
            { id: 'c2', full_name: 'Dávid Urban', status: 'contacted',
              received_at: davno, first_contact_at: davno },
          ],
          subcontracts: [],
          ads: [{ id: 'ad1', title: 'Murári Stuttgart FB', channel: 'facebook', active: true },
            { id: 'ad2', title: 'Zvárači rezerva', channel: 'portal', active: true }],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        return (async () => {
          Hire.loaded = false;
          Danubra.go('hiring');
          await new Promise(r => setTimeout(r, 500));
          const v = document.getElementById('view');
          return {
            text: v.innerText.replace(/\s+/g, ' '),
            html: v.innerHTML,
            // Názov položky, bez čísla kroku pred ním.
            menu: [...document.querySelectorAll('#sidebar-nav .nav-item .nav-text')]
              .map(x => x.textContent.trim()).filter(Boolean),
            zalozky: [...v.querySelectorAll('.subtabs .subtab .subtab-txt b')]
              .map(x => x.textContent.trim()),
            zalozkaTeraz: (v.querySelector('.subtabs .subtab.active .subtab-txt b') || {}).textContent,
            // A či sa cez záložku naozaj prepne — vrátane toho, že sa zvýrazní
            // tá, na ktorej človek stojí.
            poKliku: await (async () => {
              v.querySelector('.subtabs .subtab[data-key=candidates]')?.click();
              await new Promise(r => setTimeout(r, 400));
              const w = document.getElementById('view');
              return {
                nadpis: (w.querySelector('.page-title') || {}).textContent || '',
                aktivna: ((w.querySelector('.subtabs .subtab.active .subtab-txt b') || {}).textContent || '').trim(),
                menu: [...document.querySelectorAll('#sidebar-nav .nav-item.active .nav-text')]
                  .map(x => x.textContent.trim()),
              };
            })(),
          };
        })();
      });

      // Appka má povedať jednu vec, ktorá sa má spraviť teraz — veľkým
      // písmom a s jedným veľkým tlačidlom. Nie zoznam, z ktorého si človek
      // vyberá sám.
      ok(out.text.includes('Zavolajte — Róbert Slávik'),
        'navrchu je jedna vec, ktorá sa má spraviť teraz', out.text.slice(0, 200));
      ok(out.text.includes('Čaká už 45 min'), 'a ako dlho ten človek čaká');
      ok(out.text.includes('Cieľ je ozvať sa do desiatich minút'),
        'aj to, prečo to horí');
      ok(out.html.includes('Guide.continueCall'), 'tlačidlo vedie rovno do hovoru');
      // Meno je vo vete „čo teraz" a ako odkaz pri fáze, ku ktorej patrí.
      // Na tlačidle nie — tam by to bola tá istá vec tretí raz.
      ok((out.text.match(/Róbert Slávik/g) || []).length === 2,
        'meno je vo vete navrchu a ako odkaz pri fáze', String((out.text.match(/Róbert Slávik/g) || []).length));
      ok(!/<button[^>]*btn[^>]*>[^<]*Róbert Slávik/.test(out.html),
        'na tlačidle meno nie je');
      ok(/class="flow-item[^"]*"[\s\S]{0,400}Danubra\.open\('candidate'/.test(out.html),
        'pri fáze je odkaz, ktorý otvorí kandidáta');
      ok(/Danubra\.open\('plan'/.test(out.html), 'a pri potrebe odkazy na náborové plány');
      ok(out.html.includes('flow-hot'), 'a nad desať minút je to zvýraznené');

      // Päť krokov pod tým: kde v tom reťazci sme.
      ok((out.html.match(/class="flow-step/g) || []).length === 5,
        'pod tým je päť krokov reťazca');
      ok(out.text.includes('z 5 fáz hotových'), 'a koľko z nich je hotových');
      ok(out.html.includes('is-now'), 'ten, ktorý je na rade, je zvýraznený');
      // Plán je riadok zoznamu: remeslo menom a „0 z 4 nabraných" (nie kľúč „murar × 4").
      ok(out.text.includes('Murár') && /0 z 4 nabraných/.test(out.text) && !/murar ×/.test(out.text),
        'plán ukazuje názov remesla, nie kľúč',
        out.text.slice(0, 300));
      ok(/id="dl-nabor"/.test(out.html) && /class="dl-row[^"]*" role="row" data-dl-row="p1"/.test(out.html),
        'náborové plány sú zoznam s filtrami (DataList), plán je v ňom riadok');
      ok(out.html.includes("Danubra.go('trades')") && out.html.includes("Danubra.go('candidates')"),
        'a odtiaľto sa dá ísť na zvyšok náboru');

      // Nábor je záložka **Ľudí** — v menu sú štyri miesta (Dnes, Zákazky,
      // Ľudia, Peniaze). Kandidáti, Inzeráty a Zápisy sú záložky vedľa neho.
      ok(out.menu.some(x => x.startsWith('Ľudia')) && !out.menu.some(x => x.startsWith('Nábor')),
        'nábor je pod Ľuďmi, nie samostatne v menu',
        out.menu.join(' | '));
      ok(!out.menu.some(x => x.startsWith('Kandidáti') || x.startsWith('Inzeráty')
        || x.startsWith('Zápisy') || x.startsWith('Partie')),
        'kandidáti, inzeráty, zápisy ani partie už v menu nie sú',
        out.menu.join(' | '));
      // Inzercia a výdavky (bývalé „Marketing") je tam piata: je to to isté
      // rozhodnutie — kde inzerovať a koľko to stojí.
      ok(out.zalozky.join(',') === 'Živnostníci,Nábor,Kandidáti,Inzeráty,Zápisy,Partie',
        'sú to záložky Ľudí', out.zalozky.join(','));
      ok((out.zalozkaTeraz || '').trim() === 'Nábor',
        'a je vidieť, na ktorej práve stojím', out.zalozkaTeraz);
      ok(/Kandidáti/.test(out.poKliku.nadpis), 'klik na záložku prepne obrazovku',
        out.poKliku.nadpis);
      ok(out.poKliku.aktivna === 'Kandidáti', 'a zvýrazní sa tá, na ktorej stojím',
        out.poKliku.aktivna);
      ok(out.poKliku.menu.join(',') === 'Ľudia',
        'v ľavom menu pritom zostanú zvýraznení Ľudia — je to stále to isté miesto',
        out.poKliku.menu.join(','));
      ok(chyby.length === 0, 'pri tom nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Obrazovka kandidátov ──────────────────────────────────────────────
    // Pri štarte vyzerala ako rozbitá: kanban s piatimi stĺpcami, z toho
    // štyri prázdne, to isté tlačidlo dvakrát a metriky svietiace pomlčkou
    // a nulou — akoby appka merala a vyšla jej nula, pritom ešte nie je
    // z čoho počítať.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const DATA = {
          candidates: [
            { id: 'c1', full_name: 'Róbert Slávik', status: 'new', received_at: '2026-10-01' },
            { id: 'c2', full_name: 'Dávid Urban', status: 'new', received_at: '2026-10-01' },
          ],
          candidate_checks: [],
          ads: [{ id: 'ad1', title: 'Sadrokartonári Stuttgart', channel: 'facebook' }],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const res = {};
        return (async () => {
          Cand.loaded = false; Cand.view_ = null;
          Danubra.go('candidates');
          await new Promise(r => setTimeout(r, 500));
          const v = document.getElementById('view');
          res.text = v.innerText.replace(/\s+/g, ' ');
          res.html = v.innerHTML;
          res.kanbanov = v.querySelectorAll('.kanban-col').length;
          res.cta = (res.html.match(/Guide\.startCall\(\)/g) || []).length
            + (document.getElementById('page-actions')
              ? (document.getElementById('page-actions').innerHTML.match(/Guide\.startCall/g) || []).length
              : 0);
          // Zoznam je DataList: obaja čakajú na telefonát, takže ich prepínač nechá.
          res.riadkov = v.querySelectorAll('#dl-kandidati .dl-row').length;
          res.cakaNaTel = (v.querySelector('#dl-kandidati .dl-row .dl-col-prisiel') || {}).textContent || '';
          DataList.set('kandidati', 'caka', true);
          res.poPrepinaci = v.querySelectorAll('#dl-kandidati .dl-row').length;
          DataList.set('kandidati', 'q', 'Urban');
          res.poHladani = [...v.querySelectorAll('#dl-kandidati .dl-row .dl-col-meno b')].map(b => b.textContent.trim());
          DataList.reset('kandidati');

          // S dostatkom ľudí v procese má kanban zmysel a zapne sa sám.
          Cand.items = Array.from({ length: 7 }, (_, i) => ({
            id: `x${i}`, full_name: `Človek ${i}`, status: 'contacted', received_at: '2026-10-01' }));
          Danubra.renderRoute();
          await new Promise(r => setTimeout(r, 300));
          res.kanbanovVela = document.getElementById('view').querySelectorAll('.kanban-col').length;
          // Kanban kreslí tie isté riadky, aké prepustia filtre zoznamu.
          res.kartPred = document.querySelectorAll('#cand-kanban .kanban-card').length;
          DataList.set('kandidati', 'q', 'Človek 3');
          res.kartPo = document.querySelectorAll('#cand-kanban .kanban-card').length;
          return res;
        })();
      });

      ok(out.cta === 1, 'tlačidlo „Zdvihol som telefón" je na obrazovke raz', `${out.cta}×`);
      ok(out.kanbanov === 0, 'pri dvoch kandidátoch sa kanban nekreslí',
        `${out.kanbanov} stĺpcov`);
      ok(out.kanbanovVela > 0, 'pri siedmich sa zapne sám', `${out.kanbanovVela} stĺpcov`);
      ok(out.riadkov === 2, 'kandidáti sú riadky zoznamu s filtrami', `${out.riadkov} riadkov`);
      ok(/čaká na telefonát/.test(out.cakaNaTel), 'v riadku je vidieť, kto čaká na telefonát', out.cakaNaTel);
      ok(out.poPrepinaci === 2, 'prepínač „Čaká na prvý telefonát" ich nechá', `${out.poPrepinaci}`);
      ok(out.poHladani.join(',') === 'Dávid Urban', 'hľadanie nechá len hľadaného', out.poHladani.join(','));
      ok(out.kartPred === 7 && out.kartPo === 1, 'filter zoznamu platí aj pre kanban',
        `${out.kartPred} → ${out.kartPo}`);
      ok(out.text.includes('zatiaľ nemeriame'),
        'prázdna metrika povie, že sa ešte nemeria');
      ok(!out.text.includes('konverzia 0 %'),
        'a nikde nesvieti konverzia 0 %', out.text.slice(0, 200));
      ok(out.html.includes('kpi-word'),
        'veta v metrike nemá veľkosť čísla, aby sa nezalomila');
      ok(out.text.includes('väzba vzniká pri hovore'),
        'pri neznámom pôvode sa povie, kde tá väzba vzniká');
      ok(chyby.length === 0, 'pri tom nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Ľudia a Inzeráty: zoznamy s filtrami ──────────────────────────────
    // „Všetky zoznamy prehľadnejšie a hlavne všade filtre." Ľudia majú v riadku
    // všetkých šesť papierov, čo horí je hore a odkaz z Prehľadu („komu chýba
    // GDPR") otvorí zoznam už vyfiltrovaný.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const sken = { storage_path: 'docs/x.pdf', status: 'valid', valid_from: '2026-01-01' };
        const DATA = {
          workers: [
            { id: 'w1', full_name: 'Jozef Malý', status: 'deployed', legal_form: 'szco', profession: 'murar', city: 'Nitra' },
            { id: 'w2', full_name: 'Anna Veselá', status: 'ready', legal_form: 'szco', profession: 'maliar', city: 'Trnava', hourly_cost: 21 },
            { id: 'w3', full_name: 'Milan Starý', status: 'inactive', legal_form: 'szco', profession: 'murar', city: 'Nitra' },
          ],
          worker_documents: [
            { id: 'd1', worker_id: 'w2', kind: 'gdpr', ...sken },
            { id: 'd2', worker_id: 'w2', kind: 'contract', ...sken },
            { id: 'd3', worker_id: 'w2', kind: 'a1', ...sken, valid_to: '2099-01-01' },
            { id: 'd4', worker_id: 'w2', kind: 'trade_licence', ...sken },
            { id: 'd5', worker_id: 'w2', kind: 'id_card', ...sken },
            { id: 'd6', worker_id: 'w1', kind: 'contract', valid_from: '2026-01-01', storage_path: null, file_url: null },
          ],
          assignments: [{ id: 'a1', worker_id: 'w1', subcontract_id: 'sc1', status: 'active' }],
          subcontracts: [{ id: 'sc1', title: 'Stavba Ulm', status: 'active' }],
          crews: [], overrides: [], work_orders: [],
          ads: [
            { id: 'ad1', title: 'Murári Ulm', channel: 'facebook', active: true },
            { id: 'ad2', title: 'Maliari jar', channel: 'portal', active: false },
          ],
          v_ad_performance: [{ id: 'ad1', candidates: 3, contacted: 1, hired: 0 }],
          trades: [], recruitment_plans: [],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        DB.signedDocUrls = async () => new Map();
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        try { localStorage.clear(); } catch {}

        const res = {};
        const view = document.getElementById('view');
        const mena = () => [...view.querySelectorAll('#dl-ludia .dl-row .dl-col-meno b')].map(b => b.textContent.trim());
        return (async () => {
          Wrk.loaded = false; Wrk.openId = null;
          Danubra.route = 'workers';
          await Danubra.views.workers.call(Danubra, view);
          res.poradie = mena();
          res.hori = !!view.querySelector('.dl-row[data-dl-row="w1"].is-hot');
          res.papierov = view.querySelectorAll('.dl-row[data-dl-row="w2"] .pl-doc').length;
          res.w2ok = view.querySelectorAll('.dl-row[data-dl-row="w2"] .pl-doc.is-ok').length;
          res.w2idle = view.querySelectorAll('.dl-row[data-dl-row="w2"] .pl-doc.is-idle').length;
          res.zmluvaBezSkenu = !!view.querySelector('.dl-row[data-dl-row="w1"] .pl-doc.is-scan');
          res.nasadeny = (view.querySelector('.dl-row[data-dl-row="w1"] .dl-col-zakazka') || {}).textContent || '';

          // Prepínač „Pripravený na nasadenie" — kliknutím, ako to spraví človek.
          view.querySelector('#dl-ludia [data-dl-a="tog"][data-k="volny"]').click();
          res.pripraveni = mena();
          DataList.reset('ludia');

          // Odkaz z Prehľadu: „komu chýba súhlas GDPR" (neaktívni sa nerátajú).
          Wrk.filters.doc = 'nogdpr';
          await Danubra.views.workers.call(Danubra, view);
          res.bezGdpr = mena();
          res.cip = (view.querySelector('#dl-ludia .dl-chips') || {}).textContent || '';
          res.cip = res.cip.replace(/\s+/g, ' ');

          // Klik na riadok otvorí kartu človeka.
          DataList.reset('ludia');
          view.querySelector('.dl-row[data-dl-row="w2"] .dl-col-remeslo').click();
          res.profil = Wrk.openId;
          // Profil sa dokreslí (dotiahne si účet) — až potom ďalej.
          await new Promise(r => setTimeout(r, 400));
          Wrk.openId = null;

          // Inzeráty: predvolene len bežiace, „Všetky" ukáže aj dobehnuté.
          Ads.loaded = false;
          Danubra.route = 'ads';
          await Danubra.views.ads.call(Danubra, view);
          const inz = () => [...view.querySelectorAll('#dl-inzeraty .dl-row .dl-col-nazov b')].map(b => b.textContent.trim());
          res.bezia = inz();
          res.caka = (view.querySelector('#dl-inzeraty .dl-row .dl-col-reakcie') || {}).textContent || '';
          DataList.set('inzeraty', 'stav', '');
          res.vsetky = inz();
          return res;
        })();
      });

      ok(out.poradie[0] === 'Jozef Malý', 'čo horí je hore: človek na stavbe bez papierov',
        out.poradie.join(', '));
      ok(out.poradie[out.poradie.length - 1] === 'Milan Starý', 'neaktívni sú na konci', out.poradie.join(', '));
      ok(out.hori, 'a jeho riadok je označený ako horiaci');
      ok(out.papierov === 6 && out.w2ok === 5 && out.w2idle === 1,
        'v riadku je šesť papierov (aj A1, živnosť, totožnosť); objednávka bez stavby nie je chyba',
        `${out.papierov} papierov, ${out.w2ok} v poriadku, ${out.w2idle} netreba teraz`);
      ok(out.zmluvaBezSkenu, 'zapísaná zmluva bez skenu je vidieť ako „bez skenu"');
      ok(/Stavba Ulm/.test(out.nasadeny), 'pri človeku je zákazka, kde je nasadený', out.nasadeny);
      ok(out.pripraveni.join(',') === 'Anna Veselá', 'filter „Pripravený na nasadenie" nechá toho, kto môže ísť',
        out.pripraveni.join(','));
      ok(out.bezGdpr.join(',') === 'Jozef Malý', 'odkaz z Prehľadu ukáže len ľudí bez súhlasu GDPR',
        out.bezGdpr.join(','));
      ok(/Papiere: Chýba súhlas GDPR/.test(out.cip), 'a v čipoch je vidieť, prečo', out.cip);
      ok(out.profil === 'w2', 'klik na riadok otvorí kartu človeka', String(out.profil));
      ok(out.bezia.join(',') === 'Murári Ulm', 'inzeráty: predvolene len bežiace', out.bezia.join(','));
      ok(/2 čakajú na telefonát/.test(out.caka), 'pri inzeráte je vidieť, koľkí čakajú na telefonát', out.caka);
      ok(out.vsetky.length === 2, 'filter „Všetky" ukáže aj dobehnuté', out.vsetky.join(','));
      ok(chyby.length === 0, 'pri tom nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Krátky hovor a plný pohovor ───────────────────────────────────────
    // Cieľ je ozvať sa do desiatich minút. Keď sa začne dvadsaťminútovým
    // pohovorom, k tretiemu človeku sa náborár v ten deň nedostane.
    //
    // Druhá vec, ktorú to stráži: záver hovoru nesmie povedať dve veci naraz.
    // Prvá verzia ukazovala hore „100 % — Ísť na overenie" a pod tým
    // „Zavolať neskôr, zatiaľ to nie je jasné", lebo sa do rozhodnutia
    // podal zlý objekt.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        DB.list = async () => ({ data: [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        Guide.ads = [{ id: 'ad1', title: 'Sadrokartonári Stuttgart FB',
          channel: 'facebook', trade_key: 'trockenbau', rate_offered: 18, active: true }];
        Guide.trades = [{ key: 'trockenbau', name_sk: 'Sadrokartonár' }];
        Guide.plans = []; Guide.subcontracts = []; Guide.partners = [];
        Guide.chips = [
          { id: 1, segment: 'trade', label: 'Vie rozteč profilov', polarity: 'plus', weight: 3, active: true },
          { id: 2, segment: 'trade', label: 'Pozná Q2 a Q3', polarity: 'plus', weight: 3, active: true },
          { id: 3, segment: 'legal', label: 'Má aktívnu živnosť', polarity: 'plus', weight: 3, active: true },
          { id: 4, segment: 'legal', label: 'Nemá A1 a nechce ho', polarity: 'flag', weight: 3, active: true },
          { id: 5, segment: 'logistics', label: 'Vie nastúpiť', polarity: 'plus', weight: 2, active: true },
          { id: 6, segment: 'money', label: 'Sadzba sedí', polarity: 'plus', weight: 2, active: true },
          { id: 7, segment: 'intro', label: 'Predstavil som firmu', polarity: 'plus', weight: 1, active: true },
          { id: 8, segment: 'verify', label: 'Vie meno Poliera', polarity: 'plus', weight: 2, active: true },
        ];
        Guide.questions = [
          { id: 'q1', trade_key: 'trockenbau', phase: 'phone', question_sk: 'Rozteč?',
            good_answer: '62,5 cm', weight: 3, active: true },
        ];
        Guide.loaded = true; Guide.setup = true;
        Guide.cand = null; Guide.ad = null; Guide.trade = null; Guide.mode = 'quick';

        const res = {};
        Guide.open();
        Guide.pickAd('ad1');
        res.start = document.getElementById('guide').innerText;

        // Krátky hovor je jedna obrazovka, nie šesť.
        Guide.cand = { id: 'c1', full_name: 'Jozef Malý', ad_id: 'ad1' };
        Guide.trade = { key: 'trockenbau', name_sk: 'Sadrokartonár' };
        Guide.setup = false; Guide.ticked = new Map();
        Guide.segments = Guide.buildSegments('trockenbau', 'ad1');
        res.kratkySegmentov = Guide.segments.length;
        res.kratkyPolia = Guide.segments[0].chips.map(c => c.segment);
        // Hovor je jedna obrazovka: čo povedať, na čo sa opýtať, overenie remesla.
        Guide.mode = 'quick'; Guide.segIndex = 0; Guide.answers = new Map(); Guide.notes = new Map();
        Guide.render();
        res.hovor = document.getElementById('guide').innerText.replace(/\s+/g, ' ');

        // Plný pohovor má častí viac.
        Guide.mode = 'full';
        res.plnySegmentov = Guide.buildSegments('trockenbau', 'ad1').length;
        Guide.mode = 'quick';

        // Záver: hodnotenie hore a rozhodnutie pod ním si nesmú odporovať.
        Guide.segments = Guide.buildSegments('trockenbau', 'ad1');
        for (const id of [1, 2, 3, 5, 6]) Guide.ticked.set(id, Guide.chips.find(c => c.id === id));
        Guide.segIndex = Guide.segments.length;
        Guide.render();
        res.zaver = document.getElementById('guide').innerText.replace(/\s+/g, ' ');

        // Vylučujúca vec prebije aj vysoké skóre.
        Guide.ticked.set(4, Guide.chips.find(c => c.id === 4));
        Guide.render();
        res.sVlajkou = document.getElementById('guide').innerText.replace(/\s+/g, ' ');

        // Odborná otázka sa dá ohodnotiť — ide do skóre aj do tabuľky odpovedí.
        Guide.ticked = new Map(); Guide.answers = new Map(); Guide.segIndex = 0;
        let ulozene = null;
        DB.from = () => ({ upsert: async (row) => { ulozene = row; return { error: null }; } });
        const kroky = Guide.steps(Guide.segments[0]);
        const iq = kroky.findIndex(k => k.key === 'db:q1');
        res.odbornaKrok = iq;
        Guide.qStep = { quick: iq }; Guide.render();
        res.odbornaText = document.getElementById('guide').innerText.replace(/\s+/g, ' ');
        Guide.answer('quick', 'db:q1', 0);
        res.odbornaSkore = Guide.scoreItems().map(x => `${x.id}:${x.polarity}:${x.weight}`);
        res.ulozene = ulozene;
        Guide.close(true);
        return res;
      });

      ok(!out.start.includes('Plný pohovor') && out.start.includes('Začať hovor'),
        'pred hovorom sa nič nevyberá — hovor je jeden', out.start.slice(0, 200));
      ok(/Povedzte mu/.test(out.hovor) && /Opýtajte sa/.test(out.hovor) && /Ukončiť hovor/.test(out.hovor),
        'hovor je jedna obrazovka: povedzte mu, opýtajte sa, ukončiť', out.hovor.slice(0, 200));
      ok(/Robí sa na živnosť/.test(out.hovor) && /Faktúru vystavujete/.test(out.hovor) && /A1 ako živnostník/.test(out.hovor),
        'ponuka sedí so zmluvami: živnosť, vlastná faktúra, A1 ako živnostník');
      ok(/Máte živnosť\?/.test(out.hovor) && !/turnus/i.test(out.hovor) && !/Podrobný pohovor|Plný pohovor/.test(out.hovor),
        'otázky sú jadro podľa konceptu a pohovor je len jeden');

      ok(out.kratkySegmentov === 1, 'krátky hovor je jedna obrazovka',
        `${out.kratkySegmentov}`);
      ok(!out.kratkyPolia.includes('intro') && !out.kratkyPolia.includes('verify'),
        'bez úvodu a overovania — na to je plný pohovor', out.kratkyPolia.join(','));
      ok(['trade', 'legal', 'logistics', 'money'].every(k => out.kratkyPolia.includes(k)),
        'ale remeslo, papiere, termín aj peniaze tam sú', out.kratkyPolia.join(','));
      ok(out.plnySegmentov > out.kratkySegmentov,
        'plný pohovor má častí viac', `${out.plnySegmentov} vs ${out.kratkySegmentov}`);

      ok(out.zaver.includes('Čo nasleduje') && out.zaver.includes('rámcovú zmluvu o dielo'),
        'záver povie, čo nasleduje: preveriť, doklady, zmluva a objednávka');
      ok(!out.zaver.includes('Zavolať neskôr'),
        'pri vysokom skóre sa nehovorí „zavolať neskôr"', out.zaver.slice(0, 200));
      ok(out.sVlajkou.includes('Nepokračovať'),
        'vylučujúca vec prebije aj vysoké skóre');
      ok(!out.sVlajkou.includes('Pokračovať plným pohovorom'),
        'a vtedy sa plný pohovor neponúka');
      ok(out.odbornaKrok >= 0, 'odborná otázka je v hovore ako krok, nielen na čítanie');
      ok(/Odpovedal dobre.*Čiastočne.*Zle \/ nevie/.test(out.odbornaText),
        'pri nej sa dá vybrať dobre / čiastočne / zle', out.odbornaText.slice(0, 200));
      ok(out.odbornaText.includes('62,5 cm'), 'a je pri nej vidieť, čo chceme počuť');
      ok(out.odbornaSkore.join() === 'db:q1:plus:3', 'dobrá odpoveď na kľúčovú otázku ide do skóre',
        out.odbornaSkore.join());
      ok(out.ulozene && out.ulozene.question_id === 'q1' && out.ulozene.rating === 2
        && out.ulozene.candidate_id === 'c1', 'hodnotenie sa uloží ku kandidátovi',
        JSON.stringify(out.ulozene));
      ok(chyby.length === 0, 'pri tom nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Remeslo ako lekcia a skúšanie ─────────────────────────────────────
    // Nábor nerobí stavbár. Toto je obrazovka, z ktorej sa má človek naučiť
    // remeslo — takže sa testuje presne to: že sa dá otvoriť, že sekcie idú
    // v poradí na čítanie, a že skúšanie **neukáže odpoveď skôr**, než si ju
    // človek premyslí. Odhalená odpoveď vopred znamená, že si prečíta
    // riešenie a bude si myslieť, že ho vedel.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        DB.list = async () => ({ data: [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        Trades.loaded = true;
        Trades.trades = [
          { key: 'trockenbau', name_sk: 'Sadrokartonár', name_de: 'Trockenbauer',
            lohngruppe: 'LG2', summary: 'Najžiadanejšie remeslo.',
            day_in_life: 'Ráno sa vymeria čiara.',
            vocab: [{ de: 'Ständerwerk', sk: 'nosný rošt', note: 'Kostra priečky.' }],
            work_scope: ['montáž priečok'], materials: ['GKB'], tools: ['skrutkovač'],
            standards: ['Q2 — bežný štandard'], daily_output: '25–35 m²',
            certificates: ['živnostenský list'], red_flags: ['nevie rozteč'],
            pay_note: 'Najtvrdšia konkurencia o ľudí.',
            rate_worker_min: 16, rate_worker_max: 20,
            rate_client_min: 26, rate_client_max: 32 },
          { key: 'montaznik', name_sk: 'Montážnik', name_de: 'Monteur',
            summary: 'Montuje hotové diely.', rate_worker_min: 15.9, rate_worker_max: 18,
            rate_client_min: 25, rate_client_max: 29 },
        ];
        Trades.questions = Array.from({ length: 6 }, (_, i) => ({
          id: `q${i}`, trade_key: 'trockenbau', question_sk: `Otázka číslo ${i}?`,
          good_answer: `Správna odpoveď ${i}`, red_flag_answer: `Zbystri ${i}`,
          kind: 'knowledge', weight: 1, sort_order: i, active: true }));
        Trades.basics = [{ code: 'polier', title: 'Kto je Polier',
          body: 'Majster stavby.', sort_order: 1, active: true }];

        const res = {};
        return (async () => {
          Danubra.go('trades');
          await new Promise(r => setTimeout(r, 300));
          Trades.setTab('trades');
          await new Promise(r => setTimeout(r, 200));
          const zoznam = document.getElementById('view');
          res.karty = zoznam.querySelectorAll('.trade-card').length;
          res.zoznamText = zoznam.innerText.replace(/\s+/g, ' ');

          Trades.open('trockenbau');
          await new Promise(r => setTimeout(r, 300));
          const v = document.getElementById('view');
          res.nadpisy = [...v.querySelectorAll('.lesson-card .card-title')]
            .map(x => x.textContent.trim());
          res.lekcia = v.innerText.replace(/\s+/g, ' ');
          res.hash = location.hash;

          // Skúšanie: odpoveď sa nesmie ukázať skôr, než si ju človek vyžiada.
          Trades.startQuiz('trockenbau');
          await new Promise(r => setTimeout(r, 250));
          const q1 = document.getElementById('quiz').innerText;
          res.predOdhalenim = q1;
          Trades.revealQuiz();
          await new Promise(r => setTimeout(r, 200));
          res.poOdhaleni = document.getElementById('quiz').innerText;
          const prva = Trades.quiz.deck[0].id;
          Trades.nextQuiz(true);
          await new Promise(r => setTimeout(r, 200));
          res.dalsia = Trades.quiz.deck[Trades.quiz.i].id !== prva;
          res.znovaSkryte = !document.getElementById('quiz').innerText.includes('Čo chcem počuť');
          res.skore = Trades.quiz.hit;

          Trades.closeLesson();
          await new Promise(r => setTimeout(r, 250));
          res.hashPoZavreti = location.hash;
          return res;
        })();
      });

      ok(out.karty === 2, 'remeslá sú karty, nie riadky', `našiel som ${out.karty}`);
      ok(out.zoznamText.includes('6 otázok'), 'na karte je počet otázok');
      ok(out.zoznamText.includes('0 otázok'),
        'a nula sa skloňuje správne — „0 otázok", nie „0 otázky"');
      ok(out.zoznamText.includes('15,90'), 'sadzba má desatinnú čiarku, nie bodku',
        out.zoznamText.slice(0, 160));

      const cakane = ['Čo to je', 'Deň na stavbe', 'Slovíčka, ktoré budete počuť',
        'Čo na stavbe robí', 'S čím pracuje', 'Čím pracuje — vlastné náradie',
        'Podľa čoho sa to meria', 'Koľko toho za deň spraví', 'Čo musí doložiť',
        'Podľa čoho spoznáte, že to nerobil', 'Peniaze'];
      ok(out.nadpisy.join('|') === cakane.join('|'),
        'lekcia ide v poradí na čítanie a peniaze sú na konci',
        out.nadpisy.join(', '));
      ok(out.lekcia.includes('Ständerwerk'), 'slovíčka sú v lekcii');
      ok(out.lekcia.includes('12 z 12'), 'je vidieť, koľko z príručky je hotové');
      ok(out.lekcia.includes('Kto je Polier'), 'a čo platí na každej stavbe');
      ok(out.hash.includes('#/trades/trockenbau'),
        'na remeslo sa dá poslať odkaz', out.hash);

      ok(!out.predOdhalenim.includes('Čo chcem počuť'),
        'odpoveď sa pred premyslením neukáže');
      ok(out.predOdhalenim.includes('Otázka 1 z 6'), 'ale je vidieť, kde v balíčku som');
      ok(out.poOdhaleni.includes('Čo chcem počuť'), 'po vyžiadaní sa odpoveď ukáže');
      ok(out.poOdhaleni.includes('Pri čom zbystriť'), 'aj to, pri čom zbystriť');
      ok(out.dalsia, 'ďalšia otázka je iná než prvá');
      ok(out.znovaSkryte, 'a jej odpoveď je zase skrytá');
      ok(out.skore === 1, 'čo si človek povie, že vedel, sa počíta');
      ok(out.hashPoZavreti === '#/trades', 'zavretím sa vrátiš na zoznam');
      ok(chyby.length === 0, 'pri tom nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Zmluva ────────────────────────────────────────────────────────────
    // Zmluva nemala náhľad ani sken a editovať sa dalo sedem polí. Toto
    // overuje presne to, čo sa bez prehliadača otestovať nedá: že tie polia
    // sú vidieť **aj v detaile**, nielen vo formulári — lebo to bola tá istá
    // chyba, akú mal checklist a doklady.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        DB.list = async () => ({ data: [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        Con.loaded = true;
        Con.partners = [{ id: 'p1', name: 'Vogel GmbH', ust_idnr: 'DE811234567' }];
        Con.items = [{ id: 'c1', contract_number: 'ZML-1', partner_id: 'p1',
          title: 'Trockenbau', kind: 'werkvertrag', status: 'signed',
          scope: 'Montage.', site_name: 'Wohnpark', site_city: 'Stuttgart',
          date_from: '2026-10-01', date_to: '2027-03-31',
          price_model: 'hourly', charge_rate: 31.5, payment_terms_days: 30,
          retention_pct: 5, warranty_months: 48, notice_days: 30,
          contact_name: 'Herr Vogel', contact_email: 'vogel@bau.de',
          signed_at: '2026-09-20', storage_path: null }];
        Con.amendments = [{ id: 'a1', contract_id: 'c1', amendment_number: 'Dodatok č. 1',
          field: 'charge_rate', old_value: '31.5', new_value: '33',
          reason: 'Zdražel materiál.', created_at: '2026-11-01', signed_at: null }];

        Con.detail('c1');
        // Sumy formátuje Intl a medzera pred € je pevná (U+00A0), nie
        // obyčajná. Porovnávať text s pevnou medzerou znamená hľadať znak,
        // ktorý sa nedá napísať — tak sa všetky medzery zrovnajú.
        const norm = (x) => x.replace(/\s+/g, ' ').trim();
        const t = norm(document.querySelector('#ui-modal .modal-card').innerText);
        const html = document.querySelector('#ui-modal .modal-card').innerHTML;

        // Podpísaná zmluva: chránené polia sa needitujú vôbec.
        Con.form('c1');
        const poliaPodpisanej = [...document.querySelectorAll('#con-form [name]')]
          .map(x => x.name);

        // Koncept: editovať sa dá všetko.
        Con.items.push({ ...Con.items[0], id: 'c2', status: 'draft' });
        Con.form('c2');
        const poliaKonceptu = [...document.querySelectorAll('#con-form [name]')]
          .map(x => x.name);
        UI.closeModal();
        return { t, html, poliaPodpisanej, poliaKonceptu };
      });

      ok(out.t.includes('Stuttgart'), 'miesto plnenia je v detaile');
      ok(out.t.includes('31,50 € / h'), 'cena je naformátovaná');
      // Na hodnotu samu sa spoľahnúť nedá — „5 %" je aj vo vete pod tým.
      // Test musí hľadať riadok s názvom, inak nechytí, že políčko zmizlo.
      ok(/<span>Zádržné<\/span><strong>5(\s|&nbsp;)?%/.test(out.html),
        'zádržné má v detaile vlastný riadok', out.html.slice(0, 0));
      ok(/<span>Záruka<\/span><strong>48 mes/.test(out.html), 'aj záruka');
      ok(/<span>Výpovedná lehota<\/span><strong>30 dní/.test(out.html),
        'aj výpovedná lehota');
      ok(out.t.includes('vogel@bau.de'), 'aj kontakt na odberateľa');
      // Fakturuje sa vždy po hodinách — upozornenie „prepni na pevnú cenu" je preč.
      ok(!out.t.includes('prepni to na pevnú cenu'),
        'pri hodinovej cene sa už neozýva upozornenie (vždy po hodinách)');
      ok(out.t.includes('33,00 € / h'), 'dodatok ukazuje sumu, nie surové „33"');
      ok(out.t.includes('Prišiel podpísaný'), 'nepodpísaný dodatok sa dá podpísať');
      ok(out.html.includes('Con.uploadScan'), 'sken originálu sa dá nahrať');
      ok(out.html.includes('Con.document'), 'a zmluva sa dá otvoriť ako dokument');

      for (const f of ['site_name', 'price_model',
        'charge_rate', 'retention_pct', 'warranty_months', 'notice_days',
        'penalty_note', 'contact_name', 'contact_email', 'contact_phone']) {
        ok(out.poliaKonceptu.includes(f), `formulár má pole „${f}"`);
      }
      // Na podpísanej zmluve sa dohodnuté podmienky needitujú vôbec — nie
      // „zakázané po kliknutí", ale rovno bez možnosti písať.
      for (const f of ['charge_rate', 'fixed_price', 'unit_price', 'retention_pct',
        'date_to']) {
        ok(!out.poliaPodpisanej.includes(f),
          `na podpísanej zmluve sa „${f}" needituje`);
      }
      ok(out.poliaPodpisanej.includes('site_name'),
        'ale miesto plnenia sa doplniť dá — to nie je dohodnutá podmienka');
      ok(chyby.length === 0, 'pri tom nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Nové pravidlo úloh ────────────────────────────────────────────────
    // Zoznam tabuliek aj stĺpcov dáva databáza, takže formulár sa bez nej
    // nevykreslí správne — a práve to sa bez prehliadača otestovať nedá.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const FIELDS = {
          danubra_worker_documents: [
            { column_name: 'valid_to', data_type: 'date', kind: 'date' },
            { column_name: 'valid_from', data_type: 'date', kind: 'date' },
            { column_name: 'kind', data_type: 'text', kind: 'filter' },
          ],
          danubra_invoices: [
            { column_name: 'due_date', data_type: 'date', kind: 'date' },
            { column_name: 'invoice_number', data_type: 'text', kind: 'label' },
          ],
        };
        DB.list = async () => ({ data: [], error: null });
        DB.count = async () => 0;
        DB.rpc = async (fn, args) => {
          if (fn === 'rule_tables') {
            return { data: ['danubra_worker_documents', 'danubra_invoices'], error: null };
          }
          if (fn === 'rule_fields') return { data: FIELDS[args.p_table] || [], error: null };
          if (fn === 'preview_task_rule') {
            return { data: { count: 3, samples: ['Obnoviť a1 — končí 06.09.2026'] },
              error: null, _args: args };
          }
          return { data: null, error: null };
        };
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        return (async () => {
          Tsk.loaded = false;
          await Tsk.load();
          await Tsk.ruleForm();
          const card = () => document.querySelector('#ui-modal .modal-card');
          const res = {};
          res.otvorene = !!document.getElementById('rule-form');
          res.tabulky = [...document.querySelectorAll('[name=source_table] option')]
            .map(o => o.textContent.trim());
          res.datumy = [...document.querySelectorAll('#rule-date-field option')]
            .map(o => o.value);

          // Zmena tabuľky musí prebrať stĺpce — inak by ostal stĺpec,
          // ktorý v novej tabuľke neexistuje.
          document.querySelector('[name=source_table]').value = 'danubra_invoices';
          await Tsk.ruleChanged();
          res.poZmene = [...document.querySelectorAll('#rule-date-field option')]
            .map(o => o.value);

          // Skúška naprázdno.
          document.querySelector('[name=task_title_template]').value = 'Skontrolovať {label}';
          await Tsk.tryRule();
          res.skuska = document.getElementById('rule-try').innerText;

          // Neplatný kľúč musí byť vidieť hneď, nie až po uložení.
          document.querySelector('[name=key]').value = 'Zlý Kľúč';
          await Tsk.ruleChanged();
          res.problem = document.getElementById('rule-problems').innerText;

          UI.closeModal();
          return res;
        })();
      });

      ok(out.otvorene, 'formulár nového pravidla sa otvorí');
      ok(out.tabulky.includes('doklad pracovníka'),
        'tabuľky sú po slovensky', out.tabulky.join(', '));
      ok(out.datumy.includes('valid_to'), 'ponúka dátumové stĺpce z databázy');
      ok(out.poZmene.includes('due_date') && !out.poZmene.includes('valid_to'),
        'po zmene tabuľky sa stĺpce preberú', out.poZmene.join(', '));
      ok(out.skuska.includes('3'), 'skúška naprázdno povie, koľko úloh vznikne');
      ok(out.skuska.includes('Obnoviť a1'), 'a ukáže, ako budú vyzerať');
      ok(out.problem.toLowerCase().includes('kľúč'),
        'neplatný kľúč je vidieť hneď', out.problem.slice(0, 80));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Úlohy: agenda podľa času ──────────────────────────────────────────
    // Moje · Všetky · Nepriradené z používateľov appky, rýchle zapísanie
    // Enterom, sekcie podľa času, odškrtnutie s „Vrátiť" a na telefóne nič
    // netečie do boku.
    for (const size of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
      const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const D = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
        const members = [
          { id: 'm1', user_id: 'test', full_name: 'Štefan Varga', email: 's@firma.sk', role: 'admin', active: true },
          { id: 'm2', user_id: 'u2', full_name: 'Jana Kováčová', email: 'j@firma.sk', role: 'coordinator', active: true },
          { id: 'm3', user_id: 'u3', full_name: 'Stará Kolegyňa', email: 'x@firma.sk', role: 'coordinator', active: false },
        ];
        const DATA = {
          members,
          tasks: [
            { id: 'a', title: 'Po termíne moja', status: 'open', priority: 'high', due_date: D(-6), assigned_name: 'Štefan', source: 'cron' },
            { id: 'b', title: 'Dnes moja', status: 'in_progress', priority: 'normal', due_date: D(0), assigned_name: 'Štefan Varga' },
            { id: 'c', title: 'Zajtra Janina', status: 'open', priority: 'normal', due_date: D(1), assigned_name: 'Jana Kováčová' },
            { id: 'd', title: 'Nepriradená bez termínu', status: 'open', priority: 'normal', due_date: null },
            { id: 'e', title: 'Starého mena', status: 'open', priority: 'normal', due_date: D(3), assigned_name: 'Michaela' },
            { id: 'f', title: 'Zrušená moja', status: 'cancelled', priority: 'normal', due_date: D(-2), assigned_name: 'Štefan' },
            { id: 'g', title: 'Hotová moja', status: 'done', priority: 'normal', due_date: D(-1), assigned_name: 'Štefan',
              done_at: new Date().toISOString() },
          ],
        };
        const inserted = [], updated = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        DB.insert = async (t, row) => { inserted.push([t, row]); return { data: { id: 'new', ...row }, error: null }; };
        DB.update = async (t, id, patch) => { updated.push([t, id, patch]); return { data: null, error: null }; };
        Danubra.user = { id: 'test', email: 's@firma.sk' };
        Danubra.members = members;
        Danubra.me = members[0];
        try { localStorage.removeItem('danubra_task_me_id'); } catch {}
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        Danubra._buildNav();

        Tsk.loaded = false;
        Tsk.filters = { status: 'active', scope: null, q: '', sort: 'prio', dir: 1 };
        await Danubra.go('tasks');
        await new Promise(r => setTimeout(r, 300));
        const res = {};
        const titles = () => [...document.querySelectorAll('.tk-row .c-title b')].map(b => b.textContent.trim());
        const secs = () => [...document.querySelectorAll('.tk-sec:not(.tk-sec-fold) .tk-sec-l')].map(s => s.textContent.trim());
        res.seg = [...document.querySelectorAll('.tk-seg')].map(b => [b.textContent.replace(/\s+/g, ' ').trim(), b.classList.contains('on')]);
        res.moje = titles();
        res.sekcieMoje = secs();
        res.cipy = document.querySelector('.tk-sum').innerText.replace(/\s+/g, ' ');
        res.prepinaceKolegov = [...document.querySelectorAll('.tk-colleague option')].map(o => o.textContent.trim());
        res.siroke = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        res.kurzor = getComputedStyle(document.querySelector('.tk-row')).cursor;

        Tsk.setScope('all');
        await new Promise(r => setTimeout(r, 200));
        res.vsetky = titles();
        res.sekcieVsetky = secs();
        res.mimo = [...document.querySelectorAll('.tk-who-n.is-out')].map(x => x.textContent.trim());

        // Rýchle zapísanie: Enter založí úlohu na mňa s termínom zo slova.
        const inp = document.getElementById('tk-quick');
        inp.value = 'Zavolať Hofmannovi zajtra !';
        inp.form.requestSubmit();
        await new Promise(r => setTimeout(r, 300));
        res.vlozene = inserted.find(x => x[0] === 'tasks');

        // Odškrtnutie a „Vrátiť".
        updated.length = 0;
        document.querySelector('.tk-row[data-id="c"] .tk-check').click();
        await new Promise(r => setTimeout(r, 600));
        res.hotovo = updated.find(x => x[0] === 'tasks' && x[1] === 'c');
        res.toast = document.getElementById('toast').innerText;
        const vratit = document.querySelector('#toast .toast-act');
        if (vratit) vratit.click();
        await new Promise(r => setTimeout(r, 300));
        res.vratene = updated.filter(x => x[0] === 'tasks' && x[1] === 'c').pop();

        // Priradenie z menu pri krúžku — len používatelia appky.
        const menu = document.querySelector('.tk-row[data-id="d"] .tk-who');
        menu.open = true;
        res.ponuka = [...menu.querySelectorAll('.tk-pop-i span')].map(s => s.textContent.trim());
        updated.length = 0;
        [...menu.querySelectorAll('.tk-pop-i')].find(b => b.textContent.includes('Jana')).click();
        await new Promise(r => setTimeout(r, 300));
        res.priradene = updated.find(x => x[0] === 'tasks' && x[1] === 'd');

        // Detail sa otvorí a riešiteľ sa vyberá z používateľov.
        Tsk.detail('e');
        res.detail = !!document.querySelector('#ui-modal .td-grid');
        res.detailMena = [...document.querySelectorAll('#ui-modal .tk-pick-i span')].map(s => s.textContent.trim());
        UI.closeModal();
        return res;
      });

      const w = size.width;
      ok(out.seg[0] && out.seg[0][0].startsWith('Moje') && out.seg[0][1],
        `Úlohy (${w}): predvolene „Moje"`, JSON.stringify(out.seg));
      ok(JSON.stringify(out.moje) === JSON.stringify(['Po termíne moja', 'Dnes moja']),
        `Úlohy (${w}): v „Moje" sú moje aktívne úlohy (aj so starým krstným menom), bez zrušenej a hotovej`,
        out.moje.join(' | '));
      ok(JSON.stringify(out.sekcieMoje) === JSON.stringify(['Po termíne', 'Dnes']),
        `Úlohy (${w}): sekcie podľa času, prázdne skryté`, out.sekcieMoje.join(', '));
      ok(/1 po termíne/.test(out.cipy) && /1 dnes/.test(out.cipy), `Úlohy (${w}): súhrn v čipoch`, out.cipy);
      ok(out.prepinaceKolegov.some(x => x.startsWith('Jana Kováčová'))
        && !out.prepinaceKolegov.some(x => x.startsWith('Stará')) && out.prepinaceKolegov.some(x => x.startsWith('Michaela')),
        `Úlohy (${w}): kolegovia z používateľov appky, neaktívni nie, meno mimo appky zvlášť`, out.prepinaceKolegov.join(', '));
      ok(JSON.stringify(out.sekcieVsetky) === JSON.stringify(['Po termíne', 'Dnes', 'Zajtra', 'Tento týždeň', 'Bez termínu']),
        `Úlohy (${w}): „Všetky" — sekcie v poradí`, out.sekcieVsetky.join(', '));
      ok(!out.vsetky.includes('Zrušená moja') && !out.vsetky.includes('Hotová moja'),
        `Úlohy (${w}): zrušené a hotové zoznam nezahlcujú`);
      ok(out.mimo.some(x => x.startsWith('Michaela')), `Úlohy (${w}): meno mimo appky je označené`);
      ok(out.vlozene && out.vlozene[1].title === 'Zavolať Hofmannovi' && out.vlozene[1].priority === 'high'
        && out.vlozene[1].status === 'open' && out.vlozene[1].assigned_name === 'Štefan Varga'
        && out.vlozene[1].assigned_to === 'test' && out.vlozene[1].due_date > new Date().toISOString().slice(0, 9),
        `Úlohy (${w}): Enter založí úlohu na mňa, „zajtra" a „!" sa rozpoznajú`, JSON.stringify(out.vlozene));
      ok(out.hotovo && out.hotovo[2].status === 'done', `Úlohy (${w}): krúžok odškrtne`, JSON.stringify(out.hotovo));
      ok(/Hotovo/.test(out.toast) && /Vrátiť/.test(out.toast), `Úlohy (${w}): v hlásení je „Vrátiť"`, out.toast);
      ok(out.vratene && out.vratene[2].status === 'open', `Úlohy (${w}): „Vrátiť" vráti stav`, JSON.stringify(out.vratene));
      ok(out.ponuka.includes('Jana Kováčová') && !out.ponuka.includes('Stará Kolegyňa') && !out.ponuka.includes('Michaela'),
        `Úlohy (${w}): priradiť sa dá len aktívnemu používateľovi`, out.ponuka.join(', '));
      ok(out.priradene && out.priradene[2].assigned_name === 'Jana Kováčová' && out.priradene[2].assigned_to === 'u2',
        `Úlohy (${w}): priradenie zapíše meno aj používateľa`, JSON.stringify(out.priradene));
      ok(out.detail && out.detailMena.some(x => x.startsWith('Michaela')) && out.detailMena.includes('Nikto'),
        `Úlohy (${w}): detail ukáže meno mimo appky a výber z používateľov`, out.detailMena.join(', '));
      ok(out.siroke <= 2, `Úlohy (${w}): nič netečie do boku`, `${out.siroke} px`);
      ok(out.kurzor === 'pointer', `Úlohy (${w}): riadok sa tvári klikateľne`);
      ok(chyby.length === 0, `Úlohy (${w}): nič nespadne`, chyby.slice(0, 3).join('; '));
      await ctx.close();
    }

    // ── Telefón ───────────────────────────────────────────────────────────
    // Hodiny a výkaz sa zapisujú na stavbe, teda na telefóne. Keď sa stránka
    // posúva do boku, nedá sa to používať vôbec: pri každom ťahu prstom
    // odskočí obsah a spodné menu ujde mimo obrazovku.
    //
    // Presne to sa dialo na Úlohách: prepínač stavov mal `width:max-content`
    // bez stropu, roztiahol **celý dokument** na 635 px namiesto 390 a spodné
    // menu, ktoré je `position:fixed` cez šírku dokumentu, sa roztiahlo s ním.
    // V CSS bolo dvadsaťpäť `@media` pravidiel, takže to vyzeralo vyriešene —
    // na skutočnej šírke to nikto neotvoril.
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
        isMobile: true, hasTouch: true,
      });
      const page = await ctx.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      await page.evaluate(() => {
        DB.list = async () => ({ data: [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
      });

      const routes = await page.evaluate(() =>
        Danubra.allNav().map(x => x[0]).filter(r => Danubra.routeAvailable(r)));

      const siroke = [];
      for (const r of routes) {
        await page.evaluate((x) => Danubra.go(x), r);
        await page.waitForTimeout(160);
        const o = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          okno: document.documentElement.clientWidth,
          // Čo presne pretieklo — bez toho sa to hľadá po jednom prvku.
          kto: [...document.querySelectorAll('#app *')]
            .filter((el) => {
              const b = el.getBoundingClientRect();
              return b.width && b.height
                && b.right - document.documentElement.clientWidth > 2
                && getComputedStyle(el).position !== 'fixed';
            })
            .map(el => `${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]}`)
            .slice(0, 3),
        }));
        if (o.scroll > o.okno + 2) siroke.push(`${r}: ${o.scroll}px (${o.kto.join(', ')})`);
      }
      ok(siroke.length === 0, `žiadna obrazovka sa na telefóne neposúva do boku (${routes.length})`,
        siroke.slice(0, 4).join('\n    '));

      // Na čo sa klepá prstom, musí byť dosť veľké. Odporúčanie je 44 px;
      // 40 je minimum, pod ktoré appka nesmie ísť.
      const male = await page.evaluate(() => {
        Danubra.go('timesheets');
        return new Promise((res) => setTimeout(() => {
          // Hodiny sú zoznam (DataList): fajka a archív v riadku sú `.ts-btn`.
          const out = [...document.querySelectorAll('.row-acts .btn, .ts-acts .ts-btn')]
            .map(b => b.getBoundingClientRect())
            .filter(r => r.width < 40 || r.height < 40).length;
          res(out);
        }, 300));
      });
      ok(male === 0, 'tlačidlá v riadku sa dajú trafiť prstom', `${male} je menších než 40 px`);

      // Výkaz má dvanásť stĺpcov a na telefóne sa doň pozerá cez okienko
      // široké ako dlaň. Keď sa posunie do boku, meno musí zostať vidieť —
      // inak človek nevie, čí riadok práve číta.
      const meno = await page.evaluate(() => {
        // Výkaz sa bez partie nevykreslí — bez dát by test nemal čo merať.
        const DATA = {
          crews: [{ id: 'c1', name: 'Partia Nitra', status: 'active' }],
          crew_members: [{ crew_id: 'c1', worker_id: 'w1', role: 'leader' },
            { crew_id: 'c1', worker_id: 'w2', role: 'member' }],
          workers: [{ id: 'w1', full_name: 'Ján Novák' }, { id: 'w2', full_name: 'Peter Kováč' }],
          subcontracts: [{ id: 'sc1', title: 'Wohnpark', contract_number: 'ZAK-1',
            site_city: 'Stuttgart', partner_id: 'p1', status: 'active' }],
          partners: [{ id: 'p1', name: 'Vogel GmbH' }],
          hour_sheets: [],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        // Výkaz si hodiny nedoťahuje cez `DB.list`, ale reťazeným dotazom.
        // Bez neho obrazovka zostane na „Načítavam…" a test by meral prázdno.
        const q = new Proxy({}, { get: (_t, k) =>
          (k === 'then' ? ((ok) => ok({ data: [], error: null })) : () => q) });
        DB.from = () => q;
        HS.loaded = false;
        HS.weekLoaded = false;
        Danubra.go('hoursheet');
        // Výkaz si dobieha ešte týždeň zvlášť, tak sa počká na tabuľku,
        // nie na pevný čas — inak test padá podľa rýchlosti stroja.
        const cakaj = (ms) => new Promise((r) => setTimeout(r, ms));
        return (async () => {
          for (let i = 0; i < 40 && !document.querySelector('.hs-table'); i++) await cakaj(100);
          return new Promise((res) => setTimeout(() => {
          const paper = document.querySelector('.hs-paper');
          const cell = document.querySelector('.hs-table .hs-name');
          if (!paper || !cell) return res({ preco: 'výkaz sa nevykreslil: '
            + (document.getElementById('view').innerText || '').slice(0, 120) });
          const pred = Math.round(cell.getBoundingClientRect().left);
          paper.scrollLeft = 200;
          setTimeout(() => res({
            pred, po: Math.round(cell.getBoundingClientRect().left),
            posun: paper.scrollLeft,
          }), 60);
          }, 50));
        })();
      });
      if (meno.preco) {
        ok(false, 'meno vo výkaze zostane vidieť pri posúvaní', meno.preco);
      } else {
        ok(meno.posun === 0 || Math.abs(meno.po - meno.pred) <= 2,
          'meno vo výkaze zostane vidieť aj po posunutí do boku',
          `pred ${meno.pred}px, po ${meno.po}px (posun ${meno.posun})`);
      }

      ok(chyby.length === 0, 'a na telefóne nič nespadne', chyby.slice(0, 3).join('; '));
      await ctx.close();
    }

    // ── Checklist pred nasadením ──────────────────────────────────────────
    // Osem z deviatich bodov sa počíta z dát. To sa dá otestovať aj bez
    // prehliadača; čo sa bez neho otestovať nedá, je či sa v detaile zákazky
    // naozaj vykreslia a **či sa dá klikať len na ten jeden ručný**.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const DATA = {
          subcontracts: [{ id: 'sc1', title: 'Stavba Ulm', work_type: 'construction',
            status: 'active', partner_id: 'p1', date_from: '2026-10-01',
            zoll_reported_at: '2026-09-20T09:00:00Z', transport_provided: true }],
          partners: [{ id: 'p1', name: 'GU Ulm GmbH', country: 'DE' }],
          workers: [{ id: 'w1', full_name: 'Jozef Malý', status: 'deployed',
            legal_form: 'szco' }],
          // Má všetko okrem A1.
          worker_documents: [
            { id: 'd1', worker_id: 'w1', kind: 'id_card', valid_from: '2020-01-01', valid_to: '2030-01-01' },
            { id: 'd2', worker_id: 'w1', kind: 'trade_licence', valid_from: '2020-01-01', valid_to: null },
            { id: 'd3', worker_id: 'w1', kind: 'contract', valid_from: '2026-09-01', valid_to: '2027-01-01' },
          ],
          assignments: [{ id: 'a1', subcontract_id: 'sc1', worker_id: 'w1',
            status: 'active', date_from: '2026-10-01', date_to: '2026-12-31' }],
          overrides: [], assignment_checks: [],
          v_worker_stay: [{ worker_id: 'w1', subcontract_id: 'sc1',
            date_from: '2026-09-28', date_to: null }],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        return (async () => {
          Sub.loaded = false;
          await Sub.load();
          const view = document.getElementById('view');
          // `Sub.detail()` ide cez router a adresu; tu ide o samotnú
          // obrazovku, tak sa vykreslí priamo. Checklist je v kroku 4
          // (Papiere ľudí), zbalený pod zoznamom ľudí.
          Sub.step = 'papiere';
          await Sub.profile(view, 'sc1');
          view.querySelectorAll('details').forEach(d => { d.open = true; });
          const t = view.innerText;
          // Odškrtávacie tlačidlo smie byť jediné — to na pokyny.
          const ticks = [...view.querySelectorAll('button')]
            .filter(b => (b.getAttribute('onclick') || '').includes('toggleCheck'))
            .map(b => b.getAttribute('onclick'));
          Sub.whyCheck('a1');
          const why = document.querySelector('#ui-modal .modal-card');
          const whyText = why ? why.innerText : '';
          UI.closeModal();
          return {
            // `.form-section` je v CSS uppercase a innerText to rešpektuje.
            head: t.toLowerCase().includes('pred nasadením'),
            veta: t.includes('Nástup blokuje'),
            a1: t.includes('Platné A1'),
            zivnost: t.includes('Živnostenský list'),
            zoll: t.includes('Zapísané na zákazke'),
            pobyt: t.includes('Má pobyt na celý čas nasadenia'),
            ticks, whyText,
          };
        })();
      });

      ok(out.head, 'checklist je v detaile zákazky');
      ok(out.veta, 'a začína vetou, čo blokuje nástup');
      ok(out.a1, 'chýbajúce A1 je v ňom vidieť');
      ok(out.zivnost, 'a živnostenský list, ktorý vo v1 chýbal, tiež');
      ok(out.zoll, 'čo je zo zákazky, to povie');
      ok(out.pobyt, 'ubytovanie sa číta z pobytov');
      ok(out.ticks.length === 1, 'odškrtnúť sa dá jediný bod',
        `našiel som ${out.ticks.length}: ${out.ticks.join(', ')}`);
      ok(out.ticks[0] && out.ticks[0].includes('instructions'),
        'a je to ten, ktorý appka vedieť nemôže');
      ok(out.whyText.includes('Sociálna poisťovňa'), 'pri každom bode je „prečo"');
      ok(out.whyText.includes('kartotéky'), 'aj to, odkiaľ sa odpoveď berie');
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Objednávky ────────────────────────────────────────────────────────
    // Formulár skladá číselníky až za behu a pri objednávke živnostníkovi
    // ponúka len nasadenia, ktoré ešte objednávku nemajú. Oboje sa dá pokaziť
    // tak, že sa to v kóde nevidí.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const DATA = {
          partners: [{ id: 'p1', name: 'Vogel GmbH' }],
          workers: [{ id: 'w1', full_name: 'Ján Novák' }, { id: 'w2', full_name: 'Peter Kováč' }],
          subcontracts: [{ id: 's1', title: 'Stavba Ulm', contract_number: 'ZAK-1' }],
          contracts: [],
          assignments: [
            { id: 'a1', subcontract_id: 's1', worker_id: 'w1', status: 'active' },
            { id: 'a2', subcontract_id: 's1', worker_id: 'w2', status: 'active' },
          ],
          work_orders: [
            { id: 'o1', kind: 'customer', order_number: 'OBJ-2026-0001', title: 'Trockenbau',
              partner_id: 'p1', subcontract_id: 's1', their_ref: '4500123456',
              status: 'confirmed', scope: 'Wände 2. OG' },
            // Nasadenie a1 už objednávku má — vo výbere sa nesmie ponúknuť znova.
            { id: 'o2', kind: 'worker', order_number: 'OBJ-2026-0002', title: 'Priečky',
              worker_id: 'w1', assignment_id: 'a1', subcontract_id: 's1', status: 'sent' },
          ],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: 'OBJ-2026-0003', error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        return (async () => {
          const view = document.getElementById('view');
          Danubra.route = 'orders';
          Ord.loaded = false;
          try { localStorage.removeItem('danubra_dl_objednavky'); } catch {}
          if (window.DataList) delete DataList._reg.objednavky;
          await Danubra.views.orders.call(Danubra, view);
          // Zoznam je `DataList`: predvolene obe strany, filter „Druh" vyberie jednu.
          const obe = view.querySelectorAll('.dl-row').length;
          Ord.setKind('customer');
          const odberatel = view.innerText;
          const kariet = view.querySelectorAll('.dl-row').length;

          Ord.setKind('worker');
          await new Promise(r => setTimeout(r, 60));
          const zivnostnik = document.getElementById('view').innerText;
          const zivRiadkov = document.querySelectorAll('#view .dl-row').length;

          // Formulár pre živnostníka: ponúknu sa len voľné nasadenia.
          Ord.form();
          const sel = document.querySelector('#ui-modal select[name="assignment_id"]');
          const moznosti = sel ? [...sel.options].map(o => o.textContent.trim()) : [];
          const maPlus = !!document.querySelector('#ui-modal select[name="assignment_id"]')
            && !document.querySelector('#ui-modal .fld-pick select[name="assignment_id"]');
          UI.closeModal();

          Ord.setKind('customer');
          await new Promise(r => setTimeout(r, 60));
          Ord.form();
          const maIchCislo = !!document.querySelector('#ui-modal input[name="their_ref"]');
          const hint = (document.querySelector('#ui-modal input[name="their_ref"]')
            ?.closest('.fld')?.querySelector('.fld-hint')?.textContent) || '';
          UI.closeModal();

          return { odberatel, zivnostnik, kariet, obe, zivRiadkov, moznosti, maPlus, maIchCislo, hint };
        })();
      });

      ok(out.obe === 2, 'objednávky: predvolene sú v zozname obe strany', `riadkov: ${out.obe}`);
      ok(out.kariet === 1, 'zobrazia sa len objednávky vybranej strany',
        `riadkov: ${out.kariet}`);
      ok(out.zivRiadkov === 1 && !/Trockenbau/.test(out.zivnostnik), 'a druhá strana zmizne', `riadkov: ${out.zivRiadkov}`);
      ok(/4500123456/.test(out.odberatel),
        'číslo odberateľa je vidieť na karte — kvôli nemu sa zapisuje');
      ok(/ide na faktúru/.test(out.odberatel), 'aj to, načo je');
      ok(/Priečky/.test(out.zivnostnik), 'prepnutie strany ukáže objednávky živnostníkom');

      ok(out.moznosti.length === 2,
        'vo výbere je len nasadenie, ktoré objednávku ešte nemá (plus prázdna voľba)',
        out.moznosti.join(' | '));
      ok(out.moznosti.some(m => /Peter Kováč/.test(m)), 'a je to to voľné');
      ok(!out.moznosti.some(m => /Ján Novák/.test(m)),
        'nasadenie s objednávkou sa neponúkne druhýkrát');
      ok(out.maPlus, 'pri nasadení sa nové nezakladá — vyberá sa z existujúcich');

      ok(out.maIchCislo, 'pri objednávke od odberateľa sa pýta jeho číslo');
      ok(/neprepustí|faktúru/.test(out.hint),
        'a je vysvetlené, prečo naň treba', out.hint);
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Kde sú peniaze ────────────────────────────────────────────────────
    // Obrazovka, podľa ktorej sa rozhodne, či sa naberú ďalší ľudia. Keď
    // klame, klame smerom k míňaniu — preto sa tu kontroluje najmä to, čo sa
    // do voľných peňazí započítať nesmie.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const DATA = {
          subcontracts: [{ id: 's1', title: 'Stavba Ulm', status: 'active', charge_rate: '30' }],
          assignments: [{ id: 'a1', subcontract_id: 's1', worker_id: 'w1',
            status: 'active', charge_rate: '30' }],
          timesheets: [{ id: 't1', assignment_id: 'a1', hours: 10,
            work_date: '2026-10-01', period_id: null }],
          periods: [],
          invoices: [{ id: 'i1', invoice_number: '2026030', status: 'sent', total: '1000',
            amount_net: '850', withholding_amount: '150', due_date: '2026-09-01',
            partner_id: 'p1' }],
          costs: [],
          partners: [{ id: 'p1', name: 'GU Ulm GmbH' }],
          v_cashflow: [
            // Po splatnosti — nesmie zvýšiť voľné peniaze.
            { expected_on: '2026-09-01', amount: '850', source: 'invoice' },
            // Záväzok o dva týždne.
            { expected_on: '2026-10-20', amount: '-600', source: 'bill' },
          ],
          bank_transactions: [{ amount: '2000' }],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Cfg.row = { id: 'c', staffing: { cash_buffer_min: 500 } };
        Cfg.loaded = true;
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        return (async () => {
          const view = document.getElementById('view');
          Danubra.route = 'money';
          Mon.loaded = false;
          await Danubra.views.money.call(Danubra, view);
          const x = Mon.data();
          const st = DanubraPosition.stages(x);
          const sp = DanubraPosition.spendable({
            today: x.today, balance: Mon.balance, items: Mon.cashflow,
            weeks: 8, reserve: Mon.reserve() });
          return {
            stadii: view.querySelectorAll('.ms').length,
            maTodo: [...view.querySelectorAll('.ms-lead strong')].length,
            tabulka: view.querySelectorAll('.kpi-table tbody tr').length,
            najhorsi: view.querySelectorAll('.kpi-table tr.is-worst').length,
            text: view.innerText,
            unbilled: (st.find(s => s.key === 'unbilled') || {}).cents,
            overdueStage: (st.find(s => s.key === 'overdue') || {}).cents,
            withheld: (st.find(s => s.key === 'withheld') || {}).cents,
            free: sp.free, start: sp.start, unreliable: sp.unreliable,
            rezerva: Mon.reserve(),
          };
        })();
      });

      ok(out.stadii === 7, 'sedem štádií, kde môžu peniaze stáť',
        `našiel som ${out.stadii}`);
      ok(out.maTodo >= 5, 'pri štádiu, ktoré sa dá pohnúť, je napísané čo spraviť',
        `s návodom: ${out.maTodo}`);
      ok(out.unbilled === 30000, '10 hodín po 30 € je odrobené a nevyfakturované',
        String(out.unbilled));
      ok(out.overdueStage === 85000, 'po splatnosti sa počíta suma po zrážke §48b',
        String(out.overdueStage));
      ok(out.withheld === 15000, 'a zrážka je vedená zvlášť', String(out.withheld));

      // Toto je to, kvôli čomu obrazovka vznikla.
      ok(out.start === 200000, 'na účte je 2 000 €', String(out.start));
      ok(out.unreliable === 85000, 'faktúra po splatnosti je vidieť zvlášť',
        String(out.unreliable));
      ok(out.free === 90000,
        'voľné = 2 000 − 600 záväzok − 500 rezerva. Faktúra po splatnosti ich nezvýši',
        String(out.free));
      ok(out.najhorsi === 1, 'najnižší týždeň je v tabuľke zvýraznený');
      ok(/po splatnosti/.test(out.text),
        'a je napísané, že sa faktúry po splatnosti do výhľadu nerátajú');
      // Popisky sú v CSS veľkými písmenami a `innerText` to rešpektuje.
      ok(/stojí na nás/i.test(out.text) && /čaká sa na odberateľa/i.test(out.text),
        'súhrn rozlišuje, čo sa dá pohnúť vlastnou rukou', out.text.slice(0, 200));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Mobilné „+" a hľadanie v hornom pruhu ─────────────────────────────
    // `quickAdd` bol v app.js dvakrát a druhý (založenie z poľa formulára)
    // prepísal prvý — ťuk na „+" skončil hláškou „Toto sa takto založiť
    // nedá". A pole „Hľadať…" v hornom pruhu nerobilo nič.
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, deviceScaleFactor: 1,
        isMobile: true, hasTouch: true,
      });
      const page = await ctx.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const plus = await page.evaluate(async () => {
        DB.list = async () => ({ data: [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        const ROWS = {
          danubra_workers: [{ id: 'w1', full_name: 'Ján Kováčik', phone: '+421 905 123 456', company_id: '53941870', city: 'Nitra' }],
          danubra_subcontracts: [{ id: 's1', title: 'Wohnpark Feuerbach', contract_number: 'ZAK-2026-001', site_city: 'Köln' }],
          danubra_partners: [{ id: 'p1', name: 'Hofmann Bau GmbH', ust_idnr: 'DE287451936', city: 'Stuttgart' }],
          danubra_invoices: [{ id: 'i1', invoice_number: 'FA-2026-0042', partner_id: 'p1', total: 1200 }],
          danubra_work_orders: [{ id: 'o1', order_number: 'OBJ-2026-007', kind: 'customer' }],
        };
        const q = (t) => {
          const b = { select() { return b; }, limit() { return Promise.resolve({ data: ROWS[t] || [], error: null }); } };
          return b;
        };
        DB.from = (t) => q(t.startsWith('danubra_') ? t : 'danubra_' + t);
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        Danubra._sIdx = null;
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        Danubra._buildNav();
        const btn = document.querySelector('#bottom-nav .tab-plus');
        if (btn) btn.click();
        await new Promise(r => setTimeout(r, 100));
        const m = document.getElementById('ui-modal');
        return {
          jeTlacidlo: !!btn,
          menu: !!m && /Čo chcete pridať/.test(m.textContent),
          polozky: m ? [...m.querySelectorAll('.qa-item b')].map(b => b.textContent) : [],
          dveMena: typeof Danubra.quickAdd === 'function' && typeof Danubra.quickCreate === 'function'
            && Danubra.quickAdd !== Danubra.quickCreate,
        };
      });
      ok(plus.jeTlacidlo, 'na telefóne je dole tlačidlo „+"');
      ok(plus.menu, '„+" otvorí menu „Čo chcete pridať?"', JSON.stringify(plus));
      ok(plus.polozky.includes('Vložiť dopyt') && plus.polozky.includes('Zapísať hodiny'),
        'v menu sú najčastejšie veci', plus.polozky.join(', '));
      ok(plus.dveMena, 'menu „Pridať" a založenie z poľa sú dve rôzne funkcie');

      await page.evaluate(() => UI.closeModal());
      const inp = page.locator('.mh-search input');
      await inp.fill('kovacik');
      await page.waitForTimeout(500);
      const hladanie = await page.evaluate(() => ({
        riadky: [...document.querySelectorAll('#gs-pop .gs-row b')].map(b => b.textContent),
        skupiny: [...document.querySelectorAll('#gs-pop .gs-group')].map(b => b.textContent),
        sirka: (document.getElementById('gs-pop') || { getBoundingClientRect: () => ({ right: 0 }) })
          .getBoundingClientRect().right,
      }));
      ok(hladanie.riadky.includes('Ján Kováčik'), 'hľadanie bez diakritiky nájde človeka',
        JSON.stringify(hladanie));
      ok(hladanie.sirka <= 390, 'zoznam výsledkov sa zmestí na telefón', String(hladanie.sirka));

      const tel = await page.evaluate(() => Danubra.searchHits('0905 123', Danubra._sIdx).map(h => h.id));
      ok(tel.includes('w1'), 'telefón sa nájde aj s nulou a medzerami', tel.join(','));
      const ine = await page.evaluate(() => ({
        ico: Danubra.searchHits('53941870', Danubra._sIdx).map(h => h.id),
        obj: Danubra.searchHits('OBJ-2026', Danubra._sIdx).map(h => h.type),
        fa: Danubra.searchHits('0042', Danubra._sIdx).map(h => h.type),
        ust: Danubra.searchHits('DE2874', Danubra._sIdx).map(h => h.type),
        mesto: Danubra.searchHits('koln', Danubra._sIdx).map(h => h.type),
      }));
      ok(ine.ico.includes('w1'), 'IČO človeka sa nájde', JSON.stringify(ine));
      ok(ine.obj.includes('order') && ine.fa.includes('invoice') && ine.ust.includes('partner')
        && ine.mesto.includes('subcontract'),
        'nájde sa objednávka, faktúra, odberateľ podľa USt-IdNr aj zákazka podľa mesta', JSON.stringify(ine));

      await inp.press('Escape');
      const zavrete = await page.evaluate(() => !document.getElementById('gs-pop'));
      ok(zavrete, 'Esc zoznam zavrie');
      await inp.fill('hofmann');
      await page.waitForTimeout(400);
      await inp.press('Enter');
      await page.waitForTimeout(300);
      const otvorene = await page.evaluate(() => location.hash);
      ok(otvorene === '#/partners/p1', 'Enter otvorí kartu nájdeného záznamu', otvorene);
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await ctx.close();
    }

    // ── Založiť nový rovno pri výbere ─────────────────────────────────────
    // Celý zmysel je v jednej vete: **rozpísaný formulár sa nesmie stratiť.**
    // Keby sa pri zakladaní zavrel, bolo by to to isté ako ísť do iného modulu
    // — len s menším počtom klikov.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const DATA = {
          partners: [{ id: 'p1', name: 'Vogel GmbH', country: 'DE' }],
          trades: [{ key: 'trockenbau', name_sk: 'Sadrokartón' }],
          quotes: [],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        // Vložka vráti nový záznam tak, ako to robí databáza.
        DB.insert = async (table, payload) => ({
          data: { id: 'novy-1', ...payload }, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        return (async () => {
          Quo.loaded = false;
          await Quo.load();
          Quo.form();
          const nazov = document.querySelector('#ui-modal input[name="title"]');
          if (nazov) nazov.value = 'Rozpísaná ponuka';
          const tlacidiel = document.querySelectorAll('#ui-modal .pick-add').length;

          Danubra.quickCreate('partner', 'partner_id');
          await new Promise(r => setTimeout(r, 120));
          const otvorene = {
            okno: !!document.getElementById('ui-ask'),
            formular: !!document.getElementById('ui-modal'),
            poli: document.querySelectorAll('#ui-ask .fld').length,
          };

          // Povinné pole prázdne — okno sa nesmie zavrieť a zahodiť vypísané.
          document.querySelector('#ui-ask [data-ask=ok]').click();
          await new Promise(r => setTimeout(r, 80));
          const poPrazdnom = !!document.getElementById('ui-ask');

          document.getElementById('ask-f-name').value = 'Neue Bau GmbH';
          document.getElementById('ask-f-city').value = 'Ulm';
          document.querySelector('#ui-ask [data-ask=ok]').click();
          await new Promise(r => setTimeout(r, 400));

          const sel = document.querySelector('#ui-modal select[name="partner_id"]');
          const t2 = document.querySelector('#ui-modal input[name="title"]');
          return {
            tlacidiel, otvorene, poPrazdnom,
            moznosti: sel ? sel.options.length : 0,
            vybrane: sel ? sel.value : null,
            popisVybraneho: sel && sel.selectedIndex >= 0
              ? sel.options[sel.selectedIndex].textContent.trim() : null,
            nazovPrezil: t2 ? t2.value : null,
            formularZostal: !!document.getElementById('ui-modal'),
            oknoZatvorene: !document.getElementById('ui-ask'),
            staleQuo: Quo.loaded,
          };
        })();
      });

      ok(out.tlacidiel >= 2, 'pri výberoch cudzieho záznamu je tlačidlo na založenie',
        `našiel som ${out.tlacidiel}`);
      ok(out.otvorene.okno && out.otvorene.formular,
        'okno sa otvorí nad formulárom a formulár zostane', JSON.stringify(out.otvorene));
      ok(out.otvorene.poli === 3, 'a pýta sa len to podstatné',
        `polí: ${out.otvorene.poli}`);
      ok(out.poPrazdnom,
        'bez povinného poľa sa okno nezavrie a nezahodí, čo je vypísané');
      ok(out.vybrane === 'novy-1', 'založený záznam sa rovno vyberie',
        String(out.vybrane));
      ok(out.popisVybraneho === 'Neue Bau GmbH', 'aj so svojím menom',
        String(out.popisVybraneho));
      ok(out.nazovPrezil === 'Rozpísaná ponuka',
        'a rozpísaný formulár sa nestratil — to je celý dôvod, prečo to vzniklo',
        String(out.nazovPrezil));
      ok(out.formularZostal && out.oknoZatvorene, 'okno sa zavrelo, formulár zostal');
      ok(out.staleQuo === false,
        'modul si zoznam pri najbližšom otvorení dotiahne znova');

      // Každý typ v registri musí vedieť povedať, ako sa volá, čo sa doplní
      // neskôr, a aké polia pýta. Prázdny alebo polovičný záznam by sa založil
      // ticho a hľadalo by sa, prečo nemá meno.
      const register = await page.evaluate(() => Object.entries(Danubra.NEW)
        .map(([k, d]) => ({
          k, what: d.what, lead: (d.lead || '').length,
          povinne: d.fields({}).filter(f => f[2] && f[2].required).length,
          poli: d.fields({}).length,
          maLabel: typeof d.label === 'function',
          stale: (d.stale || []).length,
        })));
      ok(register.length >= 8, 'zakladať sa dá každý druh záznamu, ktorý sa vyberá',
        `v registri je ${register.length}`);
      ok(register.every(r => r.what && r.lead > 30 && r.maLabel),
        'každý má názov, vetu o tom, čo sa doplní neskôr, a vie sa pomenovať',
        JSON.stringify(register.filter(r => !(r.what && r.lead > 30 && r.maLabel))));
      ok(register.every(r => r.povinne >= 1),
        'a aspoň jedno povinné pole — bezmenný záznam sa potom len hľadá',
        JSON.stringify(register.filter(r => !r.povinne)));
      ok(register.every(r => r.poli <= 3),
        'pýta sa najviac tri veci — zvyšok patrí do jeho modulu',
        JSON.stringify(register.filter(r => r.poli > 3)));
      ok(register.every(r => r.stale >= 1),
        'a každý povie, ktorým modulom tým zastaral zoznam',
        JSON.stringify(register.filter(r => !r.stale)));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Stundennachweis ───────────────────────────────────────────────────
    // Papier, ktorý na stavbe podpisuje nemecký odberateľ. Tri veci na ňom
    // boli zle a žiadna z nich nebola vidieť z kódu:
    //   * dve takmer rovnaké potvrdzovacie vety,
    //   * IČO sa nevytlačilo nikdy (`sup.ico`, kým Nastavenia to pole volajú
    //     `company_id`),
    //   * natvrdo zapísané meno firmy a adresa ako záloha.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const DATA = {
          crews: [{ id: 'c1', name: 'Partia Nitra', status: 'active' }],
          crew_members: [{ crew_id: 'c1', worker_id: 'w1', left_at: null }],
          workers: [{ id: 'w1', full_name: 'Jozef Malý' }],
          subcontracts: [{ id: 's1', title: 'Stavba Ulm', contract_number: 'ZAK-1',
            site_city: 'Ulm', partner_id: 'p1', status: 'active' }],
          partners: [{ id: 'p1', name: 'GU Ulm GmbH' }],
          timesheets: [], hour_sheets: [],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        return (async () => {
          // Nastavenia sú prázdne — doklad si nesmie nič domyslieť. Riadok
          // nastavení drží `Danubra`, nie obrazovka Nastavení: dokument ho má
          // mať aj vtedy, keď na Nastaveniach nikto nebol.
          Danubra.cfgRow = { id: 'cfg', supplier: {} };
          Cfg.row = Danubra.cfgRow; Cfg.loaded = true;
          HS.loaded = false;
          await HS.load();
          const prazdny = HS.paperHtml ? HS.paperHtml() : '';
          const view = document.getElementById('view');
          Danubra.route = 'hoursheet';
          await Danubra.views.hoursheet.call(Danubra, view);
          const html = view.innerHTML;
          const text = view.innerText;
          return {
            html, text, prazdny,
            vety: (html.match(/Mit der Unterschrift/g) || []).length,
            znacka: !!view.querySelector('.hs-brandrow svg'),
          };
        })();
      });

      ok(out.vety === 1, 'na výkaze je jedna potvrdzovacia veta, nie dve takmer rovnaké',
        `našiel som ${out.vety}`);
      const bezKomentarov = out.html.replace(/<!--[\s\S]*?-->/g, '');
      ok(!/wird nachgereicht/.test(bezKomentarov),
        'na doklade pre odberateľa nestojí, že daňové číslo ešte len príde');
      ok(!/Podzámska|Partner und Service/.test(bezKomentarov),
        'pri prázdnych Nastaveniach sa nevytlačí vymyslené meno ani adresa');
      ok(/Gesamt/.test(out.text) && !/\bTotal\b/.test(out.text),
        'súčtový riadok je po nemecky, ako zvyšok dokladu');
      ok(out.znacka, 'výkaz má tú istú značku ako faktúra a zmluva');
      // Pôvodný papier od odberateľa má riadok „Pause" a polier ho hľadá.
      ok(/Pause/.test(out.text), 'na výkaze je riadok Pause, ako na papieri odberateľa');
      // IČO: pole sa musí čítať tam, kam ho Nastavenia ukladajú.
      const ico = await page.evaluate(() => {
        Danubra.cfgRow = { id: 'cfg', supplier: { name: 'Firma s.r.o.', company_id: '55667788' } };
        const view = document.getElementById('view');
        return Danubra.views.hoursheet.call(Danubra, view).then(() => view.innerText);
      });
      ok(/55667788/.test(ico), 'IČO z Nastavení sa na výkaze objaví', ico.slice(-180));

      // Výkaz je len papier na tlač: hodiny sa píšu v jednom okne „Zapísať
      // hodiny" (HourEntry), nie v tabuľke výkazu. Na papier pre Nemca ide
      // „8,5" — a z cudzej zákazky tam nejde nič.
      const tlac = await page.evaluate(async () => {
        // Hodiny do výkazu, nech je čo formátovať. Osem a pol sa po nemecky
        // píše „8,5" — a presne to musí byť na papieri.
        const view = document.getElementById('view');
        const d = DanubraHourSheet.weekDates(HS.year, HS.week)[0].date;
        HS.timesheets = [{ id: 't1', worker_id: 'w1', assignment_id: 'a1',
          work_date: d, hours: 8.5, time_from: '07:00', time_to: '16:30' },
          // Ten istý človek, iná zákazka — na tento papier nepatrí.
          { id: 't2', worker_id: 'w1', assignment_id: 'a2',
            work_date: DanubraHourSheet.weekDates(HS.year, HS.week)[1].date, hours: 3 }];
        HS.assignments = [{ id: 'a1', worker_id: 'w1', subcontract_id: 's1', status: 'active' },
          { id: 'a2', worker_id: 'w1', subcontract_id: 's2', status: 'cancelled' }];
        // `loadWeek()` si hodiny pri každom prekreslení doťahuje z databázy
        // a prepísal by to, čo sme sem práve dali.
        HS.loadWeek = async () => {};
        await Danubra.views.hoursheet.call(Danubra, view);
        const bunky = [...view.querySelectorAll('.hs-h')];
        return {
          buniek: bunky.length,
          sPolom: bunky.filter(e => e.querySelector('input')).length,
          texty: bunky.map(e => e.textContent.trim()),
          projekt: (view.querySelector('.hs-meta') || { textContent: '' }).textContent.replace(/\s+/g, ' '),
          zapis: [...document.querySelectorAll('#top-actions button, .page-actions button, button')]
            .some(b => /Zapísať hodiny/.test(b.textContent) && /HS\.write/.test(b.getAttribute('onclick') || '')),
        };
      });
      ok(tlac.buniek > 0 && tlac.sPolom === 0,
        'výkaz je len na čítanie — hodiny sa nepíšu do jeho tabuľky', JSON.stringify(tlac.texty));
      ok(tlac.texty.includes('8,5'), 'na papier ide „8,5", nie „8.5"', JSON.stringify(tlac.texty));
      ok(!tlac.texty.includes('3') && !tlac.texty.includes('11,5'),
        'hodiny z inej zákazky na papier nejdú', JSON.stringify(tlac.texty));
      ok(/ZAK-1/.test(tlac.projekt), 'projekt je zákazka, na ktorej partia v týždni robila', tlac.projekt);
      ok(tlac.zapis, 'zápis hodín je tlačidlo „Zapísať hodiny" do jedného okna');

      // Partia bez nasadenia a bez hodín: zákazka sa nehádá, appka sa opýta.
      const bezZakazky = await page.evaluate(async () => {
        const view = document.getElementById('view');
        HS.timesheets = []; HS.assignments = []; HS.subId = null;
        HS.subs = [{ id: 's1', title: 'Stavba Ulm', contract_number: 'ZAK-1', status: 'active', partner_id: 'p1' },
          { id: 's2', title: 'Cudzia stavba', contract_number: 'ZAK-2', status: 'active', partner_id: 'p1' }];
        await Danubra.views.hoursheet.call(Danubra, view);
        return { site: HS.siteOf(), vyber: !!view.querySelector('select[aria-label="Zákazka výkazu"]'),
          projekt: (view.querySelector('.hs-meta') || { textContent: '' }).textContent };
      });
      ok(bezZakazky.site === null && bezZakazky.vyber,
        'bez nasadení sa zákazka nehádá — appka dá vybrať', JSON.stringify(bezZakazky.site));
      ok(!/ZAK-1|ZAK-2/.test(bezZakazky.projekt), 'a na papier nejde žiadny cudzí projekt', bezZakazky.projekt);
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Ako to ide ────────────────────────────────────────────────────────
    // Mapa reťazca je obrazovka, ktorá má človeka naučiť poradie práce. Keby
    // sa na nej nevykreslili vety, zostane z nej zoznam čísel — a ten už
    // v appke je. Preto sa tu kontroluje, že vety tam naozaj sú.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const DATA = {
          // Nábor beží, ale inzerát nie — a nikomu sme nezavolali.
          recruitment_plans: [{ id: 'r1', status: 'active', headcount: 4 }],
          ads: [],
          candidates: [{ id: 'c1', status: 'new', first_contact_at: null }],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        return (async () => {
          const view = document.getElementById('view');
          Danubra.route = 'flow';
          await Danubra.views.flow.call(Danubra, view);
          const kroky = [...view.querySelectorAll('.fl-step')].map(e => ({
            n: e.querySelector('.fl-n').textContent.trim(),
            title: e.querySelector('.fl-title').textContent.trim(),
            lead: e.querySelector('.fl-lead').textContent.trim(),
            todo: e.querySelector('.fl-todo').textContent.trim(),
            next: e.querySelector('.fl-next').textContent.trim(),
            help: !!e.querySelector('.help-btn'),
            go: !!e.querySelector('.fl-go'),
            cls: e.className,
          }));
          // Mapa sa kreslí z horného pruhu, nie z ľavého menu — tam sedela
          // medzi dennou prácou a vyzerala ako ďalšia agenda.
          Danubra._buildNav();
          const text = (sel) => [...document.querySelectorAll(sel)]
            .map(e => e.textContent.replace(/\s+/g, ' ').trim());

          return {
            kroky,
            drahy: [...view.querySelectorAll('.fl-lane-head h2')].map(h => h.textContent.trim()),
            headline: view.querySelector('.headline').textContent.replace(/\s+/g, ' ').trim(),
            hore: text('#top-links .top-link'),
            vlavo: text('#sidebar-nav .nav-item .nav-text'),
            horeAktivne: text('#top-links .top-link.active'),
            zalozky: text('#view .subtabs .subtab .subtab-txt b'),
            zalozkaAktivna: text('#view .subtabs .subtab.active .subtab-txt b'),
          };
        })();
      });

      // Sedem krokov tak, ako ich pomenoval majiteľ — nie štrnásť podľa toho,
      // čo je v databáze.
      ok(out.kroky.length === 7, 'mapa má sedem krokov',
        `má ${out.kroky.length}`);
      ok(out.kroky.map(k => k.n).join(',') === '1,2,3,4,5,6,7',
        'a sú očíslované po poradí', out.kroky.map(k => k.n).join(','));
      ok(out.kroky.map(k => k.title).join(' | ')
        === 'Dopyt a ponuka | Ľudia na stavbu | Zmluva s Nemcom'
          + ' | Papiere ľudí | Zmluvy a objednávky živnostníkom'
          + ' | Ubytovanie a doprava | Hodiny a faktúra',
      'a sú to tie isté kroky ako na zákazke, nie názvy tabuliek', out.kroky.map(k => k.title).join(' | '));
      ok(out.drahy.length === 0, 'žiadne dráhy — je to jedna cesta zhora nadol',
        out.drahy.join(' | '));
      ok(out.kroky.every(k => k.lead && k.next),
        'každý krok povie, čo to je aj čo je po ňom');
      ok(out.kroky.every(k => k.help),
        'a každý má vysvetlivku — to je celý zmysel tejto obrazovky');
      ok(out.kroky.every(k => k.go), 'z každého kroku sa dá ísť tam, kde sa rieši');

      // Hlavička musí ukázať najskorší zaseknutý krok, nie posledný.
      ok(/kroku 2/.test(out.headline),
        'hlavička ukáže najskorší zaseknutý krok', out.headline);
      ok(/inzerát/i.test(out.kroky[1].todo) || /ozvať/.test(out.kroky[1].todo),
        'nábor bez inzerátu je vidieť ako chyba', out.kroky[1].todo);
      ok(/fl-bad/.test(out.kroky[1].cls), 'a je červený');

      // Mapa je záložka „Dnes" — je to pohľad na to isté, nie ďalšia agenda.
      ok(out.zalozky.includes('Ako to ide'), '„Ako to ide" je záložka pri Dnes',
        out.zalozky.join(', '));
      ok(!out.vlavo.includes('Ako to ide'), 'a nie v ľavom menu',
        out.vlavo.join(', '));
      ok(out.vlavo.includes('Dnes') && out.vlavo.includes('Zákazky'),
        'ľavé menu je inak celé', out.vlavo.length + ' položiek');
      ok(out.zalozkaAktivna.includes('Ako to ide'),
        'a keď je otvorená, záložka je zvýraznená', out.zalozkaAktivna.join(', '));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Možnosti: nízky prah a overenie, ktoré nelže ──────────────────────
    // Možnosť je to, čo príde telefonátom. Dve veci sú na nej podstatné:
    // formulár musí byť taký krátky, aby to kolega naozaj zapísal, a overenie
    // firmy nesmie z „register neodpovedal" spraviť „firma neexistuje".
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const DATA = {
          opportunities: [
            { id: 'o1', title: 'Kotolňa Wörthsee', status: 'new',
              company_name: 'GU Ulm GmbH', created_at: '2026-10-12T08:00:00Z' },
            { id: 'o2', title: 'Hala Pasing', status: 'checking',
              company_name: 'Bau Pasing GmbH', company_vat: 'DE999999999',
              contact_phone: '+49 170 1', trade_key: 'zvarac', headcount: 2,
              city: 'München', rate_client: 34, rate_worker: 22,
              start_date: '2026-12-01', created_at: '2026-10-05T08:00:00Z' },
          ],
          trades: [{ key: 'zvarac', name_sk: 'Zvárač' }],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        const zapisy = [];
        DB.insert = async (t, row) => { zapisy.push([t, row]); return { data: { id: 'new', ...row }, error: null }; };
        DB.update = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const view = document.getElementById('view');
        Danubra.route = 'opportunities';
        Opp.loaded = false; Opp.openId = null;
        try { localStorage.removeItem('danubra_dl_dopyty'); } catch {}
        if (window.DataList) delete DataList._reg.dopyty;
        await Danubra.views.opportunities.call(Danubra, view);

        const box = view.querySelector('.nowbox');
        const teraz = {
          title: box ? box.querySelector('.nowbox-title').textContent.trim() : '',
          sub: box ? box.querySelector('.nowbox-sub').textContent.trim() : '',
          why: box ? box.querySelector('.nowbox-why').textContent.trim() : '',
          onclick: box && box.querySelector('.btn')
            ? box.querySelector('.btn').getAttribute('onclick') : '',
          hot: !!view.querySelector('.nowbox-hot'),
        };

        // Formulár musí byť krátky, inak to nikto nezapíše.
        Opp.form();
        const polia = [...document.querySelectorAll('#opp-form [name]')].map(e => e.name);
        UI.closeModal();

        // Otvorená možnosť: overenie firmy, keď register neodpovedal.
        Opp.items[1].verify_result = { unavailable: true, reason: 'http_503' };
        Opp.openId = 'o2';
        await Danubra.views.opportunities.call(Danubra, view);
        const firma = {
          label: (view.querySelector('.nowbox-title') || {}).textContent || '',
          detail: (view.querySelector('.nowbox-sub') || {}).textContent || '',
          hot: !!view.querySelector('.nowbox-hot'),
        };

        // A keď register firmu nepozná — to už je iná vec.
        Opp.items[1].verify_result = { valid: false };
        await Danubra.views.opportunities.call(Danubra, view);
        const neplatna = {
          label: (view.querySelector('.nowbox-title') || {}).textContent || '',
          hot: !!view.querySelector('.nowbox-hot'),
        };

        return { teraz, polia, firma, neplatna, zapisy };
      });

      // Nový dopyt je prvý a horí.
      ok(/Ozvať sa na nový dopyt/.test(out.teraz.title),
        'možnosti začínajú tým, že sa treba ozvať', out.teraz.title);
      ok(out.teraz.hot, 'a horí to — odberateľ sa pýta viacerých');
      ok(/kto sa ozve prvý/.test(out.teraz.why),
        's dôvodom, ktorý nie je o appke', out.teraz.why);
      ok(/Opp\.detail\('o1'\)/.test(out.teraz.onclick || ''),
        'tlačidlo vedie na tú, čo čaká najdlhšie', out.teraz.onclick);

      // Nízky prah: štyri polia.
      ok(out.polia.length === 4,
        'formulár má štyri polia — vysoký prah znamená, že sa možnosť nezapíše',
        out.polia.join(', '));
      ok(out.polia.includes('title') && out.polia.includes('contact_phone')
        && out.polia.includes('brief'),
        'a sú to tie, bez ktorých sa možnosť nepohne', out.polia.join(', '));

      // Toto je to podstatné na overovaní.
      ok(/Register neodpovedal/.test(out.firma.label),
        'keď register neodpovie, povie sa to tak', out.firma.label);
      ok(/nie je to to isté/i.test(out.firma.detail),
        'a výslovne, že to nie je „firma neexistuje"', out.firma.detail);
      ok(!out.firma.hot, 'nedostupnosť registra nehorí — treba to skúsiť neskôr');

      ok(/USt-IdNr neplatné/.test(out.neplatna.label),
        'keď register firmu nepozná, povie sa to inak', out.neplatna.label);
      ok(out.neplatna.hot, 'a to už horí');

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Compliance: najskôr človek na stavbe bez A1 ───────────────────────
    // Obrazovka bola zoznam pravidiel so štyrmi číslami. Z toho sa nedalo
    // povedať, čo zastaví stavbu najskôr — a pri compliance sú lehoty celý
    // problém (A1 až 45 dní, Freistellung §48b štyri až osem týždňov).
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const dnes = new Date().toISOString().slice(0, 10);
        const posun = (dni) => {
          const d = new Date(dnes + 'T00:00:00Z');
          d.setUTCDate(d.getUTCDate() + dni);
          return d.toISOString().slice(0, 10);
        };
        // Všetky firemné povolenia platné — nech je na rade A1.
        const POVOLENIA = ['ust_idnr', 'soka_registration', 'handwerksrolle', 'freistellung_48b']
          .map((kind, i) => ({ id: `c${i}`, scope: 'company', kind,
            valid_from: posun(-200), valid_to: posun(300), status: 'active' }));
        const DATA = {
          compliance: POVOLENIA,
          workers: [
            { id: 'w1', full_name: 'Jozef Malý', status: 'deployed' },
            { id: 'w2', full_name: 'Milan Starý', status: 'deployed' },
          ],
          // Jozef má A1, Milan nemá vôbec — a je na stavbe.
          worker_documents: [{ id: 'd1', worker_id: 'w1', kind: 'a1',
            valid_from: posun(-100), valid_to: posun(200) }],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const view = document.getElementById('view');
        Danubra.route = 'compliance';
        Cmp.loaded = false;
        await Danubra.views.compliance.call(Danubra, view);

        const čítaj = () => {
          const box = view.querySelector('.nowbox');
          return {
            title: box ? box.querySelector('.nowbox-title').textContent.trim() : '',
            sub: box ? box.querySelector('.nowbox-sub').textContent.trim() : '',
            why: box ? box.querySelector('.nowbox-why').textContent.trim() : '',
            onclick: box && box.querySelector('.btn')
              ? box.querySelector('.btn').getAttribute('onclick') : '',
            hot: !!view.querySelector('.nowbox-hot'),
            help: !!(box && box.querySelector('.help-btn')),
          };
        };
        const bezA1 = čítaj();

        // Doplň Milanovi A1 → na rade je povolenie, ktorému sa končí platnosť.
        Cmp.workerDocs = [
          ...DATA.worker_documents,
          { id: 'd2', worker_id: 'w2', kind: 'a1', valid_from: posun(-50), valid_to: posun(200) },
        ];
        Cmp.items = [...POVOLENIA.filter(p => p.kind !== 'freistellung_48b'),
          { id: 'c9', scope: 'company', kind: 'freistellung_48b',
            valid_from: posun(-300), valid_to: posun(20), status: 'active' }];
        await Danubra.views.compliance.call(Danubra, view);
        const konciPovolenie = čítaj();

        return { bezA1, konciPovolenie };
      });

      ok(/bez platného A1/.test(out.bezA1.title),
        'compliance začína človekom na stavbe bez A1', out.bezA1.title);
      ok(out.bezA1.hot, 'a horí to — je už na stavbe');
      ok(/Milan Starý/.test(out.bezA1.sub), 'vo vete je jeho meno', out.bezA1.sub);
      ok(!/Jozef Malý/.test(out.bezA1.sub),
        'a kto A1 má, tam nie je', out.bezA1.sub);
      ok(/padne na nás/.test(out.bezA1.why), 'povie, na koho to pri kontrole padne',
        out.bezA1.why);
      ok(/45 dní/.test(out.bezA1.why), 'aj koľko trvá vybavenie', out.bezA1.why);
      ok(/Danubra\.go\('workers'\)/.test(out.bezA1.onclick || ''),
        'tlačidlo vedie na živnostníkov', out.bezA1.onclick);
      ok(out.bezA1.help, 'a je pri tom vysvetlivka');

      ok(/Obnoviť firemné povolenie/.test(out.konciPovolenie.title),
        'keď majú všetci A1, na rade je povolenie pred koncom platnosti',
        out.konciPovolenie.title);
      ok(/Freistellungsbescheinigung/.test(out.konciPovolenie.sub),
        'povie sa menom, nie kľúčom z databázy', out.konciPovolenie.sub);
      ok(/4–8 týždňov/.test(out.konciPovolenie.why),
        's lehotou, ktorá naozaj platí', out.konciPovolenie.why);
      ok(!out.konciPovolenie.hot, 'a nehorí — ešte je čas');

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Banka: starý výpis je dôležitejší než pekný výhľad ────────────────
    // Celá obrazovka stojí na jednom čísle — na zostatku z posledného výpisu.
    // Keď je výpis starý, výhľad na osem týždňov je fikcia, a predtým to
    // obrazovka nepovedala vôbec.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const dnes = new Date().toISOString().slice(0, 10);
        const presun = (dni) => {
          const d = new Date(dnes + 'T00:00:00Z');
          d.setUTCDate(d.getUTCDate() - dni);
          return d.toISOString().slice(0, 10);
        };
        const DATA = {
          bank_transactions: [
            { id: 't1', booked_at: presun(30), amount: 5000, match_status: 'matched',
              counterparty: 'GU Ulm GmbH', note: 'faktúra 2026001' },
          ],
          v_cashflow: [], invoices: [], bills: [], settings: [{ id: 'c', staffing: {} }],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = { staffing: {} };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const view = document.getElementById('view');
        Danubra.route = 'bank';
        Bank.loaded = false; Bank.tab = 'cashflow';
        await Danubra.views.bank.call(Danubra, view);

        const čítaj = () => {
          const box = view.querySelector('.nowbox');
          return {
            title: box ? box.querySelector('.nowbox-title').textContent.trim() : '',
            sub: box ? box.querySelector('.nowbox-sub').textContent.trim() : '',
            why: box ? box.querySelector('.nowbox-why').textContent.trim() : '',
            onclick: box && box.querySelector('.btn')
              ? box.querySelector('.btn').getAttribute('onclick') : '',
            hot: !!view.querySelector('.nowbox-hot'),
            help: !!(box && box.querySelector('.help-btn')),
          };
        };
        const stary = čítaj();

        // Svieži výpis, ale jeden pohyb nespárovaný.
        Bank.txs = [
          { id: 't1', booked_at: presun(1), amount: 5000, match_status: 'matched' },
          { id: 't2', booked_at: presun(2), amount: 900, match_status: 'unmatched' },
        ];
        await Danubra.views.bank.call(Danubra, view);
        const parovanie = čítaj();

        // Pohyby: zoznam s filtrami (DataList), predvolene nespárované,
        // v päte príjmy, výdaje a rozdiel v centoch.
        try { localStorage.removeItem('danubra_dl_banka'); } catch {}
        delete DataList._reg.banka;
        Bank.invoices = [{ id: 'i9', invoice_number: '2026009', total: 5000, status: 'paid' }];
        Bank.txs = [
          { id: 't1', booked_at: presun(1), amount: 5000, match_status: 'auto', matched_invoice_id: 'i9', counterparty_name: 'GU Ulm GmbH' },
          { id: 't2', booked_at: presun(2), amount: 900.1, match_status: 'unmatched', counterparty_name: 'Bau Pasing GmbH', variable_symbol: '2026010' },
          { id: 't3', booked_at: presun(3), amount: -300.2, match_status: 'unmatched', counterparty_name: 'Pension Am Neckar' },
          { id: 't4', booked_at: presun(40), amount: -0.1, match_status: 'unmatched', counterparty_name: 'Tatra banka' },
          { id: 't5', booked_at: presun(4), amount: -12.9, match_status: 'ignored', counterparty_name: 'Tatra banka' },
        ];
        Bank.tab = 'txs';
        await Danubra.views.bank.call(Danubra, view);
        const t = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
        const riadky = () => [...view.querySelectorAll('.dl-row')].map(e => e.getAttribute('data-dl-row'));
        const pata = (k) => t(view.querySelector(`.dl-foot [data-sum="${k}"]`)).replace(/\s/g, '');
        const pohyby = { riadky: riadky(), prijmy: pata('prijmy'), vydaje: pata('vydaje'), rozdiel: pata('rozdiel'),
          automat: !!view.querySelector('[onclick="Bank.automatch()"]') };
        DataList.set('banka', 'smer', 'out');
        pohyby.vydajeLen = { riadky: riadky(), rozdiel: pata('rozdiel') };
        DataList.set('banka', 'smer', '');
        DataList.set('banka', 'stav', ['auto', 'manual']);
        pohyby.sparovane = { riadky: riadky(), odkaz: t(view.querySelector('.dl-row[data-dl-row="t1"] .dl-col-sparovane')) };
        DataList.set('banka', 'stav', []);
        DataList.set('banka', 'datum', { from: presun(5), to: dnes });
        pohyby.obdobie = riadky();

        return { stary, parovanie, pohyby };
      });

      ok(/Načítať výpis/.test(out.stary.title),
        'starý výpis je prvá vec, ktorú banka povie', out.stary.title);
      ok(/30 dní/.test(out.stary.sub), 'a povie, aký je starý', out.stary.sub);
      ok(out.stary.hot, 'nad dva týždne to horí');
      ok(/nesprávneho čísla/.test(out.stary.why),
        'aj čo to znamená pre celý výhľad', out.stary.why);
      ok(/Bank\.importForm\(\)/.test(out.stary.onclick || ''),
        'tlačidlo otvorí načítanie výpisu', out.stary.onclick);
      ok(out.stary.help, 'a je pri tom vysvetlivka');

      ok(/Spárovať pohyby/.test(out.parovanie.title),
        'pri sviežom výpise je na rade párovanie', out.parovanie.title);
      ok(/1 pohyb nie je/.test(out.parovanie.sub), 'a koľko ich je', out.parovanie.sub);
      ok(/vyzerá bohatší/.test(out.parovanie.why),
        's dôvodom: nespárovaná platba klame výhľad', out.parovanie.why);
      ok(!out.parovanie.hot, 'nehorí to');

      ok(out.pohyby.riadky.join() === 't2,t3,t4', 'pohyby: predvolene nespárované, od najnovšieho', out.pohyby.riadky.join(', '));
      ok(out.pohyby.prijmy === '+900,10€' && out.pohyby.vydaje === '−300,30€',
        'v päte príjmy a výdaje v centoch', `${out.pohyby.prijmy} / ${out.pohyby.vydaje}`);
      ok(out.pohyby.rozdiel === '+599,80€', 'a rozdiel (900,10 − 300,20 − 0,10)', out.pohyby.rozdiel);
      ok(out.pohyby.automat, 'tlačidlo „Spárovať automaticky" zostalo pri zozname');
      ok(out.pohyby.vydajeLen.riadky.join() === 't3,t4' && out.pohyby.vydajeLen.rozdiel === '−300,30€',
        'filter „Výdaje"', JSON.stringify(out.pohyby.vydajeLen));
      ok(out.pohyby.sparovane.riadky.join() === 't1' && /2026009/.test(out.pohyby.sparovane.odkaz),
        'filter „Spárované" a pri pohybe je, s čím je spárovaný', JSON.stringify(out.pohyby.sparovane));
      ok(out.pohyby.obdobie.join() === 't1,t2,t3,t5', 'filter obdobia', out.pohyby.obdobie.join(', '));

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Zálohy: zoznam všetkých záloh s filtrami a súčtom v päte ──────────
    // Dovtedy tu bolo posledných dvanásť záloh bez filtrov. Zrušená záloha
    // sa nemaže — je vo filtri stavu a do súčtu sa neráta.
    {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const DATA = {
          advances: [
            { id: 'a1', worker_id: 'w1', amount: 100.1, paid_on: '2026-10-20', method: 'cash', note: 'na stravu' },
            { id: 'a2', worker_id: 'w2', amount: 200.2, paid_on: '2026-10-10', method: 'bank' },
            { id: 'a3', worker_id: 'w1', amount: 50, paid_on: '2026-09-01', method: 'bank', settled_at: '2026-09-20T10:00:00Z' },
            { id: 'a4', worker_id: 'w2', amount: 999, paid_on: '2026-10-15', method: 'cash', voided_at: '2026-10-16T10:00:00Z', void_reason: 'zapísané dvakrát' },
          ],
          bills: [{ id: 'b1', worker_id: 'w1', status: 'approved', amount: 1000 }],
          workers: [{ id: 'w1', full_name: 'Jozef Malý' }, { id: 'w2', full_name: 'Milan Starý' }],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        try { localStorage.removeItem('danubra_dl_zalohy'); } catch {}
        if (window.DataList) delete DataList._reg.zalohy;
        const view = document.getElementById('view');
        Danubra.route = 'advances';
        Adv.loaded = false;
        await Danubra.views.advances.call(Danubra, view);
        const t = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
        const riadky = () => [...view.querySelectorAll('#dl-zalohy .dl-row')].map(e => e.getAttribute('data-dl-row'));
        const pata = (k) => t(view.querySelector(`#dl-zalohy .dl-foot [data-sum="${k}"]`)).replace(/\s/g, '');
        const res = { riadky: riadky(), suma: pata('suma'), nevyrovnane: pata('nevyrovnane'),
          ludia: view.querySelectorAll('.adv-row').length };
        DataList.set('zalohy', 'komu', 'w1');
        res.jozef = { riadky: riadky(), suma: pata('suma') };
        DataList.set('zalohy', 'komu', '');
        DataList.set('zalohy', 'stav', ['void']);
        res.zrusene = { riadky: riadky(), text: t(view.querySelector('#dl-zalohy .dl-row')) };
        return res;
      });

      ok(out.riadky.join() === 'a1,a2,a3', 'zálohy: predvolene bez zrušených, od najnovšej', out.riadky.join(', '));
      ok(out.suma === '350,30€', 'súčet v päte sedí v centoch (100,10 + 200,20 + 50)', out.suma);
      ok(out.nevyrovnane === '300,30€', 'a koľko z toho je nevyrovnané', out.nevyrovnane);
      ok(out.ludia === 2, 'prehľad „Kto čo od nás má dostať" zostal', String(out.ludia));
      ok(out.jozef.riadky.join() === 'a1,a3' && out.jozef.suma === '150,10€', 'filter „Komu" a súčet za človeka',
        JSON.stringify(out.jozef));
      ok(out.zrusene.riadky.join() === 'a4' && /zapísané dvakrát/.test(out.zrusene.text),
        'zrušená záloha sa nestratila — je vo filtri aj s dôvodom', JSON.stringify(out.zrusene));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Prijaté faktúry: sporné sú hore a nedajú sa len tak schváliť ──────
    // Toto je druhá strana tých istých peňazí. Sporná faktúra sú peniaze,
    // ktoré by sme zaplatili zbytočne; faktúra po splatnosti je to jediné,
    // čo kazí vzťah so živnostníkom.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const DATA = {
          bills: [
            { id: 'b1', bill_number: 'FA-2026-11', worker_id: 'w1', status: 'received',
              amount: 1800.1, issue_date: '2026-10-10', due_date: '2099-10-25' },
            { id: 'b2', bill_number: 'FA-2026-12', worker_id: 'w2', status: 'disputed',
              amount: 2400, issue_date: '2026-10-08', due_date: '2026-10-22',
              expected_amount: 1900, variance: 500 },
            { id: 'b3', bill_number: 'FA-2026-13', worker_id: 'w1', status: 'approved',
              amount: 900.2, issue_date: '2026-09-05', due_date: '2026-10-01' },
            { id: 'b4', bill_number: 'FA-2026-14', worker_id: 'w2', status: 'paid',
              amount: 700, issue_date: '2026-08-05', due_date: '2026-09-01' },
          ],
          workers: [{ id: 'w1', full_name: 'Jozef Malý' }, { id: 'w2', full_name: 'Milan Starý' }],
          costs: [
            { id: 'c1', description: 'Ubytovanie Stuttgart', category: 'accommodation', amount: 10.1, cost_date: '2026-10-01', recurring: true },
            { id: 'c2', description: 'Nafta', category: 'fuel', amount: 20.2, cost_date: '2026-10-05', supplier: 'OMV' },
            { id: 'c3', description: 'Brúska', category: 'tools', amount: 0.1, cost_date: '2026-09-05' },
          ],
          timesheets: [], assignments: [], periods: [], subcontracts: [],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const view = document.getElementById('view');
        Danubra.route = 'costs';
        Cost.loaded = false; Cost.tab = 'bills';
        Cost.filters = { status: '', q: '', category: '', period: 'all', from: '', to: '' };
        try { localStorage.removeItem('danubra_dl_prijate'); localStorage.removeItem('danubra_dl_naklady'); } catch {}
        if (window.DataList) { delete DataList._reg.prijate; delete DataList._reg.naklady; }
        await Danubra.views.costs.call(Danubra, view);

        const box = view.querySelector('.nowbox');
        const teraz = {
          title: box ? box.querySelector('.nowbox-title').textContent.trim() : '',
          sub: box ? box.querySelector('.nowbox-sub').textContent.trim() : '',
          why: box ? box.querySelector('.nowbox-why').textContent.trim() : '',
          onclick: box && box.querySelector('.btn')
            ? box.querySelector('.btn').getAttribute('onclick') : '',
          hot: !!view.querySelector('.nowbox-hot'),
          help: !!(box && box.querySelector('.help-btn')),
        };
        // Poradie riadkov (DataList): sporná prvá, potom neskontrolovaná, potom po splatnosti.
        const t = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
        const poradie = [...view.querySelectorAll('.dl-row .dl-col-kto b')].map(t);
        const riadky = () => [...view.querySelectorAll('.dl-row')].map(e => e.getAttribute('data-dl-row'));
        const pata = (k) => t(view.querySelector(`.dl-foot [data-sum="${k}"]`)).replace(/\s/g, '');
        const zoznam = { suma: pata('suma'), neuhradene: pata('neuhradene'), sporna: !!view.querySelector('.dl-row[data-dl-row="b2"] .dl-flag') };

        // Filtre: „Po splatnosti" a stav.
        view.querySelector('.dl-tog[data-k="late"]').click();
        const poSplatnosti = { riadky: riadky(), suma: pata('suma') };
        DataList.set('prijate', 'late', false);
        DataList.set('prijate', 'stav', ['paid']);
        const uhradene = riadky();
        DataList.reset('prijate');

        // Ostatné náklady vetu nemajú — nie je tam čo schvaľovať.
        Cost.setTab('costs');
        await Danubra.views.costs.call(Danubra, view);
        const naklady = { box: !!view.querySelector('.nowbox'), riadky: riadky(), suma: pata('suma'),
          kategorie: t(document.getElementById('cost-bycat')) };
        DataList.set('naklady', 'datum', { from: '2026-10-01', to: '2026-10-31' });
        naklady.oktober = { riadky: riadky(), suma: pata('suma'), kategorie: t(document.getElementById('cost-bycat')) };

        return { teraz, poradie, zoznam, poSplatnosti, uhradene, naklady };
      });

      ok(/nesedí/.test(out.teraz.title), 'prijaté faktúry začínajú tým, čo nesedí s hodinami',
        out.teraz.title);
      ok(out.teraz.hot, 'a horí to — sú to peniaze zbytočne von');
      ok(/1 faktúra nesedí/.test(out.teraz.sub), 'povie, koľko ich je', out.teraz.sub);
      ok(/nie schváliť/.test(out.teraz.why), 'a že rozdiel sa rieši s človekom', out.teraz.why);
      ok(/Cost\.billDetail\('b2'\)/.test(out.teraz.onclick || ''),
        'tlačidlo vedie na tú spornú', out.teraz.onclick);
      ok(out.teraz.help, 'a je pri tom vysvetlivka');

      ok(out.poradie[0] === 'Milan Starý',
        'sporná faktúra je v zozname prvá', out.poradie.join(' | '));
      ok(out.poradie.indexOf('Jozef Malý') === 1,
        'potom neskontrolovaná', out.poradie.join(' | '));
      ok(!out.naklady.box, 'ostatné náklady vetu „čo teraz" nemajú — nič sa tam neschvaľuje');
      ok(out.zoznam.suma === '5800,30€', 'prijaté: súčet v päte sedí v centoch (1800,10 + 2400 + 900,20 + 700)', out.zoznam.suma);
      ok(out.zoznam.neuhradene === '5100,30€', 'a koľko z toho je neuhradené', out.zoznam.neuhradene);
      ok(out.zoznam.sporna, 'sporná faktúra má v stĺpci „S hodinami" štítok s rozdielom');
      ok(out.poSplatnosti.riadky.join() === 'b2,b3', 'filter „Po splatnosti" nechá len nezaplatené po splatnosti',
        out.poSplatnosti.riadky.join(', '));
      ok(out.poSplatnosti.suma === '3300,20€', 'a súčet sa prepočíta', out.poSplatnosti.suma);
      ok(out.uhradene.join() === 'b4', 'filter stavu „Uhradená"', out.uhradene.join(', '));
      ok(out.naklady.riadky.join() === 'c2,c1,c3', 'ostatné náklady: zoznam od najnovšieho', out.naklady.riadky.join(', '));
      ok(out.naklady.suma === '30,40€', 'náklady: súčet v päte v centoch (10,10 + 20,20 + 0,10)', out.naklady.suma);
      ok(out.naklady.oktober.riadky.length === 2 && out.naklady.oktober.suma === '30,30€',
        'filter obdobia (október) a súčet za neho', JSON.stringify(out.naklady.oktober));
      ok(/Spolu/.test(out.naklady.oktober.kategorie) && /30,30/.test(out.naklady.oktober.kategorie)
        && /Náradie/.test(out.naklady.kategorie) && !/Náradie/.test(out.naklady.oktober.kategorie),
        'súčty po kategóriách idú za tým, čo je vo filtri', out.naklady.oktober.kategorie);

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Faktúry: čo čaká na nás je hore, nie vo filtri ────────────────────
    // Obrazovka faktúr bola zoznam s filtrami. „Čo mám teraz spraviť" sa z nej
    // dalo vyčítať len vtedy, keď človek vedel, ktorý stav čo znamená — a
    // stavy sú dva razy dva, lebo v1 a v2 ich pomenovali inak.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const DATA = {
          invoices: [
            { id: 'i1', invoice_number: '2026001', status: 'pending_approval',
              total: 5280, currency: 'EUR', partner_id: 'p1', due_date: '2026-11-10',
              issue_date: '2026-10-10' },
            { id: 'i2', invoice_number: '2026002', status: 'sent',
              total: 1200.1, currency: 'EUR', partner_id: 'p1', due_date: '2026-10-01',
              issue_date: '2026-09-01' },
            { id: 'i3', invoice_number: '2026003', status: 'paid',
              total: 900, currency: 'EUR', partner_id: 'p1', due_date: '2026-09-15',
              issue_date: '2026-08-15' },
            { id: 'i4', invoice_number: '', status: 'draft',
              total: 300.2, currency: 'EUR', partner_id: 'p1' },
            { id: 'i5', invoice_number: '2026005', status: 'issued',
              total: 410, currency: 'EUR', partner_id: 'p2', due_date: '2099-01-31',
              issue_date: '2026-10-20' },
          ],
          partners: [{ id: 'p1', name: 'GU Ulm GmbH', country: 'DE' }, { id: 'p2', name: 'Bau Pasing GmbH', country: 'DE' }],
          invoice_items: [], clients: [], orders: [], overrides: [],
          subcontracts: [], periods: [],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const view = document.getElementById('view');
        Danubra.route = 'invoices';
        Inv.loaded = false;
        Inv.filters = { status: '', q: '', period: 'all', from: '', to: '' };
        try { localStorage.removeItem('danubra_dl_faktury'); } catch {}
        if (window.DataList) delete DataList._reg.faktury;
        await Danubra.views.invoices.call(Danubra, view);

        const box = view.querySelector('.nowbox');
        const čítaj = () => ({
          label: box ? box.querySelector('.nowbox-label').textContent.trim() : '',
          title: box ? box.querySelector('.nowbox-title').textContent.trim() : '',
          sub: box ? box.querySelector('.nowbox-sub').textContent.trim() : '',
          why: box ? box.querySelector('.nowbox-why').textContent.trim() : '',
          onclick: box && box.querySelector('.btn')
            ? box.querySelector('.btn').getAttribute('onclick') : '',
          hot: !!view.querySelector('.nowbox-hot'),
          help: !!(box && box.querySelector('.help-btn')),
        });
        const teraz = čítaj();
        // Zoznam je DataList: sekcia „Čaká na Vás" (zoskupenie „Čo je na rade")
        // a pod ňou riadky. Riadky sekcie = súrodenci až po ďalšiu sekciu.
        const t = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
        const sekcie = [...view.querySelectorAll('.dl-sec')].map(t);
        const skupiny = {};
        let kde = '';
        for (const e of view.querySelectorAll('.dl-table .dl-sec, .dl-table .dl-row')) {
          if (e.classList.contains('dl-sec')) { kde = t(e); skupiny[kde] = []; continue; }
          (skupiny[kde] = skupiny[kde] || []).push(e.getAttribute('data-dl-row'));
        }
        const horne = skupiny[sekcie[0]] || [];
        const riadky = () => [...view.querySelectorAll('.dl-row')].map(e => e.getAttribute('data-dl-row'));
        const suma = () => t(view.querySelector('.dl-foot [data-sum="suma"]')).replace(/\s/g, ' ');
        const zostava = () => t(view.querySelector('.dl-foot [data-sum="zostava"]')).replace(/\s/g, ' ');
        const fmt = (c) => Money.format(c).replace(/\s/g, ' ');
        const vychodzie = {
          riadky: riadky(), suma: suma(), zostava: zostava(),
          // Súčet v päte musí sedieť v centoch: 5280 + 1200,10 + 300,20 + 410.
          ocakavane: fmt(Money.sum(DataList.visible('faktury').map(r => Money.toCents(r.x.total)))),
          floaty: 5280 + 1200.1 + 300.2 + 410,
          cipy: [...view.querySelectorAll('.dl-chip')].map(t),
        };

        // Filter: prepínač „Po splatnosti" nechá len faktúru po splatnosti.
        view.querySelector('.dl-tog[data-k="late"]').click();
        const poSplatnosti = { riadky: riadky(), suma: suma() };
        DataList.set('faktury', 'late', false);
        // Filter odberateľa a hľadanie.
        DataList.set('faktury', 'odberatel', 'partner:p2');
        const odberatel = riadky();
        DataList.set('faktury', 'odberatel', '');
        DataList.set('faktury', 'q', '2026001');
        const hladanie = riadky();
        DataList.set('faktury', 'q', '');

        // Odkaz z inej obrazovky (napr. „Otvoriť návrhy") nastaví filter stavu.
        Inv.filters.status = 'paid';
        await Danubra.views.invoices.call(Danubra, view);
        const vofiltri = {
          riadky: riadky(),
          cipy: [...view.querySelectorAll('.dl-chip')].map(t),
          stary: !!view.querySelector('.pillbar, .cards'),
        };

        return { teraz, sekcie, horne, vychodzie, poSplatnosti, odberatel, hladanie, vofiltri };
      });

      ok(/Čo spraviť teraz/.test(out.teraz.label), 'faktúry hovoria, čo spraviť teraz',
        out.teraz.label);
      ok(/Schváliť/.test(out.teraz.title),
        'a schválenie má prednosť pred faktúrou po splatnosti', out.teraz.title);
      ok(/1 faktúra čaká na schválenie/.test(out.teraz.sub), 'povie, koľko ich je',
        out.teraz.sub);
      ok(/neodíde/.test(out.teraz.why), 'aj prečo to stojí na nás', out.teraz.why);
      ok(!out.teraz.hot, 'nehorí to — je to v našich rukách');
      ok(/Inv\.detail\('i1'\)/.test(out.teraz.onclick || ''),
        'tlačidlo vedie na tú faktúru, ktorá čaká', out.teraz.onclick);
      ok(out.teraz.help, 'a je pri tom vysvetlivka');

      ok(/^Čaká na Vás 2$/.test(out.sekcie[0] || ''),
        'hore je to, čo čaká na nás — návrh a rozpracovaný podklad (zoskupenie „Čo je na rade")',
        out.sekcie.join(' | '));
      ok(out.sekcie.some(x => /Po splatnosti 1/.test(x)) && out.sekcie.some(x => /Čaká na peniaze 1/.test(x)),
        'pod tým po splatnosti a čo čaká na peniaze', out.sekcie.join(' | '));
      ok(out.horne.includes('i1') && out.horne.includes('i4') && out.horne.length === 2,
        'faktúra na schválenie aj návrh sú v hornej skupine', out.horne.join(', '));
      ok(!out.vychodzie.riadky.includes('i3') && out.vychodzie.riadky.length === 4,
        'predvolene len otvorené — zaplatená tam nie je', out.vychodzie.riadky.join(', '));
      ok(out.vychodzie.cipy.some(c => /Stav: Otvorené/.test(c)), 'predvolený filter je vidieť ako čip',
        out.vychodzie.cipy.join(' | '));
      ok(out.vychodzie.suma === out.vychodzie.ocakavane && out.vychodzie.suma.replace(/\s/g, '') === '7190,30€',
        'súčet v päte sedí v centoch (7 190,30 €, nie súčet floatov)', `${out.vychodzie.suma} / ${out.vychodzie.floaty}`);
      ok(out.vychodzie.zostava.replace(/\s/g, '') === '1610,10€',
        'v päte je aj to, čo ešte má prísť (vystavené, odoslané, po splatnosti)', out.vychodzie.zostava);
      ok(out.poSplatnosti.riadky.join() === 'i2', 'filter „Po splatnosti" nechá len faktúru po splatnosti',
        out.poSplatnosti.riadky.join(', '));
      ok(out.poSplatnosti.suma.replace(/\s/g, '') === '1200,10€', 'a súčet v päte sa prepočíta', out.poSplatnosti.suma);
      ok(out.odberatel.join() === 'i5', 'filter odberateľa', out.odberatel.join(', '));
      ok(out.hladanie.join() === 'i1', 'hľadanie podľa čísla faktúry', out.hladanie.join(', '));
      ok(out.vofiltri.riadky.join() === 'i3' && out.vofiltri.cipy.some(c => /Stav: Zaplatená/.test(c)),
        'odkaz z inej obrazovky (Inv.filters.status) nastaví filter stavu', `${out.vofiltri.riadky.join(', ')} / ${out.vofiltri.cipy.join(' | ')}`);
      ok(!out.vofiltri.stary, 'staré pilulky a karty sú preč — je to jeden zoznam s filtrami');

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Nábor: podklady, prompty a kde sme inzerovali na jednom mieste ────
    // Ku každému náboru vzniká jeden dokument: zadanie, zhrnutie zákazky a
    // texty na web, Bazoš CZ a SK, Facebook CZ a SK, reklamu, obrázky a
    // voiceover. Žilo to mimo appky, takže pri ďalšej zákazke nikto nevedel,
    // čo sa minule písalo. Tu sa kontroluje, že to appka drží — a hlavne že
    // **nedoplnený údaj `[XX]` nevydá za hotové**.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const DATA = {
          recruitment_plans: [{
            id: 'p1', title: 'Zvárači WIG — Wörthsee', trade_key: 'zvarac', status: 'active',
            headcount: 4, city: 'Wörthsee', start_date: '2026-11-03',
            offer_rate: 22, client_rate: 34,
            brief: 'Nová kotolňa na biomasu 850 kW, 2 zvárači WIG + 2 pripravári.',
            analysis: { position: 'Zvárač WIG (2×) a pripravár potrubia (2×)',
              place: '82237 Wörthsee, Bavorsko', rate: 'zvárač [XX] €/hod.' },
          }],
          trades: [{ key: 'zvarac', name_sk: 'Zvárač', active: true }],
          screening_questions: [],
          candidates: [{ id: 'c1', full_name: 'Jozef Malý', plan_id: 'p1', ad_id: 'ad1',
            status: 'new', received_at: '2026-10-10T08:00:00Z' }],
          subcontracts: [],
          ads: [{ id: 'ad1', title: 'Zvárači Bazoš SK', channel: 'bazos', plan_id: 'p1',
            channel_detail: 'Práca → Stavebníctvo', starts_on: '2026-10-11', active: true }],
          plan_assets: [
            // Hotový kanál.
            { id: 'a1', plan_id: 'p1', channel: 'bazos_sk', block: 'title',
              body: 'Zvárač WIG – Nemecko', source: 'human', approved_at: 'x' },
            { id: 'a2', plan_id: 'p1', channel: 'bazos_sk', block: 'meta',
              body: 'Práca → Stavebníctvo, Zahraničie', source: 'human', approved_at: 'x' },
            { id: 'a3', plan_id: 'p1', channel: 'bazos_sk', block: 'body',
              body: 'HĽADÁME PARTIU 2 + 2', source: 'human', approved_at: 'x' },
            // Kanál s nedoplnenou sadzbou — nesmie byť „hotový".
            { id: 'a4', plan_id: 'p1', channel: 'bazos_cz', block: 'title',
              body: 'Svářeč WIG – Německo [XX] €', source: 'ai', approved_at: null },
            { id: 'a5', plan_id: 'p1', channel: 'bazos_cz', block: 'meta',
              body: 'Práce → Stavebnictví', source: 'ai', approved_at: null },
            { id: 'a6', plan_id: 'p1', channel: 'bazos_cz', block: 'body',
              body: 'Svářeč [XX] €/hod., nástup [XX]', source: 'ai', approved_at: null },
          ],
        };
        DB.list = async (t, o) => {
          let rows = (DATA[t] || []).map(x => ({ ...x }));
          const f = (o && o.filters) || {};
          for (const [k, v] of Object.entries(f)) rows = rows.filter(r => r[k] === v);
          return { data: rows, error: null };
        };
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        const zapisy = [];
        DB.insert = async (t, row) => { zapisy.push(['insert', t, row]); return { data: { id: 'new', ...row }, error: null }; };
        DB.update = async (t, id, patch) => { zapisy.push(['update', t, id, patch]); return { data: null, error: null }; };

        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = { supplier: { name: 'P&S', address: 'a', company_id: '1' } };
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const view = document.getElementById('view');
        Danubra.route = 'hiring';
        Hire.loaded = false; Hire.openId = null; Kit.loaded = false; Kit.planId = null;
        await Danubra.views.hiring.call(Danubra, view);

        // Otvor nábor ako obrazovku, nie okno.
        await Hire.detail('p1');
        await new Promise(r => setTimeout(r, 400));

        const text = () => view.innerText.replace(/\s+/g, ' ');
        const kanaly = [...view.querySelectorAll('.acc .acc-head')]
          .map(e => e.textContent.replace(/\s+/g, ' ').trim());
        // Zelená fajka pri kanáli znamená „pripravené na vloženie". Kanál
        // s nedoplnenou sadzbou ju mať nesmie, aj keď sú texty napísané.
        const fajky = [...view.querySelectorAll('.acc')]
          .filter(a => a.className.includes('acc-done'))
          .map(a => a.querySelector('.acc-head').textContent.replace(/\s+/g, ' ').trim());

        // Otvor kanál s nedoplnenou sadzbou a skús z neho kopírovať.
        Kit.toggle('bazos_cz');
        await new Promise(r => setTimeout(r, 200));
        const telo = {
          bloky: [...view.querySelectorAll('.kit-block')].length,
          sGapom: [...view.querySelectorAll('.kit-block.has-gap')].length,
          navrh: view.innerHTML.includes('>návrh<'),
          textarea: !!document.getElementById('kit-bazos_cz-body'),
        };
        let kopirovane = null;
        // `navigator.clipboard` je len na čítanie — priradenie by tichom
        // neprešlo a test by kontroloval nič.
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true, value: { writeText: async (t) => { kopirovane = t; } } });
        Kit.copy('kit-bazos_cz-body');
        await new Promise(r => setTimeout(r, 120));

        return {
          okno: !!document.getElementById('ui-modal'),
          sekcie: [...view.querySelectorAll('.form-section')].map(e => e.textContent.trim()),
          nadpis: (view.querySelector('.page-title') || {}).textContent || '',
          text: text(),
          kanaly, fajky, telo, kopirovane,
          zapisy,
        };
      });

      ok(!out.okno, 'nábor sa otvorí ako obrazovka, nie ako okno');
      ok(/Zvárači WIG/.test(out.nadpis), 's názvom náboru v nadpise', out.nadpis);

      // Všetko na jednom mieste. Nadpisy sekcií sa čítajú z `textContent` —
      // `innerText` na nich uplatní veľké písmená z CSS a hľadanie podľa
      // slova by potom padlo na niečom, čo je v poriadku.
      const ma = (x) => out.sekcie.some(s => s.includes(x));
      ok(ma('Zadanie'), 'je tam zadanie od kolegu', out.sekcie.join(' | '));
      ok(ma('Zhrnutie zákazky'), 'zhrnutie zákazky', out.sekcie.join(' | '));
      ok(ma('Podklady po kanáloch'), 'podklady po kanáloch', out.sekcie.join(' | '));
      ok(ma('Kde sme inzerovali'), 'kde sme inzerovali', out.sekcie.join(' | '));
      ok(ma('Pred zverejnením'), 'aj čo treba pred zverejnením', out.sekcie.join(' | '));
      ok(ma('Kandidáti z tohto náboru'), 'a kandidáti, ktorí sa z neho ozvali',
        out.sekcie.join(' | '));
      ok(/Zvárači Bazoš SK/.test(out.text), 'a je vidieť konkrétny inzerát', out.text.slice(0, 200));

      ok(out.kanaly.length === 10, 'desať kanálov — reklama a voiceover sú per krajina',
        `${out.kanaly.length}: ${out.kanaly.join(' | ')}`);
      ok(out.kanaly.some(k => /Bazoš SK/.test(k) && /hotové/.test(k)),
        'kanál s vyplnenými povinnými blokmi je hotový',
        out.kanaly.find(k => /Bazoš SK/.test(k)));
      // Toto je ten dôležitý: text je napísaný, ale sadzba nie je doplnená.
      ok(out.kanaly.some(k => /Bazoš CZ/.test(k) && /chýba/.test(k) && !/hotové/.test(k)),
        'kanál s nedoplnenou sadzbou sa nevydáva za hotový',
        out.kanaly.find(k => /Bazoš CZ/.test(k)));
      ok(/údaj|údaje|údajov/.test(out.text) && /\[XX\]/.test(out.text),
        'a appka pomenuje, čo treba doplniť');
      ok(out.fajky.some(k => /Bazoš SK/.test(k)),
        'hotový kanál má zelenú fajku', out.fajky.join(' | '));
      ok(!out.fajky.some(k => /Bazoš CZ/.test(k)),
        'a kanál s nedoplnenou sadzbou ju nemá — nie je pripravený na vloženie',
        out.fajky.join(' | '));

      ok(out.telo.bloky >= 4, 'v otvorenom kanáli sú bloky na kopírovanie',
        String(out.telo.bloky));
      ok(out.telo.sGapom >= 2, 'bloky s nedoplneným údajom sú zvýraznené',
        String(out.telo.sGapom));
      ok(out.telo.navrh, 'text od appky je označený ako návrh, nie ako hotové');
      ok(out.kopirovane === 'Svářeč [XX] €/hod., nástup [XX]',
        'tlačidlo Kopírovať vezme presne ten blok', String(out.kopirovane));

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Údaje z Nastavení: jeden riadok, jedno miesto ─────────────────────
    // Nastavenia sa načítavali na štyroch miestach, každé s vlastnou trvalou
    // pamäťou, a tri obrazovky ich nenačítali vôbec. Dokument preto odišiel
    // odberateľovi bez názvu firmy, bez IČO a bez IBAN-u — a po zmene
    // v Nastaveniach stará hodnota prežila až do obnovenia stránky.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const SETTINGS = [{
          id: 'cfg1',
          supplier: { name: 'Partner und Service s.r.o.', company_id: '57553921',
            address: 'Podzámska 4A, Nové Zámky', iban: 'SK1111110000001874050003' },
          staffing: { soka_pct: 14.7, withholding_pct: 15 },
          recruiting: { consent_script_sk: 'Dobrý deň, volám z {firma}. Súhlasíte?' },
        }];
        const DATA = {
          settings: SETTINGS,
          work_orders: [{ id: 'o1', kind: 'to_worker', order_number: 'OBJ-2026-0001',
            worker_id: 'w1', subcontract_id: 'sc1', scope: 'Sadrokartón 1. NP',
            price_model: 'unit', status: 'sent' }],
          workers: [{ id: 'w1', full_name: 'Jozef Malý', address: 'Nitra' }],
          subcontracts: [{ id: 'sc1', title: 'Ulm', site_city: 'Ulm' }],
          partners: [], invoices: [], assignments: [],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        const zapisy = [];
        DB.update = async (t, id, patch) => {
          if (t === 'settings') { Object.assign(SETTINGS[0], patch); zapisy.push(patch); }
          return { data: SETTINGS[0], error: null };
        };

        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        // Toto je to podstatné: na Nastaveniach nikto nebol, obrazovka
        // Nastavení sa ani nenačítala.
        Danubra.cfgRow = null;
        if (window.Cfg) { Cfg.row = null; Cfg.loaded = false; }
        await Danubra.loadCfg(true);

        const prvy = {
          nazov: Danubra.supplier().name || '',
          ico: Danubra.supplier().company_id || '',
          // Oddiel nastavení musí byť objekt, nie funkcia — compliance aj
          // marža z nej čítajú sadzby a z funkcie sa prečítať nedá.
          staffingJeObjekt: typeof Danubra.cfg('staffing') === 'object'
            && Danubra.cfg('staffing').soka_pct === 14.7,
          chybajuciOddiel: JSON.stringify(Danubra.cfg('neexistuje')),
          firmaVTexte: Danubra.fillFirm(SETTINGS[0].recruiting.consent_script_sk),
          pripravene: Danubra.supplierReady('Test'),
        };
        UI.closeModal();

        // Dokument objednávky: názov firmy sa naň musí dostať bez toho, aby
        // niekto predtým otvoril Nastavenia.
        let doklad = '';
        const povodneOpen = window.open;
        window.open = () => ({
          document: { open() {}, write: (h) => { doklad += h; }, close() {} },
          focus() {}, print() {} });
        Ord.rows = DATA.work_orders;
        Ord.workers = DATA.workers; Ord.subcontracts = DATA.subcontracts;
        Ord.partners = [];
        await Ord.document('o1');

        // Zmena v Nastaveniach musí byť na ďalšom doklade vidieť hneď —
        // nie až po obnovení stránky.
        Cfg.row = Danubra.cfgRow;
        await Cfg.patch('supplier', { ...Danubra.supplier(), name: 'P&S Bau GmbH' });
        doklad = '';
        await Ord.document('o1');
        const poZmene = doklad;

        // A bez názvu firmy dokument neodíde vôbec.
        Danubra.cfgRow = { id: 'cfg1', supplier: {} };
        doklad = '';
        await Ord.document('o1');
        const bezFirmy = {
          doklad,
          modal: (document.getElementById('ui-modal') || { textContent: '' })
            .textContent.replace(/\s+/g, ' ').trim(),
        };
        UI.closeModal();
        window.open = povodneOpen;

        return { prvy, prvyDoklad: poZmene, bezFirmy, zapisy };
      });

      ok(out.prvy.nazov === 'Partner und Service s.r.o.',
        'údaje z Nastavení má appka aj bez toho, aby na nich niekto bol', out.prvy.nazov);
      ok(out.prvy.ico === '57553921', 'vrátane IČO', out.prvy.ico);
      ok(out.prvy.staffingJeObjekt,
        'oddiel nastavení je objekt — compliance a marža z neho vedia čítať');
      ok(out.prvy.chybajuciOddiel === '{}',
        'chýbajúci oddiel je prázdny objekt, nie undefined', out.prvy.chybajuciOddiel);
      ok(/volám z Partner und Service/.test(out.prvy.firmaVTexte),
        'názov firmy sa doplní do textu súhlasu, nie je v ňom zapečený',
        out.prvy.firmaVTexte);
      ok(out.prvy.pripravene === true, 'vyplnené údaje prejdú kontrolou');

      ok(/P&amp;S Bau GmbH|P&S Bau GmbH/.test(out.prvyDoklad),
        'zmena v Nastaveniach je na ďalšom doklade hneď, nie po obnovení stránky',
        out.prvyDoklad.slice(0, 200));

      ok(out.bezFirmy.doklad === '',
        'bez názvu firmy sa doklad vôbec nevytlačí', out.bezFirmy.doklad.slice(0, 120));
      ok(/Chýbajú fakturačné údaje/.test(out.bezFirmy.modal),
        'namiesto toho appka povie, čo chýba', out.bezFirmy.modal.slice(0, 160));
      ok(/názov firmy/.test(out.bezFirmy.modal) && /IČO/.test(out.bezFirmy.modal),
        'a vymenuje to konkrétne', out.bezFirmy.modal.slice(0, 200));
      ok(/Otvoriť Nastavenia/.test(out.bezFirmy.modal),
        'a dá sa odtiaľ rovno kliknúť tam, kde sa to doplní');

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Hodiny: týždeň naraz a schválenie toho, čo je vidieť ──────────────
    // Človek na turnuse odrobí šesť dní. Predtým sa to zapisovalo šesťkrát
    // otvorením okna — a práve preto sa hodiny zapisovali so sklzom, čo je
    // riziko podľa §19 AEntG. Tu sa kontroluje, že týždeň je jedna obrazovka
    // a že hromadné schválenie berie presne to, čo je vo filtri.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const DATA = {
          // Streda 7. 10. 2026 je už zapísaná — nesmie sa zapísať druhýkrát.
          timesheets: [
            { id: 't1', assignment_id: 'a1', worker_id: 'w1', hours: 10, approved: false,
              work_date: '2026-10-07', activity_type: 'construction', period_id: null },
            { id: 't2', assignment_id: 'a1', worker_id: 'w1', hours: 8, approved: true,
              work_date: '2026-10-06', activity_type: 'construction', period_id: null },
            // Iný človek: september vo faktúre (nemení sa) a deň na inej zákazke.
            { id: 't3', assignment_id: 'a2', worker_id: 'w2', hours: 9, approved: false,
              work_date: '2026-09-15', activity_type: 'construction', period_id: 'pe0' },
            { id: 't4', assignment_id: 'a3', worker_id: 'w2', hours: 7, approved: true,
              work_date: '2026-10-08', activity_type: 'workshop', period_id: null },
          ],
          assignments: [{ id: 'a1', subcontract_id: 'sc1', worker_id: 'w1', status: 'active' },
            { id: 'a2', subcontract_id: 'sc1', worker_id: 'w2', status: 'active' },
            { id: 'a3', subcontract_id: 'sc2', worker_id: 'w2', status: 'active' }],
          workers: [{ id: 'w1', full_name: 'Jozef Malý' }, { id: 'w2', full_name: 'Peter Veľký' }],
          subcontracts: [{ id: 'sc1', title: 'Sadrokartón Ulm', work_type: 'construction' },
            { id: 'sc2', title: 'Hala Pasing', work_type: 'workshop' }],
          periods: [{ id: 'pe0', subcontract_id: 'sc1', status: 'invoiced', period_from: '2026-09-01', period_to: '2026-09-30' }],
          crews: [{ id: 'c1', name: 'Partia Ulm', status: 'active' }],
          crew_members: [{ id: 'cm1', crew_id: 'c1', worker_id: 'w1', joined_at: '2026-01-01', left_at: null }],
          hour_sheets: [{ id: 'h1', subcontract_id: 'sc1', iso_year: 2026, iso_week: 41, signed_at: '2026-10-10T12:00:00Z' }],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });

        const zapisane = [];
        DB.insertMany = async (t, rows) => { zapisane.push([t, rows]); return { data: rows, error: null }; };
        const updaty = [];
        DB.update = async (t, id, patch) => { updaty.push([t, id, patch]); return { data: null, error: null }; };

        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const view = document.getElementById('view');
        Danubra.route = 'timesheets';
        Tms.loaded = false;
        // Zoznam je `DataList`: obdobie (predvolene tento mesiac) sa nastaví
        // na október 2026 natvrdo, nech test nezávisí od dnešného dátumu.
        localStorage.setItem('danubra_dl_hodiny', JSON.stringify({ v: 1,
          f: { obdobie: { from: '2026-10-01', to: '2026-10-31' } } }));
        delete DataList._reg.hodiny;
        await Danubra.views.timesheets.call(Danubra, view);
        const ids = () => DataList.visible('hodiny').map(r => r.id).sort().join(',');
        const vOkt = ids();

        const veta = {
          text: (view.querySelector('.nowbox') || { textContent: '' })
            .textContent.replace(/\s+/g, ' ').trim(),
          hot: !!view.querySelector('.nowbox-hot'),
          help: !!view.querySelector('.nowbox .help-btn'),
        };

        // Týždeň: 7. 10. 2026 je streda — formulár sa musí zarovnať na pondelok.
        Tms.weekForm('a1', '2026-10-07');
        const m = document.getElementById('ui-modal');
        const riadky = [...m.querySelectorAll('.week-row')].length;
        const prvyDen = (m.querySelector('.week-row .week-day em') || {}).textContent || '';
        const hotove = [...m.querySelectorAll('.week-done')]
          .map(e => e.textContent.replace(/\s+/g, ' ').trim());

        Tms.fillWeek(8);
        const vyplnene = [...m.querySelectorAll('.week-h')]
          .map(e => ({ d: e.dataset.date, v: e.value }));
        const sucet = (document.getElementById('week-sum') || {}).textContent || '';

        await Tms.saveWeek();

        // Schválenie toho, čo je vo filtri. Potvrdenie sa preskočí.
        const povodne = UI.confirm;
        UI.confirm = async () => true;
        // Filtre zoznamu hodín. Obdobie september–október, aby bol vidieť
        // aj deň vo faktúre.
        DataList.set('hodiny', 'obdobie', { from: '2026-09-01', to: '2026-10-31' });
        const filtre = { vsetko: ids() };
        DataList.set('hodiny', 'stav', ['approved']); filtre.schvalene = ids();
        DataList.set('hodiny', 'stav', ['invoiced']); filtre.faktura = ids();
        DataList.set('hodiny', 'stav', []);
        DataList.set('hodiny', 'zakazka', 'sc2'); filtre.zakazka = ids();
        DataList.set('hodiny', 'zakazka', '');
        DataList.set('hodiny', 'partia', 'c1'); filtre.partia = ids();
        DataList.set('hodiny', 'partia', '');
        DataList.set('hodiny', 'late', true); filtre.late = ids();
        DataList.set('hodiny', 'late', false);
        const zamok = { lock: !!view.querySelector('.dl-row[data-dl-row="t3"] .ts-lock'),
          btn: !!view.querySelector('.dl-row[data-dl-row="t3"] .ts-btn'),
          podpis: (view.querySelector('.dl-row[data-dl-row="t1"] .dl-col-podpis') || {}).textContent || '' };
        const predZamkom = updaty.length;
        await Tms.toggleApprove('t3');
        zamok.zapis = updaty.length - predZamkom;
        filtre.export = DanubraDataList.csvRows(DataList.visible('hodiny'), DataList._reg.hodiny.cfg)[0].join('|');

        DataList.set('hodiny', 'clovek', 'w1');
        await Tms.approveShown();
        UI.confirm = povodne;

        return {
          vOkt, filtre, zamok,
          veta, riadky, prvyDen, hotove, vyplnene, sucet,
          zapisane: zapisane.map(([t, rows]) => ({ t, rows })),
          schvalene: updaty.filter(u => u[2] && u[2].approved === true).map(u => u[1]),
        };
      });

      ok(/Schváliť hodiny/.test(out.veta.text), 'hodiny hovoria, čo spraviť teraz',
        out.veta.text.slice(0, 140));
      ok(/1 výkaz za 10 hodín/.test(out.veta.text), 'a koľko hodín visí na schválení',
        out.veta.text.slice(0, 140));
      ok(out.veta.hot, 'sú to peniaze na stole, takže to horí');
      ok(out.veta.help, 'a je pri tom vysvetlivka');

      // Týždeň na jednej obrazovke.
      ok(out.riadky === 7, 'týždeň má sedem riadkov', String(out.riadky));
      ok(/5\.\s?10\./.test(out.prvyDen), 'a začína pondelkom, aj keď sa klikne na stredu',
        out.prvyDen);
      ok(out.hotove.length === 2 && /10 h už zapísaných/.test(out.hotove.join(' ')),
        'už zapísaný deň sa ukáže ako hotový, nie ako prázdne pole',
        out.hotove.join(' | '));

      // Predvyplnenie: pracovné dni áno, víkend nie.
      const pracovne = out.vyplnene.filter(x => x.v === '8').map(x => x.d);
      const vikend = out.vyplnene.filter(x => x.d === '2026-10-10' || x.d === '2026-10-11');
      ok(pracovne.length === 3, 'predvyplnia sa len pracovné dni, ktoré ešte nie sú zapísané',
        pracovne.join(','));
      ok(vikend.every(x => x.v === ''), 'víkend sa nepredvyplní — nie je to norma',
        JSON.stringify(vikend));
      ok(/24 hodín spolu/.test(out.sucet), 'a je vidieť súčet', out.sucet);

      // Zápis: jeden dotaz, tri dni, správne dátumy.
      ok(out.zapisane.length === 1, 'týždeň sa zapíše jedným dotazom, nie siedmimi',
        String(out.zapisane.length));
      const rows = (out.zapisane[0] || {}).rows || [];
      ok(rows.length === 3, 'zapíšu sa len dni, ktoré majú hodiny', String(rows.length));
      ok(rows.map(r => r.work_date).join(',') === '2026-10-05,2026-10-08,2026-10-09',
        'a už zapísaná streda sa nezapíše druhýkrát',
        rows.map(r => r.work_date).join(','));
      ok(rows.every(r => r.worker_id === 'w1' && r.assignment_id === 'a1'),
        'každý riadok vie, kto a na ktorej zákazke');

      // Hromadné schválenie berie to, čo je vo filtri.
      ok(out.schvalene.join(',') === 't1',
        'schváli sa presne to, čo je vo filtri neschválené', out.schvalene.join(','));

      // Zoznam hodín (DataList): filtre, stav, zámok uzavretého obdobia.
      ok(out.vOkt === 't1,t2,t4', 'hodiny: predvolené obdobie berie len svoj mesiac', out.vOkt);
      ok(out.filtre.vsetko === 't1,t2,t3,t4', 'hodiny: obdobie od–do rozšíri zoznam', out.filtre.vsetko);
      ok(out.filtre.schvalene === 't2,t4' && out.filtre.faktura === 't3',
        'hodiny: filter stavu — schválené a vo faktúre', JSON.stringify(out.filtre));
      ok(out.filtre.zakazka === 't4' && out.filtre.partia === 't1,t2',
        'hodiny: filter zákazky a partie', JSON.stringify(out.filtre));
      ok(out.filtre.late === 't1', 'hodiny: „neschválené 7+ dní" ukáže len to, čo mešká (nie deň vo faktúre)', out.filtre.late);
      ok(out.zamok.lock && !out.zamok.btn && out.zamok.zapis === 0,
        'hodiny: deň vo faktúre má zámok namiesto tlačidiel a schválenie sa nezmení', JSON.stringify(out.zamok));
      ok(/10\.\s?10\./.test(out.zamok.podpis),
        'hodiny: pri dni je podpis majstra z týždenného výkazu', out.zamok.podpis);
      ok(/Stav/.test(out.filtre.export) && /Podpis majstra/.test(out.filtre.export) && /Partia/.test(out.filtre.export),
        'hodiny: export CSV má stav, partiu aj podpis', out.filtre.export);

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Zákazka: päť krokov a jedna veta ──────────────────────────────────
    // Profil zákazky má deväť sekcií a všetko potrebné v nich je — ale nikde
    // nebolo napísané, **čo treba spraviť teraz**. Tu sa kontroluje, že to
    // tam je: jedna veta, päť krokov pod ňou, a v zozname riadok o tom,
    // v ktorom kroku zákazka stojí.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const DATA = {
          subcontracts: [{
            id: 'sc1', title: 'Sadrokartón Ulm', status: 'active', partner_id: 'p1',
            scope: 'Sadrokartón 1. NP, 420 m²', charge_rate: 34, billing_model: 'hourly',
            date_from: '2026-09-01', date_to: '2026-12-31', work_type: 'construction',
            site_city: 'Ulm',
          }],
          partners: [{ id: 'p1', name: 'GU Ulm GmbH', country: 'DE', ust_id: 'DE123456789' }],
          assignments: [
            { id: 'a1', subcontract_id: 'sc1', worker_id: 'w1', status: 'active',
              charge_rate: 34, worker_rate: 22, date_from: '2026-09-01' },
          ],
          workers: [{ id: 'w1', full_name: 'Jozef Malý', legal_form: 'szco' }],
          // Hodiny sú zapísané a schválené, ale obdobie nikto nezaložil —
          // presne tá tichá diera, ktorú má reťazec ukázať.
          timesheets: [
            { id: 't1', assignment_id: 'a1', worker_id: 'w1', hours: 8,
              approved: true, period_id: null, work_date: '2026-09-10' },
          ],
          periods: [], invoices: [], worker_documents: [], compliance: [],
          overrides: [], assignment_checks: [], subcontract_accommodations: [],
          accommodations: [], crews: [], v_lodging_occupancy: [], v_worker_stay: [],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const view = document.getElementById('view');
        Danubra.route = 'subcontracts';
        Sub.loaded = false; Sub.openId = null;
        await Danubra.views.subcontracts.call(Danubra, view);

        // Zoznam je `DataList`: riadok zákazky má stĺpec „Krok · čo chýba".
        const zoznam = {
          riadok: [...view.querySelectorAll('.dl-row .dl-col-krok')]
            .map(e => e.textContent.replace(/\s+/g, ' ').trim()),
          hot: !!view.querySelector('.dl-row.is-hot'),
        };

        Sub.openId = 'sc1';
        await Danubra.views.subcontracts.call(Danubra, view);

        // Kroky sú v základe zbalené; ten, čo je na rade, otvorí „Ukázať" v páse.
        const zbalene = view.querySelectorAll('.js-step.is-open').length;
        const ukazat = ((view.querySelector('.js-now .btn') || { getAttribute: () => '' }).getAttribute('onclick') || '');
        Sub.step = 'papiere';
        await Danubra.views.subcontracts.call(Danubra, view);
        Sub.step = undefined;

        const txt = (e) => e.textContent.replace(/\s+/g, ' ').trim();
        return {
          zoznam, zbalene, ukazat,
          teraz: txt(view.querySelector('.js-now') || { textContent: '' }),
          kroky: [...view.querySelectorAll('.js-step .js-main b')].map(txt),
          stavy: [...view.querySelectorAll('.js-step')]
            .map(e => (e.className.match(/st-(ok|bad|todo)/) || [])[1]),
          otvorene: [...view.querySelectorAll('.js-step.is-open')].map(e => e.id),
          tlacidla: view.querySelectorAll('.js-step.is-open .js-body .btn').length,
          sekTaby: view.querySelectorAll('.sec-tab').length,
          retazec: DanubraChain.STEPS.map(k => `${k.n}. ${k.title}`).join(' | '),
        };
      });

      // Zákazka je sedem krokov pod sebou — nie záložky, ktoré treba preklikať.
      ok(/Teraz · krok \d zo 7/.test(out.teraz), 'navrchu je jedna veta, čo spraviť teraz',
        out.teraz.slice(0, 160));
      ok(out.kroky.length === 7, 'pod tým je sedem krokov',
        `${out.kroky.length}: ${out.kroky.join(' | ')}`);
      ok(out.kroky[0] === '1. Dopyt a ponuka' && out.kroky[6] === '7. Hodiny a faktúra',
        'od dopytu po faktúru', out.kroky.join(' | '));
      // Tie isté čísla a názvy ako na „Dnes", v „Ako to ide" a na Papieroch.
      ok(out.kroky.join(' | ') === out.retazec,
        'kroky zákazky sa volajú rovnako ako kroky na Dnes a v Ako to ide', out.kroky.join(' | '));
      ok(out.stavy.filter(s => s === 'ok').length >= 2,
        'čo je hotové, je zelené', out.stavy.join(','));
      ok(out.zbalene === 0 && /Sub\.openStep\('papiere'\)/.test(out.ukazat),
        'kroky sú zbalené a „Ukázať" otvorí ten, ktorý je na rade (papiere — ľudia sú na stavbe bez nich)', `${out.zbalene} ${out.ukazat}`);
      ok(out.otvorene.length === 1 && out.otvorene[0] === 'js-papiere',
        'po otvorení je rozbalený práve ten krok', out.otvorene.join(','));
      ok(out.tlacidla > 0, 'a je v ňom tlačidlo, ktorým sa to dá spraviť', String(out.tlacidla));
      ok(out.sekTaby === 0, 'záložky detailu už nie sú');

      // V zozname musí byť vidieť, v ktorom kroku zákazka stojí. Tu je to
      // krok 2: človek je na stavbe, ale register compliance je prázdny —
      // a to je presne to, čo má mať prednosť pred nezúčtovanými hodinami.
      ok(out.zoznam.riadok.length === 1,
        'v zozname je pri zákazke riadok o tom, kde stojí',
        JSON.stringify(out.zoznam.riadok));
      ok(/^\d\/7 · /.test(out.zoznam.riadok[0] || ''),
        'a koľkatý zo siedmich krokov to je', out.zoznam.riadok[0]);
      ok(/4\/7 · Papiere ľudí/.test(out.zoznam.riadok[0] || ''),
        'chýbajúce papiere majú prednosť pred hodinami', out.zoznam.riadok[0]);
      ok(out.zoznam.hot,
        'a keď sú ľudia na stavbe bez papierov, riadok je označený ako horiaci (is-hot)');

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Zoznam s filtrami (DataList) na Zákazkách ─────────────────────────
    // „Chýbajú mi všade filtre." Zoznam zákaziek je spoločný komponent:
    // predvolene otvorené zákazky, prepínač „Len s problémom", hľadanie bez
    // straty kurzora, zoradenie v hlavičke, čipy, zapamätanie a na telefóne
    // karta bez pretekania do boku.
    {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const setup = async () => page.evaluate(async () => {
        const DATA = {
          subcontracts: [
            { id: 's1', title: 'Wohnpark Feuerbach', status: 'active', partner_id: 'p1', site_city: 'Stuttgart',
              contract_number: 'ZAK-1', work_type: 'construction', charge_rate: 34, date_from: '2026-09-01' },
            { id: 's2', title: 'Hala Pasing', status: 'won', partner_id: 'p2', site_city: 'München',
              contract_number: 'ZAK-2', work_type: 'workshop', charge_rate: 33 },
            { id: 's3', title: 'Bürogebäude Augsburg', status: 'completed', partner_id: 'p2', site_city: 'Augsburg',
              contract_number: 'ZAK-3', work_type: 'construction' },
            { id: 's4', title: 'Sanácia Ulm', status: 'draft', partner_id: 'p1', site_city: 'Ulm', contract_number: 'ZAK-4' },
            { id: 's5', title: 'Lagerhalle Ingolstadt', status: 'lost', partner_id: 'p2', site_city: 'Ingolstadt' },
          ],
          partners: [{ id: 'p1', name: 'GU Ulm GmbH' }, { id: 'p2', name: 'Bau Pasing GmbH' }],
          assignments: [{ id: 'a1', subcontract_id: 's1', worker_id: 'w1', status: 'active', date_from: '2026-09-01' }],
          workers: [{ id: 'w1', full_name: 'Jozef Malý', legal_form: 'szco' }],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        Danubra.route = 'subcontracts';
        Sub.loaded = false; Sub.openId = null;
        window.__otvorene = [];
        Sub.detail = (id) => { window.__otvorene.push(id); };
        await Danubra.views.subcontracts.call(Danubra, document.getElementById('view'));
      });
      const stav = () => page.evaluate(() => {
        const v = document.getElementById('view');
        const t = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
        return {
          nazvy: [...v.querySelectorAll('.dl-row .dl-col-zakazka b')].map(t),
          pocet: t(v.querySelector('.dl-count')),
          cipy: [...v.querySelectorAll('.dl-chip')].map(t),
          sort: [...v.querySelectorAll('.dl-th[aria-sort]')].map(e => `${t(e)}=${e.getAttribute('aria-sort')}`),
          sekcie: [...v.querySelectorAll('.dl-sec')].map(t),
          fokus: document.activeElement && document.activeElement.getAttribute('data-dl-a'),
          ulozene: (() => { try { return JSON.parse(localStorage.getItem('danubra_dl_zakazky') || 'null'); } catch { return null; } })(),
        };
      });

      await page.evaluate(() => { try { localStorage.removeItem('danubra_dl_zakazky'); } catch {} });
      await setup();
      const s0 = await stav();
      ok(s0.nazvy.length === 3 && !s0.nazvy.includes('Bürogebäude Augsburg') && !s0.nazvy.includes('Lagerhalle Ingolstadt'),
        'zákazky: predvolene len otvorené (bez ukončených a prehratých)', s0.nazvy.join(', '));
      ok(/^3 z 5 zákaziek$/.test(s0.pocet), 'pri zozname je „X z Y"', s0.pocet);
      ok(s0.cipy.some(c => /Stav: Otvorené/.test(c)), 'predvolený filter je vidieť ako čip', s0.cipy.join(' | '));
      ok(s0.nazvy[0] === 'Wohnpark Feuerbach', 'navrchu je zákazka, ktorá horí (ľudia bez papierov)', s0.nazvy.join(', '));
      ok(s0.sort.some(x => /Krok/.test(x) && /=ascending$/.test(x)), 'hlavička hovorí, podľa čoho je zoradené (aria-sort)', s0.sort.join(' | '));

      // Prepínač „Len s problémom".
      await page.click('.dl-tog[data-k="problem"]');
      const s1 = await stav();
      ok(s1.nazvy.length >= 1 && s1.nazvy.every(n => n !== 'Sanácia Ulm') && s1.nazvy.includes('Wohnpark Feuerbach'),
        '„Len s problémom" nechá len zákazky, kde niečo horí', s1.nazvy.join(', '));
      ok(s1.cipy.some(c => /Len s problémom/.test(c)), 'zapnutý prepínač má čip', s1.cipy.join(' | '));
      ok(s1.ulozene && s1.ulozene.f && s1.ulozene.f.problem === true, 'filter sa zapamätá v prehliadači',
        JSON.stringify(s1.ulozene));

      // Hľadanie: píše sa bez straty kurzora, zoznam sa prekreslí sám.
      await page.click('.dl-chip button[data-k="problem"]');
      await page.click('.dl-search input');
      await page.keyboard.type('pasing', { delay: 30 });
      await page.waitForTimeout(400);
      const s2 = await stav();
      ok(s2.nazvy.length === 1 && s2.nazvy[0] === 'Hala Pasing', 'hľadanie nájde zákazku', s2.nazvy.join(', '));
      ok(s2.fokus === 'q', 'pri písaní sa nestratí kurzor z poľa hľadania', String(s2.fokus));
      ok(s2.cipy.some(c => /Hľadanie: „pasing"/.test(c)), 'hľadanie je vidieť ako čip', s2.cipy.join(' | '));
      await page.keyboard.type(' ulm', { delay: 20 });
      await page.waitForTimeout(400);
      const s2b = await page.evaluate(() => document.querySelector('.dl-empty') ? document.querySelector('.dl-empty').textContent.replace(/\s+/g, ' ') : '');
      ok(/Filtrom nič nezodpovedá/.test(s2b) && /Zrušiť filtre/.test(s2b), 'prázdny výsledok filtra sa netvári ako prázdna databáza', s2b.trim().slice(0, 120));

      // Zrušiť filtre → všetko.
      await page.click('.dl-sub [data-dl-a="clear"]');
      const s3 = await stav();
      ok(s3.nazvy.length === 5 && /^5 zákaziek$/.test(s3.pocet), '„Zrušiť filtre" ukáže všetky zákazky', `${s3.pocet}: ${s3.nazvy.join(', ')}`);
      ok(await page.evaluate(() => document.querySelector('.dl-search input').value === ''), 'a vyprázdni aj hľadanie');

      // Zoradenie klikom na hlavičku.
      await page.click('.dl-th.dl-col-zakazka .dl-sort');
      const s4 = await stav();
      ok(s4.nazvy.join('|') === [...s4.nazvy].sort((a, b) => a.localeCompare(b, 'sk')).join('|'), 'klik na „Zákazka" zoradí podľa názvu', s4.nazvy.join(', '));
      ok(s4.sort.some(x => /Zákazka=ascending/.test(x)), 'a hlavička to povie', s4.sort.join(' | '));
      await page.click('.dl-th.dl-col-zakazka .dl-sort');
      const s5 = await stav();
      ok(s5.nazvy[0] === 'Wohnpark Feuerbach' && s5.sort.some(x => /Zákazka=descending/.test(x)), 'druhý klik obráti poradie', s5.nazvy.join(', '));

      // Filter Stav v rozbaľovacom okne a zoskupenie podľa stavu.
      await page.click('details.dl-dd[data-dl-dd="stav"] > summary');
      await page.click('details.dl-dd[data-dl-dd="stav"] input[data-v="completed"]');
      const s6 = await page.evaluate(() => ({
        open: !!document.querySelector('details.dl-dd[data-dl-dd="stav"][open]'),
        n: document.querySelectorAll('.dl-row').length,
      }));
      ok(s6.n === 1 && s6.open, 'zaškrtnutie stavu filtruje a okno zostane otvorené', JSON.stringify(s6));
      await page.click('details.dl-dd[data-dl-dd="stav"] [data-dl-a="clr"]').catch(() => {});
      await page.evaluate(() => { DataList.set('zakazky', 'stav', []); });
      await page.click('details.dl-view > summary');
      await page.click('details.dl-view [data-dl-a="group"][data-v="stav"]');
      const s7 = await stav();
      ok(s7.sekcie.length >= 4 && /Prebieha 1/.test(s7.sekcie.join('|')), 'zoskupenie podľa stavu: sekcie s počtom', s7.sekcie.join(' | '));

      // Klik na riadok otvorí zákazku; klik na odberateľa nie.
      await page.click('.dl-row[data-dl-row="s2"] .dl-col-zakazka');
      await page.click('.dl-row[data-dl-row="s2"] .dl-acts .dl-act');
      const otv = await page.evaluate(() => window.__otvorene.slice());
      ok(JSON.stringify(otv) === '["s2","s2"]', 'klik na riadok aj na šípku otvorí detail zákazky', JSON.stringify(otv));
      const kurzor = await page.evaluate(() => getComputedStyle(document.querySelector('.dl-row.is-click')).cursor);
      ok(kurzor === 'pointer', 'riadok má pod myšou ruku', kurzor);

      // Znovu otvorená obrazovka (nové načítanie): filtre a zoradenie sa vrátia, hľadanie nie.
      await page.evaluate(() => { DataList.set('zakazky', 'problem', true); delete DataList._reg.zakazky; });
      await setup();
      const s8 = await stav();
      ok(s8.cipy.some(c => /Len s problémom/.test(c)) && s8.sekcie.length > 0, 'po návrate sú filtre aj zoskupenie zapamätané',
        `${s8.cipy.join(' | ')} / ${s8.sekcie.length}`);

      // Telefón: karta, nič nepreteká do boku, filtre sú v paneli.
      await page.evaluate(() => { localStorage.removeItem('danubra_dl_zakazky'); delete DataList._reg.zakazky; });
      await page.setViewportSize({ width: 390, height: 844 });
      await setup();
      await page.waitForTimeout(200);
      const m = await page.evaluate(() => {
        const row = document.querySelector('.dl-row');
        const head = document.querySelector('.dl-head');
        const r = document.querySelector('.dl').getBoundingClientRect();
        const prec = [...document.querySelectorAll('.dl, .dl *')].filter(e => {
          const b = e.getBoundingClientRect();
          return b.width && b.right > window.innerWidth + 1 && !e.closest('.dl-pop, details:not([open])');
        }).map(e => e.className).slice(0, 5);
        return {
          flex: getComputedStyle(row).display, head: getComputedStyle(head).display,
          scroll: document.documentElement.scrollWidth, sirka: Math.round(r.width), prec,
          dd: getComputedStyle(document.querySelector('.dl-filters .dl-dd')).display,
          btn: getComputedStyle(document.querySelector('.dl-more-btn')).display,
        };
      });
      ok(m.flex === 'flex' && m.head === 'none', 'na telefóne je riadok karta a hlavička stĺpcov skrytá', JSON.stringify(m));
      ok(m.scroll <= 390 && !m.prec.length, 'na telefóne nič nepreteká do boku', `${m.scroll} ${m.prec.join(', ')}`);
      ok(m.dd === 'none' && m.btn !== 'none', 'filtre sú na telefóne pod tlačidlom „Filtre"', JSON.stringify(m));
      await page.click('.dl-more-btn');
      const p = await page.evaluate(() => [...document.querySelectorAll('.dl-panel .dl-pf')]
        .filter(e => getComputedStyle(e).display !== 'none').map(e => e.querySelector('.dl-pf-l').textContent.trim()));
      ok(p.length === 7 && p.includes('Stav') && p.includes('Obdobie'), 'panel „Filtre" má na telefóne všetky filtre', p.join(', '));

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Zoznamy: Ubytovania, Partie, Archív (DataList) ────────────────────
    // Každý má lištu filtrov a riadky po stĺpcoch. Tu sa kontroluje, že
    // filtre naozaj filtrujú (aj kliknutím), že „čo horí" je navrchu a že
    // z Archívu sa vracia do správnej tabuľky.
    {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      await page.evaluate(() => {
        const dnes = new Date().toISOString().slice(0, 10);
        const DATA = {
          accommodations: [
            { id: 'u1', name: 'Pension Linde', city: 'Stuttgart', country: 'DE', max_persons: 6, price_per_bed_night: 24, verification_status: 'verified' },
            { id: 'u2', name: 'Zimmer Seeblick', city: 'Wörthsee', country: 'DE', max_persons: 4, price_per_bed_night: 28, verification_status: 'new' },
            { id: 'u3', name: 'Hostel Ulm', city: 'Ulm', country: 'DE', max_persons: 20, verification_status: 'not_cooperating' },
          ],
          v_lodging_occupancy: [
            { lodging_id: 'l1', subcontract_id: 's1', accommodation_id: 'u1', occupied_now: 2, date_from: '2026-01-01', date_to: null },
            { lodging_id: 'l2', subcontract_id: 's1', accommodation_id: 'u2', occupied_now: 4, date_from: '2026-01-01', date_to: null },
          ],
          subcontracts: [{ id: 's1', title: 'Wohnpark', status: 'active', site_city: 'Stuttgart' },
            { id: 's2', title: 'Hala Pasing', status: 'active', site_city: 'München' }],
          workers: [{ id: 'w1', full_name: 'Jozef Malý', status: 'deployed' }, { id: 'w2', full_name: 'Peter Veľký', status: 'deployed' },
            { id: 'w3', full_name: 'Ján Novák', status: 'ready' }],
          crews: [{ id: 'c1', name: 'Partia Nitra', status: 'active', trade_key: 'zvarac', leader_worker_id: 'w1' },
            { id: 'c2', name: 'Prázdna partia', status: 'active' },
            { id: 'c3', name: 'Stará partia', status: 'paused' }],
          crew_members: [{ id: 'm1', crew_id: 'c1', worker_id: 'w1', role: 'leader', joined_at: '2026-01-01' },
            { id: 'm2', crew_id: 'c1', worker_id: 'w2', role: 'member', joined_at: '2026-01-01' },
            { id: 'm3', crew_id: 'c3', worker_id: 'w3', role: 'member', joined_at: '2026-01-01' }],
          assignments: [{ id: 'a1', worker_id: 'w1', subcontract_id: 's2', status: 'active', date_from: '2026-01-01', date_to: null }],
        };
        const ARCH = {
          workers: [{ id: 'x1', label: 'Milan Starý', archived_at: '2026-08-12T14:00:00Z', archived_by: 'test' }],
          tasks: [{ id: 'x2', label: 'Zavolať (duplicitná)', archived_at: dnes + 'T08:00:00Z', archived_by: 'test' }],
        };
        window.__rpc = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.signedDocUrls = async () => new Map();
        DB.rpc = async (n, a) => {
          window.__rpc.push([n, a]);
          if (n === 'archived') return { data: (ARCH[a.p_table] || []).map(x => ({ ...x })), error: null };
          if (n === 'unarchive') return { data: 1, error: null };
          return { data: null, error: null };
        };
        UI.confirm = async () => true;
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ user_id: 'test', full_name: 'Štefan Varga', role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        for (const k of ['ubytovania', 'partie', 'archiv']) { localStorage.removeItem('danubra_dl_' + k); delete DataList._reg[k]; }
      });
      const ids = (id) => page.evaluate((x) => DataList.visible(x).map(r => r.id).join(','), id);

      // Ubytovania: aktívne (pri bežiacej zákazke) navrchu, prepínače kliknutím.
      await page.evaluate(async () => { Danubra.route = 'accommodations'; Acc.loaded = false;
        await Danubra.views.accommodations.call(Danubra, document.getElementById('view')); });
      const u = { poradie: await ids('ubytovania'),
        obsadene: await page.evaluate(() => (document.querySelector('.dl-row[data-dl-row="u2"] .dl-col-miesta') || {}).textContent.replace(/\s+/g, ' ').trim()) };
      await page.click('.dl-tog[data-k="volne"]');
      u.volne = await ids('ubytovania');
      await page.click('.dl-tog[data-k="volne"]');
      await page.click('.dl-tog[data-k="aktivne"]');
      u.aktivne = await ids('ubytovania');
      await page.click('.dl-tog[data-k="aktivne"]');
      await page.click('details.dl-dd[data-dl-dd="mesto"] > summary');
      await page.click('details.dl-dd[data-dl-dd="mesto"] .dl-opt[data-v="Ulm"]');
      u.mesto = await ids('ubytovania');
      u.cip = await page.evaluate(() => [...document.querySelectorAll('.dl-chip')].map(c => c.textContent.replace(/\s+/g, ' ').trim()).join(' | '));
      ok(u.poradie.startsWith('u1,u2') || u.poradie.startsWith('u2,u1'), 'Ubytovania: aktívne pri bežiacej zákazke sú navrchu', u.poradie);
      ok(/4\s*\/\s*4/.test(u.obsadene) && /plné/.test(u.obsadene), 'Ubytovania: obsadené / kapacita a „plné"', u.obsadene);
      ok(u.volne === 'u1,u3' || u.volne === 'u3,u1' || u.volne.split(',').sort().join(',') === 'u1,u3', 'Ubytovania: „S voľným miestom" skryje plné', u.volne);
      ok(u.aktivne.split(',').sort().join(',') === 'u1,u2', 'Ubytovania: „Aktívne" ukáže len tie, kde sa dnes býva', u.aktivne);
      ok(u.mesto === 'u3' && /Mesto: Ulm/.test(u.cip), 'Ubytovania: filter mesta z rozbaľovacieho okna, s čipom', `${u.mesto} · ${u.cip}`);

      // Partie: predvolene aktívne, „čo treba pozrieť" navrchu, filter zákazky.
      await page.evaluate(async () => { Danubra.route = 'crews'; Crews.loaded = false; Wrk.loaded = false;
        await Danubra.views.crews.call(Danubra, document.getElementById('view')); });
      const p = { predvolene: await ids('partie'),
        predak: await page.evaluate(() => (document.querySelector('.dl-row[data-dl-row="c1"] .dl-col-predak') || {}).textContent.trim()),
        kde: await page.evaluate(() => (document.querySelector('.dl-row[data-dl-row="c1"] .dl-col-kde') || {}).textContent.replace(/\s+/g, ' ').trim()) };
      await page.evaluate(() => DataList.set('partie', 'zakazka', 's2'));
      p.zakazka = await ids('partie');
      await page.evaluate(() => { DataList.set('partie', 'zakazka', ''); DataList.set('partie', 'stav', []); });
      p.vsetky = await ids('partie');
      await page.evaluate(() => DataList.set('partie', 'predak', true));
      p.bezPredaka = await ids('partie');
      ok(p.predvolene.split(',')[0] === 'c2' && !p.predvolene.includes('c3'),
        'Partie: predvolene aktívne, prázdna partia (treba pozrieť) navrchu', p.predvolene);
      ok(/Jozef Malý/.test(p.predak) && /Hala Pasing/.test(p.kde), 'Partie: predák a kde sú nasadení', `${p.predak} · ${p.kde}`);
      ok(p.zakazka === 'c1' && p.vsetky.split(',').length === 3, 'Partie: filter zákazky a stavu', `${p.zakazka} · ${p.vsetky}`);
      ok(p.bezPredaka.split(',').sort().join(',') === 'c2,c3', 'Partie: „Bez predáka"', p.bezPredaka);

      // Archív: všetky druhy naraz, filter druhu, vrátenie do správnej tabuľky.
      await page.evaluate(async () => { Danubra.route = 'archiv'; Arv.loadedFor = null;
        await Danubra.views.archiv.call(Danubra, document.getElementById('view')); });
      const a = { vsetko: await ids('archiv') };
      await page.evaluate(() => DataList.set('archiv', 'druh', ['workers']));
      a.ludia = await ids('archiv');
      await page.evaluate(() => { DataList.set('archiv', 'druh', []); DataList.set('archiv', 'nedavno', true); });
      a.nedavno = await ids('archiv');
      await page.evaluate(() => DataList.set('archiv', 'nedavno', false));
      await page.click('.dl-row[data-dl-row="workers:x1"] button.btn');
      await page.waitForTimeout(150);
      a.vratene = await page.evaluate(() => JSON.stringify(window.__rpc.filter(x => x[0] === 'unarchive').map(x => x[1])));
      ok(a.vsetko === 'tasks:x2,workers:x1', 'Archív: všetky druhy naraz, najnovšie navrchu', a.vsetko);
      ok(a.ludia === 'workers:x1' && a.nedavno === 'tasks:x2', 'Archív: filter druhu a „Posledných 30 dní"', `${a.ludia} · ${a.nedavno}`);
      ok(/"p_table":"workers","p_id":"x1"/.test(a.vratene), 'Archív: „Vrátiť späť" ide do tabuľky záznamu', a.vratene);
      ok(chyby.length === 0, 'Zoznamy (Ubytovania, Partie, Archív): nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Zoznamy v Zákazkách: Dopyty, Ponuky, Odberatelia, Zmluvy, Objednávky ──
    // Všetky päť sú `DataList`: predvolený výber stavu, „čo horí" navrchu,
    // prepínač podľa obrazovky (s problémom / po platnosti / bez USt-IdNr /
    // končí čoskoro), výber v rozbaľovacom filtri a export toho, čo je vidieť.
    {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const den = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
        const DATA = {
          trades: [{ key: 'zvarac', name_sk: 'Zvárač' }, { key: 'murar', name_sk: 'Murár' }],
          opportunities: [
            { id: 'o1', title: 'Hala Pasing', status: 'checking', company_name: 'Bau Pasing GmbH', company_vat: 'DE1',
              verify_result: { valid: true }, contact_phone: '1', trade_key: 'zvarac', headcount: 2, city: 'München',
              rate_client: 34, rate_worker: 22, start_date: den(20), created_at: den(-9) + 'T08:00:00Z' },
            { id: 'o2', title: 'Kotolňa Wörthsee', status: 'new', company_name: 'GU Ulm GmbH', created_at: den(-3) + 'T08:00:00Z' },
            { id: 'o3', title: 'Raffinerie', status: 'lost', company_name: 'Petro GmbH', created_at: den(-40) + 'T08:00:00Z' },
            { id: 'o4', title: 'Duplicita Pasing', status: 'new', company_name: 'Bau Pasing GmbH',
              archived_at: den(-1) + 'T08:00:00Z', archived_reason: 'Duplicita', created_at: den(-5) + 'T08:00:00Z' },
          ],
          partners: [
            { id: 'p1', name: 'GU Ulm GmbH', ust_idnr: 'DE111', vies_result: { valid: true }, city: 'Ulm', is_construction: true },
            { id: 'p2', name: 'Bau Pasing GmbH', city: 'München', is_construction: true },
            { id: 'p3', name: 'Metall Nord GmbH', ust_idnr: 'DE222', vies_result: { valid: false }, city: 'Hamburg', is_construction: false },
          ],
          subcontracts: [{ id: 's1', partner_id: 'p1', title: 'Wohnpark', status: 'active' }],
          invoices: [
            { id: 'i1', partner_id: 'p1', total: 5000, status: 'sent', issue_date: den(-50), due_date: den(-20) },
            { id: 'i2', partner_id: 'p3', total: 900, status: 'cancelled', issue_date: den(-50), due_date: den(-20) },
          ],
          quotes: [
            { id: 'q1', quote_number: 'PON-1', title: 'Zvárači Wörthsee', status: 'sent', partner_id: 'p1', trade_key: 'zvarac',
              charge_rate: 36, worker_rate: 23, overhead_per_hour: 4, hours_per_month: 168, valid_until: den(-4) },
            { id: 'q2', quote_number: 'PON-2', title: 'Murári Ulm', status: 'draft', partner_id: 'p2', trade_key: 'murar',
              charge_rate: 30, worker_rate: 31, overhead_per_hour: 2, hours_per_month: 160, valid_until: den(20) },
            { id: 'q3', quote_number: 'PON-3', title: 'Feuerbach', status: 'accepted', partner_id: 'p1',
              charge_rate: 34, worker_rate: 22, overhead_per_hour: 4, hours_per_month: 168, valid_until: den(-60) },
          ],
          contracts: [
            { id: 'k1', contract_number: 'ZML-1', title: 'Wohnpark obklady', partner_id: 'p1', kind: 'werkvertrag', status: 'active',
              date_from: den(-60), date_to: den(10), scope: 'Obklady.', storage_path: 'x.pdf' },
            { id: 'k2', contract_number: 'ZML-2', title: 'Hala Pasing', partner_id: 'p2', kind: 'werkvertrag', status: 'active',
              date_from: den(-120), date_to: den(-3), scope: 'Oceľ.' },
            { id: 'k3', contract_number: 'ZML-3', title: 'Rámcová GU Ulm', partner_id: 'p1', kind: 'framework', status: 'signed',
              date_from: den(-200), date_to: den(400), scope: 'Rámec.' },
            { id: 'k4', contract_number: 'ZML-0', title: 'Augsburg', partner_id: 'p2', kind: 'werkvertrag', status: 'ended',
              date_from: den(-300), date_to: den(-100), scope: 'Priečky.' },
          ],
          contract_amendments: [{ id: 'am1', contract_id: 'k2', field: 'charge_rate', old_value: '32', new_value: '33' }],
          workers: [{ id: 'w1', full_name: 'Ján Novák' }],
          worker_documents: [],
          assignments: [{ id: 'a1', subcontract_id: 's1', worker_id: 'w1', status: 'active' }],
          work_orders: [
            { id: 'wo1', kind: 'customer', order_number: 'OBJ-1', title: 'Trockenbau', partner_id: 'p1', subcontract_id: 's1',
              their_ref: '4500123456', status: 'confirmed', scope: 'Wände' },
            { id: 'wo2', kind: 'worker', order_number: 'OBJ-2', title: 'Priečky', worker_id: 'w1', assignment_id: 'a1',
              subcontract_id: 's1', status: 'draft', date_from: den(2) },
            { id: 'wo3', kind: 'customer', order_number: 'OBJ-3', title: 'Hala', partner_id: 'p2', status: 'done', scope: 'Hala' },
          ],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        DB.signedDocUrls = async () => new Map();
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        const view = document.getElementById('view');
        const t = (e) => (e ? e.textContent.replace(/\s+/g, ' ').trim() : '');
        const ids = () => [...view.querySelectorAll('.dl-row')].map(r => r.getAttribute('data-dl-row'));
        const klik = (sel) => { const e = view.querySelector(sel); if (e) e.click(); return !!e; };
        const otvor = async (route, mod, id) => {
          try { localStorage.removeItem(`danubra_dl_${id}`); } catch {}
          delete DataList._reg[id];
          Danubra.route = route;
          window[mod].loaded = false;
          if ('openId' in window[mod]) window[mod].openId = null;
          await Danubra.views[route].call(Danubra, view);
        };
        const res = {};

        // Dopyty
        await otvor('opportunities', 'Opp', 'dopyty');
        res.opp = { start: ids(), teraz: !!view.querySelector('.nowbox'), cipy: [...view.querySelectorAll('.dl-chip')].map(t) };
        klik('.dl-tog[data-k="problem"]');
        res.opp.problem = ids();
        klik('.dl-chip button[data-k="problem"]');
        klik('details.dl-dd[data-dl-dd="stav"] > summary');
        klik('details.dl-dd[data-dl-dd="stav"] .dl-preset[data-i="2"]');
        res.opp.arch = ids();
        res.opp.vratit = (view.querySelector('.dl-row[data-dl-row="o4"] .dl-act') || {}).title || '';
        DataList.set('dopyty', 'stav', []);
        DataList.set('dopyty', 'firma', 'Bau Pasing GmbH');
        res.opp.firma = ids();

        // Ponuky
        await otvor('quotes', 'Quo', 'ponuky');
        res.quo = { start: ids(), chyba: t(view.querySelector('.dl-row[data-dl-row="q2"] .dl-col-kontrola')),
          plati: t(view.querySelector('.dl-row[data-dl-row="q1"] .dl-col-plati')) };
        klik('.dl-tog[data-k="po_platnosti"]');
        res.quo.po = ids();
        const inst = DataList._reg.ponuky;
        res.quo.csv = DanubraDataList.csvRows(DataList.visible('ponuky'), inst.cfg);

        // Odberatelia
        await otvor('partners', 'Prt', 'odberatelia');
        res.prt = { start: ids(), dlh: t(view.querySelector('.dl-row[data-dl-row="p1"] .dl-col-peniaze')) };
        klik('.dl-tog[data-k="bez_ust"]');
        res.prt.bezUst = ids();
        klik('.dl-tog[data-k="bez_ust"]');
        klik('.dl-tog[data-k="po_splatnosti"]');
        res.prt.po = ids();
        klik('.dl-tog[data-k="po_splatnosti"]');
        klik('details.dl-dd[data-dl-dd="typ"] > summary');
        klik('details.dl-dd[data-dl-dd="typ"] [data-dl-a="set"][data-v="dielna"]');
        res.prt.dielna = ids();

        // Zmluvy
        await otvor('contracts', 'Con', 'zmluvy');
        res.con = { start: ids(), platnost: t(view.querySelector('.dl-row[data-dl-row="k2"] .dl-col-platnost')) };
        klik('.dl-tog[data-k="konci"]');
        res.con.konci = ids();

        // Objednávky
        await otvor('orders', 'Ord', 'objednavky');
        res.ord = { start: ids() };
        klik('.dl-tog[data-k="problem"]');
        res.ord.problem = ids();
        klik('.dl-chip button[data-k="problem"]');
        klik('details.dl-dd[data-dl-dd="druh"] > summary');
        klik('details.dl-dd[data-dl-dd="druh"] [data-dl-a="set"][data-v="customer"]');
        res.ord.odberatel = ids();
        res.ord.kind = Ord.kind;
        return res;
      });

      const o = out.opp;
      ok(o.teraz && o.start.join() === 'o2,o1', 'dopyty: banner zostal, predvolene rozpracované a nový dopyt bez odpovede navrchu', o.start.join());
      ok(o.cipy.some(c => /Stav: Rozpracované/.test(c)), 'dopyty: predvolený filter je vidieť ako čip', o.cipy.join(' | '));
      ok(o.problem.join() === 'o2', 'dopyty: „Len s problémom" nechá dopyt, ktorý čaká na odpoveď', o.problem.join());
      ok(o.arch.join() === 'o4' && /Vrátiť/.test(o.vratit), 'dopyty: „Odstránené" sú vo filtri Stav a dajú sa vrátiť', `${o.arch.join()} ${o.vratit}`);
      ok(o.firma.join() === 'o1,o4', 'dopyty: filter Firma', o.firma.join());

      const q = out.quo;
      ok(q.start.join() === 'q1,q2', 'ponuky: predvolene otvorené, po platnosti navrchu', q.start.join());
      ok(/1 chyba/.test(q.chyba) && /po platnosti 4 dni/.test(q.plati), 'ponuky: záporná marža je chyba, platnosť s odpočtom', `${q.chyba} / ${q.plati}`);
      ok(q.po.join() === 'q1', 'ponuky: prepínač „Po platnosti"', q.po.join());
      ok(q.csv.length === 2 && q.csv[0].includes('Platí do') && q.csv[1].includes('PON-1'), 'ponuky: export berie to, čo je vidieť', JSON.stringify(q.csv[0]));

      const p = out.prt;
      ok(p.start[0] === 'p3' && p.start.length === 3, 'odberatelia: neplatné USt-IdNr navrchu', p.start.join());
      ok(/5\s?000,00/.test(p.dlh) && /1 po splatnosti/.test(p.dlh), 'odberatelia: otvorené faktúry a po splatnosti (bez stornovaných)', p.dlh);
      ok(p.bezUst.join() === 'p3,p2', 'odberatelia: „Bez USt-IdNr" (aj neplatné)', p.bezUst.join());
      ok(p.po.join() === 'p1', 'odberatelia: „Po splatnosti"', p.po.join());
      ok(p.dielna.join() === 'p3', 'odberatelia: filter Typ prác v rozbaľovacom okne', p.dielna.join());

      const c = out.con;
      ok(c.start.join() === 'k2,k1,k3', 'zmluvy: bez ukončených, po platnosti navrchu', c.start.join());
      ok(/skončila pred 3 dni/.test(c.platnost), 'zmluvy: pri platnosti je odpočet', c.platnost);
      ok(c.konci.join() === 'k2,k1', 'zmluvy: prepínač „Končí čoskoro"', c.konci.join());

      const r = out.ord;
      ok(r.start.join() === 'wo2,wo1', 'objednávky: obe strany, bez vybavených; neodoslaná pred nástupom navrchu', r.start.join());
      ok(r.problem.join() === 'wo2', 'objednávky: „Len s problémom" (bez popisu diela, nástup o 2 dni)', r.problem.join());
      ok(r.odberatel.join() === 'wo1' && r.kind === 'customer', 'objednávky: filter Druh a nová objednávka pre vybranú stranu', `${r.odberatel.join()} ${r.kind}`);

      // Telefón: Dopyty ako karty, nič nepreteká do boku.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(async () => {
        delete DataList._reg.dopyty;
        Opp.loaded = false; Danubra.route = 'opportunities';
        await Danubra.views.opportunities.call(Danubra, document.getElementById('view'));
      });
      await page.waitForTimeout(200);
      const m = await page.evaluate(() => ({
        flex: getComputedStyle(document.querySelector('#view .dl-row')).display,
        scroll: document.documentElement.scrollWidth,
      }));
      ok(m.flex === 'flex' && m.scroll <= 390, 'dopyty na telefóne: karty a nič nepreteká', JSON.stringify(m));

      ok(chyby.length === 0, 'zoznamy v Zákazkách: nič nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Nábor kandidáta: päť krokov a jedna veta ──────────────────────────
    // Nábor mal šesť krokov a päťdesiat odrážok a dve rôzne veci sa v ňom
    // volali „overenie". Tu sa kontroluje to, čo z toho má zostať: **jedna
    // veta, čo spraviť teraz**, päť krokov pod ňou, odvodené veci bez
    // zaškrtávadla — a že staré zaškrtnutia z K1–K6 stále platia.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const DATA = {
          candidates: [
            // Nikto mu nevolal — má horieť prvý krok.
            { id: 'c1', full_name: 'Jozef Nový', type: 'individual', status: 'new',
              received_at: '2026-10-06T07:00:00Z' },
            // Volané, zapísané, a celý starý krok K3 je zaškrtnutý.
            { id: 'c2', full_name: 'Milan Starý', type: 'individual', status: 'interview',
              first_contact_at: '2026-10-01T09:05:00Z', screening_score: 78,
              screening_verdict: 'ok', received_at: '2026-10-01T09:00:00Z' },
          ],
          candidate_checks: [
            { candidate_id: 'c2', step_key: 'k3', item_index: 0, checked: true },
            { candidate_id: 'c2', step_key: 'k3', item_index: 1, checked: true },
            { candidate_id: 'c2', step_key: 'k3', item_index: 2, checked: true },
            { candidate_id: 'c2', step_key: 'k3', item_index: 4, checked: true },
          ],
          candidate_notes: [], subcontracts: [], ads: [], call_chips: [],
          candidate_chips: [], recruitment_plans: [],
        };
        DB.list = async (t, o) => {
          const rows = DATA[t] || [];
          const id = o && o.filters && o.filters.candidate_id;
          return { data: id ? rows.filter(r => r.candidate_id === id) : rows, error: null };
        };
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const citaj = () => {
          const m = document.getElementById('ui-modal');
          const t = (sel) => [...m.querySelectorAll(sel)]
            .map(e => e.textContent.replace(/\s+/g, ' ').trim());
          return {
            teraz: (m.querySelector('.nowbox') || {}).textContent
              ? m.querySelector('.nowbox').textContent.replace(/\s+/g, ' ').trim() : '',
            hot: !!m.querySelector('.nowbox-hot'),
            nowHelp: !!m.querySelector('.nowbox .help-btn'),
            // Číslované sú len kroky náboru. Červené vlajky ani prvý týždeň
            // krok nie sú — a práve preto nesmú byť očíslované.
            kroky: t('.acc .acc-head').filter(x => /^\d\./.test(x)),
            neoznacene: t('.acc .acc-head').filter(x => !/^\d\./.test(x)),
            hotove: [...m.querySelectorAll('.acc')]
              .filter(a => a.className.includes('acc-done'))
              .map(a => a.querySelector('.acc-head').textContent.replace(/\s+/g, ' ').trim()),
            telo: (m.querySelector('.acc-body') || { textContent: '' }).textContent
              .replace(/\s+/g, ' ').trim(),
            zaskrtavadla: m.querySelectorAll('.acc-body input[type=checkbox]').length,
            vsetko: m.textContent.replace(/\s+/g, ' ').trim(),
          };
        };

        await Cand.load();
        await Cand.detail('c1');
        await new Promise(r => setTimeout(r, 120));
        const novy = citaj();

        UI.closeModal();
        await Cand.detail('c2');
        await new Promise(r => setTimeout(r, 120));
        const stary = citaj();

        return { novy, stary };
      });

      // Jedna veta hore. Toto je celé zjednodušenie: nikto si nevyberá z piatich
      // krokov, appka povie jeden.
      // „Krok" je v appke len jeden zo siedmich; vnútri náboru sú to fázy.
      ok(/Čo spraviť teraz · fáza 1 z 5/.test(out.novy.teraz),
        'hore je jedna veta — čo spraviť teraz a koľkatý je to krok', out.novy.teraz);
      ok(/Zavolať/.test(out.novy.teraz), 'a je to ten správny krok', out.novy.teraz);
      ok(out.novy.hot, 'nezavolaný človek horí');
      ok(out.novy.nowHelp, 'a pri vete je vysvetlivka — dá sa to naučiť');

      ok(out.novy.kroky.length === 5, 'nábor má päť krokov',
        `má ${out.novy.kroky.length}: ${out.novy.kroky.join(' | ')}`);
      ok(/^1\. Zavolať/.test(out.novy.kroky[0]) && /^5\. Na stavbu/.test(out.novy.kroky[4]),
        'sú očíslované a v poradí, v akom sa robia', out.novy.kroky.join(' | '));
      ok(!/Overenie/.test(out.novy.vsetko),
        'a slovo „overenie" tu už nie je dvakrát — krok sa volá Preveriť');
      ok(/Preveriť/.test(out.novy.kroky[1]), 'druhý krok je Preveriť', out.novy.kroky[1]);
      ok(out.novy.neoznacene.length === 1 && /Červené vlajky/.test(out.novy.neoznacene[0]),
        'červené vlajky sú mimo krokov — nie je to pokrok, je to varovanie',
        out.novy.neoznacene.join(' | '));

      // Odvodená odrážka: nikto ju neodklikol a odkliknúť sa nedá.
      ok(out.novy.zaskrtavadla === 0,
        'v prvom kroku sa nič neodklikáva — vyplýva z hovoru',
        `zaškrtávadiel: ${out.novy.zaskrtavadla}`);
      ok(/nekliká sa|Stane sa samo/.test(out.novy.telo),
        'a je napísané, odkiaľ to appka vie', out.novy.telo.slice(0, 120));

      // Staré zaškrtnutia z K3 platia — preskládanie krokov nikomu nevynulovalo
      // prácu, ktorú už odviedol.
      ok(/krok 3 z 5|Dohodnúť/.test(out.stary.teraz),
        'po hovore a prevereni je na rade dohoda', out.stary.teraz);
      ok(out.stary.hotove.some(h => /Preveriť/.test(h)),
        'starý krok K3 sa počíta ako hotové „Preveriť"', out.stary.hotove.join(' | '));
      ok(out.stary.hotove.some(h => /Zavolať/.test(h)),
        'a hovor je hotový bez jediného kliknutia', out.stary.hotove.join(' | '));
      ok(!/Prvý týždeň/.test(out.stary.vsetko),
        'prvý týždeň sa pred nasadením neukazuje');

      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Prehľad: číslo a zoznam za ním ────────────────────────────────────
    // Dlaždica ukazuje číslo a po kliknutí okno so zoznamom, z ktorého to
    // číslo je. Tie dve veci sa nesmú rozísť. Práve to sa stalo pohľadu
    // `v_subcontract_status` (migrácia 038): spojil tri tabuľky naraz, riadky
    // sa vynásobili a nezúčtované hodiny ukazoval dvojnásobne — a nikto si
    // to roky nevšimol, lebo nebolo s čím porovnať.
    //
    // Preto sa tu nekontroluje, že číslo je „nejaké", ale že sedí s tým, čo
    // je v okne vidieť.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(() => {
        const DATA = {
          subcontracts: [
            { id: 'sc1', title: 'Stavba Ulm', status: 'active', partner_id: 'p1',
              charge_rate: 34, date_from: '2026-09-01', date_to: '2026-12-31' },
            // Ukončená zákazka — jej nasadenia ani hodiny sa počítať nesmú.
            { id: 'sc2', title: 'Stará hala', status: 'completed', partner_id: 'p1' },
          ],
          partners: [{ id: 'p1', name: 'GU Ulm GmbH', country: 'DE' }],
          workers: [{ id: 'w1', full_name: 'Jozef Malý' }, { id: 'w2', full_name: 'Anna Veselá' }],
          assignments: [
            { id: 'a1', subcontract_id: 'sc1', worker_id: 'w1', status: 'active',
              charge_rate: 34, worker_rate: 22 },
            { id: 'a2', subcontract_id: 'sc2', worker_id: 'w2', status: 'active',
              charge_rate: 30, worker_rate: 20 },
          ],
          timesheets: [
            { id: 't1', assignment_id: 'a1', worker_id: 'w1', hours: 8, work_date: '2026-09-10', period_id: null },
            { id: 't2', assignment_id: 'a1', worker_id: 'w1', hours: 9, work_date: '2026-09-11', period_id: null },
            { id: 't3', assignment_id: 'a1', worker_id: 'w1', hours: 50, work_date: '2026-08-01', period_id: 'per1' },
            { id: 't4', assignment_id: 'a2', worker_id: 'w2', hours: 99, work_date: '2026-09-10', period_id: null },
          ],
          v_worker_documents: [
            { id: 'd1', worker_id: 'w1', worker_name: 'Jozef Malý', kind: 'a1',
              validity: 'expired', valid_to: '2026-09-01', days_left: -34 },
            { id: 'd2', worker_id: 'w1', worker_name: 'Jozef Malý', kind: 'trade_licence',
              validity: 'expiring', valid_to: '2026-11-01', days_left: 27 },
          ],
          trades: [{ key: 'trockenbau', name_sk: 'Sadrokartón' }],
        };
        DB.list = async (t) => ({ data: DATA[t] || [], error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        return (async () => {
          const view = document.getElementById('view');
          await Danubra.views.dashboard.call(Danubra, view);

          const tiles = [...view.querySelectorAll('.kpi-grid .kpi')].map(e => ({
            cls: e.className,
            label: e.querySelector('.kpi-label').textContent.trim(),
            value: e.querySelector('.kpi-value').textContent.trim(),
            sub: (e.querySelector('.kpi-sub') || {}).textContent,
            hit: !!e.querySelector('.kpi-hit'),
          }));

          // Dlaždica → okno. Počet riadkov musí sedieť s číslom.
          Danubra.kpiDetail('deployed');
          const riadkov = document.querySelectorAll('#ui-modal .kpi-table tbody tr').length;
          const hlavicky = [...document.querySelectorAll('#ui-modal .kpi-th')]
            .map(b => b.textContent.trim());
          // Hľadanie
          Danubra.kpiSearch('malý');
          const poHladani = document.querySelectorAll('#ui-modal .kpi-table tbody tr').length;
          Danubra.kpiSearch('nikto-taky');
          const prazdne = document.getElementById('kpi-list').innerText;
          Danubra.kpiSearch('');
          UI.closeModal();

          Danubra.kpiDetail('docs');
          const dokl = {
            riadkov: document.querySelectorAll('#ui-modal .kpi-table tbody tr').length,
            poznamka: !!document.querySelector('#ui-modal .kpi-note'),
            text: document.querySelector('#ui-modal .kpi-table').innerText,
          };
          UI.closeModal();

          // Prvá vec na prehľade musí byť jedna veta a jedno tlačidlo —
          // nie šesť čísel, z ktorých sa „čo mám robiť" domýšľa.
          const box = view.querySelector('.nowbox');
          const teraz = {
            prve: view.firstElementChild
              && view.firstElementChild.className.includes('print-head')
              ? (view.children[1] || {}).className || '' : (view.firstElementChild || {}).className || '',
            label: box ? box.querySelector('.nowbox-label').textContent.trim() : '',
            title: box ? box.querySelector('.nowbox-title').textContent.trim() : '',
            sub: box ? box.querySelector('.nowbox-sub').textContent.trim() : '',
            why: box && box.querySelector('.nowbox-why')
              ? box.querySelector('.nowbox-why').textContent.trim() : '',
            help: !!(box && box.querySelector('.help-btn')),
            tlacidlo: box && box.querySelector('.btn')
              ? box.querySelector('.btn').textContent.replace(/\s+/g, ' ').trim() : '',
            onclick: box && box.querySelector('.btn')
              ? box.querySelector('.btn').getAttribute('onclick') : '',
            hot: !!view.querySelector('.nowbox-hot'),
            // Veta o úlohách zostáva len pre papier.
            naPapier: !!view.querySelector('.headline.only-print'),
            vetyNaObrazovke: [...view.querySelectorAll('.headline')]
              .filter(e => !e.className.includes('only-print')).length,
          };

          return { tiles, riadkov, hlavicky, poHladani, prazdne, dokl, teraz };
        })();
      });

      // Prehľad hovorí, čo spraviť teraz — a dá na to jedno tlačidlo.
      ok(/Čo spraviť teraz/.test(out.teraz.label),
        'prvá vec na prehľade je „čo spraviť teraz"', out.teraz.label);
      ok(out.teraz.title.length > 0, 'a je to jedna vec, nie zoznam', out.teraz.title);
      ok(out.teraz.sub.length > 0, 's vetou, čo presne čaká', out.teraz.sub);
      ok(out.teraz.help, 'a s vysvetlivkou');
      ok(/Danubra\.go\('\w+'\)/.test(out.teraz.onclick || ''),
        'tlačidlo vedie presne tam, kde sa to rieši', out.teraz.onclick);
      ok(out.teraz.vetyNaObrazovke === 0,
        'nad číslami nie sú dve vety o tom istom — na obrazovke je jedna',
        String(out.teraz.vetyNaObrazovke));
      ok(out.teraz.naPapier, 'veta o úlohách zostáva pre tlač');

      const tile = (s) => out.tiles.find(t => t.label.includes(s)) || {};
      ok(out.tiles.length === 6, 'prehľad má šesť čísel',
        `našiel som ${out.tiles.length}`);
      ok(out.tiles.every(t => t.hit), 'na každé sa dá kliknúť');
      ok(out.tiles.every(t => t.sub), 'každé má pod sebou vetu, nie len číslo');

      ok(tile('Ľudia').value === '1', 'nasadenie na ukončenej zákazke sa nepočíta',
        `ukazuje ${tile('Ľudia').value}`);
      ok(tile('Nezúčtované').value.startsWith('17'),
        'nezúčtované hodiny sú 8 + 9 — nie hodiny z uzavretého obdobia ani z ukončenej zákazky',
        `ukazuje ${tile('Nezúčtované').value}`);
      ok(/kpi-bad/.test(tile('Doklady').cls), 'doklad po platnosti zafarbí dlaždicu načerveno',
        tile('Doklady').cls);
      ok(/kpi-calm/.test(tile('Ľudia').cls), 'číslo, ktoré nič nepýta, farbu nemá',
        tile('Ľudia').cls);

      ok(out.riadkov === Number(tile('Ľudia').value),
        'v okne je presne toľko riadkov, koľko hovorí dlaždica',
        `okno ${out.riadkov}, dlaždica ${tile('Ľudia').value}`);
      ok(out.hlavicky.length >= 4 && out.hlavicky.every(h => h),
        'zoznam má pomenované stĺpce, na ktoré sa dá kliknúť');
      ok(new Set(out.hlavicky).size === out.hlavicky.length,
        'a žiadne dva sa nevolajú rovnako', out.hlavicky.join(', '));
      ok(out.poHladani === 1, 'hľadanie v okne zúži zoznam',
        `ostalo ${out.poHladani}`);
      ok(/Nič také/.test(out.prazdne), 'a keď nič nenájde, povie to');

      ok(out.dokl.riadkov === 2, 'v okne dokladov je aj to, čo sa blíži ku koncu',
        `riadkov ${out.dokl.riadkov}`);
      ok(out.dokl.poznamka, 'a je vysvetlené, prečo je tam viac než na dlaždici');
      ok(/skončila pred/.test(out.dokl.text),
        'pri expirovanom doklade sa nepíše „−34 dní", ale že platnosť skončila');
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Tlač do PDF ───────────────────────────────────────────────────────
    // PDF sa v appke nerobí knižnicou, ale tlačou prehliadača. To znamená, že
    // o výsledku rozhodujú štýly — a tie sa dajú pokaziť odinakiaľ. Prehľad
    // potrebuje stránku na výšku, výkaz hodín na šírku (má dvanásť stĺpcov)
    // a `@page` sa nedá zúžiť selektorom, takže jedno pravidlo vie prebiť
    // druhé bez toho, aby si to niekto všimol.
    //
    // `page.pdf()` rešpektuje `@page`, takže rozmery strán to povedia priamo.
    {
      const page = await browser.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(900);

      // Prvý `/MediaBox` v PDF je rozmer prvej strany, v bodoch (1/72").
      const firstPage = (buf) => {
        const m = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/
          .exec(buf.toString('latin1'));
        return m ? { w: Math.round(+m[3] / 72 * 25.4), h: Math.round(+m[4] / 72 * 25.4) } : null;
      };

      const show = (html) => page.evaluate((h) => {
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        document.getElementById('view').innerHTML = h;
      }, html);

      await show('<div class="print-head"><strong>Prehľad</strong></div>'
        + '<div class="card card-pad">obsah</div>');
      const a = firstPage(await page.pdf({ preferCSSPageSize: true }));
      ok(a && a.h > a.w, 'bežná obrazovka sa tlačí na výšku',
        a ? `${a.w}×${a.h} mm` : 'rozmer strany sa nedal prečítať');

      await show('<div class="hs-paper">Stundennachweis</div>');
      const b = firstPage(await page.pdf({ preferCSSPageSize: true }));
      ok(b && b.w > b.h, 'výkaz hodín sa tlačí na šírku',
        b ? `${b.w}×${b.h} mm` : 'rozmer strany sa nedal prečítať');

      // Menu, horný pruh ani tlačidlá na papier nepatria. Keby sa vytlačili,
      // PDF pre účtovníčku by bolo z polovice o appke.
      await page.emulateMedia({ media: 'print' });
      await show('<div class="print-head"><strong>Prehľad</strong></div>'
        + '<div class="card card-pad"><div class="card-head">'
        + '<div class="card-title">Karta</div>'
        + '<div class="card-acts"><button class="icon-btn">x</button></div></div></div>');
      const vis = await page.evaluate(() => {
        const shown = (s) => {
          const e = document.querySelector(s);
          return !!(e && e.getClientRects().length);
        };
        return {
          sidebar: shown('.sidebar'), topbar: shown('.topbar'), bell: shown('.bell-wrap'),
          acts: shown('.card-acts'), head: shown('.print-head'), card: shown('.card'),
        };
      });
      ok(!vis.sidebar && !vis.topbar, 'pri tlači zmizne menu aj horný pruh');
      ok(!vis.bell, 'aj zvonček');
      ok(!vis.acts, 'aj tlačidlá na kartách');
      ok(vis.head, 'a pribudne hlavička s obdobím');
      ok(vis.card, 'samotná karta zostáva');
      await page.close();
    }

    // ── Jedna zvýraznená vec na obrazovku ────────────────────────────────
    // „Je tam na mňa veľa vecí, málo zvýraznených." Pravidlo appky je odvtedy
    // jedno: **každá obrazovka v menu začína jednou vetou „čo teraz" a nič
    // iné na nej nekričí.** Toto je test, ktorý padne, keď nová obrazovka
    // vetu nemá — alebo keď na nej budú dve.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        // Dáta sú zámerne také, aby na každej obrazovke niečo chýbalo:
        // prázdna obrazovka by vetu mala tiež, ale nedokázala by, že sa
        // poradie naliehavosti vôbec počíta.
        const DATA = {
          workers: [{ id: 'w1', full_name: 'Jozef Malý', status: 'deployed' }],
          partners: [{ id: 'p1', name: 'GU Ulm GmbH' }],
          trades: [{ key: 'zvarac', name_sk: 'Zvárač', sort_order: 1 }],
          recruitment_plans: [{ id: 'r1', title: 'Wörthsee', status: 'active',
            trade_key: 'zvarac', headcount: 4, city: 'Wörthsee' }],
          candidates: [{ id: 'c1', full_name: 'Marek', status: 'new', plan_id: 'r1',
            received_at: '2026-10-13T07:00:00Z' }],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.' } }],
          subcontracts: [{ id: 'sc1', title: 'Kotolňa', status: 'active' }],
          timesheets: [], assignments: [], periods: [], invoices: [], costs: [],
          bills: [], bank_transactions: [], v_cashflow: [],
        };
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        DB.update = async () => ({ data: null, error: null });
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const view = document.getElementById('view');
        const res = {};
        // Presne tie obrazovky, ktoré stoja v ľavom menu. Zoznam sa berie
        // z appky, nie z tohto testu — nová položka v menu sem pribudne sama.
        // Menu má dnes štyri miesta; obrazovky, ktoré v ňom stáli predtým,
        // sú ich záložkami a musia platiť rovnako.
        const menu = [...new Set([...Danubra.sidebarNav().map(x => x[0]),
          'opportunities', 'partners', 'timesheets', 'hiring', 'compliance'])];
        for (const key of menu) {
          const fn = Danubra.views[key];
          if (typeof fn !== 'function') { res[key] = { chyba: 'obrazovka neexistuje' }; continue; }
          // Moduly si pamätajú otvorený záznam aj načítané dáta — treba ich
          // prinútiť načítať sa znova, inak sa vykreslí detail z iného testu.
          for (const h of Object.values(Danubra.entities)) {
            const m = window[h.handle];
            if (m && 'openId' in m) m.openId = null;
            if (m && 'loaded' in m) m.loaded = false;
          }
          Danubra.route = key;
          view.innerHTML = '';
          try { await fn.call(Danubra, view); } catch (e) { res[key] = { chyba: e.message }; continue; }
          await new Promise(r => setTimeout(r, 60));
          const boxy = [...view.querySelectorAll('.nowbox')];
          res[key] = {
            pocet: boxy.length,
            title: boxy[0] ? boxy[0].querySelector('.nowbox-title').textContent.trim() : '',
            label: boxy[0] ? boxy[0].querySelector('.nowbox-label').textContent.trim() : '',
            why: boxy[0] && boxy[0].querySelector('.nowbox-why')
              ? boxy[0].querySelector('.nowbox-why').textContent.trim() : '',
            tlacidla: boxy[0] ? boxy[0].querySelectorAll('.btn').length : 0,
            // Červené pruhy navyše. Veta „čo teraz" má byť jediná vec, ktorá
            // kričí — pruh nad zoznamom je presne to, čo sa s ňou bije.
            pruhy: view.querySelectorAll('.warnbox').length,
          };
        }
        return { res, menu };
      });

      ok(out.menu.length >= 8, `skúša sa ${out.menu.length} obrazoviek`,
        out.menu.join(', '));
      for (const key of out.menu) {
        const r = out.res[key] || {};
        ok(!r.chyba, `${key} sa vykreslí`, r.chyba);
        if (r.chyba) continue;
        ok(r.pocet === 1, `${key} má práve jednu vetu „čo teraz" (${r.pocet})`,
          `nadpis: ${r.title}`);
        ok(r.title && r.title.length > 3, `${key}: veta nie je prázdna`, r.title);
        ok(r.tlacidla <= 1, `${key}: v nej je najviac jedno tlačidlo (${r.tlacidla})`);
        ok(/^Čo /.test(r.label), `${key}: nadpisok hovorí „Čo…" (${r.label})`);
        ok(r.pruhy === 0, `${key}: a nad zoznamom nie je červený pruh navyše (${r.pruhy})`);
      }
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Papiere na dva kliky ────────────────────────────────────────────────
    // „Keď mám zvoleného živnostníka, nech mi údaje prehodí do zmluvy,
    // objednávky, GDPR." Tlačidlo Papiere → papier → človek → hotový papier.
    // Keď chýba IČO alebo adresa, appka sa spýta, uloží to k nemu a papier
    // otvorí v tom istom kliknutí (inak by ho prehliadač zablokoval).
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const DATA = {
          workers: [
            { id: 'w1', full_name: 'Cyril Demeter', status: 'ready', legal_form: 'szco',
              city: 'Brekov' },
            { id: 'w2', full_name: 'Jozef Malý', status: 'deployed', legal_form: 'szco',
              company_id: '111', address: 'Žilina 1', hourly_cost: 22 },
          ],
          assignments: [{ id: 'a2', worker_id: 'w2', subcontract_id: 'sc1', status: 'planned',
            date_from: '2026-11-02' }],
          subcontracts: [{ id: 'sc1', title: 'Kotolňa Wörthsee', status: 'active' }],
          worker_documents: [], work_orders: [], partners: [], contracts: [],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.',
            address: 'Nové Zámky', company_id: '57553921', register: 'OR OS Nitra' } }],
        };
        const zapisy = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        // Číslo zmluvy so živnostníkom prideľuje databáza (094, rad worker_contract).
        DB.rpc = async (fn, a) => ({ data: fn === 'next_number' && a && a.p_kind === 'worker_contract' ? '2026100007' : null, error: null });
        DB.update = async (t, id, patch) => { zapisy.push({ t, id, patch }); return { error: null }; };
        DB.signedDocUrls = async () => new Map();
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        const okna = [];
        window.open = () => {
          const o = { html: '', document: { open() {}, write(h) { o.html += h; }, close() {} },
            close() { o.zavrete = true; } };
          okna.push(o); return o;
        };

        Danubra._buildNav();
        const tlacidlo = !!document.querySelector('#btn-papers');
        Pap.open();
        const dlazdice = [...document.querySelectorAll('#ui-modal .pick-tile b')]
          .map(b => b.textContent.trim());
        await Pap.pick('zmluva');
        const ludia = [...document.querySelectorAll('#ui-modal .pap-row b')]
          .map(b => b.textContent.trim());
        Pap.setQ('cyril');
        const poHladani = document.querySelectorAll('#ui-modal .pap-row').length;

        // Cyrilovi chýba IČO aj adresa — appka sa spýta.
        Pap.run('w1');
        const pyta = [...document.querySelectorAll('#dop-form input')].map(i => i.name);
        const otvoreneSkor = okna.length;
        document.querySelector('#dop-form [name=company_id]').value = '53941870';
        document.querySelector('#dop-form [name=address]').value = 'Brekov 81';
        Wrk.saveDoplnit();
        await new Promise(r => setTimeout(r, 50));
        const zmluva = okna[0] ? okna[0].html : '';

        // Druhýkrát sa už nepýta.
        UI.closeModal();
        Wrk.zmluva('w1');
        const znova = !document.querySelector('#dop-form');

        // Objednávka: Jozef je na zákazke a objednávku nemá → založí sa predvyplnená.
        await Wrk.paperOrder('w2');
        const obj = {
          nazov: (document.querySelector('#ui-modal [name=title]') || {}).value,
          od: (document.querySelector('#ui-modal [name=date_from]') || {}).value,
          sadzba: (document.querySelector('#ui-modal [name=rate]') || {}).value,
          nasadenie: (document.querySelector('#ui-modal [name=assignment_id]') || {}).value,
        };
        UI.closeModal();
        // Cyril na zákazke nie je — objednávku ani infolist mu appka nevymyslí.
        const pred = okna.length;
        await Wrk.paperSiteSheet('w1');
        return { tlacidlo, dlazdice, ludia, poHladani, pyta, otvoreneSkor, zmluva, zapisy,
          znova, obj, infolistBezZakazky: okna.length === pred, okien: okna.length };
      });

      ok(out.tlacidlo, 'tlačidlo Papiere je v hornom pruhu');
      ok(out.dlazdice.length === 8 && out.dlazdice.includes('Všetko naraz na nástup') && out.dlazdice.includes('Prázdny Stundennachweis'),
        `ponúkne šesť papierov a balík na nástup (${out.dlazdice.join(', ')})`);
      ok(out.dlazdice[0] === 'Rámcová zmluva s Nemcom' && out.dlazdice[2] === 'Súhlas GDPR',
        'v poradí siedmich krokov', out.dlazdice.join(', '));
      ok(out.ludia.includes('Cyril Demeter') && out.ludia.includes('Jozef Malý'),
        'vyberá sa zo živnostníkov', out.ludia.join(', '));
      ok(out.poHladani === 1, 'a dá sa hľadať');
      ok(out.pyta.join(',') === 'company_id,address', 'keď chýba IČO a adresa, spýta sa len na ne',
        out.pyta.join(','));
      ok(out.otvoreneSkor === 0, 'a papier dovtedy neotvorí');
      ok(/Cyril Demeter/.test(out.zmluva) && /53941870/.test(out.zmluva) && /Brekov 81/.test(out.zmluva),
        'po uložení sa zmluva otvorí s menom, IČO aj adresou');
      ok(/2026100007/.test(out.zmluva), 'zmluva má číslo z číselného radu (2026100007)');
      ok(out.zapisy.some(z => z.t === 'workers' && z.id === 'w1' && z.patch.company_id === '53941870'),
        'a údaje sa uložia k človeku');
      ok(out.znova, 'nabudúce sa už nepýta');
      ok(out.obj.nasadenie === 'a2' && out.obj.nazov === 'Kotolňa Wörthsee'
        && out.obj.od === '2026-11-02' && Number(out.obj.sadzba) === 22,
        'objednávka sa predvyplní zo zákazky, termínu a jeho sadzby', JSON.stringify(out.obj));
      ok(out.infolistBezZakazky, 'bez zákazky sa infolist neotvorí naprázdno');
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Z dopytu rovno náborový plán a podklady ─────────────────────────────
    // „Z takýchto podkladov potrebujem vypracovať náborový plán a všetky
    // podklady. Cieľ 2–6 ľudí týždenne." E-mail → plán po týždňoch → jedným
    // klikom dopyty, nábory s termínom a podklady pre každý.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        // Podklady sa píšu na pozadí: server odpovie 202 a výsledok zapíše
        // do náboru (`analysis._job`), appka sa naň pýta.
        const joby = {};
        DB.list = async (t, o = {}) => {
          if (t === 'recruitment_plans' && o.filters && o.filters.id) {
            const id = o.filters.id;
            return { data: [{ id, analysis: { _job: { id: joby[id], status: 'done',
              blocks: 6, questions: 4 } } }], error: null };
          }
          return { data: [], error: null };
        };
        DB.count = async () => 0;
        const vlozene = {};
        let n = 0;
        DB.insertMany = async (t, rows) => {
          vlozene[t] = rows;
          return { data: rows.map(r => ({ id: `${t}-${++n}`, ...r })), error: null };
        };
        const zmeny = [];
        DB.update = async (t, id, patch) => { zmeny.push({ t, id, patch }); return { error: null }; };
        const volania = [];
        window.fetch = async (u, o) => {
          const b = JSON.parse(o.body);
          volania.push({ u, planId: b.planId });
          joby[b.planId] = b.job;
          return { ok: false, status: 202, json: async () => ({}) };
        };
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        Danubra._dayISO = () => '2026-10-20';
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        Opp._inq = {
          projects: [
            { title: 'Hammelburg', city: 'Hammelburg', headcount: 5, rate_client: 34,
              start_date: '2026-10-22', brief: 'Trockenbau.', requirements: [] },
            { title: 'Gengenbach', city: 'Gengenbach', headcount: 4, rate_client: 34,
              start_date: '2026-11-30', brief: 'Trockenbau.', requirements: [] },
          ],
          client: { company_name: 'B&M Projekte GmbH' }, payment: '', risks: [], raw: '',
        };
        Opp.inquiryPreview();
        const m = () => document.getElementById('ui-modal');
        const tyzdne = [...m().querySelectorAll('.wplan-week')].map(w => w.innerText.replace(/\s+/g, ' '));
        const neskoro = m().querySelectorAll('.inq-when.is-late').length;
        const tlacidla = [...m().querySelectorAll('.modal-actions .btn')].map(b => b.textContent.trim());

        // Odškrtnutá stavba z plánu vypadne hneď.
        document.getElementById('inq-1').checked = false;
        Opp.inqRepaint();
        const poOdskrtnuti = m().querySelectorAll('.wplan-week').length;
        document.getElementById('inq-1').checked = true;
        Opp.inqRepaint();

        await Opp.saveInquiry(true);
        return { tyzdne, neskoro, tlacidla, poOdskrtnuti, vlozene, zmeny, volania,
          vysledok: m() ? m().innerText : '' };
      });

      ok(out.tyzdne.length === 2, `plán má dva týždne (${out.tyzdne.length})`);
      ok(/Hammelburg 5/.test(out.tyzdne[0]) && /Gengenbach 1/.test(out.tyzdne[0]) && /6 z 6/.test(out.tyzdne[0]),
        'prvý týždeň: Hammelburg 5 a Gengenbach 1 — šesť, viac nevládzeme', out.tyzdne[0]);
      ok(out.neskoro === 1, 'Hammelburg s nástupom o dva dni sa ukáže ako nestihnutý');
      ok(out.tlacidla.some(t => /Založiť nábor a pripraviť podklady/.test(t)),
        'jedno tlačidlo založí nábor aj podklady', out.tlacidla.join(' | '));
      ok(out.tlacidla.some(t => /Len zapísať dopyty/.test(t)), 'a dá sa aj len zapísať');
      ok(out.poOdskrtnuti === 1, 'odškrtnutá stavba z plánu hneď vypadne');
      const plany = out.vlozene.recruitment_plans || [];
      ok((out.vlozene.opportunities || []).length === 2, 'zapíšu sa dva dopyty');
      ok(plany.length === 2, 'a ku každému nábor');
      ok(plany.every(p => p.status === 'draft'), 'nábor je koncept — nič sa nezverejní samo');
      ok(plany[0].deadline === '2026-10-22', 'termín náboru je nástup', plany[0].deadline);
      ok(/týždeň 1 \(20\.–26\. 10\.\) 5 ľudí/.test(plany[0].notes || ''),
        'a v nábore je napísané, ktorý týždeň koľko ľudí', plany[0].notes);
      ok(plany.every(p => p.brief), 'zadanie sa prenesie');
      ok(out.zmeny.filter(z => z.t === 'opportunities' && z.patch.plan_id).length === 2,
        'dopyty sa prepoja s náborom');
      ok(out.volania.length === 2, 'podklady sa pripravia pre oba nábory');
      ok(out.volania.every(v => /analyze-brief-background/.test(v.u)),
        'na pozadí — písanie trvá dlhšie, než bežná funkcia vydrží (504)');
      ok(/Nábor je pripravený/.test(out.vysledok) && /6 textov na inzeráty/.test(out.vysledok),
        'a appka povie, čo pripravila a čo ďalej', out.vysledok.slice(0, 200));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Prijaté faktúry z PDF ─────────────────────────────────────────────
    // Nahratý súbor ide do úložiska, faktúra vznikne „Na kontrolu" a číta sa
    // na pozadí. Potvrdená musí vedieť, od koho je, a mať sumu.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);

      const out = await page.evaluate(async () => {
        const res = { vlozene: [], volania: [], zmeny: [] };
        DB.list = async () => ({ data: [], error: null });
        DB.uploadDoc = async (f, o) => ({ path: `${o.folder}/x/${f.name}`, error: null });
        DB.insert = async (t, row) => { res.vlozene.push({ t, row }); return { data: { id: 'nova', ...row }, error: null }; };
        DB.update = async (t, id, patch) => { res.zmeny.push({ t, id, patch }); return { data: {}, error: null }; };
        DB.signedDocUrl = async () => ({ url: null });
        window.fetch = async (u, o) => { res.volania.push({ u, body: o && o.body }); return { json: async () => ({}) }; };
        Danubra.user = { id: 'u1' };
        Danubra.route = 'costs';
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;

        await Cost.upload([
          new File(['%PDF-1.4'], 'faktura.pdf', { type: 'application/pdf' }),
          new File(['<Invoice/>'], 'efaktura.xml', { type: '' }),
          new File(['x'], 'tabulka.xlsx', { type: 'application/vnd.ms-excel' }),
        ]);
        clearTimeout(Cost._poll); Cost._poll = null;

        // Kontrola: bez sumy a bez dodávateľa sa nepotvrdí.
        Cost.bills = [{ id: 'r1', status: 'review', extract_status: 'done', amount: 0, source: 'pdf',
          storage_path: 'p.pdf', extracted: { _file: 'faktura.pdf', supplier: {}, uncertain: [] } }];
        Cost.reviewBill('r1');
        await Cost.confirmReview('r1');
        res.bezSumy = res.zmeny.length;
        const form = document.getElementById('br-form');
        form.querySelector('[name="amount"]').value = '540';
        form.querySelector('[name="supplier_name"]').value = 'Hotel Krone';
        form.querySelector('[name="supplier_iban"]').value = 'sk31 1200 0000 1987 4263 7541';
        await Cost.confirmReview('r1');
        res.potvrdena = res.zmeny.find(z => z.id === 'r1');
        res.zoznam = Cost.reviewHtml(DanubraBills.queue([{ id: 'a', status: 'review', extract_status: 'pending',
          amount: 0, extracted: { _file: 'a.pdf' } }], '2026-10-21'));
        UI.closeModal();
        return res;
      });

      const faktury = out.vlozene.filter(v => v.t === 'bills');
      ok(faktury.length === 2, 'PDF aj e-faktúra sa nahrajú, Excel nie', String(faktury.length));
      ok(faktury.every(f => f.row.status === 'review' && f.row.extract_status === 'pending'),
        'nahratá faktúra čaká na kontrolu a číta sa');
      ok(faktury.map(f => f.row.source).join() === 'pdf,xml', 'vie, či je to PDF alebo e-faktúra');
      ok(out.volania.filter(v => /read-bill-background/.test(v.u)).length === 2,
        'číta sa na pozadí, na serveri — kľúč k modelu nie je v prehliadači');
      ok(out.bezSumy === 0, 'bez sumy a dodávateľa sa nepotvrdí');
      const p = (out.potvrdena || {}).patch || {};
      ok(p.status === 'received' && p.amount === 540 && p.supplier_name === 'Hotel Krone',
        'potvrdená ide medzi prijaté', JSON.stringify(p).slice(0, 200));
      ok(p.supplier_iban === 'SK3112000000198742637541', 'IBAN sa uloží bez medzier');
      ok(p.confirmed_by === 'u1', 'zapíše sa, kto ju potvrdil');
      ok(/Na kontrolu/.test(out.zoznam) && /Čítam/.test(out.zoznam), 'karta Na kontrolu ukáže, čo sa ešte číta');
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }

    // ── Faktúry za živnostníkov ───────────────────────────────────────────
    // Návrh zo schválených hodín uzavretého obdobia, vystavuje admin cez
    // databázovú funkciu, živnostníkovi ide odkaz na potvrdenie.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);
      const out = await page.evaluate(async () => {
        const res = { rpc: [], zmeny: [] };
        DB.list = async () => ({ data: [], error: null });
        DB.rpc = async (n, a) => { res.rpc.push({ n, a }); return { data: n === 'self_bill_issue' ? 'NOVAK-2026-001' : 'nova', error: null }; };
        DB.update = async (t, id, patch) => { res.zmeny.push({ t, id, patch }); return { data: {}, error: null }; };
        UI.confirm = async () => true;
        Danubra.user = { id: 'u1' }; Danubra.route = 'costs';
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        Cost.loaded = true;
        Cost.workers = [
          { id: 'w1', full_name: 'Ján Novák', self_billing: true, phone: '+421 900 111 222' },
          { id: 'w2', full_name: 'Platiteľ DPH', self_billing: true, vat_payer: true },
          { id: 'w3', full_name: 'Bez dohody' },
        ];
        Cost.periods = [{ id: 'p1', subcontract_id: 's1', status: 'closed', period_from: '2026-10-01', period_to: '2026-10-15' },
          { id: 'p2', subcontract_id: 's1', status: 'open', period_from: '2026-10-16', period_to: '2026-10-31' }];
        Cost.subcontracts = [{ id: 's1', title: 'Lixenried' }];
        Cost.timesheets = [
          { worker_id: 'w1', period_id: 'p1', approved: true, hours: 10 },
          { worker_id: 'w1', period_id: 'p1', approved: true, hours: 9.5 },
          { worker_id: 'w1', period_id: 'p2', approved: true, hours: 8 },
          { worker_id: 'w2', period_id: 'p1', approved: true, hours: 8 },
          { worker_id: 'w3', period_id: 'p1', approved: true, hours: 8 },
        ];
        Cost.bills = [];
        res.kandidati = Cost.selfCandidates().map(c => `${c.worker.id}:${c.period.id}:${c.hours}`);
        Cost.selfForm();
        await Cost.selfDrafts();
        Cost.bills = [{ id: 'b1', source: 'self_billing', status: 'self_draft', worker_id: 'w1', period_id: 'p1', amount: 487.5,
          lines: [{ description: 'Lixenried', hours: 19.5, rate: 25, total: 487.5 }] }];
        Cost.load = async () => {};
        Cost.billDetail('b1');
        res.navrh = document.querySelector('.modal-card').innerText;
        await Cost.selfIssue('b1');
        Cost.bills[0] = { ...Cost.bills[0], status: 'self_sent', bill_number: 'NOVAK-2026-001', confirm_token: 'a'.repeat(64) };
        res.sprava = Cost.selfMessage(Cost.bills[0]);
        res.znova = Cost.selfCandidates().length;
        UI.closeModal();
        // Živnostník fakturuje za 2 KW: dva uzavreté týždne jednej zákazky = jeden návrh.
        Cost.load = async () => {}; Cost.loaded = true;
        Cost.workers = [{ id: 'w1', full_name: 'Ján Novák', self_billing: true, phone: '+421 900 111 222' }];
        Cost.subcontracts = [{ id: 's1', title: 'Lixenried' }];
        Cost.bills = [];
        Cost.periods = [{ id: 'k1', subcontract_id: 's1', status: 'closed', period_from: '2026-11-02', period_to: '2026-11-08' },
          { id: 'k2', subcontract_id: 's1', status: 'closed', period_from: '2026-11-09', period_to: '2026-11-15' },
          { id: 'k3', subcontract_id: 's1', status: 'closed', period_from: '2026-11-16', period_to: '2026-11-22' }];
        Cost.timesheets = [{ worker_id: 'w1', period_id: 'k1', approved: true, hours: 10 },
          { worker_id: 'w1', period_id: 'k2', approved: true, hours: 9.5 }, { worker_id: 'w1', period_id: 'k3', approved: true, hours: 8 }];
        res.kw = Cost.selfCandidates().map(c => `${c.periods.map(p => p.id).join('+')}:${c.hours}:${c.complete}`);
        const pred = res.rpc.length;
        try {
          Cost.selfForm();
          res.kwForm = document.querySelector('.modal-card').innerText;
          await Cost.selfDrafts();
        } catch (e) { res.kwErr = String(e && e.message); }
        res.kwRpc = res.rpc.slice(pred).map(r => `${r.n}:${(r.a.p_periods || [r.a.p_period]).join('+')}`);
        UI.closeModal();
        return res;
      });
      ok(out.kw.join() === 'k3:8:false,k1+k2:19.5:true', 'dva týždne sa spoja do jednej faktúry (2 KW), tretí čaká', `${out.kw.join()} ${out.kwErr || ''}`);
      ok(out.kwRpc.join() === 'self_bill_draft:k3,self_bill_draft_kw:k1+k2', 'viac týždňov ide cez self_bill_draft_kw', out.kwRpc.join());
      ok(/KW 45–46/.test(out.kwForm) && /zatiaľ menej ako 2 týždne/.test(out.kwForm), 'v okne sú týždne ako KW', out.kwForm.slice(0, 300));
      ok(out.kandidati.join() === 'w1:p1:19.5',
        'navrhne sa len živnostník s dohodou, neplatiteľ DPH, z uzavretého obdobia', out.kandidati.join());
      ok(out.rpc.some(r => r.n === 'self_bill_draft' && r.a.p_worker === 'w1' && r.a.p_period === 'p1'),
        'návrh pripraví databáza zo schválených hodín');
      ok(/Schváliť a vystaviť/.test(out.navrh) && /Lixenried/.test(out.navrh), 'návrh sa dá schváliť a vystaviť', out.navrh.slice(0, 200));
      ok(out.rpc.some(r => r.n === 'self_bill_issue' && r.a.p_bill === 'b1'),
        'vystavenie ide cez databázu — tá pustí len admina');
      ok(/potvrdenie\.html\?t=a{64}/.test(out.sprava) && /vystavili faktúru NOVAK-2026-001/.test(out.sprava),
        'živnostník dostane správu s odkazom na potvrdenie (vykáme)', out.sprava);
      ok(out.znova === 0, 'za obdobie s faktúrou sa ďalší návrh neponúka');
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }
    // ── Dokumenty: PDF rovno a archív ────────────────────────────────────
    // „Keď dám export dokumentov, nešlo by, aby sťahovalo PDF rovno?" Dokument
    // sa otvorí v okne, „Stiahnuť PDF" spraví skutočné PDF (nie tlač Chromu
    // s adresou stránky), uloží ho do úložiska a zapíše do archívu k človeku.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);
      await page.evaluate(() => {
        const DATA = {
          workers: [{ id: 'w1', full_name: 'Jozef Malý', status: 'deployed', legal_form: 'szco',
            company_id: '12345678', address: 'Hlavná 1', city: 'Žilina', zip: '01001',
            business_address: 'Hlavná 1', business_city: 'Žilina', business_zip: '01001',
            birth_date: '1985-03-02', dic: '1234567890', tax_id: '1234567890' }],
          worker_documents: [], work_orders: [], assignments: [], subcontracts: [], crews: [], overrides: [],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.',
            address: 'Nové Zámky', company_id: '57553921', register: 'OR OS Nitra' } }],
        };
        window.__up = []; window.__ins = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async () => ({ data: null, error: null });
        DB.update = async () => ({ data: null, error: null });
        DB.insert = async (t, row) => { window.__ins.push({ t, row }); return { data: { id: 'arch1', ...row }, error: null }; };
        DB.signedDocUrls = async () => new Map();
        DB.client = { storage: { from: () => ({
          upload: async (p, b) => { window.__up.push({ p, size: b.size, type: b.type }); return { data: { path: p }, error: null }; },
        }) } };
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
      });
      await page.evaluate(() => Wrk.load());
      const [okno] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => Wrk.gdpr('w1'))]);
      await okno.waitForLoadState();
      await okno.waitForFunction(() => !!window.html2pdf, null, { timeout: 20000 });
      const lista = await okno.evaluate(() => [...document.querySelectorAll('.toolbar button')]
        .filter(b => b.offsetParent !== null).map(b => b.textContent.trim()));
      const tlac = await okno.evaluate(() => {
        const css = [...document.querySelectorAll('style')].map(x => x.textContent).join('');
        return /@page\{size:A4;margin:0\}/.test(css) && !!document.querySelector('table.pf thead .pf-sp');
      });
      const dlP = page.waitForEvent('download', { timeout: 40000 }).catch(() => null);
      await okno.click('button.tb-doc:has-text("Stiahnuť PDF")');
      const dl = await dlP;
      let hlavicka = '', mediaBox = [];
      if (dl) {
        const f = await dl.path();
        const buf = require('fs').readFileSync(f);
        hlavicka = buf.slice(0, 5).toString('latin1');
        mediaBox = (buf.toString('latin1').match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)/) || []).slice(1).map(Number).map(Math.round);
      }
      await okno.waitForTimeout(500);
      const sprava = await okno.evaluate(() => document.getElementById('tb-msg').textContent.trim());
      const st = await page.evaluate(() => ({ up: window.__up, ins: window.__ins.map(x => ({ t: x.t, ...x.row })) }));

      ok(lista.includes('Stiahnuť PDF') && lista.includes('Poslať') && lista.includes('Tlačiť'),
        'v okne dokumentu je Stiahnuť PDF, Poslať a Tlačiť', lista.join(', '));
      ok(!lista.some(t => /Uložiť ako PDF/.test(t)), 'staré „Uložiť ako PDF / vytlačiť" už nie je');
      ok(tlac, 'tlač má nulový okraj strany — Chrome nemá kam dať adresu a dátum');
      ok(hlavicka === '%PDF-', 'stiahne sa skutočné PDF', hlavicka || 'nič sa nestiahlo');
      ok(mediaBox.join('x') === '595x842', 'strana PDF je presne A4 na výšku', mediaBox.join('x'));
      ok(st.up.length === 1 && /^archiv\/worker\/w1\//.test(st.up[0].p) && st.up[0].type === 'application/pdf',
        'PDF sa nahrá do úložiska k človeku', JSON.stringify(st.up));
      const zaz = st.ins.find(x => x.t === 'archive') || {};
      ok(zaz.kind === 'gdpr' && zaz.worker_id === 'w1' && /^\d{4}-\d{2}-\d{2} Súhlas GDPR – Jozef Malý\.pdf$/.test(zaz.file_name),
        'a zapíše sa do archívu s rozumným názvom', zaz.file_name);
      ok(/uložené do dokumentov/.test(sprava), 'okno povie, že je stiahnuté a uložené', sprava);

      // „Tlačiť" uloží papier do dokumentov rovnako ako „Stiahnuť PDF" a až
      // potom otvorí tlač. Bez toho vytlačený papier v Dokumentoch chýbal.
      await okno.evaluate(() => {
        window.__tlac = 0; window.print = () => { window.__tlac++; };
        // Upravený text je iný papier — musí sa uložiť znova.
        document.querySelector('.page').dispatchEvent(new Event('input', { bubbles: true }));
      });
      await okno.click('button.tb-doc:has-text("Tlačiť")');
      await okno.waitForFunction(() => window.__tlac > 0, null, { timeout: 40000 }).catch(() => null);
      const poTlaci = await page.evaluate(() => window.__up.length);
      const tlacRaz = await okno.evaluate(() => window.__tlac);
      ok(tlacRaz === 1 && poTlaci === 2, 'Tlačiť najprv uloží PDF do dokumentov, potom otvorí tlač',
        JSON.stringify({ tlac: tlacRaz, nahrate: poTlaci }));
      await okno.click('button.tb-doc:has-text("Tlačiť")');
      await okno.waitForFunction(() => window.__tlac > 1, null, { timeout: 5000 }).catch(() => null);
      const znova = { tlac: await okno.evaluate(() => window.__tlac), nahrate: await page.evaluate(() => window.__up.length) };
      ok(znova.tlac === 2 && znova.nahrate === 2, 'druhá tlač bez zmien ten istý papier neukladá znova', JSON.stringify(znova));

      // Strany A4: každá strana sa kreslí zvlášť, nič sa nestratí ani nerozsekne.
      const a4 = await page.evaluate(() => {
        const box = DanubraPaginate.pageBox(14);
        const src = document.createElement('div');
        src.style.cssText = `position:absolute;left:-30000px;top:0;width:${box.width}px;font:13px/1.6 sans-serif`;
        const odst = Array.from({ length: 60 }, (_, i) => `<p>Odsek ${i + 1}: ${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(3)}</p>`).join('');
        const zoznam = `<h3>Článok II</h3><ol>${Array.from({ length: 45 }, (_, i) => `<li>Bod ${i + 1} ${'text zmluvy '.repeat(8)}</li>`).join('')}</ol>`;
        const tab = `<table><thead><tr><th>Deň</th><th>Hodiny</th></tr></thead><tbody>${Array.from({ length: 80 }, (_, i) => `<tr><td>Riadok ${i + 1}</td><td>8</td></tr>`).join('')}</tbody></table>`;
        src.innerHTML = `<div class="head"><b>Hlavička</b></div>${odst}<div>${zoznam}</div>${tab}<div class="sigs"><div>Podpis A</div><div>Podpis B</div></div>`;
        document.body.appendChild(src);
        const { pages, stage } = DanubraPaginate.paginate(document, src, box);
        const text = (el) => el.textContent.replace(/\s+/g, '');
        const vysky = pages.map(p => p.scrollHeight);
        const res = {
          strany: pages.length,
          vysoke: vysky.filter(h => h > box.height).length,
          // Rovnaký text v rovnakom poradí (zopakované hlavičky tabuľky sa nerátajú).
          celyText: text(src).split('DeňHodiny').join('') === pages.map(text).join('').split('DeňHodiny').join(''),
          hlavickaTabulky: pages.filter(p => p.querySelector('tbody tr')).every(p => !!p.querySelector('thead')),
          cislovanie: pages.filter(p => p.querySelector('ol')).map(p => Number(p.querySelector('ol').getAttribute('start') || 1)),
          prvyBod: pages.filter(p => p.querySelector('ol li')).map(p => (p.querySelector('ol li').textContent.match(/Bod (\d+)/) || [])[1]),
          podpisy: pages.filter(p => p.querySelector('.sigs')).length,
        };
        stage.remove(); src.remove();
        return res;
      });
      ok(a4.strany >= 4 && a4.vysoke === 0, `dlhý dokument sa rozdelí na strany A4, žiadna nie je vyššia (${a4.strany} strán)`, JSON.stringify(a4));
      ok(a4.celyText, 'pri delení sa nestratí ani písmeno');
      ok(a4.hlavickaTabulky, 'hlavička tabuľky sa zopakuje na každej strane');
      ok(a4.cislovanie.every((n, i) => String(n) === a4.prvyBod[i]), 'číslovaný zoznam pokračuje správnym číslom na ďalšej strane',
        JSON.stringify([a4.cislovanie, a4.prvyBod]));
      ok(a4.podpisy === 1, 'podpisy sa nerozdelia medzi dve strany');

      // Obrazovka Dokumenty: podľa ľudí a firiem, najnovšie navrchu.
      const arch = await page.evaluate(async () => {
        const R = [
          { id: 'r1', kind: 'ramcova', number: '1', worker_id: 'w1', file_name: '2026-10-23 Rámcová zmluva 1 – Jozef Malý.pdf', created_at: '2026-10-23T10:00:00Z' },
          { id: 'r2', kind: 'werkvertrag', number: 'WV-1', partner_id: 'p1', lang: 'de', file_name: '2026-10-21 Werkvertrag WV-1 – GU Ulm GmbH.pdf', created_at: '2026-10-21T09:00:00Z' },
        ];
        const stare = DB.list;
        DB.list = async (t) => t === 'archive' ? { data: R, error: null }
          : t === 'partners' ? { data: [{ id: 'p1', name: 'GU Ulm GmbH' }], error: null } : stare(t);
        Danubra.route = 'archive';
        await Danubra.views.archive.call(Danubra, document.getElementById('view'));
        const v = document.getElementById('view');
        await Docs.pick('r1', true);
        // Zoznam je `DataList`, predvolene zoskupený podľa toho, komu dokument patrí.
        const skupiny = [...v.querySelectorAll('.dl-sec')].map(h => h.textContent.replace(/\s+/g, ' ').trim());
        const oznaceny = !!v.querySelector('.dl-row.is-picked[data-dl-row="r1"]');
        const ids = () => DataList.visible('dokumenty').map(x => x.id).join(',');
        const filtre = {};
        DataList.set('dokumenty', 'kcomu', 'partner'); filtre.firmy = ids();
        DataList.set('dokumenty', 'kcomu', '');
        DataList.set('dokumenty', 'druh', ['zmluvy']); filtre.zmluvy = ids();
        DataList.set('dokumenty', 'druh', ['gdpr']); filtre.gdpr = ids();
        DataList.set('dokumenty', 'druh', []);
        DataList.set('dokumenty', 'obdobie', { from: '2026-10-22', to: '' }); filtre.obdobie = ids();
        DataList.set('dokumenty', 'obdobie', { from: '', to: '' });
        DataList.set('dokumenty', 'jazyk', 'de'); filtre.de = ids();
        DataList.set('dokumenty', 'jazyk', '');
        return {
          skupiny, oznaceny, filtre,
          lista: (v.querySelector('.arch-bar') || {}).textContent || '',
          zalozka: Danubra.parentOf('archive'),
        };
      });
      ok(arch.skupiny.length === 2 && /Jozef Malý/.test(arch.skupiny[0]) && /GU Ulm/.test(arch.skupiny[1]),
        'Dokumenty sú triedené podľa ľudí a firiem', arch.skupiny.join(' | '));
      ok(/Vybraté: 1/.test(arch.lista) && /Poslať/.test(arch.lista), 'po zaškrtnutí sa dá poslať aj viac naraz', arch.lista.replace(/\s+/g, ' '));
      ok(arch.zalozka === 'dashboard', 'Dokumenty sú záložka pri Dnes');
      ok(arch.oznaceny, 'zaškrtnutý dokument je v zozname podfarbený');
      ok(arch.filtre.firmy === 'r2' && arch.filtre.zmluvy === 'r1,r2' && arch.filtre.gdpr === ''
        && arch.filtre.obdobie === 'r1' && arch.filtre.de === 'r2',
        'Dokumenty: filtre k čomu, druh, obdobie a jazyk', JSON.stringify(arch.filtre));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }
    // ── Vydané faktúry: vystaviť, pozrieť, upraviť návrh ─────────────────
    // „Ako viem vystavovať faktúry a pozerať ich? Editovať?" Voľná faktúra
    // nemeckej firme vznikne ako návrh s položkami, dá sa upraviť (vyhodená
    // položka sa nemaže, dostane removed_at) a PDF je po nemecky.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);
      const out = await page.evaluate(async () => {
        const DATA = {
          partners: [{ id: 'p1', name: 'GU Ulm GmbH', country: 'DE', ust_idnr: 'DE123456789', payment_terms_days: 14,
            address: 'Hauptstr. 1', postal_code: '89073', city: 'Ulm' }],
          subcontracts: [], periods: [], compliance: [], invoices: [], invoice_items: [], overrides: [],
          clients: [], orders: [],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.', address: 'Nové Zámky',
            company_id: '57553921', iban: 'SK3112000000198742637541' } }],
        };
        const zapis = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async (n) => ({ data: n === 'next_number' ? '2026101' : null, error: null });
        DB.insert = async (t, row) => { zapis.push({ op: 'insert', t, row }); const r = { id: t + zapis.length, ...row };
          (DATA[t] = DATA[t] || []).push(r); return { data: r, error: null }; };
        DB.insertMany = async (t, rows) => { zapis.push({ op: 'insertMany', t, rows });
          rows.forEach((r, i) => DATA[t].push({ id: `it${i}`, ...r })); return { data: rows, error: null }; };
        DB.update = async (t, id, patch) => { zapis.push({ op: 'update', t, id, patch }); return { data: null, error: null }; };
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true };
        Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
        document.getElementById('login-screen').hidden = true;
        document.getElementById('app').hidden = false;
        Danubra.route = 'invoices'; Inv.loaded = false; Inv.v2.loaded = false;
        await Danubra.renderRoute();

        const res = {};
        await Inv.newInvoice();
        res.volby = [...document.querySelectorAll('#ui-modal .pick-tile b')].map(b => b.textContent.trim());
        const odkaz = document.querySelector('#ui-modal .inv-self-link');
        res.odkaz = odkaz ? { text: odkaz.textContent.replace(/\s+/g, ' ').trim(),
          klik: odkaz.querySelector('.btn-row button') ? odkaz.querySelector('.btn-row button').getAttribute('onclick') : '' } : null;
        UI.closeModal();

        await Inv.freeForm();
        document.querySelector('#man-form [name=partner_id]').value = 'p1';
        Inv._rows = [{ description: 'Montáž zábradlia', quantity: 12.5, unit: 'h', unit_price: 38 },
          { description: 'Doprava', quantity: 1, unit: 'paušál', unit_price: 120 }];
        Inv.renderRows();
        await Inv.saveFree();
        await new Promise(r => setTimeout(r, 400));
        const inv = zapis.find(z => z.op === 'insert' && z.t === 'invoices');
        const pol = zapis.find(z => z.op === 'insertMany' && z.t === 'invoice_items');
        res.faktura = inv && [inv.row.status, inv.row.total, inv.row.invoice_number, inv.row.vat_regime, inv.row.partner_id];
        res.polozky = pol && pol.rows.map(r => [r.description, r.total, !!r.invoice_id]);
        res.detail = (document.querySelector('#ui-modal') || { innerText: '' }).innerText;
        UI.closeModal();

        // Úprava návrhu: druhá položka von, prvá s inou cenou.
        const id = inv && ('invoices' + (zapis.indexOf(inv) + 1));
        Inv.items = [{ id, ...inv.row }];
        Inv.lines = [{ id: 'L1', invoice_id: id, description: 'Montáž zábradlia', quantity: 12.5, unit: 'h', unit_price: 38 },
          { id: 'L2', invoice_id: id, description: 'Doprava', quantity: 1, unit: 'paušál', unit_price: 120 }];
        Inv.load = async () => {};
        await Inv.freeForm(id);
        Inv.delRow(1);
        Inv._rows[0].unit_price = 40;
        Inv.renderRows();
        zapis.length = 0;
        await Inv.saveFree();
        res.uprava = zapis.map(z => [z.op, z.t, z.id || '', JSON.stringify(z.patch || z.row || {})]);
        UI.closeModal();

        // PDF dokument faktúry: po nemecky, s adresou odberateľa a položkami.
        let html = '';
        const stare = window.open;
        window.open = () => ({ document: { open() {}, write(h) { html += h; }, close() {} } });
        Inv.lines = Inv.lines.filter(l => l.id === 'L1').map(l => ({ ...l, unit_price: 40 }));
        Inv.items[0].total = 500;
        await Inv.openDocV2(id);
        window.open = stare;
        res.pdf = { rechnung: /Rechnung/.test(html), adresa: /Hauptstr\. 1/.test(html), riadok: /Montáž zábradlia/.test(html),
          rc: /Nach § 13b wird die Umsatzsteuer vom Rechnungsempfänger geschuldet\./.test(html), bezDopravy: !/Doprava/.test(html) };

        // Schválená sa neupravuje.
        Inv.items[0].status = 'approved'; Inv.items[0].approved_at = 'x';
        const t0 = document.querySelectorAll('.toast').length;
        await Inv.freeForm(id);
        res.schvalenaModal = !!document.getElementById('man-form');
        UI.closeModal();

        // Pri schválenej faktúre je krok späť „Vrátiť do návrhu", nie „Poslať
        // na schválenie"; ručné „Po splatnosti" nie je nikde.
        await Inv.detail(id);
        res.tlacidlaSchvalena = [...document.querySelectorAll('#ui-modal .modal-actions button')].map(b => b.textContent.trim());
        UI.closeModal();
        Inv.items[0].status = 'issued';
        await Inv.detail(id);
        res.tlacidlaVystavena = [...document.querySelectorAll('#ui-modal .modal-actions button')].map(b => b.textContent.trim());
        UI.closeModal();
        Inv.items[0].status = 'approved';
        const conf = UI.confirm; let otazka = '';
        UI.confirm = async (m) => { otazka = m; return true; };
        zapis.length = 0;
        await Inv.backToDraft(id);
        UI.confirm = conf;
        res.spat = { otazka: !!otazka, kroky: zapis.filter(z => z.op === 'update' && z.t === 'invoices').map(z => z.patch.status) };
        UI.closeModal();

        // Po splatnosti appka označí sama aj odoslanú — zaplatenú nie.
        Inv.items = [{ id: 'a', status: 'sent', due_date: '2020-01-01', partner_id: 'p1' },
          { id: 'b', status: 'issued', due_date: '2020-01-01', partner_id: 'p1' },
          { id: 'c', status: 'paid', due_date: '2020-01-01', partner_id: 'p1' },
          { id: 'd', status: 'cancelled', due_date: '2020-01-01', partner_id: 'p1' }];
        zapis.length = 0;
        await Inv._markOverdue();
        res.poSplatnosti = zapis.filter(z => z.op === 'update' && z.patch.status === 'overdue').map(z => z.id);
        return res;
      });
      ok(out.tlacidlaSchvalena.includes('Vrátiť do návrhu') && !out.tlacidlaSchvalena.includes('Poslať na schválenie'),
        'schválená faktúra: „Vrátiť do návrhu", nie „Poslať na schválenie"', out.tlacidlaSchvalena.join(' | '));
      ok(!out.tlacidlaVystavena.includes('Po splatnosti') && !out.tlacidlaSchvalena.includes('Po splatnosti'),
        'ručné tlačidlo „Po splatnosti" sa neponúka', out.tlacidlaVystavena.join(' | '));
      ok(out.spat.otazka && JSON.stringify(out.spat.kroky) === JSON.stringify(['pending_approval', 'draft']),
        'Vrátiť do návrhu sa najprv opýta, potom ide dva kroky späť (schválenie sa zruší)', JSON.stringify(out.spat));
      ok(JSON.stringify(out.poSplatnosti) === JSON.stringify(['a', 'b']),
        'po splatnosti sa sama označí odoslaná aj vystavená, zaplatená a stornovaná nie', JSON.stringify(out.poSplatnosti));
      ok(out.volby.join('|') === 'Zo zákazky — z odpracovaných hodín|Voľná faktúra nemeckej firme|Za týždeň (KW) naraz',
        'Vystaviť faktúru: zo zákazky, voľná Nemcovi, za mesiac — bez starej ubytovacej agendy a bez faktúry za živnostníka', out.volby.join(' | '));
      ok(out.odkaz && /Faktúry za živnostníkov sa vystavujú v Prijatých faktúrach/.test(out.odkaz.text)
        && out.odkaz.klik === 'Inv.selfBill()',
        'faktúra za živnostníka je len odkaz do Prijatých faktúr s tlačidlom', JSON.stringify(out.odkaz));
      ok(JSON.stringify(out.faktura) === JSON.stringify(['draft', 595, '2026101', 'reverse_charge', 'p1']),
        'voľná faktúra vznikne ako návrh s číslom, reverse charge', JSON.stringify(out.faktura));
      ok(JSON.stringify(out.polozky) === JSON.stringify([['Montáž zábradlia', 475, true], ['Doprava', 120, true]]),
        'aj s položkami', JSON.stringify(out.polozky));
      ok(/Zobraziť faktúru \(PDF\)/.test(out.detail) && /Upraviť návrh/.test(out.detail) && /Montáž zábradlia/.test(out.detail),
        'po vytvorení sa otvorí detail s položkami, PDF a úpravou', out.detail.slice(0, 200));
      ok(out.uprava.some(z => z[0] === 'update' && z[1] === 'invoice_items' && z[2] === 'L2' && /removed_at/.test(z[3])),
        'vyhodená položka sa nemaže — dostane removed_at', JSON.stringify(out.uprava));
      ok(!out.uprava.some(z => z[0] === 'remove'), 'nič sa nemaže');
      ok(out.uprava.some(z => z[1] === 'invoices' && /"total":500/.test(z[3])), 'suma faktúry sa prepočíta z položiek (12,5 × 40)');
      ok(out.pdf.rechnung && out.pdf.adresa && out.pdf.riadok && out.pdf.rc && out.pdf.bezDopravy,
        'PDF faktúry: po nemecky, s adresou odberateľa, položkami a §13b', JSON.stringify(out.pdf));
      ok(!out.schvalenaModal, 'schválená faktúra sa nedá upraviť');
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }
    // ── Upomienky, mesačná fakturácia, balík pre účtovníčku ──────────────
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);
      const out = await page.evaluate(async () => {
        const dnes = Danubra._dayISO();
        const DATA = {
          partners: [{ id: 'p1', name: 'GU Ulm GmbH', country: 'DE', ust_idnr: 'DE1', address: 'Hauptstr. 1', city: 'Ulm' }],
          invoices: [{ id: 'i1', invoice_number: '2026088', status: 'overdue', total: 9800, amount_net: 9800, partner_id: 'p1',
            issue_date: '2026-08-01', due_date: '2026-09-01', subcontract_id: 's1' }],
          subcontracts: [{ id: 's1', title: 'Wohnpark', status: 'active', partner_id: 'p1' }],
          assignments: [{ id: 'a1', subcontract_id: 's1', worker_id: 'w1', charge_rate: 34, worker_rate: 22 }],
          timesheets: [{ id: 't1', assignment_id: 'a1', worker_id: 'w1', work_date: dnes.slice(0, 7) + '-02', hours: 8, approved: true }],
          periods: [], invoice_reminders: [], invoice_items: [], overrides: [], clients: [], orders: [], compliance: [],
          bills: [{ id: 'b1', supplier_name: 'Shell', amount: 80, issue_date: dnes.slice(0, 7) + '-03', status: 'paid', storage_path: 'x/shell.pdf' }],
          costs: [], workers: [{ id: 'w1', full_name: 'Jozef Malý' }], archive: [],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.', address: 'Nové Zámky', company_id: '1', iban: 'SK3112000000198742637541' } }],
        };
        const zapis = []; const rpc = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.rpc = async (n, a) => { rpc.push([n, a]); return { data: null, error: null }; };
        DB.insert = async (t, row) => { zapis.push({ t, row }); return { data: { id: 'new' + zapis.length, sent_at: new Date().toISOString(), ...row }, error: null }; };
        DB.update = async () => ({ data: null, error: null });
        DB.client = { storage: { from: () => ({ download: async () => ({ data: new Blob(['%PDF-1.4 test']), error: null }) }) } };
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true }; Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
        document.getElementById('login-screen').hidden = true; document.getElementById('app').hidden = false;
        Danubra.route = 'invoices'; Inv.loaded = false; Inv.v2.loaded = false;
        await Danubra.renderRoute();
        const res = { akcie: (document.getElementById('topbar-actions') || document.body).textContent };
        await Inv.detail('i1');
        res.detail = document.querySelector('#ui-modal').textContent.replace(/\s+/g, ' ');
        let html = '';
        const stare = window.open;
        window.open = () => ({ document: { open() {}, write(h) { html += h; }, close() {} }, close() {} });
        await Inv.remind('i1');
        window.open = stare;
        res.upomienka = { de: /Zahlungserinnerung/.test(html), cislo: /2026088/.test(html), suma: /9\.800,00/.test(html), adr: /Hauptstr/.test(html) };
        res.zapis = zapis.filter(z => z.t === 'invoice_reminders').map(z => [z.row.level, !!z.row.deadline]);
        res.dalsia = DanubraDunning.next(Inv.items[0], Inv.reminders, dnes).reason;
        UI.closeModal();

        await Inv.monthly(dnes.slice(0, 7));
        res.mesiac = [...document.querySelectorAll('#ui-modal .mf-row b')].map(b => b.textContent);
        await Inv.runMonthly();
        res.rpc = rpc.map(r => r[0]);
        res.obdobie = zapis.filter(z => z.t === 'periods').map(z => [z.row.subcontract_id, z.row.period_from.slice(8)]);
        UI.closeModal();

        await Inv.books(dnes.slice(0, 7));
        res.knihy = document.querySelector('#ui-modal').innerText;
        let zip = null;
        const dl = Docs.download;
        Docs.download = (w, f) => { zip = f; };
        await Inv.booksZip(true);
        Docs.download = dl;
        res.zip = zip ? { name: zip.name, size: zip.size, head: [...new Uint8Array(await zip.slice(0, 4).arrayBuffer())] } : null;
        return res;
      });
      ok(/Fakturácia naraz \(KW\)/.test(out.akcie) && /Upomienky/.test(out.akcie) && /Pre účtovníčku/.test(out.akcie),
        'vo Vydaných sú tlačidlá Fakturácia naraz (KW), Upomienky, Pre účtovníčku', out.akcie.slice(0, 200));
      ok(/Upomienky/.test(out.detail) && /Pripomienka platby/.test(out.detail), 'faktúra po splatnosti ponúkne pripomienku platby', out.detail.slice(-300));
      ok(out.upomienka.de && out.upomienka.cislo && out.upomienka.suma && out.upomienka.adr, 'upomienka je po nemecky, s číslom, sumou a adresou', JSON.stringify(out.upomienka));
      ok(JSON.stringify(out.zapis) === '[[1,true]]', 'a zapíše sa — stupeň 1 s novou lehotou', JSON.stringify(out.zapis));
      ok(out.dalsia === 'wait', 'ďalšia upomienka sa hneď neponúkne');
      ok(out.mesiac.includes('Wohnpark'), 'mesačná fakturácia ukáže zákazku s hodinami', out.mesiac.join(','));
      ok(JSON.stringify(out.obdobie) === '[["s1","01"]]' && out.rpc.join(',') === 'close_period,invoice_from_period',
        'založí obdobie za mesiac, uzavrie ho a pripraví faktúru', JSON.stringify(out.obdobie) + ' ' + out.rpc.join(','));
      ok(/Vydané faktúry/.test(out.knihy) && /Prijaté faktúry/.test(out.knihy), 'prehľad pre účtovníčku ukáže vydané aj prijaté');
      ok(out.zip && /^Uctovnictvo \d{4}-\d{2}\.zip$/.test(out.zip.name) && out.zip.head.join() === '80,75,3,4',
        'stiahne sa jeden ZIP balík', JSON.stringify(out.zip));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }
    // ── Marketing: nové firmy z mapy a e-mail firmám ─────────────────────
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);
      const out = await page.evaluate(async () => {
        const DATA = {
          partners: [{ id: 'p1', name: 'GU Ulm GmbH', city: 'Ulm', email: 'bau@gu-ulm.de' }],
          leads: [{ id: 'l0', name: 'Fliesen Huber', city: 'Ulm', email: 'info@huber.de', status: 'new', source: 'osm' },
            { id: 'l9', name: 'Odhlásená GmbH', city: 'Ulm', email: 'off@x.de', status: 'new', source: 'osm' }],
          subcontracts: [], lead_searches: [], campaigns: [], campaign_sends: [], email_optout: [{ email: 'off@x.de' }],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.', address: 'Nové Zámky', company_id: '57553921' } }],
        };
        const zapis = []; const volania = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.insert = async (t, row) => { zapis.push({ t, row }); return { data: { id: 'n' + zapis.length, ...row }, error: null }; };
        DB.insertMany = async (t, rows) => { zapis.push({ t, rows }); return { data: rows, error: null }; };
        DB.update = async (t, id, patch) => { zapis.push({ t, id, patch }); return { data: null, error: null }; };
        DB.client = { auth: { getSession: async () => ({ data: { session: { access_token: 'jwt-123' } } }) } };
        UI.confirm = async () => true;
        const pravy = window.fetch;
        window.fetch = async (u, o) => {
          const url = String(u); volania.push({ url, auth: o && o.headers && o.headers.Authorization });
          if (url.includes('nominatim')) return new Response(JSON.stringify([{ lat: '48.4', lon: '9.98', display_name: 'Ulm, BW' }]));
          if (url.includes('interpreter')) return new Response(JSON.stringify({ elements: [
            { type: 'node', id: 1, lat: 48.4, lon: 9.9, tags: { craft: 'builder', name: 'Müller Bau GmbH', 'addr:city': 'Neu-Ulm', email: 'info@mueller-bau.de' } },
            { type: 'node', id: 2, lat: 48.4, lon: 9.9, tags: { craft: 'tiler', name: 'Fliesen Huber', 'addr:city': 'Ulm' } }] }));
          if (url.includes('danubra-email-status')) return new Response(JSON.stringify({ smtp: true, from: 'P&S <info@danubra.eu>' }));
          return new Response('{}');
        };
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true }; Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
        document.getElementById('login-screen').hidden = true; document.getElementById('app').hidden = false;
        Danubra.route = 'leads'; Lead.loaded = false;
        await Danubra.renderRoute();
        const res = { menu: [...document.querySelectorAll('#sidebar-nav .nav-item .nav-text')].map(x => x.textContent.trim()),
          karty: [...document.querySelectorAll('#view .dl-title b')].map(x => x.textContent.trim()) };
        // Hľadanie podľa webov firiem: prvá voľba v okne.
        Lead.findForm();
        res.prvaVolba = (document.querySelector('[data-fmode].active') || {}).textContent;
        const ta = document.querySelector('#find-urls [name=urls]');
        ta.value = 'https://www.huber-trockenbau.de/leistungen\nhuber-trockenbau.de\nschmidt-ausbau.de\nhttp://localhost/\nweber-bau.de';
        ta.dispatchEvent(new Event('input'));
        res.domeny = [...document.querySelectorAll('#find-urls-out .link-chip span')].map(x => x.textContent);
        res.nahlad = document.getElementById('find-urls-out').textContent.replace(/\s+/g, ' ');
        document.querySelector('#find-urls [name=u_count]').value = '30';
        document.querySelector('#find-urls [name=u_note]').value = 'len suchá výstavba';
        await Lead.searchUrls();
        const hl = zapis.find(z => z.t === 'lead_searches');
        res.hladanie = hl ? [hl.row.kind, hl.row.params.urls.length, hl.row.params.count, hl.row.params.note] : null;
        const fv = volania.find(v => v.url.includes('danubra-leads-from-urls-background'));
        res.funkciaWeby = fv ? fv.auth : null;
        res.bezi = document.querySelector('#view').textContent.includes('Hľadám firmy podobné zadaným webom');
        // Firma z hľadania podľa webov: skóre, e-mail z Impressum, konateľ, filter Hľadanie.
        Lead.rows.push({ id: 'l5', name: 'Maier Innenausbau GmbH', city: 'Augsburg', email: 'info@maier.de', status: 'new', source: 'urls',
          score: 91, contact_person: 'Thomas Maier', vat_id: 'DE811222333', seed_search_id: 'n1',
          profile: { email_source: 'impressum', similar_to_url: 'https://www.huber-trockenbau.de/' } });
        await Danubra.renderRoute();
        res.skore = [...document.querySelectorAll('#view .dl-row')].map(r => r.textContent.replace(/\s+/g, ' ')).find(t => t.includes('Maier')) || '';
        Lead.detail('l5');
        res.detail = (document.querySelector('.modal') || document.body).textContent.replace(/\s+/g, ' ');
        UI.closeModal();
        // Google Mapy (Outscraper, 079): okno hľadania, stĺpce, štítky, filtre, overenie.
        await Lead.loadStatus();
        res.osVypnuty = Lead.osStatus && Lead.osStatus.on === false;
        Lead.osStatus = { on: true, max: 200 };
        Lead._findMode = 'urls';
        Lead.findForm();
        await new Promise(r => setTimeout(r, 20));
        document.querySelector('#find-urls [name=u_count]').value = '30';
        Lead.urlEstimate();
        res.osBox = document.getElementById('find-urls-os').textContent.replace(/\s+/g, ' ');
        res.osPolia = ['u_min', 'u_noweb', 'u_region'].map(n => !!document.querySelector(`#find-urls [name=${n}]`));
        UI.closeModal();
        ['leads'].forEach(k => { try { localStorage.removeItem('danubra_dl_' + k); } catch (e) { /* nič */ } });
        Lead.rows.push({ id: 'l6', name: 'Keller Akustik GmbH', city: 'München', email: 'info@keller.de', status: 'new', source: 'outscraper',
          score: 77, rating: 4.6, reviews_count: 38, business_status: 'OPERATIONAL', verified_at: new Date(Date.now() - 5 * 864e5).toISOString(),
          email_mx_ok: false, web_ok: true, website: 'https://keller.de', categories: ['Akustikbau'],
          data_source: { maps_url: 'https://www.google.com/maps/place/Keller' } },
          { id: 'l7', name: 'Zavretá Bau GmbH', city: 'Ulm', email: 'info@zavreta.de', status: 'new', source: 'outscraper',
            business_status: 'CLOSED_PERMANENTLY', closed_at: '2026-10-01T00:00:00Z', verified_at: new Date().toISOString() });
        await Danubra.renderRoute();
        const riadok = (n) => [...document.querySelectorAll('#view .dl-row')].map(r => r.textContent.replace(/\s+/g, ' ')).find(t => t.includes(n)) || '';
        res.osRiadok = riadok('Keller Akustik');
        res.osZavreta = riadok('Zavretá Bau');
        res.osStlpce = [...document.querySelectorAll('#dl-leads .dl-th')].map(x => x.textContent.trim()).filter(Boolean);
        DataList.set('leads', 'funguje', true);
        res.osFunguje = [...document.querySelectorAll('#dl-leads .dl-row .dl-title b')].map(b => b.textContent.trim());
        DataList.reset('leads');
        Lead.detail('l6');
        res.osDetail = (document.querySelector('.modal') || document.body).textContent.replace(/\s+/g, ' ');
        UI.closeModal();
        volania.length = 0;
        await Lead.refresh(['l6']);
        clearTimeout(Lead._refreshPoll);
        const ov = volania.find(v => v.url.includes('danubra-leads-refresh-background'));
        res.osOverenie = ov ? ov.auth : null;
        Lead.rows = Lead.rows.filter(r => !['l6', 'l7'].includes(r.id));
        Lead._findMode = 'partners';
        Lead.findForm();
        const sp = window.setTimeout;
        window.setTimeout = (f, ms) => sp(f, Math.min(ms || 0, 5));
        await Lead.searchMap();
        window.setTimeout = sp;
        res.najdene = [...document.querySelectorAll('#find-out .mf-row b')].map(x => x.textContent);
        await Lead.saveFound();
        res.ulozene = zapis.filter(z => z.t === 'leads').map(z => [z.row.name, z.row.source, z.row.email]);

        Danubra.route = 'campaigns'; Camp.loaded = false; Lead.loaded = true;
        await Danubra.renderRoute();
        res.smtp = document.querySelector('#view').textContent.includes('info@danubra.eu');
        await Camp.form();
        await Camp.preview();
        res.pocet = document.getElementById('cf-count').textContent.replace(/\s+/g, ' ');
        res.ukazka = document.getElementById('cf-preview').textContent;
        await Camp.save(true);
        await new Promise(r => sp(r, 50));
        const sends = zapis.find(z => z.t === 'campaign_sends');
        res.adresati = sends ? sends.rows.map(r => [r.email, !!r.token && r.token.length >= 16]) : null;
        res.funkcia = volania.filter(v => v.url.includes('email-send')).map(v => v.auth);

        // E-maily firmám: zoznam (DataList) so stĺpcami a filtrami.
        ['kampane', 'inzercia', 'vydavky'].forEach(k => { try { localStorage.removeItem('danubra_dl_' + k); } catch (e) { /* nič */ } });
        DATA.campaigns = [
          { id: 'c1', name: 'Predstavenie október', subject: 'Fachkräfte für {firma}', status: 'paused', created_at: '2026-10-01T08:00:00Z' },
          { id: 'c2', name: 'Suchá výstavba', subject: 'Trockenbauer verfügbar', status: 'done', created_at: '2026-09-01T08:00:00Z' },
          { id: 'c3', name: 'Zvárači Hamburg', subject: 'Schweißer', status: 'draft', created_at: '2026-10-20T08:00:00Z' }];
        DATA.campaign_sends = [
          { id: 'x1', campaign_id: 'c1', status: 'sent', email: 'a@x.de', sent_at: '2026-10-02T09:00:00Z' },
          { id: 'x2', campaign_id: 'c1', status: 'queued', email: 'b@x.de' },
          { id: 'x3', campaign_id: 'c1', status: 'failed', email: 'c@x.de', error: '550' },
          { id: 'x4', campaign_id: 'c2', status: 'sent', email: 'd@x.de', sent_at: '2026-09-02T09:00:00Z' },
          { id: 'x5', campaign_id: 'c3', status: 'queued', email: 'e@x.de' }];
        Danubra.route = 'campaigns'; Camp.loaded = false;
        await Danubra.renderRoute();
        const nazvy = (id) => [...document.querySelectorAll(`#dl-${id} .dl-row .dl-title b`)].map(b => b.textContent.trim());
        res.kampane = nazvy('kampane');
        res.kampaneStlpce = [...document.querySelectorAll('#dl-kampane .dl-th')].map(x => x.textContent.trim()).filter(Boolean);
        res.kampaneTlacidla = [...document.querySelectorAll('#dl-kampane .cmp-go')].map(b => b.textContent.replace(/\s+/g, ' ').trim());
        document.querySelector('#dl-kampane [data-dl-a="tog"][data-k="caka"]').click();
        res.kampaneCaka = nazvy('kampane');
        document.querySelector('#dl-kampane [data-dl-a="tog"][data-k="chyba"]').click();
        res.kampaneChyba = nazvy('kampane');
        DataList.reset('kampane');

        // Inzercia a výdavky: inzeráty podľa obnovenia, filter „Obnoviť do 7 dní", súčet výdavkov.
        const dni = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
        DATA.marketing_listings = [
          { id: 'ml1', platform: 'auftragsbank', listing_type: 'Subdodávky', language: 'de', status: 'active', renew_at: dni(60) },
          { id: 'ml2', platform: 'facebook', listing_type: 'Nábor', status: 'expired', renew_at: '2026-01-31' },
          { id: 'ml3', platform: 'profesia', listing_type: 'Nábor zváračov', language: 'sk', status: 'active', renew_at: dni(3) }];
        DATA.marketing_expenses = [
          { id: 'me1', spent_at: dni(-2), channel: 'portal', amount: 49 },
          { id: 'me2', spent_at: dni(-9), channel: 'ads', amount: 180, note: 'Facebook' }];
        Danubra.route = 'marketing'; Mkt.loaded = false; Mkt.tab = 'listings';
        await Danubra.renderRoute();
        const portaly = () => [...document.querySelectorAll('#dl-inzercia .dl-row .dl-title b')].map(b => b.textContent.trim());
        res.inzeraty = portaly();
        res.odpocet = ([...document.querySelectorAll('#dl-inzercia .dl-row')].find(r => r.textContent.includes('profesia')) || {}).textContent || '';
        document.querySelector('#dl-inzercia [data-dl-a="tog"][data-k="skoro"]').click();
        res.inzeratySkoro = portaly();
        DataList.reset('inzercia');
        Mkt.setTab('expenses');
        await new Promise(r => sp(r, 30));
        res.vydavkySpolu = (document.getElementById('mkt-exp-sum') || {}).textContent || '';
        DataList.set('vydavky', 'kanal', ['ads']);
        res.vydavkyReklama = (document.getElementById('mkt-exp-sum') || {}).textContent || '';
        res.vydavkyRiadky = document.querySelectorAll('#dl-vydavky .dl-row').length;
        DataList.reset('vydavky');
        Mkt.tab = 'listings';
        window.fetch = pravy;
        return res;
      });
      ok(out.menu.includes('Marketing') && out.menu.includes('Fakturácia'), 'v menu je Marketing aj Fakturácia', out.menu.join(', '));
      ok(out.karty.includes('Fliesen Huber'), 'Nové firmy ukazujú uložené firmy', out.karty.join(', '));
      ok(out.prvaVolba === 'Podľa webov firiem', 'prvá voľba v hľadaní je „Podľa webov firiem"', out.prvaVolba);
      ok(JSON.stringify(out.domeny) === '["huber-trockenbau.de","schmidt-ausbau.de","weber-bau.de"]', 'rozpoznané domény bez duplicít', JSON.stringify(out.domeny));
      ok(/dvakrát/.test(out.nahlad) && /localhost/.test(out.nahlad), 'ukážka povie o duplicite aj o nepoužiteľnej adrese', out.nahlad);
      ok(JSON.stringify(out.hladanie) === '["urls",3,30,"len suchá výstavba"]', 'hľadanie sa založí s adresami, počtom a poznámkou', JSON.stringify(out.hladanie));
      ok(out.funkciaWeby === 'Bearer jwt-123', 'a zavolá server s prihlásením', String(out.funkciaWeby));
      ok(out.bezi, 'kým beží, obrazovka to povie');
      ok(/91/.test(out.skore) && /z Impressum/.test(out.skore) && /Thomas Maier|podľa webov/.test(out.skore), 'v zozname je skóre a e-mail z Impressum', out.skore);
      ok(/konateľ Thomas Maier/.test(out.detail) && /DE811222333/.test(out.detail) && /ako huber-trockenbau\.de/.test(out.detail),
        'karta firmy ukáže konateľa, USt-IdNr a ktorej firme sa podobá', out.detail.slice(0, 300));
      ok(out.osVypnuty, 'bez kľúča appka vie, že Outscraper nie je zapnutý');
      ok(/Google Mapách cez Outscraper/.test(out.osBox) && /cca 90 záznamov/.test(out.osBox), 'okno hľadania: Outscraper zapnutý a odhad záznamov (30 × 3)', out.osBox);
      ok(out.osPolia.every(Boolean), 'okno hľadania má prah skóre, „aj firmy bez webu" a oblasť');
      ok(/4,6/.test(out.osRiadok) && /38 recenzií/.test(out.osRiadok) && /Funguje/.test(out.osRiadok) && /Overené pred 5 dňami/.test(out.osRiadok)
        && /E-mail neoverený/.test(out.osRiadok), 'v zozname: hodnotenie, recenzie, stav, kedy overené, e-mail bez MX', out.osRiadok);
      ok(/Zatvorená/.test(out.osZavreta), 'zatvorená firma má štítok Zatvorená', out.osZavreta);
      ok(out.osStlpce.includes('Hodnotenie') && out.osStlpce.includes('Overenie'), 'stĺpce Hodnotenie a Overenie', out.osStlpce.join(', '));
      ok(out.osFunguje.includes('Keller Akustik GmbH') && !out.osFunguje.includes('Zavretá Bau GmbH'), 'filter „Len fungujúce" skryje zatvorenú', out.osFunguje.join(', '));
      ok(/Google Mapy/.test(out.osDetail) && /Overiť znova/.test(out.osDetail) && /Akustikbau/.test(out.osDetail), 'karta firmy: Mapy, kategórie, Overiť znova', out.osDetail.slice(0, 300));
      ok(out.osOverenie === 'Bearer jwt-123', '„Overiť znova" zavolá server s prihlásením', String(out.osOverenie));
      ok(JSON.stringify(out.najdene) === '["Müller Bau GmbH"]', 'mapa nájde firmy pri meste odberateľa, už uloženú nie', JSON.stringify(out.najdene));
      ok(JSON.stringify(out.ulozene) === '[["Müller Bau GmbH","osm","info@mueller-bau.de"]]', 'vybraná firma sa uloží aj s e-mailom', JSON.stringify(out.ulozene));
      ok(out.smtp, 'E-maily ukážu, z akej adresy sa posiela');
      ok(/Odíde 1 e-mail/.test(out.pocet) && /odhlásil sa/.test(out.pocet), 'odhlásená adresa sa preskočí a povie sa to', out.pocet);
      ok(/Fliesen Huber/.test(out.ukazka) && /Keine weiteren E-Mails erhalten/.test(out.ukazka) && /57553921/.test(out.ukazka),
        'ukážka: meno firmy doplnené, pätička s odosielateľom a odhlásením', out.ukazka);
      ok(JSON.stringify(out.adresati) === '[["info@huber.de",true]]', 'adresáti sa zapíšu s kľúčom na odhlásenie', JSON.stringify(out.adresati));
      ok(out.funkcia.length === 1 && out.funkcia[0] === 'Bearer jwt-123', 'posielanie volá server s prihlásením (kľúč schránky je len tam)', JSON.stringify(out.funkcia));
      ok(JSON.stringify(out.kampane) === '["Zvárači Hamburg","Predstavenie október","Suchá výstavba"]',
        'E-maily firmám sú zoznam s riadkami, najnovšie hore', JSON.stringify(out.kampane));
      ok(['E-mail', 'Stav', 'Odoslané', 'Čaká', 'Zlyhalo'].every(x => out.kampaneStlpce.includes(x)), 'zoznam e-mailov má stĺpce stav, odoslané, čaká, zlyhalo', out.kampaneStlpce.join(', '));
      ok(JSON.stringify(out.kampaneTlacidla) === '["Odoslať 1","Pokračovať 1"]', 'v riadku je tlačidlo Odoslať / Pokračovať s počtom čakajúcich', JSON.stringify(out.kampaneTlacidla));
      ok(JSON.stringify(out.kampaneCaka) === '["Zvárači Hamburg","Predstavenie október"]', 'filter „Čaká na odoslanie" nechá len e-maily s čakajúcimi adresátmi', JSON.stringify(out.kampaneCaka));
      ok(JSON.stringify(out.kampaneChyba) === '["Predstavenie október"]', 'a s „So zlyhaním" len ten, kde schránka niečo neprijala', JSON.stringify(out.kampaneChyba));
      ok(JSON.stringify(out.inzeraty) === '["profesia.sk","Auftragsbank.de","Facebook"]', 'Inzercia: zoznam podľa obnovenia, expirované na konci', JSON.stringify(out.inzeraty));
      ok(/o 3 dni/.test(out.odpocet) && /Na obnovenie/.test(out.odpocet), 'pri inzeráte je odpočet do obnovenia a stav Na obnovenie', out.odpocet.replace(/\s+/g, ' '));
      ok(JSON.stringify(out.inzeratySkoro) === '["profesia.sk"]', 'filter „Obnoviť do 7 dní" nechá len inzerát, ktorý treba obnoviť', JSON.stringify(out.inzeratySkoro));
      ok(/všetky výdavky/.test(out.vydavkySpolu) && /229/.test(out.vydavkySpolu), 'výdavky: súčet všetkých', out.vydavkySpolu);
      ok(/1 z 2/.test(out.vydavkyReklama) && /180/.test(out.vydavkyReklama) && out.vydavkyRiadky === 1, 'filter kanála prepočíta súčet na to, čo je vidieť', out.vydavkyReklama);
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }
    // ── Správy: e-mailový klient (viac schránok, podpis, prístupy) ──────
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);
      const out = await page.evaluate(async () => {
        const dnes = new Date().toISOString();
        const DATA = {
          mailboxes: [
            { id: 'b1', name: 'Info', email: 'info@danubra.eu', display_name: 'Partner und Service', signature: 'Štefan Varga\nP&S', last_sync_at: dnes, active: true },
            { id: 'b2', name: 'Fakturácia', email: 'fakturacia@danubra.eu', signature: 'Účtovné oddelenie', last_sync_at: dnes, active: true }],
          mail_messages: [
            { id: 'm1', mailbox_id: 'b1', folder: 'INBOX', direction: 'in', from_email: 'hans@gu-ulm.de', from_name: 'Hans Gruber',
              to_list: [{ address: 'info@danubra.eu' }], cc_list: [], subject: 'Angebot Wohnpark', sent_at: dnes, snippet: 'Guten Tag, wir brauchen…',
              seen: false, attachments: [{ name: 'plan.pdf', size: 20480, storage_path: 'mail/b1/INBOX/7-0-plan.pdf' }], partner_id: 'p1',
              message_id: '<abc@gu-ulm.de>', text_body: 'Guten Tag,\nwir brauchen 4 Fliesenleger.',
              html_body: '<p onclick="x()">Guten Tag</p><script>alert(1)</script><img src="https://track.example/p.gif">' },
            { id: 'm2', mailbox_id: 'b1', folder: 'Sent', direction: 'out', from_email: 'info@danubra.eu', to_list: [{ address: 'bau@gu-ulm.de' }],
              cc_list: [], subject: 'Ponuka', sent_at: dnes, snippet: 'Dobrý deň', seen: true, attachments: [], partner_id: 'p1' }],
          members: [{ id: 'u1', user_id: 'uid-1', email: 'jana@danubra.eu', full_name: 'Jana', role: 'coordinator', active: true },
            { id: 'u0', user_id: 'uid-0', email: 'stefan@danubra.eu', full_name: 'Štefan', role: 'admin', active: true }],
          mailbox_access: [{ mailbox_id: 'b1', user_id: 'uid-1', active: true }],
          workers: [], partners: [{ id: 'p1', name: 'GU Ulm GmbH', email: 'bau@gu-ulm.de' }], leads: [],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.' } }],
        };
        const volania = [];
        DB.list = async (t, o = {}) => {
          let r = (DATA[t] || []).map(x => ({ ...x }));
          if (o.filters && o.filters.id) r = r.filter(x => x.id === o.filters.id);
          return { data: r, error: null };
        };
        DB.count = async () => 0;
        DB.update = async () => ({ data: null, error: null });
        DB.client = { auth: { getSession: async () => ({ data: { session: { access_token: 'jwt-9' } } }) } };
        const pravy = window.fetch;
        window.fetch = async (u, o) => {
          const url = String(u);
          volania.push({ url, auth: o && o.headers && o.headers.Authorization, body: o && o.body ? JSON.parse(o.body) : null });
          if (url.includes('danubra-mail-send')) return new Response(JSON.stringify({ ok: true, id: 'n1' }));
          if (url.includes('danubra-mail-account')) return new Response(JSON.stringify({ ok: true, id: 'b3', imap: { ok: true }, smtp: { ok: true } }));
          return new Response('{}');
        };
        Danubra.user = { id: 'uid-0', email: 'stefan@danubra.eu' };
        Danubra.me = { role: 'admin', active: true }; Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
        document.getElementById('login-screen').hidden = true; document.getElementById('app').hidden = false;
        const tick = () => new Promise(r => setTimeout(r, 30));

        Danubra.route = 'mail'; Mail.loaded = false; Mail.openId = null;
        await Danubra.renderRoute();
        const v = document.getElementById('view');
        const res = {
          menu: [...document.querySelectorAll('#sidebar-nav .nav-item .nav-text')].map(x => x.textContent.trim()),
          tabs: [...document.querySelectorAll('.subtab-txt b')].map(x => x.textContent.trim()),
          schranky: [...v.querySelectorAll('.mail-box-h b')].map(x => x.textContent),
          teraz: (v.querySelector('.nowbox-title') || {}).textContent || '',
          riadky: v.querySelectorAll('.mail-list .mail-row').length,
          neprec: v.querySelectorAll('.mail-list .mail-row.unread').length,
        };
        await Mail.open('m1');
        await tick(); await tick();
        const fr = v.querySelector('iframe.mail-body');
        res.srcdoc = fr ? fr.srcdoc : '';
        res.sandbox = fr ? fr.getAttribute('sandbox') : '';
        res.obrazky = v.textContent.includes('Obrázky z webu sú skryté');
        res.priloha = [...v.querySelectorAll('.mail-att .link-chip')].map(x => x.textContent.trim());
        res.prepojenie = [...v.querySelectorAll('.mail-meta .link-chip')].map(x => x.textContent.trim());
        res.seen = volania.filter(x => x.url.includes('mail-send')).map(x => x.body);

        await Mail.reply('m1');
        const f = document.getElementById('mc-form');
        res.komu = f.querySelector('[name=to]').value;
        res.predmet = f.querySelector('[name=subject]').value;
        res.text1 = f.querySelector('[name=text]').value;
        const od = f.querySelector('[name=mailbox_id]');
        od.value = 'b2'; od.dispatchEvent(new Event('change'));
        res.text2 = f.querySelector('[name=text]').value;
        await Mail.send();
        const posl = volania.filter(x => x.body && x.body.action === 'send');
        res.poslane = posl.map(x => ({ mb: x.body.mailbox_id, to: x.body.to.map(a => a.address), irt: x.body.in_reply_to, p: x.body.links.partner_id, auth: x.auth }));

        // E-maily pri odberateľovi
        const slot = document.createElement('div');
        slot.innerHTML = Mail.slot('partner', 'p1', 'bau@gu-ulm.de');
        document.body.appendChild(slot);
        await Mail.fill(slot);
        res.slot = [...slot.querySelectorAll('.mail-row b')].map(x => x.textContent.trim());
        res.slotBtn = slot.textContent.includes('Napísať e-mail');
        slot.remove();

        // Nastavenia → Schránky
        Danubra.route = 'mailboxes'; Mbx.loaded = false;
        await Danubra.renderRoute();
        res.mbx = [...v.querySelectorAll('.acc-name')].map(x => x.textContent);
        res.vidi = v.textContent.includes('Jana');
        res.hesla = !document.documentElement.outerHTML.includes('secret_enc');
        Mbx.form();
        const g = document.getElementById('mb-form');
        res.imap1 = g.imap_host.value + ':' + g.imap_port.value + ' ' + g.smtp_host.value;
        g.preset.value = 'forpsi'; g.preset.dispatchEvent(new Event('change'));
        res.imap2 = g.imap_host.value;
        g.email.value = 'zakazky@danubra.eu'; g.password.value = 'tajne-heslo'; g.signature.value = 'Tím zákaziek';
        g.querySelector('input[name=acc][value="uid-1"]').checked = true;
        await Mbx.save();
        const ul = volania.filter(x => x.body && x.body.action === 'save').map(x => x.body);
        res.ulozenie = ul.map(b => ({ email: b.mailbox.email, host: b.mailbox.imap_host, pass: b.password, access: b.access, sig: b.mailbox.signature }));
        res.zaSync = volania.some(x => x.url.includes('danubra-mail-sync-background') && x.auth === 'Bearer jwt-9');

        // Hľadanie v e-mailoch: bez diakritiky, slová zvlášť, len zoznam (pole ostane).
        // (Uloženie schránky ešte dokresľuje Schránky — počkať, nech ich neprekreslí cez Správy.)
        await new Promise(r => setTimeout(r, 150));
        Danubra.route = 'mail'; Mail.openId = null; Mail.box = 'b1'; Mail.folder = 'in';
        await Danubra.renderRoute();
        const pole = v.querySelector('.mail-tools input[type=search]');
        pole.value = 'gruber WOHNPARK'; pole.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 250));
        res.hladaj = { riadky: v.querySelectorAll('#mail-rows .mail-row').length, pole: v.querySelector('.mail-tools input[type=search]') === pole };
        pole.value = 'zalohova faktura'; pole.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 250));
        res.hladajNic = v.querySelector('#mail-rows').textContent.replace(/\s+/g, ' ');
        Mail.clearF();

        // Nastavenia → Používatelia: zoznam (DataList) s filtrom roly a prístupu.
        ['clenovia', 'spravy'].forEach(k => { try { localStorage.removeItem('danubra_dl_' + k); } catch (e) { /* nič */ } });
        DATA.members.push({ id: 'u2', user_id: 'uid-2', email: 'old@danubra.eu', full_name: 'Lucia Stará', role: 'coordinator', active: false });
        Danubra.route = 'members'; Mem.loaded = false;
        await Danubra.renderRoute();
        const mena = () => [...v.querySelectorAll('#dl-clenovia .dl-row .dl-title b')].map(b => b.textContent.trim());
        res.clenovia = mena();
        res.clenoviaStlpce = [...v.querySelectorAll('#dl-clenovia .dl-th')].map(x => x.textContent.trim()).filter(Boolean);
        DataList.set('clenovia', 'rola', ['coordinator']);
        res.clenoviaKoord = mena();
        DataList.set('clenovia', 'aktivny', 'on');
        res.clenoviaAktivni = mena();
        DataList.reset('clenovia');

        // Správy → Interné: vlákna ako zoznam, predvolene otvorené.
        DATA.message_threads = [
          { id: 't1', subject: 'Kľúče od bytu', channel: 'internal', party_name: 'Jozef Malý', status: 'open', last_at: '2026-10-03T09:00:00Z' },
          { id: 't2', subject: 'Stundennachweis KW 42', channel: 'email', party_name: 'Bau Pasing', to_email: 'info@bau-pasing.de', status: 'open', last_at: '2026-10-02T09:00:00Z' },
          { id: 't3', subject: 'Faktúra RE-041', channel: 'email', party_name: 'GU Ulm', status: 'done', last_at: '2026-10-01T09:00:00Z' }];
        DATA.messages = [
          { id: 'n1', thread_id: 't1', direction: 'note', channel: 'internal', body: 'Kľúče sú u správcu.', status: 'note', created_at: '2026-10-03T09:00:00Z' },
          { id: 'n2', thread_id: 't2', direction: 'out', channel: 'email', body: 'Anbei der Nachweis.', status: 'queued', created_at: '2026-10-02T09:00:00Z' }];
        DATA.message_templates = [];
        Danubra.route = 'messages'; Msg.loaded = false; Msg.openId = null;
        await Danubra.renderRoute();
        const vlakna = () => [...v.querySelectorAll('#dl-spravy .dl-row .dl-title b')].map(b => b.textContent.trim());
        res.vlakna = vlakna();
        document.querySelector('#dl-spravy [data-dl-a="tog"][data-k="fronta"]').click();
        res.vlaknaFronta = vlakna();
        DataList.reset('spravy');
        DataList.set('spravy', 'stav', '');
        res.vlaknaVsetky = vlakna();
        DataList.reset('spravy');
        window.fetch = pravy;
        return res;
      });
      ok(out.menu.includes('Správy'), 'v menu sú Správy', out.menu.join(', '));
      ok(out.tabs.includes('E-maily') && out.tabs.includes('Interné'), 'Správy majú záložky E-maily a Interné', out.tabs.join(', '));
      ok(JSON.stringify(out.schranky) === '["Info","Fakturácia"]', 'vidno obe schránky', JSON.stringify(out.schranky));
      ok(/1 neprečítaný e-mail/.test(out.teraz), 'veta „čo teraz" povie, koľko je neprečítaných', out.teraz);
      ok(out.riadky === 1 && out.neprec === 1, 'v Doručených je jeden neprečítaný (odoslaný tam nie je)', `${out.riadky}/${out.neprec}`);
      ok(out.srcdoc && !/<script/i.test(out.srcdoc) && !/onclick=/i.test(out.srcdoc) && /Content-Security-Policy/.test(out.srcdoc),
        'HTML e-mailu je bez skriptov a s CSP', out.srcdoc.slice(0, 200));
      ok(out.sandbox && !/allow-scripts/.test(out.sandbox), 'okno e-mailu je izolované a nespúšťa skripty', out.sandbox);
      ok(out.obrazky, 'obrázky z webu sú skryté, kým ich človek nezapne');
      ok(out.priloha.some(x => /plan\.pdf/.test(x)), 'príloha je vidieť', out.priloha.join(','));
      ok(out.prepojenie.some(x => /Odberateľ/.test(x)), 'e-mail je prepojený s odberateľom', out.prepojenie.join(','));
      ok(out.seen.some(b => b && b.action === 'seen' && b.id === 'm1' && b.seen === true), 'otvorený e-mail sa označí ako prečítaný aj na serveri', JSON.stringify(out.seen));
      ok(/hans@gu-ulm\.de/.test(out.komu) && out.predmet === 'Re: Angebot Wohnpark', 'odpoveď: adresát a predmet', `${out.komu} / ${out.predmet}`);
      ok(/-- \nŠtefan Varga/.test(out.text1) && /> wir brauchen 4 Fliesenleger/.test(out.text1), 'odpoveď má podpis schránky a citát', out.text1);
      ok(/Účtovné oddelenie/.test(out.text2) && !/Štefan Varga/.test(out.text2), 'iná schránka = iný podpis', JSON.stringify(out.text2));
      ok(JSON.stringify(out.poslane) === JSON.stringify([{ mb: 'b2', to: ['hans@gu-ulm.de'], irt: '<abc@gu-ulm.de>', p: 'p1', auth: 'Bearer jwt-9' }]),
        'odoslanie ide cez server, z vybranej schránky, ako odpoveď a s prepojením', JSON.stringify(out.poslane));
      ok(out.slot.length === 2 && out.slotBtn, 'pri odberateľovi sú jeho e-maily a tlačidlo Napísať', JSON.stringify(out.slot));
      ok(JSON.stringify(out.mbx) === '["Info","Fakturácia"]' && out.vidi, 'Schránky ukážu schránky a kto ich vidí', JSON.stringify(out.mbx));
      ok(out.hesla, 'zašifrované heslo sa do prehliadača nedostane');
      ok(out.imap1 === 'imap.websupport.sk:993 smtp.websupport.sk' && out.imap2 === 'imap.forpsi.com', 'servery Websupportu a Forpsi sa doplnia samy', `${out.imap1} / ${out.imap2}`);
      ok(JSON.stringify(out.ulozenie) === JSON.stringify([{ email: 'zakazky@danubra.eu', host: 'imap.forpsi.com', pass: 'tajne-heslo', access: ['uid-1'], sig: 'Tím zákaziek' }]),
        'uloženie pošle heslo len serveru, s prístupmi a podpisom', JSON.stringify(out.ulozenie));
      ok(out.zaSync, 'po uložení sa e-maily hneď začnú sťahovať');
      ok(out.hladaj.riadky === 1 && out.hladaj.pole, 'hľadanie v e-mailoch: slová zvlášť, bez ohľadu na veľkosť písmen, pole sa neprekreslí', JSON.stringify(out.hladaj));
      ok(/Hľadaniu nič nezodpovedá/.test(out.hladajNic) && /Zrušiť filtre/.test(out.hladajNic), 'keď sa nič nenájde, povie to a ponúkne zrušenie', out.hladajNic);
      ok(JSON.stringify(out.clenovia) === '["Štefan","Jana","Lucia Stará"]', 'Používatelia sú zoznam s riadkami (admin hore)', JSON.stringify(out.clenovia));
      ok(['Meno', 'E-mail', 'Rola', 'Na čo má', 'Prístup'].every(x => out.clenoviaStlpce.includes(x)), 'stĺpce meno, e-mail, rola, na čo má, prístup', out.clenoviaStlpce.join(', '));
      ok(JSON.stringify(out.clenoviaKoord) === '["Jana","Lucia Stará"]', 'filter roly Koordinátor', JSON.stringify(out.clenoviaKoord));
      ok(JSON.stringify(out.clenoviaAktivni) === '["Jana"]', 'a filter „Má prístup" skryje vypnutých', JSON.stringify(out.clenoviaAktivni));
      ok(JSON.stringify(out.vlakna) === '["Kľúče od bytu","Stundennachweis KW 42"]', 'Interné správy: zoznam vlákien, predvolene len otvorené', JSON.stringify(out.vlakna));
      ok(JSON.stringify(out.vlaknaFronta) === '["Stundennachweis KW 42"]', 'filter „Čaká alebo neodišlo"', JSON.stringify(out.vlaknaFronta));
      ok(out.vlaknaVsetky.length === 3, 'stav Všetky ukáže aj uzavreté', JSON.stringify(out.vlaknaVsetky));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }
    // ── Marketing: oslovovanie firiem po jednom (078) ────────────────────
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);
      const out = await page.evaluate(async () => {
        const dnes = new Date().toISOString();
        const DATA = {
          partners: [], subcontracts: [], lead_searches: [],
          leads: [{ id: 'l1', name: 'Müller Bau GmbH', city: 'Ulm', email: 'info@mueller-bau.de', trade: 'Trockenbau', status: 'new', source: 'manual' },
            { id: 'l2', name: 'Schmidt Ausbau', city: 'Augsburg', email: 'off@schmidt.de', status: 'new', source: 'manual' },
            { id: 'l3', name: 'Weber Bau', city: 'Ulm', email: 'info@weber.de', status: 'contacted', source: 'manual' }],
          email_optout: [{ email: 'off@schmidt.de' }],
          mailboxes: [{ id: 'b1', name: 'Info', email: 'info@danubra.eu', display_name: 'Partner und Service', signature: 'Štefan Varga', active: true }],
          outreach: [{ id: 'o3', lead_id: 'l3', step: 1, lang: 'de', status: 'sent', to_email: 'info@weber.de', subject: 'Fachkräfte für Weber Bau?',
            sent_at: '2026-01-05T09:00:00Z', message_id: '<x@danubra.eu>', opened_at: '2026-01-05T10:00:00Z', open_count: 2,
            auto_opened_at: '2026-01-05T09:00:03Z', auto_open_count: 1, clicked_at: '2026-01-05T10:01:00Z', click_count: 1,
            next_followup_at: '2026-01-12T09:00:00Z' }],
          outreach_events: [{ id: 'e1', outreach_id: 'o3', lead_id: 'l3', type: 'click', url: 'https://danubra.eu/referenzen', at: '2026-01-05T10:01:00Z', automated: false },
            { id: 'e2', outreach_id: 'o3', lead_id: 'l3', type: 'open', at: '2026-01-05T09:00:03Z', automated: true, auto_reason: 'Apple Mail (ochrana súkromia) predčítal obrázky' }],
          message_templates: [],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.', address: 'Podzámska 4A, Nové Zámky', vat_id: 'SK2122334455', company_id: '57553921' },
            marketing: { outreach: { daily_limit: 30 } } }],
        };
        const volania = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.update = async () => ({ data: null, error: null });
        DB.client = { auth: { getSession: async () => ({ data: { session: { access_token: 'jwt-7' } } }) } };
        const pravy = window.fetch;
        window.fetch = async (u, o) => {
          const url = String(u);
          const body = o && o.body ? JSON.parse(o.body) : null;
          volania.push({ url, auth: o && o.headers && o.headers.Authorization, body });
          if (url.includes('danubra-outreach-draft')) return new Response(JSON.stringify({ subject: 'Fachkräfte für Müller Bau?', body: 'Sehr geehrte Damen und Herren,\n\nAI Text für Müller.\n\nMit freundlichen Grüßen', source: 'ai' }));
          if (url.includes('danubra-outreach-send')) return new Response(JSON.stringify({ ok: true, id: 'o9', sent_at: dnes, next_followup_at: new Date(Date.now() + 5 * 864e5).toISOString() }));
          return new Response('{}');
        };
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true }; Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
        document.getElementById('login-screen').hidden = true; document.getElementById('app').hidden = false;
        Danubra.route = 'leads'; Lead.loaded = false; Outreach.loaded = false;
        await Danubra.renderRoute();
        const res = {};
        const riadok = (m) => [...document.querySelectorAll('#view .dl-row')].find(r => r.textContent.includes(m));
        res.stlpec = !!riadok('Weber Bau') && !!riadok('Weber Bau').querySelector('[title^="Otvoril"]') && !!riadok('Weber Bau').querySelector('[title^="Klikol"]');
        res.neoslovena = (riadok('Müller Bau') || {}).textContent || '';
        res.akcia = !!(riadok('Müller Bau') || document).querySelector('[aria-label^="Osloviť"]');
        // Detail firmy: časová os
        Lead.detail('l3');
        res.os = (document.querySelector('.modal') || document.body).textContent.replace(/\s+/g, ' ');
        UI.closeModal();
        // Okno Osloviť
        await Outreach.compose('l1', 1);
        const f = document.getElementById('oc-form');
        res.predmet = f.querySelector('[name=subject]').value;
        res.text = f.querySelector('[name=body]').value;
        res.nahlad = document.getElementById('oc-preview').textContent;
        res.goOk = !document.getElementById('oc-go').disabled;
        await Outreach.aiDraft();
        res.ai = f.querySelector('[name=body]').value;
        await Outreach.send();
        res.poslane = volania.filter(v => v.url.includes('danubra-outreach-send')).map(v => ({ auth: v.auth, lead: v.body.lead_id, mb: v.body.mailbox_id,
          step: v.body.step, sig: /-- \nŠtefan Varga$/.test(v.body.body) }));
        // Odhlásená firma: Odoslať je zablokované a povie sa prečo
        await Outreach.compose('l2', 1);
        res.blok = document.getElementById('oc-check').textContent;
        res.blokGo = document.getElementById('oc-go').disabled;
        UI.closeModal();
        // Obrazovka Oslovovanie
        Danubra.route = 'outreach'; Outreach.tab = 'today';
        await Danubra.renderRoute();
        res.prehlad = document.querySelector('#view').textContent.replace(/\s+/g, ' ');
        // Odoslané: zoznam (DataList) so sledovaním a filtrami.
        try { localStorage.removeItem('danubra_dl_oslovovanie-odoslane'); } catch (e) { /* nič */ }
        DATA.outreach.push({ id: 'o4', lead_id: 'l2', step: 1, lang: 'de', status: 'failed', to_email: 'off@schmidt.de',
          subject: 'Fachkräfte für Schmidt?', error: 'Adresa je odhlásená', created_at: '2026-01-06T09:00:00Z' });
        Outreach.loaded = false;
        Outreach.setTab('sent');
        for (let i = 0; i < 40 && !document.querySelector('#dl-odoslane .dl-row'); i++) await new Promise(r => setTimeout(r, 50));
        const firmy = () => [...document.querySelectorAll('#dl-odoslane .dl-row .dl-title b')].map(b => b.textContent.trim());
        res.odoslane = firmy();
        const weber = [...document.querySelectorAll('#dl-odoslane .dl-row')].find(r => r.textContent.includes('Weber'));
        res.odoslaneIkony = !!weber && !!weber.querySelector('[title^="Otvoril"]') && !!weber.querySelector('[title^="Klikol"]');
        res.odoslaneChyba = ([...document.querySelectorAll('#dl-odoslane .dl-row')].find(r => r.textContent.includes('Schmidt')) || {}).textContent || '';
        res.odoslaneExport = !!document.querySelector('#dl-odoslane [data-dl-a="export"]');
        document.querySelector('#dl-odoslane [data-dl-a="tog"][data-k="otvoril"]').click();
        res.odoslaneOtvoril = firmy();
        document.querySelector('#dl-odoslane [data-dl-a="tog"][data-k="odpovedal"]').click();
        res.odoslaneOdpovedal = (document.querySelector('#dl-odoslane') || {}).textContent || '';
        DataList.reset('odoslane');
        DataList.set('odoslane', 'stav', ['failed']);
        res.odoslaneNeodislo = firmy();
        DataList.reset('odoslane');
        Outreach.setTab('settings');
        await new Promise(r => setTimeout(r, 30));
        res.nastavenia = !!document.querySelector('#os-form [name=track_opens]') && !!document.querySelector('#os-form [name=daily_limit]');
        window.fetch = pravy;
        return res;
      });
      ok(out.stlpec, 'zoznam firiem: stĺpec Oslovenie ukáže otvoril a klikol');
      ok(/neoslovená/.test(out.neoslovena) && out.akcia, 'neoslovená firma a v riadku tlačidlo Osloviť', out.neoslovena);
      ok(/Prvý e-mail/.test(out.os) && /Otvoril 2×/.test(out.os) && /možno automaticky/.test(out.os) && /Klikol na danubra\.eu\/referenzen/.test(out.os)
        && /Ďalšie pripomenutie/.test(out.os) && /Pripomenúť sa/.test(out.os), 'detail firmy: časová os s otvorením, klikom a pripomenutím', out.os.slice(0, 400));
      ok(out.predmet === 'Trockenbauer für Ihre Baustellen in Ulm' && /Sehr geehrte Damen und Herren,/.test(out.text) && /in Ulm im Bereich Trockenbau/.test(out.text),
        'okno Osloviť: šablóna po nemecky s údajmi firmy', `${out.predmet} | ${out.text}`);
      ok(/USt-IdNr\.: SK2122334455/.test(out.nahlad) && /Hier abmelden/.test(out.nahlad) && /Štefan Varga/.test(out.nahlad) && out.goOk,
        'náhľad s podpisom, Impressum a odhlásením', out.nahlad);
      ok(/AI Text für Müller/.test(out.ai), 'návrh od AI sa vloží do textu');
      ok(JSON.stringify(out.poslane) === JSON.stringify([{ auth: 'Bearer jwt-7', lead: 'l1', mb: 'b1', step: 1, sig: true }]),
        'odoslanie ide cez server s prihlásením, zo schránky, s podpisom', JSON.stringify(out.poslane));
      ok(/odhlásila/.test(out.blok) && out.blokGo, 'odhlásenú firmu appka nedovolí osloviť a povie prečo', out.blok);
      ok(/Oslovovanie/.test(out.prehlad) && /Pripomenúť sa/.test(out.prehlad) && /Ako to ide/.test(out.prehlad) && /§ 7 UWG/.test(out.prehlad),
        'Oslovovanie: dnes na rade, čísla a právne upozornenie', out.prehlad.slice(0, 300));
      ok(JSON.stringify(out.odoslane) === '["Schmidt Ausbau","Weber Bau"]', 'Odoslané: zoznam riadkov, najnovšie hore', JSON.stringify(out.odoslane));
      ok(out.odoslaneIkony, 'v riadku sú ikonky sledovania (otvoril, klikol)');
      ok(/Adresa je odhlásená/.test(out.odoslaneChyba) && /Neodišlo/.test(out.odoslaneChyba), 'e-mail, ktorý neodišiel, ukáže dôvod', out.odoslaneChyba.replace(/\s+/g, ' '));
      ok(out.odoslaneExport, 'zoznam odoslaných sa dá exportovať do CSV');
      ok(JSON.stringify(out.odoslaneOtvoril) === '["Weber Bau"]', 'filter „Otvoril" nechá len otvorené e-maily', JSON.stringify(out.odoslaneOtvoril));
      ok(/Filtrom nič nezodpovedá/.test(out.odoslaneOdpovedal), 'filter „Odpovedal" — nikto neodpísal, zoznam to povie', out.odoslaneOdpovedal.slice(0, 200));
      ok(JSON.stringify(out.odoslaneNeodislo) === '["Schmidt Ausbau"]', 'filter stavu „Neodišlo"', JSON.stringify(out.odoslaneNeodislo));
      ok(out.nastavenia, 'nastavenia oslovovania (sledovanie, denný limit)');
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }
    // ── Marketing: okno Osloviť — nemčina natvrdo, remeslo po nemecky, osobný návrh sám (083) ──
    // Majiteľ dostal pre Malerbetrieb v Ingolstadte anglický e-mail s textom
    // „additional people for maliarstvo, omietky, zatepľovanie": nemecká
    // šablóna bola vypnutá, podľa kľúča sa našla anglická, a {remeslo} bol
    // slovenský text z hľadania. Tu sa stráži, že sa to nezopakuje.
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);
      const out = await page.evaluate(async () => {
        const DATA = {
          partners: [], subcontracts: [],
          lead_searches: [{ id: 's1', kind: 'urls', status: 'done', params: { region: 'Bavorsko' }, seeds: [{ trade: 'Maler', keywords: ['Fassade', 'WDVS'] }] }],
          leads: [{ id: 'l1', name: 'Englhardt Malerei GmbH', city: 'Ingolstadt', email: 'info@englhardt.de', trade: 'maliarstvo, omietky, zatepľovanie',
            contact_person: 'Herr Thomas Englhardt', status: 'new', source: 'outscraper', seed_search_id: 's1' }],
          email_optout: [], outreach: [], outreach_events: [],
          mailboxes: [{ id: 'b1', name: 'Info', email: 'info@danubra.eu', display_name: 'Partner und Service', signature: 'Štefan Varga', active: true }],
          // Nemecká šablóna vypnutá, anglická zapnutá — presne stav, v ktorom sa predtým vybrala angličtina.
          message_templates: [
            { id: 't1', key: 'outreach_intro', title: 'Oslovenie — prvý e-mail (DE)', language: 'de', channel: 'outreach', active: false, subject: 'Alt DE', body: 'Alt DE {remeslo}' },
            { id: 't2', key: 'outreach_intro', title: 'Oslovenie — prvý e-mail (EN)', language: 'en', channel: 'outreach', active: true, subject: 'Additional skilled workers for {firma}?',
              body: '{oslovenie}\n\nadditional people for {remeslo} in {mesto}.\n\nKind regards' },
            { id: 't3', key: 'outreach_intro_2', title: 'Vlastná DE', language: 'de', channel: 'outreach', active: true, subject: 'Eigene {team}', body: '{oslovenie}\n\nEigene Vorlage für {remeslo} in {mesto}.\n\nMit freundlichen Grüßen' },
          ],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.', address: 'Podzámska 4A, Nové Zámky', vat_id: 'SK2122334455', company_id: '57553921' },
            marketing: { outreach: { daily_limit: 30 } } }],
        };
        const volania = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.update = async () => ({ data: null, error: null });
        DB.client = { auth: { getSession: async () => ({ data: { session: { access_token: 'jwt-7' } } }) } };
        const pravy = window.fetch;
        let pustit = null;
        const drz = new Promise(r => { pustit = r; });
        window.fetch = async (u, o) => {
          const url = String(u);
          const body = o && o.body ? JSON.parse(o.body) : null;
          volania.push({ url, body });
          if (url.includes('danubra-outreach-draft')) {
            await drz; // AI „píše" — dovtedy musí byť v poli šablóna
            return new Response(JSON.stringify({ subject: 'Maler für Ihre Baustellen in Ingolstadt', source: 'ai', template_key: 'outreach_intro',
              body: 'Sehr geehrter Herr Englhardt,\n\nIhr Malerbetrieb in Ingolstadt (AI).\n\nMit freundlichen Grüßen' }));
          }
          return new Response('{}');
        };
        Danubra.user = { id: 'test', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true }; Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
        try { localStorage.removeItem('danubra_outreach_auto_ai'); } catch (e) { /* nič */ }
        document.getElementById('login-screen').hidden = true; document.getElementById('app').hidden = false;
        Danubra.route = 'leads'; Lead.loaded = false; Outreach.loaded = false;
        await Danubra.renderRoute();
        const res = {};
        // Predchádzajúce okno s prepnutou angličtinou nesmie ovplyvniť ďalšie (tu bez AI, aby sa počítalo len druhé okno).
        Outreach.setAutoAi(false);
        await Outreach.compose('l1', 1);
        document.querySelector('#oc-form [name=lang]').value = 'en'; Outreach.useTemplate();
        res.enText = document.querySelector('#oc-form [name=body]').value;
        res.enOptions = [...document.querySelectorAll('#oc-form [name=template] option')].map(o => o.textContent);
        UI.closeModal();
        Outreach.setAutoAi(true);
        await Outreach.compose('l1', 1);
        const f = document.getElementById('oc-form');
        res.lang = f.querySelector('[name=lang]').value;
        res.options = [...f.querySelectorAll('[name=template] option')].map(o => `${o.value}|${o.textContent}`);
        res.predmet = f.querySelector('[name=subject]').value;
        res.text = f.querySelector('[name=body]').value;
        res.priloha = f.querySelector('[name=attach_presentation]').checked;
        res.autoChk = f.querySelector('[name=auto_ai]').checked;
        res.tlacidlo = document.getElementById('oc-ai').textContent;
        res.stav = document.getElementById('oc-src').textContent;
        // Volanie serveru príde po načítaní prihlásenia (pár mikroúloh) — šablóna je dovtedy v poli.
        await new Promise(r => setTimeout(r, 40));
        res.textPocasAI = f.querySelector('[name=body]').value;
        res.volaniaPred = volania.filter(v => v.url.includes('danubra-outreach-draft')).map(v => ({ lang: v.body.lang, priloha: v.body.attach_presentation }));
        pustit();
        for (let i = 0; i < 60 && !/AI\)/.test(document.querySelector('#oc-form [name=body]').value); i++) await new Promise(r => setTimeout(r, 25));
        res.aiText = f.querySelector('[name=body]').value;
        res.aiStav = document.getElementById('oc-src').textContent;
        res.nahlad = document.getElementById('oc-preview').textContent;
        // Zmena jazyka a šablóny návrh znova sama nespúšťa.
        f.querySelector('[name=lang]').value = 'en'; Outreach.useTemplate();
        res.enPoPrepnuti = f.querySelector('[name=body]').value;
        f.querySelector('[name=lang]').value = 'de'; Outreach.useTemplate();
        f.querySelector('[name=template]').value = 'outreach_intro_2'; Outreach.useTemplate();
        res.vlastna = f.querySelector('[name=body]').value;
        await new Promise(r => setTimeout(r, 60));
        res.volaniaSpolu = volania.filter(v => v.url.includes('danubra-outreach-draft')).length;
        // Príloha odškrtnutá → veta o prílohe zmizne (text zo šablóny).
        f.querySelector('[name=template]').value = 'outreach_intro'; Outreach.useTemplate();
        res.sPrilohou = /im Anhang/.test(f.querySelector('[name=body]').value);
        f.querySelector('[name=attach_presentation]').checked = false; Outreach.attachChanged();
        res.bezPrilohy = f.querySelector('[name=body]').value;
        // Vypnutie automatického návrhu sa pamätá a ďalšie okno ho nespustí.
        f.querySelector('[name=auto_ai]').checked = false; Outreach.setAutoAi(false);
        UI.closeModal();
        await Outreach.compose('l1', 1);
        await new Promise(r => setTimeout(r, 60));
        res.volaniaPoVypnuti = volania.filter(v => v.url.includes('danubra-outreach-draft')).length;
        res.autoChk2 = document.querySelector('#oc-form [name=auto_ai]').checked;
        UI.closeModal();
        try { localStorage.removeItem('danubra_outreach_auto_ai'); } catch (e) { /* nič */ }
        window.fetch = pravy;
        return res;
      });
      ok(/additional people for painting, plastering and ETICS works in Ingolstadt/.test(out.enText) && out.enOptions.join() === 'Oslovenie — prvý e-mail (EN)',
        'po prepnutí na angličtinu: anglická šablóna, remeslo po anglicky', out.enText);
      ok(out.lang === 'de', 'nové okno: jazyk je nemčina, aj keď v predchádzajúcom bola angličtina', out.lang);
      ok(JSON.stringify(out.options) === JSON.stringify(['outreach_intro_2|Vlastná DE']) && !out.options.some(o => /EN/.test(o)),
        'na výber sú len nemecké šablóny (vypnutá DE nie, anglická nie)', JSON.stringify(out.options));
      ok(out.predmet === 'Eigene Maler' && /Eigene Vorlage für Maler-, Putz- und WDVS-Arbeiten in Ingolstadt/.test(out.text) && /Sehr geehrter Herr Englhardt,/.test(out.text),
        'šablóna po nemecky: remeslo „Maler-, Putz- und WDVS-Arbeiten", nie „maliarstvo"', `${out.predmet} | ${out.text}`);
      ok(!/maliar|omiet|zatep|additional/i.test(out.text), 'v texte nie je slovenské ani anglické slovo');
      ok(out.priloha && out.autoChk && /Píšem osobný návrh/.test(out.tlacidlo) && /AI k nej píše osobný návrh/.test(out.stav),
        'hneď po otvorení AI píše osobný návrh — tlačidlo to hovorí a šablóna zostáva v poli', `${out.tlacidlo} | ${out.stav}`);
      ok(JSON.stringify(out.volaniaPred) === JSON.stringify([{ lang: 'de', priloha: true }]) && out.textPocasAI === out.text,
        'návrh sa pýta po nemecky, vie o prílohe a kým AI píše, v poli je šablóna', JSON.stringify(out.volaniaPred));
      ok(/Ihr Malerbetrieb in Ingolstadt \(AI\)/.test(out.aiText) && /Návrh napísala AI/.test(out.aiStav) && /Ihr Malerbetrieb in Ingolstadt \(AI\)/.test(out.nahlad),
        'návrh od AI sa vloží a je v náhľade', `${out.aiStav} | ${out.aiText}`);
      ok(/additional people for painting/.test(out.enPoPrepnuti) && /Eigene Vorlage/.test(out.vlastna) && out.volaniaSpolu === 1,
        'zmena jazyka a šablóny prepíše text zo šablóny, AI sa sama znova nespúšťa (1 volanie)', `${out.volaniaSpolu}`);
      ok(out.sPrilohou && !/Anhang/.test(out.bezPrilohy) && /Eigene Vorlage|Passt Ihnen/.test(out.bezPrilohy), 'odškrtnutá príloha: veta o prílohe zmizne', out.bezPrilohy);
      ok(out.volaniaPoVypnuti === 1 && out.autoChk2 === false, 'vypnutý automatický návrh sa pamätá — ďalšie okno AI nevolá');
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }
    // ── Marketing: priebeh hľadania, palec, navrhované hľadania (080) ──────
    {
      const page = await browser.newPage();
      const chyby = [];
      page.on('pageerror', e => chyby.push(e.message));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1100);
      const out = await page.evaluate(async () => {
        const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
        const RUN = { id: 'r1', kind: 'urls', status: 'running', source: 'outscraper', created_at: ago(3.2), started_at: ago(3.1), heartbeat_at: ago(0.05),
          params: { urls: ['https://huber.de', 'https://schmidt.de', 'https://weber.de'], region: 'Augsburg', count: 20 },
          seeds: [{ domain: 'huber.de' }, { domain: 'schmidt.de' }, { domain: 'weber.de' }],
          progress: 66, stage: 'impressum', stage_label: 'Overujem Impressum 12 z 40',
          log: [1, 2, 3, 4, 5, 6].map(i => ({ at: ago(1), text: `Udalosť ${i}` })) };
        const DATA = {
          partners: [{ id: 'p1', name: 'GU Ulm GmbH', city: 'Ulm', website: 'https://gu-ulm.de' }],
          leads: [
            { id: 'l1', name: 'Maier Innenausbau GmbH', city: 'Augsburg', website: 'https://maier.de', status: 'interested', source: 'outscraper', score: 90, categories: ['Trockenbauunternehmen'] },
            { id: 'l2', name: 'Baustoffe Lech KG', city: 'Augsburg', website: 'https://lech.de', status: 'new', source: 'outscraper', score: 40 },
            { id: 'l3', name: 'Keller Akustik GmbH', city: 'München', website: 'https://keller.de', status: 'new', source: 'outscraper', score: 80, relevance: 1 }],
          lead_searches: [RUN], subcontracts: [], outreach: [], outreach_events: [], email_optout: [], message_templates: [],
          settings: [{ id: 's1', supplier: { name: 'Partner und Service s. r. o.' } }],
        };
        const zapis = []; const volania = [];
        DB.list = async (t) => ({ data: (DATA[t] || []).map(x => ({ ...x })), error: null });
        DB.count = async () => 0;
        DB.update = async (t, id, patch) => { zapis.push({ t, id, patch }); return { data: null, error: null }; };
        DB.insert = async (t, row) => { zapis.push({ t, row }); return { data: { id: 'n' + zapis.length, ...row }, error: null }; };
        DB.client = { auth: { getSession: async () => ({ data: { session: { access_token: 'jwt-9' } } }) } };
        UI.confirm = async () => true;
        const pravy = window.fetch;
        window.fetch = async (u, o) => {
          const url = String(u); volania.push({ url, auth: o && o.headers && o.headers.Authorization, body: o && o.body });
          if (url.includes('danubra-leads-suggest')) return new Response(JSON.stringify({ source: 'ai', suggestions: [
            { title: 'Suchá výstavba okolo Ingolstadtu', region: 'Ingolstadt', note: 'Trockenbau', why: 'Ingolstadt ste ešte neprehľadali.',
              seeds: ['https://maier.de', 'https://gu-ulm.de', 'https://keller.de'] }] }));
          if (url.includes('danubra-email-status')) return new Response(JSON.stringify({ outscraper: true, outscraper_max: 200 }));
          return new Response('{}');
        };
        Danubra.user = { id: 'uid-7', email: 'test@firma.sk' };
        Danubra.me = { role: 'admin', active: true }; Danubra.members = [{ role: 'admin', active: true }];
        Danubra.cfgRow = DATA.settings[0];
        document.getElementById('login-screen').hidden = true; document.getElementById('app').hidden = false;
        try { localStorage.removeItem('danubra_dl_leads'); } catch (e) { /* nič */ }
        Danubra.route = 'leads'; Lead.loaded = false; Outreach.loaded = false;
        await Danubra.renderRoute();
        const res = {};
        const pas = () => document.querySelector('#view [data-lp]');
        const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
        res.pas = txt(pas());
        res.kroky = [...pas().querySelectorAll('.lp-steps li')].map(li => li.className.replace('is-', ''));
        res.sirka = pas().querySelector('[data-lp-el="bar"]').style.width;
        res.log = pas().querySelectorAll('.lp-log > div').length;
        // Server pokročí → pás sa posunie bez prekreslenia (plynulo).
        const bar = pas().querySelector('[data-lp-el="bar"]');
        Object.assign(DATA.lead_searches[0], { progress: 84, stage: 'score', stage_label: 'AI hodnotí podobnosť (dávka 1 z 2)', heartbeat_at: new Date().toISOString() });
        await new Promise(r => setTimeout(r, 2400));
        res.posun = [pas().querySelector('[data-lp-el="bar"]') === bar, bar.style.width, txt(pas().querySelector('[data-lp-el="pct"]')), txt(pas().querySelector('[data-lp-el="label"]'))];
        // Zastaviť (s potvrdením).
        pas().querySelector('[onclick^="Lead.cancelSearch"]').click();
        await new Promise(r => setTimeout(r, 50));
        res.zastavit = zapis.filter(z => z.t === 'lead_searches').map(z => [z.id, z.patch]);
        res.zastavujem = /Zastavujem/.test(txt(pas()));
        // Server skončí → súhrn a „Čo AI zistila".
        Object.assign(DATA.lead_searches[0], { status: 'cancelled', found: 40, added: 3, finished_at: new Date().toISOString(), progress: 86, stage: 'cancelled',
          stage_label: 'Zastavené – uložené 3 firmy', cancel_requested: true,
          stats: { dropped: { known: 5, closed: 2 }, insights: ['Najviac relevantných firiem bolo v kategórii Trockenbauunternehmen.', 'Vyradených bolo 7 firiem.'] } });
        await new Promise(r => setTimeout(r, 2600));
        res.koniec = txt(document.querySelector('#view .ls-note, #view .regimebox'));
        // Prerušené hľadanie (server sa neozval > 3 min).
        DATA.lead_searches = [{ ...RUN, id: 'r2', status: 'running', cancel_requested: false, finished_at: null, stats: null, progress: 66, stage: 'impressum', heartbeat_at: ago(5) }];
        Lead.loaded = false; await Danubra.renderRoute();
        res.prerusene = txt(pas());
        zapis.length = 0; volania.length = 0;
        await Lead.rerun('r2');
        res.znova = [zapis.filter(z => z.t === 'lead_searches').map(z => (z.patch ? z.patch.status : z.row.kind)), volania.filter(v => v.url.includes('from-urls')).length,
          !!document.querySelector('#ui-modal [data-lp]')];
        UI.closeModal();
        // Bez 080 (server priebeh nezapisuje): pás bez percent.
        DATA.lead_searches = [{ id: 'r3', kind: 'urls', status: 'running', created_at: ago(1), params: { urls: [] } }];
        Lead.loaded = false; await Danubra.renderRoute();
        res.bez080 = !!document.querySelector('#view .lp-bar.is-indet') && !document.querySelector('#view [data-lp-el="pct"]');
        DATA.lead_searches = [];
        Lead.loaded = false; await Danubra.renderRoute();

        // Palec hore / dole (s dôvodom), zrušenie, filter.
        zapis.length = 0;
        const riadok = (n) => [...document.querySelectorAll('#view .dl-row')].find(r => r.textContent.includes(n));
        riadok('Maier').querySelector('.lr-btn.is-up').click();
        await new Promise(r => setTimeout(r, 50));
        res.hore = [zapis.map(z => [z.id, z.patch.relevance, z.patch.relevance_by]), riadok('Maier').querySelector('.lr-btn.is-up').classList.contains('on')];
        riadok('Baustoffe').querySelector('.lr-btn.is-down').click();
        await new Promise(r => setTimeout(r, 50));
        res.dovody = [...document.querySelectorAll('#ui-ask .lr-reason span')].map(x => x.textContent);
        document.querySelector('#ui-ask input[name=lr-why][value="dodávateľ materiálu"]').click();
        document.querySelector('#ui-ask [data-ask="ok"]').click();
        await new Promise(r => setTimeout(r, 50));
        const dole = zapis.find(z => z.id === 'l2');
        res.dole = dole ? [dole.patch.relevance, dole.patch.relevance_note, !!dole.patch.relevance_at] : null;
        riadok('Keller').querySelector('.lr-btn.is-up').click();
        await new Promise(r => setTimeout(r, 50));
        const zrus = zapis.find(z => z.id === 'l3');
        res.zrusene = zrus ? [zrus.patch.relevance, zrus.patch.relevance_at] : null;
        await Danubra.renderRoute();
        DataList.set('leads', 'relevancia', 'down');
        res.filterDole = [...document.querySelectorAll('#dl-leads .dl-row .dl-title b')].map(b => b.textContent.trim());
        DataList.set('leads', 'relevancia', 'none');
        res.filterNie = [...document.querySelectorAll('#dl-leads .dl-row .dl-title b')].map(b => b.textContent.trim());
        DataList.reset('leads');
        Lead.detail('l2');
        res.karta = txt(document.getElementById('ui-modal'));
        res.kartaPalec = !!document.querySelector('#ui-modal .lr-th.is-big .lr-btn.is-down.on');
        UI.closeModal();

        // Navrhované hľadania, vzorové weby, našepkávanie.
        Lead._sug = null; Lead._findMode = 'urls';
        Lead.findForm();
        for (let i = 0; i < 40 && !document.querySelector('#find-sug-list .ls-card'); i++) await new Promise(r => setTimeout(r, 25));
        res.navrhy = [...document.querySelectorAll('#find-sug-list .ls-card b')].map(b => b.textContent);
        res.navrhAuth = (volania.find(v => v.url.includes('danubra-leads-suggest')) || {}).auth;
        document.querySelector('#find-sug-list .ls-card').click();
        const f = document.getElementById('find-urls');
        res.vyplnene = [f.querySelector('[name=urls]').value, f.querySelector('[name=u_region]').value, f.querySelector('[name=u_note]').value];
        res.nahlad = txt(document.getElementById('find-urls-out'));
        f.querySelector('[name=urls]').value = '';
        Lead.urlPreview();
        Lead.toggleSeedPicker();
        res.vzory = [...document.querySelectorAll('#find-seedpick label')].map(l => txt(l));
        const cb = [...document.querySelectorAll('#find-seedpick input')].find(i => i.value.includes('gu-ulm'));
        cb.click();
        res.pridane = f.querySelector('[name=urls]').value;
        cb.click();
        res.odobrate = f.querySelector('[name=urls]').value;
        res.oblasti = [f.querySelector('[name=u_region]').getAttribute('list'), [...document.querySelectorAll('#lr-regions option')].map(o => o.value)];
        res.kategorie = [...document.querySelectorAll('#find-cats .ls-chip')].map(b => b.textContent);
        f.querySelector('[name=u_note]').value = '';
        document.querySelector('#find-cats .ls-chip').click();
        res.poznamka = f.querySelector('[name=u_note]').value;
        UI.closeModal();
        window.fetch = pravy;
        return res;
      });
      ok(/Hľadanie beží/.test(out.pas) && /66 %/.test(out.pas) && /Overujem Impressum 12 z 40/.test(out.pas) && /beží 3 min/.test(out.pas) && /Zastaviť/.test(out.pas),
        'pás „Hľadanie beží": percentá, veta, ako dlho beží, Zastaviť', out.pas.slice(0, 300));
      ok(JSON.stringify(out.kroky) === JSON.stringify(['done', 'done', 'done', 'done', 'active', 'todo', 'todo', 'todo']), 'kroky: hotové, aktuálny, budúce', JSON.stringify(out.kroky));
      ok(out.sirka === '66%' && out.log === 4, 'pás má šírku podľa percent a posledné 4 riadky logu', `${out.sirka} ${out.log}`);
      ok(JSON.stringify(out.posun) === JSON.stringify([true, '84%', '84 %', 'AI hodnotí podobnosť (dávka 1 z 2)']),
        'po 2 s sa pás posunie (ten istý prvok — plynulý prechod) a veta sa zmení', JSON.stringify(out.posun));
      ok(JSON.stringify(out.zastavit) === '[["r1",{"cancel_requested":true}]]' && out.zastavujem, 'Zastaviť (po potvrdení) nastaví cancel_requested a pás ukáže „Zastavujem…"', JSON.stringify(out.zastavit));
      ok(/zastavili/.test(out.koniec) && /uložené 3 firmy/.test(out.koniec) && /Čo AI zistila/.test(out.koniec) && /Ukázať nájdené/.test(out.koniec),
        'po skončení súhrn, „Čo AI zistila" a Ukázať nájdené', out.koniec);
      ok(/zrejme prerušilo/.test(out.prerusene) && /Spustiť znova/.test(out.prerusene), 'server sa neozval 5 min → „Hľadanie sa zrejme prerušilo" a Spustiť znova', out.prerusene);
      ok(JSON.stringify(out.znova) === '[["error","urls"],1,true]', 'Spustiť znova: staré sa označí ako prerušené, založí sa nové, zavolá server a okno ukáže priebeh', JSON.stringify(out.znova));
      ok(out.bez080, 'bez priebehu zo servera (pred 080) je pás bez percent');
      ok(JSON.stringify(out.hore) === '[[["l1",1,"uid-7"]],true]', 'palec hore: uloží relevance 1 a kto', JSON.stringify(out.hore));
      ok(out.dovody.includes('príliš malá') && out.dovody.includes('iný odbor') && out.dovody.includes('dodávateľ materiálu'), 'palec dole ponúkne dôvody', out.dovody.join(', '));
      ok(JSON.stringify(out.dole) === '[-1,"dodávateľ materiálu",true]', 'palec dole s dôvodom', JSON.stringify(out.dole));
      ok(JSON.stringify(out.zrusene) === '[null,null]', 'druhý klik na ten istý palec hodnotenie zruší', JSON.stringify(out.zrusene));
      ok(JSON.stringify(out.filterDole) === '["Baustoffe Lech KG"]' && JSON.stringify(out.filterNie) === '["Keller Akustik GmbH"]',
        'filter Hodnotenie palcom: nerelevantné / nehodnotené', JSON.stringify([out.filterDole, out.filterNie]));
      ok(/Vhodná firma\?/.test(out.karta) && /Dôvod: dodávateľ materiálu/.test(out.karta) && out.kartaPalec, 'karta firmy: palec aj dôvod', out.karta.slice(0, 200));
      ok(JSON.stringify(out.navrhy) === '["Suchá výstavba okolo Ingolstadtu"]' && out.navrhAuth === 'Bearer jwt-9', 'okno hľadania: navrhované hľadania zo servera (s prihlásením)', JSON.stringify(out.navrhy));
      ok(JSON.stringify(out.vyplnene) === JSON.stringify(['https://maier.de\nhttps://gu-ulm.de\nhttps://keller.de', 'Ingolstadt', 'Trockenbau']) && /3 firmy/.test(out.nahlad),
        'klik na návrh vyplní weby, oblasť aj poznámku', JSON.stringify(out.vyplnene));
      ok(out.vzory.some(t => /GU Ulm GmbH/.test(t) && /odberateľ/.test(t)) && out.vzory.some(t => /Maier/.test(t) && /má záujem/.test(t)) && !out.vzory.some(t => /Lech/.test(t)),
        'vzorové weby: odberatelia a firmy so záujmom (bez palca dole)', out.vzory.join(' | '));
      ok(out.pridane === 'https://gu-ulm.de' && out.odobrate === '', 'zaškrtnutím sa web pridá do poľa, odškrtnutím vyberie');
      ok(out.oblasti[0] === 'lr-regions' && out.oblasti[1].includes('Augsburg') && out.oblasti[1].includes('Bayern'), 'našepkávanie oblasti: predošlé hľadania a spolkové krajiny', out.oblasti[1].slice(0, 6).join(', '));
      ok(out.kategorie[0] === 'Trockenbauunternehmen' && out.poznamka === 'Trockenbauunternehmen', 'kategórie s dobrými výsledkami — klik pridá do poznámky', JSON.stringify([out.kategorie, out.poznamka]));
      ok(chyby.length === 0, 'a nič pri tom nespadne', chyby.slice(0, 3).join('; '));
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${passed} prešlo, ${failed} padlo`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.log(`  ✗ test spadol: ${e.message}`);
  console.log('\n0 prešlo, 1 padlo');
  process.exit(1);
});
