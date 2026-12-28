// ============================================================================
// DANUBRA — pripomienky k textom náboru: „toto prepíš takto"
// ============================================================================
// Podklady píše appka a človek ich doteraz mohol len prepísať ručne alebo
// nechať pregenerovať celé. Pri promptoch na obrázky to nestačí: výsledok sa
// ladí vetou („starší chlap, viac vidno halu, menej oranžovej"), nie
// prepisovaním stopäťdesiatich anglických slov.
//
// Pripomienka sa dá napísať k jednému textu alebo ku všetkým textom kanála.
// Appka text podľa nej upraví, starú verziu odloží do archívu a pripomienku
// si **zapamätá** (`analysis._notes`, len sa pridáva) — pri ďalšom
// pregenerovaní ju dostane znova, inak by ju nový text hneď zabudol.
//
// Tu sú pravidlá bez siete a bez databázy: čo sa upravuje, čo sa modelu
// povie a čo z jeho odpovede smie do databázy. Volanie modelu a zápis sú
// v netlify/functions/danubra-kit-revise-background.js.
//
// Testy: node app/lib/recruiting/revise.test.js
// ============================================================================
(function () {
  const K = (typeof window !== 'undefined' && window.DanubraKit)
    || (typeof require === 'function' ? require('./kit.js') : null);

  const MAX_NOTE = 1200;
  const MAX_BODY = 8000;

  /**
   * Ako má vyzerať prompt na obrázok. Platí pri prvej príprave aj pri úprave
   * podľa pripomienky — preto je na jednom mieste.
   */
  function imageRules(chyba) {
    return `Prompt ide do generátora obrázkov a krátky prompt dá obrázok z fotobanky, aký
má každý. Každý prompt preto píš ako JEDEN súvislý anglický odsek s 110 až 160
slovami, konkrétne a v tomto poradí:
1. Kto a čo robí: jeden remeselník (najviac dvaja) pri úkone typickom pre toto
   remeslo, s presným nástrojom a materiálom v rukách — elektrikár zapája
   rozvádzač a drží skúšačku, zvárač vedie TIG horák po rúre, sadrokartonár
   skrutkuje dosku na CW profil. Muž 30 až 45 rokov, sústredený na prácu,
   nepozerá do objektívu, nepózuje a neusmieva sa do kamery.
2. Kde: prostredie zo zadania (novostavba bytového domu, výrobná hala, dielňa).
   Keď ho nepoznáš, typické pracovisko remesla. Vždy čistá, usporiadaná nemecká
   stavba — nie neporiadok a nie štúdio.
3. Oblečenie a ochranné pomôcky, aké remeslo naozaj nosí (prilba, okuliare,
   rukavice, reflexná vesta, zváracia kukla, pracovná obuv). Bez log, nápisov
   a značiek na oblečení a náradí.
4. Kompozícia podľa formátu — tri formáty sú tri rôzne zábery, nie tá istá
   veta s iným pomerom strán:
   1:1  — polodetail úkonu a rúk, človek v pravej tretine;
   4:5  — stredný záber človeka pri práci od pása hore, mierne z boku;
   9:16 — celá postava v prostredí na výšku, s priestorom nad hlavou.
   Vždy napíš, kde je pokojná, málo členitá plocha na text (rozostrená stena,
   strop, podlaha) — pri 1:1 ľavá tretina, pri 4:5 horná štvrtina, pri 9:16
   horná tretina a spodná pätina.
5. Fotografia: typ záberu, ohnisko (35 mm alebo 50 mm), clona f/2.8, malá
   hĺbka ostrosti, fotené z výšky očí, ostrosť na rukách a tvári.
6. Svetlo a farby: mäkké denné svetlo z okien alebo skoré ráno, jemné tiene,
   prirodzené farby. V scéne jemné tmavomodré a oranžové akcenty (modré
   montérky, oranžová prilba alebo vesta) — ladia s našou značkou.
7. Kvalita: photorealistic editorial photograph, documentary style, natural
   skin texture, realistic hands with five fingers, authentic worn tools,
   fine material detail, no HDR look, no plastic skin.
8. Veta „Avoid:" — text, letters, numbers, logos, watermarks, brand names,
   distorted hands, extra fingers, cartoon, illustration, 3D render,
   oversaturated colors, stock-photo smile. (Pri promptoch s textom z nej
   vynechaj text, letters a numbers.)
9. Úplne na konci pomer strán: „Aspect ratio 1:1." / „4:5." / „9:16."

Prompty s textom (pt_*): tá istá scéna ako prompt bez textu v rovnakom
formáte, celá vypísaná znova (nie odkaz „ako vyššie"), a k nej presný popis
grafiky:
- nápisy v úvodzovkách presne tak, ako majú byť v obrázku, s diakritikou.
  Najviac tri krátke: nadpis (pozícia a krajina, najviac štyri slová), sadzba
  („26 €/h") a telefón. Viac textu generátor pokazí;
- kde čo je: nadpis v pokojnej ploche na tmavomodrom (#0E2A47) pruhu, biele
  tučné bezpätkové písmo; sadzba v oranžovej (#EF771D) zaoblenej pilulke
  s bielym písmom; telefón dole bielym písmom na tmavomodrom páse. Okraje
  aspoň 8 % zo všetkých strán;
- veta „Render the text exactly as written, with correct spelling and
  diacritics, and no other text anywhere in the image.";
- bez loga a bez názvu firmy.
pt_1x1, pt_4x5, pt_9x16 majú nápisy po slovensky, pt_1x1_cz, pt_4x5_cz,
pt_9x16_cz tie isté nápisy po česky. Prompt ostáva po anglicky, v danom jazyku
sú len nápisy v úvodzovkách. Do promptu nikdy nepíš ${chyba}: nápis, ktorého
údaj nevieš, vynechaj.

Texty do Canvy — canva po slovensky, canva_cz po česky (preklad, nie iný
obsah). Dopĺňajú sa na obrázky bez textu. Každý riadok začína štítkom:
Nadpis: (najviac päť slov — pozícia a krajina)
Nadpis B: a Nadpis C: (dve iné znenia na vyskúšanie)
Podnadpis: (jedna veta — čo sa robí a kde)
Pruh: (tri krátke fakty oddelené znakom „·" — napríklad nástup, trvanie, forma)
Pilulka: (sadzba)
Výhody: (tri až štyri odrážky, každá dve až štyri slová, len z toho, čo vieš)
Výzva: (napríklad „Zavolajte ešte dnes")
Kontakt: (telefón)
Malým písmom: (forma spolupráce — živnosť, zmluva o dielo)
Riadok, ktorého údaj nevieš a nie je povinný, vynechaj celý.

Fotka k inzerátu na Bazoši (bazos_cz a bazos_sk: image, image_text) — prompt
po anglicky, rovnako dlhý a v rovnakom poradí ako ostatné, ale:
- na šírku, na konci „Aspect ratio 4:3.";
- Bazoš fotku v zozname ukáže ako malý náhľad medzi desiatkami iných. Preto
  jeden jasný motív: remeselník pri práci v strednom zábere, veľký v obraze
  (zaberá aspoň polovicu šírky), tvár a ruky s náradím dobre viditeľné,
  pokojné rozostrené pozadie, výrazný kontrast, žiadne drobné detaily, ktoré
  sa v náhľade stratia;
- má vyzerať ako skutočná fotka zo stavby alebo z dielne, nie ako reklamný
  banner — taká na Bazoši zaberá najlepšie;
- image: bez textu v obrázku;
- image_text: tá istá scéna, celá vypísaná znova, a najviac dva veľké nápisy
  čitateľné aj v malom náhľade: pozícia a krajina (najviac tri slová) a
  sadzba („26 €/h"). Nadpis biely tučný na tmavomodrom (#0E2A47) pruhu
  v spodnej tretine, sadzba v oranžovej (#EF771D) pilulke. Telefón do obrázka
  nedávaj — je v texte inzerátu. Nápisy sú v jazyku kanála: bazos_cz česky,
  bazos_sk slovensky. Veta „Render the text exactly as written…" platí aj tu.`;
  }

  /** V akom jazyku je blok napísaný: prompt po anglicky, inak podľa bloku a kanála. */
  function langOf(channel, block) {
    const def = K.blockDef(channel, block) || {};
    const ch = K.channel(channel) || {};
    if (def.kind === 'prompt') return 'en';
    return def.lang || ch.lang || 'sk';
  }
  const LANG = { sk: 'slovensky', cs: 'česky', en: 'anglicky' };

  /** Kľúč pripomienky: `images/p_1x1` k jednému textu, `images/*` ku kanálu. */
  const keyOf = (channel, block) => `${channel}/${block || '*'}`;

  /**
   * Ktoré texty sa budú upravovať.
   *
   * K jednému textu: práve ten — človek ho označil sám, takže aj keď je
   * schválený. Ku kanálu: všetky vyplnené, okrem tých, ktoré človek napísal
   * alebo schválil; tie sa bez výslovného pokynu neprepisujú.
   *
   * `fill`: berú sa aj prázdne miesta — pri „napísať nanovo" sa majú
   * doplniť, napríklad české texty alebo prompt na Bazoš v nábore
   * pripravenom skôr, než pribudli.
   *
   * @returns {{ list: Array, skipped: Array }}  riadky s `def` a `lang`
   */
  function targets({ rows = [], channel, block = null, text = null, fill = false } = {}) {
    const defs = K.blocks(channel);
    const zive = (rows || []).filter(r => r && !r.archived_at && !r.file_path && r.channel === channel);
    const one = (def) => {
      const row = zive.find(r => r.block === def.key) || null;
      const body = block && text != null && String(text).trim() ? String(text) : String((row && row.body) || '');
      const ch = K.channel(channel) || {};
      return { key: def.key, title: def.title, hint: def.hint || '', kind: def.kind || 'text',
        lang: langOf(channel, def.key), row, body,
        // Prompt je po anglicky, ale nápis v obrázku je v jazyku bloku alebo kanála.
        textLang: def.kind === 'prompt' && !def.noText ? (def.lang || ch.lang || null) : null };
    };
    if (block) {
      const def = defs.find(d => d.key === block);
      if (!def) return { list: [], skipped: [] };
      const t = one(def);
      return { list: (fill || t.body.trim()) ? [t] : [], skipped: [] };
    }
    const all = defs.map(one).filter(t => fill || t.body.trim());
    const locked = (t) => t.row && (t.row.source === 'human' || t.row.approved_at);
    return { list: all.filter(t => !locked(t)), skipped: all.filter(t => locked(t) && t.body.trim()) };
  }

  const NAZOV = { position: 'Pozícia', place: 'Miesto', project: 'Projekt', form: 'Forma spolupráce',
    condition: 'Podmienka', housing: 'Ubytovanie', rate: 'Sadzba pre živnostníka', start: 'Nástup',
    duration: 'Trvanie zákazky', contact: 'Kontakt' };

  /** Čo o zákazke vieme — aby úprava nevymýšľala a nestratila fakty. */
  function factsText(plan = {}) {
    const a = plan.analysis || {};
    const riadky = K.FACTS.map((f) => {
      const v = String(a[f.key] || '').trim();
      if (!v || v.includes(K.CHYBA) || K.isNote(v)) return null;
      return `${NAZOV[f.key] || f.title}: ${v}`;
    }).filter(Boolean);
    if (plan.title) riadky.unshift(`Nábor: ${plan.title}`);
    if (plan.headcount) riadky.push(`Počet ľudí: ${plan.headcount}`);
    return riadky.join('\n');
  }

  const TOOL = {
    name: 'upravene_texty',
    description: 'Texty upravené podľa pripomienky kolegu.',
    input_schema: {
      type: 'object',
      properties: {
        blocks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              block: { type: 'string', description: 'Kľúč bloku presne tak, ako je v zadaní.' },
              body: { type: 'string', description: 'Celý nový text bloku, hotový na skopírovanie.' },
              changed: { type: 'boolean', description: 'false, keď sa pripomienka tohto bloku netýka a text ostáva.' },
            },
            required: ['block', 'body'],
          },
        },
        reason: { type: 'string', description: 'Len keď nič nemeníš alebo si nie si istý, čo kolega myslí: jednou vetou po slovensky prečo.' },
      },
      required: ['blocks'],
    },
  };

  /** Kanály, ktoré sa dajú napísať nanovo jedným klikom — majú tu celé pravidlá. */
  const REWRITE = ['images'];

  /**
   * Dá sa to napísať nanovo (alebo prvýkrát) bez pripomienky? Celý kanál len
   * tam, kde sú tu celé pravidlá; jeden text vtedy, keď je to prompt na
   * obrázok — tie pravidlá platia pre každý kanál.
   */
  function canRewrite(channel, block = null) {
    if (!block) return REWRITE.includes(channel);
    const def = K.blockDef(channel, block);
    return !!(def && def.kind === 'prompt');
  }

  /**
   * Zadanie pre model.
   * @param {Object} o  { plan, channel, list, note, earlier, rewrite, style, reference }
   *   earlier    staršie pripomienky k tým istým textom (platia ďalej)
   *   rewrite    napísať nanovo podľa pravidiel (aj prázdne miesta)
   *   style      čo kolega žiadal pri iných obrázkoch tohto náboru
   *   reference  prompt z kanála Obrázky, ktorý si už kolega doladil
   */
  function instructions({ plan = {}, channel, list = [], note = '', earlier = [], rewrite = false, style = [], reference = null, supplier = null, context = [] } = {}) {
    const firma = supplier ? [supplier.name, supplier.phone, supplier.email].map(x => String(x || '').trim()).filter(Boolean).join(', ') : '';
    const ch = K.channel(channel) || {};
    const obrazky = channel === 'images' || list.some(t => t.kind === 'prompt');
    const pripomienka = String(note || '').trim();
    // Kľúč bloku je v zadaní holý (`body`, nie `bazos_sk / body`): model ho
    // vráti presne tak, ako ho dostal, a s kanálom pred ním sa úprava zahodila.
    const texty = list.map(t => `--- BLOK ${t.key} · ${t.title} · jazyk: ${LANG[t.lang] || t.lang}`
      + `${t.textLang ? ` · nápisy v obrázku ${LANG[t.textLang]}` : ''}`
      + `${t.hint ? ` · ${t.hint}` : ''}\n${t.body.trim() || '(prázdny — napíš ho)'}`).join('\n\n');
    const uvod = rewrite
      ? `Si asistent slovenskej firmy, ktorá posiela slovenských a českých živnostníkov
na stavby v Nemecku. Napíš texty tohto kanála nanovo tak, aby presne spĺňali
pravidlá nižšie.

PRAVIDLÁ
- Vráť VŠETKY bloky zo zoznamu, každý celý a hotový na skopírovanie.
- Blok označený „(prázdny — napíš ho)" napíš prvýkrát.
- Pri ostatných ber doterajší text ako východisko: scénu a fakty z neho
  zachovaj, ale prepíš ho tak, aby mal dĺžku, poradie a podrobnosť podľa
  pravidiel. Krátky jednovetový prompt nestačí.
- Dodrž jazyk bloku (je pri ňom napísaný).
`
      : `Si asistent slovenskej firmy, ktorá posiela slovenských a českých živnostníkov
na stavby v Nemecku. Kolega si prečítal texty k náboru a má k nim pripomienku.
Uprav ich podľa nej.

PRAVIDLÁ
- Urob presne to, čo pripomienka žiada, a nič iné nemeň bez dôvodu.
- Každý blok vráť CELÝ a hotový na skopírovanie — nie len zmenenú časť.
- Zachovaj jazyk bloku (je pri ňom napísaný) a jeho tvar (štítky, odrážky,
  riadky, dĺžku primeranú kanálu).
- Keď sa pripomienka niektorého bloku netýka, vráť ho bez zmeny a daj
  changed: false.
`;
    return `${uvod}- Nevymýšľaj si údaje o zákazke. Platí len to, čo je v časti „Čo o zákazke
  vieme", a to, čo napísal kolega v pripomienke.
- Nepíš značku ${K.CHYBA} ani „upresníme"; čo nevieš, vynechaj.
- Žiadne emoji, žiadne superlatívy. Kandidátom vykáme.
- Je to zmluva o dielo (Werkvertrag), nie prenájom ľudí.
${obrazky ? `\nAKO MÁ VYZERAŤ PROMPT NA OBRÁZOK A TEXTY DO CANVY\n${imageRules(K.CHYBA)}\n
Pripomienka kolegu má prednosť pred týmito pravidlami tam, kde si protirečia
(napríklad keď chce dvoch ľudí, iné prostredie alebo iné farby).\n` : ''}
KANÁL: ${ch.title || channel}${ch.lead ? ` — ${ch.lead}` : ''}

ČO O ZÁKAZKE VIEME
${factsText(plan) || '(nič)'}
${firma ? `\nNAŠA FIRMA A KONTAKT DNES: ${firma}\nKeď je v texte alebo vyššie v kontakte iný názov našej firmy alebo iný e-mail (firma sa
premenovala), nahraď ho týmto. Telefónne číslo navyše pridaj len vtedy, keď ho kolega
v pripomienke výslovne chce.\n` : ''}${context.length ? `\nČO KOLEGA NAPÍSAL PRI INÝCH TEXTOCH TOHTO NÁBORU — len na pochopenie, čo myslí touto
pripomienkou (napríklad ktoré telefónne čísla alebo ktorý dátum). Nič iné podľa toho nemeň:\n${context.map(n => `- ${n}`).join('\n')}\n` : ''}${earlier.length ? `\nSTARŠIE PRIPOMIENKY KOLEGU K TÝMTO TEXTOM — platia ďalej, nevracaj to, čo už raz žiadal zmeniť:\n${earlier.map(n => `- ${n}`).join('\n')}\n` : ''}
${style.length ? `\nČO KOLEGA ŽIADAL PRI INÝCH OBRÁZKOCH TOHTO NÁBORU — drž sa toho aj tu (štýl,
prostredie, ochranné pomôcky, čo zvýrazniť), pokiaľ to pre tento formát dáva zmysel:\n${style.map(n => `- ${n}`).join('\n')}\n` : ''}${reference ? `\nPROMPT Z KANÁLA OBRÁZKY, KTORÝ SI KOLEGA UŽ DOLADIL (${reference.title}) — vychádzaj
z jeho scény, štýlu a nápisov; zmeň len to, čo si žiada tento formát:\n${reference.body.trim()}\n` : ''}
${pripomienka ? `PRIPOMIENKA KOLEGU (${rewrite ? 'platí' : 'podľa nej uprav'}):\n${pripomienka}\n\n` : ''}TEXTY${rewrite ? '' : ' NA ÚPRAVU'}
${texty}`;
  }

  /**
   * Čo z odpovede modelu smie do databázy. Odpoveď je cudzí vstup: berú sa
   * len bloky, o ktoré sme žiadali, s neprázdnym textom, ktorý sa naozaj
   * zmenil — a bez značky [XX], ktorá v hotovom texte nemá čo robiť.
   *
   * @returns {{ block: string, body: string }[]}
   */
  function clean(out, list = []) {
    const chcene = new Map(list.map(t => [t.key, t]));
    const seen = new Set();
    const res = [];
    const bloky = (out && Array.isArray(out.blocks) ? out.blocks : []).filter(b => b && typeof b.block === 'string' && typeof b.body === 'string');
    for (const b of bloky) {
      // Model kľúč občas ozdobí („bazos_sk / body", „BLOK body"). Berie sa
      // posledné slovo; a keď sme žiadali jeden text a prišiel jeden, je to on.
      let key = b.block.split('/').pop().trim().split(/\s+/).pop();
      if (!chcene.has(key) && list.length === 1 && bloky.length === 1) key = list[0].key;
      const t = chcene.get(key);
      if (!t || seen.has(key) || b.changed === false) continue;
      seen.add(key);
      let body = b.body.replace(/\r\n/g, '\n').trim();
      if (body.includes(K.CHYBA)) body = K.dropGaps(body);
      if (!body || body.length > MAX_BODY) continue;
      if (body === t.body.trim()) continue;
      res.push({ block: key, body });
    }
    return res;
  }

  /**
   * Koľko miesta dať modelu na odpoveď. Štedro: model si pred odpoveďou
   * rozmýšľa a aj to sa do limitu počíta. S limitom tesne nad dĺžkou textu
   * sa prvý prompt na Bazoš nedokončil („odpoveď bola príliš dlhá").
   */
  function maxTokens(list = []) {
    const znaky = list.reduce((n, t) => n + String((t && t.body) || '').length, 0);
    return Math.min(24000, Math.max(8000, znaky + 4000 * list.length));
  }

  /**
   * Čo kolega žiadal pri iných obrázkoch tohto náboru — pre prompt, ktorý sa
   * píše inde (Bazoš). Kto si v Obrázkoch vypýtal rukavice a menej kvetín,
   * nechce to písať znova pri každom ďalšom formáte.
   */
  function styleNotes(analysis, channel, block = null) {
    const all = (analysis && Array.isArray(analysis._notes)) ? analysis._notes : [];
    const vlastne = new Set([keyOf(channel, block), keyOf(channel, null)]);
    return all.filter((n) => {
      if (!n || !n.note || !n.key || vlastne.has(n.key)) return false;
      const [ch, bl] = String(n.key).split('/');
      if (ch === 'images') return bl === '*' || (K.blockDef(ch, bl) || {}).kind === 'prompt';
      return bl !== '*' && (K.blockDef(ch, bl) || {}).kind === 'prompt';
    }).map(n => n.note);
  }

  /**
   * Prompt z kanála Obrázky, z ktorého má nový prompt vychádzať: v rovnakom
   * jazyku nápisov (alebo bez textu) a ten, na ktorom sa pracovalo naposledy.
   * @returns {{ title: string, body: string } | null}
   */
  function reference(rows = [], target = {}) {
    if (!target || target.kind !== 'prompt') return null;
    const defs = K.blocks('images').filter(d => d.kind === 'prompt');
    const chcem = target.textLang || null;
    const fits = (d) => (chcem ? d.lang === chcem : !d.lang);
    const kand = (rows || []).filter(r => r && !r.archived_at && r.channel === 'images' && String(r.body || '').trim())
      .map(r => ({ r, d: defs.find(d => d.key === r.block) })).filter(x => x.d && fits(x.d))
      .sort((a, b) => String(b.r.created_at || '').localeCompare(String(a.r.created_at || '')));
    return kand.length ? { title: kand[0].d.title, body: String(kand[0].r.body) } : null;
  }

  /**
   * Čo kolega napísal pri iných textoch tohto náboru — aby „obe čísla" pri
   * Bazoši dávalo zmysel, keď tie čísla vypísal pri obrázkoch.
   */
  function contextNotes(analysis, channel, block = null) {
    const all = (analysis && Array.isArray(analysis._notes)) ? analysis._notes : [];
    const vlastne = new Set([keyOf(channel, block), keyOf(channel, null)]);
    return all.filter(n => n && n.note && n.key && !vlastne.has(n.key)).map(n => n.note);
  }

  /** Prečo model nič nezmenil — veta pre človeka, alebo prázdny text. */
  function reasonOf(out) {
    return out && typeof out.reason === 'string' ? out.reason.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  }

  /** Pripomienka, ako sa smie uložiť: text bez okrajov, s rozumnou dĺžkou. */
  function noteText(note) {
    return String(note == null ? '' : note).replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
  }

  /**
   * Pridá pripomienku k náboru. Len pridáva — čo kto žiadal, sa nemaže.
   * @returns {Object} nová `analysis`
   */
  function addNote(analysis, { channel, block = null, note, by = null, at = new Date().toISOString() } = {}) {
    const a = { ...(analysis || {}) };
    const text = noteText(note);
    if (!text || !channel) return a;
    a._notes = [...(Array.isArray(a._notes) ? a._notes : []), { key: keyOf(channel, block), note: text, at, by }];
    return a;
  }

  /** Pripomienky k bloku: jeho vlastné aj tie ku celému kanálu, od najstaršej. */
  function notesFor(analysis, channel, block = null) {
    const all = (analysis && Array.isArray(analysis._notes)) ? analysis._notes : [];
    const keys = block ? [keyOf(channel, block), keyOf(channel, null)] : null;
    return all.filter(n => n && n.note && (keys ? keys.includes(n.key) : String(n.key || '').startsWith(`${channel}/`)));
  }

  /** Posledná pripomienka presne k tomuto miestu (blok alebo celý kanál). */
  function lastNote(analysis, channel, block = null) {
    const all = (analysis && Array.isArray(analysis._notes)) ? analysis._notes : [];
    const k = keyOf(channel, block);
    return all.filter(n => n && n.key === k).pop() || null;
  }

  /**
   * Všetky pripomienky ako text pre celé pregenerovanie — aby nový text
   * nezabudol, čo už kolega raz žiadal.
   */
  function notesForRegen(analysis) {
    const all = (analysis && Array.isArray(analysis._notes)) ? analysis._notes : [];
    const by = new Map();
    for (const n of all) {
      if (!n || !n.note || !n.key) continue;
      const [channel, block] = String(n.key).split('/');
      const ch = K.channel(channel);
      if (!ch) continue;
      const def = block && block !== '*' ? K.blockDef(channel, block) : null;
      if (block !== '*' && !def) continue;
      const kde = def ? `${channel} / ${block} (${def.title})` : `${channel} — všetky texty kanála`;
      if (!by.has(kde)) by.set(kde, []);
      by.get(kde).push(n.note);
    }
    return [...by.entries()].map(([kde, notes]) => `${kde}:\n${notes.map(x => `  - ${x}`).join('\n')}`).join('\n');
  }

  const API = { MAX_NOTE, MAX_BODY, TOOL, REWRITE, canRewrite, maxTokens, styleNotes, contextNotes, reasonOf, reference, imageRules, langOf, keyOf, targets, factsText, instructions, clean,
    noteText, addNote, notesFor, lastNote, notesForRegen };
  if (typeof window !== 'undefined') window.DanubraRevise = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
