# DECISIONS

Append-only log. Newest at the bottom. Format: date · decision · why · alternatives rejected. Declined ideas are logged here too so they aren't re-pitched.

## 2026-11-27 · Adopted the CEO ↔ Claude (CTO/PM) operating framework
- **Why:** run work through Claude as tech lead with sub-agents; CEO sets goals, Claude owns execution and quality.
- **Key terms (CEO decisions):** Claude merges to main on green checks; silence on a plan = go; additive DB migrations may be applied straight to production (no paid Supabase branches); model choice per agent is Claude's call.
- **Rejected:** Claude Code as the working environment (CEO preference: Claude app chat).

## 2026-11-27 · Fan-Out v2: what gets pushed (CEO)
- **Decision:** every Opportunity is shown as a card. Only **new article** goes to AEO Generation, and only when the user clicks Write this. Anything on a fundamental page (home, pricing, how it works) is a manual to-do in Fan-Out and never goes to AEO Generation.
- **Why:** AEO Generation writes articles only; fundamental pages are too sensitive to automate.
- **Rejected:** the earlier rule that blocked comparison articles on "who should I use" topics unless the user opted in. If a comparison article is what wins, the card says so.

## 2026-11-27 · Fan-Out v2: build decisions (Claude)
- **Existing data is kept.** Situations saved before v2 stay as version 1, with their runs and topics. They can be given fields from their free text; the original text is kept in `details.original_description`.
- **Prompts with runs are archived, not deleted.** Raw runs are always kept (spec section 8).
- **One brand system.** Fan-Out builds on the Prompt Tests brand list, name matching, capture code and spending cap.
- **Runs stay browser-driven for now** (spec open question 4). Captured runs survive a closed tab.
- **One migration per part**, not one up front: each part's schema is designed with its code.
- **Monthly cap left as is** (Rupert $25). CEO is fine with raising it when needed.
- **Verification run on Rupert**, the only company with Fan-Out data. CEO: every new Scenario needs a Baseline anyway.

## 2026-11-27 · Ideas declined (CEO)
- Make "Moved" require a change larger than the noise margin.
- Run captures in the background on the server.
- (The working `test` script and the typecheck baseline were done as part of the build.)

