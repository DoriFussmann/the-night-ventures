// The Gemini pilot (lib/fan-out/pilot.js): the reply of the Gemini API as read, the captures left, and one
// step on an in-memory database with DataForSEO and the Gemini API stubbed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './fixtures/fanOutFakeDb.mjs'
import { AI_MODE_PATH, PILOT_API_MODELS, PILOT_SETS, SEARCH_INSTRUCTION, captureAiMode, parseAiMode, parseGeminiApi, pilotPlan, pilotSerpStep, pilotStatus, pilotStep, serpQueries, serpRows } from '../lib/fan-out/pilot.js'

const TEXT = 'Start with OpenVC. Rupert writes the emails for you.'
const reply = {
  model: 'gemini-3.8-flash',
  steps: [
    { type: 'thought', signature: 'x', summary: [{ type: 'text', text: 'Looking for investor outreach tools.' }] },
    { type: 'google_search_call', id: 'c1', arguments: { queries: ['investor outreach tools for founders', ' openvc pricing '] } },
    { type: 'google_search_result', call_id: 'c1', search_suggestions: '<div></div>' },
    { type: 'model_output', content: [{ type: 'text', text: TEXT, annotations: [
      { type: 'url_citation', url: 'https://openvc.app/pricing?utm_source=x', title: 'OpenVC pricing', start_index: 0, end_index: 18 },
      { type: 'url_citation', url: 'https://openvc.app/pricing', title: 'OpenVC pricing', start_index: 0, end_index: 18 },
      { type: 'url_citation', url: 'https://www.heyrupert.com/', title: 'Rupert', start_index: 19, end_index: 52 },
      { type: 'other', url: 'https://ignored.example/' },
    ] }] },
  ],
  usage: { total_tokens: 900 },
}

test('the reply of the Gemini API: searches, thought summaries, the answer and each citation with the text it supports', () => {
  const p = parseGeminiApi(reply)
  assert.deepEqual(p.queries, ['investor outreach tools for founders', 'openvc pricing'])
  assert.deepEqual(p.thoughts, ['Looking for investor outreach tools.'])
  assert.equal(p.answer, TEXT)
  assert.deepEqual(p.cited, [
    { domain: 'openvc.app', url: 'https://openvc.app/pricing', title: 'OpenVC pricing', span: 'Start with OpenVC.' },
    { domain: 'heyrupert.com', url: 'https://www.heyrupert.com/', title: 'Rupert', span: 'Rupert writes the emails for you.' },
  ])
  assert.deepEqual(p.usage, { total_tokens: 900 })
  // No search, no thought: an answer from memory. An empty or odd reply reads as nothing, never throws.
  const plain = parseGeminiApi({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'From memory.' }] }] })
  assert.deepEqual([plain.answer, plain.queries, plain.cited, plain.thoughts], ['From memory.', [], [], []])
  assert.equal(parseGeminiApi(null).answer, '')
  assert.equal(parseGeminiApi({ steps: 'x' }).answer, '')
})

const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'
const S = { id: '33333333-3333-4333-8333-333333333333' }
const C = '44444444-4444-4444-8444-444444444444'
const prompts = () => [
  { id: P2, situation_id: S.id, prompt: 'second', sort: 1, archived_at: null },
  { id: P1, situation_id: S.id, prompt: 'first', sort: 0, archived_at: null },
  { id: 'old', situation_id: S.id, prompt: 'archived', sort: 2, archived_at: '2026-12-01' },
]

test('the captures left: every prompt on both engines, less those already made', () => {
  const ps = [{ id: P1 }, { id: P2 }]
  assert.equal(pilotPlan(ps, []).length, 4)
  const row = (prompt_id, engine, status, pilot = 'gemini-1') => ({ pilot, prompt_id, engine, status })
  assert.deepEqual(pilotPlan(ps, [row(P1, 'gemini_app', 'ok'), row(P1, 'gemini_api', 'failed'), row(P2, 'gemini_api', 'ok'), row(P2, 'gemini_app', 'ok', 'gemini-2')]), [{ pilot: 'gemini-1', promptId: P1, engine: 'gemini_api' }, { pilot: 'gemini-1', promptId: P2, engine: 'gemini_app' }])
  // Pilot 2: the API alone, on two pilots (as it comes, told to search); a capture of pilot 1 does not count.
  assert.deepEqual(pilotPlan(ps, [row(P1, 'gemini_api', 'ok'), row(P1, 'gemini_api', 'ok', 'gemini-3')], 'gemini2').map((c) => `${c.pilot} ${c.promptId === P1 ? 1 : 2} ${c.engine}`), ['gemini-2 1 gemini_api', 'gemini-2 2 gemini_api', 'gemini-3 2 gemini_api'])
})

