# Zdroje ubytovania — čo smieme a čo nie

Modul **Hľadanie ubytovania** (Ubytovania → Hľadanie pri stavbe) berie ponuky zo zdrojov
v `app/lib/lodging/sources/`. Zdroj sa zapne až vtedy, keď:

1. sú prečítané jeho `robots.txt` a podmienky používania (AGB / Nutzungsbedingungen)
   a automatický prístup **výslovne nezakazujú** — výsledok je zapísaný tu,
2. má konektor s testom na uloženej vzorke (bez internetu).

Zapnutie = `active: true` v `app/lib/lodging/sources.js` a riadok v `sources/index.js`.

## Pravidlá pre všetky zdroje

Stráži ich `app/lib/lodging/sources/client.js` (test `client.test.js`):

- spúšťa sa len na vyžiadanie človekom, nič plošné ani plánované,
- najviac 1 požiadavka za 2 sekundy na zdroj,
- najviac 3 stránky výsledkov a 30 detailov na jedno hľadanie,
- výsledky toho istého dopytu sa držia 24 hodín (`danubra_accommodation_source_cache`),
- ukladajú sa len štruktúrované údaje a odkaz na inzerát — žiadne celé popisy ani fotografie,
- klient sa predstaví: `DANUBRA-Hub/1.0 (+https://danubra.eu; info@danubra.eu)`,
- chyba zdroja sa zapíše do `source_errors` a hľadanie pokračuje.

Inzerát nikdy neznamená „voľné" — stav voľné/obsadené vzniká až po odpovedi majiteľa.

## Stav zdrojov

Prečítané 3. 12. 2026 (robots.txt a podmienky každého portálu, priamo z ich stránok).

| Zdroj | Stav | Prečo |
|---|---|---|
| OpenStreetMap (Overpass API, záloha Nominatim) | **zapnutý** | Verejné API, dáta pod licenciou ODbL. Bez cien — „na dopyt". |
| monteurzimmer.de | **zakázané** | Nutzungsbedingungen § 4: bez písomného súhlasu žiadne crawlery, boty, scrapery. |
| pension.de | **zakázané** | Ten istý prevádzkovateľ (Listaro Group GmbH), tá istá veta v § 4. |
| mein-monteurzimmer.de | **zakázané** | AGB bod 7: spracovanie elektronickými systémami len s písomným súhlasom; komerčné použitie dát „strikt untersagt". |
| kleinanzeigen.de | **zakázané** | Nutzungsbedingungen § 5: bez písomného súhlasu žiadne crawlery, spidery, scrapery. |

**Záver: na žiadny zo štyroch portálov konektor nevznikol a bez písomného súhlasu
prevádzkovateľa nevznikne.** `robots.txt` niektoré stránky technicky povoľuje, ale
podmienky používania sú výslovné a majú prednosť.

### monteurzimmer.de — Listaro Group GmbH

- `robots.txt`: `User-agent: *` → `Allow: /`, zakázané len `/…/booking-request/` a `/…/dsa-report/`.
- Allgemeine Nutzungsbedingungen (`/info/nutzungsbedingungen`), **§ 4 Pflichten des Nutzers** —
  používateľ je povinný zdržať sa toho,
  > „ohne die ausdrückliche schriftliche Zustimmung von Listaro-Technologien (z. B. Crawler, Bots,
  > Scraper) einzusetzen, um auf die Listaro-Dienste zuzugreifen und Inhalte zu sammeln"

  a tiež
  > „Inserate oder Inhalte Dritter zu vervielfältigen, öffentlich zugänglich zu machen, zu verbreiten,
  > zu bearbeiten oder sonst in einer Art und Weise zu nutzen, die über die bestimmungsgemäße Nutzung
  > der Listaro-Dienste hinausgeht."
- AGB (`/info/agb`): „Die Internetseiten der Firma sind Datenbanken, die unter urheberrechtlichen
  Schutz stehen."

### pension.de — Listaro Group GmbH

- `robots.txt`: `Allow: /`, ale zakázané stránkovanie a filtre hľadania (`/*page=`, `/*sort=`,
  `/*distance=`, `/*radius=`, `/*minPrice=`, `/*bookingFrom=` …) a jazykové verzie `/en/`, `/nl/`.
- Allgemeine Nutzungsbedingungen (`/info/nutzungsbedingungen`), **§ 4 Pflichten des Nutzers**:
  > „ohne die ausdrückliche schriftliche Zustimmung von Listaro Technologien (z.B. Crawler, Bots,
  > Scraper) einzusetzen, um auf die Listaro-Dienste zuzugreifen und Inhalte zu sammeln"

