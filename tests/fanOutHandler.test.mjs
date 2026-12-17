// The handler's diagnosis and recommendation passes against an in-memory database, with the AI and DataForSEO
// stubbed on `fetch`. The company's domain is a ".localhost" name: the page reader refuses it before any DNS lookup,
// so nothing here leaves the machine.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fakeDb } from './fixtures/fanOutFakeDb.mjs'
import { analyze, applyActionWrites, writeActions } from '../lib/fan-out/handler.js'
import { monthSpend } from '../lib/prompt-tests/handler.js'
import { promptResults, readingCurrent } from '../lib/fan-out/results.js'
import { readingsMissing } from '../lib/fan-out/actions.js'

const Q = 'best investor outreach services for founders'
const DOMAIN = 'rupert.localhost'
const SUBJECT = { url: `https://${DOMAIN}/investor-outreach-services`, domain: DOMAIN, title: 'Investor outreach services for founders' }
const LIST = { url: 'https://www.seedtable.example/best', domain: 'www.seedtable.example', title: 'Best' }

/** One Scenario of one persona ("Cost"): 15 answers not naming the company, its page on the subject never retrieved. */
function seed({ cap = 25, pass = null, earlier = null, actions = [] } = {}) {
  const co = randomUUID(); const sit = randomUUID(); const runId = randomUUID(); const otherRun = randomUUID()
  const pid = ['polished', 'everyday', 'rough'].map(() => randomUUID())
  const OWN = { id: randomUUID(), company_id: co, name: 'Rupert', name_patterns: ['Rupert'], domains: [DOMAIN], is_own: true, sort: 0 }
  const OVC = { id: randomUUID(), company_id: co, name: 'OpenVC', name_patterns: ['OpenVC'], domains: ['openvc.app'], is_own: false, sort: 1 }
  const caps = Array.from({ length: 15 }, (_, i) => ({ id: randomUUID(), company_id: co, situation_id: sit, scenario_run_id: runId, prompt_id: pid[i % 3], run_no: Math.floor(i / 3) + 1, status: 'ok', answer: 'OpenVC is a free investor database.', fan_out: [Q], searched: true, cited: [LIST], search_results: [LIST], brand_entities: [], mention_labels: {}, ran_at: '2026-12-10T00:00:00Z', cost: 0.004 }))
  // A capture of another Run that saw the company's page: it is in the inventory, never retrieved in this Run.
  caps.push({ id: randomUUID(), company_id: co, situation_id: sit, scenario_run_id: otherRun, prompt_id: pid[0], status: 'ok', answer: '', fan_out: [], cited: [], search_results: [SUBJECT], brand_entities: [], mention_labels: {}, ran_at: '2026-11-01T00:00:00Z', cost: 0 })
  const db = fakeDb({
    fo_situations: [{ id: sit, company_id: co, code: 'F010', title: 'Raising on a budget', intent: 'comparison', description: 'x', personas: [], details: {}, stale_from: '' }],
    fo_scenario_runs: [{ id: runId, company_id: co, situation_id: sit, seq: 1, status: 'done', prompt_ids: pid, runs_per_prompt: 5, summary_usage: {}, checks: pass ? { pass } : {} }],
    fo_prompts: pid.map((id, i) => ({ id, situation_id: sit, form: 'medium', persona: 'cost', style: ['polished', 'everyday', 'rough'][i], origin: 'ai', sort: 12 + i, prompt: `Founder on a budget asks (${i})` })),
    fo_runs: caps,
    pt_brands: [OWN, OVC], fo_settings: [], pt_settings: [{ company_id: co, monthly_cap: cap }], pt_runs: [], fo_ignored_brands: [], fo_gates: [],
    fo_prompt_results: earlier ? [{ ...earlier, company_id: co, situation_id: sit, scenario_run_id: runId, prompt_id: pid[0] }] : [],
    fo_actions: actions.map((a) => ({ company_id: co, ...a, evidence: (a.evidence || []).map((e) => ({ situation_id: sit, ...e })) })),
    aeo_pillars: [], analytics_pages: [], analytics_bot_hits: [],
  })
  return { db, co, sit, runId, pid, OWN }
}

