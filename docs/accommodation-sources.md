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

| Zdroj | Stav | robots.txt | Podmienky | Poznámka |
|---|---|---|---|---|
| OpenStreetMap (Overpass API, záloha Nominatim) | **zapnutý** | netýka sa (verejné API) | dáta pod licenciou ODbL, treba uviesť „© prispievatelia OpenStreetMap" | Najviac 8 požiadaviek na hľadanie. Bez cien — „na dopyt". |
| monteurzimmer.de | vypnutý | **neprečítané** | **neprečítané** | čaká na kontrolu |
| pension.de | vypnutý | **neprečítané** | **neprečítané** | podľa všetkého ten istý prevádzkovateľ ako monteurzimmer.de — overiť |
| mein-monteurzimmer.de | vypnutý | **neprečítané** | **neprečítané** | čaká na kontrolu |
| kleinanzeigen.de | vypnutý | **neprečítané** | **neprečítané** | čaká na kontrolu; neoverená informácia z vyhľadávania: blokuje serverové IP adresy |

### Prečo sú portály „neprečítané" (3. 12. 2026)

Vývojové prostredie, v ktorom modul vznikal, nepúšťa na domény portálov (sieťová
politika odmietla `www.monteurzimmer.de`, `www.pension.de`, `www.mein-monteurzimmer.de`
aj `www.kleinanzeigen.de`). `robots.txt` ani podmienky sa preto nedali otvoriť a **žiadny
konektor na portál nebol napísaný**. Nič z tabuľky vyššie pri portáloch nie je záver —
je to stav „ešte neoverené".

### Čo treba pri každom portáli spraviť

1. Otvoriť `https://<doména>/robots.txt` — zapísať sem pravidlá pre `User-agent: *`
   (Disallow, Crawl-delay) a či sú cesty výsledkov a detailov povolené.
2. Nájsť AGB / Nutzungsbedingungen a odpísať sem doslova (s číslom paragrafu) vetu
   o automatizovanom prístupe, crawleroch, „Auslesen" alebo o právach k databáze.
3. Ak je automatický prístup výslovne zakázaný → konektor **nepísať**, zapísať to sem
   a osloviť prevádzkovateľa (API, partnerský feed, písomný súhlas).
4. Ak zakázaný nie je → uložiť jednu stránku výsledkov a jeden detail do
   `app/lib/lodging/sources/fixtures/`, napísať konektor a test na tej vzorke.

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
