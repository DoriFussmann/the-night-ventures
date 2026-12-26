-- Fan-Out: Google's figures for a keyword, kept per company (2026-12-26: "Keywords to promote", the list across
-- all Scenarios). One row per company and keyword as DataForSEO keys it (lower case, single spaces). A keyword
-- looked up once is not paid for again until it is asked again. Additive.
-- Rollback: drop table if exists public.fo_keyword_figures;
create table if not exists public.fo_keyword_figures (
  company_id uuid not null,
  keyword text not null,
  figures jsonb not null default '{}'::jsonb,   -- { volume, difficulty, cpc, competition, intent }; {} = looked up, Google has nothing
  looked_at timestamptz not null default now(),
  primary key (company_id, keyword)
);
alter table public.fo_keyword_figures enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fo_keyword_figures') then
    create policy "Authenticated users can manage fo_keyword_figures" on public.fo_keyword_figures for all to authenticated using (true) with check (true);
  end if;
end $$;
