-- Fan-Out: pilot captures of other engines (2026-12-25: Gemini, the app through DataForSEO and the API).
-- One row per prompt and engine of a pilot. Kept apart from fo_runs: nothing of a pilot is scored or shown
-- in a Run. Additive.
-- Rollback: drop table if exists public.fo_pilot_captures;
create table if not exists public.fo_pilot_captures (
  id uuid primary key default gen_random_uuid(),
  pilot text not null default 'gemini-1',
  company_id uuid not null,
  situation_id uuid not null references public.fo_situations(id) on delete cascade,
  prompt_id uuid not null,
  prompt_text text not null,
  engine text not null check (engine in ('gemini_app', 'gemini_api')),
  status text not null check (status in ('ok', 'failed')),
  error text,
  model text,
  answer text,
  queries jsonb not null default '[]'::jsonb,
  cited jsonb not null default '[]'::jsonb,
  search_results jsonb not null default '[]'::jsonb,
  thoughts jsonb not null default '[]'::jsonb,
  usage jsonb,
  raw jsonb,
  cost numeric not null default 0,
  seconds numeric,
  ran_at timestamptz not null default now(),
  unique (pilot, prompt_id, engine)
);
create index if not exists fo_pilot_captures_situation_idx on public.fo_pilot_captures (situation_id);
alter table public.fo_pilot_captures enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fo_pilot_captures') then
    create policy "Authenticated users can manage fo_pilot_captures" on public.fo_pilot_captures for all to authenticated using (true) with check (true);
  end if;
end $$;