test('one step: the app through DataForSEO, the API through fetch; a capture made is not made again; a failure is stored and asked again', async () => {
  const tables = { fo_prompts: prompts(), fo_pilot_captures: [] }
  const db = fakeDb(tables)
  const sent = []
  const asked = []
  let apiFails = true
  const deps = {
    settings: { location_code: 2840, language_code: 'en' },
    geminiKey: 'k',
    dfsCall: async (path, o) => { sent.push([path, o.task.keyword]); return { ok: true, cost: 0.004, result: [{ model: 'Fast', markdown: 'App answer naming Rupert', sources: [{ url: 'https://heyrupert.com/pricing', domain: 'heyrupert.com', title: 'Pricing' }], items: [{ type: 'gemini_text', markdown: 'App answer naming Rupert' }] }] } },
    fetch: async (url, o) => {
      const body = JSON.parse(o.body)
      asked.push([body.model, Boolean(body.generation_config), o.headers['x-goog-api-key']])
      if (apiFails) return { ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) }
      if (body.model === PILOT_API_MODELS[0]) return { ok: false, status: 404, json: async () => ({ error: { message: 'no such model' } }) }
      if (body.generation_config) return { ok: false, status: 400, json: async () => ({ error: { message: 'unknown field' } }) }
      return { ok: true, status: 200, json: async () => ({ ...reply, model: undefined }) }
    },
  }
  const calls = [{ promptId: P1, engine: 'gemini_app' }, { promptId: P1, engine: 'gemini_app' }, { promptId: P1, engine: 'gemini_api' }, { promptId: 'old', engine: 'gemini_app' }, { promptId: P2, engine: 'chatgpt' }]
  const first = await pilotStep(db, C, S, calls, deps)
  assert.deepEqual(first.results.map((r) => [r.engine, r.status]), [['gemini_app', 'ok'], ['gemini_api', 'failed']])
  assert.deepEqual(sent, [['/v3/ai_optimization/gemini/llm_scraper/live/advanced', 'first']])
  assert.deepEqual([first.status.planned, first.status.done, first.status.failed.length, first.status.left.length, first.status.cost], [4, 1, 1, 3, 0.004])
  const app = tables.fo_pilot_captures.find((r) => r.engine === 'gemini_app')
  assert.deepEqual([app.model, app.answer, app.cited[0].url, app.company_id, app.prompt_text], ['Fast', 'App answer naming Rupert', 'https://heyrupert.com/pricing', C, 'first'])
  assert.match(tables.fo_pilot_captures.find((r) => r.engine === 'gemini_api').error, /HTTP 500: boom/)

  // Again: the app capture is not paid twice; the API falls back to a model the key has, then to no summaries.
  apiFails = false
  asked.length = 0
  const second = await pilotStep(db, C, S, calls, deps)
  assert.equal(sent.length, 1)
  assert.deepEqual(second.results.map((r) => [r.engine, r.status, r.queries, r.cited]), [['gemini_api', 'ok', 2, 2]])
  assert.deepEqual(asked, [[PILOT_API_MODELS[0], true, 'k'], [PILOT_API_MODELS[1], true, 'k'], [PILOT_API_MODELS[1], false, 'k']])
  const api = tables.fo_pilot_captures.filter((r) => r.engine === 'gemini_api')
  assert.equal(api.length, 1)
  assert.deepEqual([api[0].status, api[0].error, api[0].model, api[0].thoughts.length], ['ok', null, PILOT_API_MODELS[1], 1])
  assert.equal((await pilotStatus(db, C, S)).left.length, 2)
})

test('without a key the API capture fails plainly and nothing is sent', async () => {
  const tables = { fo_prompts: prompts(), fo_pilot_captures: [] }
  let n = 0
  const out = await pilotStep(fakeDb(tables), C, S, [{ promptId: P1, engine: 'gemini_api' }], { settings: {}, geminiKey: '', dfsCall: async () => ({}), fetch: async () => { n += 1 } })
  assert.deepEqual([out.results[0].status, out.results[0].error, n], ['failed', 'GEMINI_API_KEY not configured', 0])
})

