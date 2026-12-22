-- Fan-Out → AEO Generation: additions to an existing article.
-- An action "upgrade an existing article" becomes a set of additions (a section, a table, questions and answers,
-- a line), each with the place it goes. They are reviewed in AEO Generation and sent to the site as a pull
-- request. A modification only adds: the article's own text is never rewritten (lib/fan-out/modify.js).
-- Additive only; safe on production.
-- Rollback: drop table if exists public.aeo_modifications;

create table if not exists public.aeo_modifications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  -- The Fan-Out action it came from. Kept when the action is removed.
  action_id uuid references public.fo_actions (id) on delete set null,
  slug text not null,
  path text not null default '',
  url text not null default '',
  title text not null default '',
  status text not null default 'draft'
    check (status in ('draft', 'sending', 'sent', 'discarded')),
  -- [{ id, kind: section | table | faq | line, place: intro | section | new_section, anchor, heading, markdown, why, serves: [], on }]
  additions jsonb not null default '[]'::jsonb,
  -- The article's body and file sha when the additions were written (the preview; the site's file is read again on send).
  base_body text not null default '',
  base_sha text not null default '',
  -- { action_title, what, why, searches: [], codes: [] }
  source jsonb not null default '{}'::jsonb,
  branch text not null default '',
  pr_url text not null default '',
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists aeo_modifications_company_idx on public.aeo_modifications (company_id, status);
-- One open set of additions per action.
create unique index if not exists aeo_modifications_action_open_idx
  on public.aeo_modifications (action_id) where status in ('draft', 'sending');

alter table public.aeo_modifications enable row level security;
drop policy if exists "Authenticated users can manage aeo_modifications" on public.aeo_modifications;
create policy "Authenticated users can manage aeo_modifications"
  on public.aeo_modifications for all to authenticated using (true) with check (true);
