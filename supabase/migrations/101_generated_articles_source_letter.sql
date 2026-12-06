-- Articles library: a newsletter letter imported from the company's site
-- (hey-rupert portal "Push to Night Ventures") is saved with source 'letter'.
-- Additive: widens the check on generated_articles.source; no row changes.
-- The constraint was created inline by 054, so Postgres named it
-- generated_articles_source_check.
--
-- Rollback (only once no row uses 'letter'; check first with
--   select count(*) from public.generated_articles where source = 'letter';):
--   alter table public.generated_articles drop constraint generated_articles_source_check;
--   alter table public.generated_articles add constraint generated_articles_source_check
--     check (source in ('pillar', 'cluster', 'modify', 'idea'));

alter table public.generated_articles
  drop constraint if exists generated_articles_source_check;

alter table public.generated_articles
  add constraint generated_articles_source_check
  check (source in ('pillar', 'cluster', 'modify', 'idea', 'letter'));
