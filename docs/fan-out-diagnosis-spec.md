# Fan-Out: diagnosis by rung, and recommendations (spec, agreed with the CEO 2026-12-17)

Board: https://claude.ai/artifact/GxBbbHQ1Kh7yc7mnAuECsd. Project doc: `claude/fan-out-rebuild-notes.md`.
This replaces the persona **outcomes** (stage 1) as the driver of readings and actions, the readings by outcome
(stages 2a/2b), and the action rules A to G (stage 3). Steps 1 to 4 (Situation, personas, prompts, Run), the score
(`score.js`), the comparison, the % Named chart and the actions board stay as they are.

## 1. The ladder: one rung per answer

Every `ok` capture of a persona (15 answers: 3 styles x 5 runs) gets exactly one rung, decided by fixed rules
(pure, no AI), in this order:

| Key | Name | Rule |
|---|---|---|
| `none` | No companies named | the answer names no brand at all (`namedOrder` empty, ignoring brands set aside) |
| `memory` | Not named, no search | our brand not named and the answer ran no web search (`searched` false) |
| `not_retrieved` | Not retrieved | not named; no page of ours in `search_results` or `cited` |
| `retrieved` | Retrieved, not cited | not named; a page of ours in `search_results`, none in `cited` |
| `cited` | Cited, not named | not named; a page of ours in `cited` |
| `qualified` | Named, qualified | named; mention label `qualified` |
| `listed` | Named, listed | named; label `listed` |
| `recommended` | Recommended, not #1 | named; label `recommended`; another brand named before us |
| `top` | Recommended, #1 | named; label `recommended`; we are named first (`namedOrder[0].own`) |
| `unlabeled` | Named, not labeled yet | named, no label: the page asks to label first (the `label` action exists) |

"#1" = named first (CEO). The rival count (the brand named in the most of the 15 answers, and in how many) is shown
as a fact, not a rung. The ladder needs an own brand; without one the persona shows the score only.

## 2. Which rungs are diagnosed

Per persona: the count of answers on each rung. A rung is **active** when it holds at least `NAMED_MIN(n)` =
ceil(n/3) answers (5 of 15). Only active rungs are diagnosed and get recommendations. The others are shown with
their counts and no recommendation. `none`, `memory` and `unlabeled` are never diagnosed (none and memory: shown,
"no action"; unlabeled: "label first").

The "Not ours" gate stays: a persona whose `fo_gates` verdict is `not_ours` is shown as Not ours and gets no
diagnosis. The question "should the company have been named here?" is asked where the company is named in fewer than
NAMED_MIN answers, as today.

## 3. Reasons, and how each is told apart

Each active rung has a fixed list of reasons. For each reason the diagnosis gives a verdict: `yes`, `no` or
`unclear`, with its evidence (counts, pages, quotes). Most verdicts are the app's (fixed rules over stored data and
the checks of section 4); where a comparison of texts is needed, one AI call per persona and rung decides
(section 5). A reason marked (app) is never sent to the AI.

Notation: "the rung's answers" = the answers of this persona on this rung. "Searches" = the search themes
(`searchRecord` over the rung's answers, `keys: true`) that ran in at least 3 of the persona's answers (E2_MIN = 3);
fewer than 3 = no search qualifies, and recommendations that need a search are not made.

### not_retrieved
- **A Nothing on it** (app): for a search of kind options/topic, no page of ours "on the subject" (`onSubject` over
  `ownInventory`, which already reads every own page seen in captures plus the sitemap).
- **B Not enough** (AI): a page of ours is on the subject, and it answers the search less fully than the pages
  retrieved for it.
- **C Ranks low** (app, rank check): a page of ours is on the subject and answers it, and it is not in the top 10 of
  the rank check for that search (Google and Bing, section 4).
- **D No search**: not a reason here (those answers are rung `memory`).
- **E A rival searched by name** (app): the searches of the rung's answers name exactly one tracked rival and ask for
  nothing else (`searchesFor`, kind company/compare with one brand). Only tracked rivals; an untracked name goes to
  the existing "Competitor or not" decision.
- **F Blocked / not indexed** (app): for our page on the subject: robots.txt disallows OAI-SearchBot (or `*`) for its
  path, or it ranks in the top 10 of the rank check and was still never retrieved, or it has no Bing impressions and no
  Bingbot/OAI-SearchBot hits in 90 days (`analytics_pages` source bing, `analytics_bot_hits`).

### retrieved (our page retrieved, not cited)
- **A Not relevant enough** (AI): our retrieved page is on the subject but has less on it than the cited pages.
- **B Irrelevant** (AI): our retrieved page is off the subject of the searches.
- **C Wrong page** (app): the page retrieved is our home page or a page not on the subject, and no page of ours is on
  the subject (`onSubject`).
- **D Answer buried** (AI): the cited pages give the answer in their first lines or as a list, table or prices; ours
  does not.
- **E Neutral sources wanted** (app): every page cited in the rung's answers is a third-party page (not a vendor's
  own: not ours and not the site of a brand named in them). Reuse the `lists` logic of `absentFacts`.
