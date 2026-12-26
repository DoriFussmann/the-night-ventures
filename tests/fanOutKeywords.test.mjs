// The top keywords of a Run (lib/fan-out/keywords.js), their paid lookup (handler `keywords`) on an in-memory
// database with DataForSEO stubbed, and one action as Markdown (the Copy and Download of a recommendation).
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fakeDb } from './fixtures/fanOutFakeDb.mjs'
import { keywordsMarkdown, keywordsPlain, kwKey, lookupList, readOverview, topKeywords, withFigures } from '../lib/fan-out/keywords.js'
import { keywordFigures } from '../lib/fan-out/handler.js'
import { monthSpend } from '../lib/prompt-tests/handler.js'
import { actionFileName, actionLines, actionMarkdown, actionsSection } from '../lib/fan-out/report.js'

const theme = (query, kind, answers, retrieved, o = {}) => ({ query, wordings: [query], kind, answers, retrieved, cited: 0, named: 0, ...o })
const rec = { n: 90, hasOwn: true, themes: [
  theme('how to find seed investors', 'topic', 40, 40),
  theme('best investor outreach services for founders', 'options', 30, 4, { wordings: ['best investor outreach services for founders', 'Investor  Outreach services startups', 'w3', 'w4'], cited: 1, named: 6 }),
  theme('openvc pricing', 'company', 22, 0),
  theme('openvc alternatives', 'compare', 12, 0, { named: 1 }),
  theme('investor crm for startups', 'options', 12, 0),
  theme('seen once', 'topic', 1, 0),
] }

test('the top keywords: the widest gap first; a company-only search and a search with no gap are left out; weak ones only fill', () => {
  const rows = topKeywords(rec)
  assert.deepEqual(rows.map((r) => [r.rank, r.keyword, r.missed]), [[1, 'best investor outreach services for founders', 26], [2, 'investor crm for startups', 12], [3, 'openvc alternatives', 12], [4, 'seen once', 1]])
  assert.deepEqual([rows[0].kindLabel, rows[0].retrieved, rows[0].cited, rows[0].named, rows[0].wordings.length], ['Asks for options', 4, 1, 6, 4])
  assert.equal(topKeywords(rec, { max: 2 }).length, 2)
  // Without a brand of the company, nothing is known of its pages: ranked by answers, the page columns empty.
  const blind = topKeywords({ ...rec, hasOwn: false })
  assert.deepEqual([blind[0].keyword, blind[0].missed, blind[0].retrieved], ['how to find seed investors', 40, null])
  assert.deepEqual(topKeywords(null), [])
  // Twelve searches with a gap: ten are kept.
  assert.equal(topKeywords({ hasOwn: true, themes: Array.from({ length: 12 }, (_, i) => theme(`search number ${i}`, 'topic', 5 + i, 0)) }).length, 10)
})

test('the lookup: three wordings a keyword, as DataForSEO takes them; its reply read by keyword; the figures of the closest wording that has a volume', () => {
  const rows = topKeywords(rec)
  const words = lookupList([...rows, { wordings: ['a "quoted" search', 'x'.repeat(90), 'one two three four five six seven eight nine ten eleven'] }])
  assert.deepEqual(words, ['best investor outreach services for founders', 'investor outreach services startups', 'w3', 'investor crm for startups', 'openvc alternatives', 'seen once'])
  const items = readOverview([{ items: [
    { keyword: 'Investor outreach services startups', keyword_info: { search_volume: 320, cpc: 6.5, competition_level: 'MEDIUM' }, keyword_properties: { keyword_difficulty: 41 }, search_intent_info: { main_intent: 'commercial' } },
    { keyword: 'best investor outreach services for founders', keyword_info: { search_volume: null } },
    { keyword: 'openvc alternatives', keyword_info: { search_volume: 90, cpc: 'n/a' }, keyword_properties: null },
    { keyword: '' }, null,
  ] }])
  assert.deepEqual(items[kwKey('investor outreach services startups')], { volume: 320, difficulty: 41, cpc: 6.5, competition: 'medium', intent: 'commercial' })
  assert.deepEqual(readOverview(null), {})
  const full = withFigures(rows, items)
  assert.deepEqual([full[0].figures.volume, full[0].figuresOf], [320, 'Investor  Outreach services startups'])
  assert.deepEqual([full[2].figures.volume, full[2].figures.cpc, full[2].figuresOf], [90, null, ''])
  assert.equal(full[1].figures, null)
  // Nothing looked up: the rows are as they were (no `figures` at all).
  assert.equal(withFigures(rows, null)[0].figures, undefined)
})

