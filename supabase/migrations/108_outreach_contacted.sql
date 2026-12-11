-- Analytics → Outreach → Controls: the gate now keeps out, across all of a company's
-- campaigns (CEO, 2026-12-11; Rupert's own campaigns only, never client campaigns):
--   1. every exclusion of the company, whichever of its campaigns it was made in;
--   2. every address already put into one of its saved campaigns.
-- outreach_contacted: one row per company and address (lower-cased by the app) that was in, or was
--   moved by the gate into, one of the company's saved campaigns. source 'campaign' = read
--   from the campaign's leads (first sync of a campaign); 'moved' = moved in by the gate.
-- outreach_sources.contacted_synced: campaign id → { "done_at": time of the last full read }
--   (read again after 7 days), or { "after": cursor } while a read is under way.
-- outreach_sources.pending_moves: moves Instantly had not finished when a Refresh ended
--   ([{ job, campaign, ids, emails, at }]; dropped after a day); the next Refresh records them once done. Their
--   leads are neither deleted nor moved meanwhile.
-- RLS on with no policies: only the service role (the analytics function) can read or write.
-- Additive only. Safe to re-run.
-- Rollback: drop table if exists public.outreach_contacted;
--   alter table public.outreach_sources drop column if exists contacted_synced,
--     drop column if exists pending_moves;

create table if not exists public.outreach_contacted (
  company_id uuid not null references public.companies (id) on delete cascade,
  email text not null,
  campaign_id text not null default '',
  source text not null default 'campaign',
  created_at timestamptz not null default now(),
  primary key (company_id, email),
  constraint outreach_contacted_source check (source in ('campaign', 'moved'))
);

comment on table public.outreach_contacted is
  'Analytics Outreach Controls: addresses already in one of the company''s saved campaigns; the holding-list gate never moves them in again.';

alter table public.outreach_contacted enable row level security;
revoke all on public.outreach_contacted from anon, authenticated;

alter table public.outreach_sources add column if not exists contacted_synced jsonb not null default '{}';
alter table public.outreach_sources add column if not exists pending_moves jsonb not null default '[]';
