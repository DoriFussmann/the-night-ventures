-- Fan-Out: how each tracked brand is named in an answer of the second engine (Recommended / Listed / Qualified,
-- with the quoted phrase), as fo_runs.mention_labels holds it for ChatGPT's answers. Additive.
-- Rollback: alter table public.fo_engine_runs drop column if exists mention_labels;
alter table public.fo_engine_runs add column if not exists mention_labels jsonb not null default '{}'::jsonb;