test('the list as Markdown: with and without figures, every wording, and as plain lines', () => {
  const rows = topKeywords(rec)
  const bare = keywordsMarkdown({ company: 'Rupert', scenario: 'F003', run: 'Run 2', answers: 90, rows, generatedAt: '2026-12-21T00:00:00Z' })
  for (const want of ['# Top 4 keywords for SEO: Rupert', '- **From:** F003 · Run 2 · 90 answers', 'not looked up yet', '| 1 | best investor outreach services for founders | Asks for options | 30 | 26 | 4 of 30 | 1 of 30 | 6 of 30 |', '## Every wording', '- `w4`']) assert.ok(bare.includes(want), want)
  assert.ok(!bare.includes('Volume / month'))
  const full = keywordsMarkdown({ rows: withFigures(rows, { 'openvc alternatives': { volume: 90, difficulty: 12, cpc: 1.2, competition: 'low', intent: 'commercial' } }), figures: { at: '2026-12-21T10:00:00Z' } })
  for (const want of ['looked up 2026-12-21', '| Volume / month | Difficulty (0-100) | CPC | Competition | Intent |', '| 90 | 12 | $1.20 | low | commercial |', '| – | – | – | – | – |']) assert.ok(full.includes(want), want)
  assert.match(keywordsMarkdown({ rows: [] }), /No search with a gap/)
  assert.equal(keywordsPlain(rows).split('\n').length, 4)
})

function seed({ cap = 25, kept = null } = {}) {
  const co = randomUUID(); const runId = randomUUID()
  const own = { id: randomUUID(), company_id: co, name: 'Rupert', name_patterns: ['Rupert'], domains: ['rupert.localhost'], is_own: true, sort: 0 }
  const caps = Array.from({ length: 6 }, (_, i) => ({ id: randomUUID(), company_id: co, scenario_run_id: runId, status: 'ok', answer: 'x', fan_out: ['best investor outreach services for founders', i < 3 ? 'investor crm for startups' : ''].filter(Boolean), searched: true, cited: [], search_results: [], brand_entities: [], mention_labels: {}, ran_at: new Date().toISOString(), cost: 0 }))
  const db = fakeDb({
    fo_scenario_runs: [{ id: runId, company_id: co, situation_id: randomUUID(), seq: 1, status: 'done', summary_usage: {}, checks: kept ? { keywords: kept, serp: { q: 1 } } : { serp: { q: 1 } } }],
    fo_runs: caps, pt_brands: [own], pt_settings: [{ company_id: co, monthly_cap: cap }], pt_runs: [], fo_ignored_brands: [],
  })
  return { db, co, runId }
}
const reply = (cost = 0.0123) => ({ ok: true, cost, result: [{ items: [{ keyword: 'best investor outreach services for founders', keyword_info: { search_volume: 210, cpc: 5 }, keyword_properties: { keyword_difficulty: 33 }, search_intent_info: { main_intent: 'commercial' } }] }] })

test('keywords: one paid lookup for the list, kept on the Run beside the other checks and counted against the cap; asked again, nothing is paid', async () => {
  const s = seed()
  const asked = []
  const lookup = async (task) => { asked.push(task); return reply() }
  const out = await keywordFigures(s.db, s.co, { scenarioRunId: s.runId }, lookup)
  assert.deepEqual([out.existed, out.saved, out.figures.cost, out.figures.asked], [false, true, 0.0123, 2])
  assert.deepEqual(asked[0], { keywords: ['best investor outreach services for founders', 'investor crm for startups'], location_code: 2840, language_code: 'en' })
  assert.equal(out.figures.items['best investor outreach services for founders'].volume, 210)
  const run = s.db.tables.fo_scenario_runs[0]
  assert.deepEqual([run.checks.serp.q, run.checks.keywords.asked, run.summary_usage.serp_cost, run.summary_usage.ai_cost], [1, 2, 0.0123, 0])
  assert.equal(await monthSpend(s.db, s.co), 0.0123)
  const again = await keywordFigures(s.db, s.co, { scenarioRunId: s.runId }, lookup)
  assert.deepEqual([again.existed, asked.length], [true, 1])
  // Asked for again on purpose: a new lookup replaces the kept one whole.
  const fresh = await keywordFigures(s.db, s.co, { scenarioRunId: s.runId, again: true }, async () => ({ ok: true, cost: 0.01, result: [{ items: [] }] }))
  assert.deepEqual([fresh.existed, Object.keys(s.db.tables.fo_scenario_runs[0].checks.keywords.items).length], [false, 0])
})

