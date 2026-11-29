# STATUS — The Night Ventures (TNV)

Maintained by Claude at the end of every working session. Framework: "Operating Framework" doc in the Night Ventures Claude project.
Last updated: 2026-11-29 (Fan-Out: prompts as pairs, results by prompt).

## What this is
TNV is the CMS and control plane for all destination sites (hey-rupert and others). Each company lives at `/company/:companyId/...`. Feature areas:
- **AEO playbook, generation and fan-out:** strategy, briefs, month plans, hot takes.
- **Articles:** generate (`api/generate-article.js`), publish (`api/publish-to-site.js`), sync from live (`api/sync-from-live.js`).
- **Audit and external audit snapshot:** SEO audits, with a daily snapshot cron.
- **Analytics:** GSC, GA4, Bing.
- **Image generator:** `api/generate-image.js`.
- **Site build flow, core version, integrations.**
- Global admin at `/admin`, including the GitHub access card.

## Stack
- Vite, React 18 in **JS/JSX (not TS)**, Tailwind, Radix, react-router v6, react-query. Routes are in `src/App.jsx`, tool pages in `src/pages/tools/`, browser Supabase client in `src/lib/supabase.js`.
- `api/*.js` holds 21 Vercel serverless handlers, which are thin and delegate to `lib/<feature>/`. Locally, `vite.config.js` serves `api/` under `vite dev`.
- `tools/builder/` is a separate Python and HTML builder for a published Claude artifact, not imported by the app. When it changes, also commit `tools/builder/built/builder.html`.

## How to build / check
| Command | Notes |
|---|---|
| `npm run build` | vite build |
| `npm run lint` | `eslint . --quiet` |
| `npm run typecheck` | `tsc -p jsconfig.json` |
| `npm test` | `node --test tests/*.mjs`: 3 node:test files (fanOut, hotTakes, monthPlan). `node --test tests/` fails on Node 22. |
Typecheck baseline: **805 errors on main** (2026-11-27), almost all TS2322 from untyped UI components (`Button`, `Textarea`, …). Every new use of those components adds one. The gate is "no new kinds of error", not the count.

There is no CI and no `.github/` folder.

## Deploy
- Merging to `main` deploys to production on Vercel (assumed to be Git integration, not yet verified).
- `vercel.json` routes `/api/check-article-update?action=X` to `/api/X` for 10 actions, and sends everything else to the SPA's `index.html`. Keep using this pattern for new actions; it is likely there because of a Vercel function limit, though that isn't confirmed. `check-article-update.js` is itself a real handler (WTS check, `maxDuration` 300).
- Crons: `/api/audit-snapshot` at 09:00 UTC and `/api/publish-schedule` at 16:00 UTC (scheduled article publishing).

## Publishing to destination sites
- `lib/publish-to-site/handler.js` uses Octokit with a single `GITHUB_TOKEN` (falling back to legacy `GITHUB_TOKEN_<KEY>`). The destination is configured per company (migration 041, `lib/publish-destination/`).
- It writes to `site/src/content/articles/` and `site/src/assets/articles/` on a `publish/YYYY-MM-DD-HHMM…` branch.
- With `MERGE_VIA_API = true`, **new articles merge straight to the live branch**. Edits and removals open a PR instead.

