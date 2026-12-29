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
