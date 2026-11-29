-- Fan-Out Engine: results prompt by prompt, and the company's list of actions.
-- The results of a Run are read per prompt (who is named most, which pages were cited, how far the company's own
-- pages got), not per group of searches. What follows from them goes to one list per company: articles, and
-- changes to make by hand. Additive. The earlier tables (fo_query_groups, fo_cards, fo_insights, fo_topics) are
-- kept with their rows and are no longer read or written.
-- Rollback: drop table public.fo_actions; drop table public.fo_prompt_results;

create table if not exists public.fo_prompt_results (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  situation_id uuid not null references public.fo_situations(id) on delete cascade,
  scenario_run_id uuid not null references public.fo_scenario_runs(id) on delete cascade,
  prompt_id uuid not null references public.fo_prompts(id) on delete cascade,
  verdict text not null check (verdict in ('none', 'first', 'behind')),  -- no companies recommended / the company is named most / others are named more
  stats jsonb not null default '{}'::jsonb,             -- the app's counts at the time the result was read
  how jsonb not null default '[]'::jsonb,               -- how each brand named more came to be named: own_page / third_party / memory (app)
  pages jsonb not null default '[]'::jsonb,             -- the pages read, and whether each could be read (their text is not kept)
  analysis jsonb not null default '{}'::jsonb,          -- the AI's estimate: { fit, lessons } where the company wins; { rivals, need, fromWins } where it does not
  details jsonb not null default '{}'::jsonb,           -- the exact request and reply
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (scenario_run_id, prompt_id)
);
create index if not exists fo_prompt_results_situation_idx on public.fo_prompt_results (situation_id, scenario_run_id);
create index if not exists fo_prompt_results_wins_idx on public.fo_prompt_results (company_id, updated_at desc) where verdict = 'first';

create table if not exists public.fo_actions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  type text not null check (type in ('article', 'commercial_page', 'core_page', 'faq', 'off_site')),
  title text not null,
  what text not null default '',                        -- exactly what to write, add or change
  why text not null default '',                         -- one sentence pointing to the counts or the pages (AI, an estimate)
  searches jsonb not null default '[]'::jsonb,          -- article: the searches it must answer
  cover jsonb not null default '[]'::jsonb,             -- article: 3 to 6 lines it must cover
  angle text not null default '',                       -- article: where the company fits in the answer
  page text not null default '',                        -- core page / FAQ: the address of the page to change
  evidence jsonb not null default '[]'::jsonb,          -- [{ result_id, situation_id, scenario_run_id, prompt_id, code, scenario, prompt, named, at }]: every prompt that led here
  status text not null default 'open' check (status in ('open', 'done', 'dismissed')),
  done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fo_actions_company_idx on public.fo_actions (company_id, status, created_at);
create index if not exists fo_actions_evidence_idx on public.fo_actions using gin (evidence jsonb_path_ops);

alter table public.fo_prompt_results enable row level security;
alter table public.fo_actions enable row level security;
do $$
declare
  t text;
begin
  foreach t in array array['fo_prompt_results', 'fo_actions'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t) then
      execute format('create policy "Authenticated users can manage %1$s" on public.%1$I for all to authenticated using (true) with check (true)', t);
    end if;
  end loop;
end $$;