### mein-monteurzimmer.de — MABACH GmbH & Co. KG

- `robots.txt`: zakázané `/api/*`, `/*/api/`, `/anfrage/`, parametre `locationId`, `localityId`
  a hľadanie `/monteurzimmer-suchen?limit=*`, `/monteurzimmer-suchen?input=*`.
- AGB (`/agb`), **bod 7 Urheber- und Nutzungsrechte**:
  > „Ohne ausdrückliche schriftliche Genehmigung des Betreibers, darf der Inhalt dieses Portals in
  > keiner Form reproduziert oder unter Verwendung elektronischer Systeme verarbeitet, vervielfältigt
  > oder verbreitet werden, soweit das geltende Urheberrecht dies nicht ausdrücklich erlaubt."

  > „Das Portal gilt als Datenbank und genießt daher nach §§ 87a ff. Urhebergesetz (UrhG) einen
  > besonderen urheberrechtsähnlichen Schutz. Aus diesem Grund ist für andere Vermietungsportale,
  > Zimmervermittlungen, kostenpflichtige Telefonauskünfte oder sonstige Personen mit kommerziellem
  > Nutzungsinteresse, die Verwendung der hier bereitgestellten Daten strikt untersagt."

### kleinanzeigen.de

- `robots.txt`: dlhý zoznam zákazov; zakázané sú okrem iného hľadania s okruhom
  (`/*/k0*r30`, `/*/l*r50`, `/*/c*r10` …), triedenie, ceny, `/search`, `/api`, `/*.json`.
- Nutzungsbedingungen (`themen.kleinanzeigen.de/nutzungsbedingungen/`), **§ 5 Besondere Pflichten
  des Nutzers**:
  > „ohne die ausdrückliche schriftliche Zustimmung von Kleinanzeigen Crawler, Spider, Scraper oder
  > andere automatisierte Mechanismen zu nutzen, um auf die Kleinanzeigen-Dienste zuzugreifen und
  > Inhalte zu sammeln"

  a zákaz obchádzať opatrenia, ktoré prístup obmedzujú.

### Čo sa dá robiť namiesto konektorov

1. **Požiadať o písomný súhlas alebo API.** Listaro Group GmbH (monteurzimmer.de + pension.de,
   jeden súhlas pre oba) a MABACH GmbH & Co. KG (mein-monteurzimmer.de). Návrh e-mailu je nižšie.
   Pri kleinanzeigen.de je súhlas pre malú firmu málo pravdepodobný.
2. **Ručné pridanie ponuky.** Človek si portál otvorí v prehliadači ako bežný používateľ a ponuku,
   ktorá sa mu páči, prepíše do hľadania (odkaz, cena, kontakt). Appka dopočíta cenu na osobu
   a noc a cestu na stavbu a ponuka ide do dopytov rovnako ako ostatné. To podmienky neporušuje.
3. **Platený zdroj s licenciou** (napr. Google Places API) — má kontakty, nemá ceny.

### Návrh žiadosti o súhlas (po nemecky)

> Betreff: Anfrage: Nutzung Ihrer Inserate für unsere interne Unterkunftssuche
>
> Sehr geehrte Damen und Herren,
>
> wir sind ein slowakisches Unternehmen (DANUBRA s. r. o.), das Handwerker-Teams auf Baustellen in
> Deutschland einsetzt. Für diese Teams suchen wir regelmäßig Monteurunterkünfte und nutzen dafür
> Ihr Portal.
>
> Wir möchten die Suche in unser internes Planungswerkzeug einbinden: Ein Mitarbeiter gibt
> Baustelle, Zeitraum und Personenzahl ein, das Werkzeug ruft die passenden Inserate ab und zeigt
> Preis, Kapazität und Entfernung zur Baustelle. Die Anfrage an den Vermieter stellt weiterhin ein
> Mensch. Es geht um wenige Suchen pro Woche, höchstens eine Abfrage alle zwei Sekunden, ohne
> Speicherung von Beschreibungen oder Fotos und mit Link auf Ihr Originalinserat.
>
> Gemäß Ihren Nutzungsbedingungen ist dafür Ihre schriftliche Zustimmung erforderlich. Würden Sie
> uns diese erteilen, oder bieten Sie eine Schnittstelle (API) bzw. einen Partnerzugang an?
>
> Vielen Dank und freundliche Grüße

## Dopyty majiteľom (z appky)

V tabuľke výsledkov sa ubytovania zaškrtnú a „Pripraviť dopyt" otvorí okno s nemeckým textom
vygenerovaným z hľadania (termín, počet nocí, počet ľudí, požiadavky). Každý majiteľ dostane
vlastný e-mail zo schránky (napr. info@danubra.eu), najviac 25 naraz, jeden za 2 sekundy
(`danubra-lodging-inquiry-background`). Nič neodíde bez kliknutia na „Odoslať".

