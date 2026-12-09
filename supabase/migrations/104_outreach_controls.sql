-- Analytics → Outreach → Controls: people excluded from a campaign for good, and the
-- Instantly lead list each campaign's new leads wait in ("holding list") until the
-- gate moves them into the campaign, minus excluded people. An excluded person's
-- leads are deleted in Instantly; this table is the permanent record.
-- outreach_exclusions: one row per company, campaign and address (stored lower-case).
-- Name and company are kept so a person can be matched again if they come back
-- under another address at the same company. RLS on with no policies: only the
-- service role (the analytics function) can read or write.
-- holding_lists: campaign id → { "id": Instantly lead list id, "name": list name }.
-- Only lists that Controls created are stored (never a list picked from the workspace).
-- Additive only. Safe to re-run.
-- Rollback: drop table if exists public.outreach_exclusions;
--   alter table public.outreach_sources drop column if exists holding_lists;

create table if not exists public.outreach_exclusions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  campaign_id text not null,
  email text not null,
  first_name text not null default '',
  last_name text not null default '',
  company_name text not null default '',
  company_domain text not null default '',
  created_at timestamptz not null default now(),
  created_by uuid null,
  constraint outreach_exclusions_unique unique (company_id, campaign_id, email),
  constraint outreach_exclusions_email_lower check (email = lower(email))
);

create index if not exists outreach_exclusions_company_campaign_idx
  on public.outreach_exclusions (company_id, campaign_id);

comment on table public.outreach_exclusions is
  'Analytics Outreach Controls: people never to be sent a campaign again. Written by /api/audit-snapshot (analytics.outreach.exclusions.apply); read by the holding-list gate.';

alter table public.outreach_exclusions enable row level security;
revoke all on public.outreach_exclusions from anon, authenticated;

alter table public.outreach_sources add column if not exists holding_lists jsonb not null default '{}';
