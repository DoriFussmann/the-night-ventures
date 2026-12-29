-- Fan-Out: which engines a Run asks (2026-12-28): any of 'chatgpt', 'gemini', 'ai_mode'.
-- null = every engine (all the Runs made before this column, and every Run that picks them all).
-- Additive. Rollback: alter table public.fo_scenario_runs drop column if exists engines;
alter table public.fo_scenario_runs add column if not exists engines text[];
