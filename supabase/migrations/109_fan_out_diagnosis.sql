-- Fan-Out: diagnosis by rung and recommendations (spec docs/fan-out-diagnosis-spec.md, section 7). Additive.
-- Two new kinds of action, both briefs for the SEO agency: technical_fix (a page blocked, not indexed, never crawled
-- or unreadable without a browser) and agency_seo (a page that answers a search and ranks low on Google and Bing).
-- The checks of a Run (rank checks, robots.txt, pages loaded through a browser, the cost of the pass) are cached on
-- the Run, so a second pass costs nothing.
--
-- Rollback (rows of the two new kinds must go first, or the old check refuses them):
--   delete from public.fo_actions where type in ('technical_fix', 'agency_seo');
--   alter table public.fo_actions drop constraint if exists fo_actions_type_check;
--   alter table public.fo_actions add constraint fo_actions_type_check check (type in (
--     'article', 'commercial_page', 'core_page', 'faq', 'off_site',
--     'new_article', 'upgrade_article', 'change_core_page', 'add_core_page', 'decision', 'monitor'));
--   alter table public.fo_scenario_runs drop column if exists checks;

alter table public.fo_actions drop constraint if exists fo_actions_type_check;
alter table public.fo_actions add constraint fo_actions_type_check check (type in (
  'article', 'commercial_page', 'core_page', 'faq', 'off_site',                                    -- the earlier gap reading
  'new_article', 'upgrade_article', 'change_core_page', 'add_core_page', 'decision', 'monitor',     -- by outcome, and by rung
  'technical_fix', 'agency_seo'                                                                    -- for the SEO agency (migration 109)
));

alter table public.fo_scenario_runs add column if not exists checks jsonb not null default '{}'::jsonb; -- { serp: { <search>: { google, bing } }, robots: { domain, groups }, pages: { <url key>: { rendered, text } } }