## Data
- Migrations are in `supabase/migrations/`, numbered 001–094. **002 is missing and 074 is duplicated** (`074_audit_ai_prompts.sql`, `074_cron_runs.sql`). The next migration is **095**. There is no `supabase/config.toml`.
- **Env var names** (values only in Vercel):
  - Browser: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
  - Supabase and AI: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`.
  - Images: `UNSPLASH_ACCESS_KEY`, `SHUTTERSTOCK_API_TOKEN`, `SHUTTERSTOCK_SUBSCRIPTION_ID`, `IMAGE_STOCK_ORDER`, `IMAGE_STOCK_MIN_SCORE`.
  - Email: `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `INQUIRY_TO_EMAIL`.
  - SEO and analytics: `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD`, `SEMRUSH_API_KEY`, `MOZ_API_TOKEN`, `GOOGLE_PAGESPEED_API_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `BING_WEBMASTER_API_KEY`.
  - Other: `CRON_SECRET`, `GITHUB_TOKEN`.

## Sensitive areas (need CEO yes per framework)
- The publishing pipeline (it writes to every company's live repo), auth pages and `AuthContext`, the shared `GITHUB_TOKEN`, and the cron handlers.

## Known quirks
- The rewrite indirection in `vercel.json` is confusing. Read it before adding API routes.
- Cron auth was not verified in `audit-snapshot.js` or `publish-schedule.js`. Check this before touching them.
- Long handlers use `maxDuration` 300, which depends on the Vercel plan.

## Fan-Out Engine
- Spec: `claude/fan-out-engine-spec.md` in the Night Ventures Claude project. **The project copy of the spec is the only current one**: read it with the Projects tool before working on the engine, not an attached or pasted copy. Review of 2026-11-28: `claude/fan-out-engine-review-2026-11-28.md`.
- **Flow:** Situation → Persona (from the buyer profile) → Prompts (three angles × Bare ask / With context, frozen) → Run → Results by prompt → Actions (articles, manual changes).
- **Code:** `lib/fan-out/` holds the logic; all of it except `handler.js` and the fetches in `pages.js` is pure and covered by `tests/fanOut*.test.mjs`.
  - `core.js`: Situation, buyer profile, persona, prompts, the check before freezing, settings defaults (`DEFAULT_SETTINGS`, including every AI prompt template).
  - `score.js`: Mentioned / First named / Recommended, margins, Real move, mention labels.
  - `results.js`: the result of each prompt (no companies recommended / named most / others named more), the top three, how far the company's own pages got (not found / found and not used / cited and not named), the requests and checked replies for "what works" and "why others are named more", the takeaway.
  - `compare.js`: Baseline vs a later Run, score by score and prompt by prompt; the re-run reminder.
  - `pages.js`: reads pages ChatGPT cited. The addresses are untrusted: redirects and DNS are checked, 300 KB cap, linear-time HTML stripping. A page the plain reader cannot read is loaded once through DataForSEO (`on_page/content_parsing/live`, JavaScript on).
  - `report.js`: the Markdown report, steps 1 to 6.
  - `handler.js`: actions behind `/api/fan-out` (`structure, check, profile, persona, prompts, review, start_run, run, finish_run, label, score, analyze, takeaway`).
  - Page: `src/pages/tools/FanOut.jsx` with `src/pages/tools/fanOut/{api.js, Score.jsx, Results.jsx, Compare.jsx}`. Admin: `src/pages/admin/FanOutSettingsCard.jsx`.
- **Tables:** `fo_situations` (the Scenario), `fo_buyer_profiles` (one per company), `fo_prompts` (`form`: bare / context, or short / medium / long before 2026-11-29; `angle_no` 1–3; `archived_at` instead of delete once a prompt has runs), `fo_scenario_runs` (a Run), `fo_runs` (one capture), `fo_prompt_results` (the reading of one prompt in one Run), `fo_actions` (the company's list: articles and manual changes, each with the prompts that led to it), `fo_settings` (one global row of overrides). **No longer read or written, kept with their rows:** `fo_query_groups`, `fo_cards`, `fo_insights`, `fo_topics`.
- **Measurement is recalculated on read** from the stored answers and today's brand list (`score` action). Nothing measured is stored except mention labels (AI, set once) and the snapshot in each `fo_prompt_results.stats`.
- **Kinds of result** (`kindOfResult`): no companies recommended; named most; **close call** (others lead by fewer than 3 of 10 answers: not read, no action); **gap** (read, acted on). Stored `verdict` is `behind` for both of the last two; `close` is in `stats`.
- **The app rules on the kind of action** (`ruling` in `promptResult`, texts in `RULINGS`): a commercial page when the brands above are named through home or product pages; no article when the company's page was found and passed over; an article when nothing was found. `parseGap` enforces it.
- **Ignored brands** (`fo_ignored_brands`) are shown where they are named, without a rank; they do not decide a result and are not read. A discovered name can be marked "It's us": it becomes a name of the company's own brand (`pt_brands.name_patterns`).
- **Searches** are counted by theme (`searchThemes`: wordings that share most of their words are one line). **Quotes** (`describedAs`) are how ChatGPT described a brand in its answers; the AI gets them with the pages, so a page that cannot be read still leaves something to work from.
- **Lessons and actions.** A prompt the company wins yields lessons (`fo_prompt_results.analysis.lessons`). A lesson the AI says is the same as one on file takes that one's wording, so lessons are counted (`lessonBank`), not repeated. At most one is used on a prompt the company loses, and only when it answers a search of that prompt. An action merges into one already on the list only when it is the same kind and, where there is a page, the same page; two actions of one reading never change the same page.
- **Not connected:** articles in `fo_actions` are a list. Sending them to AEO Generation is on hold (CEO, 2026-11-28). The earlier push code (`pushCard`, `briefFromCard`) was removed with the Query Groups; it is in git history before PR #109.
- It reuses Prompt Tests for the brand list and aliases (`pt_brands`), name matching and the ChatGPT capture (`lib/prompt-tests/derive.js`), and the monthly spending cap (`pt_settings.monthly_cap`, shared; Rupert $25, others $10).
- A Run is driven from the browser, four captures at a time; the tab must stay open. A closed tab loses nothing: the Run stays open and continues.
- One request never relies on more than 1,000 rows (Supabase's cap): captures are read per Run.
- Preview deploys use the production database (there is no staging), so a migration has to be applied before its preview can be checked. The branch address `the-night-ventures-git-<branch>-team-rupert.vercel.app` is stable per branch; each address needs its own sign-in, which Claude cannot do. Production (`www.thenightventures.com`) is signed in in the Claude desktop browser.

## Current state
- Build, lint and tests pass. Fan-Out: prompts as pairs (PR #108) and results by prompt (PR #109) are live.
- Not yet exercised on live data: a Scenario written in the new format (buyer profile, three pairs, the check before freezing), a Run of it, the reading of its results, and a second Run (the comparison). Rupert's F001 and F002 are in the earlier format: their Runs show results by prompt, but they are to be rebuilt and re-run once the engine is final (CEO).

## Open work
- Fan-Out: write one Scenario in the new format on Rupert and run it, to see the whole flow on live data; then rebuild F001 and F002.
- Fan-Out: connect the articles in `fo_actions` to AEO Generation (on hold until the flow is confirmed).
- Fan-Out: actions whose only evidence is a deleted Scenario stay on the company's list.
- Fan-Out: the page reader checks what a name resolves to before fetching, but does not pin the connection to that address.
- Fan-Out: RLS on the `fo_*` tables lets any signed-in user read and write any company's rows (the app has no roles).
