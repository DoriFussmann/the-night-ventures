-- Fan-Out: the pilot table takes Google AI Mode captures (2026-12-28; DataForSEO's AI Mode SERP API, one
-- answer per prompt). Only the list of engines a row may name is widened. Additive: no row changes.
-- Rollback (only once no 'ai_mode' row is left: delete from public.fo_pilot_captures where engine = 'ai_mode';):
--   alter table public.fo_pilot_captures drop constraint if exists fo_pilot_captures_engine_check;
--   alter table public.fo_pilot_captures add constraint fo_pilot_captures_engine_check check (engine in ('gemini_app', 'gemini_api'));
alter table public.fo_pilot_captures drop constraint if exists fo_pilot_captures_engine_check;
alter table public.fo_pilot_captures add constraint fo_pilot_captures_engine_check check (engine in ('gemini_app', 'gemini_api', 'ai_mode'));
