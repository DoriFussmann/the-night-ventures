-- Fan-Out: actions board (To Do / WIP / Done / Dismissed).
-- WIP is an open action the user has started: status stays 'open' (so the engine keeps merging into it and the
-- one-open-entry-per-key index still holds), and wip_at says when it was moved to WIP. Null = To Do.
-- Rollback: alter table public.fo_actions drop column if exists wip_at;
alter table public.fo_actions add column if not exists wip_at timestamptz;
