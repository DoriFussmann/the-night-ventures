# STATUS — The Night Ventures (TNV)

Maintained by Claude at the end of every working session. Framework: "Operating Framework" doc in the Night Ventures Claude project.
Last updated: 2026-12-01 (Fan-Out: outcomes model stage 2b: the reading for "should have been named", the engine's suggestion for "not ours", `prompt_behind` tightened).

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
| `npm test` | `node --test tests/*.mjs`: node:test files (`fanOut*`, hotTakes, monthPlan). `node --test tests/` fails on Node 22. |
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
- **Flow:** Situation (one text, an Intent, optional comments) → Personas (six fixed types, written by the AI from step 1 only) → Prompts (each persona asks one question in three writing styles: 18, frozen) → Run (5 runs a prompt, 90 answers) → Results by persona (a persona's three prompts read together: 15 answers) → Actions (articles, manual changes).
- **Intent** (Discovery / Comparison / Decision) decides what every prompt asks ChatGPT for. It replaces Stage and Direction; `stage` is still written (from the Intent) because its column has a constraint, `direction` is written as `recommend`. Nothing reads either for new Scenarios.
- **Personas** are fixed: by experience `new` (New to this), `knows` (Knows the options), `veteran` (Has done it before); by priority `speed`, `cost`, `quality`, all three at the "Knows the options" level. The AI writes a two-to-three-sentence definition of each from the Situation, the Intent and the comments only: no ICP, no buyer profile, no company material.
- **Prompts:** styles `polished`, `everyday`, `rough`; the same length for all (admin: 2–3 sentences, 40–70 words). Stored as `form` 'medium' with `persona` and `style`; `sort` = persona × 3 + style. A user's own prompt picks a persona and is read with it. The check before freezing flags `steers`, `lists`, `differs` (advice, never a block).
- **Earlier format:** a Scenario with no `intent` (F001, F002) keeps its Runs and results, shown by prompt as before. Step 1 shows a notice and the new inputs, pre-filled from Who / Trigger / Goal and Stage; confirming saves them, makes it new-format and clears the Baseline. Its old prompts stay listed, read-only, under "Earlier prompts" until "Write the prompts" replaces them (archived, as they have Runs). There is no data migration.
- **Code:** `lib/fan-out/` holds the logic; all of it except `handler.js` and the fetches in `pages.js` is pure and covered by `tests/fanOut*.test.mjs`.
  - `core.js`: Intents, the six personas and three styles, the name and closeness check, the personas and prompts requests and their parsers, the check before freezing, labels and order of prompts, settings defaults (`DEFAULT_SETTINGS`, including every AI prompt template). A saved template whose fields differ from today's default falls back to the default.
  - `score.js`: Mentioned / First named / Recommended, margins, Real move, mention labels.
  - `results.js`: the result of each unit (a persona's prompts together, or one prompt of an earlier format: no companies recommended / named most / others named more), counts by writing style, the top three, how far the company's own pages got (not found / found and not used / cited and not named), the requests and checked replies for "what works" and "why others are named more", the takeaway.
  - `compare.js`: Baseline vs a later Run, score by score and persona (or prompt) by persona; the re-run reminder. The split by prompt type is shown only when the answers are of more than one type.
  - `pages.js`: reads pages ChatGPT cited. The addresses are untrusted: redirects and DNS are checked, 300 KB cap, linear-time HTML stripping. A page the plain reader cannot read is loaded once through DataForSEO (`on_page/content_parsing/live`, JavaScript on).
  - `report.js`: the Markdown report, steps 1 to 6.
  - `handler.js`: actions behind `/api/fan-out` (`check, personas, prompts, review, start_run, run, finish_run, label, score, analyze, takeaway, searches`).
  - Page: `src/pages/tools/FanOut.jsx` with `src/pages/tools/fanOut/{api.js, Score.jsx, Results.jsx, Compare.jsx, Searches.jsx}`. Admin: `src/pages/admin/FanOutSettingsCard.jsx`.
- **Tables:** `fo_gates` (the user's answer per persona of a Scenario: `persona`, `verdict` ours / not_ours, `reason`; migration 099), `fo_situations` (the Scenario: `description`, `intent`, `comments`, `personas` [{ key, text }], `persona_confirmed_at`), `fo_prompts` (`persona`, `style`; `form`: 'medium' for persona prompts, or bare / context / short / medium / long for earlier ones; `angle_no` 1–3 on earlier pairs; `archived_at` instead of delete once a prompt has runs), `fo_scenario_runs` (a Run), `fo_runs` (one capture), `fo_prompt_results` (the reading of one unit in one Run, keyed by the unit's first prompt id), `fo_actions` (the company's list: articles and manual changes, each with the results that led to it), `fo_settings` (one global row of overrides). **No longer read or written, kept with their rows:** `fo_buyer_profiles`, the columns `who`, `trigger_event`, `goal`, `direction`, `variant_of` and `persona` of `fo_situations` (old rows keep them), `fo_query_groups`, `fo_cards`, `fo_insights`, `fo_topics`. Migration 098 adds `intent`, `personas`, `persona`, `style` and sets `runs` to 5 by default.
- **Measurement is recalculated on read** from the stored answers and today's brand list (`score` action). Nothing measured is stored except mention labels (AI, set once) and the snapshot in each `fo_prompt_results.stats`.
- **Outcomes (stage 1 of the outcomes model, `claude/fan-out-engine-outcomes-model.md`).** Each persona gets one of seven (`outcomeOf` in `results.js`, labels in `OUTCOMES`): no companies named; you lead; named, behind; not ours; should have been named · page not retrieved / page retrieved, not a source / page cited, not named. "Named" = in at least `NAMED_MIN(n)` = ceil(n/3) answers (5 of 15). For 5–7 the state with the most answers among those that do not name the company wins (`states`), the one further along on a tie. Shown on the persona cards, in the roll-up line and the report. Since stage 2a a persona's reading follows its outcome (`readingKind`, below). No own brand: no outcome, the earlier display. Earlier-format Scenarios keep the earlier display.
- **"Should the company have been named here?"** (`fo_gates`, migration 099, **not yet applied**; one row per persona per Scenario, holds across Runs). Asked in the persona panel where the company is named in fewer than NAMED_MIN answers. No row = "should have been named". "No, this is not something we offer" needs a reason (≤ 200 characters) and makes the outcome "not ours"; Undo deletes the row. The `score` action reads the rows (no table yet = no answers) and returns them as `gates`; a change is applied on the page (`applyGates`), nothing is re-run.
- **Record of searches** (`searchRecord`): searches grouped by theme (the grouping of `searchThemes`), each with its kind (names a company / asks for options / asks about a topic; fixed word rules, no AI) and, over the answers in which it ran, page retrieved, page cited, company named. A returned page is not tied to its search, so these are counts of answers. Per persona (`result.searchRecord`, table in the panel), per Run (`run.searchRecord`, "What ChatGPT searched" in the Summary, collapsed), and per company (`searches` action, `companySearches`: the latest finished Run of every Scenario, one request a Run; each search with the Scenarios it ran in). The company-wide block, "What ChatGPT searched, across all Scenarios", sits under the Scenario picker, collapsed, loads when opened, two fixed views (`searchViews`): where the company's pages come back, and searches in 3+ answers where they never do.
- **Readings by outcome (stage 2a)** (`readingKind`): a persona that **leads** gets the "what works" reading (`prompt_works`), and the Run gets one block **"Why you win here"** above the persona cards and in the report (`whyWeWin`: the company's pages cited across the leading personas, the six searches with it named most from `run.leadSearches`, ChatGPT's words and reservations, and the lessons of the saved readings merged by `lessonBank`, with the personas each came from; only the lessons are AI). A persona **named, behind** gets a new reading (`prompt_behind`, `behindFacts` + `buildBehindPrompt` + `parseBehind`): who is ahead (up to 2), where the company drops (`searchDrops`: searches in 2+ answers where it is named in a smaller share than elsewhere), and the AI's estimate of what ChatGPT says about the leader and not about the company (each with a verbatim quote and whether the company's page read says it) and about the company (strengths, reservations), plus the one drop that explains most. It proposes no action and never touches `fo_actions`; the "why you win" reading of a persona no longer touches them either. Its inputs (leaders, drops, quotes) are stored with it in `fo_prompt_results.analysis`. Should have been named got its own reading in stage 2b (below); not ours gets none. `READING_VERSION` 4; a persona's reading counts while its outcome is the one stored in `analysis.outcome` (`readingCurrent`). Earlier-format readings still count from version 3.
- **Readings by outcome (stage 2b): should have been named** (`not_retrieved` / `retrieved` / `cited` -> `readingKind` 'absent', template `prompt_absent`). Facts of the app, over the persona's answers that do not name the company (`absentFacts`, computed with the score as `result.absent`): the split, the searches by kind with ids, up to 3 brands named instead with how each was named (`absentRoutes`: its own page cited, someone else's page read that names it, or no page), the pages of others cited (lists), the company's pages retrieved, not a source / cited, the pages cited instead where its page was retrieved. At read time: the company's own pages (`ownInventory`: every page of its domain in any of its captures, `fo_runs` read in pages of 1,000 without `raw`, plus `https://<domain>/sitemap.xml` through the safe reader, one level of index, 300 addresses), the one that "looks on the subject" of each options/topic search (`onSubject`, word overlap ≥ 0.45 and 2 words), the user's "not ours" reasons of every Scenario, and what the page text names (`absentChecks`). Pages read: the outcome's own page, the page behind each brand named instead, the top two lists, the pages cited instead (retrieved), and always the home page. The AI (`parseAbsent`) gives fit (ours / not_ours / unsure), a sentence and a verbatim quote per brand, what kind of page each list is, what the pages cited instead have that the company's page does not (retrieved), how the company appears on its cited page (cited). No action; it clears this result's earlier evidence from open actions like every reading. A gap reading saved for a persona is out of date (`readingCurrent` needs `analysis.kind === 'absent'`). "The engine's suggestion" for "not ours" is shown in the question when fit is not_ours, and only prefills the reason.
- **Kinds of result** (`kindOfResult`): no companies recommended; named most; **close call** (earlier-format prompts only: others lead by fewer than 3 of 10 answers: not read, no action); **gap** (read, acted on). A persona is never a close call. Stored `verdict` is `behind` for both of the last two; `close` is in `stats`.
- **The app rules on the kind of action** (`ruling` in `promptResult`, texts in `RULINGS`): a commercial page when the brands above are named through home or product pages; no article when the company's page was found and passed over; an article when nothing was found. `parseGap` enforces it.
- **Ignored brands** (`fo_ignored_brands`) are shown where they are named, without a rank; they do not decide a result and are not read. A discovered name can be marked "It's us": it becomes a name of the company's own brand (`pt_brands.name_patterns`).
- **Searches** are counted by theme (`searchThemes`: wordings that share most of their words are one line). **Quotes** (`describedAs`) are how ChatGPT described a brand in its answers; the AI gets them with the pages, so a page that cannot be read still leaves something to work from.
- **Lessons and actions.** A result the company wins yields lessons (`fo_prompt_results.analysis.lessons`). A lesson the AI says is the same as one on file takes that one's wording, so lessons are counted (`lessonBank`), not repeated. At most one is used on a prompt the company loses, and only when it answers a search of that prompt. An action merges into one already on the list only when it is the same kind and, where there is a page, the same page; two actions of one reading never change the same page.
- **Not connected:** articles in `fo_actions` are a list. Sending them to AEO Generation is on hold (CEO, 2026-11-28). The earlier push code (`pushCard`, `briefFromCard`) was removed with the Query Groups; it is in git history before PR #109.
- It reuses Prompt Tests for the brand list and aliases (`pt_brands`), name matching and the ChatGPT capture (`lib/prompt-tests/derive.js`), and the monthly spending cap (`pt_settings.monthly_cap`, shared; Rupert $25, others $10).
- A Run is driven from the browser, four captures at a time; the tab must stay open. A closed tab loses nothing: the Run stays open and continues.
- One request never relies on more than 1,000 rows (Supabase's cap): captures are read per Run.
- Preview deploys use the production database (there is no staging), so a migration has to be applied before its preview can be checked. The branch address `the-night-ventures-git-<branch>-team-rupert.vercel.app` is stable per branch; each address needs its own sign-in, which Claude cannot do. Production (`www.thenightventures.com`) is signed in in the Claude desktop browser.

## Current state
- Build, lint and tests pass. Fan-Out: steps 1 to 4 rebuilt on branch `fan-out-personas` (migration 098 not yet applied; it must be applied before the preview can be checked).
- Fan-Out outcomes stage 2b on branch `fan-out-readings-b` (not pushed; no migration). Checked by tests and a server-side render; `prompt_absent`, the inventory query over `fo_runs` and the sitemap read have not run against live data.
- Fan-Out outcomes stage 2a on branch `fan-out-readings-a` (not pushed; no migration). Checked by tests and a server-side render; the `prompt_behind` reading and the `searches` action have not run against live data.
- Fan-Out outcomes stage 1 on branch `fan-out-outcomes` (not pushed). Migration 099 (`fo_gates`) not applied: until it is, the score loads with no answers and saving an answer fails. Checked by tests and a server-side render of the results; not clicked through.
- Not yet exercised on live data: anything of the new flow. The name and closeness check, the six personas, the 18 prompts and their check, a Run of 90 answers, the reading by persona (including the three-wordings text the reading requests get), the takeaway by persona, a second Run (the comparison), and the move of an earlier-format Scenario (F001, F002) to the new flow. The steps 1 to 3 page has been built and linted but not clicked through.

## Open work
- Fan-Out: apply migration 098, write one Scenario in the new format on Rupert and run it, to see the whole flow on live data; then move F001 and F002 to the new flow. Known risk: the earlier finding that the gap sat in short prompts; one-line prompts are no longer written (CEO).
- Fan-Out outcomes, stage 3: actions rebuilt per outcome (open actions from earlier gap readings of personas stay until each persona is read again).
- Fan-Out: connect the articles in `fo_actions` to AEO Generation (on hold until the flow is confirmed).
- Fan-Out: actions whose only evidence is a deleted Scenario stay on the company's list.
- Fan-Out: the page reader checks what a name resolves to before fetching, but does not pin the connection to that address.
- Fan-Out: RLS on the `fo_*` tables lets any signed-in user read and write any company's rows (the app has no roles).
