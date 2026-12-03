-- ============================================================================
-- 097 — Hľadanie ubytovania pre zákazku (portály, vzdialenosti, dopyty)
-- ============================================================================
-- Človek zadá adresu stavby, termín a počet ľudí. Server prehľadá zdroje
-- (app/lib/lodging/sources), prepočíta ceny na osobu a noc, dopočíta cestu
-- na stavbu a výsledky uloží k hľadaniu. Majiteľom sa potom posiela nemecký
-- dopyt; „voľné" vzniká až po odpovedi majiteľa, nikdy z inzerátu.
--
--   danubra_accommodation_searches      jedno hľadanie (stavba, termín, stav)
--   danubra_accommodation_results       nájdené ubytovania k hľadaniu
--   danubra_accommodation_inquiries     dopyty majiteľom a ich odpovede
--   danubra_geocode_cache               adresa → súradnice (neplatí sa dvakrát)
--   danubra_accommodation_source_cache  výsledky zdroja na 24 hodín
--
-- Adresa a kontakt ubytovania sú interný údaj: tabuľky číta len člen appky
-- s právom na Ubytovania alebo Zákazky, anonym nemá nič. Obe cache píše
-- a číta len server (service role) — bez politík pre prihlásených.
-- Sumy sú numeric(10,2). Nič sa nemaže, zmazanie = archív (066).
--
-- Bezpečné spustiť opakovane.
-- ============================================================================

-- ── 1. Hľadania ─────────────────────────────────────────────────────────────
create table if not exists danubra_accommodation_searches (
  id              uuid primary key default gen_random_uuid(),
  subcontract_id  uuid references danubra_subcontracts(id) on delete set null,
  site_address    text not null check (length(btrim(site_address)) >= 3),
  site_lat        double precision,
  site_lng        double precision,
  site_label      text,
  date_from       date not null,
  date_to         date not null,
  persons         integer not null check (persons between 1 and 200),
  radius_km       integer not null default 25 check (radius_km between 1 and 100),
  max_price_pppn  numeric(10,2) check (max_price_pppn is null or max_price_pppn >= 0),
  max_drive_min   integer check (max_drive_min is null or max_drive_min between 1 and 600),
  requirements    jsonb not null default '{}'::jsonb,
  sources         text[] not null default '{}',
  status          text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  progress        jsonb not null default '{}'::jsonb,
  source_errors   jsonb not null default '{}'::jsonb,
  error           text,
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz not null default now(),
  created_by      uuid default auth.uid(),
  archived_at     timestamptz,
  archived_by     uuid,
  check (date_to > date_from)
);
create index if not exists danubra_accommodation_searches_sub_idx on danubra_accommodation_searches (subcontract_id);
create index if not exists danubra_accommodation_searches_created_idx on danubra_accommodation_searches (created_at desc);

comment on table danubra_accommodation_searches is 'Hľadanie ubytovania pre stavbu: adresa, termín, počet ľudí, stav behu (097).';
comment on column danubra_accommodation_searches.progress is 'Čo práve beží: { "<zdroj>": { state: running|done|cached|error, count } , step }';
comment on column danubra_accommodation_searches.source_errors is 'Chyby zdrojov { "<zdroj>": "správa" } — hľadanie kvôli nim nepadá.';

-- ── 2. Výsledky ─────────────────────────────────────────────────────────────
create table if not exists danubra_accommodation_results (
  id               uuid primary key default gen_random_uuid(),
  search_id        uuid not null references danubra_accommodation_searches(id) on delete cascade,
  title            text not null,
  address          text,
  postal_code      text,
  city             text,
  lat              double precision,
  lng              double precision,
  price_pppn       numeric(10,2) check (price_pppn is null or price_pppn >= 0),
  price_is_derived boolean not null default false,
  price_raw        text,
  price_total      numeric(10,2) check (price_total is null or price_total >= 0),
  capacity         integer check (capacity is null or capacity >= 0),
  min_stay_nights  integer check (min_stay_nights is null or min_stay_nights >= 0),
  amenities        jsonb not null default '{}'::jsonb,
  contact_name     text,
  phone            text,
  mobile           text,
  email            text,
  has_whatsapp     boolean not null default false,
  source_links     jsonb not null default '[]'::jsonb,
  distance_km      numeric(10,2) check (distance_km is null or distance_km >= 0),
  drive_min        integer check (drive_min is null or drive_min >= 0),
  flags            text[] not null default '{}',
  shortlisted      boolean not null default false,
  note             text,
  created_at       timestamptz not null default now(),
  created_by       uuid default auth.uid(),
  archived_at      timestamptz,
  archived_by      uuid
);
create index if not exists danubra_accommodation_results_search_idx on danubra_accommodation_results (search_id);

comment on table danubra_accommodation_results is 'Nájdené ubytovania k hľadaniu (097). Adresa a kontakt sú interné — nepatria do výstupov pre pracovníka ani klienta.';
comment on column danubra_accommodation_results.price_pppn is 'EUR za osobu a noc. null = cena na dopyt.';
comment on column danubra_accommodation_results.price_is_derived is 'Cena bola v inzeráte za izbu/byt/týždeň/mesiac a je prepočítaná.';
comment on column danubra_accommodation_results.source_links is 'Pole { source, url } — všetky inzeráty toho istého ubytovania.';
comment on column danubra_accommodation_results.flags is 'partial_capacity, min_stay, over_budget, too_far, no_coords, no_route, missing_requirements, requirements_unknown';

