-- Fan-Out: a second engine beside ChatGPT (2026-12-26: the Gemini app). Kept apart from fo_runs so that nothing
-- that reads a Run's ChatGPT answers changes: the same prompts and run numbers, asked of another engine.
--  fo_engine_runs      one answer of the engine's app (what a user gets): who is named, what is cited.
--  fo_engine_searches  the searches the engine's API ran for a prompt on the app's model: "likely searches",
--                      never shown as what the app ran.
--  fo_engine_serps     Google's results for each likely search.
-- Additive. Rollback: drop table if exists public.fo_engine_serps, public.fo_engine_searches, public.fo_engine_runs;
create table if not exists public.fo_engine_runs (
  id uuid primary key default gen_random_uuid(),
  scenario_run_id uuid not null references public.fo_scenario_runs(id) on delete cascade,
  company_id uuid not null,
  situation_id uuid not null,
  prompt_id uuid not null,
  run_no int not null,
  engine text not null,
  status text not null check (status in ('ok', 'failed')),
  error text,
  model text,
  answer text,
  cited jsonb not null default '[]'::jsonb,
  raw jsonb,
  cost numeric not null default 0,
  seconds numeric,
  ran_at timestamptz not null default now(),
  unique (scenario_run_id, engine, prompt_id, run_no)
);
create index if not exists fo_engine_runs_company_idx on public.fo_engine_runs (company_id, ran_at);
create table if not exists public.fo_engine_searches (
  id uuid primary key default gen_random_uuid(),
  scenario_run_id uuid not null references public.fo_scenario_runs(id) on delete cascade,
  company_id uuid not null,
  prompt_id uuid not null,
  engine text not null,
  status text not null check (status in ('ok', 'failed')),
  error text,
  model text,
  queries jsonb not null default '[]'::jsonb,
  cited jsonb not null default '[]'::jsonb,
  raw jsonb,
  ran_at timestamptz not null default now(),
  unique (scenario_run_id, engine, prompt_id)
);
create table if not exists public.fo_engine_serps (
  id uuid primary key default gen_random_uuid(),
  scenario_run_id uuid not null references public.fo_scenario_runs(id) on delete cascade,
  company_id uuid not null,
  engine text not null,
  query_key text not null,
  query text not null,
  status text not null check (status in ('ok', 'failed')),
  error text,
  results jsonb not null default '[]'::jsonb,
  cost numeric not null default 0,
  ran_at timestamptz not null default now(),
  unique (scenario_run_id, engine, query_key)
);
create index if not exists fo_engine_serps_company_idx on public.fo_engine_serps (company_id, ran_at);
alter table public.fo_engine_runs enable row level security;
alter table public.fo_engine_searches enable row level security;
alter table public.fo_engine_serps enable row level security;
do $$ declare t text; begin
  foreach t in array array['fo_engine_runs', 'fo_engine_searches', 'fo_engine_serps'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t) then
      execute format('create policy "Authenticated users can manage %s" on public.%I for all to authenticated using (true) with check (true)', t, t);
    end if;
  end loop;
end $$;
