// The Gemini pilot (lib/fan-out/pilot.js): the reply of the Gemini API as read, the captures left, and one
// step on an in-memory database with DataForSEO and the Gemini API stubbed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './fixtures/fanOutFakeDb.mjs'
import { PILOT_API_MODELS, parseGeminiApi, pilotPlan, pilotStatus, pilotStep } from '../lib/fan-out/pilot.js'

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
  assert.deepEqual(pilotPlan(ps, [{ prompt_id: P1, engine: 'gemini_app', status: 'ok' }, { prompt_id: P1, engine: 'gemini_api', status: 'failed' }, { prompt_id: P2, engine: 'gemini_api', status: 'ok' }]), [{ promptId: P1, engine: 'gemini_api' }, { promptId: P2, engine: 'gemini_app' }])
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
