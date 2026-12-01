-- Fan-Out Engine: actions by outcome (stage 3 of the outcomes model).
-- The actions of a Scenario are worked out from the findings of its readings, by fixed rules, in seven kinds:
-- new_article, upgrade_article, change_core_page, add_core_page, off_site, decision, monitor. Each has a stable key
-- (its kind and what it is aimed at), so the same action reached from several personas or Scenarios is one entry,
-- and a structured spec (target page, points, searches, winning pages, quotes, the rule, what a page lacks, the
-- record of what works, the options of a decision). Additive: the rows of the earlier gap reading keep their kinds
-- (article, commercial_page, core_page, faq, off_site), have no key, and stay valid.
--
-- Rollback (rows of the new kinds must go first, or the old check refuses them):
--   delete from public.fo_actions where type in ('new_article', 'upgrade_article', 'change_core_page', 'add_core_page', 'decision', 'monitor');
--   drop index if exists public.fo_actions_open_key_idx;
--   alter table public.fo_actions drop column if exists spec;
--   alter table public.fo_actions drop column if exists key;
--   alter table public.fo_actions drop constraint if exists fo_actions_type_check;
--   alter table public.fo_actions add constraint fo_actions_type_check check (type in ('article', 'commercial_page', 'core_page', 'faq', 'off_site'));

alter table public.fo_actions add column if not exists key text;                                -- kind and target ("upgrade_article:heyrupert.com/articles/x"); null on rows of the earlier gap reading
alter table public.fo_actions add column if not exists spec jsonb not null default '{}'::jsonb; -- { target_url, target_title, points, searches, winning_pages, quotes, rule, rules, lacks, names, wins, options, notes, worded_by, order }

alter table public.fo_actions drop constraint if exists fo_actions_type_check;
alter table public.fo_actions add constraint fo_actions_type_check check (type in (
  'article', 'commercial_page', 'core_page', 'faq', 'off_site',                                    -- the earlier gap reading
  'new_article', 'upgrade_article', 'change_core_page', 'add_core_page', 'decision', 'monitor'      -- by outcome (off_site is in both)
));

-- Never two open entries with the same key for a company. Done and dismissed entries keep their key, as history.
create unique index if not exists fo_actions_open_key_idx on public.fo_actions (company_id, key) where status = 'open' and key is not null;
