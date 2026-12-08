-- Analytics → Outreach: one email-outreach source per company (Instantly today).
-- The API key is stored encrypted (AES-256-GCM, LOGINS_ENCRYPTION_KEY, the same
-- key as company_logins) by the analytics function; this table never holds a
-- readable key. RLS on with no policies: only the service role can read or write.
-- Additive only. Safe to re-run.
-- Rollback: drop table if exists public.outreach_sources;

create table if not exists public.outreach_sources (
  company_id uuid primary key references public.companies (id) on delete cascade,
  provider text not null default 'instantly' check (provider in ('instantly')),
  api_key_enc text not null default '',
  api_key_hint text not null default '',
  campaign_ids text[] not null default '{}',
  utm_source text not null default 'instantly',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.outreach_sources is
  'Analytics Outreach view. api_key_enc is AES-256-GCM ciphertext written by /api/audit-snapshot (analytics.outreach.save); never plain text.';

alter table public.outreach_sources enable row level security;
revoke all on public.outreach_sources from anon, authenticated;