/** `fetch` stubbed: the AI answers (or fails), DataForSEO answers a rank check; anything else is refused. */
function stubFetch({ aiFails = false, onAi = null } = {}) {
  const was = globalThis.fetch
  const env = { a: process.env.ANTHROPIC_API_KEY, l: process.env.DATAFORSEO_LOGIN, p: process.env.DATAFORSEO_PASSWORD }
  process.env.ANTHROPIC_API_KEY = 'test'
  process.env.DATAFORSEO_LOGIN = 'x'
  process.env.DATAFORSEO_PASSWORD = 'y'
  const calls = { ai: 0, serp: 0, other: [] }
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (u.includes('api.anthropic.com')) {
      calls.ai += 1
      onAi?.()
      if (aiFails) return reply(500, { type: 'error', error: { type: 'api_error', message: 'down' } })
      const prompt = JSON.parse(init.body).messages[0].content
      const keys = [...prompt.matchAll(/^- ([A-Z]{1,2}) · /gm)].map((m) => m[1])
      const ids = [...prompt.matchAll(/^(c\d+) · /gm)].map((m) => m[1])
      const text = ids.length
        ? JSON.stringify({ actions: ids.map((id) => ({ id, keep: true, title: `Action ${id}`, what: 'Add a table of providers near the top.', points: ['A table: provider, price, fit'], why: 'In 15 of 15 answers.' })) })
        : JSON.stringify({ reasons: keys.map((k) => (k === 'S' ? { key: 'S', verdict: 'yes', why: 'It is about the service.', page: SUBJECT.url } : { key: k, verdict: 'no', why: 'Not shown.' })) })
      return reply(200, { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 4000, output_tokens: 500 } })
    }
    if (u.includes('dataforseo.com')) {
      calls.serp += 1
      return reply(200, { status_code: 20000, cost: 0.002, tasks: [{ status_code: 20000, cost: 0.002, result: [{ items: [{ type: 'organic', rank_group: 1, url: LIST.url, domain: LIST.domain }] }] }] })
    }
    calls.other.push(u)
    return new Response('refused', { status: 403 })
  }
  return { calls, restore: () => { globalThis.fetch = was; process.env.ANTHROPIC_API_KEY = env.a; process.env.DATAFORSEO_LOGIN = env.l; process.env.DATAFORSEO_PASSWORD = env.p } }
}
const resultOf = (s) => promptResults(s.db.tables.fo_prompts, s.db.tables.fo_runs.filter((r) => r.scenario_run_id === s.runId), s.db.tables.pt_brands).find((r) => r.persona === 'cost')

test('a failed AI reading saves nothing: the earlier diagnosis is kept and a plain error is returned', async () => {
  const earlier = { id: 'res-old', verdict: 'behind', analysis: { kind: 'diagnosis', v: 4, note: 'the earlier one' } }
  const s = seed({ earlier })
  const f = stubFetch({ aiFails: true })
  try {
    await assert.rejects(analyze(s.db, s.co, { scenarioRunId: s.runId, promptId: s.pid[0], passId: 'pass-a' }), (err) => err.status === 502 && /failed this time\. Nothing was saved/.test(err.message))
    assert.equal(s.db.tables.fo_prompt_results.length, 1)
    assert.equal(s.db.tables.fo_prompt_results[0].analysis.note, 'the earlier one')
    // The rank checks it paid for are recorded all the same (and count against the monthly cap).
    assert.equal(f.calls.serp, 2)
    assert.ok(s.db.tables.fo_scenario_runs[0].summary_usage.serp_cost > 0)
    assert.deepEqual(f.calls.other, [])
  } finally { f.restore() }
})

