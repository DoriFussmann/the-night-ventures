import test from 'node:test'
import assert from 'node:assert/strict'
import { scoreRuns } from '../lib/fan-out/score.js'
import { applyGates, promptResults, rollup, searchRecord } from '../lib/fan-out/results.js'
import { buildReport, reportFileName } from '../lib/fan-out/report.js'

const OWN = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
const RIVAL = { id: 'riv', name: 'RivalCo', name_patterns: [], domains: ['rivalco.com'], is_own: false }
const brands = [OWN, RIVAL]
const prompts = [
  { id: 'p1', form: 'bare', angle_no: 1, angle: 'finishing fast', sort: 0, prompt: 'Who can run investor outreach for me?' },
  { id: 'p2', form: 'context', angle_no: 1, angle: 'finishing fast', sort: 0, prompt: 'I am a founder | two months in. Who can run investor outreach for me?' },
  { id: 'p3', form: 'bare', angle_no: 2, angle: 'cost', sort: 1, prompt: 'What does a raise cost?' },
]
let n = 0
const cap = (promptId, form, answer, cited = [], found = []) => ({ id: `r${(n += 1)}`, status: 'ok', prompt_id: promptId, prompt_form: form, fan_out: ['investor outreach agency | pricing'], answer, cited, search_results: found, brand_entities: [], mention_labels: answer.includes('Rupert') ? { own: { label: 'recommended', quote: 'Rupert is the **pick**' } } : {}, searched: true, model: 'gpt-6' })
const RIVAL_PAGE = { url: 'https://rivalco.com/outreach', domain: 'rivalco.com', title: 'Outreach' }
const HOME = { url: 'https://heyrupert.com/', domain: 'heyrupert.com', title: 'Rupert' }
const ARTICLE = { url: 'https://heyrupert.com/articles/a/', domain: 'heyrupert.com', title: 'An article' }
const make = (bare) => {
  const caps = [
    ...bare.map((a) => cap('p1', 'bare', a, a.includes('Rupert') ? [HOME, RIVAL_PAGE] : [RIVAL_PAGE], [ARTICLE])),
    ...Array.from({ length: 4 }, () => cap('p2', 'context', 'Rupert is the **pick**. RivalCo is an option.', [HOME])),
    ...Array.from({ length: 4 }, () => cap('p3', 'bare', 'It depends on the size of the round.')),
  ]
  const results = promptResults(prompts, caps, brands)
  return { score: scoreRuns(caps, brands), prompts: results, rollup: rollup(results) }
}
const situation = { id: 's1', code: 'F001', title: '1 | Founder Ready to Raise | Stage: Exploring | Direction: Recommend', who: 'A founder', trigger_event: 'No replies', goal: 'Raise a round', stage: 'exploring', direction: 'recommend', comments: '', baseline_run_id: 'run1', persona: { knowledge_level: 'novice', what_matters: ['finishing fast', 'cost', 'fit'], vocabulary: ['investors'] }, persona_confirmed_at: '2026-11-27T10:00:00Z', prompts_confirmed_at: '2026-11-27T10:05:00Z' }
const base = make(['RivalCo.', 'RivalCo.', 'RivalCo.', 'RivalCo and Rupert.'])
const run1 = { id: 'run1', seq: 1, status: 'done', legacy: false, started_at: '2026-11-27T12:00:00Z', takeaway: 'Rupert is named in 5 of 12 answers.', ...base }
const scenarioRuns = [{ id: 'run1', seq: 1, runs_per_prompt: 4, prompt_ids: ['p1', 'p2', 'p3'], cost: 0.048, est_cost: 0.048 }, { id: 'run2', seq: 2, runs_per_prompt: 4, prompt_ids: ['p1', 'p2', 'p3'], cost: 0.048, est_cost: 0.048 }]
const results = [
  { id: 'res1', scenario_run_id: 'run1', prompt_id: 'p1', verdict: 'behind', v: 3, how: [{ name: 'RivalCo', how: 'own_page', pages: [{ ...RIVAL_PAGE, runs: 4 }] }], pages: [{ ...RIVAL_PAGE, ok: true }, { ...ARTICLE, ok: false, error: 'the site answered 403' }], analysis: { rivals: [{ name: 'RivalCo', why: 'Its page offers the service in the first line.' }], need: ['A page that offers outreach as a service', 'Fees, stated plainly', 'Who it is for'], fromWins: [] } },
  { id: 'res2', scenario_run_id: 'run1', prompt_id: 'p2', verdict: 'first', v: 3, how: [], pages: [{ ...HOME, ok: true }], analysis: { fit: 'The home page says what the prompt asks for.', lessons: [{ lesson: 'States the service in the first line.', evidence: 'Home page.' }] } },
]
const evidence = { result_id: 'res1', situation_id: 's1', prompt_id: 'p1', code: 'F001', prompt: 'Bare ask 1', named: '1 of 4', at: '2026-11-27T13:00:00Z' }
const actions = [
  { id: 'a1', type: 'commercial_page', title: 'A page for investor outreach', what: 'Add a page that presents the company as an outreach service.', why: 'Your article was found and not used in 3 of 3.', status: 'done', done_at: '2026-12-05T00:00:00Z', searches: [], cover: [], angle: '', page: '', evidence: [evidence] },
  { id: 'a2', type: 'article', title: 'What an outreach agency costs', what: 'Write an article on pricing.', why: 'Nothing of yours answers the pricing search.', status: 'open', searches: ['investor outreach agency | pricing'], cover: ['What agencies charge', 'What is included', 'How to compare'], angle: 'A flat-fee option among them.', page: '', evidence: [evidence] },
  { id: 'a3', type: 'faq', title: 'From another Scenario', what: 'x', why: 'y', status: 'open', evidence: [{ ...evidence, situation_id: 'other', result_id: 'zz' }] },
  { id: 'a4', type: 'faq', title: 'A dismissed one', what: 'x', why: 'y', status: 'dismissed', evidence: [evidence] },
]

