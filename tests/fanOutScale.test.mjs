// The scale of Scenarios (lib/fan-out/scale.js): the points, a spot between two of them, the request that writes a
// Situation for the spot and its checked reply.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, placeholders } from '../lib/fan-out/core.js'
import { MIN_GAP, aimAt, aimOfScenario, aimRecord, buildBetweenPrompt, labelRows, openRange, parseBetween, scalePoints, snapTarget, targetIn } from '../lib/fan-out/scale.js'

const F1 = { id: 'a', code: 'F001', title: '1 | First-Time Founder Starting Out | Intent: Discovery', intent: 'discovery', description: 'I am raising my first round and have no investor contacts.' }
const F2 = { id: 'b', code: 'F002', title: 'Founder Deciding How to Begin', intent: 'decision', description: 'I do not know how founders find investors.' }
const F3 = { id: 'c', code: 'F003', title: 'Founder Choosing a Service', intent: 'decision', description: 'I want professional fundraising support from Acme, ideally for a fixed fee.' }
const F4 = { id: 'd', code: 'F004', title: 'Not run', intent: 'comparison', description: 'x', details: { scale: { target: 50, lower: { code: 'F002', pct: 6 }, upper: { code: 'F003', pct: 91 } } } }
const SCORES = { a: { x: 0, n: 90, pct: 0, margin: 3, seq: 2, at: '2026-12-26' }, b: { x: 5, n: 90, pct: 6, margin: 5, seq: 4 }, c: { x: 82, n: 90, pct: 91, margin: 6, seq: 5 } }
const scale = () => scalePoints([F3, F4, F1, F2], SCORES)

test('points are placed by % Named, lowest first; a Scenario without a finished Run is unplaced', () => {
  const { points, unplaced } = scale()
  assert.deepEqual(points.map((p) => [p.code, p.pct]), [['F001', 0], ['F002', 6], ['F003', 91]])
  assert.equal(points[0].title, 'First-Time Founder Starting Out')
  assert.deepEqual(unplaced.map((p) => p.code), ['F004'])
  assert.deepEqual(unplaced[0].aim, { target: 50, lower: { code: 'F002', pct: 6 }, upper: { code: 'F003', pct: 91 } })
  // A Run with no answer that returned does not place its Scenario.
  assert.equal(scalePoints([F1], { a: { x: 0, n: 0, pct: 0 } }).points.length, 0)
  assert.equal(aimOfScenario({ scale: { target: 'x' } }), null)
  assert.equal(aimOfScenario({ details: {} }), null)
  assert.equal(aimOfScenario({ scale: { target: 43 } }).target, 45)
})

test('targets move in broad steps and stay inside the gap they fall in', () => {
  const { points } = scale()
  assert.deepEqual([snapTarget(47), snapTarget('52.6'), snapTarget(-4), snapTarget(140), snapTarget(''), snapTarget(null), snapTarget('abc')], [45, 55, 0, 100, null, null, null])
  assert.deepEqual(openRange(points), { lo: 0, hi: 91 })
  assert.equal(openRange(points.slice(0, 1)), null)
  assert.equal(targetIn(points, 48.5), 50)
  assert.equal(targetIn(points, 7), 10) // never on the lower neighbor
  assert.equal(targetIn(points, 90.5), 90) // never on or above the upper neighbor
  assert.equal(targetIn(points, 300), 90)
  assert.equal(targetIn(points, 3), null) // F001 and F002 are 6 points apart: no room
  assert.equal(targetIn(points, NaN), null)
  assert.ok(MIN_GAP >= 10)
})

test('a spot has the nearest measured Scenario on each side, and says which it is closer to', () => {
  const { points } = scale()
  const a = aimAt(points, 20)
  assert.deepEqual([a.lower.code, a.upper.code, a.spot, a.target], ['F002', 'F003', 'low', 20])
  assert.equal(aimAt(points, 50).spot, 'mid')
  assert.equal(aimAt(points, 75).spot, 'high')
  assert.equal(aimAt(points, 5), null) // between F001 and F002: too close together
  assert.equal(aimAt(points, 95), null) // above the highest
  assert.equal(aimAt(points, 'x'), null)
  assert.equal(aimAt(points.slice(2), 50), null)
})