- Bez e-mailu: WhatsApp s predvyplneným textom, skopírovanie textu, zápis „oslovené".
- Odpoveď zapisuje človek v paneli ubytovania: voľné / obsadené, poznámka, cena od majiteľa
  (prepíše cenu v tabuľke). Keď odpoveď príde do schránky, appka na ňu upozorní.
- Po 48 hodinách bez odpovede je stav „bez odpovede" a ponúkne sa pripomienka v tom istom vlákne.

## Odkazy na portály (ceny jedným klikom)

Portály automatické čítanie zakazujú, ale človek si ich otvoriť smie. V detaile hľadania je karta
„Ceny na portáloch": appka pripraví odkaz s vyplneným hľadaním a otvorí ho v jednom okne vedľa
appky (`portalLinks` v `app/lib/lodging/sources.js`). Nič sa pri tom nesťahuje.

| Portál | Čo sa vyplní |
|---|---|
| monteurzimmer.de | mesto (`/de/search?input=…`) |
| mein-monteurzimmer.de | mesto (`/monteurzimmer-suchen?input=…`) |
| kleinanzeigen.de | „monteurzimmer", mesto a okruh |
| Booking.com | mesto, termín, počet osôb |
| Airbnb | mesto, termín, počet osôb |
| pension.de | nič — hľadanie podľa názvu mesta nemá (len `/stadt/<mesto>/<číslo>`), otvorí sa úvodná stránka |

Vložiť portál priamo do appky (rám) sa nedá: monteurzimmer.de a pension.de posielajú
`X-Frame-Options: SAMEORIGIN`, kleinanzeigen.de `DENY`, Booking a Airbnb to blokujú tiež.

Iné API: WerkStay (werkstay.at) má verejné API na Monteurzimmer, ale len pre Rakúsko.
Booking Demand API a Expedia Rapid API sú len pre schválených partnerov.

## Obrázky

- Náhľadový obrázok sa berie len z **vlastného webu ubytovania** (značka `og:image` na jeho
  úvodnej stránke) — rovnako ako náhľady webov firiem v Marketingu. Najviac 24 najbližších
  ubytovaní na jedno hľadanie, jedna požiadavka na web.
- Z portálov, rezervačných systémov a sociálnych sietí sa obrázky **nikdy nečítajú**
  (`NO_PREVIEW` v `app/lib/lodging/sources.js`).
- Obrázok sa nekopíruje: ukladá sa len jeho adresa (https) a appka ho zobrazí z pôvodného webu.

## Ručne pridaná ponuka

V detaile hľadania je „Pridať ponuku ručne". Človek si portál otvorí v prehliadači ako bežný
používateľ a prepíše odkaz, cenu, kontakt, prípadne adresu obrázka. Appka dopočíta cenu na osobu
a noc a cestu na stavbu; riadok je označený „pridané ručne" (`added_manually`).

## OpenStreetMap — podrobnosti

- Zdroj: Overpass API, dotaz `tourism = hotel | guest_house | hostel | motel | apartment | chalet`
  v okruhu stavby. Verejné servery bývajú preťažené (504/429) — prvé ostré hľadanie
  (Papenburg, 3. 12. 2026) skončilo chybou 504 na všetkých. Preto sa skúšajú štyri servery
  za sebou (`overpass-api.de`, `overpass.private.coffee`, `overpass.kumi.systems`,
  `maps.mail.ru`) a hlavný ešte raz po 6 sekundách.
- Záloha, keď Overpass neodpovie nikde: Nominatim, tri hľadania (`[hotel]`, `[guest house]`,
  `[apartment]`) v obdĺžniku okolo stavby. Spolu najviac 8 požiadaviek na hľadanie, jedna
  za 2 sekundy. **Záloha je overená len testom na ručne zostavenej vzorke, nie naživo.**
- Pri chybe je v `source_errors.osm` napísané, ktorý server čo odpovedal.
- Licencia dát: Open Database License (ODbL). V appke je pri výsledkoch uvedené
  „© prispievatelia OpenStreetMap" s odkazom na openstreetmap.org/copyright.
- Geokódovanie adries: Nominatim (1 dotaz za sekundu, výsledky v `danubra_geocode_cache`).
- Trasy: verejný OSRM (`router.project-osrm.org`), jedno maticové volanie na hľadanie;
  s premennou `ORS_API_KEY` na serveri sa použije OpenRouteService.
