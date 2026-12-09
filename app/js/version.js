// ============================================================================
// DANUBRA — „vyšla nová verzia"
// ============================================================================
// Appka je jedna stránka: kód sa načíta raz a potom sa v nej len prepína.
// Kto ju má otvorenú od rána (alebo pridanú na ploche telefónu), nové
// nasadenie neuvidí, kým stránku sám neobnoví — a nemá ako vedieť, že má.
//
// Pri nasadení vznikne `version.json` (scripts/stamp-version.js). Tu sa
// prečíta pri štarte a potom pri návrate na kartu, pri prepnutí obrazovky
// a raz za čas. Keď sa zmení, ukáže sa pruh s tlačidlom „Obnoviť".
//
// Stránka sa **neobnovuje sama** — človek môže mať rozpísaný formulár.
//
// Testy: node app/tests/nova-verzia.test.js
// ============================================================================
(function () {
  const Version = {
    url: './version.json',
    current: null,       // s čím táto karta beží
    latest: null,        // čo je nasadené
    lastCheck: 0,
    hiddenUntil: 0,      // „Neskôr" — do kedy pruh neukazovať
    EVERY_MS: 5 * 60 * 1000,
    LATER_MS: 30 * 60 * 1000,

    /** Značka nasadenej verzie, alebo null (lokálne, bez siete, chyba). */
    async read() {
      try {
        const r = await fetch(`${this.url}?t=${Date.now()}`, { cache: 'no-store' });
        if (!r || !r.ok) return null;
        const j = await r.json();
        return j && j.v ? String(j.v) : null;
      } catch { return null; }
    },

    /**
     * Pozrie, či medzitým nevyšla nová verzia.
     * @param {boolean} force  bez ohľadu na to, kedy sa pozeralo naposledy
     * @returns {Promise<boolean>}  true = beží stará verzia
     */
    async check(force, now = Date.now()) {
      if (!force && now - this.lastCheck < this.EVERY_MS) return this.stale();
      this.lastCheck = now;
      const v = await this.read();
      if (!v) return this.stale();
      if (!this.current) { this.current = v; return false; }
      this.latest = v;
      if (this.stale() && now >= this.hiddenUntil) this.show();
      return this.stale();
    },

    stale() { return !!(this.current && this.latest && this.latest !== this.current); },

    show() {
      if (typeof document === 'undefined' || document.getElementById('new-version')) return;
      const el = document.createElement('div');
      el.id = 'new-version'; el.className = 'new-version'; el.setAttribute('role', 'status');
      el.innerHTML = `<span><b>Vyšla nová verzia appky.</b> Obnovte stránku, aby ste videli zmeny.</span>
        <button class="btn btn-primary btn-sm" onclick="Version.reload()">Obnoviť</button>
        <button class="btn btn-ghost btn-sm" onclick="Version.later()">Neskôr</button>`;
      document.body.appendChild(el);
    },

    later(now = Date.now()) {
      this.hiddenUntil = now + this.LATER_MS;
      const el = typeof document !== 'undefined' && document.getElementById('new-version');
      if (el) el.remove();
    },

    reload() { location.reload(); },

    start() {
      // Mimo prehliadača (testy, ktoré appku skladajú bez okna) niet čo sledovať.
      if (this.started || typeof setInterval !== 'function' || typeof fetch !== 'function') return;
      this.started = true;
      this.check(true);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) this.check(); });
      window.addEventListener('hashchange', () => this.check());
      setInterval(() => { if (!document.hidden) this.check(); }, this.EVERY_MS);
    },
  };

  if (typeof window !== 'undefined') {
    window.Version = Version;
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => Version.start());
      else Version.start();
    }
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = Version;
})();
