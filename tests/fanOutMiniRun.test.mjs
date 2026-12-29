// A mini run (CEO, 2026-12-28): every prompt once, named as one, never the Baseline.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('a mini run is named as one, in the page and in the report', () => {
  // The page's runName lives in a .jsx file the test runner cannot load: the rule is read from the source.
  assert.match(read('../src/pages/tools/fanOut/Score.jsx'), /return run\.baseline \? "Baseline" : run\.mini \? `Mini run \$\{run\.seq\}` : `Run \$\{run\.seq\}`;/)
  assert.match(read('../lib/fan-out/report.js'), /run\.id === baselineId \? 'Baseline' : run\.mini \? `Mini run \$\{run\.seq\}` : `Run \$\{run\.seq\}`/)
})

test('the server keeps a mini run out of the Baseline, the scale, the keywords and the actions', () => {
  // The handler reaches the network and the database; these are the lines that carry the rule.
  const src = read('../lib/fan-out/handler.js')
  assert.match(src, /const runsPer = mini \? 1 : /)
  assert.match(src, /if \(mini\) return \{ capReached: false, run: made, situation: await saveSituation\(supabase, situation\.id, \{ step: 'run' \}\) \}/)
  // Actions, the guardrail's winning pages and the stale mark all read the latest full Run; a mini run is not read.
  assert.match(src, /const latest = \(lastRuns \|\| \[\]\)\.find\(\(r\) => !r\.mini\) \|\| null/)
  assert.match(src, /for \(const r of data \|\| \[\]\) if \(!r\.mini && !latest\.has\(r\.situation_id\)\) latest\.set/)
  assert.match(src, /\.then\(\(r\) => \(\{ \.\.\.r, data: \(r\.data \|\| \[\]\)\.filter\(\(x\) => !x\.mini\) \}\)\)/)
  assert.match(src, /if \(run\.mini\) throw new HttpError\('A mini run is a quick look and is not read/)
  assert.match(src, /const keep = new Set\(\[\.\.\.full\.slice\(-SCORED_RUNS\), \.\.\.minis\.slice\(-2\)\]/)
  assert.match(src, /if \(!r\.mini && !latest\.has\(r\.situation_id\)\) latest\.set/)
})

test('Gemini: a mini run is never its baseline and is not diagnosed', async () => {
  const { fakeDb } = await import('./fixtures/fanOutFakeDb.mjs')
  const { engineSummary } = await import('../lib/fan-out/engines.js')
  const S = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', P = '11111111-1111-4111-8111-111111111111'
  const mini = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', situation_id: S, seq: 1, mini: true, status: 'done' }
  const full = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', situation_id: S, seq: 2, mini: false, status: 'done' }
  const row = (run) => ({ scenario_run_id: run.id, situation_id: S, engine: 'gemini', prompt_id: P, run_no: 1, status: 'ok', model: 'm', answer: 'Use Waveup.', cited: [{ url: 'https://x.example/a', domain: 'x.example' }], mention_labels: {} })
  const db = fakeDb({
    fo_scenario_runs: [mini, full], fo_situations: [{ id: S, baseline_run_id: null }],
    fo_runs: [mini, full].map((r) => ({ scenario_run_id: r.id, prompt_id: P, run_no: 1, status: 'ok', answer: '', cited: [] })),
    fo_prompts: [{ id: P, prompt: 'p', persona: 'cost', sort: 0 }],
    pt_brands: [{ id: 'b0', company_id: C, name: 'Rupert', is_own: true, domains: ['heyrupert.com'], name_patterns: ['Rupert'], exclude_patterns: [] }],
    fo_engine_runs: [row(mini), row(full)], fo_engine_searches: [], fo_engine_serps: [],
  })
  const m = await engineSummary(db, C, mini)
  assert.deepEqual([m.mini, m.diagnosis, m.isBaseline, m.counts.answers], [true, [], false, 1])
  const f = await engineSummary(db, C, full)
  // The full Run is Gemini's baseline although the mini run before it has Gemini answers too.
  assert.deepEqual([f.mini, f.isBaseline, f.baseline, f.diagnosis.length], [false, true, null, 1])
})

test('the latest full Run: a mini run made since is never it', async () => {
  const { latestFullRun } = await import('../lib/fan-out/core.js')
  const full = { id: 'f', seq: 1 }, mini = { id: 'm', seq: 2, mini: true }
  assert.equal(latestFullRun([full, mini]), full)
  assert.equal(latestFullRun([full, mini, { id: 'f2', seq: 3, mini: false }]).id, 'f2')
  assert.equal(latestFullRun([mini]), null)
  assert.equal(latestFullRun(undefined), null)
})

test('Gemini on a mini run stops at the answers: no likely searches, no Google checks, and it is still labeled', async () => {
  const { fakeDb } = await import('./fixtures/fanOutFakeDb.mjs')
  const { engineStatus, engineStep } = await import('../lib/fan-out/engines.js')
  const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', P = '11111111-1111-4111-8111-111111111111'
  const run = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', situation_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', mini: true, status: 'done' }
  const tables = { fo_runs: [{ scenario_run_id: run.id, prompt_id: P, run_no: 1, status: 'ok' }], fo_prompts: [{ id: P, prompt: 'p', persona: 'cost', sort: 0 }], fo_engine_runs: [], fo_engine_searches: [], fo_engine_serps: [] }
  const db = fakeDb(tables)
  let paid = 0
  const deps = { settings: {}, geminiKey: 'k', fetch: async () => { throw new Error('the API is not asked on a mini run') }, dispatch: null, dfsCall: async (path) => { paid += 1; assert.match(path, /llm_scraper/); return { ok: true, cost: 0.004, result: [{ model: 'm', markdown: 'An answer.', sources: [], items: [{ type: 'gemini_text', markdown: 'An answer.' }] }] } } }
  const before = await engineStatus(db, C, run)
  assert.deepEqual([before.mini, before.captures.planned, before.searches.planned, before.estCost, before.labelReady, before.done], [true, 1, 0, 0.004, false, false])
  const out = await engineStep(db, C, run, { captures: before.captures.left, searches: [P], serps: ['x'] }, deps)
  assert.deepEqual([out.did, out.status.labelReady, out.status.searches.ready, out.status.serps.ready, out.status.done, paid], [{ captures: 1, searches: 0, serps: 0 }, true, false, false, true, 1])
  assert.deepEqual((await engineStep(db, C, run, { searches: [P], serps: ['x'] }, deps)).did, { captures: 0, searches: 0, serps: 0 })
})