-- ── 3. Dopyty majiteľom ─────────────────────────────────────────────────────
create table if not exists danubra_accommodation_inquiries (
  id          uuid primary key default gen_random_uuid(),
  result_id   uuid not null references danubra_accommodation_results(id) on delete cascade,
  channel     text not null default 'email' check (channel in ('email', 'phone', 'whatsapp')),
  subject     text,
  body        text,
  sent_at     timestamptz,
  sent_by     uuid,
  status      text not null default 'draft' check (status in ('draft', 'sent', 'available', 'unavailable', 'no_reply')),
  reply_note  text,
  replied_at  timestamptz,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid(),
  archived_at timestamptz,
  archived_by uuid
);
create index if not exists danubra_accommodation_inquiries_result_idx on danubra_accommodation_inquiries (result_id);

comment on table danubra_accommodation_inquiries is 'Dopyt majiteľovi ubytovania a jeho odpoveď (097). „Voľné" je len tu, po odpovedi.';

-- ── 4. Cache adries a zdrojov (len server) ──────────────────────────────────
create table if not exists danubra_geocode_cache (
  id         uuid primary key default gen_random_uuid(),
  query      text not null unique,
  lat        double precision,
  lng        double precision,
  label      text,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid()
);
comment on table danubra_geocode_cache is 'Adresa (normalizovaná) → súradnice. lat/lng null = adresa sa nenašla (nepýta sa znova 30 dní).';

create table if not exists danubra_accommodation_source_cache (
  id         uuid primary key default gen_random_uuid(),
  source     text not null,
  cache_key  text not null,
  listings   jsonb not null default '[]'::jsonb,
  fetched_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  unique (source, cache_key)
);
comment on table danubra_accommodation_source_cache is 'Štruktúrované výsledky jedného zdroja pre ten istý dopyt — platia 24 hodín (097).';


-- ── 5. RLS ako pri ostatných tabuľkách (069, 066, 081) ──────────────────────
do $r$
declare t text;
begin
  foreach t in array array['danubra_accommodation_searches', 'danubra_accommodation_results', 'danubra_accommodation_inquiries'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists danubra_auth_all on %I', t);
    execute format($p$create policy danubra_auth_all on %I
      for all using (auth.role() = 'authenticated' or auth.role() = 'service_role')
      with check (auth.role() = 'authenticated' or auth.role() = 'service_role')$p$, t);
    execute format('drop policy if exists danubra_members_only on %I', t);
    execute format($p$create policy danubra_members_only on %I as restrictive for all
      using ((select danubra_is_member())) with check ((select danubra_is_member()))$p$, t);
    execute format('drop policy if exists danubra_hide_archived on %I', t);
    execute format('create policy danubra_hide_archived on %I as restrictive for select using (archived_at is null)', t);
    -- Zmazanie = archív (066).
    execute format('drop trigger if exists zz_danubra_archive on %I', t);
    execute format('create trigger zz_danubra_archive before delete on %I for each row execute function danubra_archive_instead_of_delete()', t);
    execute format('revoke all on %I from anon', t);

    -- Práva podľa modulu (072).
    execute format('drop policy if exists danubra_module_read on %I', t);
    execute format('drop policy if exists danubra_module_insert on %I', t);
    execute format('drop policy if exists danubra_module_update on %I', t);
    execute format('drop policy if exists danubra_module_delete on %I', t);
    execute format('create policy danubra_module_read on %I as restrictive for select using ((select danubra_table_ok(%L, false)))', t, t);
    execute format('create policy danubra_module_insert on %I as restrictive for insert with check ((select danubra_table_ok(%L, true)))', t, t);
    execute format('create policy danubra_module_update on %I as restrictive for update using ((select danubra_table_ok(%L, true))) with check ((select danubra_table_ok(%L, true)))', t, t, t);
    execute format('create policy danubra_module_delete on %I as restrictive for delete using ((select danubra_table_ok(%L, true)))', t, t);
  end loop;

  -- Cache: RLS zapnuté a žiadna politika — prihlásený ani anonym sa k nim
  -- nedostane, číta a píše ich len server (service role obchádza RLS).
  foreach t in array array['danubra_geocode_cache', 'danubra_accommodation_source_cache'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon', t);
    execute format('revoke all on %I from authenticated', t);
  end loop;
end $r$;

insert into danubra_table_modules (table_name, read_modules, write_modules, note) values
  ('danubra_accommodation_searches', '{accommodations,subcontracts}', '{accommodations,subcontracts}', 'Hľadanie ubytovania pre stavbu (097).'),
  ('danubra_accommodation_results', '{accommodations,subcontracts}', '{accommodations,subcontracts}', 'Nájdené ubytovania k hľadaniu — adresa a kontakt sú interné (097).'),
  ('danubra_accommodation_inquiries', '{accommodations,subcontracts}', '{accommodations,subcontracts}', 'Dopyty majiteľom ubytovaní a odpovede (097).'),
  ('danubra_geocode_cache', '{accommodations,subcontracts}', '{accommodations,subcontracts}', 'Cache adries — len server (097).'),
  ('danubra_accommodation_source_cache', '{accommodations,subcontracts}', '{accommodations,subcontracts}', 'Cache výsledkov zdrojov na 24 h — len server (097).')
on conflict (table_name) do update
  set read_modules = excluded.read_modules, write_modules = excluded.write_modules,
      note = excluded.note, updated_at = now();
