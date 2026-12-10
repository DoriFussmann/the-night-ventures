-- Analytics → Outreach → Replies as a daily triage: one row per company + campaign +
-- lead (the unit the CEO empties), sorted by an AI class, and a daily summary email at
-- 5pm Pacific instead of one alert per reply.
-- outreach_reply_threads:
--   last_email_id / last_reply_at / thread_id / from_name / subject / preview / inbox /
--     is_auto: the latest reply that counts (the latest real reply; an automatic reply
--     only when the lead has sent no real one), kept so the list and the summary need
--     no Instantly call.
--   class: 'interest' | 'not_sure' | 'no_interest' (final, after the second-layer check
--     against Instantly's ai_interest_value); class_reason: one short sentence.
--   ai_class / ai_confident: what the AI said; instantly_score: ai_interest_value (0–1).
--   classified_email_id: the reply the class belongs to (≠ last_email_id = to be sorted).
--   class_manual: the CEO moved it; syncs keep the class until a new reply arrives.
--   opened_email_id: the last reply opened in TNV (unread = ≠ last_email_id).
--   resolved_at / resolved_email_id: resolved only while resolved_email_id = last_email_id,
--     so a newer real reply opens the thread again.
--   excluded_at / exclude_error: automatic exclusion after a certain "no interest".
--   digest_sent_at: when this thread was last in a daily summary ("New" = replied since).
-- outreach_sources:
--   digest_sent_on: the Pacific date of the last daily summary (claimed before sending).
--   triage_synced: campaign id → newest timestamp_created read (where the next sync starts).
-- outreach_reply_alerts (105) is no longer written or read; it stays with its rows.
-- RLS on with no policies: only the service role (the analytics function) can read or write.
-- Additive only. Safe to re-run.
-- Rollback: drop table if exists public.outreach_reply_threads;
--   alter table public.outreach_sources drop column if exists digest_sent_on,
--     drop column if exists triage_synced;

create table if not exists public.outreach_reply_threads (
  company_id uuid not null references public.companies (id) on delete cascade,
  campaign_id text not null,
  lead_email text not null,
  last_email_id text not null default '',
  last_reply_at timestamptz null,
  thread_id text not null default '',
  from_name text not null default '',
  subject text not null default '',
  preview text not null default '',
  inbox text not null default '',
  is_auto boolean not null default false,
  class text null,
  class_reason text not null default '',
  class_manual boolean not null default false,
  ai_class text null,
  ai_confident boolean not null default false,
  instantly_score numeric null,
  classified_email_id text not null default '',
  classified_at timestamptz null,
  opened_email_id text not null default '',
  resolved_at timestamptz null,
  resolved_email_id text null,
  excluded_at timestamptz null,
  exclude_error text not null default '',
  digest_sent_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, campaign_id, lead_email),
  constraint outreach_reply_threads_class check (class is null or class in ('interest', 'not_sure', 'no_interest')),
  constraint outreach_reply_threads_ai_class check (ai_class is null or ai_class in ('interest', 'not_sure', 'no_interest')),
  constraint outreach_reply_threads_lead_lower check (lead_email = lower(lead_email))
);

create index if not exists outreach_reply_threads_company_resolved_idx
  on public.outreach_reply_threads (company_id, resolved_at);

comment on table public.outreach_reply_threads is
  'Analytics Outreach Replies triage: one row per company, campaign and lead with the latest reply and its class. Written by /api/audit-snapshot (analytics.outreach.triage*, the hook and the daily summary cron).';

alter table public.outreach_reply_threads enable row level security;
revoke all on public.outreach_reply_threads from anon, authenticated;

alter table public.outreach_sources add column if not exists digest_sent_on date null;
alter table public.outreach_sources add column if not exists triage_synced jsonb not null default '{}';