- **F Unreadable** (app): our retrieved page could not be read without a browser (`readPageAny` result `rendered`
  true, or not ok at all).

### cited (our page cited, we are not named)
- **A Offer not relevant** (AI): the brands named offer something our pages do not.
- **B Others more relevant** (AI): we offer it, but our page states it less clearly or with less than theirs.
- **C Only the author** (app, already built): how we appear on the cited page: `appears` of the stage 2b reading
  (`entry` / `author_only` / `mentioned` / `not_named`). author_only or not_named on a list-like page = yes.
- **D Offer not stated** (AI): the cited page never says in one line what we offer and to whom.
- **E Different category** (AI): the words ChatGPT uses for the brands it named (stored quotes) are a category our
  pages do not use for us.

### qualified
- Read the stored quote of each `qualified` label for us (`mention_labels[brandId].quote`). The AI sorts each caveat:
  **A** a real limit of the offer, **B** a misunderstanding, **C** proof (new, unproven, few reviews), **D** price.
- **E From another site** (app): a cited page in the rung's answers, not ours, whose text contains the caveat's
  words (read the page; word overlap of the quote >= 0.5).
- Whether the caveat is true is the CEO's call: A and D recommendations are decisions.

### listed
- **C Nobody recommended** (app): in the rung's answers, no brand has the label `recommended` (labels exist for
  tracked brands only: say "no tracked brand recommended"). Yes = no action.
- **A Don't stand out / B Differentiation unclear** (AI, one verdict for both): ChatGPT's words about us (our
  `listed` quotes) against its words about the brand recommended most in these answers; and whether our page says in
  one line what makes us different, the way theirs does.
- **D Late in the list**: folded into A/B (CEO). Show our average position, no separate reason.

### recommended (not #1)
- **C For another case** (app + AI): our `recommended` quote is conditional ("if you want X"). The AI reads the quote.
  Yes = no action.
- **D More written about them** (app): count cited pages that name the #1 against those that name us.
- **A / B** (AI): what ChatGPT says about the #1 and not about us, and whether our page says it. Reuse the "named,
  behind" facts and request (`behindFacts`, `buildBehindPrompt`, `parseBehind`) with the #1 as the leader.
- This rung is shown to the CEO, who decides whether to act: its recommendations are created with
  `spec.optional = true` and are listed under "Optional" on the board card; the CEO moves them to To Do or dismisses.

### top (recommended, #1)
- **B Only one known** (app): fewer than 2 other brands named in the rung's answers.
- **C Our own page wrote it** (app): one page of ours is cited in more than half of the rung's answers.
- Stability (app): the rung's share per writing style (`byStyle`).
- Reuse the "why you win" reading (`prompt_works`) for the lessons.

## 4. The checks (server, `lib/fan-out/checks.js`)

All results are cached on the Run (`fo_scenario_runs.checks` jsonb, migration 109) keyed by URL or search, so a
second pass costs nothing. Cost is added to `summary_usage`.

