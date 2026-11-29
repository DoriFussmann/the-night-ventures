-- Fan-Out Engine: prompts as pairs, and the buyer profile.
-- A Scenario's prompts are now three angles, each asked as a Bare ask and as an Ask with context (six prompts),
-- and the persona is built from a neutral buyer profile taken once from the ICP, never from the ICP itself.
-- Additive: prompts and Runs written before this keep their types (short, medium, long).
-- Rollback: drop table public.fo_buyer_profiles; alter table public.fo_prompts drop column angle_no;
--   alter table public.fo_situations alter column runs set default 7;
--   (the form check can stay widened; restoring it needs no bare/context rows to exist).

alter table public.fo_prompts drop constraint if exists fo_prompts_form_check;
alter table public.fo_prompts add constraint fo_prompts_form_check
  check (form in ('bare', 'context', 'medium', 'short', 'long'));

alter table public.fo_prompts
  add column if not exists angle_no integer check (angle_no between 1 and 3);  -- which What matters item the prompt leads with; null for the user's own and for earlier prompts

alter table public.fo_situations alter column runs set default 10;

create table if not exists public.fo_buyer_profiles (
  company_id uuid primary key references public.companies(id) on delete cascade,
  profile jsonb not null default '{}'::jsonb,           -- { role, context, knows, vocabulary: [] }: who the buyer is, nothing about the company
  confirmed_at timestamptz,                             -- set when the user approves it
  details jsonb not null default '{}'::jsonb,           -- the exact request and reply
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.fo_buyer_profiles enable row level security;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fo_buyer_profiles') then
    create policy "Authenticated users can manage fo_buyer_profiles" on public.fo_buyer_profiles for all to authenticated using (true) with check (true);
  end if;
end $$;
