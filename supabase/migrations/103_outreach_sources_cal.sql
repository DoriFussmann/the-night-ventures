-- Analytics → Outreach: optional Cal.com source for calls booked, per company.
-- cal_key_enc is AES-256-GCM ciphertext (LOGINS_ENCRYPTION_KEY), written only by
-- the analytics function. cal_event_types: event type slugs to count (empty = all).
-- Additive only. Safe to re-run.
-- Rollback: alter table public.outreach_sources drop column if exists cal_key_enc,
--   drop column if exists cal_key_hint, drop column if exists cal_event_types;

alter table public.outreach_sources add column if not exists cal_key_enc text not null default '';
alter table public.outreach_sources add column if not exists cal_key_hint text not null default '';
alter table public.outreach_sources add column if not exists cal_event_types text[] not null default '{}';