test('the report covers steps 1 to 6 with the numbers the page shows', () => {
  const md = buildReport({ company: 'Rupert', situation, prompts, run: run1, allRuns: [run1], scenarioRuns, results, actions, generatedAt: '2026-11-28T00:00:00Z' })
  for (const h of ['## 1. Situation', '## 2. Persona', '## 3. Prompts', '## 4. Run', '## 5. Results', '### Results by prompt', '## 6. Actions']) assert.ok(md.includes(h), h)
  assert.ok(md.includes('**Rupert** · Scenario F001 · Baseline of 2026-11-27 · 12 runs on ChatGPT (gpt-6)'))
  assert.ok(md.includes('### Bare ask') && md.includes('### With context') && md.includes('I am a founder \\| two months in') === false) // the prompt is quoted as written
  assert.ok(md.includes('3 prompts. You are the brand named most on 1; others are clearly named more on 1; 0 are close calls; ChatGPT recommends no companies on 1.'))
  // Others are named more: who, how, the funnel, the estimate and the actions.
  assert.ok(md.includes('#### Bare ask 1: Others are named more') && md.includes('- **Named most:** 1. RivalCo (4 of 4), 2. Rupert (you) (1 of 4)'))
  assert.ok(md.includes('  - **RivalCo:** 4 of 4 answers. Its own page is cited. https://rivalco.com/outreach Why (AI estimate): Its page offers the service in the first line.'))
  assert.ok(md.includes('  - A page of the company was retrieved, not a source: 3 of 3 (most often https://heyrupert.com/articles/a/)'))
  assert.ok(md.includes('- **What you need to have (AI estimate):**\n  - A page that offers outreach as a service') && md.includes('- **From what already works:** no lesson from the prompts you win fits this one.'))
  assert.ok(md.includes('  - New commercial page: A page for investor outreach (done)') && md.includes('- **Pages that could not be read:** https://heyrupert.com/articles/a/ (the site answered 403)'))
  // Named most: what works. No companies: nothing to do.
  assert.ok(md.includes('#### With context 1: You are named most') && md.includes('- **What works (AI estimate):** The home page says what the prompt asks for.\n  - States the service in the first line. Home page.'))
  assert.ok(md.includes('#### Bare ask 2: No companies recommended') && md.includes('ChatGPT named a company in 0 of 4 answers'))
  // The actions of this Scenario, in two lists; another Scenario's and dismissed ones are left out.
  assert.ok(md.includes('### Articles to write\n\n**What an outreach agency costs**') && md.includes('- **Searches it answers:**\n  - `investor outreach agency | pricing`') && md.includes('- **Where you fit (AI estimate):** A flat-fee option among them.'))
  assert.ok(md.includes('### Changes to make by hand\n\n**A page for investor outreach** · New commercial page · done 2026-12-05') && md.includes('- **From:** F001 · Bare ask 1 (named in 1 of 4)'))
  assert.ok(!md.includes('From another Scenario') && !md.includes('A dismissed one'))
  assert.equal(reportFileName(situation, run1, 'run1'), 'fan-out-F001-baseline-2026-11-27.md')
})