test('pilot 2: the app\'s model, once as it comes and once told to search; then each search is checked on Google once', async () => {
  const tables = { fo_prompts: prompts().slice(0, 2), fo_pilot_captures: [{ pilot: 'gemini-1', prompt_id: P1, engine: 'gemini_api', status: 'ok', situation_id: S.id, queries: ['Old  Search', 'shared search'], cost: 0 }], fo_pilot_serps: [] }
  const db = fakeDb(tables)
  const bodies = []
  const serps = []
  let refuseSystem = true
  const deps = {
    settings: { location_code: 2840, language_code: 'en' },
    geminiKey: 'k',
    dfsCall: async (path, o) => { serps.push([path, o.task.keyword, o.task.depth]); return o.task.keyword === 'bad one' ? { ok: false, error: 'nope', cost: 0 } : { ok: true, cost: 0.002, result: [{ items: [{ type: 'paid', url: 'https://ad.example/' }, { type: 'organic', rank_group: 1, url: 'https://runwayteam.co/post/x?utm_source=g', domain: 'www.runwayteam.co', title: 'Top' }, { type: 'organic', rank_group: 2, url: 'https://www.heyrupert.com/pricing/', title: 'Pricing' }] }] } },
    fetch: async (url, o) => {
      const body = JSON.parse(o.body)
      bodies.push(body)
      if (body.system_instruction && refuseSystem) return { ok: false, status: 400, json: async () => ({ error: { message: 'unknown field system_instruction' } }) }
      const told = Boolean(body.system_instruction) || body.input.startsWith(SEARCH_INSTRUCTION)
      return { ok: true, status: 200, json: async () => ({ model: body.model, steps: [...(told ? [{ type: 'google_search_call', arguments: { queries: ['shared search', 'bad one'] } }] : []), { type: 'model_output', content: [{ type: 'text', text: 'An answer.' }] }] }) }
    },
  }
  const first = await pilotStatus(db, C, S, 'gemini2')
  assert.deepEqual([first.planned, first.done, first.left.length, first.serp.ready, first.serp.planned], [4, 0, 4, false, 0])
  // A Google check asked before the captures are made checks nothing.
  assert.deepEqual((await pilotSerpStep(db, C, S, ['shared search'], deps, 'gemini2')).results, [])
  const out = await pilotStep(db, C, S, first.left, deps, 'gemini2')
  assert.deepEqual(out.results.map((r) => [r.pilot, r.status, r.queries]), [['gemini-2', 'ok', 0], ['gemini-2', 'ok', 0], ['gemini-3', 'ok', 2], ['gemini-3', 'ok', 2]])
  assert.ok(bodies.every((b) => b.model === 'gemini-3.5-flash-lite'))
  // As it comes: the prompt alone. Told to search: a system instruction; refused, the instruction leads the prompt.
  assert.deepEqual(bodies.filter((b) => b.input === 'first').map((b) => [Boolean(b.system_instruction), Boolean(b.generation_config)]), [[false, true], [true, true], [true, false]])
  assert.ok(bodies.some((b) => b.input === `${SEARCH_INSTRUCTION}\n\nfirst` && !b.system_instruction))
  assert.deepEqual(tables.fo_pilot_captures.find((r) => r.pilot === 'gemini-3').usage.pilot, { instruction: 'input', summaries: true })
  // The searches of every API capture of the Scenario, pilot 1 included, each once, the most asked first.
  assert.deepEqual(serpQueries(tables.fo_pilot_captures).map((q) => [q.key, q.n]), [['shared search', 3], ['bad one', 2], ['old search', 1]])
  assert.deepEqual([out.status.left.length, out.status.serp.ready, out.status.serp.planned, out.status.serp.left.length], [0, true, 3, 3])
  const checked = await pilotSerpStep(db, C, S, ['Shared Search', 'shared search', 'bad one', 'never asked'], deps, 'gemini2')
  assert.deepEqual(serps, [['/v3/serp/google/organic/live/regular', 'shared search', 20], ['/v3/serp/google/organic/live/regular', 'bad one', 20]])
  assert.deepEqual(checked.results.map((r) => [r.query, r.status, r.results]), [['shared search', 'ok', 2], ['bad one', 'failed', 0]])
  assert.deepEqual(tables.fo_pilot_serps.find((r) => r.status === 'ok').results, [{ position: 1, url: 'https://runwayteam.co/post/x', domain: 'runwayteam.co', title: 'Top' }, { position: 2, url: 'https://www.heyrupert.com/pricing/', domain: 'heyrupert.com', title: 'Pricing' }])
  assert.deepEqual([checked.status.serp.done, checked.status.serp.left, checked.status.serp.failed, checked.status.cost], [1, ['bad one', 'Old  Search'], 1, 0.002])
  // A search already checked is not paid again.
  await pilotSerpStep(db, C, S, ['shared search'], deps, 'gemini2')
  assert.equal(serps.length, 2)
  assert.deepEqual(serpRows(null), [])
})

// ---------- Google AI Mode (pilot aimode-1, 2026-12-28) ----------

