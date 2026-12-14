// ============================================================================
// DANUBRA — Náborový plán: koho, koľko, kam, za koľko a čo si overím
// ============================================================================
// Nábor sa nezačína inzerátom, ale rozhodnutím. Sprievodca vedie piatimi
// krokmi a nepustí ďalej, kým nie je jasné, či sa to vôbec oplatí:
//   1. koho a koľko   2. kam a kedy   3. za koľko   4. čo overím   5. kde zverejním
//
// Krok 3 počíta maržu naživo a kontroluje stavebnú minimálnu mzdu — pod ňu
// sa ísť nedá ani cez živnosť.
// ============================================================================
(function () {
  const S = window.DanubraScreening;

  const STATUS = {
    draft: ['Rozpracovaný', 'gray'], active: ['Beží', 'green'],
    paused: ['Pozastavený', 'amber'], done: ['Uzavretý', 'blue'],
    cancelled: ['Zrušený', 'red'],
  };
  const CHANNELS = [
    ['referral', 'Odporúčania od našich ľudí'], ['meta_ads', 'Meta reklama'],
    ['facebook', 'Facebook skupiny'], ['profesia', 'Profesia.sk'],
    ['tiktok', 'TikTok'], ['web', 'Web a Google'],
  ];

  const Hire = {
    plans: [], trades: [], questions: [], candidates: [], subcontracts: [], ads: [],
    loaded: false, step: 1, editing: null,

    async load() {
      const [p, t, q, c, s, a] = await Promise.all([
        DB.list('recruitment_plans', { order: { column: 'created_at', ascending: false }, limit: 200 }),
        DB.list('trades', { order: { column: 'sort_order', ascending: true }, limit: 100 }),
        DB.list('screening_questions', { order: { column: 'sort_order', ascending: true }, limit: 500 }),
        DB.list('candidates', {
          select: 'id,full_name,plan_id,ad_id,profession,status,outcome,source,'
            + 'received_at,first_contact_at,screening_score,screening_verdict',
          order: { column: 'received_at', ascending: false }, limit: 500 }),
        DB.list('subcontracts', { select: 'id,title,site_city,contract_number,lat,lng', limit: 200 }),
        // Inzeráty sem patria: nábor sa nedá riadiť bez toho, aby bolo
        // vidieť, čo práve beží a čo z toho prišlo.
        DB.list('ads', { order: { column: 'created_at', ascending: false }, limit: 200 }),
      ]);
      this.plans = p.data || []; this.trades = t.data || []; this.questions = q.data || [];
      this.candidates = c.data || []; this.subcontracts = s.data || [];
      this.ads = (a && a.data) || [];
      this.loaded = true;
    },

    trade(key) { return this.trades.find(t => t.key === key); },
    /**
     * Názov remesla. Keď kľúč v príručke nie je, ukáže sa aspoň čitateľne —
     * „trockenbau × 3" v zozname náborov vyzerá ako nedokončená appka.
     */
    tradeName(key) {
      const t = this.trade(key);
      if (t) return t.name_sk;
      if (!key) return '—';
      return String(key).charAt(0).toUpperCase() + String(key).slice(1);
    },
    badge(s) { const m = STATUS[s] || STATUS.draft; return UI.badge(m[0], m[1]); },

    /** Otázky, ktoré na tomto remesle platia: univerzálne + odborné. */
    questionsFor(tradeKey) {
      return this.questions
        .filter(q => q.active !== false && (!q.trade_key || q.trade_key === tradeKey))
        .sort((a, b) => (a.trade_key ? 1 : 0) - (b.trade_key ? 1 : 0) || (a.sort_order || 0) - (b.sort_order || 0));
    },

    progress(plan) {
      return S.planProgress({ ...plan, screening_count: this.questionsFor(plan.trade_key).length });
    },

    // ── Zoznam ────────────────────────────────────────────────────────────
    learn: false,

    // Otvorený nábor. Podklady, prompty, obrázky a texty na kanály sa do okna
    // nevojdú — a hlavne sa v okne nedajú používať popri tom, ako človek
    // vkladá inzeráty. Preto je nábor obrazovka, nie okno.
    openId: null,

    async view(el) {
      // Zaškolenie nie je položka v menu — tých je aj tak priveľa. Je to
      // niečo, čím človek raz prejde, tak býva tu.
      if (this.learn && window.Learn) return Learn.view(el);
      if (!this.loaded) { el.innerHTML = UI.loading(); await this.load(); }
      if (this.openId) return this.profile(el, this.openId);

      Danubra.setActions(`<button class="btn btn-outline btn-sm" onclick="Hire.wizard()">${Icon('plus')} Nový nábor</button>`);
      if (!this.loaded) { el.innerHTML = UI.loading(); await this.load(); }

      // Nábor nie je zoznam, je to postup. Appka má povedať **jednu vec**,
      // ktorá sa má spraviť teraz, veľkým písmom a s jedným veľkým tlačidlom —
      // a pod tým ukázať, kde v tých piatich krokoch to viazne.
      const kroky = DanubraFlow.state({
        plans: this.plans, ads: this.ads, candidates: this.candidates,
      });
      const h = DanubraFlow.headline(kroky);
      const p = DanubraFlow.progress(kroky);
      const teraz = DanubraFlow.next(kroky);

      el.innerHTML = Danubra.header('Nábor', 'Päť fáz od potreby po človeka na stavbe')
        // „Čo teraz" vyzeralo na nábore inak než na všetkých ostatných
        // obrazovkách — bol to vlastný pruh s vlastným tlačidlom. Je to tá
        // istá veta, takže sa kreslí tým istým komponentom; pod ňou zostal
        // priebeh piatich krokov.
        + Shell.now({
          title: h.title, what: h.sub, hot: h.hot,
          why: teraz && teraz.lead ? teraz.lead : '',
        }, {
          label: `Čo spraviť teraz${teraz && teraz.n ? ` · fáza ${teraz.n} z 5` : ''}`,
          help: 'card.hire.now',
          action: teraz && teraz.action
            ? { label: teraz.action.label, onclick: teraz.action.onclick,
              ico: teraz.key === 'call' ? 'phone' : 'chevron' }
            : null,
          extra: `
            <div class="flow-bar"><i style="width:${p.pct}%"></i></div>
            <div class="flow-bar-txt">${p.done} z ${p.total} fáz hotových${UI.tip('Nábor má päť fáz: od potreby (dopyt) cez inzerát a telefonát až po človeka na stavbe. Fáza je hotová, keď v nej nič nečaká.')}</div>`,
        })

        // Zaškolenie je ponuka, nie úloha. Stálo nad vetou „čo teraz" a bolo
        // výraznejšie než ona — prvé, čo človek na nábore videl, bol modrý
        // pruh o zaškolení, nie to, čo má spraviť.
        + this.learnHtml()

        + `<div class="flow">${kroky.map(k => this.stepHtmlBig(k, teraz)).join('')}</div>

        ${this.weekPlanHtml()}
        ${this.plansHtml()}
        ${this.elsewhereHtml()}`;
    },

    /**
     * Jeden krok. Ten, ktorý je na rade, je veľký a farebný; ostatné sú
     * tiché. Keby boli všetky rovnako výrazné, človek by si musel sám
     * vyberať — a to je presne to, čomu sa vyhýbame.
     */
    stepHtmlBig(k, teraz) {
      const aktivny = teraz && teraz.key === k.key;
      const stav = k.done ? 'done' : (k.urgent ? 'hot' : 'idle');
      return `<div class="flow-step flow-${stav}${aktivny ? ' is-now' : ''}">
        <span class="flow-n">${k.done ? Icon('check', 20) : k.n}</span>
        <span class="flow-txt">
          <b>${UI.esc(k.title)}</b>
          <span>${UI.esc(k.detail)}</span>
          ${aktivny ? `<em>${UI.esc(k.lead)}</em>` : ''}
        </span>
        ${k.action && !aktivny ? `<button class="btn btn-outline btn-sm"
          onclick="${k.action.onclick}">${UI.esc(k.action.label)}</button>` : ''}
        ${this.stepItemsHtml(k)}
      </div>`;
    },

    /** Koľko záznamov je pri fáze vidieť hneď; ostatné sú za „Zobraziť ďalšie". */
    STEP_ITEMS: 5,

    /** Kam vedie „celý zoznam" pri každej fáze. Plány sú na tejto obrazovke. */
    STEP_MORE: {
      plan: ['Všetky náborové plány', "Hire.scrollTo('hire-plans')", null],
      ad: ['Všetky inzeráty', "Danubra.go('ads')", 'ads'],
      call: ['Všetci kandidáti', "Danubra.go('candidates')", 'candidates'],
      docs: ['Všetci kandidáti', "Danubra.go('candidates')", 'candidates'],
      site: ['Živnostníci', "Danubra.go('workers')", 'workers'],
    },

    scrollTo(id) {
      const el = document.getElementById(id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },

    /**
     * Čo k fáze patrí — konkrétne nábory, inzeráty a ľudia ako odkazy.
     * Veta „9 náborov beží" bez mien nikam neviedla: človek musel hľadať
     * v zozname pod tým, ktoré to sú.
     */
    stepItemsHtml(k) {
      const items = k.items || [];
      const more = this.STEP_MORE[k.key];
      const moreOk = more && (!more[2] || Danubra.routeAvailable(more[2]));
      if (!items.length && !moreOk) return '';
      const one = (it) => {
        const sub = [it.type === 'ad' && it.channel && window.DanubraAds
          ? DanubraAds.channelLabel(it.channel) : '', it.sub].filter(Boolean).join(' · ');
        return `<span class="flow-item${it.hot ? ' is-hot' : ''}">
          ${Danubra.link(it.type, it.id, it.label)}
          ${sub ? `<span class="flow-item-sub">${UI.esc(sub)}</span>` : ''}
        </span>`;
      };
      const first = items.slice(0, this.STEP_ITEMS);
      const rest = items.slice(this.STEP_ITEMS);
      return `<div class="flow-items">
        ${first.map(one).join('')}
        ${rest.length ? `<details class="flow-rest">
          <summary>Zobraziť ďalšie (${rest.length})</summary>
          ${rest.map(one).join('')}
        </details>` : ''}
        ${moreOk ? `<button class="link-inline flow-more" onclick="${more[1]}">
          <span>${UI.esc(more[0])}</span>${Icon('chevron', 13)}</button>` : ''}
      </div>`;
    },

    /**
     * Zaškolenie. Ukáže sa veľké tomu, kto ním ešte neprešiel — a zmizne,
     * keď je hotové. Nie je to položka v menu: tých je priveľa a zaškolenie
     * nie je miesto, kam sa chodí.
     */
    learnHtml() {
      if (!window.Learn || !window.DanubraOnboarding) return '';
      const s = Learn.status();
      if (s.ready) {
        return `<div class="learn-done">
          ${Icon('check', 15)} Zaškolenie máte za sebou.
          <button class="btn btn-ghost btn-sm" onclick="Learn.open()">Zopakovať</button>
        </div>`;
      }
      return `<div class="learn-cta">
        <div class="learn-cta-txt">
          <b>${s.done ? 'Dokončite zaškolenie' : 'Ste tu prvýkrát?'}</b>
          <span>${s.done
            ? `Zostávajú ${s.total - s.done} kroky a ${s.minutesLeft} minút.`
            : 'Hodina a budete vedieť viesť hovor sami — vrátane cvičného hovoru, '
              + 'kde appka hovorí za kandidáta.'}</span>
        </div>
        <button class="btn btn-outline btn-sm" onclick="Learn.open()">
          ${Icon('zap', 15)} ${s.done ? 'Pokračovať' : 'Začať zaškolenie'}</button>
      </div>`;
    },

    // ── Plán po týždňoch ──────────────────────────────────────────────────
    // „Cieľ máme nabrať 2–6 ľudí týždenne." Zo všetkých otvorených náborov
    // (mínus tí, čo už sú nabraní) sa spraví jeden plán: ktorý týždeň koho
    // naberáme. Počíta to `DanubraInquiry.schedule` — ten istý výpočet ako
    // pri vložení e-mailu, takže plán na Nábore a v dopyte nikdy nebude iný.
    nabrani(planId) {
      return this.candidates.filter(c => c.plan_id === planId
        && ['ready', 'placed'].includes(c.status)).length;
    },

    weekSchedule() {
      if (!window.DanubraInquiry) return null;
      const projects = this.plans.filter(p => ['draft', 'active'].includes(p.status))
        .map(p => ({ key: p.id, title: p.title, city: p.city || p.title,
          start_date: p.start_date,
          headcount: Math.max(0, (Number(p.headcount) || 0) - this.nabrani(p.id)) }));
      return DanubraInquiry.schedule({ projects,
        perWeek: window.Opp ? Opp.kapacita() : undefined, today: Danubra._dayISO() });
    },

    weekPlanHtml() {
      const s = this.weekSchedule();
      if (!s || !s.people || !window.Opp) return '';
      return `<div class="form-section">Plán na najbližšie týždne</div>
        ${Opp.planHtml(s, { title: 'Koho naberáme po týždňoch', limit: 6 })}`;
    },

    // ── Otázky do telefonátu pri nábore ───────────────────────────────────
    // Appka ich pri príprave podkladov navrhne, ale do hovoru nepustí nič,
    // čo človek nevidel — zoznam otázok je to, podľa čoho sa rozhoduje
    // o ľuďoch. Doteraz sa potvrdzovali len v Remeslách, kam nikto nechodil,
    // takže návrhy ostávali ležať a v hovore neboli. Tu sú pri nábore,
    // ku ktorému patria, a pustia sa jedným klikom.
    callQuestionsHtml(p) {
      if (!p.trade_key) {
        return `<div class="form-section">Otázky do telefonátu</div>
          <div class="regimebox">Nábor nemá remeslo, takže otázky nemajú ku čomu patriť.
            Pri pregenerovaní podkladov ho appka doplní — aj keď v zozname ešte nie je.</div>`;
      }
      const qs = this.questions.filter(q => q.trade_key === p.trade_key
        && (q.phase || 'phone') === 'phone');
      const vHovore = qs.filter(q => q.active);
      const navrhy = qs.filter(q => !q.active)
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
      const meno = this.tradeName(p.trade_key);
      return `<div class="form-section" id="plan-questions">Otázky do telefonátu · ${UI.esc(meno)}</div>
        <div class="cq">
          <div class="cq-head">
            <span>${Icon('phone', 14)} <b>${vHovore.length}</b> ${
              Shell.plural(vHovore.length, 'otázka je', 'otázky sú', 'otázok je')} v hovore${UI.tip('Odborné otázky k tomuto remeslu, ktoré sa naozaj ukážu počas telefonátu s kandidátom. Návrhy od appky sa do hovoru dostanú až po kliknutí na „Použiť".')}</span>
            ${navrhy.length ? `<button class="btn btn-primary btn-sm"
              onclick="Hire.useQuestions('${p.id}', null)">${Icon('check', 14)}
              Použiť všetky návrhy (${navrhy.length})</button>` : ''}
          </div>
          ${navrhy.length ? `<p class="cq-note">Návrhy od appky — prečítajte a pustite do hovoru.
            Kým ich nepoužijete, v hovore nie sú.</p>
            ${navrhy.slice(0, 12).map(q => `<div class="cq-row">
              <div class="cq-txt"><b>${UI.esc(q.question_sk)}</b>
                ${q.good_answer ? `<span>Má zaznieť: ${UI.esc(q.good_answer)}</span>` : ''}</div>
              <button class="btn btn-outline btn-sm" onclick="Hire.useQuestions('${p.id}','${q.id}')">
                Použiť</button>
            </div>`).join('')}
            ${navrhy.length > 12 ? `<p class="cq-note">… a ďalších ${navrhy.length - 12}
              v Remeslách a otázkach.</p>` : ''}`
            : `<p class="cq-note">Žiadne návrhy nečakajú.${vHovore.length ? '' : ' Pregenerujte podklady —'
              + ' appka navrhne otázky na toto remeslo.'}</p>`}
          ${vHovore.length ? `<details class="cq-live"><summary>Čo sa pýtame (${vHovore.length})</summary>
            ${vHovore.map(q => `<div class="cq-row is-live"><div class="cq-txt">
              <b>${UI.esc(q.question_sk)}</b></div></div>`).join('')}</details>` : ''}
        </div>`;
    },

    /** Pustí návrh do hovoru — jeden, alebo všetky pri tomto remesle (`id` = null). */
    async useQuestions(planId, id) {
      const p = this.plans.find(x => x.id === planId);
      if (!p) return;
      const ktore = this.questions.filter(q => !q.active
        && (id ? q.id === id : q.trade_key === p.trade_key && (q.phase || 'phone') === 'phone'));
      for (const q of ktore) {
        const { error } = await DB.update('screening_questions', q.id, { active: true });
        if (error) return UI.toast('Chyba: ' + error.message, 'err');
        q.active = true;
      }
      if (window.Trades) Trades.loaded = false;
      UI.toast(`${ktore.length} ${Shell.plural(ktore.length, 'otázka je', 'otázky sú', 'otázok je')} v hovore`, 'ok');
      Danubra.renderRoute();
    },

    /** Riadok v nábore: kedy podľa plánu budú ľudia. */
    planLineHtml(p) {
      const s = this.weekSchedule();
      const sp = s && s.projects.find(x => x.key === p.id);
      if (!sp || !sp.weeks.length) return '';
      const nabr = this.nabrani(p.id);
      return `<div class="${sp.late ? 'warnbox' : 'regimebox'}">
        ${Icon(sp.late ? 'alert' : 'calendar', 14)}
        ${UI.esc(DanubraInquiry.planText(sp))}
        ${nabr ? ` Už nabraní: ${nabr}.` : ''}
        ${sp.late ? `<strong>Nástup ${UI.date(sp.start_date)} sa nestihne — ľudí budete mať
          ${UI.date(sp.ready)}, o ${sp.lateDays} ${Shell.plural(sp.lateDays, 'deň', 'dni', 'dní')} neskôr.</strong>`
          : ` Ľudí budete mať do ${UI.date(sp.ready)}.`}
      </div>`;
    },

    /** Náborové plány — pod postupom, lebo sú to podrobnosti, nie ďalší krok. */
    /**
     * Náborové plány ako karty. Riadky v zozname boli prehliadnuteľné —
     * a pritom je to hlavná vec na obrazovke: koho naberáme, koľkých už
     * máme a čo chýba. Bežiace a rozpracované sú karty, uzavreté len riadky.
     */
    //
    // Dnes je to spoločný zoznam (`DataList`) v riadkoch: koľko treba a koľko
    // máme, termín s odpočtom, inzeráty a čo chýba — s filtrami a exportom.
    // Uzavreté nezmizli, sú za filtrom „Stav". Karty (`card`, `row`) zostávajú
    // pre iné miesta.
    plansHtml() {
      if (!this.plans.length) return '';
      const otvorene = this.plans.filter(p => this.OPEN.includes(p.status)).length;
      const today = Danubra._dayISO();
      const sched = this.weekSchedule();
      return `<div class="form-section" id="hire-plans">Náborové plány · ${otvorene} otvorených${UI.tip('V riadku: „z … nabraných" = kandidáti z náboru v stave Pripravený alebo Nasadený, pod tým koľkí sú ešte v procese. Termín je nástup a odpočet do neho. Inzeráty = koľko inzerátov k náboru beží. Marža = čo fakturujeme mínus čo platíme živnostníkovi, za hodinu.')}</div>
        ${DataList.html(this.listConfig(this.plans.map(p => this.listRow(p, today, sched))))}`;
    },

    /** Stavy otvorených náborov — predvolený filter zoznamu. */
    OPEN: ['draft', 'active', 'paused'],

    /** Riadok zoznamu: nábor a to, čo sa o ňom počíta raz za vykreslenie. */
    listRow(p, today, sched) {
      const L = DanubraDataList;
      const pr = this.progress(p);
      const done = this.nabrani(p.id);
      const need = Number(p.headcount) || 0;
      const inProc = this.candidates.filter(c => c.plan_id === p.id && !c.outcome
        && !['ready', 'placed'].includes(c.status)).length;
      const ads = (this.ads || []).filter(a => a.plan_id === p.id);
      const running = ads.filter(a => DanubraAds.isRunning(a, today));
      const sub = (this.subcontracts || []).find(s => s.id === p.subcontract_id) || null;
      const s = sched === undefined ? this.weekSchedule() : sched;
      const sp = s && s.projects ? s.projects.find(x => x.key === p.id) : null;
      const open = this.OPEN.includes(p.status);
      const left = p.start_date ? L.daysBetween(today, String(p.start_date).slice(0, 10)) : null;
      const dl = p.deadline ? L.daysBetween(today, String(p.deadline).slice(0, 10)) : null;
      const full = need > 0 && done >= need;
      // Nestíha: plán po týždňoch hovorí, že ľudí nebudeme mať k nástupu,
      // alebo už je po termíne „dokedy musím mať ľudí" a nie sú všetci.
      const late = open && !full && (!!(sp && sp.late) || (dl != null && dl < 0) || (left != null && left < 0));
      const noAds = p.status === 'active' && !running.length && !full;
      return {
        id: p.id, p, pr, done, need, inProc, ads, running, sub, sp, open, left, dl, full, late, noAds,
        title: p.title || 'Nábor', trade: this.tradeName(p.trade_key), city: p.city || '',
        marza: this.marzaText(p),
        // Čo chýba: najprv to, čo bráni spusteniu, potom inzerát.
        missing: !open ? '' : !pr.ready ? `Doplňte: ${String(pr.next.title || '').toLowerCase()}`
          : noAds ? 'Nebeží žiadny inzerát' : '',
        hot: late,
      };
    },

    /** Konfigurácia zoznamu náborov pre `DataList`. */
    listConfig(rows) {
      const L = DanubraDataList;
      const ORDER = ['active', 'draft', 'paused', 'done', 'cancelled'];
      const dni = (n) => `${n} ${Shell.plural(n, 'deň', 'dni', 'dní')}`;
      const termCell = (r) => {
        if (!r.p.start_date) return r.open ? '<span class="dl-note is-amber">nástup chýba</span>' : '';
        let note = '';
        if (r.open && !r.full) {
          if (r.sp && r.sp.late) note = `<span class="dl-note is-red">nestihne sa — ľudia ${UI.esc(L.fmtDay(r.sp.ready, { year: false }))}</span>`;
          else if (r.left < 0) note = `<span class="dl-note is-red">nástup bol pred ${dni(-r.left)}</span>`;
          else if (r.left === 0) note = '<span class="dl-note is-red">nástup dnes</span>';
          else note = `<span class="dl-note ${r.left <= 7 ? 'is-amber' : 'is-mute'}">o ${dni(r.left)}</span>`;
        }
        return `<span class="dl-two"><b>${L.fmtDay(r.p.start_date)}</b>${note}</span>`;
      };
      const peopleCell = (r) => {
        const pct = r.need ? Math.min(100, Math.round(100 * r.done / r.need)) : 0;
        return `<span class="pl-people">
          <span><b class="${r.full ? 't-ok' : ''}">${r.done} z ${r.need || '?'}</b> nabraných</span>
          <span class="pl-prog"><i style="width:${pct}%"${r.full ? ' class="is-ok"' : ''}></i></span>
          ${r.inProc ? `<small>${r.inProc} v procese</small>` : ''}</span>`;
      };
      const adsCell = (r) => {
        if (!r.ads.length) return r.open ? '<span class="dl-note is-mute">žiadny</span>' : '';
        return `<span class="dl-two"><b>${r.running.length} ${Shell.plural(r.running.length, 'beží', 'bežia', 'beží')}</b>${
          r.ads.length > r.running.length ? `<small>z ${r.ads.length}</small>` : ''}</span>`;
      };
      return {
        id: 'nabor', storageKey: 'nabor', label: 'Náborové plány',
        noun: ['nábor', 'nábory', 'náborov'],
        rows,
        rowClick: (r) => Hire.detail(r.id),
        rowClass: (r) => (r.hot ? 'is-hot' : r.missing ? 'is-warn' : !r.open ? 'is-muted' : ''),
        rowLabel: (r) => `Nábor ${r.title}`,
        rowActions: [{ ico: 'chevron', label: 'Otvoriť nábor', run: (r) => Hire.detail(r.id) }],
        columns: [
          { key: 'nazov', label: 'Nábor', width: 'minmax(180px, 1.6fr)', mobile: 'title',
            render: (r) => `<span class="dl-title"><b>${UI.esc(r.title)}</b>${[r.trade !== '—' ? r.trade : '', r.city]
              .filter(Boolean).length ? `<small>${[r.trade !== '—' ? r.trade : '', r.city].filter(Boolean).map(UI.esc).join(' · ')}</small>` : ''}</span>`,
            sortValue: (r) => r.title, sortLabel: 'Názov' },
          { key: 'zakazka', label: 'Zákazka', width: 'minmax(110px, .9fr)',
            render: (r) => (r.sub ? Danubra.link('subcontract', r.sub.id, r.sub.title || r.sub.contract_number)
              : r.open ? '<span class="dl-note is-mute">do zásoby</span>' : ''),
            sortValue: (r) => (r.sub ? r.sub.title : null) },
          { key: 'ludia', label: 'Ľudia', width: '124px', mobileLabel: 'ľudia',
            tip: 'Koľkých z koľkých už máme (kandidáti v stave Pripravený alebo Nasadený) a koľkí sú ešte v procese.',
            render: peopleCell, sortValue: (r) => (r.need ? r.done / r.need : null) },
          { key: 'termin', label: 'Nástup', width: '124px', mobileLabel: 'nástup',
            tip: 'Deň nástupu a koľko do neho zostáva. Červené: podľa plánu po týždňoch sa to nestihne, alebo je termín už za nami.',
            render: termCell, sortValue: (r) => r.p.start_date },
          { key: 'inzeraty', label: 'Inzeráty', width: '84px', mobileLabel: 'inzeráty',
            render: adsCell, sortValue: (r) => r.running.length, sortDir: -1 },
          { key: 'marza', label: 'Sadzba · marža', width: '124px', hideBelow: 1240,
            render: (r) => (r.p.offer_rate ? `<span class="dl-two"><b>${UI.esc(String(r.p.offer_rate).replace('.', ','))} €/h</b>${
              r.marza ? `<small class="${r.marza.ok ? 't-ok' : 't-bad'}">marža ${UI.esc(r.marza.text)}</small>` : ''}</span>` : ''),
            sortValue: (r) => Number(r.p.offer_rate) || null, sortDir: -1 },
          { key: 'stav', label: 'Stav', width: '100px', mobile: 'badge',
            render: (r) => this.badge(r.p.status), sortValue: (r) => ORDER.indexOf(r.p.status) },
          { key: 'chyba', label: 'Čo chýba', width: 'minmax(120px, 1fr)', mobile: 'line',
            render: (r) => (r.missing ? `<span class="dl-note ${r.pr.ready ? 'is-amber' : 'is-red'}">${Icon('alert', 12)} ${UI.esc(r.missing)}</span>`
              : r.open ? `<span class="dl-ok">${Icon('check', 13)} nič</span>` : ''),
            // Čo horí hore: nestíha termín, potom čo nemá doplnené alebo
            // nemá inzerát, potom podľa nástupu; uzavreté na koniec.
            sortValue: (r) => [r.open ? 0 : 1, r.late ? 0 : 1, r.missing ? 0 : 1, r.p.start_date || '9999-12-31', r.title],
            sortLabel: 'Čo horí' },
        ],
        sort: { key: 'chyba', dir: 1 },
        sorts: [{ key: 'vytvoreny', label: 'Naposledy založený', value: (r) => r.p.created_at, dir: -1 }],
        groups: [{ key: 'stav', label: 'Stav', value: (r) => r.p.status || 'draft',
          labelOf: (k) => (STATUS[k] || STATUS.draft)[0],
          tone: (k) => ({ active: 'green', draft: 'gray', paused: 'amber', done: 'blue', cancelled: 'red' }[k] || 'gray'),
          order: ORDER }],
        filters: [
          { key: 'q', type: 'search', placeholder: 'Hľadať nábor, remeslo, mesto…',
            label: 'Hľadať názov náboru, remeslo, mesto alebo zákazku', fields: ['title', 'trade', 'city', 'sub.title'] },
          { key: 'stav', type: 'multi', label: 'Stav', value: (r) => r.p.status, default: this.OPEN.slice(),
            options: ORDER.map(k => [k, STATUS[k][0]]), sortOptions: false, allLabel: 'Všetky',
            presets: [{ label: 'Otvorené', value: this.OPEN.slice(), hint: 'Rozpracované, bežiace a pozastavené — bez uzavretých a zrušených' }] },
          { key: 'remeslo', type: 'select', label: 'Remeslo', value: (r) => r.p.trade_key,
            optionLabel: (v) => this.tradeName(v), emptyLabel: 'Bez remesla', allLabel: 'Všetky remeslá' },
          { key: 'zakazka', type: 'select', label: 'Zákazka', value: (r) => r.p.subcontract_id,
            optionLabel: (v, r) => (r && r.sub ? r.sub.title : 'Zákazka'), emptyLabel: 'Do zásoby', allLabel: 'Všetky zákazky' },
          { key: 'nestiha', type: 'toggle', label: 'Nestíha termín', test: (r) => r.late,
            hint: 'Otvorené nábory, pri ktorých podľa plánu po týždňoch nebudú ľudia k nástupu, alebo je termín už za nami a ľudí nie je dosť.' },
          { key: 'bezinz', type: 'toggle', label: 'Beží bez inzerátu', more: true, test: (r) => r.noAds,
            hint: 'Bežiaci nábor, ku ktorému dnes nebeží žiadny inzerát — nikto sa nemá na čo ozvať.' },
          { key: 'mesto', type: 'select', label: 'Mesto', more: true, value: 'city', allLabel: 'Všetky mestá' },
          { key: 'nastup', type: 'range-date', label: 'Nástup', more: true, field: 'p.start_date' },
        ],
        empty: { ico: 'zap', title: 'Žiadny nábor', sub: 'Nábor sa začína rozhodnutím: koho, koľko, kam a za koľko.',
          cta: `<button class="btn btn-primary" onclick="Hire.wizard()">${Icon('plus')} Nový nábor</button>` },
        export: {
          name: ['nabory'],
          columns: [
            ['Nábor', r => r.title], ['Remeslo', r => (r.trade === '—' ? '' : r.trade)], ['Mesto', r => r.city],
            ['Zákazka', r => (r.sub ? r.sub.title : '')], ['Stav', r => (STATUS[r.p.status] || STATUS.draft)[0]],
            ['Treba', r => r.need], ['Nabraní', r => r.done], ['V procese', r => r.inProc],
            ['Nástup', r => r.p.start_date], ['Ľudí mať do', r => r.p.deadline],
            ['Inzeráty bežia', r => r.running.length], ['Inzeráty spolu', r => r.ads.length],
            ['Sadzba €/h', r => r.p.offer_rate], ['Fakturujeme €/h', r => r.p.client_rate],
            ['Čo chýba', r => r.missing || (r.late ? 'nestíha termín' : '')],
          ],
        },
      };
    },

    /** Marža len vtedy, keď sú obe sadzby. Bez sadzby živnostníka by vyšla celá Nemcova. */
    marzaText(p) {
      if (!(Number(p.offer_rate) > 0) || !(Number(p.client_rate) > 0)) return null;
      const m = S.planMargin(p);
      return { text: `${m.marginPerHour} €/h · ${UI.pct(m.marginPct)}`, ok: m.marginPerHour > 0 };
    },

    card(p) {
      const pr = this.progress(p);
      const done = this.nabrani(p.id);
      const pct = p.headcount ? Math.min(100, Math.round(100 * done / p.headcount)) : 0;
      const marza = this.marzaText(p);
      const mine = this.candidates.filter(c => c.plan_id === p.id && !c.outcome).length;
      const fr = String(((p.analysis || {}).rate) || '').trim();
      const zhrnutieSadzba = fr && !fr.includes('[XX]') ? fr : '';
      return `<div class="pcard pcard-${UI.esc(p.status)}" role="button" tabindex="0" onclick="Hire.detail('${p.id}')">
        <div class="pcard-top">
          <b>${UI.esc(p.title)}</b>
          ${this.badge(p.status)}
        </div>
        <div class="pcard-sub">${[this.tradeName(p.trade_key) !== '—' ? this.tradeName(p.trade_key) : null,
          p.city].filter(Boolean).map(UI.esc).join(' · ') || '&nbsp;'}</div>
        <div class="pcard-prog">
          <span class="pcard-bar"><i style="width:${pct}%"></i></span>
          <span><b>${done} z ${p.headcount || '?'}</b> nabraných${mine ? ` · ${mine} v procese` : ''}</span>
        </div>
        <div class="pcard-meta">
          <span>${Icon('calendar', 13)} ${p.start_date ? `nástup ${UI.date(p.start_date)}` : '<em>nástup chýba</em>'}</span>
          <span>${Icon('euro', 13)} ${p.offer_rate ? `${p.offer_rate} €/h`
            // Rozsah „25–27 €" zo zhrnutia nie je jedno číslo, ale je to údaj.
            : (zhrnutieSadzba ? `${UI.esc(zhrnutieSadzba)} <span class="pcard-note">(zo zhrnutia)</span>`
              : '<em>sadzba pre živnostníka chýba</em>')}${
            marza ? ` · marža <b class="${marza.ok ? 't-ok' : 't-bad'}">${marza.text}</b>` : ''}</span>
          <span>${Icon('doc', 13)} ${p.analyzed_at ? `podklady ${UI.date(p.analyzed_at)}` : '<em>bez podkladov</em>'}</span>
        </div>
        ${pr.ready ? '' : `<div class="pcard-warn">${Icon('alert', 12)} Doplňte: ${UI.esc(pr.next.title.toLowerCase())}</div>`}
      </div>`;
    },

    // ── Čo treba teraz ────────────────────────────────────────────────────
    // Nábor bol rozsypaný na šesť položiek v menu a kto naberal, musel
    // vedieť, na ktorej má byť. Toto je to jedno miesto: nie zoznam všetkého,
    // ale zoznam toho, čo sa dá spraviť v najbližšej hodine.

    /** Kto čaká na prvý kontakt. Cieľ je ozvať sa do desiatich minút. */
    waiting() {
      return this.candidates
        .filter(c => !c.outcome && !c.first_contact_at)
        .sort((a, b) => String(a.received_at || '').localeCompare(String(b.received_at || '')));
    },

    /** Kto je po hovore a čaká na doklady alebo rozhodnutie. */
    inProcess() {
      return this.candidates.filter(c => !c.outcome
        && c.first_contact_at && !['placed', 'ready'].includes(c.status));
    },

    minutesSince(iso) {
      if (!iso) return null;
      return Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    },

    todoHtml() {
      const cakaju = this.waiting();
      const rozrobeni = this.inProcess();
      if (!cakaju.length && !rozrobeni.length) {
        return `<div class="card card-pad" style="margin-bottom:16px;">
          <div class="card-title">Čo treba teraz${Help.btn('card.hiring.now', { size: 13 })}</div>
          <p style="font-size:13px;color:var(--ink-sub);margin:6px 0 0;">
            Nikto nečaká na hovor ani na doklady. Keď sa niekto ozve na inzerát,
            objaví sa tu.</p>
        </div>`;
      }

      const row = (c, akcia) => {
        const min = this.minutesSince(c.received_at);
        return `<div class="list-row" style="align-items:center;">
          <span class="dot ${min != null && min > 10 ? 'red' : 'amber'}"></span>
          <span style="flex:1;font-size:13px;min-width:0;">
            <strong>${UI.esc(c.full_name)}</strong>
            ${c.profession ? `<span style="color:var(--ink-mute);"> · ${
              UI.esc(this.tradeName(c.profession))}</span>` : ''}
            <span style="display:block;color:var(--ink-mute);font-size:12px;">
              ${this.adTitle(c)}${min != null
                ? ` · čaká ${min < 60 ? `${min} min` : `${Math.round(min / 60)} h`}` : ''}</span>
          </span>
          ${akcia}
        </div>`;
      };

      return `<div class="card card-pad" style="margin-bottom:16px;">
        <div class="card-head">
          <div class="card-title">Čo treba teraz${Help.btn('card.hiring.now', { size: 13 })}</div>
          ${cakaju.length ? UI.badge(`${cakaju.length} čaká na hovor`,
            cakaju.some(c => (this.minutesSince(c.received_at) || 0) > 10) ? 'red' : 'amber') : ''}
        </div>
        ${cakaju.slice(0, 6).map(c => row(c,
          `<button class="btn btn-primary btn-sm" onclick="Guide.continueCall('${c.id}')">
             ${Icon('phone', 14)} Zavolať</button>`)).join('')}
        ${cakaju.length > 6 ? `<div style="font-size:12px;color:var(--ink-mute);margin:4px 0 8px;">
          a ďalších ${cakaju.length - 6}</div>` : ''}
        ${rozrobeni.length ? `
          <div class="form-section" style="margin-top:12px;">Rozrobení — čakajú na doklady alebo rozhodnutie</div>
          ${rozrobeni.slice(0, 5).map(c => row(c,
            `<button class="btn btn-outline btn-sm" onclick="Cand.detail('${c.id}')">Otvoriť</button>`)).join('')}
          ${rozrobeni.length > 5 ? `<div style="font-size:12px;color:var(--ink-mute);">
            a ďalších ${rozrobeni.length - 5}</div>` : ''}` : ''}
      </div>`;
    },

    adTitle(c) {
      const a = (this.ads || []).find(x => x.id === c.ad_id);
      if (a) return UI.esc(a.title);
      return c.source ? UI.esc(DanubraAds.channelLabel(c.source)) : 'bez inzerátu';
    },

    /** Ktoré inzeráty bežia a čo z nich prišlo. */
    adsHtml() {
      const bezia = (this.ads || []).filter(a => a.active !== false);
      if (!bezia.length) {
        return `<div class="card card-pad" style="margin-bottom:16px;">
          <div class="card-head"><div class="card-title">Inzeráty${Help.btn('card.hiring.ads', { size: 13 })}</div>
            <button class="btn btn-outline btn-sm" onclick="Danubra.go('ads')">
              ${Icon('plus', 14)} Pridať inzerát</button></div>
          <p style="font-size:13px;color:var(--ink-sub);margin:6px 0 0;">
            Nebeží žiadny inzerát. Bez neho sa nikto neozve — a hovor sa nemá
            na čo odvolať, keď sa o mesiac rieši, čo sme sľúbili.</p>
        </div>`;
      }
      const rows = DanubraAds.funnel(this.candidates, bezia).filter(r => r.kind === 'ad');
      const max = Math.max(1, ...rows.map(r => r.total));
      const bezOzvania = bezia.filter(a => !rows.some(r => r.key === `ad:${a.id}`));

      return `<div class="card card-pad" style="margin-bottom:16px;">
        <div class="card-head">
          <div class="card-title">Bežiace inzeráty (${bezia.length})</div>
          <button class="btn btn-ghost btn-sm" onclick="Danubra.go('ads')">Všetky</button>
        </div>
        ${rows.map(r => `<div class="list-row" style="align-items:center;">
          <span style="flex:0 0 200px;font-size:13px;min-width:0;">
            <strong>${UI.esc(r.label)}</strong>
            <span style="display:block;color:var(--ink-mute);font-size:11.5px;">${UI.esc(r.sub || '')}</span>
          </span>
          <span style="flex:1;"><span class="stay-bar" style="display:block;">
            <span class="stay-fill" style="display:block;width:${
              Math.round((r.total / max) * 100)}%;background:var(--brand);"></span></span></span>
          <span style="font-size:12.5px;color:var(--ink-sub);white-space:nowrap;">
            ${r.total} ${Shell.plural(r.total, 'ozval sa', 'ozvali sa', 'ozvalo sa')}
            · nastúpili ${r.placed}</span>
        </div>`).join('')}
        ${bezOzvania.length ? `<div style="font-size:12.5px;color:var(--ink-mute);margin-top:6px;">
          ${bezOzvania.length === 1 ? 'Jeden inzerát beží a zatiaľ sa naň nikto neozval'
            : `${bezOzvania.length} inzeráty bežia a zatiaľ sa na ne nikto neozval`}:
          ${bezOzvania.slice(0, 3).map(a => UI.esc(a.title)).join(', ')}.</div>` : ''}
      </div>`;
    },

    /** Kam sa odtiaľto chodí. Zvyšok náboru nezmizol, len už nie je roztrúsený. */
    elsewhereHtml() {
      const odkaz = (route, ikona, nadpis, popis) => `
        <button class="card card-pad nav-card" onclick="Danubra.go('${route}')">
          <span class="nav-card-ico">${Icon(ikona, 18)}</span>
          <span><b>${nadpis}</b><em>${popis}</em></span>
        </button>`;
      return `<div class="form-section">Kam ďalej</div>
        <div class="cards">
          ${odkaz('candidates', 'user', 'Kandidáti', 'celý zoznam a ich postup')}
          ${odkaz('ads', 'marketing', 'Inzeráty', 'čo beží a čo sme v nich sľúbili')}
          ${odkaz('trades', 'wrench', 'Príručka remesiel', 'naučte sa remeslo a vyskúšajte sa')}
          ${odkaz('recruiting', 'note', 'Zápisy z hovorov', 'čo sme komu sľúbili')}
        </div>`;
    },

    row(p) {
      const pr = this.progress(p);
      const m = S.planMargin(p);
      const mine = this.candidates.filter(c => c.plan_id === p.id);
      const done = mine.filter(c => ['ready', 'placed'].includes(c.status)).length;
      return `<div class="list-row" role="button" tabindex="0" onclick="Hire.detail('${p.id}')" style="align-items:flex-start;">
        <span class="dot ${p.status === 'active' ? 'green' : p.status === 'paused' ? 'amber' : ''}" style="margin-top:5px;"></span>
        <span style="flex:1;font-size:13px;">
          <strong>${UI.esc(p.title)}</strong>
          <span style="color:var(--ink-mute);"> · ${this.tradeName(p.trade_key)} × ${p.headcount}</span>
          <span style="display:block;color:var(--ink-mute);font-size:12px;">
            ${p.city ? UI.esc(p.city) + ' · ' : ''}${p.start_date ? 'nástup ' + UI.date(p.start_date) + ' · ' : ''}
            ${this.marzaText(p) ? `marža ${this.marzaText(p).text} · ` : ''}${done}/${p.headcount} ľudí
            ${pr.ready ? '' : ` · ${Icon('alert', 11)} chýba: ${pr.next.title.toLowerCase()}`}</span>
        </span>
        ${this.badge(p.status)}
      </div>`;
    },

    // ── Sprievodca ────────────────────────────────────────────────────────
    // `preset` (voliteľné, len pri novom nábore) = predvyplnené polia, napr.
    // zo zákazky („Hľadať nových ľudí" → Sub.hireFor).
    wizard(id, step, preset) {
      this.editing = id ? { ...this.plans.find(p => p.id === id) } : {
        title: '', trade_key: '', headcount: 1, skill_level: 'fachwerker', legal_form: 'szco',
        country: 'DE', accommodation_provided: true, transport_provided: false,
        advance_possible: false, channels: [], status: 'draft', step: 1,
        ...(preset || {}),
      };
      this.step = step || this.editing.step || 1;
      UI.modal(id ? 'Nábor krok za krokom' : 'Nový nábor', this.wizardHtml(), { wide: true });
    },

    wizardHtml() {
      const p = this.editing;
      const pr = this.progress(p);
      const steps = S.PLAN_STEPS;
      return `
        <div class="pillbar" style="margin-bottom:16px;flex-wrap:wrap;">
          ${steps.map(s => {
            const st = pr.steps.find(x => x.step === s.step);
            return `<button type="button" class="pill${this.step === s.step ? ' active' : ''}"
              onclick="Hire.goStep(${s.step})">${st.done ? Icon('check', 12) : `${s.step}.`} ${s.title}</button>`;
          }).join('')}
        </div>
        <div id="wiz-body">${this.stepHtml()}</div>
        <div class="modal-actions" id="wiz-nav">${this.wizNav()}</div>`;
    },

    /**
     * Päta sprievodcu. Je mimo formulára kroku, aby bola priamo v tele okna
     * ako v každom inom okne (a na počítači sa prilepila dole). Tlačidlá
     * formulár neodosielajú — krok sa číta cez `_collect()`.
     */
    wizNav() {
      const n = this.step;
      const back = n > 1 ? n - 1 : null;
      const last = n >= S.PLAN_STEPS.length;
      return `
        <span style="align-self:center;display:inline-flex;">${UI.tip('Uložiť rozpracované: nábor sa uloží ako Rozpracovaný a pri hovoroch sa ešte neponúka. Spustiť nábor: stav Beží. Spustiť sa dá, až keď je všetkých päť krokov vyplnených a sadzba nie je pod minimálnou mzdou.')}</span>
        <button type="button" class="btn btn-ghost" onclick="UI.closeModal()">Zrušiť</button>
        ${back ? `<button type="button" class="btn btn-outline" onclick="Hire.goStep(${back})">Predchádzajúci krok</button>` : ''}
        <button type="button" class="btn btn-outline" onclick="Hire.savePlan(false)">Uložiť rozpracované</button>
        ${last
          ? `<button type="button" class="btn btn-primary" onclick="Hire.savePlan(true)">${Icon('zap')} Spustiť nábor</button>`
          : `<button type="button" class="btn btn-primary" onclick="Hire.goStep(${n + 1})">Ďalej ${Icon('chevron', 14)}</button>`}`;
    },

    goStep(n) {
      this._collect();
      this.step = n;
      const b = document.getElementById('wiz-body');
      if (b) b.innerHTML = this.stepHtml();
      const nav = document.getElementById('wiz-nav');
      if (nav) nav.innerHTML = this.wizNav();
      document.querySelectorAll('#ui-modal .pill').forEach((el, i) =>
        el.classList.toggle('active', i === n - 1));
    },

    /** Prečíta, čo je vo formulári kroku, aby sa nič nestratilo pri preklikaní. */
    _collect() {
      const f = document.getElementById('wiz-form');
      if (!f) return;
      const d = UI.formData(f);
      const num = k => (d[k] === '' || d[k] == null ? null : Number(d[k]));
      const p = this.editing;
      if ('title' in d) p.title = d.title;
      if ('trade_key' in d) p.trade_key = d.trade_key;
      if ('headcount' in d) p.headcount = num('headcount') || 1;
      if ('skill_level' in d) p.skill_level = d.skill_level;
      if ('legal_form' in d) p.legal_form = d.legal_form;
      if ('subcontract_id' in d) p.subcontract_id = d.subcontract_id || null;
      if ('city' in d) p.city = d.city;
      if ('country' in d) p.country = d.country;
      if ('start_date' in d) p.start_date = d.start_date || null;
      if ('deadline' in d) p.deadline = d.deadline || null;
      if ('offer_rate' in d) p.offer_rate = num('offer_rate');
      if ('client_rate' in d) p.client_rate = num('client_rate');
      if ('budget' in d) p.budget = num('budget');
      if ('accommodation_provided' in d) p.accommodation_provided = !!d.accommodation_provided;
      if ('transport_provided' in d) p.transport_provided = !!d.transport_provided;
      if ('advance_possible' in d) p.advance_possible = !!d.advance_possible;
      if ('ad_text' in d) p.ad_text = d.ad_text;
      if ('notes' in d) p.notes = d.notes;
      const ch = [...(f.querySelectorAll('input[data-channel]:checked') || [])].map(x => x.dataset.channel);
      if (f.querySelector('input[data-channel]')) p.channels = ch;
    },

    stepHtml() {
      const p = this.editing;
      const t = this.trade(p.trade_key);

      if (this.step === 1) {
        return `<form id="wiz-form" onsubmit="return false;">
          <div class="form-grid">
            ${UI.field('trade_key', 'Aké remeslo', { value: p.trade_key, required: true, add: 'trade',
              options: [['', '— vyberte remeslo —'], ...this.trades.map(t => [t.key, t.name_sk])] })}
            ${UI.field('headcount', 'Koľko ľudí', { type: 'number', value: p.headcount || 1 })}
            ${UI.field('skill_level', 'Zaradenie', { value: p.skill_level, options: [
              ['werker', 'Werker (LG1) — pomocné práce'], ['fachwerker', 'Fachwerker (LG2) — remeselník']], tip: 'Podľa nemeckej stavebnej tarify. Werker (mzdová skupina LG1) = pomocník na jednoduché práce. Fachwerker (LG2) = vyučený remeselník, ktorý robí samostatne. Od skupiny závisí minimálna sadzba.' })}
            ${UI.field('legal_form', 'Forma spolupráce', { value: p.legal_form === 'employee' ? 'szco' : p.legal_form, options: [['szco', 'Živnostník (fakturuje nám)'], ['sro', 's.r.o. — firma (fakturuje nám)']], tip: 'Ako bude človek s nami spolupracovať. Živnostník = fyzická osoba so živnosťou (SZČO), s.r.o. = jeho vlastná firma. V oboch prípadoch nám za prácu fakturuje — nie je to zamestnanec.' })}
            <div class="fld-full">${UI.field('title', 'Ako si nábor pomenujem', { value: p.title,
              placeholder: 'napr. Sadrokartón München — marec' })}</div>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-outline btn-sm"
              onclick="Hire.reloadTrade()">${Icon('repeat')} Načítať príručku k remeslu</button>
            ${UI.tip('Ukáže pod formulárom, čo o vybranom remesle vieme: čo robí, aké sadzby sú bežné a podľa čoho spoznáte, že to nerobil. Nič sa tým neukladá.')}
          </div>
          <div id="trade-card">${this.tradeCard(t)}</div>
        </form>`;
      }

      if (this.step === 2) {
        return `<form id="wiz-form" onsubmit="return false;">
          <div class="form-grid">
            ${UI.field('subcontract_id', 'Na ktorú zákazku', { value: p.subcontract_id || '', add: 'subcontract',
              tip: 'Zákazka = dohodnutá práca pre konkrétneho odberateľa na konkrétnej stavbe. Ak ešte nie je, nechajte „do zásoby" — naberáme dopredu a priradí sa neskôr.',
              options: [['', '— zatiaľ do zásoby —'], ...this.subcontracts.map(s =>
                [s.id, `${s.contract_number ? s.contract_number + ' · ' : ''}${s.title}${s.site_city ? ' · ' + s.site_city : ''}`])] })}
            ${UI.field('city', 'Mesto', { value: p.city, required: true, placeholder: 'München' })}
            ${UI.field('country', 'Krajina', { value: p.country || 'DE', options: [['DE', 'Nemecko'], ['AT', 'Rakúsko'], ['SK', 'Slovensko']] })}
            ${UI.field('start_date', 'Nástup', { type: 'date', value: p.start_date,
              tip: 'Deň, keď majú ľudia začať robiť na stavbe. Objaví sa v inzeráte.' })}
            ${UI.field('deadline', 'Dokedy musím mať ľudí', { type: 'date', value: p.deadline,
              tip: 'Do kedy majú byť ľudia nabraní a s papiermi hotovými. Zvyčajne pár dní pred nástupom, aby bola rezerva.' })}
          </div>
          <div class="form-section">Čo im ponúkam navyše</div>
          <div class="chk-row">
            ${UI.field('accommodation_provided', '', { type: 'checkbox', value: p.accommodation_provided, placeholder: 'Ubytovanie zabezpečíme',
              tip: 'Zaškrtnite, ak ubytovanie pri stavbe zariadime my. Napíše sa do inzerátu a pri telefonáte sa ukáže ako „ubytovanie platíme".' })}
            ${UI.field('transport_provided', '', { type: 'checkbox', value: p.transport_provided, placeholder: 'Doprava zabezpečená',
              tip: 'Zaškrtnite, ak sa o cestu na stavbu postaráme my (odvoz, auto). Inak si cestu rieši každý sám.' })}
            ${UI.field('advance_possible', '', { type: 'checkbox', value: p.advance_possible, placeholder: 'Možná záloha pred prvou výplatou',
              tip: 'Záloha = časť peňazí vyplatená skôr, než človek dostane prvú riadnu platbu za odpracované hodiny. Zaškrtnite len vtedy, keď ju naozaj dáte.' })}
          </div>
          <div class="regimebox">Ubytovanie je najsilnejší argument v inzeráte — ľudia sa boja, že skončia
          v aute. Ak ho máte, patrí do prvých troch riadkov.</div>
        </form>`;
      }

      if (this.step === 3) {
        const m = S.planMargin(p);
        const wage = S.checkOfferRate(p, t);
        return `<form id="wiz-form" onsubmit="return false;">
          <div class="form-grid">
            ${UI.field('offer_rate', 'Čo ponúkam človeku €/h', { type: 'number', value: p.offer_rate,
              placeholder: t ? `${t.rate_worker_min}–${t.rate_worker_max}` : '',
              tip: 'Koľko zaplatíme živnostníkovi za jednu jeho odpracovanú hodinu, bez DPH. Toto číslo bude v inzeráte. Nesmie byť pod minimálnou mzdou pre jeho mzdovú skupinu.' })}
            ${UI.field('client_rate', 'Čo fakturujem odberateľovi €/h', { type: 'number', value: p.client_rate,
              placeholder: t ? `${t.rate_client_min}–${t.rate_client_max}` : '',
              tip: 'Koľko nám nemecký odberateľ zaplatí za jednu hodinu práce tohto človeka, bez DPH. Ľuďom sa neukazuje.' })}
            ${UI.field('budget', 'Rozpočet na reklamu €', { type: 'number', value: p.budget,
              tip: 'Koľko eur celkovo chcete na tento nábor minúť za platené inzeráty (napr. Facebook). Len na zapísanie, appka nič neplatí.' })}
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-outline btn-sm" onclick="Hire.recalc()">${Icon('repeat')} Prepočítať</button>
            ${UI.tip('Po zmene sadzieb kliknite, aby sa čísla nižšie (náklad, marža, mesačne) prepočítali. Nič sa tým neukladá.')}
          </div>
          <div id="margin-box">${this.marginBox(p, m, wage, t)}</div>
        </form>`;
      }

      if (this.step === 4) {
        const qs = this.questionsFor(p.trade_key);
        const hidden = qs.filter(q => q.kind === 'hidden');
        return `<form id="wiz-form" onsubmit="return false;">
          <div class="regimebox">Toto je scenár, podľa ktorého sa budete pýtať. ${qs.length} otázok,
          z toho <strong>${hidden.length} overovacích</strong> — tie znejú ako bežná odborná otázka,
          ale kandidát netuší, že sa nimi preveruje, či remeslo naozaj robil. Odpovede sa dajú overiť
          a pripraviť sa na ne z inzerátu nedá.${UI.tip('Druhy otázok: odborná = vie remeslo? overovacia = nenápadne preverí, či to naozaj robil. Právna = papiere a živnosť. Logistika = kedy a ako príde. Motivácia = prečo chce ísť. Kľúčová = najdôležitejšia, najviac pohne skóre.')}</div>
          ${qs.length === 0
            ? `<div class="warnbox" style="margin-top:12px;">${Icon('alert', 14)}
                Najprv vyberte remeslo v prvom kroku.</div>`
            : this.questionsPreview(qs)}
          <div class="btn-row">
            <button type="button" class="btn btn-outline btn-sm"
              onclick="UI.closeModal();Danubra.go('trades')">${Icon('wrench')} Upraviť otázky v príručke</button>
          </div>
        </form>`;
      }

      // krok 5
      const text = p.ad_text || (t ? S.adText(p, t) : '');
      return `<form id="wiz-form" onsubmit="return false;">
        <div class="form-section">Kde to zverejním${UI.tip('Zaškrtnite, kam inzerát dáte. Appka nič nezverejňuje sama — zaškrtnutie je len zápis, kde inzerát beží.')}</div>
        <div class="chk-row">
          ${CHANNELS.map(([k, label]) => `<label class="chk">
            <input type="checkbox" data-channel="${k}" ${(p.channels || []).includes(k) ? 'checked' : ''}> ${label}</label>`).join('')}
        </div>
        ${UI.field('ad_text', 'Text inzerátu', { type: 'textarea', rows: 14, value: text })}
        <div class="btn-row">
          <button type="button" class="btn btn-outline btn-sm" onclick="Hire.regenAd()">${Icon('repeat')} Vygenerovať znova</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="Hire.copyAd()">${Icon('copy')} Skopírovať</button>
          ${UI.tip('Vygenerovať znova: text inzerátu sa napíše nanovo z údajov v krokoch 1–3. Čo ste v ňom ručne upravili, sa prepíše. Skopírovať: text sa vloží do schránky, aby ste ho mohli vložiť na Facebook či Bazoš.')}
        </div>
        <div class="regimebox">Odporúčania sú najlacnejší kanál a prinášajú ľudí, ktorí zostanú.
        Ak ste ho nezaškrtli, zvyčajne je to premárnená príležitosť — opýtajte sa svojich ľudí.</div>
      </form>`;
    },

    tradeCard(t) {
      if (!t) return '';
      const list = (label, arr) => (arr && arr.length)
        ? `<div style="margin-top:8px;"><b style="font-size:12px;color:var(--ink-sub);">${label}</b>
           <ul style="margin:4px 0 0 18px;font-size:12.5px;color:var(--ink-sub);">
           ${arr.map(x => `<li>${UI.esc(x)}</li>`).join('')}</ul></div>` : '';
      return `
        <div class="form-section">Čo mám o remesle vedieť</div>
        ${t.regulated ? `<div class="warnbox">${Icon('alert', 14)} ${UI.esc(t.legal_note || 'Regulované remeslo.')}</div>` : ''}
        <div class="notebox">${UI.esc(t.summary || '')}</div>
        <div class="kv" style="margin-top:10px;">
          <div><span>Nemecky</span><strong>${UI.esc(t.name_de || '—')}</strong></div>
          <div><span>Mzdová skupina${UI.tip('Lohngruppe — zaradenie podľa nemeckej stavebnej tarify (LG1 pomocník, LG2 vyučený). Určuje minimálnu hodinovú sadzbu, pod ktorú sa nesmie ísť.')}</span><strong>${UI.esc(t.lohngruppe || '—')}</strong></div>
          <div><span>Pýta si${UI.tip('Bežné rozpätie, koľko si ľudia v tomto remesle pýtajú za hodinu, bez DPH.')}</span><strong>${t.rate_worker_min}–${t.rate_worker_max} €/h</strong></div>
          <div><span>Fakturujeme${UI.tip('Bežné rozpätie, koľko za hodinu tohto remesla fakturujeme nemeckému odberateľovi, bez DPH.')}</span><strong>${t.rate_client_min}–${t.rate_client_max} €/h</strong></div>
        </div>
        ${list('Čo na stavbe robí', t.work_scope)}
        ${list('S čím pracuje', t.materials)}
        ${list('Vlastné náradie', t.tools)}
        ${list('Musí doložiť', t.certificates)}
        ${list('Podľa čoho spoznám, že to nerobil', t.red_flags)}
        ${t.daily_output ? `<div class="regimebox" style="margin-top:10px;">
          <b>Reálny denný výkon:</b> ${UI.esc(t.daily_output)}</div>` : ''}`;
    },

    marginBox(p, m, wage, t) {
      return `
        ${!wage.ok && wage.message ? `<div class="warnbox" style="margin-top:12px;">
          ${Icon('alert', 14)} ${UI.esc(wage.message)}</div>` : ''}
        <div class="kpi-grid" style="margin-top:12px;">
          <div class="kpi"><div class="kpi-label">Náklad na hodinu${UI.tip('Koľko nás stojí jedna hodina tohto človeka. Pri živnostníkovi a s.r.o. je to presne sadzba, ktorú mu ponúkame.')}</div>
            <div class="kpi-value">${m.costPerHour || 0} €</div>
            <div class="kpi-delta">${p.legal_form === 'sro' ? 'fakturuje firma (s.r.o.)' : 'fakturuje živnostník'}</div></div>
          <div class="kpi"><div class="kpi-label">Marža na hodinu${UI.tip('Čo fakturujeme odberateľovi mínus náš náklad, za jednu hodinu. Percento je z fakturovanej sumy. Pod 15 % appka varuje.')}</div>
            <div class="kpi-value" style="color:${m.marginPerHour > 0 ? 'var(--green)' : 'var(--red)'};">
              ${m.marginPerHour} €</div>
            <div class="kpi-delta">${UI.pct(m.marginPct)}</div></div>
          <div class="kpi"><div class="kpi-label">Mesačne z tohto náboru${UI.tip('Hrubý odhad: marža na hodinu × počet ľudí × 174 hodín (približne jeden mesiac plnej práce). Ubytovanie, doprava a réžia v ňom nie sú odpočítané.')}</div>
            <div class="kpi-value">${m.monthlyMargin.toLocaleString('sk-SK')} €</div>
            <div class="kpi-delta">${p.headcount} × 174 h</div></div>
        </div>
        ${!m.healthy ? `<div class="warnbox" style="margin-top:12px;">${Icon('alert', 14)}
          Marža pod 15 % neuživí réžiu ani výpadok — pri jednom neodpracovanom týždni ste v mínuse.
          ${t ? `Pri tomto remesle sa bežne fakturuje ${t.rate_client_min}–${t.rate_client_max} €/h.` : ''}</div>`
          : `<div class="regimebox" style="margin-top:12px;">Marža je zdravá. Nezabudnite, že z nej
             ide ubytovanie, doprava a réžia — počítajte s 2–4 €/h navyše.</div>`}`;
    },

    questionsPreview(qs) {
      const KIND = { knowledge: ['odborná', 'blue'], hidden: ['overovacia', 'brand'],
        legal: ['právna', 'red'], logistics: ['logistika', 'gray'], motivation: ['motivácia', 'amber'] };
      return qs.map(q => {
        const k = KIND[q.kind] || KIND.knowledge;
        return `<div class="list-row" style="align-items:flex-start;">
          <span style="flex:1;font-size:13px;">
            <strong>${UI.esc(q.question_sk)}</strong>
            ${q.good_answer ? `<span style="display:block;color:var(--green);font-size:12px;margin-top:2px;">
              ${Icon('check', 12)} ${UI.esc(q.good_answer)}</span>` : ''}
            ${q.red_flag_answer ? `<span style="display:block;color:var(--red);font-size:12px;">
              ! ${UI.esc(q.red_flag_answer)}</span>` : ''}
          </span>
          ${UI.badge(k[0], k[1])}${q.weight >= 3 ? UI.badge('kľúčová', 'red') : ''}
        </div>`;
      }).join('');
    },

    reloadTrade() {
      this._collect();
      const box = document.getElementById('trade-card');
      if (box) box.innerHTML = this.tradeCard(this.trade(this.editing.trade_key));
      if (!this.editing.title && this.editing.trade_key) {
        const f = document.querySelector('#wiz-form [name=title]');
        if (f && !f.value) f.value = `${this.tradeName(this.editing.trade_key)} — ${new Date().toLocaleDateString('sk-SK', { month: 'long' })}`;
      }
    },

    recalc() {
      this._collect();
      const p = this.editing, t = this.trade(p.trade_key);
      const box = document.getElementById('margin-box');
      if (box) box.innerHTML = this.marginBox(p, S.planMargin(p), S.checkOfferRate(p, t), t);
    },

    regenAd() {
      this._collect();
      const t = this.trade(this.editing.trade_key);
      if (!t) return UI.toast('Najprv vyberte remeslo', 'err');
      const f = document.querySelector('#wiz-form [name=ad_text]');
      if (f) f.value = S.adText(this.editing, t);
    },

    copyAd() {
      const f = document.querySelector('#wiz-form [name=ad_text]');
      if (!f) return;
      navigator.clipboard?.writeText(f.value).then(
        () => UI.toast('Inzerát skopírovaný', 'ok'), () => UI.toast('Nepodarilo sa skopírovať', 'err'));
    },

    async savePlan(activate) {
      this._collect();
      const p = this.editing;
      if (!p.trade_key) { this.goStep(1); return UI.toast('Vyberte remeslo', 'err'); }
      if (!p.title) p.title = `${this.tradeName(p.trade_key)} — ${p.city || 'bez miesta'}`;

      if (activate) {
        const pr = this.progress(p);
        if (!pr.ready) { this.goStep(pr.next.step); return UI.toast(`Chýba: ${pr.next.title}`, 'err'); }
        const wage = S.checkOfferRate(p, this.trade(p.trade_key));
        if (!wage.ok) { this.goStep(3); return UI.toast(wage.message, 'err'); }
        p.status = 'active';
      }
      p.step = this.step;

      const payload = { ...p };
      delete payload.id; delete payload.created_at; delete payload.updated_at; delete payload.created_by;
      const res = p.id ? await DB.update('recruitment_plans', p.id, payload)
                       : await DB.insert('recruitment_plans', payload);
      if (res.error) return UI.toast('Chyba: ' + res.error.message, 'err');
      UI.closeModal();
      UI.toast(activate ? 'Nábor beží' : 'Uložené', 'ok');
      await this.load(); Danubra.renderRoute();
    },

    // ── Otvorený nábor ────────────────────────────────────────────────────
    /** Vstupný bod z celej appky. Neotvára okno — prepne obrazovku. */
    async detail(id) {
      if (!this.plans.find(x => x.id === id)) {
        if (!this.loaded) await this.load();
        if (!this.plans.find(x => x.id === id)) return UI.toast('Nenájdené', 'err');
      }
      this.openId = id;
      UI.closeModal();
      if (Danubra.route !== 'hiring') { Danubra.go('hiring'); return; }
      return Danubra.renderRoute();
    },

    closeProfile() {
      this.openId = null;
      Danubra.renderRoute();
    },

    /**
     * Celý nábor na jednom mieste: čísla, priebeh, zadanie, zhrnutie zákazky,
     * texty po kanáloch, obrázky, kde sme inzerovali a kandidáti z neho.
     */
    async profile(el, id) {
      const p = this.plans.find(x => x.id === id);
      if (!p) { this.openId = null; return UI.toast('Nenájdené', 'err'); }

      Danubra.setActions(`
        <button class="btn btn-ghost btn-sm" onclick="Hire.closeProfile()">${Icon('back', 15)} Späť</button>
        <button class="btn btn-outline btn-sm" onclick="Hire.wizard('${p.id}')">${Icon('edit', 14)} Upraviť</button>`);

      // Podklady sa dotiahnu až tu — v zozname náborov by to boli stovky
      // riadkov textu, ktoré nikto nevidí.
      if (!window.Kit) {
        el.innerHTML = Danubra.header(p.title, '', '', [p.title])
          + UI.empty('wrench', 'Podklady sa nenačítali', 'Skúste obnoviť stránku.');
        return;
      }
      if (Kit.planId !== id || !Kit.loaded) {
        el.innerHTML = Danubra.header(p.title, '', '', [p.title]) + UI.loading();
        await Kit.load(id);
        if (this.openId !== id) return;
      }

      const pr = this.progress(p);
      const m = S.planMargin(p);
      const mine = this.candidates.filter(c => c.plan_id === id);
      const sum = window.DanubraKit ? DanubraKit.summary(Kit.rowsFor()) : null;

      el.innerHTML = Danubra.header(p.title,
        [this.tradeName(p.trade_key), p.city, p.headcount ? `${p.headcount} ľudí` : null]
          .filter(Boolean).map(UI.esc).join(' · '), '', [p.title]) + `
        <div class="detail-head">${this.badge(p.status)}
          ${pr.ready ? UI.badge('pripravený', 'green')
            : UI.badge(`chýba ${pr.total - pr.done} z ${pr.total}`, 'amber')}${UI.tip('Koľko z piatich krokov náboru (koho, kam, za koľko, čo overím, kde zverejním) je vyplnených. Doplniť ich môžete cez „Upraviť".')}
          ${sum ? UI.badge(sum.text, sum.tone === 'ok' ? 'green' : sum.tone === 'warn' ? 'amber' : 'gray') : ''}
        </div>

        ${this.planNowHtml(p, mine)}

        <div class="kv">
          <div><span>Remeslo</span><strong>${this.tradeName(p.trade_key)}</strong></div>
          <div><span>Počet</span><strong>${p.headcount || '—'}</strong></div>
          <div><span>Kde</span><strong>${UI.esc(p.city || '—')}</strong></div>
          <div><span>Nástup</span><strong>${p.start_date ? UI.date(p.start_date) : '—'}</strong></div>
          <div><span>Ponúkame${UI.tip('Koľko platíme živnostníkovi za hodinu, bez DPH.')}</span><strong>${p.offer_rate || '—'} €/h</strong></div>
          <div><span>Fakturujeme${UI.tip('Koľko nám platí odberateľ za hodinu jedného človeka, bez DPH.')}</span><strong>${p.client_rate || '—'} €/h</strong></div>
          <div><span>Marža${UI.tip('Fakturujeme mínus Ponúkame, za jednu hodinu. Percento je z fakturovanej sumy.')}</span>${this.marzaText(p)
            ? `<strong style="color:${this.marzaText(p).ok ? 'var(--green)' : 'var(--red)'};">${this.marzaText(p).text}</strong>`
            : '<strong style="color:var(--ink-mute);font-weight:500;">— doplňte sadzbu pre živnostníka</strong>'}</div>
          <div><span>Kandidáti</span><strong>${mine.length}</strong></div>
        </div>
        ${this.planLineHtml(p)}

        ${this.callQuestionsHtml(p)}

        ${Kit.html(p)}

        ${mine.length ? `<div class="form-section">Kandidáti z tohto náboru</div>
          ${mine.map(c => `<div class="list-row" role="button" tabindex="0" onclick="Danubra.go('candidates');setTimeout(()=>Cand.detail('${c.id}'),300)">
            <span style="flex:1;font-size:13px;">${UI.esc(c.full_name)}</span>
            ${c.screening_score != null ? UI.badge(`${Math.round(c.screening_score)} %`,
              c.screening_verdict === 'strong' ? 'green' : c.screening_verdict === 'reject' ? 'red' : 'amber')
              : UI.badge('bez hovoru', 'gray')}
          </div>`).join('')}` : ''}

        <div style="display:flex;gap:8px;justify-content:flex-end;align-items:center;margin-top:18px;">
          ${UI.tip(p.status === 'active'
            ? 'Uzavrieť nábor: stav sa zmení na Uzavretý a pri telefonátoch sa už neponúka. Kandidáti ostanú. Archivovať: nábor zmizne zo zoznamov aj s podkladmi a textami, ale nič sa nemaže — admin ho vie vrátiť v Nastaveniach → Archív.'
            : 'Spustiť nábor: stav sa zmení na Beží a nábor sa ponúkne pri telefonátoch. Archivovať: nábor zmizne zo zoznamov aj s podkladmi a textami, ale nič sa nemaže — admin ho vie vrátiť v Nastaveniach → Archív.')}
          ${p.status === 'active'
            ? `<button class="btn btn-outline btn-sm" onclick="Hire.setStatus('${p.id}','done')">Uzavrieť nábor</button>`
            : `<button class="btn btn-outline btn-sm" onclick="Hire.setStatus('${p.id}','active')">Spustiť nábor</button>`}
          <button class="btn btn-danger btn-sm" onclick="Hire.del('${p.id}')">${Icon('archive', 14)} Archivovať</button>
        </div>`;
    },

    /**
     * Čo spraviť s týmto konkrétnym náborom. Na zozname náborov hovorí veta
     * o celom reťazci (`DanubraFlow`); tu ide o **jeden** nábor: či má
     * napísané zadanie, či z neho už niečo vzniklo a či niekto nečaká na
     * prvý hovor.
     */
    planNowHtml(p, mine) {
      const n = DanubraNow.plans({ plans: [p], candidates: mine || [] });
      const AKCIA = {
        call: { label: 'Zavolať kandidátovi', ico: 'phone',
          onclick: n.id ? `Danubra.open('candidate','${n.id}')` : '' },
        brief: { label: 'Napísať zadanie', ico: 'edit', onclick: 'Kit.focusBrief()' },
        analyze: { label: 'Pripraviť podklady', ico: 'zap',
          onclick: `Kit.analyze('${p.id}')` },
      };
      const a = AKCIA[n.key];
      // Volať kandidátovi má prednosť — plynie mu čas. Inak hovorí veta o podkladoch:
      // čo presne chýba a čo s tým (doplniť údaj, pregenerovať, vynechať, hotovo).
      if (n.key !== 'call' && window.Kit && window.DanubraKit && Kit.planId === p.id) {
        const krok = DanubraKit.nextStep(p, Kit.rowsFor());
        const akcia = Kit.stepAction(p, krok);
        return Shell.now({ title: krok.title, what: krok.what, why: krok.why || '', hot: !!krok.hot }, {
          label: 'Čo spraviť s týmto náborom', help: 'card.hire.plan',
          action: akcia,
          extra: krok.key === 'gaps' ? `<button class="btn btn-ghost btn-sm" style="margin-top:8px;" onclick="Kit.analyze('${p.id}', { regen: true })">${Icon('repeat', 14)} Radšej pregenerovať</button>` : '',
        });
      }
      return Shell.now(n, {
        label: 'Čo spraviť s týmto náborom', help: 'card.hire.plan',
        action: a && a.onclick ? a : null,
      });
    },

    // ── Staré okno (ponechané pre odkazy, ktoré ho ešte volajú) ───────────
    detailModal(id) {
      const p = this.plans.find(x => x.id === id);
      if (!p) return;
      const t = this.trade(p.trade_key);
      const pr = this.progress(p);
      const m = S.planMargin(p);
      const mine = this.candidates.filter(c => c.plan_id === id);

      UI.modal(p.title, `
        <div class="detail-head">${this.badge(p.status)}
          ${pr.ready ? UI.badge('pripravený', 'green') : UI.badge(`chýba ${pr.total - pr.done} z ${pr.total}`, 'amber')}</div>
        <div class="kv">
          <div><span>Remeslo</span><strong>${this.tradeName(p.trade_key)}</strong></div>
          <div><span>Počet</span><strong>${p.headcount}</strong></div>
          <div><span>Kde</span><strong>${UI.esc(p.city || '—')}</strong></div>
          <div><span>Nástup</span><strong>${p.start_date ? UI.date(p.start_date) : '—'}</strong></div>
          <div><span>Ponúkame</span><strong>${p.offer_rate || '—'} €/h</strong></div>
          <div><span>Fakturujeme</span><strong>${p.client_rate || '—'} €/h</strong></div>
          <div><span>Marža</span><strong style="color:${m.marginPerHour > 0 ? 'var(--green)' : 'var(--red)'};">
            ${m.marginPerHour} €/h · ${UI.pct(m.marginPct)}</strong></div>
          <div><span>Kandidáti</span><strong>${mine.length}</strong></div>
        </div>
        ${!pr.ready ? `<div class="warnbox">${Icon('alert', 14)}
          Ešte chýba: ${pr.steps.filter(s => !s.done).map(s => s.title.toLowerCase()).join(', ')}.</div>` : ''}
        <div class="form-section">Priebeh</div>
        ${pr.steps.map(s => `<div class="list-row">
          <span class="dot ${s.done ? 'green' : ''}"></span>
          <span style="flex:1;font-size:13px;">${s.step}. ${s.title}</span>
          ${s.done ? UI.badge('hotové', 'green') : UI.badge('chýba', 'gray')}</div>`).join('')}
        ${mine.length ? `<div class="form-section">Kandidáti z tohto náboru</div>
          ${mine.map(c => `<div class="list-row" role="button" tabindex="0" onclick="UI.closeModal();Danubra.go('candidates');setTimeout(()=>Cand.detail('${c.id}'),300)">
            <span style="flex:1;font-size:13px;">${UI.esc(c.full_name)}</span>
            ${c.screening_score != null ? UI.badge(`${Math.round(c.screening_score)} %`,
              c.screening_verdict === 'strong' ? 'green' : c.screening_verdict === 'reject' ? 'red' : 'amber') : UI.badge('bez skríningu', 'gray')}
          </div>`).join('')}` : ''}
        ${t ? this.tradeCard(t) : ''}
        <div class="modal-actions">
          <button class="btn btn-danger" onclick="Hire.del('${p.id}')">${Icon('archive', 14)} Archivovať</button>
          <button class="btn btn-ghost" onclick="UI.closeModal()">Zavrieť</button>
          ${p.status === 'active'
            ? `<button class="btn btn-outline" onclick="Hire.setStatus('${p.id}','done')">Uzavrieť</button>`
            : `<button class="btn btn-outline" onclick="Hire.setStatus('${p.id}','active')">Spustiť</button>`}
          <button class="btn btn-primary" onclick="Hire.wizard('${p.id}')">${Icon('edit')} Upraviť</button>
        </div>`, { wide: true });
    },

    async setStatus(id, status) {
      const { error } = await DB.update('recruitment_plans', id, { status });
      if (error) return UI.toast('Chyba: ' + error.message, 'err');
      const p = this.plans.find(x => x.id === id); if (p) p.status = status;
      UI.closeModal(); UI.toast('Uložené', 'ok'); Danubra.renderRoute();
    },

    async del(id) {
      if (!await UI.confirmArchive('Presunúť tento nábor do archívu? Podklady a texty k nemu sa archivujú spolu s ním.')) return;
      const { error } = await DB.archive('recruitment_plans', id);
      if (error) return UI.toast('Chyba: ' + error.message, 'err');
      UI.toast(UI.ARCHIVED, 'ok');
      this.plans = this.plans.filter(x => x.id !== id);
      if (this.openId === id) this.openId = null;
      UI.closeModal(); Danubra.renderRoute();
    },
  };

  window.Hire = Hire;
  Danubra.views.hiring = function (el) { return Hire.view(el); };
})();