test('keywords: the monthly cap stops it before anything is paid; a failed lookup says so, keeps nothing and still counts what it cost', async () => {
  const capped = seed({ cap: 0.01 })
  let calls = 0
  const out = await keywordFigures(capped.db, capped.co, { scenarioRunId: capped.runId }, async () => { calls += 1; return reply() })
  assert.deepEqual([out.capReached, calls], [true, 0])
  const s = seed()
  await assert.rejects(keywordFigures(s.db, s.co, { scenarioRunId: s.runId }, async () => ({ ok: false, cost: 0.002, error: 'DataForSEO HTTP 500', result: [] })), (e) => /could not be looked up: DataForSEO HTTP 500/.test(e.message) && e.status === 502)
  assert.deepEqual([s.db.tables.fo_scenario_runs[0].checks.keywords, s.db.tables.fo_scenario_runs[0].summary_usage.serp_cost], [undefined, 0.002])
  await assert.rejects(keywordFigures(s.db, randomUUID(), { scenarioRunId: s.runId }, async () => reply()), /Run not found/)
})

const act = {
  id: 'a1', key: 'upgrade_article:https://x.example/articles/a', type: 'upgrade_article', status: 'open', title: 'Add a comparison table: tools, prices!', what: 'Add a table of tools.', why: 'Retrieved in 9 of 15 answers, cited in 0.',
  evidence: [{ situation_id: 's1', code: 'F003', prompt: 'Cost', rung: 'retrieved', line: 'Retrieved, not cited in 9 of 15 answers.' }],
  spec: { worded_by: 'ai', points: ['A table: tool, price'], target_url: 'https://x.example/articles/a', target_title: 'A', searches: ['q `one`'], rule: ['Retrieved, not cited · less on the subject'], risk: { verdict: 'low', winning: false, clicks: 1, impressions: 20 }, quotes: ['said so'] },
}

test('one action as Markdown: every field the open action shows, the same lines as the report; an earlier action too', () => {
  const md = actionMarkdown(act)
  for (const want of ['# Add a comparison table: tools, prices!', '- **Status:** open', '- **Scenarios:** F003', '- **Kind:** Upgrade an existing article', '- **What to do (AI estimate):** Add a table of tools.', '  - A table: tool, price', '- **The page:** https://x.example/articles/a ("A")', "  - `q 'one'`", '- **Low-risk check:** the page may be added to', '- **Additions:** not written yet', '  - "said so"', 'check them before publishing']) assert.ok(md.includes(want), want)
  // The report lists the same lines under the action's title.
  const section = actionsSection([act], { id: 's1' })
  for (const line of actionLines(act)) assert.ok(section.includes(line), line)
  assert.match(actionMarkdown({ ...act, spec: { ...act.spec, modification: { id: 'm', status: 'sent', published: true, additions: 2, pr_url: 'https://github.com/o/r/pull/7' } } }), /Additions in AEO Generation:\*\* 2 published to the site \(https:\/\/github.com\/o\/r\/pull\/7\)/)
  assert.match(actionMarkdown({ ...act, spec: { ...act.spec, modification: { id: 'm', status: 'sent', additions: 1 } } }), /1 on GitHub, not live yet/)
  assert.match(actionMarkdown({ ...act, type: 'new_article', spec: { brief: { id: 'b', title: 'T' } } }), /Brief in AEO Generation:\*\* T/)
  assert.equal(actionFileName(act), 'fan-out-action-add-a-comparison-table-tools-prices.md')
  assert.equal(actionFileName({}), 'fan-out-action-action.md')
  const old = actionMarkdown({ type: 'article', title: 'Write about X', what: 'Write it.', why: 'Because.', cover: ['One'], searches: ['q'], evidence: [{ code: 'F001', prompt: 'P1', named: '2 of 10' }] })
  for (const want of ['# Write about X', '- **What to do:** Write it.', '  - One', '- **From:** F001 · P1 (named in 2 of 10)']) assert.ok(old.includes(want), want)
})

/* ---------- Keywords to promote: the company's list ---------- */

