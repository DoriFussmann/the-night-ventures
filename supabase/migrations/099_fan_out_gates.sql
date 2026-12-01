-- Fan-Out Engine: "Should the company have been named?", answered by the user per persona of a Scenario.
-- Where the company is named in fewer than a third of a persona's answers, the persona counts as "should have
-- been named" until the user confirms it asks for something the company does not offer ('not_ours'), with a
-- short reason. One row per persona per Scenario; it holds across the Runs of that Scenario. No row means the
-- user has not decided, which counts as "should have been named". The reasons become the record of what the
-- company does not offer. Additive.
-- Rollback: drop table public.fo_gates;

create table if not exists public.fo_gates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  situation_id uuid not null references public.fo_situations(id) on delete cascade,
  persona text not null,                                -- the persona key (new, knows, veteran, speed, cost, quality)
  verdict text not null check (verdict in ('ours', 'not_ours')),
  reason text not null default '',                      -- why it is not something the company offers (required by the page for 'not_ours')
  decided_at timestamptz not null default now(),
  unique (situation_id, persona)
);
create index if not exists fo_gates_company_idx on public.fo_gates (company_id, verdict);

alter table public.fo_gates enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fo_gates') then
    create policy "Authenticated users can manage fo_gates" on public.fo_gates for all to authenticated using (true) with check (true);
  end if;
end $$;
