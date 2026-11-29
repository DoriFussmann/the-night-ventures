-- Fan-Out Engine: steps 1 to 4 rebuilt from the top.
-- The Situation is one text with an Intent (Discovery / Comparison / Decision). Six fixed personas are written from
-- it, and each persona asks the same question in three writing styles (18 prompts). A Run asks each prompt 5 times.
-- Additive: new columns and a new default. No row is changed. Scenarios written before this have no intent and keep
-- their Runs and results; they move to the new flow only when the user confirms their Situation. The columns that are
-- no longer written for new Scenarios (who, trigger_event, goal, direction, variant_of, persona) and the table
-- fo_buyer_profiles are left as they are.
-- The check on fo_situations.runs (between 1 and 10) already allows 5.
-- Rollback:
--   alter table public.fo_prompts drop column if exists style, drop column if exists persona;
--   alter table public.fo_situations drop column if exists personas, drop column if exists intent;
--   alter table public.fo_situations alter column runs set default 10;

alter table public.fo_situations
  add column if not exists intent text check (intent in ('discovery', 'comparison', 'decision')),  -- what the prompts ask ChatGPT for; null for Scenarios written before 2026-11-29
  add column if not exists personas jsonb not null default '[]'::jsonb;                            -- [{ key, text }]: the six personas, in their fixed order

alter table public.fo_prompts
  add column if not exists persona text check (persona in ('new', 'knows', 'veteran', 'speed', 'cost', 'quality')),  -- the persona the prompt is written for; null for earlier prompts
  add column if not exists style text check (style in ('polished', 'everyday', 'rough'));                            -- its writing style; null for the user's own and for earlier prompts

alter table public.fo_situations alter column runs set default 5;
