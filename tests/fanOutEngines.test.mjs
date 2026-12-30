// Gemini in a Run (lib/fan-out/engines.js): the counts, the likely searches, and the three stages on an
// in-memory database with DataForSEO and the Gemini API stubbed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './fixtures/fanOutFakeDb.mjs'
import { SERP_MAX, countAnswers, engineOf, engineShares, engineStatus, engineStep, engineSummary, engineTrend, likelySearches, readSearches } from '../lib/fan-out/engines.js'
import { share } from '../lib/fan-out/score.js'
import { CHART_VIEWS, sameEngines, viewValue } from '../lib/fan-out/trend.js'

const brands = [
  { name: 'Rupert', is_own: true, domains: ['heyrupert.com'], name_patterns: ['Rupert'], exclude_patterns: [] },
  { name: 'Waveup', is_own: false, domains: ['waveup.com'], name_patterns: ['Waveup'], exclude_patterns: [] },
  { name: 'OpenVC', is_own: false, domains: ['openvc.app'], name_patterns: ['OpenVC'], exclude_patterns: [] },
]
const P = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
const prompts = [{ id: P[0], prompt: 'first', persona: 'cost', sort: 0 }, { id: P[1], prompt: 'second', persona: 'speed', sort: 1 }]
const cite = (url) => ({ url, domain: new URL(url).hostname, title: 'T' })

test('the counts of an engine\'s answers: named, cited, the most-named rival, by persona, and the pages cited most', () => {
  const c = countAnswers([
    { prompt_id: P[0], answer: 'Use **Rupert** or Waveup.', cited: [cite('https://www.heyrupert.com/pricing/#:~:text=x'), cite('https://runwayteam.co/post/top')] },
    { prompt_id: P[0], answer: 'Waveup is the one.', cited: [cite('https://runwayteam.co/post/top#a'), cite('https://runwayteam.co/post/top#b')] },
    { prompt_id: P[1], answer: 'OpenVC, from memory.', cited: [] },
  ], prompts, brands)
  assert.deepEqual([c.answers, c.named, c.cited, c.sources, c.topRival], [3, 1, 1, 2, { name: 'Waveup', named: 2 }])
  assert.deepEqual(c.rivals, [{ name: 'Waveup', named: 2 }, { name: 'OpenVC', named: 1 }])
  assert.deepEqual(c.personas, [{ persona: 'cost', answers: 2, named: 1, cited: 1, sources: 2, topRival: { name: 'Waveup', named: 2 } }, { persona: 'speed', answers: 1, named: 0, cited: 0, sources: 0, topRival: { name: 'OpenVC', named: 1 } }])
  // A page counts once an answer, whatever the text fragment of its link.
  assert.deepEqual(c.pages.map((p) => [p.url, p.answers, p.own]), [['https://runwayteam.co/post/top', 2, false], ['https://www.heyrupert.com/pricing/', 1, true]])
  // A site counts once an answer, whatever its page.
  assert.deepEqual(c.sites, [{ domain: 'runwayteam.co', answers: 2, own: false }, { domain: 'heyrupert.com', answers: 1, own: true }])
  assert.deepEqual(countAnswers([], prompts, []).named, 0)
})

test('the likely searches: distinct, the ones most prompts share first; each read against Google', () => {
  const qs = likelySearches([{ prompt_id: P[0], status: 'ok', queries: ['Fixed fee  advisory', 'only one'] }, { prompt_id: P[1], status: 'ok', queries: ['fixed fee advisory', 'fixed fee advisory'] }, { prompt_id: P[1], status: 'failed', queries: ['never'] }])
  assert.deepEqual(qs.map((q) => [q.key, q.prompts]), [['fixed fee advisory', 2], ['only one', 1]])
  const rows = readSearches(qs, { 'fixed fee advisory': { status: 'ok', results: [{ position: 1, domain: 'runwayteam.co' }, { position: 2, domain: 'blog.waveup.com' }, { position: 3, domain: '' }, { position: 7, domain: 'heyrupert.com' }] }, 'only one': { status: 'failed', results: [] } }, [{ domain: 'runwayteam.co', answers: 2, own: false }, { domain: 'once.example', answers: 1, own: false }, { domain: 'heyrupert.com', answers: 5, own: true }], brands)
  assert.deepEqual(rows[0], { query: 'Fixed fee  advisory', prompts: 2, checked: true, results: 4, ours: 7, top3: ['runwayteam.co', 'blog.waveup.com', '?'], citedSites: ['runwayteam.co'] })
  assert.deepEqual(rows[1], { query: 'only one', prompts: 1, checked: false })
})

