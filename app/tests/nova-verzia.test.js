// ============================================================================
// DANUBRA — upozornenie na novú verziu (app/js/version.js)
// Spustenie:  node app/tests/nova-verzia.test.js
// ============================================================================
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

let passed = 0, failed = 0;
function ok(c, msg, extra) {
  if (c) { passed++; console.log(`  ✓ ${msg}`); }
  else { failed++; console.log(`  ✗ ${msg}${extra ? '\n    ' + extra : ''}`); }
}
const fresh = () => {
  delete require.cache[require.resolve('../js/version.js')];
  const V = require('../js/version.js');
  V.shown = 0; V.show = () => { V.shown++; };
  return V;
};
const MIN = 60 * 1000;

console.log('Nová verzia appky');

(async () => {
  // ── Prvé čítanie je verzia, s ktorou karta beží ───────────────────────────
  {
    const V = fresh(); let v = 'a1';
    V.read = async () => v;
    ok(await V.check(true, 0) === false && V.current === 'a1', 'pri štarte si appka zapamätá svoju verziu');
    ok(await V.check(true, 10 * MIN) === false && !V.shown, 'kým sa nič nenasadilo, nič neukazuje');

    v = 'b2';
    ok(await V.check(false, 11 * MIN) === false && !V.shown, 'nepýta sa servera častejšie než raz za päť minút');
    ok(await V.check(false, 16 * MIN) === true && V.shown === 1, 'po nasadení ukáže, že vyšla nová verzia');
    ok(V.current === 'a1' && V.latest === 'b2', 'a vie, s ktorou beží a ktorá je nasadená');

    V.later(16 * MIN);
    await V.check(true, 20 * MIN);
    ok(V.shown === 1, '„Neskôr" dá na pol hodinu pokoj');
    await V.check(true, 47 * MIN);
    ok(V.shown === 2, 'potom to pripomenie znova');
  }

  // ── Keď sa značka nedá prečítať, appka mlčí ──────────────────────────────
  {
    const V = fresh();
    V.read = async () => null;
    ok(await V.check(true, 0) === false && V.current === null && !V.shown,
      'bez značky (lokálne, bez siete) sa nič nedeje');
    let v = 'a1'; V.read = async () => v;
    await V.check(true, 1);
    V.read = async () => null;
    ok(await V.check(true, 10 * MIN) === false && !V.shown, 'výpadok siete nie je nová verzia');
  }

  // ── Čítanie: chyba ani zlá odpoveď appku nezhodí ─────────────────────────
  {
    const V = fresh();
    global.fetch = async () => ({ ok: false });
    ok(await V.read() === null, '404 = žiadna značka');
    global.fetch = async () => { throw new Error('offline'); };
    ok(await V.read() === null, 'bez siete = žiadna značka');
    global.fetch = async (u, o) => ({ ok: true, json: async () => ({ v: 'c3', cache: o.cache, url: u }) });
    ok(await V.read() === 'c3', 'inak vráti označenie verzie');
  }

  // ── Zapojenie ─────────────────────────────────────────────────────────────
  {
    const root = path.join(__dirname, '..', '..');
    const html = fs.readFileSync(path.join(root, 'app', 'index.html'), 'utf8');
    ok(html.includes('./js/version.js'), 'skript je v index.html');
    const toml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
    ok(/\[build\][\s\S]*command\s*=\s*"node scripts\/stamp-version\.js"/.test(toml), 'a nasadenie zapisuje značku verzie');

    // V repozitári je predvolená značka — lokálne spustená appka nesmie hľadať súbor, ktorý nie je.
    ok(fs.existsSync(path.join(root, 'app', 'version.json'))
      && JSON.parse(fs.readFileSync(path.join(root, 'app', 'version.json'), 'utf8')).v === 'dev', 'v repozitári je predvolená značka „dev"');

    // Skript zapíše značku commitu a nikdy nespadne.
    const file = path.join(root, 'app', 'version.json');
    const had = fs.existsSync(file) ? fs.readFileSync(file) : null;
    try {
      execFileSync('node', [path.join(root, 'scripts', 'stamp-version.js')], { env: { ...process.env, COMMIT_REF: 'abc123' }, stdio: 'pipe' });
      ok(JSON.parse(fs.readFileSync(file, 'utf8')).v === 'abc123', 'značka je označenie commitu');
    } finally {
      if (had) fs.writeFileSync(file, had); else if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  }

  console.log(`\n${passed} prešlo, ${failed} padlo\n`);
  process.exit(failed ? 1 : 0);
})();