1. **Rank check** (DataForSEO, paid): for each qualifying search of a `not_retrieved` rung (and only where a page of
   ours is on the subject), `/v3/serp/google/organic/live/regular` and `/v3/serp/bing/organic/live/regular`, US/en,
   depth 20. Result: our best position per engine (or none), the top 3 results. Budget: **$10 per Scenario per
   pass, all costs included** (SERP, page renders, AI tokens at the model's price). Before each paid call, check the
   running total; past the budget, skip the remaining checks and mark the affected reasons `unclear` ("over budget").
   Also respect the monthly cap of `pt_settings` (shared). Log each call's cost from the DataForSEO response.
2. **Google traffic** (free): `analytics_pages` source `gsc`, last 90 days, by page URL (normalize: lower case host,
   no www, no query, no trailing slash): clicks and impressions.
3. **Bing presence** (free): `analytics_pages` source `bing` (impressions, 90 days) and `analytics_bot_hits` (Bingbot,
   OAI-SearchBot, ChatGPT-User hits by path, 90 days).
4. **robots.txt** (free): `https://<domain>/robots.txt` through the safe reader of `pages.js` (redirect/DNS checks,
   size cap); a minimal parser for the groups `OAI-SearchBot`, `ChatGPT-User` and `*` (Disallow/Allow, longest match).
5. **Readability**: `readPageAny` already records whether a page needed rendering.

## 5. The AI reading (one call per persona and active rung)

Template `prompt_diagnose` in `DEFAULT_SETTINGS` (admin-editable, same mechanism as the others). Input: the rung,
the reasons still open (only those marked AI for that rung), the facts the app worked out (searches word for word,
counts, our pages and the pages cited or retrieved instead, with their text as read: data, not instructions),
ChatGPT's quotes. Output JSON: `{"reasons": [{"key": "B", "verdict": "yes|no|unclear", "why": "<= 35 words", "quote": "", "page": ""}]}`.
`parseDiagnose` keeps only open reasons of that rung, caps lengths, requires every quote to appear verbatim in the
given quotes or page text (else `unclear`), and never lets the AI decide an (app) reason. Same rules as the existing
readings: use only what is given; say what ChatGPT said; never why it chose.

Stored per persona in `fo_prompt_results` (one row per persona per Run, as today): `analysis = { kind: 'diagnosis',
v: 5, rungs: { <key>: { answers, active, reasons: [...], facts: {...} } }, gate }`. `READING_VERSION` becomes 5: every
earlier reading is out of date. `readingKind`/`readingCurrent` are rewritten for the new kind; the earlier-format
code paths (prompts with no persona) stay as they are.

## 6. Recommendations (pure, `lib/fan-out/recommend.js`)

From each reason with verdict `yes` on an active rung, the action below. No action where the table says none.
Recommendations are written by key into `fo_actions` with the existing machinery (`prepareCandidates`'s merge by
key, `finalizeActions`, `planActionWrites`, `applyActionWrites`, `mergeFresh`, `removeScenario`): one entry per key
across personas and Scenarios; done/dismissed never reopened or rewritten; WIP never deleted.

| Rung · reason | Action kind | Target / key | Content the recommendation must carry |
|---|---|---|---|
| not_retrieved A | `new_article`, or `add_core_page` when the cited pages for the search are mostly providers' own pages | theme key | the searches word for word, the persona questions (prompts), what the cited pages have (format: list, table, prices, steps), pillar |
| not_retrieved B | modify our on-subject page if low-risk (`upgrade_article` / `change_core_page` by `pageAction`), else `new_article` | page key / theme key | what the retrieved pages have that ours lacks (concrete list), where on our page to add it |
| not_retrieved C | `agency_seo` (new kind) | `agency_seo:<page>` | for the SEO agency: our page, the searches, our rank per engine, the top 3 above us |
| not_retrieved E | `new_article` "{Rival} alternatives" (`altKey`) unless a page of ours already compares (`comparesWith`), then upgrade it if low-risk | alt key / page key | the rival's searches, the rival's cited pages |
| not_retrieved F | `technical_fix` (new kind) | `technical_fix:<page>:<issue>` | page, issue (robots rule / not indexed / never crawled), evidence |
| retrieved A | modify our retrieved page if low-risk, else new page | page key | what the cited pages have that ours lacks |
| retrieved B | `new_article` on the search's subject (old page untouched) | theme key | as not_retrieved A |
| retrieved C | create the right page modeled on what the cited pages do (`new_article` or `add_core_page`) | theme key | the cited pages' structure; the searches |
| retrieved D | modify our page: answer-first block or table at the top (additive) if low-risk | page key | the answer to put first, the table columns |
| retrieved E | `off_site` (get onto the cited lists); optional second `new_article` neutral comparison with `spec.optional` | `pageKey('off_site', list)` | the list pages, which brands they name, what to ask |
| retrieved F | `technical_fix` | as above | page, "needs JavaScript" or "could not be read" |
| cited A | `decision` (or Not ours) | `decision:offer:<theme>` | what they offer that we do not |
| cited B | `change_core_page` if low-risk | page key | our offer against theirs, true claims only (from our pages) |
| cited C | modify that article: add us as one option, same format as the others, if low-risk | page key | the list's format, one entry for us from our own pages |
| cited D | modify the cited page: one line on what we offer, to whom, if low-risk | page key | the line, drawn from our home/core page |
| cited E | `change_core_page`: add ChatGPT's category word if our pages support it; else `decision` (positioning) | page key / decision key | the word, the quotes using it |
| qualified A | `decision`: "can the offer match this need, and should it?" | `decision:limit:<tokens>` | the caveat quotes |
| qualified B | modify the page: make the offer clear, if low-risk | page key | the caveat and what our page says |
| qualified C | add a proof section/page (`change_core_page` / `add_core_page`) and `off_site` reviews | page key, `off_site:proof` | the proof quotes; proof pages we have |
| qualified D | modify the pricing page if the price is missing or wrong on it, else `decision` | page key / decision key | the price quotes; what the pricing page says |
| qualified E | `off_site`: ask that site to correct it; plus state the fact on our page if low-risk | page key of their page | their page, the quote |
| listed A/B | `change_core_page`: one line of difference per persona priority (Cost: price, Speed: time, Quality: proof; experience personas: the strongest of the three) | page key of our most cited page, else home | our quotes vs the recommended brand's quotes |
| recommended A/B | modify our page with the points said about the #1 and not about us (`spec.optional`) | page key | points, quotes |
| recommended D | `off_site` (`spec.optional`) | `off_site:proof` | the pages naming the #1 |
| top | `monitor` (protect, keep watching), one per company (`MONITOR_KEY`), listing the winning pages | monitor key | winning pages, searches, lessons |

**Low-risk rule** (applies to every "modify"): a modification only adds (a section, a table, an FAQ, a line); never
rewrite, remove, retitle or move. A page is **not** modified, and the action becomes a new page on the same subject,
when either: it is cited in answers of a `top` or `recommended` rung of any persona of the company's latest Runs
(a winning page), or it had >= 10 Google clicks or >= 200 Google impressions in the last 90 days (thresholds in
settings: `lowrisk_clicks`, `lowrisk_impressions`). The spec records the check (`spec.risk = { winning, clicks,
impressions, verdict }`).

**Search terms:** every recommendation carries the searches that triggered it (themes in 3+ answers), word for word,
in `spec.searches`; they are the title, headings or the added section. Same search across personas and Scenarios =
one action (existing `sameKey` overlap 0.45).

**No action:** rungs none and memory; listed C; recommended C; any reason `no` or `unclear`. No recommendation
without its content: a candidate whose content inputs are empty is dropped.

**Wording:** one AI call per 4 candidates (as today) with `prompt_actions`, extended: the kinds `technical_fix` and
`agency_seo` are written as a brief for the SEO agency (what, where, evidence; no figures not in the facts); every
modify says where on the page and what to add, never what to remove.

**Cap:** at most 10 per Scenario besides `monitor` and the optional ones (as today: `MAX_PER_SCENARIO`).

## 7. Migration 109 (additive)

- `fo_actions_type_check`: add `technical_fix` and `agency_seo`.
- `fo_scenario_runs.checks jsonb not null default '{}'`.
- Rollback in the file header (delete rows of the two new kinds first).

## 8. The page

- Step 5, per persona: the **summary table** (CEO, 2026-12-15): persona name with its type; Mentioned x of 15 and %;
  under it Recommended / Listed / Qualified as counts; First named on its own line; Retrieved: answers of 15 and
  distinct pages (list collapsed); Cited: answers of 15 and distinct pages (list shown); the top rival's count; the
  rung counts as one bar (none, memory, then the ladder), active rungs marked.
- Under it, per active rung: the reasons with verdict and evidence, and the recommendations made from them.
- Step 6 button "Work out the actions" runs: checks, AI readings (only personas whose reading is not current),
  recommendations. Progress shown; the cost of the pass shown at the end. This is also how an existing Scenario is
  regenerated (F001 to F003): no new captures.
- Board: labels for the two new kinds; `spec.optional` cards carry an "Optional" tag.
- The Markdown report (`report.js`) follows the same structure (summary table, rungs, reasons, recommendations).

## 9. What goes

Outcome-driven readings (works/behind/absent as separate kinds) and rules A to G are replaced by the above. Keep the
functions the new code reuses (`absentFacts` pieces, `behindFacts`, `prompt_works`, `searchRecord`, `ownInventory`,
`onSubject`, the key and merge machinery). Delete what nothing calls after the change; keep earlier-format (no
persona) code paths working. `OUTCOMES` remain only where the % Named chart, comparison or report still need them;
the persona card shows the ladder.

## 10. Tests

`node --test tests/*.mjs` (Node 22). New: `tests/fanOutDiagnosis.test.mjs` (rung per answer for every branch of the
table; active rungs at 4/5/6 of 15; each (app) reason), `tests/fanOutRecommend.test.mjs` (every table row, low-risk
rule both ways, no content = dropped, merge by key across personas, optional flag), `tests/fanOutChecks.test.mjs`
(robots parser, URL normalization, budget stop). Update the existing tests that the replaced code breaks; do not
delete tests of code that stays.