const RUN = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', situation_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', status: 'done' }
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

test('a Run on Gemini: the same prompts and run numbers; answers, then likely searches, then Google checks; nothing paid twice', async () => {
  const tables = {
    fo_runs: [0, 1].flatMap((i) => [1, 2].map((n) => ({ scenario_run_id: RUN.id, prompt_id: P[i], run_no: n, status: 'ok', answer: i ? 'Waveup' : 'Rupert and Waveup', cited: [] }))),
    fo_prompts: prompts.map((p) => ({ ...p })),
    pt_brands: brands.map((b) => ({ ...b, company_id: C })),
    fo_engine_runs: [], fo_engine_searches: [], fo_engine_serps: [],
  }
  const db = fakeDb(tables)
  const sent = { app: [], api: [], serp: [] }
  let failFirst = true
  const deps = {
    settings: { location_code: 2840, language_code: 'en' },
    geminiKey: 'k',
    dfsCall: async (path, o) => {
      if (/llm_scraper/.test(path)) {
        sent.app.push(o.task.keyword)
        if (failFirst && o.task.keyword === 'second') { failFirst = false; return { ok: false, cost: 0, error: 'busy', result: [] } }
        return { ok: true, cost: 0.004, result: [{ model: '3.5 Flash-Lite', markdown: 'Try Rupert.', sources: [{ url: 'https://www.heyrupert.com/pricing/', domain: 'www.heyrupert.com', title: 'Pricing' }, { url: 'https://runwayteam.co/post/top', domain: 'runwayteam.co', title: 'Top' }], items: [{ type: 'gemini_text', markdown: 'Try Rupert.' }] }] }
      }
      sent.serp.push(o.task.keyword)
      return { ok: false, cost: 0.006, error: 'Task completed with partial results. Some pages could not be retrieved', result: [{ items: [{ type: 'organic', rank_group: 1, url: 'https://google.com/goto?url=x', domain: 'google.com', breadcrumb: 'https://runwayteam.co › post', title: 'Top' }, { type: 'organic', rank_group: 2, url: 'https://www.heyrupert.com/a/', domain: 'www.heyrupert.com', title: 'A' }] }] }
    },
    fetch: async (url, o) => { const b = JSON.parse(o.body); sent.api.push([b.model, b.input]); return { ok: true, status: 200, json: async () => ({ model: b.model, steps: [{ type: 'google_search_call', arguments: { queries: ['fixed fee advisory', `about ${b.input}`] } }, { type: 'model_output', content: [{ type: 'text', text: 'An answer.' }] }] }) } },
  }
  let s = await engineStatus(db, C, RUN)
  assert.deepEqual([s.started, s.captures.planned, s.captures.left.length, s.searches.ready, s.serps.ready, s.done], [false, 4, 4, false, false, false])
  // Searches and checks asked before the answers are in do nothing.
  assert.deepEqual((await engineStep(db, C, RUN, { searches: [P[0]], serps: ['fixed fee advisory'] }, deps)).did, { captures: 0, searches: 0, serps: 0 })
  let out = await engineStep(db, C, RUN, { captures: [...s.captures.left, s.captures.left[0]] }, deps)
  assert.deepEqual([out.did.captures, sent.app.length, out.status.captures.done, out.status.captures.failed, out.status.searches.ready], [4, 4, 3, 1, true])
  // The failed answer is asked again alone; the three made are not paid again.
  out = await engineStep(db, C, RUN, { captures: [...s.captures.left] }, deps)
  assert.deepEqual([out.did.captures, sent.app.length, out.status.captures.done, out.status.captures.left.length], [1, 5, 4, 0])
  out = await engineStep(db, C, RUN, { searches: out.status.searches.left }, deps)
  assert.deepEqual([out.did.searches, sent.api, out.status.searches.done, out.status.serps.ready, out.status.serps.planned], [2, [['gemini-3.5-flash-lite', 'first'], ['gemini-3.5-flash-lite', 'second']], 2, true, 3])
  out = await engineStep(db, C, RUN, { serps: [...out.status.serps.left, 'never asked', 'Fixed Fee Advisory'] }, deps)
  assert.deepEqual([out.did.serps, sent.serp.length, out.status.serps.left.length, out.status.done, out.status.cost], [3, 3, 0, true, 0.034])
  assert.deepEqual((await engineStep(db, C, RUN, { captures: s.captures.left, searches: P, serps: ['fixed fee advisory'] }, deps)).did, { captures: 0, searches: 0, serps: 0 })

  const sum = await engineSummary(db, C, RUN)
  assert.deepEqual([sum.own, sum.models, sum.counts.answers, sum.counts.named, sum.counts.cited, sum.chatgpt.named, sum.chatgpt.answers, sum.chatgpt.topRival], ['Rupert', ['3.5 Flash-Lite'], 4, 4, 4, 2, 4, { name: 'Waveup', named: 4 }])
  assert.deepEqual(sum.counts.personas.map((p) => [p.persona, p.named, p.answers]), [['cost', 2, 2], ['speed', 2, 2]])
  // A partial Google reply counts; the site behind Google's redirect is read from the breadcrumb.
  assert.deepEqual(sum.searches.rows[0], { query: 'fixed fee advisory', prompts: 2, checked: true, results: 2, ours: 2, top3: ['runwayteam.co', 'heyrupert.com'], citedSites: ['runwayteam.co'] })
  assert.deepEqual([sum.searches.distinct, sum.searches.checked, sum.searches.returning, sum.searches.oursTop10, sum.searches.oursAbsent], [3, 3, 3, 3, 0])
  assert.ok(SERP_MAX >= 20)
})

