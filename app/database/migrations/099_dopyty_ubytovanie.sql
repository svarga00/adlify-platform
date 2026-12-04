-- ============================================================================
-- 099 — Dopyty majiteľom ubytovaní: odoslanie zo schránky a odpoveď
-- ============================================================================
-- Dopyt (danubra_accommodation_inquiries, 097) dostáva údaje o odoslaní:
--   to_email, mailbox_id   komu a z ktorej schránky e-mail odišiel
--   message_id             Message-ID e-mailu (odpoveď majiteľa sa k nemu spáruje)
--   mail_message_id        riadok v Správach (danubra_mail_messages)
--   error                  prečo e-mail neodišiel (stav ostáva draft)
--   reminder_of            pripomienka k staršiemu dopytu
--   quoted_price_pppn      cena za osobu a noc, ktorú povedal majiteľ
-- Bezpečné spustiť opakovane.
-- ============================================================================
alter table danubra_accommodation_inquiries add column if not exists to_email text;
alter table danubra_accommodation_inquiries add column if not exists mailbox_id uuid references danubra_mailboxes(id) on delete set null;
alter table danubra_accommodation_inquiries add column if not exists message_id text;
alter table danubra_accommodation_inquiries add column if not exists mail_message_id uuid;
alter table danubra_accommodation_inquiries add column if not exists error text;
alter table danubra_accommodation_inquiries add column if not exists reminder_of uuid references danubra_accommodation_inquiries(id) on delete set null;
alter table danubra_accommodation_inquiries add column if not exists quoted_price_pppn numeric(10,2)
  check (quoted_price_pppn is null or quoted_price_pppn >= 0);

create index if not exists danubra_accommodation_inquiries_status_idx on danubra_accommodation_inquiries (status, sent_at);
create index if not exists danubra_accommodation_inquiries_msg_idx on danubra_accommodation_inquiries (message_id);

comment on column danubra_accommodation_inquiries.message_id is 'Message-ID odoslaného e-mailu — podľa neho sa v Správach nájde odpoveď majiteľa (099).';
comment on column danubra_accommodation_inquiries.quoted_price_pppn is 'Cena za osobu a noc podľa odpovede majiteľa (099).';