## 2026-11-27 · Fan-Out v2: decisions made while building parts 2 to 6 (Claude)
- **The score is never stored.** It is recalculated from the stored answers and today's tracked list each time, so old Runs stay comparable when brands or thresholds change. Rejected: storing scores per Run (they would go stale).
- **A label counts only with a quote that is in the answer and about that brand.** Otherwise the mention is Listed. Rejected: trusting the AI's label alone.
- **The margin uses two pseudo-runs each way** (Agresti–Coull), so 0 of 63 is not shown as certain. It gives about ±12 at 63 runs, as the spec states.
- **Query Groups hold normalized searches**, and every count per group is recalculated per Run. A new Baseline archives the old groups and regroups.
- **Cards snapshot the app's numbers at the time they were written**; that snapshot is the "before" for Moved / Not moved.
- **Acted on is read from the article itself** (`generated_articles.status`, `published_at`, `published_url`), not from the brief's status, which AEO Generation only refreshes when its page is opened.
- **Write this only for new articles with no live page**; a push that stops half-way resumes instead of making a second topic; new topics are inserted, never upserted.
- **Existing topics (fo_topics) are left as they are.** None had been pushed.
- **Admin settings are writable by any signed-in user**, like the other admin tools: the app has no admin role.
- **Parts 3 to 6 shipped as one PR (#97) with part 2**, because the old topics and push steps could not survive the new Run model as intermediate states.

## 2026-11-27 · Fan-Out v2: built from the wrong copy of the spec, then corrected (Claude)
- **What happened:** the build started from a copy of the spec attached to the chat. The project copy (`claude/fan-out-engine-spec.md`) was newer and said to ignore attached copies. It was only read at the end.
- **Differences found and fixed (PR #98):** the "who should I use" flag on Query Groups; the action set by rule by the app (five actions, including Commercial page or FAQ) instead of chosen by the AI; a comparison article only when the user chooses it.
- **Difference not undone:** the project copy says existing situations are left as they are and Scenarios start fresh. F001 (Rupert) was given fields, a new persona and 9 prompts during verification, and its two old prompts were removed (it had no runs; its original text is kept). The page also offers "Fill the fields from this text" on older situations. F002 and F003 were not changed, apart from the summary cards written for their earlier runs.
- **Rule from now on:** read the project docs with the Projects tool before planning. An attachment is not the source of truth.

## 2026-11-27 · Fan-Out: the ICP's selling points kept out of the persona and the prompts (Claude, CEO asked for the fix)
- **What happened:** the persona was built from the ICP, which describes the customer partly by what they like about the company ("approve every message, keep every investor relationship"). That came back as the person's "What matters" and then as demands in the prompts (8 of 9 on Rupert F002). The Run measured a buyer who already wanted the company's model: Mentioned 94%, no Opportunities.
- **Persona:** the request no longer includes the ICP's summary line or "Problem & Reasons to Buy". The Situation comes first; the ICP is marked as background for vocabulary and knowledge level; "What matters" comes from the Situation.
- **Prompts:** the request no longer includes the ICP (the spec's draft starts with `PERSON: {icp}`). It may not add a requirement or an exclusion the Situation does not state. `{icp}` still works in an admin-edited prompt.
- **Checked on a real generation:** the same Situation, rebuilt as Rupert F002, gave a neutral persona and nine prompts open to all four kinds of help.
- **Not changed:** F001's persona and prompts were written before this and carry the same tilt. They are frozen with its Baseline.

## 2026-11-27 · Fan-Out: an Opportunity is what ChatGPT searched where the company was not named (CEO decision)
- **Why:** all searches were grouped together and each group judged by how often the company was named in its runs. With broad groups every group repeated the overall score. Rupert F002 (named in 41 of 63 runs, in 2 of 21 Short runs) reported no Opportunity.
- **Rule now:** the runs are split into named and not named. A Query Group is an Opportunity when ChatGPT searched it in at least 5 runs where the company was not named (`cutoffs.min_missed`, in the admin). This replaces "named in fewer than 50% of the runs that searched it" in the spec. The 50% cut-off is still what Moved means on a re-run.
- **An Opportunity is described by the missed runs only:** the searches, the brands named instead, the pages cited, the prompts.
- **Score:** the share of the missed runs the group is part of, times how often the company is missing when it is searched.
- **Tried and dropped:** calling a theme background when it is as common in the named runs. Named runs carry about twice as many searches each (3.6 against 1.7 on F002), so every theme looked like background.
- **Grouping:** the first grouping starts from the searches of the missed runs, then sorts the rest into those groups. The request asks for narrow groups.
- **Own page:** counts as covering a search only when cited in at least 2 and a quarter of those runs.
- **Later, agreed:** the same analysis for runs where the company is named but not recommended.
- **Known:** the second pass still merges too much into the first groups (one group of 81 searches on F002, and no Win group); two of F002's four Opportunities overlap on the SEC rules.

## 2026-11-28 · Fan-Out: reviewed against the goal, then revised (CEO)
- **Review:** `claude/fan-out-engine-review-2026-11-28.md` in the project. Measurement was strong; the output half was weak and had never run on live data.
- **Isolation:** the persona and the prompts must give a true picture of the person. Nothing of the company's offer may reach them.
- **Buyer profile:** the persona is built from a neutral profile taken once from the ICP (who the buyer is), not from ICP text. Rejected: filtering ICP sections by heading on every persona (fragile, and "Buyer Situations" still carries the company's view).
- **Prompts:** two types defined by content, not length: Bare ask (the question only) and Ask with context. Long is dropped: on Rupert F002 it behaved like Medium (named in 21 of 21 against 18 of 21) at a third of the cost. Three angles (the persona's What matters), each asked in both types: 6 prompts. 10 runs per prompt, 60 captures.
- **The wiring to AEO Generation is on hold** until the flow up to the actions is confirmed.

## 2026-11-29 · Fan-Out: results by prompt, not by groups of searches (CEO)
- **Decision:** each prompt's answers are read as one of three results. ChatGPT names no companies (fewer than 3 of 10 answers): nothing to do. The company is named most: learn what works from the pages it cited. Others are named more: look at up to three of them, read the pages behind them, and say what the company needs to have.
- **Lessons from wins supplement, never by force:** what works on the prompts the company wins is offered when reading a prompt it loses, and used only when it fits. None fitting is a normal outcome and is shown as such.
- **Kept from Claude's proposal:** how far the company's own pages got in the answers that do not name it (not found / found and not used / cited and not named), because it decides between an article and a change to the site. On F002 a Rupert page was found in all 22 such answers and cited in 2.
- **Actions:** two lists that never mix, one per company. Articles (for AEO Generation, later) and manual changes (new commercial page, change to a core page, FAQ entry, get listed elsewhere), each marked done by hand. The same action reached from several prompts is one entry.
- **Real move:** at least 15 points (admin setting) and larger than the noise of the two Runs. Replaces "larger than the margin of either Run", which called a move about 1 time in 6 when nothing had changed.
- **Removed:** Query Groups, Opportunity / Win / Skip, the opportunity score, difficulty, the 80/20 marker, cards, the Insights bank, Moved / Not moved, and the push to AEO Generation. Their tables are kept, unread. Why: grouping searches by AI was the weakest part (broad, overlapping groups), and re-runs depended on sorting new searches into old groups. Prompts are frozen, so they compare cleanly.
- **Pages that need a browser** are read through DataForSEO, the service the app already pays for (CEO suggested it). OpenVC's pages failed on every card before this.

## 2026-11-29 · Fan-Out: fixes after the first real reading (F002) (CEO: go)
- **What the first reading showed:** the counts were right, the recommendations were not usable. Two near-identical actions for the whole Scenario; three prompts with different gaps merged into them; three lessons forced onto every losing prompt; a one-answer lead (3 of 7 against 2 of 7) treated as a gap; no commercial page although ChatGPT cited providers' home and product pages.
- **Close call:** a lead of fewer than 3 of 10 answers is not read and gets no action.
- **The app rules on the kind of action**, from the kind of pages ChatGPT cited; the AI no longer chooses it. Why: the rule was in the AI's instructions and it did not follow it.
- **Lessons:** at most one on a losing prompt, tied to a search of that prompt. Lessons are collapsed by reusing the wording on file.
- **Actions:** one or two per prompt; merged only when the same kind and the same page.
- **Ignored brands** are shown but are not competitors (Claude's proposal; the CEO did not object). They do not decide a result.
- **How ChatGPT described each brand** is given to the AI with the pages. OpenVC and GMAV block the plain reader and DataForSEO alike (403), so their pages cannot be read; the answers still say why they were named.
- **Cause:** a page that matches the prompt is not proof it is why the company was named (the old prompts carry the same words as the pages). The paired prompts show the effect of context directly: each card shows the count for the same question asked the other way.


## 2026-11-29 · Fan-Out: steps 1–4 rebuilt from the top (CEO)
- **One Situation box instead of fields.** Step 1 is the Situation in the user's own words, an Intent and optional comments. Why: Who / Trigger / Goal invited mistakes (thin fields, the wrong thing in the wrong box) and the AI step that sorted free text into them added another place to go wrong. A Situation under 12 words gets a warning, never a block.
- **Intent replaces Stage and Direction.** Discovery ("What are my options? How do people solve this?"), Comparison ("Who are the providers? Which ones should I look at?"), Decision ("Which one is right for my case? Who should I go with?"). Why: Stage and Direction said the same thing twice. The legacy `stage` column is still written from the Intent (it has a constraint); nothing reads it for new Scenarios. On Discovery, answers with no company names are expected and show as "no companies recommended".
- **The AI helps only with the name.** One check suggests a name and lists up to three Situations of the company that are close, each with a reason; the user opens one or creates this one anyway. The Same / Variant / Distinct classes and variants are gone. Names are written "n | Name | Intent: Label".
- **ICP, buyer profile and the single persona dropped.** Why: nothing after the Run used them; the ICP was the only path by which the company's own view reached the prompts; and step 1 already says who the person is. `fo_buyer_profiles` and the old `persona` column are left in place, unused.
- **Six fixed personas, changing one thing at a time.** By experience: New to this, Knows the options, Has done it before (no priority stated). By priority: Speed, Cost, Quality (all at the "Knows the options" level). Why: pre-defined types make Scenarios comparable and stop the AI from inventing the axes. The AI writes each definition from step 1 only, brand-blind, inventing nothing beyond the type.
- **Three prompts a persona: one question, three writing styles, one length.** Polished, Everyday, Rough; 2–3 sentences, about 40–70 words, whatever the style. Why: the question is held constant inside a persona, so a difference between personas comes from the persona, and a difference between styles shows whether wording matters. The check before freezing now flags `differs` (a prompt asking a different question than its persona's others) instead of `repeats`.
- **One-line prompts dropped (CEO).** Known risk: on F002 the gap sat in the short prompts; that kind of prompt is no longer measured.
- **5 runs a prompt, results read per persona.** 18 prompts × 5 = 90 answers a Run. Why: 5 answers to one prompt are too few to read, so a persona's three prompts are read together (15 answers) and each card shows the count by style. A result is kept under the id of the persona's first prompt, so stored readings, actions and the comparison keep working unchanged. Earlier Scenarios keep results by prompt.
- **Earlier Scenarios move only when the user confirms** their Situation (pre-filled from their fields). No data migration. Their Runs and results stay as they were.
- **Decided while building (Claude):** a saved admin prompt whose fields differ from today's default is ignored in favour of the default (a template saved for the earlier design would reach the AI half filled); confirmed personas are locked until unlocked, like frozen prompts; the reading of a persona also gets its counts by wording in the place of the earlier "same question asked the other way" line; the split by prompt type is hidden in the score, the comparison and the report when every answer is of one type.

## 2026-11-30 · Fan-Out: outcomes model, stage 1 (CEO: the seven outcomes, the terms and the gate; Claude: the rest)
- **Seven outcomes per persona** replace the four kinds of result on the cards, the roll-up and the report. The kinds of result, readings, rulings and actions are unchanged for now (stage 2). Terms are fixed: Retrieved (a page of the company was in the search results), Cited (among the sources), Named. "Found and not used" / "passed over" are replaced by "retrieved, not a source", including in `funnelLines` and the "site" ruling, which also reach the reading request.
- **Named** = at least a third of the persona's answers (5 of 15). A tie with another company counts as leading; brands set aside do not count.
- **"Should the company have been named?"** is the user's answer, stored per persona per Scenario. Until the user says no, with a reason, the persona counts as "should have been named". No AI suggestion yet.
- **Searches** are classified by fixed word rules, not by AI. Counts per search are over the answers it ran in, because a returned page is not tied to the search that returned it.
- **Decided while building (Claude):** the outcome is also computed for prompts of earlier-format Scenarios (in the roll-up counts) but they keep the earlier display, and are never asked the question; the company's own names and brands set aside do not make a search "names a company"; a theme's kind is the kind of most of its searches (on a tie: names a company, then asks for options); the "page not retrieved" count includes answers with no web search, and the split says how many; "you named" in the search table counts answers that name the company; the score still loads when table `fo_gates` does not exist yet; personas in the report are listed in page order, headed by their outcome.

## 2026-12-01 · Fan-Out: outcomes model, stage 2a (CEO: the brief; Claude: the rest)
- **Leads**: one consolidated "Why you win here" per Run; the per-persona "what works" reading stays. **Named, behind** gets its own reading (who is ahead, where the company drops, what ChatGPT says about each), with no action and no "what you need to have". The close call is gone for personas; earlier-format prompts keep it. The search record is built across Scenarios too.
- **Decided while building (Claude):** a persona's former close call now also gets the gap reading when its outcome is should have been named or not ours (the close call no longer exists for personas); the "why you win" reading of a leading persona no longer clears that persona's open actions, so no reading of stage 2a changes `fo_actions`; earlier-format readings stay current from version 3 (`LEGACY_READING_VERSION`), so the version bump does not ask to read them again; "Why you win here" reservations and quotes come from the leading personas' own answers (new `result.voiceHere`), the searches from a record over those answers (`run.leadSearches`, built in the `score` action); the lesson merge reuses `lessonBank` as it is (same wording = same lesson; the AI's `same_as` gives the wording); a quote of the "behind" reply counts when it is at least two words and, evened out as the mention-label check does, part of one of the lines given; "Where you drop" orders by the difference of the two shares; the takeaway's facts count personas by outcome; "estimate" badges now read "AI estimate"; the company-wide searches block sits under the Scenario picker and counts the latest Run with status done or stopped of each Scenario.

## 2026-12-01 · Fan-Out: outcomes model, stage 2b (CEO: the brief; Claude: the rest)
- **Should have been named** gets one reading for its three outcomes (`prompt_absent`): findings only, no action. Persona results no longer get the gap reading; earlier-format prompts keep it and its actions. A gap reading on file for a persona is now out of date (stage 2a kept it current). The engine's "not ours" suggestion only prefills the reason; nothing is stored until the user saves. `prompt_behind`: a missing point must be about what the brand is, offers or has proven.
- **Decided while building (Claude):** the facts that need no page text are computed with the score for every persona named in fewer than a third of its answers (`result.absent`), so the panel shows them before a reading; the routes, the pages on the subject and the page-text checks come with the reading and are stored in `analysis.facts` / `analysis.checks`; no `READING_VERSION` bump (the kind check retires the old gap readings without asking leading or behind personas to be read again); a persona where the company is "named most" but in too few answers also gets this reading; winners are the brands named in the most answers that do not name the company (not `result.above`); a brand with no own page cited also has its top page of others read, so its route can be seen; the outcome's own page is never the page dropped for the home page unless nothing else is left; "looks on the subject" is word overlap ≥ 0.45 (the overlap that makes two wordings one search) with two words in common, address path (sections such as "blog" left out) and title, searches that name a company excluded; the company's pages seen are read from at most 5,000 captures; the sitemap follows at most 3 child sitemaps, 8 seconds each, alongside the page reads; one template carries the instructions for all three outcomes (the request carries only the facts of its outcome, so `our_page` / `our_cited` are "ONLY when THE OUTCOME is …"); "confirmed" is checked for "entry" only (a company may publish its own page without its name in the text that is read, so "author_only" is not checked); the report gets the same blocks and no "kind of action" line for personas.

## 2026-12-01 · Fan-Out: outcomes model, stage 3: actions by outcome (CEO: the brief; Claude: the rest)
- **Actions** come from what the data shows happened, by fixed rules (A–G), in seven kinds (new article, upgrade an article, change a core page, add a core page, off-site, decision for you, keep watching); the AI only words them, per Scenario, and may say one should not be done. One list per company, by key. Search kind `compare` split from `company`. Every route of a brand named instead, with its count; `prompt_absent` lost its sentence per brand.
- **Decided while building (Claude):** "a third of the persona's answers" (E2) and of the Scenario's (G) is counted over the answers that do not name the company, which is what the facts count; G is keyed by the brand searched most (`decision:in-mind:<brand>`), so two Scenarios with the same brand share one entry; the monitor key is fixed (`monitor:keep-what-works`) and keeps the record of what works per Scenario (`spec.wins`); two keys of a search theme of the same kind are one action when their words overlap ≥ 0.45 (ChatGPT words a search differently per persona); actions with the same key from several personas are merged before the AI call, except a "named, behind" point that may become a decision, which is merged after; a point of "named, behind" goes on the company's page cited most in the persona (the home page when none was cited); the proof change goes on that page too (by its kind: article or core page), so case (1) gives one page change; an `entry` estimate that the page text does not bear out (`confirmed: false`) counts as not an entry (rule C); a page of a brand named or tracked is never an off-site target (E1); E4 also covers topic searches; E3 picks a core page only when every page cited in those answers is a brand's own non-article page, otherwise an article; the cap is on different keys, the monitor last; the reply's `why` and points that say why ChatGPT chose or ignored something are dropped, a title or "what" that does is dropped with its action; `new_article` gets Done like the others (not wired to AEO Generation yet); "Reopen" replaces "Undo"; the request and the reply of the last call are kept in `fo_situations.details.actions`; an open-entry unique index on `(company_id, key)` guards "never two open entries with one key"; the report keeps the earlier lists as they were (dismissed left out), headed "Earlier" when the Scenario also has new actions.

## 2026-12-01 · Fan-Out: stage 3, fixes after the independent review (Claude)
- **Writes:** one merge per open entry per pass, however many actions of the pass match it (theme keys match by overlap, which is not transitive); actions of a pass that match each other are one new entry. Merges and inserts first, removals last; each row is read again by id and merged into as it is now; an insert that meets an open entry with its key merges into it; any write error ends the pass with a plain message. No new migration.
- **The reply cannot delete:** only an entry whose key the rules no longer make (decided before the AI call) loses this Scenario's evidence. An action the AI left out, kept with no wording, or dropped (`keep: false`) keeps its open entry as it is (evidence refreshed); a drop is recorded in `spec.notes` ("The engine would now drop this: …"); with no entry, nothing is written.
- **Points and searches by Scenario** (`spec.points_by`, `spec.searches_by`): this Scenario's new ones first, then the others', capped after.
- **Reopen** goes through the handler (`action_status`): where an open entry with the same key exists, the reopened entry's evidence is merged into it and the entry is left as it was.
- **Rules:** "Keep what works" is never cut by the cap; a search for alternatives to one brand counts for E2, and E3/E4 skip a search naming one brand that E2 covers (this pass or an open entry); E2's comparison page needs the brand as a whole word next to "alternative(s)", "vs" or "compare" (so "/signal-vs-noise" still counts for a brand called Signal); G reads "ChatGPT searches for {W} by name" (key `decision:searched-by-name:<brand>`), with no claim of a motive; page keys lower-case the path; only http(s) addresses are links; the list is read in pages, in a fixed order; a stopped Run is allowed and the page says how many of its answers the actions are from.

## 2026-12-01 · Fan-Out: stage 3, fixes after the first live run (F002) (CEO: the brief; Claude: the rest)
- **E1:** a page of others needs 3 answers that cite it (was 2) and must name one of the persona's 3 brands named most; at most 3 per Scenario, the most answers over its personas first.
- **E2:** every search that names exactly one brand (kind company or compare) is E2's: an upgrade of the company's page that compares with that brand when it was in the results of fewer than a third of the answers where those searches ran, nothing when a third or more, else a new article "{W} alternatives". E3/E4 only for searches naming no brand or two or more. Decided while building (Claude): E2 now counts from 3 answers (E3's line), summed over every one-brand search of that brand in the persona, so "OpenVC pricing" and "FounderSuite … platform features pricing" count together per brand; it no longer needs a third of the answers.
- **G** is never cut by the cap (one per brand), like "Keep what works".
- **prompt_actions:** a fact about another company only when it is in the page text given, with its page; otherwise the kind of fact to look up, with no figure. "Why" gives the counts and what was found side by side, never joined by "because", "so", "since", "which is why", "meaning"; personas by their names only. `parseActions` splits such a "why" in two (`splitCause`) when a count is on one side and both halves are complete. Every action the AI worded carries "Figures about other companies are the AI's reading of the pages listed; check them before publishing." (page and report).


## 2026-12-01 · Fan-Out: actions after the first full passes (F001, F002) (CEO: the three rules; Claude: the rest)
- **Wording in parts:** the actions are worded four at a time, the calls side by side. A part that fails leaves its actions as they were; a reply cut off keeps the actions it finished; a failed pass is kept in `fo_situations.details.actions_error`.
- **E2 only against tracked competitors.** Any other name ChatGPT searched alone goes to ONE decision per Scenario ("Competitor or not: …"), keyed by its names, never cut by the cap. Rule G counts tracked names only.
- **E3:** a topic search that names a company is dropped; an article of the company that came back in half or more of the answers where a search ran (3 at least) is upgraded instead of a new article; at most 2 new articles from topic searches per Scenario; the AI is told to drop a topic about another company's product.
- **Removal (replaces "the reply cannot delete"):** an open entry of this Scenario that no action of the pass matches is removed (the cap included). An entry the AI refuses in so many words (`keep: false` with a reason) is removed too. A reply that leaves an action out, or a part that fails, removes nothing. Done and dismissed entries are never touched; an entry shared with another Scenario only loses this Scenario's evidence.

## 2026-12-01 · Fan-Out → AEO Generation, and the pipeline (CEO: the brief, review stays, no scoreboard or upgrades yet; Claude: the rest)
- **Action → brief:** only "write a new article". One AI call (`prompt_brief`) writes pillar, title, keyword, type, angle and outline from the searches ChatGPT ran, the buyers' prompts and the text of the pages ChatGPT cited. Saved as a DRAFT brief under the batch "Fan-Out", with a group on the content map and the buyers' prompts as its reader questions (each carrying one search as keyword). Nothing is written or scheduled from Fan-Out: review, writing and approval stay in AEO Generation.
- **Key points stay empty:** that field is the author's own view; the analysis goes in the outline and the angle.
- **The link** is `fo_actions.spec.brief`; it survives the actions being worked out again. Asked twice, the same brief; brief deleted and group kept, the new brief goes on that group.
- **Pipeline:** scheduling offers the end of the pipeline, the top of it, or a day picked. The top takes the next free workdays; scheduled articles keep their day when free, else move to the next free workday, in order. Articles being written or published never move. Everything is checked before anything moves.
- **Not built (decided):** the per-action before/after scoreboard; directed upgrades of existing articles (the Article Updates tool only makes one small random improvement and never touches headings).
- **Top of the pipeline, decided up front:** a tick beside the Fan-Out button saves the brief under the batch "Fan-Out · top of the pipeline"; the schedule pre-selects "Push to the top" when such an article is ticked. Nothing is scheduled early.

## 2026-12-05 · Letters pushed from the hey-rupert portal are published here
- **Decided (CEO):** TNV stays the publication source for heyrupert.com: a newsletter letter is pushed from the portal and published here, like an article.
- **Decided (Claude):**
  - The handoff is a link the signed-in user opens, read from the company's own site with a single-use, ten-minute token. No shared secret between the two systems and no new serverless function.
  - The letter lands as a draft and is published with the existing flow; nothing under `lib/publish-to-site/**` changed.
  - A new `source` value, `letter` (migration 101): none of the existing values described it honestly.
  - Anything that could break the site's build or reach its frontmatter unescaped refuses the letter or blocks its publishing, because new articles merge straight to the site's main branch.
- **Rejected:** calling `publish-to-site` from the portal (needs a service secret and skips the CEO's publish step); the `generate-article` modify mode (it rewrites the text); a separate `/letters/<slug>/` address on the site (about ten hard-coded paths in the publishing code).

## 2026-12-06 · Letters: a Related Pillar on every import, and the image made right after import (CEO: the two asks; Claude: the rest)
- **Related Pillar:** chosen on the import card, preselected by `suggestPillar` (weighted word overlap: target keyword, keywords, tags, title; ties by published count, then name). The list comes from `aeo_pillars.topic_name` first, because that is what AEO Generation writes as `pillar_keyword` and what the site's topic hubs match exactly; the keyword map and then the library's own pillar names are fallbacks. Rejected: `content_coverage.pillars` first (an older list; on a company whose Content Map topic names differ from the keyword map, it would put letters under a name no hub matches).
- **The card has two steps:** "Get the letter", then Related Pillar and "Import". The suggestion needs the letter's text, and the export link is single-use, so the letter has to be fetched before the pillar can be shown. Cancelling after the fetch imports nothing; the CEO pushes again.
- **A letter is always a supporting article:** `supporting_keyword` = its target keyword (else its title), even with no pillar. Everything in TNV that tells a pillar article from a supporting one reads an empty `supporting_keyword` as the pillar article (Articles' keyword type, the coverage map on publish, the Clusters audit, the summary). On the site a letter is never a pillar article anyway (`articleType` flex).
- **Letters never touch the keyword map:** `commitLibraryArticle` skips `updateCoveragePublished` for `source = 'letter'`. Why: with a pillar set, a letter's target keyword could match a planned article of that pillar and mark it published with the letter's URL. Rejected: leaving it (a letter is not a planned article).
- **Image right after import:** only for the letter the card just saved, once per row, skipped when an image exists; it uses `generateHeroPatch`, extracted unchanged from `publishDrafts.js` (now called by both), and never publishes. No other automatic generation. A failure leaves the letter imported, with "Try again" for the image only.

## 2026-12-06 · Letters: fixes after the review of the pillar and image work (Claude)
- **Letters never touch the keyword map, the SEO Advisor tree or the Clusters audit.** One helper, `isLetterRow` in `lib/letters.js` (`source = 'letter'`, or category "Letters"/"Letter" for a row synced back without its source), is used by `loadGeneratedArticles` (SEO Advisor) and `buildClusterModel` (Clusters audit); `commitLibraryArticle` already skipped the keyword map. Why: a letter is published like an article but is not part of the content plan; counting it would mark keywords drafted, lock pillars, or raise missing-link issues for a page that is not meant to sit in a cluster.
- **Replacing keeps the image.** An earlier import may be replaced even with a hero image; `hero_storage_path` and `hero_source` are kept. Replacing still requires: a letter, not published, no published URL/date or sync time, no open schedule item, no brief. Why: every successful import now has an image, so the earlier rule refused every corrected re-push.
- **A new import always gets a fresh image.** The card no longer asks storage whether an object exists at the slug's path (it could belong to a deleted draft); it generates and the upload overwrites (`upsert: true`, unchanged). Only a row that records its own image is skipped.
- **The image patch is saved like publishDrafts saves it** (the upload already writes `hero_storage_path`, so a filter on it being empty matched nothing). No row updated is a failure.
- **Nothing publishes a letter while its image is being made:** the bulk buttons and that article's Save/Publish are disabled with a reason, and the bulk path skips the row.
- **A failed pillar read is an error, never "no pillars"**, with Try again; the keyword map is a fallback only when the AEO Playbook has no pillars.

## 2026-12-06 · Letters: the hero image comes from the art-director path (CEO: the image was "extremely generic and weird and unrelated"; Claude: the rest)
- **Why:** letters used the Articles tool's old hero prompt (`generateHeroForArticle`: title, description and the design guide's imagery text, "follow closely"), which on Rupert gives architectural abstractions (a blue cube in a concrete hall). AEO Generation already has a better path: Claude writes one concrete scene for the article (`/api/aeo-hero-scene`, 3–5 objects a reader would connect with it, no abstract sculptures or empty rooms) in the company's `image_style`, and the image model renders it at high quality. Letters now use that path, with their Short Answer as the angle, their own section headings, and up to 6 recent scenes to avoid.
- **What moved:** `makeHero`, `HERO_TIMEOUT_MS` and `withTimeout` from `aeoGeneration/draft.js` to `articleGeneration/sceneHero.js`, unchanged (draft.js imports and re-exports them), so the Articles tool does not load the AEO Generation writer. `makeHero` gained an optional `avoid`, sent only when not empty: AEO Generation's request is byte-for-byte what it was.
- **"Make another image"** with an optional direction (`note`, which the endpoint gives priority), for draft letters only, one at a time; each click is one paid image and the helper text says so.
- **Bulk path:** "Fix & publish drafts" routes a letter without an image to the same art-director image (one branch on `isLetterRow` in `publishDrafts.js`). **Ordinary drafts still use the old prompt;** the CEO has been asked whether to switch them too.

## 2026-12-06 · Letters: the art-director image, fixes after the review (Claude)
- **Temporary name, then promote.** The reviewer proposed a unique storage name per image. Publishing accepts only `<companyId>/<slug>.<ext>` and otherwise falls back to `<companyId>/<slug>.png` (`heroPathForSlug`, not ours to change), so a unique name alone would publish the old image or none. The new image is uploaded under `<slug>--new-<time>`, then copied onto the letter's path only after the row is confirmed a draft letter, then the row is updated; errors say whether the earlier image was kept. Remaining window: if the letter is published between the check and the update, the stored file is already the new one (the published page keeps its own copy in the site repo). The preview refresh on `updated_at` stays, since the path does not change.
- **Busy runs are a set of ids**, not one slot; the article window's Publish also waits on its own run. A bulk publish and an image run never overlap (buttons disabled, the automatic image waits).
- **The import card reads the letter as it is now in the library**, so a letter published or edited since import is not offered a new image.

## 2026-12-06 · Hero images: "Fix & publish drafts" uses the art-director path for every draft, and images never show invented figures (CEO: yes to both)
- **Ordinary drafts** in "Fix & publish drafts" now get the art-director image (`makeArticleHero`), like letters and AEO Generation: title, description, the Short Answer as the angle (else a TL;DR section; the library stores no search intent), the article's own section headings (standard sections left out), the company's image style, and up to 6 scenes to avoid (this run's first, so a batch does not repeat itself). It writes straight to the draft's own path because the step runs only when `heroExists` found no image (the old step wrote to the same path the same way).
- **Stock images are no longer used by "Fix & publish drafts".** The dead stock bookkeeping (`usedStockIds`, positioning) and `generateHeroPatch` were removed from `publishDrafts.js`; nothing else used them. `generateHeroForArticle`, `generateAndCropArticleImage` and `buildArticleImagePrompt` in `singleArticle.js` were left in place (now without a caller).
- **No invented figures:** the scene rules say sketches, charts and documents show shapes only, with no numbers, amounts, formulas, dates, names or readable words, and books have blank or illegible spines; the default house style's "any writing is small" became "no readable writing". Applies to AEO Generation too (CEO approved).
- **Still on the old prompt or style, for the CEO to decide:** the Image Generation tool (`AiImageGenerator.jsx`). The old article-image functions in `singleArticle.js` have no caller left. The article window's image button is an upload.

- 2026-12-06 — Ordinary drafts in "Fix & publish drafts" also make their image under a temporary name and then copy it to `<company>/<slug>.png` (same as letters). Why: the review found that a run stopped by the 4-minute timeout could finish late and overwrite a newer image. Rejected: accepting the race.

- 2026-12-06 — Rupert's design-guide imagery text rewritten (CEO yes), in `company_profiles.design_guide_raw` (data, no code): treatment `architectural-neutral` → `editorial-still-life`; direction now describes an editorial desk still life in warm window light with one small cobalt-blue accent; "avoid" gained "empty rooms, bare concrete interiors, abstract sculptures, floating cubes, readable numbers or words". Why: the old text ("Architectural, high-key photography: clean geometry, strong negative space, soft daylight on white and concrete. Neutral greys with at most one electric-blue element. Calm, exact, editorial.") made every image a blue shape in a concrete room. Only the Image Generation tool reads this text now. `cssFilter`, `radius`, `aspect` and colours untouched. To undo: put the old direction and treatment back in the Imagery style card (Edit).

- 2026-12-08 — Analytics → Outreach reads Instantly's own analytics endpoints live, per company key + campaign IDs, instead of storing webhook events as Rupert does. Why: generic for any company with no webhook or cron setup; Rupert's event store is tied to its investor tables. Rejected: copying Rupert's webhook pipeline; per-person who-opened/who-replied lists (would need the Unibox emails, close to reply handling the CEO didn't want). Breakdowns are by step and A/B variant (generic) instead of Rupert's tier and fund type.
- 2026-12-08 — Idea accepted: GA4 visits and key events from email (by utm_source) in the Outreach view; built in #146. Idea deferred by CEO ("can wait"): an all-companies outreach table once a second company is connected.

- 2026-12-08 — Outreach calls booked read from Cal.com's API per company (pull), not from Rupert's webhook data or a new TNV webhook. Why: generic for any company, no endpoint or secret to register; Rupert's webhook keeps driving prospect prep. Attribution: lead address, then same company domain, then utm_source in the booking. Rejected: reading Rupert's prospects table (Rupert-only); UTM-only attribution (misses people who reply and book from a link sent by hand).
- 2026-12-09 — Outreach now writes to Instantly (Controls), reversing "read-only towards Instantly" of 2026-12-08, at the CEO's request. Exclusions are kept in TNV per campaign and enforced by a gate: Lead Finder → a holding list Controls creates → "Refresh leads" moves in everyone not excluded. Rejected: Instantly's block list (workspace-wide, would block Rupert's client campaigns; exact address only); sweeping the campaign on a timer (a lead can be sent first); running Lead Finder through the API (costs credits).
- 2026-12-09 — Excluding deletes the lead in Instantly instead of moving it to a list. Why: the docs do not say a campaign→list move stops sending, a move is skipped when the lead is already in the destination, and excluded people would pile up in the holding list. Cost: letting someone back in does not bring the lead back; Lead Finder has to find them again.
- 2026-12-09 — An inbox on any other campaign that is not Completed cannot be added or have its limit or warm-up changed from Controls (CEO). The holding list is only ever one Controls created, never picked: the workspace also holds other clients' lists.
- 2026-12-09 — Ideas offered, no answer yet: Controls for admins only; exclude a whole company by domain; a change log of Controls actions.
- 2026-12-09 — Outreach gets a read-only Replies inbox and email alerts on new real replies (CEO). Answering stays in Instantly for now (TNV sending mail to leads comes only after reading is proven). Alerts are driven by an Instantly webhook used purely as a ping (its payload is undocumented and has no signature, so TNV reads the replies itself); sent through Resend, already in use. Rejected: polling by cron (crons here are daily); trusting the webhook payload.
- 2026-12-09 — No admin restriction on Outreach: TNV has no admin role, adding one means changing auth, and the CEO is the only user ("would not worry about it too much"). Revisit before a second user is added.
- 2026-12-09 — Declined (CEO): a daily cron check that catches reply alerts whose webhook ping was missed. Not shipped; the code was on branch `outreach-replies`. Do not propose again unless pings prove unreliable.
- 2026-12-10 — Replies become a triage sorted by TNV's own AI with Instantly's score as a second check (CEO: option A, B as validation); AI cost accepted. Per-reply alert emails are replaced by one summary at 5pm Pacific of open Interest and Not sure replies (CEO). The summary's cron also syncs replies first, which in effect is the safety net declined on 2026-12-09; accepted as part of the summary.
- 2026-12-10 — A clear "remove me" is excluded automatically, as that email address only, not the person (CEO: the address is the identifier we know asked). Manual exclusions in Controls keep the person rule. My additions after review: replies from before triage started are never excluded automatically (the CEO clears that backlog with a button); no automatic exclusion when the same address replied differently in another campaign; "Excluded" is shown only when confirmed gone from Instantly.
- 2026-12-10 — Opened removed from the Outreach view (CEO: not a KPI; open tracking is off). Reply rate on the chart is cumulative from campaign start (CEO).
- 2026-12-10 — The 5pm summary is sent every day, also when nothing is open (CEO: wants to see it is working and that nothing happened). It states whether Instantly was checked just before sending.

## 2026-12-10 — Fan-Out: tiles, % Named chart, actions board
- **Landing = Scenario tiles + Add New; the form only on Add New** (CEO ask). The picker select is gone.
- **Headline KPI = % Named** (the existing "Mentioned": share of answers that name the company), Baseline plus later Runs, one bar a Run. Rejected: First named / Recommended as the headline (CEO: % Named is what we care about).
- **WIP as `wip_at` on an open action, not a new status.** Keeps every engine path ("open" = mergeable, the one-open-entry-per-key index) unchanged; additive column (migration 107, applied). Rejected: a `wip` status value, which would have needed every `status = 'open'` check in the engine changed.
- **The engine never deletes a WIP action**; it may still merge evidence and reword it.
- Ideas raised, not approved yet: % Named per persona as small multiples under the chart; per-action before/after on a re-run.
- 2026-12-11 — Outreach DNC follows the company, not the campaign (CEO): the gate applies every exclusion of the company from any of its campaigns, and skips addresses already in any of its saved campaigns. Scope is the company's own saved campaigns only; client campaigns in the shared Instantly workspace are never read (CEO: client campaigns have nothing to do with this). Identifier = email address. Rejected: Instantly's workspace block list (would block client campaigns, as on 12-09); listing all campaign leads on every Refresh (too slow as campaigns grow) — kept in `outreach_contacted` instead, read once per campaign and weekly. Exclusion reasons (manual vs asked to be removed vs unsubscribed) not built: CEO asked for changes 1 and 3 only; `email_only` still tells manual from reply exclusions.
- 2026-12-11 — Decided while building (Claude, after review): a move is recorded as contacted only when Instantly reports it done; running moves are kept as pending and their leads untouched (a first version recorded them at once and a later Refresh could have deleted never-sent leads). A weekly re-read cut short does not stop moves; only a campaign never read in full does.
- 2026-12-11 — Lead Finder: new saved search "Rupert - monthly (refined)" (CEO/Founder, US, Software & Internet only, 0–25 employees, $0–1M, keywords consulting and agency excluded; 10,374 people). Business Services dropped (consultants/coaches). 5,000 leads exported to the holding list with the credits on hand (CEO: review in two weeks before buying more). Sequence is one email, no follow-ups (CEO): leads needed ≈ sends.

## 2026-12-13 · Fan-Out drives what is written; the Content Map is the inventory (CEO)
- **Decision:** Fan-Out always gets priority in the pipeline. With nothing from Fan-Out, writing continues from the Content Map; how that fallback is ordered matters little to the CEO (balancing pillars by number of articles is fine). The maintenance goal is to always have another Fan-Out Scenario feeding the pipeline.
- **Why:** the map is a forecast (the prompt universe grouped by topic over the existing site); Fan-Out is the only part that reads what ChatGPT actually searched and named.
- **Next focus (CEO):** the link from the searches ChatGPT ran in a Fan-Out to articles, pillar keywords and the Content Map. A new Fan-Out may add a prompt group and should be able to propose a pillar.
- **Content Map layout (CEO ask, #163 and the units PR):** pillars as short tiles, three a row, no "e.g." line; articles and prompts counted separately (status adds up to articles, the intent bar to prompts).
- **Ideas raised, not decided:** the Content Map as a board by stage; refreshing a group's status when its article is published instead of when AEO Generation is opened (touches the publish cron: needs a CEO yes); an all-companies pipeline strip.

## 2026-12-16 · Scheduled articles refused as "second pillar" (CEO: fix, merge, catch up)
- **Found:** Rupert's "Placement Agent for Series A" (Dec 15) and 7 earlier articles (1 Rupert, 6 No Black Swan) were refused by the daily publisher's keyword-overlap check. Cause: AEO Generation saved drafts with no supporting keyword, and a "comprehensive" article with none counts as a pillar article.
- **Decision (Claude):** fix at the source (the draft is saved with its target keyword as supporting keyword unless its group is a pillar) and fill the same value on the 39 unpublished AEO drafts of supporting groups. Rejected: loosening the overlap check (a real second pillar article must still be refused); changing published rows (their site files would disagree).
- **Data changes (CEO yes):** Rupert: `investor-email-writing-service` and `placement-agent-series-a` back to scheduled with attempts 0. No Black Swan: its 11 open items re-dated one per working day from Dec 16 to Dec 31 (Christmas skipped), failed ones back to scheduled.
- **Not done:** publishing Rupert's late articles at once. Claude cannot call publish-now (it needs a signed-in user) or the cron (it needs `CRON_SECRET`); the daily run sends one per day unless the CEO presses publish now on each.
- **Idea raised, not decided:** a catch-up rule in the daily publisher (late items go out the same day, beyond one per site), and an alert when an item fails.

## 2026-12-16 · Outreach: Leads left
- **Asked (CEO):** see how many leads are ready in Instantly against the emails planned per day, with a warning 3 days before running dry. In The Night Ventures, not Rupert. Nothing automated: a tile only; the CEO refills by hand.
- **Decided (Claude):** leads left = total − contacted, all time, whatever range is shown; planned per day = the lowest known of the campaign limit, its cap on new leads and the inboxes' sum; days are sending days from the campaign's schedule; a Completed campaign with nothing left alerts (it is what running dry looks like), a paused one does not.
- **Rejected:** a line in the 5pm summary email (CEO: tile only); counting the holding list (needs every page of the list read on each load).

## 2026-12-17 · Fan-Out: diagnosis by rung and recommendations (CEO: the ladder, the reasons, the mapping, low-risk rule, $10 budget; Claude: the rest)
- **CEO decided** (spec `docs/fan-out-diagnosis-spec.md`): one rung per answer (#1 = named first); a rung is diagnosed from a third of the answers; the reasons of each rung and how each is told apart; the table from reason to recommendation; the low-risk rule (only additions; never a winning page or one with Google traffic: a new page instead); "recommended, not #1" is optional, shown to the CEO; $10 per Scenario per pass, all costs included; work the system cannot do (ranking, technical fixes) is written as a brief for the SEO agency.
- **Claude decided, while building:**
  - The rung primitives live in their own module (`ladder.js`) so `results.js` can count the ladder of every persona without an import cycle with `diagnosis.js`.
  - One `prompt_diagnose` call per persona and active rung for every rung except #1 (which uses `prompt_works` for its lessons). For "recommended, not #1" the facts are `behindFacts` with the #1 as leader, as the spec says, but the request is `prompt_diagnose` (A/B and C in one call) rather than `prompt_behind` plus a second call. `buildBehindPrompt` / `parseBehind` / `prompt_behind` are kept, unused.
  - The home page is never "the page on the subject" of a search (otherwise its title made "wrong page" and "nothing on it" almost never true).
  - "Ranks low" = not in the top 10 on Google nor on Bing; "ranks" = top 10 on either (the "not indexed" case of F).
  - "Listed C" and "recommended C" settle the whole rung: no recommendation from its other reasons.
  - A searched-by-name rival whose comparison page is a winning or high-traffic page gets no action (a second comparison page would compete with it).
  - The order of work: cited, qualified, listed, then technical fixes and retrieved, then not retrieved; the optional work and the monitor last.
  - The checks run inside each persona's diagnosis (cached on the Run), not as a separate step: the page then drives one pass as diagnoses, then recommendations, and `passCost` carries the budget across the calls.
  - A diagnosis never takes evidence off the company's list (`clearActions` only for earlier-format readings): the recommendations step owns the list.
  - Optional recommendations get their own board column, shown only when one exists; moving one to To Do or WIP sets `spec.accepted`, kept across merges.
- **Removed:** the readings by outcome ("should have been named" `prompt_absent` and its functions, "why you win here" block, outcome lines on the persona card) and the rules A to G (`scenarioCandidates`). The outcomes stay for the % Named chart, the comparison and the takeaway.
- **Not applied:** migration 109 (needs applying before the two new kinds can be written; the code runs without it).

## 2026-12-17 · Fan-Out diagnosis: review fixes (Claude, from the independent review)
- **A failed AI reading saves nothing** (the earlier diagnosis stays, a plain error). A skip for the budget or the monthly cap saves the diagnosis as `incomplete`: not current (done again next pass), but step 6 uses what it settled, and open entries from an incomplete persona or a rung with an "unclear" reason are kept, never taken off. Rejected: saving "unclear" as a current diagnosis (it silently removed To Do and accepted Optional entries and was never retried).
- **The pass budget lives on the server** (`fo_scenario_runs.checks.pass`), reserved before each paid call and settled after; the page only sends the pass id. Rejected: trusting the page's running total (a failed request lost the spend).
- **Rank checks and browser loads count against the shared monthly cap**: recorded by month in `summary_usage.paid_by_month`, added by `monthSpend`. No migration.
- **The low-risk rule fails closed**: no Google data = not modified. **"Never crawled" needs connected Bing and bot data**, else unclear.
- **A kind the database refuses is skipped and reported** (before migration 109), not a failed pass.
- **A merge never makes a To Do entry optional.**
- Winning pages are the company's pages cited in answers labeled "recommended" for it (the rungs recommended and #1 are exactly those), so the company-wide read needs no answer text.

## 2026-12-17 · Fan-Out diagnosis: fixes from the first live pass (F003)
- **"On the subject" is judged by the AI (reason S), in the same diagnose call**, on the candidates (the retrieved page and the 3 best inventory matches by shared words, any score). Word overlap only picks the candidates. Why: long ChatGPT searches share few words with a page that answers them; the app called the hiring-a-fundraising-consultant guide "wrong page" while the AI said it was on the subject. Retrieved C is "yes" only when the AI also says the retrieved page is irrelevant (B).
- **One rung, one theme, one new page**, of the kind the cited pages call for; and an existing page on the subject is added to before anything is created (low-risk rule still applies).
- **Missing evidence is "unclear"**: reasons with no quotes to compare are not sent to the AI; a "no" that says the evidence is missing is turned into "unclear".
- Report fixes: the monitor's searches carry their counts (old entries show the search alone); unreadable pages show their address.

## 2026-12-21 · Outreach replies: the CEO's own Superhuman reminders (CEO request)
- **Recognized by the exact sender address, before the AI**, labelled "Not a reply" and filed under Resolved. Why: the AI saw only the text (the CEO's own pitch) and guessed "competitor". Rejected: matching the wording (a real reply can quote it); the whole superhuman.com domain (a lead could work there); hiding them (Instantly may have stopped those leads' follow-ups, so they stay visible).

## 2026-12-21 · Fan-Out: "upgrade an existing article" goes to AEO Generation as additions; top keywords; copy and download (CEO: the three asks, volume data yes, no before/after, no pipeline slot; Claude: the rest)
- **Decided (CEO):** a modification moves from Fan-Out to AEO Generation in clicks, like a new article; it adds and does not replace or remove; it does not go through the daily pipeline (sent when ready); the top 10 keywords carry Google volume and the rest, downloadable; every recommendation has Copy and Download .md.
- **Decided (Claude):**
  - **Add-only by construction:** the AI returns blocks with a place, never the article; the app inserts them and checks every original line survives. The alternative (the AI returns the revised article, checked sentence by sentence, as Article Updates' wordsmithing does) was rejected: it cannot be proven that nothing changed.
  - **A pull request, not a merge:** re-piped from Article Updates, whose rule is that changes to live articles never merge straight to the live branch (`MERGE_VIA_API = false`). Nothing under `lib/publish-to-site/**` or `wire-internal-links/github.js` changed.
  - **Re-validated on send:** the row is writable from the browser (no roles in TNV), so the server trusts none of it: the path must be an article file, the slug must match, every addition is checked again against the article as it is on the site at that moment.
  - **Only low-risk pages get the button** (the rule of 2026-12-17 already turns the others into a new article).
  - **Keywords ranked by the gap in ChatGPT** (answers with no page of the company), not by Google volume: volume is a column. A long search often has no volume, so up to three wordings are looked up and the best is shown, named.
- **Declined (CEO):** before/after per modification on the next Run.
- **Review (Opus, independent):** one blocker (a fence closed by another character passed the check) and ten should-fix items (raw HTML, link definitions, marker blocks above a heading, the publisher's `# ` guard rewriting after the check, a browser-set path, a second pull request after a failed write, rows stuck in sending, a stale row sent, a lost link); all fixed before merge, each with a test.

## 2026-12-22 · Fan-Out additions publish straight from TNV (CEO)
- **Decided (CEO):** "Publish to the site" merges and publishes; no step on GitHub. Replaces the pull-request-only send of 2026-12-21.
- **Why it is safe where other edits to live articles still open a pull request:** an addition is verified add-only against the file as it is on the site, in the same request that commits it. The rule for other edits (`MERGE_VIA_API = false` in `wire-internal-links/github.js`, Article Updates, Publish to Site overwrites) is unchanged.
- **Decided (Claude):** a pull request is still opened first as the record of the change, then merged; if GitHub refuses the merge, the row shows "Not live yet" with **Publish now**. Publish now merges only a branch named for that article that changes that one file and removes at most one line (the updated date). Published is `source.published_at` on the row (no migration).

## 2026-12-25 · Fan-Out: Gemini as a second engine, pilot first (CEO)
- **Decided (CEO):** what users really get comes first: the Gemini app's answer is the truth to score, even if its data is thin. A Gemini API layer may be added on top to explain it (searches, thought summaries). Claude (Anthropic) is left out for now. A pilot before any build; `GEMINI_API_KEY` added to Vercel by the CEO; spend up to $1.
- **Decided (Claude):** the pilot is kept apart from Runs (its own table `fo_pilot_captures`, a panel behind `?pilot=gemini`), so nothing scored changes. The API layer is kept only if the pilot shows the app and the API naming and citing alike; otherwise recommendations work from the app's answers and cited pages alone.
- **Found:** the engine captures the ChatGPT app through DataForSEO, not the OpenAI API. DataForSEO captures the app for ChatGPT and Gemini only (Claude and Perplexity: model API only). Its Gemini capture documents no search queries, retrieved pages or brand tags.
- **Alternatives set aside:** Gemini API alone (not what a user sees); Claude API (no app capture exists; richer data, later).

## 2026-12-26 · Fan-Out: a scale of Scenarios, and new Scenarios written for a spot on it (CEO)
- **Asked (CEO):** Rupert's F003 (Decision, fixed fee) is named in 9 of 10 answers and F001 (Discovery) in none; neither leaves much to work on. Place the Scenarios from low to high, pick a spot in broad strokes, and have the AI write the description and the Intent for it; the rest flows as today.
- **Found:** F002 and F003 are both Decision and sit 85 points apart (5 and 82 of 90, Runs of 2026-12-26). The Intent is one lever; how much of the need the Situation spells out (kind of help, fee model) is the other.
- **Decided (Claude):** the scale is placed by measured % Named of the latest finished Run, not by Intent. A new Scenario is written from its two measured neighbors by moving one lever at a time, so a result between them can be read. The spot is kept with the Scenario as an aim and shown against where the Run lands; nothing predicts a percentage.
- **Decided (Claude):** written from the neighbor Situations only, no company material (the rule of personas and prompts). Only between two measured Scenarios at least 10 points apart; nothing beyond the lowest or the highest.
- **Decided (Claude):** no migration: the aim lives in `fo_situations.details.scale`.
- **Alternatives set aside:** an axis of Intent × specificity typed by hand (the levers differ by company; the AI reads them off the two neighbors); placing by the snapshot in `fo_prompt_results.stats` (stale when the brand list changes).
- **Ideas offered, awaiting the CEO:** write a whole ladder of 3 to 4 Scenarios between two at once; Baseline → latest arrows on the scale; mark F002 (its Situation says "where to start" under a Decision Intent) so it stops anchoring new ones.

## 2026-12-26 · Fan-Out: Keywords to promote, across all Scenarios (CEO)
- **Asked (CEO):** a summary of the keywords from all Scenarios, ranked by impact potential, with volume and difficulty, sitting on top of the Scenarios.
- **Decided (Claude):** impact is a score out of 100 shown with its parts: gap 50, Scenarios 10, Google volume 25, ease 15. The gap in ChatGPT's searches leads because that is what the engine measures; Google's figures refine it. The weights are a judgment, in one constant (`IMPACT_PARTS`).
- **Decided (Claude):** Google figures are kept per company and keyword (`fo_keyword_figures`, migration 112, additive, applied) so a keyword is paid for once; a lookup is refused when the table is missing. The cost goes on the newest Run of the list, because the monthly cap reads paid lookups from Runs.
- **Idea offered, awaiting the CEO:** "where you rank today" from the Search Console data TNV already syncs.
- **Slip caught in review:** the refactor of `searches` cut the scale's handler functions merged an hour earlier (#174); restored before merge, with a test that names them.

## 2026-12-26 · Rupert: F001 and F002 removed, F004 is the left end of the scale (CEO)
- **Decided (CEO):** delete F001 and F002; F003 is the right end; build a new Scenario for the left end and work inward from there. Claude had recommended keeping F001 as the left end (same founder, Discovery, 0 of 90); the CEO chose a fresh one.
- **Decided (CEO):** "Keywords to promote" sits in a panel collapsed by default.
- **Decided (Claude):** F004 = F003's Situation word for word without its last sentence (professional support, fixed fee), Intent Discovery. The two ends then differ by exactly two levers (the Intent; the stated need), which is what the in-between Scenarios move.
- **Decided (Claude):** rows backed up before the delete; the actions that came only from F001 and F002 stay on the board (the CEO did not say; the less destructive choice).

## 2026-12-26 · Fan-Out: Gemini in Runs, with likely searches (CEO: "go")
- **Decided (CEO):** add the Gemini app to Runs; after it, a Gemini API call on the app's model for the searches, then a Google check of each. Proposed by the CEO as "an API call after the chat is done, to get at the black boxes".
- **Evidence (pilot 2, Rupert F003):** on `gemini-3.5-flash-lite` the API searched in 18 of 18 answers untold; 37 of 46 of its searches return a page the app cited in Google's first 20. Its answer still differs from the app's (Rupert named 12 of 18 against 9), so only its searches are used, shown as "likely", never as what the app ran.
- **Decided (Claude):** Gemini's rows live in their own tables, not in an `engine` column on `fo_runs` (said earlier). Why: a dozen readers of `fo_runs` (score, labels, diagnosis, keywords, scale, the page itself) would each need a filter, and one missed filter would blend Gemini into ChatGPT's numbers. Rejected: the column. Cost of the choice: Gemini is not in the diagnosis or the actions yet.
- **Decided (Claude):** the search instruction of pilot 2 is dropped (the model searches by itself); thought summaries are dropped (the app's model returns none).
- **Decided (Claude):** Google's redirect links fixed first (#181), since the likely-searches layer and every existing rank check read Google's results.
- **Not raised:** Rupert's monthly cap stays $25 (spent this month: about $2). A Gemini Run adds about $0.60.

## 2026-12-26 · Fan-Out: Gemini through the whole engine (plan with the CEO)
- **Decided (CEO):** every Run asks Gemini automatically (about $1 a Run in all). No Gemini baselines backfilled for F001 and F002. Two numbers, one per engine: no combined "AI visibility" score.
- **Decided (Claude):** the engines merge only in the action list (tagged by engine, actions that help both first; a page that wins in either engine is add-only). Gemini's ladder is shorter than ChatGPT's: its app shows no retrieved pages.
- **Open with the CEO:** how to order actions when one helps only ChatGPT and another only Gemini. Default until answered: equal weight, the engine with the bigger gap first.
- **Corrected:** the pilot's "in Gemini, cited means named" does not hold at 90 answers: cited in 53, named in 44 (Quality persona: cited 10, named 5).

## 2026-12-26 · Fan-Out: engine priority (CEO)
- **Decided (CEO):** ChatGPT and Gemini weigh the same. Between an action that helps only one and an action that helps only the other, the engine with the bigger gap goes first; an action that helps both goes before either.


## 2026-12-26 · Fan-Out: "Protected page" label (CEO)
- **Asked (CEO):** pages that bring the traffic are "Protected"; an action that would modify one must say so; the list refreshes by itself.
- **Decided (CEO):** no new mechanism. The low-risk rule of 2026-12-17 is the definition (winning page, or Google clicks / impressions over `lowrisk_clicks` / `lowrisk_impressions` in 90 days, read again on every "Work out the actions"). Only a label was added: "Protected page" on the action card and the board card where `spec.risk.verdict` is `high`.
- **Declined for now (CEO):** applying the rule to the article-update rewrite tool, which can still rewrite a protected article.
- **Rejected:** a fixed top-10 list (needs upkeep; the threshold already covers 8 of Rupert's top 10 by Google clicks).

## 2026-12-26 · Fan-Out: the engines' actions are not merged (CEO)
- **Decided (CEO):** actions for Gemini and actions for ChatGPT stay apart; no single list. What is needed is a guardrail so the two do not cannibalize each other. This replaces "one action list, tagged by engine" (Claude's plan of the same day).
- **Built:** a page cited where either engine recommends the company is never rewritten for the other: add only. The CEO also asked for each Gemini result to be laid out under titles (Result, Evidence, Recommendation).
- **Left open:** Gemini's recommendations have no done/dismissed state and are not sent to the article tools.

## 2026-12-27 · Analytics: one layout for all five views (CEO)
- **Decided (CEO):** standardize every Analytics view, remove redundancy and explanations, default every range to 7 days. Approved from mockups, with: Outreach range 7 / 28 / 90 / All (no "Today"); Events stays weekly with no range; Instantly's "Meetings booked" dropped as a tile where Cal.com's Calls booked shows the same thing.
- **Claude's calls:** Setup and Outreach's Controls open from the header; Sending inboxes and Do Not Contact live in Controls; the Outreach chart's line is replies per day, not the cumulative reply rate (it needed a caption to read); Reply rate tile shows no change (the server compares reply counts, not rates); Traffic's last tile is "Other sources" so the tiles add up to Visits; the app's own styling, not the Night Ventures Design Language (a deck system).
- **Rejected:** folding Events into the other views as chart annotations (CEO asked for a dashboard per category); a 7-day range on Events (one point per chart).
- **Cut from the page, still returned by the server:** Test cycles, `ai.mentions`, most-read crawler paths, opportunity "reason" text.

## 2026-12-27 · Analytics tiles: how-it-is-calculated tooltips, clickable Search tiles (CEO)
- **Decided (CEO):** a tooltip beside each KPI saying how it is calculated; in Search, clicking a tile shows it over time in the chart below.
- **Claude's calls:** the chart shows the selected tile alone, so the Google + Bing chart and its Clicks / Impressions toggle are gone (Bing clicks has its own tile); position is drawn with 1 on top.
- **Later the same day (CEO):** AI and Traffic tiles pick the chart too, as smooth lines. "Live reads" is "Live AI reads"; "Crawler hits" became "AI indexing + training" and no longer counts live reads; "AI Overviews citing you" is "Google AI Overview", weekly.
- **Ideas declined (CEO, 2026-12-27):** an AI wins feed; read-to-visit rate per page; Fan-Out results on the AI page; crawl coverage against the sitemap. Also still open, not raised with the CEO as a choice: dropping the unused cumulative reply-rate fetch in Outreach.

## 2026-12-28 · Google AI Mode pilot; Google's redirect links followed (CEO)
- **Decided (CEO):** run a Google AI Mode pilot on Rupert F003, after DataForSEO's update of 2026-12-24 (AI Mode returns the destination of Google's redirect links).
- **Claude's calls:** the pilot reuses the Gemini pilot's table, actions and panel (pilot `aimode-1`, `?pilot=aimode`) and is kept apart from Runs; the prompt is sent as the search, unchanged. `resolve_goto_urls: true` on every Google request; the breadcrumb reading stays as the fallback, since a live request does not always follow the redirect. A result still behind the redirect is left out of external-link suggestions.
- **Rejected for now:** rank checks through DataForSEO's Standard queue (every link resolved, but post-then-poll in a flow that is live today): first see how often live requests come back resolved. DataForSEO's 30-day re-fetch of earlier tasks: our requests are live, there is no task to fetch again.

## 2026-12-28 · Fan-Out: a mini run (CEO)
- **Decided (CEO):** an option inside a Scenario to run a mini run: every prompt once, documented as a mini run.
- **Decided (Claude):** a mini run is shown and drives nothing. With one answer a prompt (three a persona) every result would count as one to act on, so it is never the Baseline, is not read or diagnosed, and the scale, keywords, actions, guardrail, comparisons and reminder keep reading the latest full Run. Rejected: treating it as an ordinary Run with 1 run per prompt (already possible by hand; it replaces the Scenario's measurement with 18 answers).
- **Decided (Claude):** on Gemini a mini run stops at the answers. The likely searches and their Google checks would cost three times the mini run itself and explain a diagnosis it does not get.

## 2026-12-28 · Mini runs on the % Named chart (CEO)
- **Asked (CEO):** show mini runs in the chart too.
- **Claude's call:** a dashed, hollow bar in its place in time, with a legend line. The headline, the Baseline and the change from the Baseline stay of full Runs: with 18 answers the margin is about twice a full Run's. This narrows the rule of the same day ("a mini run is shown and drives nothing"): it is now shown on the chart, and still drives nothing.

## 2026-12-28 · Google AI Mode as a third engine; an engine switch on the % Named chart (CEO)
- **Decided (CEO):** after the pilot (Rupert named in 6 of 18, against ChatGPT 16 and Gemini 8 on the same prompts), every Run asks Google AI Mode too. The chart can be switched between all (average), ChatGPT, Gemini and AI Mode.
- **Changes an earlier decision:** on 2026-12-26 the engines were "never blended: two numbers, no combined score". The average now exists, on the chart only. Results, actions, the scale and the keywords stay one engine at a time.
- **Claude's calls:** AI Mode is answers only (its capture has no searches): no likely searches, diagnosis or actions yet. ChatGPT stays the chart's default view, since the rest of the page works from it. The average weighs every engine the same (as decided 2026-12-26 for actions), is of the engines each Run asked, and is compared only between Runs of the same engines: an old Run that asked ChatGPT alone is not a "drop" against a Run of three engines. No backfill of earlier Runs: one can be asked from its card.
- **Rejected:** a weighted average (by usage of each engine): there is no usage data to weigh by.

## 2026-12-28 · % Named chart: a number on every bar, a colour a kind of Run (CEO)
- **Asked (CEO):** the % on top of every bar by default; different colours by kind of Run; a better name for a "full" Run.
- **Claude's calls:** Baseline slate, standard run emerald, mini run amber and dashed, with a legend. "Standard run" is the name, in the chart's legend and notes only: the Runs themselves stay "Run N".

## 2026-12-28 · A Run picks its engines, full or mini (CEO)
- **Asked (CEO):** run all engines, one alone, or a combination, by checkbox; and mini or full.
- **Claude's calls:** a Run without ChatGPT is shown and drives nothing, like a mini run: never the Baseline, not read, no actions, not on the scale. Reason: all of those are worked out from ChatGPT's answers (searches, retrieved pages), which the other engines do not give. It is on the chart and in its engines' cards. One rule in code, `drives(run)`, replaces every "not a mini run" test.
- **Rejected:** letting a Gemini-only or AI-Mode-only Run be the Scenario's Baseline: the Baseline is what the reading and the actions compare against.


## 2026-12-30 · Engines filled in on Rupert's earlier Runs; Google checks ask again without following links (CEO)
- **Asked (CEO):** why the % Named chart shows only the latest mini run in some views; then: fill Gemini and Google AI Mode on all earlier Runs; then: find why Gemini's Google checks fail, and fix it.
- **Found:** nothing missing: a Run has a bar in an engine's view only if it asked that engine. Filled from the step 5 cards (1,098 answers, $4.39). Those answers are of 2026-12-30, not of each Run's date: in the Gemini and AI Mode views the earlier bars are not history.
- **Found:** every Google check since #197 failed (84 of 84), with `resolve_goto_urls` on a 60 s live request.
- **Claude's calls:** keep asking for followed links first (the page is worth having), and ask once more without on a timeout or a search-engine error; an unresolved reply is read by site. Fan-Out's three requests only: the other places that send the parameter are noted in STATUS, not touched.
- **After the first live pass (same day, #206):** the plain request is tried up to 3 times: about half of them still failed with DataForSEO's own error, and a second ask usually went through.
- **Rejected:** dropping `resolve_goto_urls` from Fan-Out (loses the page whenever following works); the Standard queue (post-then-poll, a larger change, still open).
- **Labels (same day, CEO: "need these mentions"):** 39 mentions of F003 Run 4 never got a label. Cause found in the data: Markdown backslashes in ChatGPT's captured answers, copied into the labeling reply, made it invalid JSON and the batch was dropped silently. Fixed on three sides (what the AI is shown, how the reply is read, how a quote is compared). **Not done:** redoing labels saved before, where a Recommended may have been stored as Listed for the same reason: that is a rewrite of stored data and a paid pass, for the CEO to ask for.
- **Other Google requests and the daily sync (same day, CEO: "do 1 and 2"):** found that the analytics sync had not run for any company since 12-28, for the same cause. Fallback applied to the four other senders; AI check bounded in time and moved to the end of the cron. Reviewed by a second agent; its findings on the AI check's time budget and on "rank unknown" read as "not ranking" were fixed in the same PR.
- **Gemini's likely searches (CEO: "2"):** a prompt the API answers without searching is asked again told to search. **Rejected:** always telling it to search (the unprompted search is the closer guess at what the app does, where there is one).

## 2026-12-30 · Analytics refreshes on demand; no nightly sync (CEO)
- **Asked (CEO):** one Refresh button that says the data is out of date and refreshes every analytics view; nothing automatic.
- **CEO's call:** the paid AI check is asked each time after a Refresh, never run unasked.
- **Claude's calls:** out of date = pulled more than 20 hours ago. The cron entry is removed, its code left in place. Fan-Out pulls the free data itself before the low-risk rule reads it. Crawler hits, the replies summary email and publishing stay automatic: they are not "analytics data to look at".
- **Rejected:** keeping the cron as a fallback (it is the part that broke, silently, for two days); refreshing on page open (a pull on every visit, and a wait nobody asked for).
