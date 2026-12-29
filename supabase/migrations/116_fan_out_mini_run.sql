-- Fan-Out: a mini run (CEO, 2026-12-28): every prompt asked once, for a quick look. Marked on the Run so it is
-- named as one, never becomes the Baseline, and is left out of the scale, the keywords and the actions. Additive.
-- Rollback: alter table public.fo_scenario_runs drop column if exists mini;
alter table public.fo_scenario_runs add column if not exists mini boolean not null default false;
