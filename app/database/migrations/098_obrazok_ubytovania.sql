-- ============================================================================
-- 098 — Hľadanie ubytovania: náhľadový obrázok a ručne pridané ponuky
-- ============================================================================
-- image_url  adresa náhľadového obrázka (og:image) z VLASTNÉHO webu ubytovania,
--            alebo adresa, ktorú človek vložil pri ručnom pridaní ponuky.
--            Obrázok sa nekopíruje — appka ho len zobrazí z pôvodnej adresy.
-- added_manually  ponuku zapísal človek (napr. z portálu, ktorý si otvoril
--            v prehliadači), nenašlo ju automatické hľadanie.
-- Bezpečné spustiť opakovane.
-- ============================================================================
alter table danubra_accommodation_results add column if not exists image_url text;
alter table danubra_accommodation_results add column if not exists added_manually boolean not null default false;

alter table danubra_accommodation_results drop constraint if exists danubra_accommodation_results_image_https;
alter table danubra_accommodation_results add constraint danubra_accommodation_results_image_https
  check (image_url is null or image_url ~* '^https://');

comment on column danubra_accommodation_results.image_url is 'Náhľadový obrázok z vlastného webu ubytovania (og:image) alebo vložený ručne. Len https, nekopíruje sa (098).';
comment on column danubra_accommodation_results.added_manually is 'Ponuku zapísal človek ručne, nie automatické hľadanie (098).';