test('a later Run adds the comparison with the Baseline, prompt by prompt', () => {
  const run2 = { id: 'run2', seq: 2, status: 'done', legacy: false, started_at: '2026-12-27T12:00:00Z', takeaway: '', ...make(['Rupert.', 'Rupert.', 'Rupert and RivalCo.', 'Rupert.']) }
  const md = buildReport({ company: 'Rupert', situation, prompts, run: run2, allRuns: [run1, run2], scenarioRuns, results, actions })
  assert.ok(md.includes('### Did it move? Run 2 versus the Baseline of 2026-11-27'))
  assert.ok(md.includes('| Bare ask 1 | 1 of 4 | 4 of 4 | Real move | A page for investor outreach |'), md.split('### Did it move?')[1])
  assert.ok(md.includes('Prompts where you are now named most: Bare ask 1'))
  // The pages of this Run were not read: the report says so instead of showing the earlier Run's estimate.
  assert.ok(md.includes('- *The pages were not read.*'))
})

test('the report of a new-format Scenario shows the Situation and Intent, the six personas, the prompts by persona, and results by persona', () => {
  const keys = ['new', 'knows', 'veteran', 'speed', 'cost', 'quality']
  const styles = ['polished', 'everyday', 'rough']
  const ps = keys.flatMap((persona, pi) => styles.map((style, si) => ({ id: `${persona}-${style}`, form: 'medium', persona, style, origin: 'ai', sort: pi * 3 + si, prompt: `${persona} ${style}: who runs investor outreach?` })))
  const caps = ps.flatMap((p) => Array.from({ length: 5 }, (_, i) => cap(p.id, 'medium', p.persona === 'cost' ? 'RivalCo.' : i < 3 ? 'Rupert is the **pick**.' : 'RivalCo.', [RIVAL_PAGE])))
  const rs = promptResults(ps, caps, brands)
  const run = { id: 'run9', seq: 1, status: 'done', legacy: false, started_at: '2026-11-29T12:00:00Z', takeaway: '', score: scoreRuns(caps, brands), prompts: rs, rollup: rollup(rs), searchRecord: searchRecord(caps, brands) }
  const fresh = {
    id: 's9', code: 'F009', title: '9 | Founder Stuck After Outreach | Intent: Comparison', description: 'A founder emailed investors for three weeks and got no reply.', intent: 'comparison', comments: '',
    personas: keys.map((key) => ({ key, text: `The ${key} founder.` })), persona_confirmed_at: '2026-11-29T10:00:00Z', prompts_confirmed_at: '2026-11-29T10:05:00Z', baseline_run_id: 'run9',
  }
  const md = buildReport({ company: 'Rupert', situation: fresh, prompts: ps, run, allRuns: [run], scenarioRuns: [{ id: 'run9', seq: 1, runs_per_prompt: 5, prompt_ids: ps.map((p) => p.id), cost: 0.36, est_cost: 0.36 }], results: [], actions: [] })
  assert.ok(md.includes('| Situation | A founder emailed investors for three weeks and got no reply. |') && md.includes('| Intent | Comparison: "Who are the providers? Which ones should I look at?" |'))
  assert.ok(md.includes('## 2. Personas') && md.includes('### By experience') && md.includes('### By priority') && md.includes('- **Cost** (Watches the budget. Wants to know what it costs before anything else.) The cost founder.'))
  assert.ok(md.includes('18 prompts, frozen 2026-11-29') && md.includes('### New to this\n\n**Polished**\n\n> new polished: who runs investor outreach?'))
  // Personas are read by their ladder: no sentence by kind of result, no close calls, no outcomes.
  assert.ok(md.includes('### Results by persona') && md.includes('6 personas. Each answer sits on one rung of the ladder') && !md.includes('close call') && !md.includes('clearly named more') && !md.includes('By outcome'))
  // Each persona: headed by its ladder, with its summary table, the ladder with the active rungs, and "not diagnosed yet".
  assert.ok(md.includes('#### New to this · By experience: Not retrieved 6 · #1 9'))
  assert.ok(md.includes('| Persona | Mentioned | Recommended | Listed | Qualified | First named | Retrieved | Cited | Top rival |') && md.includes('| New to this (By experience) | 9 of 15 (60%) | – | – | – | 9 | 0 of 15, 0 pages | 0 of 15, 0 pages | RivalCo (6) |'))
  assert.ok(md.includes('Not retrieved 6 (active) · Recommended, #1 9 (active)'))
  assert.ok(md.includes('#### Cost · By priority: Not retrieved 15') && md.includes('> **Rough:** cost rough: who runs investor outreach?') && md.includes('- **You were named, by wording:** Polished 0 of 5 · Everyday 0 of 5 · Rough 0 of 5'))
  assert.ok(md.includes('- **Should Rupert have been named here?** Not answered, so it counts as yes.'))
  assert.ok(md.includes('- *Not diagnosed yet.*'))
  assert.ok(md.includes('| Search | Kind | Answers | Page retrieved | Page cited | You named |') && md.includes('| `investor outreach agency \\| pricing` | Asks for options | 15 | 0 of 15 | 0 of 15 | 0 of 15 |'))
  assert.ok(md.includes('### What ChatGPT searched') && md.includes('| Asks for options | It is looking for candidates. | 90 of 90 | 0 of 90 |') && md.includes('Counted over the answers in which the search ran: a returned page is not tied to the one search that returned it.'))
  const gated = buildReport({ company: 'Rupert', situation: fresh, prompts: ps, run: applyGates(run, [{ persona: 'cost', verdict: 'not_ours', reason: 'We do not run outreach.', decided_at: '2026-11-30T09:00:00Z' }]), allRuns: [run], scenarioRuns: [], results: [], actions: [] })
  assert.ok(gated.includes('- **Should Rupert have been named here?** No, this is not something Rupert offers (decided 2026-11-30). Reason: We do not run outreach.'))
  // A saved diagnosis: the reasons of each active rung, and the recommendations made from them.
  const cost = rs.find((r) => r.persona === 'cost')
  const saved = { id: 'res-cost', prompt_id: cost.promptId, scenario_run_id: 'run9', v: 6, analysis: { kind: 'diagnosis', v: 6, ladder: cost.ladder.counts, active: ['not_retrieved'], gate: '', summary: null, rungs: { not_retrieved: { answers: 15, active: true, facts: { searches: [{ query: 'investor outreach agency | pricing', wordings: [], kind: 'options', answers: 15 }] }, reasons: [{ key: 'A', label: 'Nothing on it', by: 'app', verdict: 'yes', why: '1 of 1 search has no page of Rupert on the subject.', items: [] }, { key: 'B', label: 'Not enough', by: 'ai', verdict: 'unclear', why: 'Not read.', items: [] }] } } } }
  const action = { id: 'a1', key: 'new_article:theme:agency investor outreach pricing', type: 'new_article', status: 'open', title: 'What an outreach agency costs', what: 'Write it.', why: 'x', spec: { rung: 'not_retrieved', reason: 'A' }, evidence: [{ result_id: 'res-cost', situation_id: 's9', code: 'F009', prompt: 'Cost', rung: 'not_retrieved', reason: 'A', line: 'Not retrieved in 15 of 15 answers.' }] }
  const diag = buildReport({ company: 'Rupert', situation: fresh, prompts: ps, run, allRuns: [run], scenarioRuns: [], results: [saved], actions: [action] })
  assert.ok(diag.includes('##### Not retrieved: 15 of 15 answers') && diag.includes('| A · Nothing on it | Yes | 1 of 1 search has no page of Rupert on the subject. | the app |') && diag.includes('| B · Not enough | Unclear | Not read. | AI estimate |'))
  assert.ok(diag.includes('Recommendations: What an outreach agency costs (Write a new article; open)'))
  assert.ok(diag.includes('F009 · Cost · Not retrieved · Not retrieved in 15 of 15 answers.'))
  // Every answer is of one prompt type: no split by type.
  assert.ok(!md.includes('By prompt type') && !md.includes('| Medium |'))
  assert.ok(!md.includes('Direction'))
  // An earlier-format Scenario says so, and has no personas.
  const old = buildReport({ company: 'Rupert', situation, prompts, run: run1, allRuns: [run1], scenarioRuns, results, actions })
  assert.ok(old.includes('Written in an earlier format') && old.includes('it has no personas') && old.includes('| Situation | A founder. No replies. Raise a round. |') && old.includes('### Results by prompt'))
})