const GOTO_LINK = 'https://google.com/goto?url=CAESiAEBxCJF16IR&gsessionid=vm1L'
const aiModeResult = {
  items: [{
    type: 'ai_overview',
    markdown: 'Rupert and [Waveup](https://waveup.com/) both help. ![logo](https://x.test/a.png)',
    items: [
      { type: 'ai_overview_element', markdown: 'ignored: the block has its own text', references: [{ type: 'ai_overview_reference', source: 'Rupert', domain: 'www.heyrupert.com', url: 'https://www.heyrupert.com/pricing/?utm_source=google#fees', title: 'Pricing', text: 'Fixed  fee\nper round' }] },
      { type: 'ai_overview_expanded_element', components: [{ markdown: 'more', references: [{ source: 'runwayteam.co', domain: 'google.com', url: GOTO_LINK, title: 'Top consultants' }] }] },
    ],
    references: [
      { source: 'Rupert', domain: 'www.heyrupert.com', url: 'https://www.heyrupert.com/pricing/', title: 'Pricing', text: 'again' },
      { source: 'A name, not a site', domain: 'google.com', url: GOTO_LINK, title: 'Unknown' },
    ],
  }],
}

test('an AI Mode reply: the answer, each cited page once, and the references still behind Google\'s redirect', () => {
  const p = parseAiMode(aiModeResult)
  assert.equal(p.answer, 'Rupert and [Waveup](https://waveup.com/) both help.')
  assert.deepEqual(p.cited, [
    { domain: 'heyrupert.com', url: 'https://www.heyrupert.com/pricing/', title: 'Pricing', snippet: 'again' },
    { domain: 'runwayteam.co', url: '', title: 'Top consultants', snippet: '', approx: true },
  ])
  // Four references read; two were redirects, one of them with no site to read (left out of `cited`).
  assert.equal(p.references, 4)
  assert.equal(p.unresolved, 2)
  // No text of its own: the block's elements are read, components too.
  const bare = parseAiMode({ items: [{ type: 'ai_overview', items: [{ text: 'One.' }, { components: [{ markdown: 'Two.' }] }] }] })
  assert.equal(bare.answer, 'One.\n\nTwo.')
  assert.deepEqual(parseAiMode(null), { answer: '', cited: [], references: 0, unresolved: 0 })
})

test('an AI Mode capture: the prompt is the search, escaped and within the limit; no answer is a failure', async () => {
  const sent = []
  const deps = { dfsCall: async (path, o) => { sent.push({ path, ...o.task }); return { ok: true, cost: 0.004, result: [aiModeResult] } } }
  const got = await captureAiMode('A 5% fee + equity?', { location_code: 2840, language_code: 'en' }, deps)
  assert.equal(sent[0].path, AI_MODE_PATH)
  assert.equal(sent[0].keyword, 'A 5%25 fee %2B equity?')
  assert.equal(sent[0].resolve_goto_urls, true)
  assert.equal(got.ok, true)
  assert.equal(got.cost, 0.004)
  assert.deepEqual(got.row.queries, [])
  assert.deepEqual(got.row.usage, { references: 4, unresolved: 2, cut: false })
  const long = await captureAiMode(`${'x'.repeat(698)}%`, { location_code: 2840, language_code: 'en' }, deps)
  assert.equal(sent[1].keyword, 'x'.repeat(698))
  assert.equal(long.row.usage.cut, true)
  const none = await captureAiMode('q', {}, { dfsCall: async () => ({ ok: true, cost: 0.004, result: [{ items: [{ type: 'organic', url: 'https://a.test/' }] }] }) })
  assert.deepEqual([none.ok, none.cost, none.error], [false, 0.004, 'No AI Mode answer returned'])
  const failed = await captureAiMode('q', {}, { dfsCall: async () => ({ ok: false, cost: 0, result: [], error: 'Internal SE Server Error' }) })
  assert.deepEqual([failed.ok, failed.error], [false, 'Internal SE Server Error'])
})

test('the AI Mode set: one capture a prompt, paid, and nothing of the Gemini sets', () => {
  const prompts = [{ id: 'p1' }, { id: 'p2' }]
  assert.deepEqual(pilotPlan(prompts, [{ pilot: 'aimode-1', prompt_id: 'p1', engine: 'ai_mode', status: 'ok' }, { pilot: 'gemini-1', prompt_id: 'p2', engine: 'gemini_app', status: 'ok' }], 'aimode'), [{ pilot: 'aimode-1', promptId: 'p2', engine: 'ai_mode' }])
  assert.deepEqual(PILOT_SETS.aimode, { pilots: ['aimode-1'], serp: false })
})
