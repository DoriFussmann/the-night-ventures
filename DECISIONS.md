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