test('skipped for the budget or the monthly cap: saved as incomplete, not current, and the verdicts say why', async () => {
  // A pass that already spent $9.999 of its $10: no rank check, no AI call; nothing is paid past the limit.
  const s = seed({ pass: { id: 'pass-b', spent: 9.999, started_at: '2026-12-17T08:00:00Z' } })
  const f = stubFetch()
  try {
    const out = await analyze(s.db, s.co, { scenarioRunId: s.runId, promptId: s.pid[0], passId: 'pass-b' })
    assert.equal(out.incomplete, true)
    assert.deepEqual([f.calls.ai, f.calls.serp], [0, 0])
    const row = s.db.tables.fo_prompt_results[0]
    assert.equal(row.analysis.incomplete, true)
    const r = resultOf(s)
    assert.equal(readingCurrent(row, r), false) // done again by the next pass
    assert.equal(readingCurrent(row, r, { incomplete: true }), true) // step 6 still uses what it settled
    assert.deepEqual(readingsMissing([r], [row]), [])
    const c = row.analysis.rungs.not_retrieved.reasons.find((x) => x.key === 'C')
    assert.equal(c.verdict, 'unclear')
    assert.match(c.why, /over budget/)
    assert.ok(s.db.tables.fo_scenario_runs[0].checks.pass.spent <= 10)
  } finally { f.restore() }
  // The monthly cap: the rank check says so, not "over budget".
  const s2 = seed({ cap: 0 })
  const f2 = stubFetch()
  try {
    await analyze(s2.db, s2.co, { scenarioRunId: s2.runId, promptId: s2.pid[0], passId: 'pass-c' })
    const row = s2.db.tables.fo_prompt_results[0]
    assert.equal(row.analysis.incomplete, true)
    assert.match(row.analysis.rungs.not_retrieved.reasons.find((x) => x.key === 'C').why, /monthly cap reached/)
    assert.equal(f2.calls.serp, 0)
    assert.equal(f2.calls.ai, 1) // the AI is not under the DataForSEO cap
  } finally { f2.restore() }
})

test('the pass is kept on the Run: a paid call is reserved before it is sent, and the same pass id continues the same budget', async () => {
  const s = seed()
  let seenBeforeReply = null
  const f = stubFetch({ onAi: () => { seenBeforeReply = s.db.tables.fo_scenario_runs[0].checks.pass?.spent ?? null } })
  try {
    const out = await analyze(s.db, s.co, { scenarioRunId: s.runId, promptId: s.pid[0], passId: 'pass-d' })
    assert.equal(out.passId, 'pass-d')
    const pass = s.db.tables.fo_scenario_runs[0].checks.pass
    assert.equal(pass.id, 'pass-d')
    // The AI call's estimate was already recorded when it was sent (on top of the two rank checks).
    assert.ok(seenBeforeReply > 0.03, String(seenBeforeReply))
    assert.ok(Math.abs(pass.spent - out.passCost) < 1e-9)
    // The next call of the same pass starts from what the pass spent; another id starts a new pass.
    const again = await analyze(s.db, s.co, { scenarioRunId: s.runId, promptId: s.pid[0], passId: 'pass-d' })
    assert.ok(again.passCost > out.passCost)
    assert.equal(f.calls.serp, 2) // the rank checks are cached on the Run
    // robots.txt could not be read (not a 404): it is not cached, so the next call tries again.
    assert.equal(s.db.tables.fo_scenario_runs[0].checks.robots, undefined)
    const fresh = await analyze(s.db, s.co, { scenarioRunId: s.runId, promptId: s.pid[0], passId: 'pass-e' })
    assert.ok(fresh.passCost < again.passCost)
  } finally { f.restore() }
})

