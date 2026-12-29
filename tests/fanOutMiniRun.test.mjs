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
  assert.match(src, /if \(latest\.mini\) throw new HttpError\('The latest Run of this Scenario is a mini run/)
  assert.match(src, /if \(!r\.mini && !latest\.has\(r\.situation_id\)\) latest\.set/)
  assert.match(src, /\.in\('status', \['done', 'stopped'\]\)\.eq\('mini', false\)/)
})