test('the engine\'s baseline: the earliest Run, from the Scenario\'s baseline on, that has its answers; by Run number, not by when it was asked', async () => {
  const S = RUN.situation_id
  const r1 = { id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1', situation_id: S, seq: 1, started_at: '2026-12-01T00:00:00Z', status: 'done' }
  const r2 = { ...RUN, seq: 2, started_at: '2026-12-10T00:00:00Z' }
  const r3 = { id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3', situation_id: S, seq: 3, started_at: '2026-12-20T00:00:00Z', status: 'done' }
  const row = (run, prompt, answer, at) => ({ scenario_run_id: run.id, situation_id: S, engine: 'gemini', prompt_id: prompt, run_no: 1, status: 'ok', model: 'm', answer, cited: [], ran_at: at })
  const tables = {
    fo_scenario_runs: [r1, r2, r3],
    fo_situations: [{ id: S, baseline_run_id: r1.id }],
    fo_runs: [r1, r2, r3].flatMap((r) => P.map((id) => ({ scenario_run_id: r.id, prompt_id: id, run_no: 1, status: 'ok', answer: '', cited: [] }))),
    fo_prompts: prompts.map((p) => ({ ...p })),
    pt_brands: brands.map((b) => ({ ...b, company_id: C })),
    // Run 3 was asked first, Run 2 later: Run 2 is still the baseline of Run 3, and has none itself.
    fo_engine_runs: [row(r3, P[0], 'Rupert', '2026-12-21T00:00:00Z'), row(r3, P[1], 'Rupert too', '2026-12-21T00:01:00Z'), row(r2, P[0], 'Rupert', '2026-12-25T00:00:00Z'), row(r2, P[1], 'Waveup', '2026-12-25T00:01:00Z')],
    fo_engine_searches: [], fo_engine_serps: [],
  }
  const db = fakeDb(tables)
  const second = await engineSummary(db, C, r2)
  assert.deepEqual([second.isBaseline, second.baseline, second.counts.named], [true, null, 1])
  const third = await engineSummary(db, C, r3)
  assert.deepEqual([third.isBaseline, third.counts.named, third.baseline], [false, 2, { scenarioRunId: r2.id, seq: 2, at: '2026-12-10T00:00:00Z', answers: 2, named: 1, cited: 0 }])
  // The Scenario's baseline moved to Run 3 (its prompts were rewritten): Run 2 no longer counts.
  tables.fo_situations[0].baseline_run_id = r3.id
  assert.deepEqual([(await engineSummary(db, C, r3)).isBaseline, (await engineSummary(db, C, r2)).baseline], [true, null])
})

test('the ladder of the engine: one rung an answer, by what is named, cited and labeled', async () => {
  const { engineRung, engineLadder, ENGINE_RUNG_KEYS } = await import('../lib/fan-out/engines.js')
  const bs = brands.map((b, i) => ({ ...b, id: `b${i}` }))
  const own = (label) => ({ b0: { label, quote: 'q' } })
  const mine = [cite('https://www.heyrupert.com/pricing/')]
  const theirs = [cite('https://runwayteam.co/post/top')]
  const cases = [
    [{ answer: 'From memory: OpenVC.', cited: [] }, 'memory'],
    [{ answer: 'Use Waveup.', cited: theirs }, 'not_cited'],
    [{ answer: 'Use Waveup.', cited: [...theirs, ...mine] }, 'cited'],
    [{ answer: 'Rupert, though it is new.', cited: mine, mention_labels: own('qualified') }, 'qualified'],
    [{ answer: 'Options: Waveup, Rupert.', cited: [], mention_labels: own('listed') }, 'listed'],
    [{ answer: 'Waveup is fine, but go with Rupert.', cited: [], mention_labels: own('recommended') }, 'recommended'],
    [{ answer: 'Go with Rupert. Waveup is another.', cited: [], mention_labels: own('recommended') }, 'top'],
    [{ answer: 'Rupert.', cited: [] }, 'unlabeled'],
  ]
  for (const [row, rung] of cases) assert.equal(engineRung(row, bs), rung, rung)
  assert.equal(engineRung(cases[0][0], bs.filter((b) => !b.is_own)), '')
  const l = engineLadder(cases.map(([row], i) => ({ ...row, prompt_id: P[i % 2] })), prompts, bs)
  assert.deepEqual([l.n, l.first, ENGINE_RUNG_KEYS.map((k) => l.counts[k])], [8, 3, [1, 1, 1, 1, 1, 1, 1, 1]])
  assert.deepEqual(l.personas.map((p) => [p.persona, p.n]), [['cost', 4], ['speed', 4]])
})

test('the diagnosis of the engine: a rung is diagnosed from a third of a persona\'s answers, each by its own evidence', async () => {
  const { engineDiagnosis } = await import('../lib/fan-out/engines.js')
  const bs = brands.map((b, i) => ({ ...b, id: `b${i}` }))
  const ps = [{ id: 'p1', persona: 'cost' }, { id: 'p2', persona: 'speed' }]
  const mine = cite('https://www.heyrupert.com/articles/fixed-fee/')
  const theirs = cite('https://runwayteam.co/post/top')
  const a = (prompt_id, answer, cited, labels = {}) => ({ prompt_id, answer, cited, mention_labels: labels })
  const answers = [
    // Cost: 4 listed, 2 cited and not named.
    ...[1, 2, 3, 4].map(() => a('p1', 'Options: Waveup (best), Rupert.', [mine], { b0: { label: 'listed', quote: 'Rupert is another option' }, b1: { label: 'recommended', quote: 'best' } })),
    a('p1', 'Use Waveup.', [mine, theirs]), a('p1', 'Use Waveup or OpenVC.', [mine]),
    // Speed: 4 not cited, 1 recommended first, 1 without sources.
    ...[1, 2, 3, 4].map(() => a('p2', 'Use Waveup.', [theirs])),
    a('p2', 'Go with Rupert.', [mine], { b0: { label: 'recommended', quote: 'Go with Rupert' } }), a('p2', 'OpenVC, from memory.', []),
  ]
  const searches = [{ prompt_id: 'p2', status: 'ok', queries: ['flat fee consultants', 'fixed fee advisory', 'not checked one'] }]
  const serps = [
    { query_key: 'flat fee consultants', status: 'ok', results: [{ position: 1, domain: 'runwayteam.co' }, { position: 2, domain: 'waveup.com' }] },
    { query_key: 'fixed fee advisory', status: 'ok', results: [{ position: 14, domain: 'heyrupert.com' }] },
  ]
  const d = engineDiagnosis({ answers, prompts: ps, brands: bs, searches, serps })
  const cost = d.find((x) => x.persona === 'cost'), speed = d.find((x) => x.persona === 'speed')
  assert.deepEqual(cost.rungs.map((r) => [r.rung, r.count, r.active, r.cause || '']), [['cited', 2, true, 'read_not_named'], ['listed', 4, true, 'no_reason']])
  const listed = cost.rungs[1]
  assert.match(listed.why, /as one option among others in 4 answers, without favouring it; it recommends Waveup/)
  assert.match(listed.action.text, /price: what it costs/)
  assert.deepEqual([listed.evidence.quotes, listed.evidence.recommendedInstead], [['Rupert is another option'], [{ name: 'Waveup', n: 4 }]])
  assert.deepEqual([cost.rungs[0].action.page, cost.rungs[0].evidence.namedInstead], ['https://www.heyrupert.com/articles/fixed-fee/', [{ name: 'Waveup', n: 2 }, { name: 'OpenVC', n: 1 }]])
  // Speed: not cited is diagnosed (4 of 6); first place and "no sources" hold too few answers and get no recommendation.
  assert.deepEqual(speed.rungs.map((r) => [r.rung, r.count, r.active]), [['not_cited', 4, true], ['memory', 1, false], ['top', 1, false]])
  const nc = speed.rungs[0]
  // One search absent, one at #14: no cause holds most of them. Each part is said with its count, none with zero.
  assert.deepEqual([nc.cause, nc.evidence.checked, nc.evidence.unchecked, nc.evidence.absent, nc.evidence.low, nc.evidence.top10, nc.action.kind, nc.action.searches], ['mixed', 2, 1, 1, 1, 0, 'mixed', ['flat fee consultants']])
  assert.match(nc.why, /^Rupert is in places 11 to 20 for 1, not in the results Google returned \(10 to 20 a search\) for 1 of the 2 likely searches checked for the prompts behind these answers\.$/)
  assert.ok(/Where you are absent/.test(nc.action.text) && /places 11 to 20: a ranking matter/.test(nc.action.text) && !/first page and still not cited/.test(nc.action.text))
  assert.deepEqual(nc.evidence.searches.map((q) => [q.query, q.checked, q.ours ?? null]), [['flat fee consultants', true, null], ['fixed fee advisory', true, 14], ['not checked one', false, null]])
  assert.deepEqual(nc.evidence.citedInstead, [{ name: 'https://runwayteam.co/post/top', n: 4 }])
  const speedWith = (rows, extra = searches) => engineDiagnosis({ answers, prompts: ps, brands: bs, searches: extra, serps: rows }).find((x) => x.persona === 'speed').rungs[0]
  const twenty = (domain, position) => Array.from({ length: 20 }, (_, i) => ({ position: i + 1, domain: i + 1 === position ? domain : `site${i}.example` }))
  // Absent from twenty results on both: a new page, and "the first 20" is said.
  const gone = speedWith(serps.map((x) => ({ ...x, results: twenty('', 0) })))
  assert.deepEqual([gone.cause, gone.action.kind, gone.action.searches], ['not_on_google', 'new_page', ['flat fee consultants', 'fixed fee advisory']])
  assert.match(gone.why, /not in the first 20 results for 2 of the 2/)
  // On Google's first page for both and still not cited: the page loses to the ones cited.
  const onPage = speedWith(serps.map((x) => ({ ...x, results: twenty('heyrupert.com', 3) })))
  assert.deepEqual([onPage.cause, onPage.action.kind], ['passed_over', 'modify'])
  // Both in places 11 to 20: said as that, with no advice about absences or the first page.
  const second = speedWith(serps.map((x) => ({ ...x, results: twenty('heyrupert.com', 14) })))
  assert.deepEqual([second.cause, second.action.searches], ['mixed', []])
  assert.ok(!/absent/.test(second.action.text) && /ranking matter/.test(second.action.text) && /^Rupert is in places 11 to 20 for 2 of the 2/.test(second.why))
  // One search checked, or none: said so, no recommendation. The same search in another case counts once.
  assert.deepEqual((({ cause, action }) => [cause, action])(speedWith(serps.slice(0, 1))), ['unknown', null])
  assert.deepEqual((({ cause, action }) => [cause, action])(speedWith([])), ['unknown', null])
  assert.equal(speedWith(serps, [{ prompt_id: 'p2', status: 'ok', queries: ['Flat Fee Consultants', 'flat fee consultants', 'fixed fee advisory'] }]).evidence.checked, 2)
  // Most of a persona's answers without sources: said, with no recommendation. Answers not labeled yet are counted apart.
  const mem = engineDiagnosis({ answers: [1, 2, 3].map(() => a('p2', 'OpenVC, from memory.', [])).concat([a('p2', 'Rupert.', [])]), prompts: ps, brands: bs, searches: [], serps: [] })[0]
  assert.deepEqual([mem.unlabeled, mem.rungs.map((r) => [r.rung, r.active, r.cause, r.action])], [1, [['memory', true, 'no_sources', null]]])
  assert.match(engineDiagnosis({ answers: [a('p1', 'No brand here.', [mine])], prompts: ps, brands: bs, searches: [], serps: [] })[0].rungs[0].why, /in 1 answer and did not name Rupert\.$/)
  assert.deepEqual(engineDiagnosis({ answers, prompts: ps, brands: bs.filter((b) => !b.is_own), searches, serps }), [])
})

test('the guardrail between the engines: a page that wins in ChatGPT is flagged on every Gemini result that touches it', async () => {
  const { engineDiagnosis, winsOf } = await import('../lib/fan-out/engines.js')
  const bs = brands.map((b, i) => ({ ...b, id: `b${i}` }))
  const page = 'https://www.heyrupert.com/articles/fixed-fee/'
  const gpt = [
    { answer: 'Go with Rupert.', cited: [cite(`${page}#:~:text=x`), cite('https://runwayteam.co/a')], mention_labels: { b0: { label: 'recommended' } } },
    { answer: 'Go with Rupert.', cited: [cite(page)], mention_labels: { b0: { label: 'recommended' } } },
    { answer: 'Rupert is one option.', cited: [cite('https://www.heyrupert.com/pricing/')], mention_labels: { b0: { label: 'listed' } } },
  ]
  const wins = winsOf(gpt, bs)
  assert.deepEqual(wins, { 'heyrupert.com/articles/fixed-fee': 2 })
  // Gemini cited the same page without www and without its closing slash, and three other pages of the company more often.
  const seen = 'https://heyrupert.com/articles/fixed-fee'
  const more = ['a', 'b', 'c'].map((x) => cite(`https://www.heyrupert.com/${x}/`))
  const answers = [1, 2].map((i) => ({ prompt_id: 'p1', answer: 'Use Waveup.', cited: i === 1 ? [cite(seen), ...more] : more, mention_labels: {} }))
  const d = (otherWins) => engineDiagnosis({ answers, prompts: [{ id: 'p1', persona: 'cost' }], brands: bs, searches: [], serps: [], otherWins })[0].rungs[0]
  assert.deepEqual([d(wins).rung, d(wins).evidence.ownPages.length, d(wins).guards], ['cited', 3, [{ page: seen, answers: 2 }]])
  assert.equal(d({}).guards, undefined)
  assert.deepEqual(winsOf(gpt, bs.filter((b) => !b.is_own)), {})
})

// ---------- Google AI Mode, the third engine (2026-12-28) ----------

test('a Run on Google AI Mode: answers only, its own rows beside Gemini\'s, counted and never diagnosed', async () => {
  const tables = {
    fo_runs: [0, 1].flatMap((i) => [1, 2].map((n) => ({ scenario_run_id: RUN.id, prompt_id: P[i], run_no: n, status: 'ok', answer: 'Rupert and Waveup', cited: [] }))),
    fo_prompts: prompts.map((p) => ({ ...p })),
    pt_brands: brands.map((b) => ({ ...b, company_id: C })),
    fo_scenario_runs: [{ ...RUN, company_id: C, seq: 1 }],
    fo_situations: [{ id: RUN.situation_id, baseline_run_id: RUN.id }],
    // A Gemini answer of the same Run: not AI Mode's, and left alone.
    fo_engine_runs: [{ scenario_run_id: RUN.id, company_id: C, situation_id: RUN.situation_id, engine: 'gemini', prompt_id: P[0], run_no: 1, status: 'ok', answer: 'Rupert', cited: [], cost: 0.004 }],
    fo_engine_searches: [], fo_engine_serps: [],
  }
  const db = fakeDb(tables)
  const sent = []
  const deps = {
    settings: { location_code: 2840, language_code: 'en' },
    dfsCall: async (path, o) => {
      sent.push([path, o.task.keyword, o.task.resolve_goto_urls])
      const named = o.task.keyword === 'first'
      return { ok: true, cost: 0.004, result: [{ items: [{ type: 'ai_overview', markdown: named ? 'Rupert charges a fixed fee.' : 'Check the SEC rules.', references: [named ? { url: 'https://www.heyrupert.com/pricing/', domain: 'www.heyrupert.com', title: 'Pricing' } : { url: 'https://www.sec.gov/finders', domain: 'www.sec.gov', title: 'Finders' }] }] }] }
    },
    fetch: async () => { throw new Error('the Gemini API is never asked for AI Mode') },
  }
  let s = await engineStatus(db, C, RUN, 'ai_mode')
  assert.deepEqual([s.engine, s.label, s.started, s.captures.planned, s.captures.left.length, s.searches.planned, s.serps.planned, s.estCost], ['ai_mode', 'Google AI Mode', false, 4, 4, 0, 0, 0.016])
  // Searches and Google checks asked of it do nothing: it has no such layer.
  let out = await engineStep(db, C, RUN, { captures: s.captures.left, searches: P, serps: ['x'] }, deps, 'ai_mode')
  assert.deepEqual(out.did, { captures: 4, searches: 0, serps: 0 })
  assert.equal(sent.every(([path, , resolve]) => /ai_mode\/live\/advanced$/.test(path) && resolve === true), true)
  s = out.status
  assert.deepEqual([s.captures.done, s.captures.left.length, s.searches.ready, s.serps.ready, s.done, s.cost], [4, 0, false, false, true, 0.016])
  assert.deepEqual((await engineStep(db, C, RUN, { captures: [{ promptId: P[0], runNo: 1 }] }, deps, 'ai_mode')).did, { captures: 0, searches: 0, serps: 0 })
  assert.equal(tables.fo_engine_runs.filter((r) => r.engine === 'ai_mode').length, 4)
  assert.equal(tables.fo_engine_runs.filter((r) => r.engine === 'gemini').length, 1)
  // Gemini's status still reads Gemini's rows alone.
  assert.equal((await engineStatus(db, C, RUN)).captures.done, 1)
  const sum = await engineSummary(db, C, RUN, 'ai_mode')
  assert.deepEqual([sum.engine, sum.label, sum.layered, sum.counts.answers, sum.counts.named, sum.counts.cited, sum.isBaseline], ['ai_mode', 'Google AI Mode', false, 4, 2, 2, true])
  assert.deepEqual(sum.diagnosis, [])
  assert.deepEqual(sum.searches.rows, [])
  assert.equal(sum.counts.pages.find((p) => p.own).url, 'https://www.heyrupert.com/pricing/')
  // The chart's shares: one an engine, by the same test.
  assert.deepEqual(await engineTrend(db, C, RUN.situation_id, [RUN.id, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd']), { [RUN.id]: { gemini: share(1, 1), ai_mode: share(2, 4) } })
  assert.deepEqual(engineShares([{ engine: 'ai_mode', answer: 'Rupert' }, { engine: 'unknown', answer: 'Rupert' }], null), { ai_mode: share(0, 1) })
  assert.equal(engineOf('claude'), 'gemini')
})

test('the chart\'s views: one engine\'s own share, or the average of the engines a Run asked', () => {
  const shares = { chatgpt: share(82, 90), gemini: share(44, 90), ai_mode: share(30, 90) }
  assert.deepEqual(viewValue('gemini', shares), share(44, 90))
  assert.equal(viewValue('ai_mode', { chatgpt: share(82, 90) }), null)
  const all = viewValue('all', shares)
  // 91, 49 and 33: each engine weighs the same.
  assert.deepEqual([all.pct, all.x, all.n, all.engines], [58, 156, 270, ['chatgpt', 'gemini', 'ai_mode']])
  const alone = viewValue('all', { chatgpt: share(82, 90) })
  assert.deepEqual([alone.pct, alone.engines], [91, ['chatgpt']])
  assert.equal(viewValue('all', {}), null)
  // An average is a move only from an average of the same engines.
  assert.equal(sameEngines(all, alone), false)
  assert.equal(sameEngines(all, viewValue('all', { ...shares, gemini: share(50, 90) })), true)
  assert.equal(sameEngines(share(1, 2), share(2, 2)), true)
  assert.deepEqual(CHART_VIEWS.map((v) => v.key), ['all', 'chatgpt', 'gemini', 'ai_mode'])
})

test('a prompt the API answers without searching is asked once more, told to search', async () => {
  const tables = {
    fo_runs: [0, 1].map((i) => ({ scenario_run_id: RUN.id, prompt_id: P[i], run_no: 1, status: 'ok', answer: 'Rupert', cited: [] })),
    fo_prompts: prompts.map((p) => ({ ...p })),
    pt_brands: brands.map((b) => ({ ...b, company_id: C })),
    fo_engine_runs: [], fo_engine_searches: [], fo_engine_serps: [],
  }
  const db = fakeDb(tables)
  const asked = []
  const deps = {
    settings: { location_code: 2840, language_code: 'en' },
    geminiKey: 'k',
    dfsCall: async () => ({ ok: true, cost: 0.004, result: [{ model: '3.5 Flash-Lite', markdown: 'Try Rupert.', sources: [] }] }),
    fetch: async (url, o) => {
      const b = JSON.parse(o.body)
      const told = Boolean(b.system_instruction) || /Always search Google/.test(b.input)
      asked.push([b.input.replace(/^Always search Google before you answer\.\n\n/, ''), told])
      // "first" never searches, told or not; "second" searches only when told.
      const searches = told && /second/.test(b.input)
      return { ok: true, status: 200, json: async () => ({ model: b.model, steps: [...(searches ? [{ type: 'google_search_call', arguments: { queries: ['how to start a raise'] } }] : []), { type: 'model_output', content: [{ type: 'text', text: 'An answer.' }] }] }) }
    },
  }
  let s = await engineStatus(db, C, RUN)
  let out = await engineStep(db, C, RUN, { captures: s.captures.left }, deps)
  out = await engineStep(db, C, RUN, { searches: out.status.searches.left }, deps)
  assert.deepEqual(asked.sort(), [['first', false], ['first', true], ['second', false], ['second', true]])
  const byPrompt = Object.fromEntries(tables.fo_engine_searches.map((r) => [r.prompt_id, r]))
  assert.deepEqual([byPrompt[P[0]].status, byPrompt[P[0]].queries, byPrompt[P[1]].queries], ['ok', [], ['how to start a raise']])
  // Nothing is left to ask: a prompt with no search even when told is done, with no searches.
  assert.deepEqual([out.status.searches.left.length, out.status.serps.planned], [0, 1])
})