test('the request carries both neighbors with their shares and no brand name', () => {
  const { points } = scale()
  const spot = aimAt(points, 75)
  const aim = { ...spot, lower: { ...F2, ...spot.lower }, upper: { ...F3, ...spot.upper } }
  const req = buildBetweenPrompt({ aim, bank: [F1, { ...F4, title: 'Founder Comparing Acme' }], names: ['Acme'] })
  assert.match(req, /F002 · named in 5 of 90 answers \(6%\)/)
  assert.match(req, /F003 · named in 82 of 90 answers \(91%\)/)
  assert.match(req, /about 75% of answers\. That is close to the UPPER neighbor/)
  assert.match(req, /F001 · First-Time Founder Starting Out · Discovery/)
  assert.ok(!/Acme/.test(req) && /support from the company/.test(req))
  assert.ok(!/\{[a-z_]+\}/.test(req.replace(/\{"levers".*$/s, '')), 'every field is filled')
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_between), ['{lower}', '{upper}', '{target}', '{spot}', '{intents}', '{bank}'])
})

test('the reply is checked: Intent within the neighbors, brand names out, a Situation required', () => {
  const { points } = scale()
  const spot = aimAt(points, 75)
  const aim = { ...spot, lower: { ...F2, ...spot.lower }, upper: { ...F3, ...spot.upper } }
  const text = 'I am the founder of an early-stage startup raising a first round, and I want professional fundraising support like Acme offers.'
  const good = parseBetween(JSON.stringify({ levers: [{ lever: 'Fee model', lower: 'not stated', upper: 'fixed fee' }, { lever: '' }], description: text, intent: 'Decision', moved: ['No fee model stated', 'No fee model stated'], why: 'One lever below F003.' }), { aim, names: ['Acme'] })
  assert.equal(good.intent, 'decision')
  assert.equal(good.intentFixed, false)
  assert.ok(!/Acme/.test(good.description))
  assert.deepEqual(good.levers, [{ lever: 'Fee model', lower: 'not stated', upper: 'fixed fee' }])
  assert.deepEqual(good.moved, ['No fee model stated'])
  // Both neighbors are Decision: Discovery is outside them, so the nearer neighbor's Intent is used.
  const fixed = parseBetween(JSON.stringify({ description: text, intent: 'discovery' }), { aim })
  assert.deepEqual([fixed.intent, fixed.intentFixed], ['decision', true])
  // Between Discovery and Decision, Comparison stands.
  const wide = { ...aim, lower: { ...F1, pct: 0, x: 0, n: 90 } }
  assert.equal(parseBetween(JSON.stringify({ description: text, intent: 'comparison' }), { aim: wide }).intent, 'comparison')
  assert.throws(() => parseBetween(JSON.stringify({ description: 'Too short.', intent: 'decision' }), { aim }))
  assert.throws(() => parseBetween('not json', { aim }))
  const rec = aimRecord(aim, good, '2026-12-26T00:00:00Z')
  assert.deepEqual(rec, { target: 75, lower: { code: 'F002', pct: 6 }, upper: { code: 'F003', pct: 91 }, moved: ['No fee model stated'], why: 'One lever below F003.', at: '2026-12-26T00:00:00Z' })
  assert.deepEqual(aimOfScenario({ details: { scale: rec } }), { target: 75, lower: { code: 'F002', pct: 6 }, upper: { code: 'F003', pct: 91 } })
})

test('labels of points that sit close together take different rows', () => {
  assert.deepEqual(labelRows([{ pct: 0 }, { pct: 6 }, { pct: 8 }, { pct: 91 }]), [0, 1, 2, 0])
  assert.deepEqual(labelRows([{ pct: 0 }, { pct: 1 }, { pct: 2 }, { pct: 3 }]), [0, 1, 2, 2])
})
