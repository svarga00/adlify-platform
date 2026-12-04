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
  const INQ = () => window.DanubraLodgingInquiry;
  const ST = { queued: ['Čaká', 'gray'], running: ['Hľadá sa', 'blue'], done: ['Hotové', 'green'], failed: ['Nepodarilo sa', 'red'] };
  const STEP = { site: 'Hľadám stavbu na mape', sources: 'Prechádzam zdroje', normalize: 'Zjednocujem výsledky a ceny', routes: 'Počítam cestu na stavbu', images: 'Načítavam obrázky z webov ubytovaní', done: 'Hotovo' };
  const esc = (s) => UI.esc(s == null ? '' : s);
  const UNITS = [['person_night', 'za osobu a noc'], ['room_night', 'za izbu a noc'], ['unit_night', 'za byt / dom a noc'], ['person_week', 'za osobu a týždeň'],
    ['unit_week', 'za byt / dom a týždeň'], ['person_month', 'za osobu a mesiac'], ['unit_month', 'za byt / dom a mesiac']];

  const Hunt = {
    searches: [], counts: new Map(), free: new Map(), heads: new Map(), subs: [], results: [], inquiries: [],
    loaded: false, missing: false, openId: null, _timer: null,
    sel: new Set(), boxes: [], replies: new Map(), _boxes: false, _inqTimer: null,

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
        DB.list('accommodation_inquiries', { order: { column: 'created_at', ascending: true }, limit: 5000 }),
      ]);
      this.results = (r && r.data) || [];
      const ids = new Set(this.results.map(x => x.id));
      this.inquiries = ((q && q.data) || []).filter(i => ids.has(i.result_id));
      this.counts.set(id, this.results.length);
      this.sel = new Set([...this.sel].filter(x => ids.has(x)));
      await this.loadReplies();
    },

    /** Odpovede majiteľov, ktoré už prišli do schránky (podľa Message-ID dopytu). Len na upozornenie — stav zapíše človek. */
    async loadReplies() {
      this.replies = new Map();
      const mids = this.inquiries.map(i => i.message_id).filter(Boolean);
      if (!mids.length) return;
      try {
        const { data } = await DB.from('mail_messages').select('id,in_reply_to,sent_at,snippet,from_email,mailbox_id').in('in_reply_to', mids.slice(0, 200)).eq('direction', 'in').limit(500);
        for (const m of data || []) if (!this.replies.has(m.in_reply_to)) this.replies.set(m.in_reply_to, m);
      } catch (e) { /* bez prístupu k Správam sa odpovede len neukážu */ }
    },

    async ensureBoxes() {
      if (this._boxes) return;
      const { data } = await DB.list('mailboxes', { select: 'id,name,email,display_name,active', limit: 100 });
      const legacy = (e) => (window.DanubraOutreach ? DanubraOutreach.legacyBox(e) : false);
      this.boxes = (data || []).filter(b => b.active !== false).sort((a, b) => Number(legacy(a.email)) - Number(legacy(b.email)));
      this._boxes = true;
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
          : s.status === 'done' ? `<div id="hunt-selbar">${this.selBarHtml()}</div>` + DataList.html(this.resultsConfig(s)) + this.creditHtml() : '');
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

    inquiryOf(resultId) { return INQ().lastOf(this.inquiries, resultId); },
    inquiryState(r) { const i = this.inquiryOf(r.id); return i ? INQ().effective(i) : 'none'; },
    replyOf(resultId) {
      const i = this.inquiries.filter(x => x.result_id === resultId && x.message_id).map(x => this.replies.get(x.message_id)).find(Boolean);
      return i || null;
    },
    inquiryBadge(r) {
      const st = this.inquiryState(r);
      if (st === 'none') return '<span class="dl-note is-mute">neoslovené</span>';
      const b = INQ().STATUS[st] || INQ().STATUS.sent;
      const rep = ['sent', 'no_reply'].includes(st) && this.replyOf(r.id);
      return `${UI.badge(b[0], b[1])}${rep ? '<small class="hunt-rep" title="V schránke je odpoveď majiteľa — otvorte ubytovanie a zapíšte, čo odpísal.">prišla odpoveď</small>' : ''}`;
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
          { key: 'nazov', label: 'Ubytovanie', width: 'minmax(220px, 2fr)', mobile: 'title',
            render: (r) => `<span class="hunt-row"><input type="checkbox" class="hunt-chk" aria-label="Vybrať ${esc(r.title)}"${this.sel.has(r.id) ? ' checked' : ''}
              onclick="event.stopPropagation();Hunt.toggle('${r.id}', this.checked)">${this.thumb(r)}<span class="dl-title"><b>${esc(r.title)}</b><small>${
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
          { key: 'dopyt', label: 'Dopyt', width: '128px', mobile: 'badge', render: (r) => this.inquiryBadge(r),
            sortValue: (r) => ['available', 'sent', 'no_reply', 'draft', 'failed', 'none', 'unavailable'].indexOf(this.inquiryState(r)),
            tip: 'Či sme sa majiteľa pýtali na voľný termín a čo odpovedal. „Voľné" je len to, čo majiteľ potvrdil.' },
        ],
        filters: [
          { key: 'q', type: 'search', placeholder: 'Hľadať názov, mesto…', fields: ['title', 'city', 'postal_code', 'address'] },
          { key: 'ok', type: 'toggle', label: 'Bez výhrad', test: (r) => !(r.flags || []).some(f => ['partial_capacity', 'min_stay', 'over_budget', 'too_far', 'missing_requirements'].includes(f)),
            hint: 'Skryje ponuky s čiastočnou kapacitou, dlhším min. pobytom, nad rozpočet, s dlhým dojazdom alebo bez požadovaného vybavenia.' },
          { key: 'cena', type: 'toggle', label: 'S cenou', test: (r) => r.price_pppn != null },
          { key: 'foto', type: 'toggle', label: 'S obrázkom', test: (r) => !!this.imgOf(r) },
          { key: 'mail', type: 'toggle', label: 'S e-mailom', test: (r) => INQ().channelOf(r) === 'email' },
          { key: 'dopyt', type: 'multi', label: 'Dopyt', value: (r) => this.inquiryState(r), more: true,
            options: [['none', 'Neoslovené'], ...Object.entries(INQ().STATUS).map(([k, v]) => [k, v[0]])] },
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

    // ── Výber a hromadný dopyt ──────────────────────────────────────────────
    toggle(id, on) {
      if (on) this.sel.add(id); else this.sel.delete(id);
      this.paintSel();
    },
    paintSel() { const b = document.getElementById('hunt-selbar'); if (b) b.innerHTML = this.selBarHtml(); },
    /** Označí všetko, čo je práve vidieť (po filtroch) a dá sa osloviť e-mailom a ešte sme neoslovili. */
    selectMailable() {
      const vis = (window.DataList && DataList.visible('vysledky-ubytovania')) || this.results;
      const ok = INQ().recipients(vis, this.inquiries).email.slice(0, INQ().MAX_BATCH);
      this.sel = new Set(ok.map(r => r.id));
      Danubra.renderRoute();
    },
    clearSel() { this.sel = new Set(); Danubra.renderRoute(); },
    selBarHtml() {
      const n = this.sel.size;
      const waiting = this.results.filter(r => this.inquiryState(r) === 'no_reply').length;
      const free = this.results.filter(r => this.inquiryState(r) === 'available').length;
      const asked = this.results.filter(r => this.inquiryState(r) !== 'none').length;
      const mailable = INQ().recipients(this.results, this.inquiries).email.length;
      return `<div class="hunt-selbar${n ? ' is-on' : ''}">
        <span class="hunt-selbar-t">${n ? `<b>${n}</b> ${Shell.plural(n, 'vybrané', 'vybrané', 'vybraných')}` : `Oslovených ${asked} z ${this.results.length}${free ? ` · <b>${free} voľné</b>` : ''}`}</span>
        ${n ? `<button class="btn btn-primary btn-sm" onclick="Hunt.inquiry()">${Icon('mail', 14)} Pripraviť dopyt</button>
               <button class="btn btn-ghost btn-sm" onclick="Hunt.clearSel()">Zrušiť výber</button>`
          : `<button class="btn btn-outline btn-sm" onclick="Hunt.selectMailable()"${mailable ? '' : ' disabled'}>${Icon('check', 14)} Vybrať s e-mailom (${Math.min(mailable, INQ().MAX_BATCH)})</button>${
              UI.tip('Označí ubytovania, ktoré majú e-mail a ešte sme im nepísali — z tých, čo sú práve v tabuľke po filtroch. Najviac 25 naraz. Potom „Pripraviť dopyt".')}`}
        ${waiting ? `<button class="btn btn-outline btn-sm" onclick="Hunt.inquiry({ reminder: true })">${Icon('bell', 14)} Pripomenúť sa (${waiting})</button>` : ''}
      </div>`;
    },

    /** Kto píše — do podpisu dopytu. */
    inquiryCtx(box) {
      const s = Danubra.supplier ? Danubra.supplier() : {};
      const me = (Danubra.me && Danubra.me.full_name) || '';
      const person = window.DanubraOutreach ? DanubraOutreach.personName(me) : me;
      return { sender: person, company: s.name || 'DANUBRA', phone: s.phone || '', email: (box && box.email) || s.email || '' };
    },

    /**
     * Okno dopytu: vygenerovaný nemecký text z hľadania, zoznam príjemcov,
     * náhľad pre konkrétneho majiteľa. Odíde až po kliknutí na „Odoslať".
     * @param {Object} o { reminder: true } = pripomienka tým, čo neodpovedali
     */
    async inquiry(o = {}) {
      const s = this.search(this.openId);
      if (!s) return;
      await this.ensureBoxes();
      const reminder = !!o.reminder;
      const picked = reminder ? this.results.filter(r => ['no_reply', 'sent'].includes(this.inquiryState(r)) && INQ().effective(this.inquiryOf(r.id)) === 'no_reply')
        : this.results.filter(r => this.sel.has(r.id));
      const rec = INQ().recipients(picked, this.inquiries, { reminder });
      if (!rec.email.length && !rec.other.length) return UI.toast(reminder ? 'Nikto na pripomenutie' : 'Vybrané ubytovania sme už oslovili alebo nemajú kontakt', 'err');
      const box = this.boxes[0] || null;
      const tpl = reminder ? INQ().REMINDER : INQ().TEMPLATE;
      // Údaje hľadania sa doplnia hneď; {title} a {contact_name} ostávajú — tie má každý majiteľ svoje.
      const v = INQ().vars(s, {}, this.inquiryCtx(box));
      delete v.title; delete v.contact_name;
      const over = rec.email.length > INQ().MAX_BATCH;
      this._q = { reminder, searchId: s.id, email: rec.email.slice(0, INQ().MAX_BATCH), other: rec.other, none: rec.none, skipped: rec.skipped, at: 0 };
      const chip = (r) => `<span class="hunt-rcp">${esc(r.title)}<small>${esc(r.email)}</small></span>`;
      UI.modal(reminder ? 'Pripomenúť sa majiteľom' : 'Dopyt majiteľom ubytovaní', `
        <form id="hunt-inq" autocomplete="off" onsubmit="event.preventDefault();Hunt.sendInquiry()" oninput="Hunt.inquiryPreview()">
          ${this.boxes.length ? '' : `<div class="warnbox">${Icon('alert', 14)} Nemáte pridelenú schránku — e-mail sa nedá poslať. ${Danubra.isAdmin() ? 'Pridajte ju v Nastavenia → Schránky.' : 'Požiadajte administrátora.'}</div>`}
          <div class="form-grid">
            ${UI.field('mailbox_id', 'Od (schránka)', { value: box ? box.id : '', add: false, onchange: 'Hunt.inquiryBox()',
              options: this.boxes.map(b => [b.id, `${b.display_name || b.name} <${b.email}>`]),
              tip: 'Z tejto schránky dopyty odídu a do nej prídu odpovede majiteľov. Kópie sú v Odoslaných a v Správach.' })}
            <div class="fld-full">${UI.field('subject', 'Predmet', { value: INQ().fill(tpl.subject, v), required: true })}</div>
            <div class="fld-full">${UI.field('body', 'Text (po nemecky)', { type: 'textarea', rows: 14, value: INQ().fill(tpl.body, v),
              tip: 'Text je vygenerovaný z hľadania: termín, počet nocí, počet ľudí a požiadavky. Môžete ho upraviť. {title} (názov ubytovania) a {contact_name} (meno majiteľa) sa doplnia pre každého zvlášť.' })}</div>
          </div>
          <div class="form-section">E-mailom (${this._q.email.length})${UI.tip('Každý majiteľ dostane vlastný e-mail — nevidí ostatných príjemcov.')}</div>
          ${this._q.email.length ? `<div class="hunt-rcps">${this._q.email.map(chip).join('')}</div>` : '<p class="card-note">Nikto z vybraných nemá e-mail.</p>'}
          ${over ? `<div class="notebox">Naraz odíde najviac ${INQ().MAX_BATCH} e-mailov. Ostatných ${rec.email.length - INQ().MAX_BATCH} pošlite v ďalšej dávke.</div>` : ''}
          ${this._q.other.length ? `<div class="form-section">Bez e-mailu — zavolať alebo napísať (${this._q.other.length})</div>
            <div class="hunt-others">${this._q.other.map(r => `<div class="hunt-other"><span><b>${esc(r.title)}</b><small>${esc(r.mobile || r.phone || '')}</small></span>
              <span class="btn-row">${INQ().channelOf(r) === 'whatsapp' ? `<button type="button" class="btn btn-outline btn-sm" onclick="Hunt.viaWhatsapp('${r.id}')">${Icon('whatsapp', 14)} WhatsApp</button>` : ''}
              <button type="button" class="btn btn-ghost btn-sm" onclick="Hunt.copyFor('${r.id}')">${Icon('copy', 14)} Kopírovať text</button>
              <button type="button" class="btn btn-ghost btn-sm" onclick="Hunt.logContact('${r.id}', this)">${Icon('check', 14)} Oslovené</button></span></div>`).join('')}</div>` : ''}
          ${this._q.none.length ? `<p class="card-note">Bez kontaktu (${this._q.none.length}): ${this._q.none.map(r => esc(r.title)).join(', ')} — pozrite ich web.</p>` : ''}
          ${this._q.skipped.length ? `<p class="card-note">Vynechané (${this._q.skipped.length}) — už oslovené alebo rovnaký e-mail.</p>` : ''}
          <div class="form-section">Náhľad${this._q.email.length + this._q.other.length > 1 ? ` <span class="btn-row" style="display:inline-flex;margin:0 0 0 8px;gap:4px;">
            <button type="button" class="btn btn-ghost btn-sm" onclick="Hunt.inquiryStep(-1)">${Icon('back', 13)}</button>
            <button type="button" class="btn btn-ghost btn-sm" onclick="Hunt.inquiryStep(1)">ďalší</button></span>` : ''}</div>
          <pre id="hunt-inq-prev" class="cf-preview"></pre>
          <div id="hunt-inq-warn"></div>
          <div class="regimebox">Nič neodíde, kým nekliknete na Odoslať. Či je voľno, povie až odpoveď majiteľa.</div>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" onclick="UI.closeModal()">Zavrieť</button>
            <button type="submit" class="btn btn-primary" id="hunt-inq-go"${this._q.email.length && this.boxes.length ? '' : ' disabled'}>${Icon('mail', 14)} Odoslať ${this._q.email.length} ${Shell.plural(this._q.email.length, 'e-mail', 'e-maily', 'e-mailov')}</button>
          </div>
        </form>`, { wide: true });
      this.inquiryPreview();
    },

    /** Text pre konkrétneho majiteľa z toho, čo je práve v okne. */
    inquiryFor(r) {
      const f = document.getElementById('hunt-inq'), s = this.search(this._q && this._q.searchId);
      if (!f || !s) return { subject: '', body: '' };
      const d = UI.formData(f);
      const box = this.boxes.find(b => b.id === d.mailbox_id) || null;
      return INQ().compose({ subject: d.subject, body: d.body }, s, r, this.inquiryCtx(box));
    },
    inquiryPreview() {
      const q = this._q, p = document.getElementById('hunt-inq-prev');
      if (!q || !p) return;
      const all = [...q.email, ...q.other];
      const r = all[Math.max(0, Math.min(all.length - 1, q.at))];
      if (!r) return;
      const m = this.inquiryFor(r);
      p.textContent = `Komu: ${r.email || r.mobile || r.phone || ''} (${r.title})\nPredmet: ${m.subject}\n\n${m.body}`;
      const left = INQ().leftovers(`${m.subject} ${m.body}`);
      const w = document.getElementById('hunt-inq-warn'), go = document.getElementById('hunt-inq-go');
      if (w) w.innerHTML = left.length ? `<div class="warnbox">${Icon('alert', 14)} V texte ostalo ${left.map(esc).join(', ')} — opravte to, inak e-mail neodíde.</div>` : '';
      if (go) go.disabled = !q.email.length || !this.boxes.length || !!left.length || String(m.body).length < 20 || !String(m.subject).trim();
    },
    inquiryStep(d) { const n = this._q.email.length + this._q.other.length; this._q.at = (this._q.at + d + n) % n; this.inquiryPreview(); },
    /** Zmena schránky: e-mail v podpise sa prepíše na adresu novej schránky. */
    inquiryBox() {
      const f = document.getElementById('hunt-inq');
      if (!f) return;
      const box = this.boxes.find(b => b.id === f.querySelector('[name=mailbox_id]').value);
      const body = f.querySelector('[name=body]');
      if (box && body) for (const b of this.boxes) if (b.email !== box.email) body.value = body.value.split(b.email).join(box.email);
      this.inquiryPreview();
    },

    async sendInquiry() {
      const f = document.getElementById('hunt-inq'), q = this._q;
      if (!f || !q || !q.email.length) return;
      const d = UI.formData(f);
      if (!d.mailbox_id) return UI.toast('Vyberte schránku', 'err');
      const go = document.getElementById('hunt-inq-go');
      if (go) { go.disabled = true; go.textContent = 'Pripravujem…'; }
      const rows = q.email.map(r => {
        const m = this.inquiryFor(r);
        const prev = q.reminder ? this.inquiryOf(r.id) : null;
        return { result_id: r.id, channel: 'email', subject: m.subject, body: m.body, status: 'draft', mailbox_id: d.mailbox_id, reminder_of: prev ? prev.id : null };
      });
      const { data, error } = await DB.insertMany('accommodation_inquiries', rows);
      if (error || !data || !data.length) {
        if (go && document.body.contains(go)) { go.disabled = false; go.innerHTML = `${Icon('mail', 14)} Odoslať`; }
        return UI.toast(`Dopyty sa nepodarilo pripraviť: ${(error && error.message) || 'neznáma chyba'}`, 'err');
      }
      this.inquiries.push(...data);
      fetch('/.netlify/functions/danubra-lodging-inquiry-background', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inquiry_ids: data.map(x => x.id), mailbox_id: d.mailbox_id }) }).catch(() => {});
      this.sel = new Set();
      UI.closeModal();
      UI.toast(`Odosielam ${data.length} ${Shell.plural(data.length, 'dopyt', 'dopyty', 'dopytov')} — jeden za 2 sekundy`, 'ok');
      Danubra.renderRoute();
      this.watchInquiries(0);
    },

    /** Kým sa odosiela, pozerá sa na stav dopytov každé 3 sekundy (najviac 3 minúty). */
    watchInquiries(n) {
      clearTimeout(this._inqTimer);
      const pending = () => this.inquiries.some(i => i.status === 'draft' && !i.error && i.channel === 'email');
      if (!pending() || n > 60) return;
      this._inqTimer = setTimeout(async () => {
        if (!this.openId || Danubra.route !== 'accommodations') return;
        const before = JSON.stringify(this.inquiries.map(i => [i.id, i.status, i.error]));
        const { data } = await DB.list('accommodation_inquiries', { order: { column: 'created_at', ascending: true }, limit: 5000 });
        const ids = new Set(this.results.map(x => x.id));
        this.inquiries = (data || []).filter(i => ids.has(i.result_id));
        if (JSON.stringify(this.inquiries.map(i => [i.id, i.status, i.error])) !== before && !document.querySelector('.modal-backdrop')) Danubra.renderRoute();
        if (!pending()) {
          const bad = this.inquiries.filter(i => i.status === 'draft' && i.error).length;
          UI.toast(bad ? `Odoslané, ${bad} sa nepodarilo — pozrite stĺpec Dopyt` : 'Dopyty sú odoslané', bad ? 'err' : 'ok');
          return;
        }
        this.watchInquiries(n + 1);
      }, 3000);
    },

    // Bez e-mailu: WhatsApp s predvyplneným textom, skopírovanie textu, zápis, že sme majiteľa oslovili.
    viaWhatsapp(id) {
      const r = this.results.find(x => x.id === id);
      const url = r && INQ().whatsappUrl(r.mobile || r.phone, this.inquiryFor(r).body);
      if (url) window.open(url, '_blank', 'noopener');
    },
    async copyFor(id) {
      const r = this.results.find(x => x.id === id);
      if (!r) return;
      try { await navigator.clipboard.writeText(this.inquiryFor(r).body); UI.toast('Text je skopírovaný', 'ok'); }
      catch (e) { UI.toast('Skopírovať sa nepodarilo — označte text v náhľade', 'err'); }
    },
    async logContact(id, btn) {
      const r = this.results.find(x => x.id === id);
      if (!r) return;
      const m = this.inquiryFor(r);
      const { data, error } = await DB.insert('accommodation_inquiries', { result_id: r.id, channel: INQ().channelOf(r) === 'whatsapp' ? 'whatsapp' : 'phone',
        subject: m.subject, body: m.body, status: 'sent', sent_at: new Date().toISOString(), sent_by: (Danubra.user && Danubra.user.id) || null });
      if (error || !data) return UI.toast(`Nezapísané: ${(error && error.message) || 'neznáma chyba'}`, 'err');
      this.inquiries.push(data);
      if (btn) { btn.disabled = true; btn.innerHTML = `${Icon('check', 14)} Zapísané`; }
    },

    /** Zápis odpovede majiteľa: voľné / obsadené, poznámka a cena, ktorú povedal. */
    async reply(resultId, status) {
      const r = this.results.find(x => x.id === resultId), s = r && this.search(r.search_id);
      if (!r || !s || !['available', 'unavailable'].includes(status)) return;
      const note = String((document.getElementById('hunt-rep-note') || {}).value || '').trim();
      const raw = String((document.getElementById('hunt-rep-price') || {}).value || '').trim();
      let cents = null;
      if (raw) { try { cents = Money.toCents(raw); } catch (e) { return UI.toast('Cena nie je platná suma', 'err'); } if (!(cents > 0)) return UI.toast('Cena musí byť kladná suma', 'err'); }
      const patch = { status, reply_note: note || null, replied_at: new Date().toISOString(), quoted_price_pppn: cents != null ? Money.toNumeric(cents) : null };
      const last = this.inquiryOf(r.id);
      // Odpoveď bez predošlého dopytu (majiteľ volal sám, dohodli sme sa po telefóne) sa zapíše ako telefonát.
      const res = last ? await DB.update('accommodation_inquiries', last.id, patch)
        : await DB.insert('accommodation_inquiries', { result_id: r.id, channel: 'phone', sent_at: new Date().toISOString(), sent_by: (Danubra.user && Danubra.user.id) || null, ...patch });
      if (res.error || !res.data) return UI.toast(`Nezapísané: ${(res.error && res.error.message) || 'neznáma chyba'}`, 'err');
      if (last) Object.assign(last, res.data); else this.inquiries.push(res.data);
      // Cena od majiteľa nahradí cenu z inzerátu — je to cena za osobu a noc, neprepočítaná.
      if (cents != null) {
        const n = NZ().nights(s.date_from, s.date_to);
        const heads = r.capacity && r.capacity < s.persons ? r.capacity : s.persons;
        const tot = NZ().total(cents, heads, n);
        const up = await DB.update('accommodation_results', r.id, { price_pppn: Money.toNumeric(cents), price_is_derived: false,
          price_raw: `${raw} € podľa majiteľa`, price_total: tot != null ? Money.toNumeric(tot) : null });
        if (up.data) Object.assign(r, up.data);
      }
      if (status === 'available') this.free.set(s.id, this.results.filter(x => this.inquiryState(x) === 'available').length);
      UI.closeModal();
      UI.toast(status === 'available' ? 'Zapísané: voľné' : 'Zapísané: obsadené', 'ok');
      Danubra.renderRoute();
    },

    async openMail(id) {
      const { data } = await DB.list('mail_messages', { select: 'id,mailbox_id,direction', filters: { id }, limit: 1 });
      const m = (data || [])[0];
      if (!m) return UI.toast('Tento e-mail nevidíte — nemáte prístup k Správam alebo k tejto schránke', 'err');
      UI.closeModal();
      Danubra.go('mail');
      setTimeout(() => { if (window.Mail) { Mail.box = m.mailbox_id; Mail.folder = m.direction; Mail.open(m.id); } }, 300);
    },

    /** Časť panela výsledku: čo sme majiteľovi poslali a čo odpovedal. */
    inquiryPanel(r) {
      const i = this.inquiryOf(r.id), st = this.inquiryState(r), rep = this.replyOf(r.id);
      const when = (d) => (d ? esc(this.shortDate(d)) : '');
      const b = st !== 'none' ? (INQ().STATUS[st] || INQ().STATUS.sent) : null;
      const kanal = { email: 'e-mailom', phone: 'telefonicky', whatsapp: 'cez WhatsApp' };
      const head = i ? `<div class="hunt-inq-st">${UI.badge(b[0], b[1])}
          <span>${i.sent_at ? `oslovené ${kanal[i.channel] || ''} ${when(i.sent_at)}${i.to_email ? ` na ${esc(i.to_email)}` : ''}` : 'čaká na odoslanie'}${
            i.replied_at ? ` · odpoveď ${when(i.replied_at)}` : ''}</span>
          ${i.mail_message_id ? `<button type="button" class="link-chip" onclick="Hunt.openMail('${esc(i.mail_message_id)}')">${Icon('mail', 12)}<span>Náš e-mail</span></button>` : ''}</div>
          ${i.error ? `<div class="warnbox" style="margin:8px 0 0;">${Icon('alert', 14)} E-mail neodišiel: ${esc(i.error)}</div>` : ''}
          ${i.reply_note ? `<p class="hunt-inq-note">„${esc(i.reply_note)}"</p>` : ''}`
        : '<p class="card-note" style="margin:0 0 8px;">Majiteľa sme ešte neoslovili. Zaškrtnite ubytovanie v tabuľke a kliknite „Pripraviť dopyt".</p>';
      const mail = rep ? `<div class="notebox" style="margin:8px 0;">${Icon('mail', 14)} V schránke je odpoveď (${when(rep.sent_at)}): „${esc(String(rep.snippet || '').slice(0, 220))}"
          <button type="button" class="btn btn-outline btn-sm" style="margin-left:8px;" onclick="Hunt.openMail('${esc(rep.id)}')">Otvoriť</button></div>` : '';
      return `<div class="form-section">Dopyt majiteľovi</div>${head}${mail}
        <div class="form-grid" style="margin-top:10px;">
          ${UI.field('rep_price', 'Cena podľa majiteľa (€ / os. / noc)', { value: i && i.quoted_price_pppn != null ? String(i.quoted_price_pppn).replace('.', ',') : '', placeholder: 'napr. 18,50',
            tip: 'Cena za osobu a noc, ktorú majiteľ odpísal alebo povedal. Prepíše cenu v tabuľke a odhad spolu.' }).replace('name="rep_price"', 'name="rep_price" id="hunt-rep-price"')}
          <div class="fld-full">${UI.field('rep_note', 'Čo odpovedal', { type: 'textarea', rows: 2, value: (i && i.reply_note) || '', placeholder: 'napr. voľné 2 izby, faktúra áno, kaucia 200 €' })
            .replace('name="rep_note"', 'name="rep_note" id="hunt-rep-note"')}</div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-primary btn-sm" onclick="Hunt.reply('${r.id}', 'available')">${Icon('check', 14)} Voľné</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="Hunt.reply('${r.id}', 'unavailable')">${Icon('x', 14)} Obsadené</button>
        </div>`;
    },
    shortDate(d) {
      const x = new Date(d);
      return Number.isNaN(x.getTime()) ? '' : `${x.getDate()}. ${x.getMonth() + 1}. ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`;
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
        ${this.inquiryPanel(r)}
        <div class="modal-actions"><button type="button" class="btn btn-ghost" onclick="UI.closeModal()">Zavrieť</button></div>`);
    },
  };

  window.Hunt = Hunt;
})();
