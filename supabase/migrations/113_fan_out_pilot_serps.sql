-- Fan-Out pilot 2 (2026-12-26): the Google results of the searches the Gemini API ran, to see whether a search
-- returns the pages the Gemini app cited. One row per pilot set, Scenario and search. Additive.
-- Rollback: drop table if exists public.fo_pilot_serps;
create table if not exists public.fo_pilot_serps (
  id uuid primary key default gen_random_uuid(),
  pilot text not null,
  company_id uuid not null,
  situation_id uuid not null references public.fo_situations(id) on delete cascade,
  query_key text not null,
  query text not null,
  status text not null check (status in ('ok', 'failed')),
  error text,
  results jsonb not null default '[]'::jsonb,
  cost numeric not null default 0,
  ran_at timestamptz not null default now(),
  unique (pilot, situation_id, query_key)
);
alter table public.fo_pilot_serps enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fo_pilot_serps') then
    create policy "Authenticated users can manage fo_pilot_serps" on public.fo_pilot_serps for all to authenticated using (true) with check (true);
  end if;
end $$;