test('step 6 keeps an open entry made before from a rung this pass did not settle, and takes off one it settled', async () => {
  const s = seed({ pass: { id: 'pass-f', spent: 9.99 } })
  const f = stubFetch()
  try {
    await analyze(s.db, s.co, { scenarioRunId: s.runId, promptId: s.pid[0], passId: 'pass-f' })
    const resId = s.db.tables.fo_prompt_results[0].id
    // Two entries of an earlier pass: one from the (incomplete) diagnosis of this persona, one from an old rule.
    s.db.tables.fo_actions.push(
      { id: randomUUID(), company_id: s.co, key: 'agency_seo:rupert.localhost/investor-outreach-services', type: 'agency_seo', status: 'open', title: 'Rank it', what: 'x', evidence: [{ situation_id: s.sit, result_id: resId, prompt_id: s.pid[0], rung: 'not_retrieved', reason: 'C', line: 'x' }], spec: {} },
      { id: randomUUID(), company_id: s.co, key: 'new_article:theme:old rule', type: 'new_article', status: 'open', title: 'Old', what: 'x', evidence: [{ situation_id: s.sit, result_id: 'gone', prompt_id: s.pid[0], line: 'y' }], spec: {} },
    )
    const out = await writeActions(s.db, s.co, { situationId: s.sit, passId: 'pass-f' })
    const keys = s.db.tables.fo_actions.map((a) => a.key)
    assert.ok(keys.includes('agency_seo:rupert.localhost/investor-outreach-services'))
    assert.ok(!keys.includes('new_article:theme:old rule'))
    assert.match(out.overText, /Diagnosed with something skipped for the budget or the monthly cap: Cost/)
  } finally { f.restore() }
})

test('a kind the database does not accept yet is skipped and reported; the rest of the pass is written', async () => {
  const s = seed()
  const refuse = (table, op, row) => (table === 'fo_actions' && ['technical_fix', 'agency_seo'].includes(row?.type) ? { code: '23514', message: 'violates check constraint "fo_actions_type_check"' } : null)
  const db = fakeDb(s.db.tables, { refuse })
  const fresh = (key, type) => ({ key, type, worded: true, title: `T ${type}`, what: 'W', why: 'Y', points: [], searches: [], target: { url: '' }, evidence: [{ situation_id: s.sit, result_id: 'r', prompt_id: 'p', line: key }], spec: {} })
  const ops = [
    { op: 'insert', row: { company_id: s.co, key: 'technical_fix:x:robots', type: 'technical_fix', title: 'Fix', evidence: [], spec: {}, status: 'open' }, fresh: fresh('technical_fix:x:robots', 'technical_fix') },
    { op: 'insert', row: { company_id: s.co, key: 'new_article:theme:a b', type: 'new_article', title: 'Write', evidence: [], spec: {}, status: 'open' }, fresh: fresh('new_article:theme:a b', 'new_article') },
  ]
  const out = await applyActionWrites(db, s.co, s.sit, [], ops, 'now')
  assert.deepEqual(out.refused.map((x) => x.type), ['technical_fix'])
  assert.deepEqual(db.tables.fo_actions.map((a) => a.type), ['new_article'])
})

test('rank checks and pages loaded through a browser count against the monthly cap shared with Prompt Tests', async () => {
  const month = new Date().toISOString().slice(0, 7)
  const start = `${month}-01T00:00:00.000Z`
  const db = fakeDb({
    pt_runs: [{ company_id: 'co', ran_at: start, cost: 1 }],
    fo_runs: [{ company_id: 'co', ran_at: start, cost: 0.5 }],
    fo_scenario_runs: [
      { company_id: 'co', summary_at: new Date().toISOString(), summary_usage: { paid_by_month: { [month]: 0.25, '2020-01': 9 } } },
      { company_id: 'co', summary_at: '2020-01-05T00:00:00Z', summary_usage: { paid_by_month: { '2020-01': 7 } } },
    ],
  })
  assert.equal(await monthSpend(db, 'co'), 1.75)
})
