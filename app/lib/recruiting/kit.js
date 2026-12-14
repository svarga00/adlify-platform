// ============================================================================
// DANUBRA — podklady k náboru: kanály, bloky textov, prompty, čo ešte chýba
// ============================================================================
// Ku každému náboru vzniká jeden dokument: zhrnutie zákazky a potom texty na
// priame vloženie — web, Bazoš CZ, Bazoš SK, Facebook CZ, Facebook SK, platená
// reklama, voiceover a prompty na obrázky. Doteraz to žilo mimo appky, takže
// pri ďalšom nábore sa hľadalo, čo sa minule písalo a kam sa to dávalo.
//
// Táto knižnica popisuje **tvar toho dokumentu**: aké bloky ku ktorému kanálu
// patria, ktoré sú povinné a čo v nich ešte nie je doplnené. Texty samotné sú
// v databáze (jeden riadok = jeden blok), nie tu — menia sa pri každej zákazke.
//
// Dve veci, ktoré robia rozdiel medzi zoznamom a použiteľným podkladom:
//
//   * **`[XX]`** je dohodnutá značka pre to, čo sa ešte nevie (sadzba, nástup).
//     Knižnica ich spočíta, takže appka vie povedať „toto ešte nezverejňuj".
//   * **povinné bloky** — kanál bez titulku alebo bez textu inzerátu sa nedá
//     zverejniť, aj keď je ostatné hotové.
//
// Čisté funkcie, žiadny `window`, žiadny DB prístup.
// Testy: node app/lib/recruiting/kit.test.js
// ============================================================================
(function () {
  // Značka pre nedoplnený údaj. Je to to, čo sa už v podkladoch používa —
  // nevymýšľa sa nová.
  const CHYBA = '[XX]';

  /**
   * Kanály v poradí, v akom sa obsadzujú. Web je prvý, pretože z neho vedú
   * odkazy všetky ostatné; platená reklama posledná, lebo stojí peniaze a má
   * zmysel až keď je kam poslať človeka.
   */
  const CHANNELS = [
    { key: 'web', title: 'Web (danubra.eu)', lang: 'sk',
      lead: 'Podstránka ponuky. Odtiaľ vedú odkazy zo všetkých ostatných kanálov.' },
    { key: 'bazos_cz', title: 'Bazoš CZ', lang: 'cs',
      lead: 'Práce → Stavebnictví. Lokalita podľa odporúčania v kanáli. Po pár dňoch topovať, nie pridávať kópie.' },
    { key: 'bazos_sk', title: 'Bazoš SK', lang: 'sk',
      lead: 'Práca → Stavebníctvo, lokalita Zahraničie. Po pár dňoch topovať, nie pridávať kópie.' },
    { key: 'fb_cz', title: 'Facebook CZ', lang: 'cs',
      lead: 'Príspevky do skupín a na stránku. Bez emoji.' },
    { key: 'fb_sk', title: 'Facebook SK', lang: 'sk',
      lead: 'Príspevky do skupín a na stránku. Bez emoji.' },
    // Platená reklama a voiceover sú **per krajina**, nie spoločné: text, ktorý
    // beží v Česku, má inú reč aj iné cielenie než ten pre Slovensko, a v
    // podkladoch sa tak aj píšu.
    { key: 'ads_cz', title: 'Platená reklama CZ', lang: 'cs',
      lead: 'Kampaň s priznanou kategóriou Zamestnanie. Bez nej ju Meta zhodí.' },
    { key: 'ads_sk', title: 'Platená reklama SK', lang: 'sk',
      lead: 'Kampaň s priznanou kategóriou Zamestnanie. Bez nej ju Meta zhodí.' },
    { key: 'voice_cz', title: 'Voiceover CZ', lang: 'cs',
      lead: 'Skript na nahovorenie. Značky v hranatých zátvorkách sú pre nástroj, nie na prečítanie.' },
    { key: 'voice_sk', title: 'Voiceover SK', lang: 'sk',
      lead: 'Skript na nahovorenie. Značky v hranatých zátvorkách sú pre nástroj, nie na prečítanie.' },
    { key: 'images', title: 'Obrázky a prompty', lang: null,
      lead: 'Prompty na generovanie a hotové obrázky. Nápisy sú po slovensky aj po česky.' },
  ];

  /**
   * Bloky, ktoré ku kanálu patria. `must: true` znamená, že bez neho sa kanál
   * nedá zverejniť.
   *
   * Zámerne to nie je jeden veľký formulár: každý blok sa kopíruje zvlášť,
   * pretože presne tak sa aj vkladá — titulok do titulku, text do textu.
   */
  const BLOCKS = {
    web: [
      { key: 'title', title: 'Titulok', must: true, hint: 'Pozícia + krajina + mesto.' },
      { key: 'slug', title: 'URL adresa', must: true, hint: 'Bez diakritiky, oddelené spojovníkmi.' },
      { key: 'meta', title: 'Meta description', must: true, hint: 'Jedna až dve vety do výsledkov hľadania.' },
      { key: 'perex', title: 'Krátky perex', must: true, hint: 'Do karty v zozname ponúk.' },
      { key: 'badges', title: 'Pásik výhod', hint: 'Päť krátkych vecí, každá na vlastnom riadku.' },
      { key: 'about', title: 'O pozícii', must: true, hint: 'Čo sa stavia a čo bude robiť.' },
      { key: 'requirements', title: 'Požiadavky', must: true },
      { key: 'offer', title: 'Čo ponúkame', must: true },
      { key: 'facts', title: 'Ďalšie informácie', hint: 'Počet ľudí, nástup, ubytovanie, náradie, sadzba.' },
      { key: 'faq', title: 'Časté otázky', hint: 'Otázky, ktoré prídu tak či tak — radšej hneď.' },
      { key: 'form', title: 'Formulár — nadpis a podtext' },
    ],
    bazos_cz: [
      { key: 'title', title: 'Titulok', must: true },
      { key: 'meta', title: 'Rubrika, lokalita a mzda', must: true },
      { key: 'body', title: 'Text inzerátu', must: true },
      { key: 'keywords', title: 'Kľúčové slová', hint: 'S diakritikou aj bez — ľudia hľadajú oboje.' },
      // Fotka k inzerátu. Bazoš ju v zozname ukáže ako malý náhľad na šírku,
      // takže prompty z kanála Obrázky (štvorec, na výšku) sa sem nehodia.
      { key: 'image', title: 'Prompt na fotku inzerátu 4:3 — bez textu', kind: 'prompt', noText: true,
        hint: 'Bazoš ukáže fotku ako malý náhľad — jeden jasný motív, na šírku.' },
      { key: 'image_text', title: 'Prompt na fotku inzerátu 4:3 — s textom', kind: 'prompt',
        hint: 'To isté s veľkým nápisom česky: pozícia a sadzba, čitateľné aj v náhľade.' },
    ],
    bazos_sk: [
      { key: 'title', title: 'Titulok', must: true },
      { key: 'meta', title: 'Rubrika, lokalita a mzda', must: true },
      { key: 'body', title: 'Text inzerátu', must: true },
      { key: 'keywords', title: 'Kľúčové slová', hint: 'S diakritikou aj bez — ľudia hľadajú oboje.' },
      // Fotka k inzerátu. Bazoš ju v zozname ukáže ako malý náhľad na šírku,
      // takže prompty z kanála Obrázky (štvorec, na výšku) sa sem nehodia.
      { key: 'image', title: 'Prompt na fotku inzerátu 4:3 — bez textu', kind: 'prompt', noText: true,
        hint: 'Bazoš ukáže fotku ako malý náhľad — jeden jasný motív, na šírku.' },
      { key: 'image_text', title: 'Prompt na fotku inzerátu 4:3 — s textom', kind: 'prompt',
        hint: 'To isté s veľkým nápisom slovensky: pozícia a sadzba, čitateľné aj v náhľade.' },
    ],
    fb_cz: [
      { key: 'short', title: 'Krátky príspevok do skupín', must: true },
      { key: 'long', title: 'Dlhý príspevok na stránku' },
      { key: 'urgent', title: 'Urgentný príspevok', hint: 'Keď treba obsadiť hneď.' },
    ],
    fb_sk: [
      { key: 'short', title: 'Krátky príspevok do skupín', must: true },
      { key: 'long', title: 'Dlhý príspevok na stránku' },
      { key: 'urgent', title: 'Urgentný príspevok', hint: 'Keď treba obsadiť hneď.' },
    ],
    ads_cz: [
      { key: 'primary1', title: 'Primárny text 1', must: true },
      { key: 'primary2', title: 'Primárny text 2' },
      { key: 'headlines', title: 'Nadpisy', must: true, hint: 'Tri, každý na vlastnom riadku.' },
      { key: 'description', title: 'Popis' },
      { key: 'setup', title: 'Nastavenie kampane', hint: 'Cielenie, denný rozpočet, formáty, tlačidlo.' },
    ],
    ads_sk: [
      { key: 'primary1', title: 'Primárny text 1', must: true },
      { key: 'primary2', title: 'Primárny text 2' },
      { key: 'headlines', title: 'Nadpisy', must: true, hint: 'Tri, každý na vlastnom riadku.' },
      { key: 'description', title: 'Popis' },
      { key: 'setup', title: 'Nastavenie kampane', hint: 'Cielenie, denný rozpočet, formáty, tlačidlo.' },
    ],
    // Prompty sú po anglicky (generátor im tak rozumie najlepšie), nápisy
    // v obrázku a texty do Canvy sú v oboch jazykoch — inzeruje sa v Česku aj
    // na Slovensku a ten istý obrázok so slovenským nápisom v českej skupine
    // nezaberie.
    images: [
      { key: 'p_1x1', title: 'Prompt 1:1 — bez textu', must: true, kind: 'prompt', noText: true,
        hint: 'Štvorec do príspevku. Text doplníte v Canve.' },
      { key: 'p_4x5', title: 'Prompt 4:5 — bez textu', must: true, kind: 'prompt', noText: true,
        hint: 'Na výšku do Facebooku a Instagramu. Text doplníte v Canve.' },
      { key: 'p_9x16', title: 'Prompt 9:16 — bez textu', kind: 'prompt', noText: true,
        hint: 'Na celú výšku telefónu — Stories a Reels.' },
      { key: 'pt_1x1', title: 'Prompt 1:1 — s textom SK', kind: 'prompt', lang: 'sk' },
      { key: 'pt_4x5', title: 'Prompt 4:5 — s textom SK', kind: 'prompt', lang: 'sk' },
      { key: 'pt_9x16', title: 'Prompt 9:16 — s textom SK', kind: 'prompt', lang: 'sk' },
      { key: 'pt_1x1_cz', title: 'Prompt 1:1 — s textom CZ', kind: 'prompt', lang: 'cs' },
      { key: 'pt_4x5_cz', title: 'Prompt 4:5 — s textom CZ', kind: 'prompt', lang: 'cs' },
      { key: 'pt_9x16_cz', title: 'Prompt 9:16 — s textom CZ', kind: 'prompt', lang: 'cs' },
      { key: 'canva', title: 'Texty do Canvy SK', lang: 'sk',
        hint: 'K promptom bez textu — nadpis, podnadpis, pruh, pilulka, výhody, výzva, kontakt.' },
      { key: 'canva_cz', title: 'Texty do Canvy CZ', lang: 'cs',
        hint: 'To isté po česky — do českých skupín a kampaní.' },
    ],
    voice_cz: [
      { key: 'script', title: 'Skript', must: true,
        hint: 'Krátke vety. Značky ako [confident] sú pokyny pre nástroj, nie na prečítanie.' },
    ],
    voice_sk: [
      { key: 'script', title: 'Skript', must: true,
        hint: 'Krátke vety. Značky ako [confident] sú pokyny pre nástroj, nie na prečítanie.' },
    ],
  };

  function channel(key) { return CHANNELS.find(c => c.key === key) || null; }
  function blocks(channelKey) { return BLOCKS[channelKey] || []; }

  /** Definícia bloku aj s kanálom — na nadpis nad textom. */
  function blockDef(channelKey, blockKey) {
    return (BLOCKS[channelKey] || []).find(b => b.key === blockKey) || null;
  }

  function text(row) { return String((row && row.body) || ''); }

  /**
   * Nedoplnené údaje v texte. `[XX]` je dohodnutá značka pre to, čo sa ešte
   * nevie — sadzba, nástup, dĺžka práce.
   *
   * Vracia počet, nie `true/false`: tri nedoplnené sadzby v jednom inzeráte sú
   * iný stav než jedna.
   */
  function gaps(body) {
    const s = String(body || '');
    let n = 0, i = 0;
    while ((i = s.indexOf(CHYBA, i)) !== -1) { n++; i += CHYBA.length; }
    return n;
  }

  /**
   * Stav jedného kanála.
   *
   * @param {string} channelKey
   * @param {Array} rows  riadky podkladov { channel, block, body }
   * @returns {{key,title,lead,done:number,total:number,missing:Array,gaps:number,
   *            ready:boolean,state:string,blocks:Array}}
   */
  function channelState(channelKey, rows = []) {
    const def = channel(channelKey);
    const mine = (rows || []).filter(r => r && r.channel === channelKey && !r.archived_at);
    const list = blocks(channelKey).map(b => {
      const row = mine.find(r => r.block === b.key);
      const body = text(row);
      return {
        ...b, row: row || null, body,
        filled: body.trim().length > 0,
        gaps: gaps(body),
      };
    });
    const must = list.filter(b => b.must);
    const missing = must.filter(b => !b.filled).map(b => b.title);
    const gapCount = list.reduce((s, b) => s + b.gaps, 0);
    const done = list.filter(b => b.filled).length;

    return {
      key: channelKey,
      title: def ? def.title : channelKey,
      lead: def ? def.lead : '',
      lang: def ? def.lang : null,
      blocks: list,
      done, total: list.length,
      missing, gaps: gapCount,
      // Zverejniteľné znamená: povinné bloky sú napísané **a** nie je v nich
      // nič nedoplnené. Inzerát so „[XX] €/hod." je horší než žiadny — ľudia
      // zavolajú a nikto im nevie povedať sadzbu.
      ready: missing.length === 0 && gapCount === 0 && done > 0,
      state: missing.length ? (done ? 'rozrobene' : 'prazdne')
        : gapCount ? 'doplnit' : done ? 'hotove' : 'prazdne',
    };
  }

  /** Stav všetkých kanálov naraz. */
  function state(rows = []) { return CHANNELS.map(c => channelState(c.key, rows)); }

  /**
   * Jedna veta: kde podklady stoja. Ide do zoznamu náborov, kde nie je miesto
   * na osem kanálov.
   */
  function summary(rows = []) {
    const st = state(rows);
    const hotove = st.filter(c => c.ready).length;
    const gapCount = st.reduce((s, c) => s + c.gaps, 0);
    const naco = st.filter(c => c.done > 0).length;
    if (!naco) return { text: 'Podklady ešte nie sú', tone: 'todo', ready: 0, gaps: 0 };
    if (gapCount) {
      return { text: `${hotove} z ${st.length} kanálov hotových · ${gapCount} `
        + `${plural(gapCount, 'údaj treba doplniť', 'údaje treba doplniť', 'údajov treba doplniť')}`,
        tone: 'warn', ready: hotove, gaps: gapCount };
    }
    return { text: `${hotove} z ${st.length} kanálov hotových`,
      tone: hotove === st.length ? 'ok' : 'todo', ready: hotove, gaps: 0 };
  }

  /**
   * Čo spraviť pred zverejnením. Nie je to všeobecný zoznam — vzniká z toho,
   * čo v podkladoch naozaj chýba, plus z pravidiel, ktoré platia vždy.
   */
  function checklist(plan = {}, rows = []) {
    const out = [];
    const st = state(rows);
    const gapCount = st.reduce((s, c) => s + c.gaps, 0);

    if (gapCount) {
      const co = gapList(rows).slice(0, 4).map(g => g.label.toLowerCase()).join(', ');
      out.push({ key: 'gaps', done: false,
        text: `V textoch ${plural(gapCount, 'ostalo', 'ostali', 'ostalo')} ${gapCount} ${plural(gapCount, 'nedoplnené miesto', 'nedoplnené miesta', 'nedoplnených miest')}`
          + (co ? ` (${co})` : ''),
        why: 'Doplňte údaj v zhrnutí a pregenerujte, alebo ich nechajte z textov vynechať.' });
    }
    if (!Number(plan.offer_rate)) {
      out.push({ key: 'rate', done: false, text: 'Doplniť ponúkanú sadzbu do náboru',
        why: 'Z nej sa počíta marža aj to, či nie sme pod stavebnou minimálnou mzdou.' });
    }
    if (!plan.start_date) {
      out.push({ key: 'start', done: false, text: 'Doplniť dátum nástupu',
        why: 'Je to prvá otázka v každom telefonáte.' });
    }
    const prazdne = st.filter(c => c.missing.length);
    for (const c of prazdne) {
      out.push({ key: `ch_${c.key}`, done: false,
        text: `${c.title}: chýba ${c.missing.join(', ')}`,
        why: 'Bez toho sa kanál nedá zverejniť.' });
    }
    const hotove = st.filter(c => c.ready);
    for (const c of hotove) {
      out.push({ key: `ok_${c.key}`, done: true, text: `${c.title} — pripravené na vloženie` });
    }
    return out;
  }

  /**
   * Zhrnutie zákazky, ktoré ide na začiatok dokumentu. Polia sú tie, ktoré
   * sa v podkladoch vypisujú vždy — a zoznam je zámerne krátky.
   */
  const FACTS = [
    { key: 'position', title: 'Pozícia', must: true },
    { key: 'place', title: 'Miesto', must: true },
    // Projekt nie je povinný: keď ho nevieme, texty stavbu vynechajú. Ale
    // oplatí sa — konkrétna stavba zaberá lepšie než „niekde v Nemecku".
    { key: 'project', title: 'Projekt',
      hint: 'Čo sa stavia — nepovinné, ale inzerát s konkrétnou stavbou zaberá lepšie.' },
    { key: 'form', title: 'Forma spolupráce', must: true },
    { key: 'condition', title: 'Podmienka', hint: 'Napríklad vlastné náradie.' },
    { key: 'housing', title: 'Ubytovanie' },
    { key: 'rate', title: 'Sadzba pre živnostníka', must: true,
      hint: 'Koľko €/h dostane živnostník — nie koľko platí Nemec.' },
    // Nástup je len dátum, trvanie zvlášť. Spolu v jednom poli to bolo
    // „[XX] (denný začiatok 6:30)" — dátum, čas aj dĺžka v jednej vete
    // a nič z toho sa nedalo použiť. Čas začiatku práce patrí do podmienky.
    { key: 'start', title: 'Nástup', must: true, type: 'date',
      hint: 'Len dátum. Čas začiatku práce patrí do podmienky.' },
    { key: 'duration', title: 'Trvanie zákazky', must: true, type: 'duration',
      hint: 'Počet týždňov alebo dlhodobá.' },
    { key: 'contact', title: 'Kontakt', must: true },
  ];

  /** „26.10.2026" aj „2026-10-26" → „2026-10-26". Inak prázdne. */
  function isoDatum(v) {
    const t = String(v || '').trim();
    let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = t.match(/(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return '';
  }

  /** „8 týždňov" → { weeks: 8 }, „dlhodobá" → { longTerm: true }. */
  function trvanie(v) {
    const t = String(v || '').trim();
    if (/dlhodob|langfrist|unbefrist/i.test(t)) return { weeks: null, longTerm: true };
    const m = t.match(/(\d+)\s*(týž|tyz|wo)/i);
    return { weeks: m ? Number(m[1]) : null, longTerm: false };
  }

  /** Späť do textu, ako ho čítajú texty aj model. */
  function trvanieText({ weeks, longTerm } = {}) {
    if (longTerm) return 'dlhodobá';
    const n = Number(weeks);
    return n > 0 ? `${n} ${plural(n, 'týždeň', 'týždne', 'týždňov')}` : '';
  }

  // ── Doplnky od nás: štítky ───────────────────────────────────────────────
  // Najbežnejšie veci (splatnosť, záloha, doprava…) sa nemusia písať — klik
  // na štítok ich pridá do textu, druhý klik odoberie. Ukladá sa stále text,
  // takže voľne napísané vety ostávajú a model číta to isté ako doteraz.
  const casti = (text) => String(text || '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
  const rovnake = (a, b) => a.toLowerCase().replace(/\s+/g, ' ') === b.toLowerCase().replace(/\s+/g, ' ');

  /** Je štítok v texte? */
  function hasItem(text, phrase) {
    return casti(text).some(c => rovnake(c, phrase));
  }

  /** Pridá štítok na koniec, alebo ho odoberie, keď tam už je. */
  function toggleItem(text, phrase) {
    const c = casti(text);
    const bez = c.filter(x => !rovnake(x, phrase));
    return (bez.length === c.length ? [...c, phrase] : bez).join(', ');
  }

  /**
   * Poznámka namiesto údaja — „(stavba v zadaní nie je)", „neuvedené", „—".
   * Model ju kedysi písal do zhrnutia; nie je to údaj a do textov nepatrí.
   */
  function isNote(v) {
    const t = String(v || '').trim();
    if (!t) return false;
    if (/^[-–—?.\s]+$/.test(t)) return true;
    const bez = t.replace(/^[(\[]\s*|\s*[)\]]\.?$/g, '');
    return /^(?:nie je|nie sú|neuveden|nezadan|neznám|nevieme|bez údaj|chýba)/i.test(bez)
      // Veta o zadaní je poznámka len v zátvorke — inak môže byť súčasťou skutočného údaja.
      || (/^[(\[]/.test(t) && /(?:v zadaní|zo zadania)[^.]*(?:nie je|nie sú|chýba|nevyplýva)/i.test(bez));
  }

  function factsState(analysis = {}) {
    return FACTS.map(f => {
      const raw = String((analysis && analysis[f.key]) || '');
      const body = isNote(raw) ? '' : raw;
      return { ...f, body, filled: body.trim().length > 0, gaps: gaps(body) };
    });
  }

  /**
   * Čo ešte treba vedieť, aby sa podklady dali pripraviť bez dopĺňania:
   * povinné údaje zhrnutia, ktoré chýbajú alebo majú značku.
   * @returns {{ ok: boolean, missing: {key,title}[] }}
   */
  function mustState(analysis = {}) {
    const missing = factsState(analysis).filter(f => f.must && (!f.filled || f.gaps)).map(f => ({ key: f.key, title: f.title }));
    return { ok: missing.length === 0, missing };
  }

  // ── Nedoplnené miesta v textoch ──────────────────────────────────────────
  /** Čo pred značkou stojí — „Denný rozpočet: [XX]" → „Denný rozpočet". */
  function gapLabel(body, at) {
    const pred = String(body || '').slice(Math.max(0, at - 90), at);
    const riadok = pred.split(/\n/).pop();
    const m = riadok.match(/([^.!?:;,\-–•*]{3,60}):\s*$/);
    if (m) return m[1].replace(/^[\s\-–•*]+/, '').replace(/\s+/g, ' ').trim().slice(0, 60);
    // Bez štítku napovie to, čo za značkou nasleduje: „[XX] €/h" je sadzba.
    const po = String(body || '').slice(at + CHYBA.length, at + CHYBA.length + 14);
    if (/^\s*(?:€|eur)\s*\/\s*h|^\s*€\/hod/i.test(po)) return 'sadzba';
    if (/^\s*(?:€|eur)/i.test(po)) return 'suma';
    if (/^\s*t[ýy][žz]d/i.test(po)) return 'trvanie';
    const text = (riadok.split(/[.!?]/).pop() || '').replace(/^[\s\-–•*]+/, '').replace(/\s+/g, ' ').trim();
    if (text.length >= 6) return text.slice(-40);
    // „Aká je to stavba? [XX]" — chýba odpoveď na otázku, tak ju pomenuje otázka.
    const q = riadok.match(/([^.!?\n]{6,60})\?\s*$/);
    if (q) return q[1].replace(/^[\s\-–•*]+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    return 'údaj';
  }

  /**
   * Zoznam toho, čo v textoch chýba — slovami, nie počtom.
   * @returns {{ label: string, count: number, where: string[] }[]}  zoradené od najčastejšieho
   */
  function gapList(rows = []) {
    const by = new Map();
    for (const r of rows || []) {
      if (!r || r.archived_at) continue;
      const body = text(r);
      const kde = (channel(r.channel) || {}).title || r.channel;
      let i = 0;
      while ((i = body.indexOf(CHYBA, i)) !== -1) {
        const l = gapLabel(body, i);
        const k = l.toLowerCase();
        if (!by.has(k)) by.set(k, { label: l, count: 0, where: [] });
        const g = by.get(k); g.count++;
        if (kde && !g.where.includes(kde)) g.where.push(kde);
        i += CHYBA.length;
      }
    }
    return [...by.values()].sort((a, b) => b.count - a.count);
  }

  /**
   * Vynechá z textu to, čo sa nevie: riadok „Stavba: [XX]" zmizne celý,
   * z odseku zmizne veta so značkou. Inzerát bez jednej vety je lepší než
   * inzerát s „[XX]".
   */
  function dropGaps(body) {
    const s = String(body || '');
    if (!s.includes(CHYBA)) return s;
    const out = [];
    for (const line of s.split('\n')) {
      if (!line.includes(CHYBA)) { out.push(line); continue; }
      // Odrážka alebo „štítok: [XX]" — preč celý riadok.
      if (/^\s*(?:[-–•*]|\d+[.)])\s/.test(line) || /^[^.!?]{0,80}:\s*\[XX\][^.!?]{0,40}[.!?]?\s*$/.test(line)) continue;
      // Otázka, ktorej odpoveď je len značka („Aká je to stavba? [XX]") — preč
      // aj s otázkou. Otázka bez odpovede v inzeráte je horšia než žiadna.
      if (/\?\s*\[XX\][.!]?\s*$/.test(line) && !/[.!]\s+\S[^?]*\?\s*\[XX\]/.test(line)) continue;
      // Samotná značka na riadku pod otázkou — preč aj tá otázka nad ňou.
      if (/^\s*\[XX\][.!]?\s*$/.test(line)) {
        if (out.length && /\?\s*$/.test(out[out.length - 1])) out.pop();
        continue;
      }
      // V odseku najprv preč samotné „Štítok: [XX]" — veta okolo ostáva.
      const bez = line.replace(/[A-ZÀ-Ž][^.!?:\n]{1,50}:\s*\[XX\][.,;]?\s*/g, '');
      if (!bez.includes(CHYBA)) { if (bez.trim()) out.push(bez.replace(/\s+$/, '')); continue; }
      // Čo ostalo: preč celé vety so značkou.
      const vety = bez.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) || [bez];
      const zvysok = vety.filter(v => !v.includes(CHYBA)).join('').replace(/\s+$/, '');
      if (zvysok.trim()) out.push(zvysok);
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
  }

  /**
   * Čo je s podkladmi na rade — jedna vec, vždy s tým, čo presne spraviť.
   * Poradie je poradie práce: zadanie → príprava → povinné údaje →
   * pregenerovanie po zmene → nedoplnené miesta → hotovo.
   *
   * @param {Object} plan  nábor (brief, analysis, analyzed_at)
   * @param {Array}  rows  texty po kanáloch
   * @returns {{ key, title, what, why?, hot?, field?, labels? }}
   */
  function nextStep(plan = {}, rows = []) {
    const a = (plan && plan.analysis) || {};
    const brief = String((plan && plan.brief) || '').trim();
    const zive = (rows || []).filter(r => r && !r.archived_at);
    if (!brief) {
      return { key: 'brief', title: 'Napíšte zadanie',
        what: 'Stačí pár viet vlastnými slovami: čo sa robí, kde, koľko ľudí, sadzba a odkedy.',
        why: 'Zo zadania appka pripraví zhrnutie zákazky aj texty do všetkých kanálov.' };
    }
    if (!plan.analyzed_at && !zive.length) {
      return { key: 'prepare', title: 'Pripravte podklady',
        what: 'Zadanie je napísané. Jedným klikom z neho vznikne zhrnutie zákazky a texty do všetkých kanálov.' };
    }
    const must = mustState(a);
    if (!must.ok) {
      const n = must.missing.length;
      return { key: 'must', hot: true, field: must.missing[0].key,
        title: `${plural(n, 'Doplňte', 'Doplňte', 'Doplňte')} ${n} ${plural(n, 'údaj', 'údaje', 'údajov')}: ${must.missing.map(m => m.title.toLowerCase()).join(', ')}`,
        what: 'Bez nich sa inzerát nedá zverejniť. Vyplňte ich v zhrnutí zákazky a kliknite Pregenerovať — dostanú sa do všetkých textov naraz.' };
    }
    const zmenene = a._dirty === true || (typeof a._brief === 'string' && a._brief.trim() !== brief);
    if (zmenene) {
      return { key: 'regen', title: 'Pregenerujte podklady',
        what: 'Zadanie, zhrnutie alebo doplnky ste od poslednej prípravy zmenili — texty sú ešte podľa starého.' };
    }
    const g = gapList(zive);
    const pocet = g.reduce((x, y) => x + y.count, 0);
    if (pocet) {
      return { key: 'gaps', labels: g.map(x => x.label),
        title: `V textoch ${plural(pocet, 'ostalo', 'ostali', 'ostalo')} ${pocet} ${plural(pocet, 'nedoplnené miesto', 'nedoplnené miesta', 'nedoplnených miest')}`,
        what: `Appka nevedela: ${g.slice(0, 4).map(x => x.label.toLowerCase()).join(', ')}${g.length > 4 ? ' a ďalšie' : ''}. `
          + 'Nechajte to z textov vynechať — inzerát bude bez tých viet — alebo odpovedzte na otázky nižšie a pregenerujte.' };
    }
    const st = state(zive);
    const hotove = st.filter(c => c.ready).length;
    if (hotove < st.length) {
      const chyba = st.filter(c => !c.ready).map(c => c.title);
      return { key: 'channels', title: `${hotove} z ${st.length} kanálov ${plural(hotove, 'je hotový', 'sú hotové', 'je hotových')}`,
        what: `Ešte chýbajú texty: ${chyba.slice(0, 4).join(', ')}${chyba.length > 4 ? ' a ďalšie' : ''}. Pregenerovanie ich dopíše.` };
    }
    return { key: 'done', title: 'Podklady sú hotové',
      what: 'Texty môžete skopírovať do kanálov. Každý blok má vlastné tlačidlo Kopírovať.' };
  }

  /** Otázky, na ktoré by pomohla odpoveď: čo sa appka pýta + na čo už kolega odpovedal. */
  function questions(analysis = {}) {
    const ans = (analysis && analysis._answers) || {};
    const ask = Array.isArray(analysis && analysis._ask) ? analysis._ask.map(q => String(q || '').trim()).filter(Boolean) : [];
    const odpovedane = Object.keys(ans).filter(q => String(ans[q] || '').trim() && !ask.includes(q));
    return [...ask, ...odpovedane].map(q => ({ q, a: String(ans[q] || '') }));
  }

  function plural(n, one, few, many) {
    const a = Math.abs(n);
    if (a === 1) return one;
    if (a >= 2 && a <= 4) return few;
    return many;
  }

  const API = {
    CHYBA, CHANNELS, BLOCKS, FACTS,
    channel, blocks, blockDef, gaps, channelState, state, summary, checklist,
    factsState, mustState, isNote, gapList, gapLabel, dropGaps, nextStep, questions, plural, isoDatum, trvanie, trvanieText, hasItem, toggleItem,
  };
  if (typeof window !== 'undefined') window.DanubraKit = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
