// ============================================================================
// DANUBRA — Hľadanie ubytovania pre stavbu (záložka v Ubytovaniach)
// ============================================================================
// Človek zadá adresu stavby, termín a počet ľudí. Server (danubra-lodging-
// hunt-background) prehľadá zdroje, prepočíta ceny na osobu a noc a dopočíta
// cestu na stavbu. Tu sú tri obrazovky:
//
//   Zoznam hľadaní   stavba, termín, počet osôb, stav, počet výsledkov
//   Nové hľadanie    formulár (dá sa predvyplniť zo zákazky)
//   Detail hľadania  priebeh po zdrojoch a tabuľka výsledkov
//
// Inzerát nikdy neznamená „voľné": stav voľné/obsadené vzniká až po odpovedi
// majiteľa (dopyty — ďalšia etapa). Adresa a kontakt ubytovania sú interné —
// táto obrazovka je len pre členov s právom na Ubytovania alebo Zákazky.
//
// Výpočty (cena, príznaky) sú v lib/lodging/normalize.js, zoznam zdrojov
// v lib/lodging/sources.js.
// ============================================================================
(function () {
  const NZ = () => window.DanubraLodgingNormalize;
  const SRC = () => window.DanubraLodgingSources;
  const ST = { queued: ['Čaká', 'gray'], running: ['Hľadá sa', 'blue'], done: ['Hotové', 'green'], failed: ['Nepodarilo sa', 'red'] };
  const STEP = { site: 'Hľadám stavbu na mape', sources: 'Prechádzam zdroje', normalize: 'Zjednocujem výsledky a ceny', routes: 'Počítam cestu na stavbu', images: 'Načítavam obrázky z webov ubytovaní', done: 'Hotovo' };
  const esc = (s) => UI.esc(s == null ? '' : s);
  const UNITS = [['person_night', 'za osobu a noc'], ['room_night', 'za izbu a noc'], ['unit_night', 'za byt / dom a noc'], ['person_week', 'za osobu a týždeň'],
    ['unit_week', 'za byt / dom a týždeň'], ['person_month', 'za osobu a mesiac'], ['unit_month', 'za byt / dom a mesiac']];

  const Hunt = {
    searches: [], counts: new Map(), free: new Map(), heads: new Map(), subs: [], results: [], inquiries: [],
    loaded: false, missing: false, openId: null, _timer: null,

    // ── Dáta ────────────────────────────────────────────────────────────────
    async load() {
      const [s, r, q, z, o] = await Promise.all([
        DB.list('accommodation_searches', { order: { column: 'created_at', ascending: false }, limit: 300 }),
        DB.list('accommodation_results', { select: 'id,search_id', limit: 10000 }),
        DB.list('accommodation_inquiries', { select: 'id,result_id,status', limit: 10000 }),
        DB.list('subcontracts', { select: 'id,title,status,site_address,site_city,site_postal_code,lat,lng,date_from,date_to', limit: 500 }),
        // Počet ľudí je pri dopyte, z ktorého zákazka vznikla.
        DB.list('opportunities', { select: 'subcontract_id,headcount', limit: 1000 }),
      ]);
      this.heads = new Map(((o && o.data) || []).filter(x => x.subcontract_id && Number(x.headcount) > 0).map(x => [x.subcontract_id, Number(x.headcount)]));
      // Kým nie je spustená migrácia 097, tabuľky nie sú — obrazovka to povie, nespadne.
      this.missing = !!(s && s.error);
      this.searches = (s && s.data) || [];
      this.subs = (z && z.data) || [];
      this.counts = new Map(); this.free = new Map();
      const bySearch = new Map();
      for (const x of (r && r.data) || []) { this.counts.set(x.search_id, (this.counts.get(x.search_id) || 0) + 1); bySearch.set(x.id, x.search_id); }
      for (const i of (q && q.data) || []) {
        if (i.status !== 'available') continue;
        const sid = bySearch.get(i.result_id);
        if (sid) this.free.set(sid, (this.free.get(sid) || 0) + 1);
      }
      this.loaded = true;
    },
    search(id) { return this.searches.find(s => s.id === id) || null; },
    subOf(id) { return this.subs.find(s => s.id === id) || null; },
    busy(s) { return s && (s.status === 'queued' || s.status === 'running'); },
    nights(s) { return NZ().nights(s.date_from, s.date_to); },
    term(s) { return `${UI.date(s.date_from)} – ${UI.date(s.date_to)}`; },

    async loadResults(id) {
      const [r, q] = await Promise.all([
        DB.list('accommodation_results', { filters: { search_id: id }, limit: 500 }),
        DB.list('accommodation_inquiries', { select: 'id,result_id,status,sent_at,replied_at', limit: 5000 }),
      ]);
      this.results = (r && r.data) || [];
      const ids = new Set(this.results.map(x => x.id));
      this.inquiries = ((q && q.data) || []).filter(i => ids.has(i.result_id));
      this.counts.set(id, this.results.length);
    },

    // ── Obrazovka ───────────────────────────────────────────────────────────
    /** @param {string} tabs  HTML prepínača Databáza / Hľadanie (dodá Acc.view) */
    async view(el, tabs = '') {
      Danubra.setActions(`<button class="btn btn-primary btn-sm" onclick="Hunt.form()">${Icon('search', 14)} Nové hľadanie</button>`);
      if (!this.loaded) { el.innerHTML = UI.loading(); await this.load(); }
      if (this.openId && !this.search(this.openId)) this.openId = null;
      if (this.openId) return this.detailView(el, tabs);
      const run = this.searches.filter(s => this.busy(s)).length;
      el.innerHTML = Danubra.header('Ubytovania', `${this.searches.length} ${Shell.plural(this.searches.length, 'hľadanie', 'hľadania', 'hľadaní')}${run ? ` · ${run} práve beží` : ''}`)
        + tabs
        + (this.missing ? `<div class="warnbox">${Icon('alert', 14)} Hľadanie ubytovania ešte nie je pripravené v databáze — treba spustiť migráciu 097.</div>` : '')
        + this.sourcesNote()
        + DataList.html(this.listConfig());
      this.watch();
    },

    /** Veta o zdrojoch: kde sa hľadá samo a ktoré portály si treba otvoriť ručne (ich podmienky automat zakazujú). */
    sourcesNote() {
      const all = SRC().SOURCES, off = all.filter(s => !s.active);
      if (!off.length) return '';
      const link = (s) => (s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.label)}</a>` : esc(s.label));
      return `<div class="notebox" style="margin:0 0 12px;">${Icon('info', 14)} Hľadá sa v: <b>${all.filter(s => s.active).map(s => esc(s.label)).join(', ')}</b> (bez cien).
        Ceny z portálov (${off.map(link).join(', ')}, Booking, Airbnb) uvidíte jedným klikom v detaile hľadania — appka ich sama čítať nesmie.${UI.tip('Podmienky všetkých štyroch portálov zakazujú crawlery a scrapery bez písomného súhlasu prevádzkovateľa. Bežné prezeranie v prehliadači zakázané nie je. Čo presne hovoria, je v docs/accommodation-sources.md.')}</div>`;
    },

    listConfig() {
      const rows = this.searches.map(s => ({ id: s.id, s, sub: this.subOf(s.subcontract_id), count: this.counts.get(s.id) || 0, free: this.free.get(s.id) || 0 }));
      return {
        id: 'hladania-ubytovania', storageKey: 'hladania-ubytovania', label: 'Hľadania ubytovania',
        noun: ['hľadanie', 'hľadania', 'hľadaní'],
        rows,
        rowClick: (r) => Hunt.open(r.id),
        rowClass: (r) => (r.s.status === 'failed' ? 'is-hot' : ''),
        rowLabel: (r) => `Hľadanie ubytovania ${r.s.site_address}`,
        rowActions: [{ ico: 'chevron', label: 'Otvoriť hľadanie', run: (r) => Hunt.open(r.id) }],
        columns: [
          { key: 'stavba', label: 'Stavba', width: 'minmax(180px, 2fr)', mobile: 'title',
            render: (r) => `<span class="dl-title"><b>${esc(r.s.site_address)}</b><small>${r.sub ? esc(r.sub.title) : 'bez zákazky'}</small></span>`,
            sortValue: (r) => r.s.site_address },
          { key: 'termin', label: 'Termín', width: 'minmax(150px, 1.1fr)', mobile: 'line',
            render: (r) => `<span class="dl-two"><b>${esc(this.term(r.s))}</b><small>${this.nights(r.s)} ${Shell.plural(this.nights(r.s), 'noc', 'noci', 'nocí')}</small></span>`,
            sortValue: (r) => r.s.date_from },
          { key: 'osoby', label: 'Osôb', width: '84px', mobileLabel: 'osôb',
            render: (r) => `<span class="dl-num">${UI.heads ? UI.heads(Math.min(r.s.persons, 6), 0, { max: 6 }) : ''} <b>${r.s.persons}</b></span>`, sortValue: (r) => r.s.persons },
          { key: 'vysledky', label: 'Výsledky', width: '96px', align: 'right', mobileLabel: 'výsledkov',
            render: (r) => (this.busy(r.s) ? '<span class="dl-note is-mute">hľadá sa…</span>' : `<b class="dl-num">${r.count}</b>`), sortValue: (r) => r.count },
          { key: 'volne', label: 'Potvrdené voľné', width: '128px', align: 'right', mobileLabel: 'potvrdené voľné',
            tip: 'Koľko majiteľov odpovedalo, že majú v termíne voľno. Inzerát sám o sebe voľné miesto neznamená.',
            render: (r) => (r.free ? `<b class="dl-num">${r.free}</b>` : '<span class="dl-note is-mute">—</span>'), sortValue: (r) => r.free },
          { key: 'stav', label: 'Stav', width: '128px', mobile: 'badge',
            render: (r) => UI.badge(ST[r.s.status][0], ST[r.s.status][1]), sortValue: (r) => Object.keys(ST).indexOf(r.s.status) },
          { key: 'kedy', label: 'Zadané', width: '110px', hideBelow: 1100, render: (r) => esc(UI.date(r.s.created_at)), sortValue: (r) => r.s.created_at },
        ],
        filters: [
          { key: 'q', type: 'search', placeholder: 'Hľadať stavbu alebo zákazku…', fields: ['s.site_address', (r) => (r.sub ? r.sub.title : '')] },
          { key: 'stav', type: 'multi', label: 'Stav', value: (r) => r.s.status, options: Object.entries(ST).map(([k, v]) => [k, v[0]]) },
        ],
        sort: { key: 'kedy', dir: -1 },
        empty: { ico: 'bed', title: 'Zatiaľ žiadne hľadanie', sub: 'Zadajte adresu stavby, termín a počet ľudí — nájdeme ubytovanie v okolí so vzdialenosťou a dojazdom.',
          cta: `<button class="btn btn-primary" onclick="Hunt.form()">${Icon('search', 14)} Nové hľadanie</button>` },
      };
    },

    open(id) { this.openId = id; this.results = []; this._resFor = null; Danubra.renderRoute(); },
    back() { this.openId = null; Danubra.renderRoute(); },

    // ── Nové hľadanie ───────────────────────────────────────────────────────
    /** @param {Object} pre  predvyplnenie (zo zákazky): { subcontract_id } */
    form(pre = {}) {
      if (this.missing) return UI.toast('Hľadanie ubytovania ešte nie je pripravené v databáze (migrácia 097)', 'err');
      const today = new Date().toISOString().slice(0, 10);
      const live = this.subs.filter(s => ['draft', 'negotiation', 'won', 'active'].includes(s.status));
      const src = SRC().SOURCES;
      UI.modal('Nové hľadanie ubytovania', `
        <form id="hunt-form" autocomplete="off" onsubmit="event.preventDefault();Hunt.create()">
          <div class="form-grid">
            <div class="fld-full">${UI.field('subcontract_id', 'Zákazka', { value: pre.subcontract_id || '', add: false, onchange: 'Hunt.fromSub(this.value)',
              options: [['', 'Bez zákazky'], ...live.map(s => [s.id, `${s.title}${s.site_city ? ` · ${s.site_city}` : ''}`])],
              tip: 'Nepovinné. Po výbere sa doplní adresa stavby, termín a počet ľudí zo zákazky — môžete ich upraviť.' })}</div>
            <div class="fld-full">${UI.field('site_address', 'Adresa stavby', { required: true, placeholder: 'napr. Gögginger Str. 10, 86159 Augsburg',
              tip: 'Stačí mesto, s ulicou a PSČ je vzdialenosť presnejšia. Adresa sa nájde na mape a od nej sa ráta dojazd.' })}</div>
            ${UI.field('date_from', 'Termín od', { type: 'date', required: true, value: today })}
            ${UI.field('date_to', 'Termín do', { type: 'date', required: true })}
            ${UI.field('persons', 'Počet osôb', { type: 'number', required: true, value: 4 })}
            ${UI.field('radius_km', 'Okruh hľadania (km)', { type: 'number', value: 25, tip: 'Vzdušnou čiarou od stavby. Najviac 50 km.' })}
            ${UI.field('max_price_pppn', 'Max. cena za osobu a noc (€)', { type: 'number', step: '0.01', placeholder: 'nepovinné',
              tip: 'Drahšie ponuky sa nevyradia, len označia „nad rozpočet".' })}
            ${UI.field('max_drive_min', 'Max. dojazd (minúty)', { type: 'number', placeholder: 'nepovinné', tip: 'Ponuky s dlhšou cestou autom sa nevyradia, len označia „dlhý dojazd".' })}
          </div>
          <div class="form-section">Požiadavky${UI.tip('Čo ubytovanie má mať. Ponuka, ktorá to výslovne nemá, sa označí; kde to inzerát neuvádza, treba sa spýtať majiteľa.')}</div>
          <div class="btn-row" style="flex-wrap:wrap;gap:4px 16px;">
            ${NZ().REQUIREMENTS.map(([k, l]) => UI.field(`req_${k}`, l, { type: 'checkbox', value: false })).join('')}
          </div>
          <div class="form-section">Zdroje${UI.tip('Kde sa hľadá. Portál sa dá zapnúť len vtedy, keď jeho podmienky automatické čítanie dovoľujú alebo keď na to dá prevádzkovateľ písomný súhlas.')}</div>
          <div class="btn-row" style="flex-wrap:wrap;gap:4px 16px;">
            ${src.filter(s => s.active).map(s => UI.field(`src_${s.id}`, s.label, { type: 'checkbox', value: true, tip: s.note })).join('')}
          </div>
          ${src.some(s => !s.active) ? `<p class="card-note">Bez automatického hľadania: ${src.filter(s => !s.active).map(s => esc(s.label)).join(', ')} — ich podmienky ho bez písomného súhlasu zakazujú.</p>` : ''}
          <div class="regimebox">Inzerát neznamená voľné miesto. Či je v termíne voľno, povie až majiteľ.</div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="UI.closeModal()">Zrušiť</button>
            <button type="submit" class="btn btn-primary" id="hunt-go">${Icon('search', 14)} Hľadať</button>
          </div>
        </form>`, { wide: true });
      if (pre.subcontract_id) this.fromSub(pre.subcontract_id);
    },

    /** Doplní formulár zo zákazky (adresa stavby, termín, počet ľudí). */
    fromSub(id) {
      const f = document.getElementById('hunt-form'), s = this.subOf(id);
      if (!f || !s) return;
      const set = (n, v) => { const el = f.querySelector(`[name=${n}]`); if (el && v != null && v !== '') el.value = v; };
      set('site_address', [s.site_address, [s.site_postal_code, s.site_city].filter(Boolean).join(' ')].filter(Boolean).join(', '));
      set('date_from', s.date_from ? String(s.date_from).slice(0, 10) : '');
      set('date_to', s.date_to ? String(s.date_to).slice(0, 10) : '');
      set('persons', this.heads.get(s.id) || '');
    },

    /** Formulár → riadok hľadania; chyby ako vety. */
    payload(d) {
      const errs = [];
      const int = (v) => (String(v == null ? '' : v).trim() === '' ? null : parseInt(v, 10));
      const row = {
        subcontract_id: d.subcontract_id || null, site_address: String(d.site_address || '').replace(/\s+/g, ' ').trim(),
        date_from: d.date_from || null, date_to: d.date_to || null, persons: int(d.persons), radius_km: int(d.radius_km) || 25,
        max_price_pppn: null, max_drive_min: int(d.max_drive_min),
        requirements: Object.fromEntries(NZ().REQUIREMENTS.filter(([k]) => d[`req_${k}`]).map(([k]) => [k, true])),
        sources: SRC().pick(SRC().SOURCES.filter(s => d[`src_${s.id}`]).map(s => s.id)), status: 'queued',
      };
      if (row.site_address.length < 3) errs.push('Napíšte adresu stavby.');
      if (!row.date_from || !row.date_to) errs.push('Zadajte termín od aj do.');
      else if (row.date_to <= row.date_from) errs.push('Termín „do" musí byť neskôr než „od".');
      if (!(row.persons >= 1 && row.persons <= 200)) errs.push('Počet osôb musí byť 1 až 200.');
      if (!(row.radius_km >= 1 && row.radius_km <= 50)) errs.push('Okruh hľadania je 1 až 50 km.');
      if (row.max_drive_min != null && !(row.max_drive_min >= 1 && row.max_drive_min <= 600)) errs.push('Max. dojazd je 1 až 600 minút.');
      // Suma ide do databázy ako text pre numeric — nikdy float.
      if (String(d.max_price_pppn || '').trim() !== '') {
        try { const c = Money.toCents(d.max_price_pppn); if (c > 0) row.max_price_pppn = Money.toNumeric(c); else errs.push('Max. cena musí byť kladná suma.'); }
        catch (e) { errs.push('Max. cena nie je platná suma.'); }
      }
      // Ak je stavba zo zákazky a adresu nikto neprepísal, súradnice už máme.
      const s = this.subOf(row.subcontract_id);
      if (s && s.lat != null && s.lng != null && row.site_address.includes(String(s.site_city || '\u0000'))) { row.site_lat = Number(s.lat); row.site_lng = Number(s.lng); }
      return { row, errs };
    },

    async create() {
      const f = document.getElementById('hunt-form');
      if (!f) return;
      const { row, errs } = this.payload(UI.formData(f));
      if (errs.length) return UI.toast(errs[0], 'err');
      const go = document.getElementById('hunt-go');
      if (go) { go.disabled = true; go.textContent = 'Zakladám…'; }
      const { data, error } = await DB.insert('accommodation_searches', row);
      if (error || !data) {
        if (go && document.body.contains(go)) { go.disabled = false; go.innerHTML = `${Icon('search', 14)} Hľadať`; }
        return UI.toast(`Hľadanie sa nepodarilo založiť: ${(error && error.message) || 'neznáma chyba'}`, 'err');
      }
      this.searches.unshift(data);
      this.start(data.id);
      UI.closeModal();
      UI.toast('Hľadám — potrvá to zvyčajne do dvoch minút', 'ok');
      this.open(data.id);
    },

    /** Spustí beh na serveri (funkcia na pozadí odpovie hneď, pracuje ďalej sama). */
    start(id) {
      fetch('/.netlify/functions/danubra-lodging-hunt-background', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ search_id: id }) }).catch(() => {});
    },

    /** Zopakuje hľadanie s tými istými údajmi (po chybe alebo po čase). Staré ostáva v zozname. */
    async again(id) {
      const s = this.search(id);
      if (!s) return;
      const { data, error } = await DB.insert('accommodation_searches', { subcontract_id: s.subcontract_id, site_address: s.site_address, date_from: s.date_from,
        date_to: s.date_to, persons: s.persons, radius_km: s.radius_km, max_price_pppn: s.max_price_pppn, max_drive_min: s.max_drive_min,
        requirements: s.requirements || {}, sources: SRC().pick(s.sources), status: 'queued' });
      if (error || !data) return UI.toast(`Nepodarilo sa: ${(error && error.message) || 'neznáma chyba'}`, 'err');
      this.searches.unshift(data);
      this.start(data.id);
      this.open(data.id);
    },

    // ── Priebeh ─────────────────────────────────────────────────────────────
    /** Kým niečo beží, pozerá sa na to každé 4 sekundy. */
    watch() {
      clearTimeout(this._timer);
      if (!this.searches.some(s => this.busy(s))) return;
      this._timer = setTimeout(() => this.poll(), 4000);
    },
    async poll() {
      if (Danubra.route !== 'accommodations' || !window.Acc || Acc.tab !== 'hunt') return;
      const ids = this.searches.filter(s => this.busy(s)).map(s => s.id);
      if (!ids.length) return;
      let changed = false;
      for (const id of ids.slice(0, 5)) {
        const { data } = await DB.list('accommodation_searches', { filters: { id }, limit: 1 });
        const fresh = (data || [])[0];
        const at = this.searches.findIndex(s => s.id === id);
        if (!fresh || at < 0) continue;
        if (JSON.stringify(fresh.progress) !== JSON.stringify(this.searches[at].progress) || fresh.status !== this.searches[at].status) changed = true;
        this.searches[at] = fresh;
        // Beh, ktorý sa 10 minút nepohol (funkcia spadla), sa neukazuje ako „hľadá sa" donekonečna.
        if (this.busy(fresh) && Date.now() - Date.parse(fresh.started_at || fresh.created_at) > 10 * 60000) { fresh.status = 'failed'; fresh.error = 'Hľadanie neodpovedá. Skúste ho spustiť znova.'; changed = true; }
        if (!this.busy(fresh) && this.openId === id) this._resFor = null;
      }
      // Okno s formulárom alebo detailom výsledku sa prekreslením nezavrie.
      if (changed && !document.querySelector('.modal-backdrop')) Danubra.renderRoute();
      else this.watch();
    },

    /**
     * Portály s cenami: odkaz s vyplneným mestom, termínom a počtom osôb.
     * Portál sa otvorí v okne vedľa appky — vložiť ho priamo do appky jeho
     * prevádzkovateľ nedovoľuje (prehliadač by ukázal prázdny rám).
     */
    portalsHtml(s) {
      const links = SRC().portalLinks(s);
      if (!links.length) return '';
      return `<div class="card card-pad hunt-portals">
        <div class="hunt-portals-h"><b>Ceny na portáloch</b><span>Otvorí sa v okne vedľa appky${UI.tip('Portály nedovoľujú, aby ich appka čítala sama ani aby sa zobrazili vo vnútri inej stránky. Preto sa otvoria Vám — v jednom okne vedľa appky, s vyplneným hľadaním. Ďalší klik to isté okno len prepne na iný portál.')}</span></div>
        <div class="hunt-portals-b">${links.map(l => `<a class="btn btn-outline btn-sm" href="${esc(l.url)}" target="danubra-portal" rel="noopener"
          title="Vyplní sa: ${esc(l.fills)}" onclick="return Hunt.openPortal(event, this.href)">${Icon('external', 13)} ${esc(l.label)}</a>`).join('')}</div>
      </div>`;
    },
    /** Otvorí portál v jednom okne na pravej polovici obrazovky; na mobile v novej karte. */
    openPortal(ev, url) {
      if (window.innerWidth < 900 || !window.screen) return true;       // mobil: bežný odkaz
      const sw = screen.availWidth || 1440, sh = screen.availHeight || 900;
      const w = Math.max(520, Math.min(1000, Math.round(sw / 2))), h = sh;
      const left = (screen.availLeft || 0) + sw - w, top = screen.availTop || 0;
      const win = window.open(url, 'danubra-portal', `popup=yes,width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`);
      if (!win) return true;                                             // prehliadač okno zablokoval — otvorí sa ako odkaz
      try { win.focus(); } catch (e) { /* nevadí */ }
      if (ev) ev.preventDefault();
      return false;
    },

    progressHtml(s) {
      const p = s.progress || {}, err = s.source_errors || {};
      const ids = SRC().pick(s.sources);
      const chip = (id) => {
        const x = p[id] || {};
        const st = err[id] ? ['chyba', 'red'] : x.state === 'done' ? [`${x.count || 0} nájdených`, 'green'] : x.state === 'cached' ? [`${x.count || 0} z pamäte`, 'green']
          : x.state === 'running' ? ['hľadá sa…', 'blue'] : this.busy(s) ? ['čaká', 'gray'] : ['—', 'gray'];
        return `<span class="hunt-src"><b>${esc(SRC().label(id))}</b> ${UI.badge(st[0], st[1])}</span>`;
      };
      const errs = Object.entries(err).map(([k, v]) => `<div>${Icon('alert', 13)} <b>${esc(k === 'routing' ? 'Trasy' : SRC().label(k))}:</b> ${esc(v)}</div>`).join('');
      return `<div class="card card-pad hunt-prog">
        <div class="hunt-prog-row">${ids.map(chip).join('')}${this.busy(s) ? `<span class="hunt-step">${Icon('clock', 13)} ${esc(STEP[p.step] || 'Čaká na spustenie')}…</span>` : ''}</div>
        ${errs ? `<div class="warnbox" style="margin:10px 0 0;">${errs}</div>` : ''}
        ${s.status === 'failed' ? `<div class="warnbox" style="margin:10px 0 0;">${Icon('alert', 14)} ${esc(s.error || 'Hľadanie sa nepodarilo.')}
          <button class="btn btn-outline btn-sm" style="margin-left:8px;" onclick="Hunt.again('${s.id}')">${Icon('repeat', 14)} Spustiť znova</button></div>` : ''}
      </div>`;
    },

    // ── Detail hľadania ─────────────────────────────────────────────────────
    async detailView(el, tabs) {
      const s = this.search(this.openId);
      if (this._resFor !== s.id && !this.busy(s)) { el.innerHTML = UI.loading(); await this.loadResults(s.id); this._resFor = s.id; }
      const sub = this.subOf(s.subcontract_id);
      const n = this.nights(s);
      const req = Object.keys(s.requirements || {}).filter(k => s.requirements[k]).map(k => (NZ().REQUIREMENTS.find(r => r[0] === k) || [k, k])[1]);
      const fact = (k, v) => `<div class="hunt-fact"><span>${esc(k)}</span><b>${v}</b></div>`;
      Danubra.setActions(`<button class="btn btn-outline btn-sm" onclick="Hunt.again('${s.id}')">${Icon('repeat', 14)} Hľadať znova</button>
        <button class="btn btn-outline btn-sm" onclick="Hunt.addForm('${s.id}')">${Icon('plus', 14)} Pridať ponuku ručne</button>
        <button class="btn btn-primary btn-sm" onclick="Hunt.form()">${Icon('search', 14)} Nové hľadanie</button>`);
      el.innerHTML = Danubra.header('Ubytovania', `Hľadanie ubytovania · ${esc(s.site_address)}`)
        + tabs
        + `<div class="hunt-top"><button class="btn btn-ghost btn-sm" onclick="Hunt.back()">${Icon('back', 14)} Všetky hľadania</button> ${UI.badge(ST[s.status][0], ST[s.status][1])}</div>
        <div class="card card-pad hunt-facts">
          ${fact('Stavba', `${esc(s.site_label || s.site_address)}`)}
          ${fact('Termín', `${esc(this.term(s))} · ${n} ${Shell.plural(n, 'noc', 'noci', 'nocí')}`)}
          ${fact('Osôb', `${UI.heads ? UI.heads(Math.min(s.persons, 8), 0, { max: 8 }) : ''} ${s.persons}`)}
          ${fact('Okruh', `${s.radius_km} km`)}
          ${s.max_price_pppn != null ? fact('Max. cena', `${UI.money(s.max_price_pppn)} / os. / noc`) : ''}
          ${s.max_drive_min != null ? fact('Max. dojazd', `${s.max_drive_min} min`) : ''}
          ${req.length ? fact('Požiadavky', esc(req.join(', '))) : ''}
          ${sub ? fact('Zákazka', Danubra.link('subcontract', sub.id, sub.title, { inline: true })) : ''}
        </div>`
        + this.portalsHtml(s)
        + this.progressHtml(s)
        + (this.busy(s) ? `<div class="empty is-loading" style="padding:32px 0;">${Icon('search', 22)}<div>Hľadám ubytovanie v okolí stavby…</div></div>`
          : s.status === 'done' ? DataList.html(this.resultsConfig(s)) + this.creditHtml() : '');
      this.watch();
    },

    creditHtml() {
      return `<p class="card-note" style="margin-top:10px;">Inzerát neznamená voľné miesto — to povie až majiteľ. Údaje z mapy: © prispievatelia
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>. Adresy a kontakty ubytovaní sú interné, neposielajte ich pracovníkom ani odberateľovi.</p>`;
    },

    /** Adresa obrázka, len https (zobrazuje sa z pôvodného webu, nekopíruje sa). */
    imgOf(r) { return /^https:\/\/\S+$/i.test(String((r && r.image_url) || '')) ? r.image_url : ''; },
    /** Malý náhľad do riadku; bez obrázka ikona postele. */
    thumb(r) {
      const img = this.imgOf(r);
      return `<span class="hunt-thumb${img ? '' : ' is-empty'}">${img
        ? `<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('is-empty');this.replaceWith(Object.assign(document.createElement('span'),{className:'hunt-thumb-x'}))">`
        : ''}${Icon('bed', 18)}</span>`;
    },

    inquiryOf(resultId) {
      const list = this.inquiries.filter(i => i.result_id === resultId);
      return list.find(i => i.status === 'available') || list.find(i => i.status === 'unavailable') || list[list.length - 1] || null;
    },
    inquiryBadge(r) {
      const i = this.inquiryOf(r.id);
      const M = { draft: ['Rozpísaný', 'gray'], sent: ['Odoslaný', 'blue'], available: ['Voľné', 'green'], unavailable: ['Obsadené', 'red'], no_reply: ['Bez odpovede', 'amber'] };
      return i ? UI.badge(M[i.status][0], M[i.status][1]) : '<span class="dl-note is-mute">neoslovené</span>';
    },
    flagsHtml(r) {
      return (r.flags || []).filter(f => NZ().FLAGS[f]).map(f => `<span class="hunt-flag hunt-flag-${NZ().FLAGS[f][1]}" title="${esc(NZ().FLAGS[f][2])}">${esc(NZ().FLAGS[f][0])}</span>`).join('');
    },
    linksHtml(r) {
      return (r.source_links || []).filter(l => l && /^https?:\/\//i.test(l.url)).map(l =>
        `<a class="link-chip" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">${Icon('external', 12)}<span>${esc(SRC().label(l.source))}</span></a>`).join(' ');
    },

    resultsConfig(s) {
      const num = (v) => (v == null ? null : Number(v));
      return {
        id: 'vysledky-ubytovania', storageKey: 'vysledky-ubytovania', label: 'Nájdené ubytovania',
        noun: ['ubytovanie', 'ubytovania', 'ubytovaní'],
        rows: this.results,
        rowClick: (r) => Hunt.result(r.id),
        rowLabel: (r) => `Ubytovanie ${r.title}`,
        rowActions: [{ ico: 'chevron', label: 'Otvoriť ubytovanie', run: (r) => Hunt.result(r.id) }],
        columns: [
          { key: 'nazov', label: 'Ubytovanie', width: 'minmax(190px, 2fr)', mobile: 'title',
            render: (r) => `<span class="hunt-row">${this.thumb(r)}<span class="dl-title"><b>${esc(r.title)}</b><small>${
              r.added_manually ? '<span class="hunt-flag hunt-flag-blue" title="Ponuku zapísal človek ručne, nenašlo ju automatické hľadanie.">pridané ručne</span>' : ''}${
              this.flagsHtml(r) || (r.added_manually ? '' : esc(r.address || ''))}</small></span></span>`, sortValue: (r) => r.title },
          { key: 'mesto', label: 'Mesto', width: 'minmax(100px, 1fr)', render: (r) => esc([r.postal_code, r.city].filter(Boolean).join(' ')), sortValue: (r) => r.city },
          { key: 'cena', label: 'Cena / os. / noc', width: '128px', align: 'right', mobileLabel: 'os./noc',
            tip: 'Vždy v eurách za jednu osobu a jednu noc. „prepočítané" = inzerát uvádzal cenu za izbu, byt, týždeň alebo mesiac.',
            render: (r) => (r.price_pppn == null ? '<span class="dl-note is-mute">na dopyt</span>'
              : `<span class="dl-two"><b class="dl-num">${UI.money(r.price_pppn)}</b>${r.price_is_derived ? '<small>prepočítané</small>' : ''}</span>`),
            sortValue: (r) => num(r.price_pppn), csv: (r) => r.price_pppn },
          { key: 'spolu', label: 'Odhad spolu', width: '116px', align: 'right', hideBelow: 1000,
            tip: 'Cena za osobu × počet osôb × počet nocí. Pri čiastočnej kapacite len za tých, čo sa zmestia.',
            render: (r) => (r.price_total == null ? '' : `<span class="dl-num">${UI.money(r.price_total)}</span>`), sortValue: (r) => num(r.price_total), csv: (r) => r.price_total },
          { key: 'kapacita', label: 'Lôžok', width: '76px', align: 'right', mobileLabel: 'lôžok',
            render: (r) => (r.capacity == null ? '<span class="dl-note is-mute">?</span>' : `<b class="dl-num${r.capacity < s.persons ? ' is-short' : ''}">${r.capacity}</b>`), sortValue: (r) => r.capacity },
          { key: 'km', label: 'km', width: '70px', align: 'right', mobileLabel: 'km',
            render: (r) => (r.distance_km == null ? `<span class="dl-note is-mute" title="${esc(NZ().routeWhy(r))}">—</span>` : `<span class="dl-num">${esc(String(r.distance_km).replace('.', ','))}</span>`),
            sortValue: (r) => num(r.distance_km) },
          { key: 'min', label: 'Dojazd', width: '92px', align: 'right', mobileLabel: 'min autom',
            render: (r) => (r.drive_min == null ? `<span class="dl-note is-mute">${esc(NZ().routeWhy(r) || '—')}</span>` : `<b class="dl-num">${r.drive_min} min</b>`), sortValue: (r) => r.drive_min },
          { key: 'zdroje', label: 'Zdroje', width: 'minmax(120px, 1fr)', hideBelow: 900, render: (r) => this.linksHtml(r),
            csv: (r) => (r.source_links || []).map(l => l.url).join(' ') },
          { key: 'dopyt', label: 'Dopyt', width: '118px', mobile: 'badge', render: (r) => this.inquiryBadge(r),
            tip: 'Či sme sa majiteľa pýtali na voľný termín a čo odpovedal.' },
        ],
        filters: [
          { key: 'q', type: 'search', placeholder: 'Hľadať názov, mesto…', fields: ['title', 'city', 'postal_code', 'address'] },
          { key: 'ok', type: 'toggle', label: 'Bez výhrad', test: (r) => !(r.flags || []).some(f => ['partial_capacity', 'min_stay', 'over_budget', 'too_far', 'missing_requirements'].includes(f)),
            hint: 'Skryje ponuky s čiastočnou kapacitou, dlhším min. pobytom, nad rozpočet, s dlhým dojazdom alebo bez požadovaného vybavenia.' },
          { key: 'cena', type: 'toggle', label: 'S cenou', test: (r) => r.price_pppn != null },
          { key: 'foto', type: 'toggle', label: 'S obrázkom', test: (r) => !!this.imgOf(r) },
        ],
        sort: { key: 'min', dir: 1 },
        empty: Object.keys(s.source_errors || {}).some(k => k !== 'routing')
          ? { ico: 'alert', title: 'Zdroj neodpovedal', sub: 'Hľadanie dobehlo, ale zdroj ubytovaní nevrátil nič — chyba je napísaná vyššie. Zvyčajne pomôže skúsiť to o pár minút znova.',
            cta: `<button class="btn btn-primary" onclick="Hunt.again('${s.id}')">${Icon('repeat', 14)} Hľadať znova</button>` }
          : { ico: 'bed', title: 'Nič sa nenašlo', sub: 'V zadanom okruhu nie je žiadne ubytovanie. Skúste väčší okruh.',
            cta: `<button class="btn btn-outline" onclick="Hunt.form({ subcontract_id: '${s.subcontract_id || ''}' })">${Icon('search', 14)} Nové hľadanie</button>` },
        export: { name: ['ubytovanie', 'hladanie'] },
      };
    },

    // ── Ručné pridanie ponuky ───────────────────────────────────────────────
    // Portály (monteurzimmer.de, pension.de, mein-monteurzimmer.de,
    // kleinanzeigen.de) automatické čítanie zakazujú. Človek si ich otvorí
    // v prehliadači sám a ponuku, ktorú chce, zapíše sem — appka dopočíta
    // cenu na osobu a noc a cestu na stavbu.
    addForm(searchId) {
      const s = this.search(searchId);
      if (!s) return;
      const portals = SRC().SOURCES.filter(x => x.forbidden && x.url);
      UI.modal('Pridať ponuku ručne', `
        <form id="hunt-add" autocomplete="off" onsubmit="event.preventDefault();Hunt.saveManual('${s.id}')">
          <div class="notebox" style="margin:0 0 12px;">Otvorte si portál v novom okne, nájdite ponuku a prepíšte sem to podstatné:
            ${portals.map(x => `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.label)}</a>`).join(' · ')}</div>
          <div class="form-grid">
            <div class="fld-full">${UI.field('url', 'Odkaz na inzerát', { type: 'url', placeholder: 'https://…', tip: 'Adresa stránky s ponukou. V tabuľke bude ako odkaz na originál.' })}</div>
            <div class="fld-full">${UI.field('title', 'Názov ubytovania', { required: true })}</div>
            <div class="fld-full">${UI.field('address', 'Ulica a číslo', { placeholder: 'napr. Hauptstraße 12', tip: 'S adresou sa dopočíta vzdialenosť a dojazd na stavbu. Stačí aj len PSČ a mesto.' })}</div>
            ${UI.field('postal_code', 'PSČ', {})}
            ${UI.field('city', 'Mesto', {})}
            ${UI.field('price', 'Cena (€)', { placeholder: 'napr. 18,50', tip: 'Tak, ako je v inzeráte. Bez ceny ostane „na dopyt".' })}
            ${UI.field('price_unit', 'Cena je', { value: 'person_night', add: false, options: UNITS, tip: 'Cena za izbu, byt, týždeň alebo mesiac sa prepočíta na osobu a noc a označí „prepočítané".' })}
            ${UI.field('capacity', 'Lôžok', { type: 'number' })}
            ${UI.field('min_stay_nights', 'Min. pobyt (nocí)', { type: 'number' })}
            ${UI.field('contact_name', 'Kontakt — meno', {})}
            ${UI.field('phone', 'Telefón', {})}
            ${UI.field('mobile', 'Mobil', {})}
            ${UI.field('email', 'E-mail', { type: 'email' })}
            <div class="fld-full">${UI.field('image_url', 'Adresa obrázka', { type: 'url', placeholder: 'https://… (nepovinné)',
              tip: 'Na stránke inzerátu kliknite na fotku pravým tlačidlom → „Kopírovať adresu obrázka". Obrázok sa neukladá, len sa zobrazí z pôvodnej adresy.' })}</div>
          </div>
          <div class="btn-row" style="flex-wrap:wrap;gap:4px 16px;">
            ${UI.field('has_whatsapp', 'Má WhatsApp', { type: 'checkbox', value: false })}
            ${NZ().REQUIREMENTS.map(([k, l]) => UI.field(`am_${k}`, l, { type: 'checkbox', value: false })).join('')}
          </div>
          <p class="card-note">Zaškrtnite len to, čo inzerát naozaj uvádza. Voľný termín potvrdí až majiteľ.</p>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="UI.closeModal()">Zrušiť</button>
            <button type="submit" class="btn btn-primary" id="hunt-add-go">${Icon('check', 14)} Pridať</button>
          </div>
        </form>`, { wide: true });
    },

    /** Formulár ručnej ponuky → RawListing (ako z konektora); chyby ako vety. */
    manualListing(d) {
      const t = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
      const errs = [];
      const url = t(d.url), img = t(d.image_url);
      if (t(d.title).length < 2) errs.push('Napíšte názov ubytovania.');
      if (url && !/^https?:\/\/\S+\.\S+/i.test(url)) errs.push('Odkaz na inzerát má začínať https://');
      if (img && !/^https:\/\/\S+\.\S+/i.test(img)) errs.push('Adresa obrázka má začínať https://');
      let price = null;
      if (t(d.price)) {
        try { const c = Money.toCents(d.price); if (c > 0) price = Money.toNumeric(c); else errs.push('Cena musí byť kladná suma.'); }
        catch (e) { errs.push('Cena nie je platná suma.'); }
      }
      const unit = UNITS.find(u => u[0] === d.price_unit) || UNITS[0];
      const int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
      return { errs, listing: {
        source: url ? SRC().sourceOfUrl(url) : 'web', url: url || null, title: t(d.title), address: t(d.address) || null, postal_code: t(d.postal_code) || null,
        city: t(d.city) || null, price, price_unit: price ? unit[0] : null, price_raw: price ? `${String(price).replace('.', ',')} € ${unit[1]}` : null,
        capacity: int(d.capacity), min_stay_nights: int(d.min_stay_nights),
        amenities: Object.fromEntries(NZ().REQUIREMENTS.filter(([k]) => d[`am_${k}`]).map(([k]) => [k, true])),
        contact_name: t(d.contact_name) || null, phone: t(d.phone) || null, mobile: t(d.mobile) || null, email: t(d.email) || null,
        has_whatsapp: !!d.has_whatsapp, image_url: img || null } };
    },

    async saveManual(searchId) {
      const f = document.getElementById('hunt-add'), s = this.search(searchId);
      if (!f || !s) return;
      const { listing, errs } = this.manualListing(UI.formData(f));
      if (errs.length) return UI.toast(errs[0], 'err');
      const go = document.getElementById('hunt-add-go');
      if (go) { go.disabled = true; go.textContent = 'Počítam cestu na stavbu…'; }
      let row = NZ().toResult(listing, s);
      // Cesta na stavbu: existujúca funkcia (adresa → mapa → trasa autom).
      const from = [listing.address, [listing.postal_code, listing.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      let route = null;
      if (from) {
        try {
          const res = await fetch('/.netlify/functions/danubra-route', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from, to: s.site_address, toPlace: s.site_lat != null && s.site_lng != null ? { lat: s.site_lat, lng: s.site_lng, label: s.site_label || s.site_address } : null }) });
          const j = await res.json();
          if (j && j.from && Number.isFinite(Number(j.from.lat))) { row.lat = Number(j.from.lat); row.lng = Number(j.from.lng); }
          if (j && Number.isFinite(Number(j.km)) && Number.isFinite(Number(j.minutes))) route = { km: Number(j.km), minutes: Number(j.minutes) };
        } catch (e) { route = null; }
      }
      row = NZ().withRoute(row, route, s);
      const { data, error } = await DB.insert('accommodation_results', { ...row, search_id: s.id, added_manually: true });
      if (error || !data) {
        if (go && document.body.contains(go)) { go.disabled = false; go.innerHTML = `${Icon('check', 14)} Pridať`; }
        return UI.toast(`Ponuku sa nepodarilo uložiť: ${(error && error.message) || 'neznáma chyba'}`, 'err');
      }
      this.results.push(data);
      this.counts.set(s.id, this.results.length);
      UI.closeModal();
      UI.toast(route ? `Pridané — ${String(row.distance_km).replace('.', ',')} km, ${row.drive_min} min na stavbu` : 'Pridané — vzdialenosť sa nepodarilo dopočítať', 'ok');
      Danubra.renderRoute();
    },

    /** Panel jedného výsledku: kontakt, adresa, odkazy, prečo je označený. */
    result(id) {
      const r = this.results.find(x => x.id === id);
      if (!r) return;
      const s = this.search(r.search_id) || {};
      const row = (k, v) => (v ? `<div class="hunt-fact"><span>${esc(k)}</span><b>${v}</b></div>` : '');
      const tel = (p) => (p ? `<a href="tel:${esc(String(p).replace(/[^\d+]/g, ''))}">${esc(p)}</a>` : '');
      const am = Object.entries(r.amenities || {}).map(([k, v]) => `${(NZ().REQUIREMENTS.find(x => x[0] === k) || [k, k])[1]}: ${v ? 'áno' : 'nie'}`);
      const flags = (r.flags || []).filter(f => NZ().FLAGS[f]).map(f => `<li><b>${esc(NZ().FLAGS[f][0])}</b> — ${esc(NZ().FLAGS[f][2])}</li>`).join('');
      const img = this.imgOf(r);
      const own = (r.source_links || []).find(l => l && l.source === 'web') || (r.source_links || [])[0];
      UI.modal(r.title, `
        ${img ? `<a class="hunt-photo" href="${esc((own && own.url) || img)}" target="_blank" rel="noopener noreferrer"><img src="${esc(img)}" alt="Obrázok ubytovania ${esc(r.title)}" loading="lazy" referrerpolicy="no-referrer"
          onerror="this.parentNode.remove()"></a><p class="card-note" style="margin:6px 0 12px;">Obrázok ${r.added_manually ? 'vložený pri ručnom pridaní' : 'z vlastného webu ubytovania'} — zobrazuje sa z pôvodnej adresy, neukladáme ho.</p>` : ''}
        <div class="hunt-facts">
          ${row('Adresa', esc([r.address, [r.postal_code, r.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')))}
          ${row('Cena', r.price_pppn == null ? 'na dopyt' : `${UI.money(r.price_pppn)} za osobu a noc${r.price_is_derived ? ' (prepočítané)' : ''}`)}
          ${row('V inzeráte', esc(r.price_raw || ''))}
          ${row('Odhad spolu', r.price_total == null ? '' : `${UI.money(r.price_total)} · ${s.persons || ''} os. × ${s.date_from ? this.nights(s) : ''} nocí`)}
          ${row('Lôžok', r.capacity == null ? 'neuvedené' : String(r.capacity))}
          ${row('Min. pobyt', r.min_stay_nights ? `${r.min_stay_nights} nocí` : '')}
          ${row('Na stavbu', r.drive_min == null ? esc(NZ().routeWhy(r) || 'nevieme') : `${esc(String(r.distance_km).replace('.', ','))} km · ${r.drive_min} min autom`)}
          ${row('Vybavenie', esc(am.join(' · ')))}
        </div>
        <div class="form-section">Kontakt (interný údaj)</div>
        <div class="hunt-facts">
          ${row('Meno', esc(r.contact_name || ''))}
          ${row('Telefón', tel(r.phone))}
          ${row('Mobil', tel(r.mobile) + (r.has_whatsapp ? ' · WhatsApp' : ''))}
          ${row('E-mail', r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : '')}
          ${!r.phone && !r.mobile && !r.email ? '<p class="card-note" style="margin:0;">Kontakt v zdroji nie je — pozrite inzerát alebo web ubytovania.</p>' : ''}
        </div>
        ${flags ? `<div class="form-section">Na čo si dať pozor</div><ul class="clean hunt-why">${flags}</ul>` : ''}
        <div class="form-section">Odkazy</div>
        <div class="btn-row" style="flex-wrap:wrap;">${this.linksHtml(r) || '<span class="card-note">Bez odkazu.</span>'}</div>
        <p class="card-note">Voľný termín potvrdí až majiteľ. Dopyt majiteľom sa bude posielať priamo odtiaľto — pribudne v ďalšej etape.</p>
        <div class="modal-actions"><button type="button" class="btn btn-ghost" onclick="UI.closeModal()">Zavrieť</button></div>`);
    },
  };

  window.Hunt = Hunt;
})();
