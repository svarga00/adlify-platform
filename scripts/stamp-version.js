// ============================================================================
// DANUBRA — značka verzie pri nasadení
// ============================================================================
// Netlify to spustí pred každým nasadením (netlify.toml → [build] command).
// V repozitári je `app/version.json` s hodnotou „dev" — aby appka spustená
// lokálne nehľadala súbor, ktorý nie je (404). Nasadenie ho prepíše.
// Zapíše `app/version.json` s označením commitu. Otvorená appka si ho občas
// prečíta a keď sa zmení, ponúkne „Obnoviť" (app/js/version.js) — inak by
// človek s otvorenou kartou videl starú verziu, kým si stránku sám neobnoví.
//
// Skript nesmie nasadenie nikdy zhodiť: keď sa zápis nepodarí, appka len
// nebude vedieť o novej verzii, čo je stav, v akom bola doteraz.
// ============================================================================
const fs = require('fs');
const path = require('path');

try {
  const v = process.env.COMMIT_REF || process.env.DEPLOY_ID || String(Date.now());
  const file = path.join(__dirname, '..', 'app', 'version.json');
  fs.writeFileSync(file, JSON.stringify({ v, at: new Date().toISOString() }) + '\n');
  console.log(`[verzia] app/version.json = ${v}`);
} catch (e) {
  console.log('[verzia] značku sa nepodarilo zapísať:', e && e.message);
}