test('impact: the gap leads, breadth and Google figures add; ease counts only beside a volume', async () => {
  const { companyKeywords, impactOf, lookupMissing, IMPACT_PARTS } = await import('../lib/fan-out/keywords.js')
  assert.equal(Object.values(IMPACT_PARTS).reduce((a, b) => a + b, 0), 100)
  assert.deepEqual(impactOf({ missed: 26, scenarios: ['F001', 'F003'], figures: { volume: 1000, difficulty: 0 } }, { maxMissed: 26, scenarios: 2 }), { score: 100, gap: 50, breadth: 10, volume: 25, ease: 15 })
  assert.deepEqual(impactOf({ missed: 13, scenarios: ['F001'], figures: { volume: null, difficulty: 5 } }, { maxMissed: 26, scenarios: 2 }), { score: 25, gap: 25, breadth: 0, volume: 0, ease: 0 })
  assert.equal(impactOf({ missed: 0 }, {}).score, 0)
  const company = { ...rec, scenarios: ['F001', 'F003'], themes: rec.themes.map((t) => ({ ...t, scenarios: t.query === 'investor crm for startups' ? ['F001', 'F003'] : ['F003'] })) }
  // No figures: by the gap, then the Scenarios. `figures` stays undefined (not looked up).
  const bare = companyKeywords(company)
  assert.deepEqual(bare.map((r) => [r.rank, r.keyword, r.impact.score]), [[1, 'best investor outreach services for founders', 50], [2, 'investor crm for startups', 33], [3, 'openvc alternatives', 23], [4, 'seen once', 2]])
  assert.equal(bare[0].figures, undefined)
  assert.equal(lookupMissing(bare, {}).length, 6)
  // With figures, a keyword with volume and a low difficulty overtakes a wider gap without any.
  const items = { 'investor crm for startups': { volume: 900, difficulty: 20 }, 'openvc alternatives': {} }
  const full = companyKeywords(company, items)
  assert.deepEqual(full.map((r) => r.keyword).slice(0, 2), ['investor crm for startups', 'best investor outreach services for founders'])
  assert.deepEqual(full[0].impact, { score: 70, gap: 23, breadth: 10, volume: 25, ease: 12 })
  assert.equal(lookupMissing(full, items).includes('openvc alternatives'), false)
  const md = keywordsMarkdown({ company: 'Rupert', scenario: '2 Scenarios', answers: 90, rows: full, figures: { at: '2026-12-26T00:00:00Z' } })
  for (const want of ['| # | Keyword | Impact | Kind | Scenarios |', '| 1 | investor crm for startups | 70 | Asks for options | F001, F003 |', '- **Ranking:** Impact, 0 to 100']) assert.ok(md.includes(want), want)
})

test('company keywords: figures of step 5 are reused; a lookup pays only for what is missing, keeps it per keyword and counts it against the cap', async () => {
  const { companyKeywordList } = await import('../lib/fan-out/handler.js')
  const s = seed({ kept: { at: '2026-12-20T00:00:00Z', items: { 'investor crm for startups': { volume: 50, difficulty: 10 } } } })
  const sit = (await s.db.from('fo_scenario_runs').select('situation_id').eq('id', s.runId).maybeSingle()).data.situation_id
  await s.db.from('fo_situations').insert({ id: sit, company_id: s.co, code: 'F001' })
  const first = await companyKeywordList(s.db, s.co, {})
  assert.deepEqual(first.scenarios, ['F001'])
  assert.deepEqual(first.rows.map((r) => [r.keyword, r.figures?.volume ?? null]).sort(), [['best investor outreach services for founders', null], ['investor crm for startups', 50]])
  assert.equal(first.toLookUp, 1)
  assert.equal(first.rows.find((r) => r.keyword.startsWith('best')).figures, undefined) // not looked up, not "nothing found"
  const asked = []
  const out = await companyKeywordList(s.db, s.co, { lookup: true }, async (task) => { asked.push(task.keywords); return reply() })
  assert.deepEqual(asked, [['best investor outreach services for founders']])
  assert.deepEqual([out.paid, out.asked, out.saved, out.toLookUp], [0.0123, 1, true, 0])
  assert.equal(out.rows.find((r) => r.keyword.startsWith('best')).figures.volume, 210)
  assert.equal(await monthSpend(s.db, s.co), 0.0123)
  // Nothing missing now: no call, nothing paid.
  let calls = 0
  const idle = await companyKeywordList(s.db, s.co, { lookup: true }, async () => { calls += 1; return reply() })
  assert.deepEqual([calls, idle.paid], [0, 0])
  // At the cap, nothing is asked.
  const capped = seed({ cap: 0.01 })
  const csit = (await capped.db.from('fo_scenario_runs').select('situation_id').eq('id', capped.runId).maybeSingle()).data.situation_id
  await capped.db.from('fo_situations').insert({ id: csit, company_id: capped.co, code: 'F001' })
  const stop = await companyKeywordList(capped.db, capped.co, { lookup: true }, async () => { calls += 1; return reply() })
  assert.deepEqual([calls, stop.capReached], [0, true])
})

test('the scale and between actions are still in the handler (kept through the keywords refactor)', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../lib/fan-out/handler.js', import.meta.url), 'utf8')
  for (const fn of ['async function scaleOf(', 'async function scale(', 'async function between(', 'async function searches(', 'export async function companyKeywordList(']) assert.ok(src.includes(fn), fn)
})
