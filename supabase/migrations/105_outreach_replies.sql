-- Analytics → Outreach → Replies: an email alert when a new (non-automatic) reply to
-- one of the company's saved campaigns arrives.
-- outreach_sources:
--   alert_email: where alerts go ('' = alerts off).
--   alert_hooks: campaign id → Instantly webhook id (event reply_received), created by
--     analytics.outreach.alerts.save; '' for a campaign whose webhook could not be created.
--   alert_secret_hash: SHA-256 (hex) of the secret Instantly sends in the x-tnv-hook
--     header of every webhook delivery. The secret itself is never stored.
--   alerts_checked_at: replies filed before this (minus a 10-minute overlap) were
--     already looked at.
--   alerts_on_at: when alerts were turned on; replies filed before it never alert.
--   alerts_hook_at: the last webhook delivery that passed the secret check.
--   alerts_pending_until: the single waiting slot for webhook bursts (one delivery
--     waits for the next check; the others answer at once). Null when free.
--   alert_base_url: the app's address when alerts were saved (for the link in the alert
--     and the webhook target).
--   alerts_error: the last failed check or send ('' after a good one).
-- outreach_reply_alerts: one row per reply alerted on. The insert (on conflict do
-- nothing) comes before the email, so two webhook deliveries never alert twice; rows
-- are deleted again when the email could not be sent, so the next check retries.
-- RLS on with no policies: only the service role (the analytics function) can read or write.
-- Additive only. Safe to re-run.
-- Rollback: drop table if exists public.outreach_reply_alerts;
--   alter table public.outreach_sources drop column if exists alert_email,
--     drop column if exists alert_hooks, drop column if exists alert_secret_hash,
--     drop column if exists alerts_checked_at, drop column if exists alert_base_url,
--     drop column if exists alerts_error, drop column if exists alerts_on_at,
--     drop column if exists alerts_hook_at, drop column if exists alerts_pending_until;

alter table public.outreach_sources add column if not exists alert_email text not null default '';
alter table public.outreach_sources add column if not exists alert_hooks jsonb not null default '{}';
alter table public.outreach_sources add column if not exists alert_secret_hash text not null default '';
alter table public.outreach_sources add column if not exists alerts_checked_at timestamptz null;
alter table public.outreach_sources add column if not exists alert_base_url text not null default '';
alter table public.outreach_sources add column if not exists alerts_error text not null default '';
alter table public.outreach_sources add column if not exists alerts_on_at timestamptz null;
alter table public.outreach_sources add column if not exists alerts_hook_at timestamptz null;
alter table public.outreach_sources add column if not exists alerts_pending_until timestamptz null;

create table if not exists public.outreach_reply_alerts (
  company_id uuid not null references public.companies (id) on delete cascade,
  email_id text not null,
  campaign_id text not null default '',
  lead_email text not null default '',
  alerted_at timestamptz not null default now(),
  primary key (company_id, email_id)
);

comment on table public.outreach_reply_alerts is
  'Analytics Outreach Replies: replies already alerted on (dedupe). Written by /api/audit-snapshot (analytics.outreach.hook and the daily cron).';

alter table public.outreach_reply_alerts enable row level security;
revoke all on public.outreach_reply_alerts from anon, authenticated;
