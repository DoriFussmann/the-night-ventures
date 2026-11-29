import test from 'node:test'
import assert from 'node:assert/strict'
import { compareRuns, dueForRerun } from '../lib/fan-out/compare.js'
import { share } from '../lib/fan-out/score.js'

const brand = (id, name, own, x, n, rank, first = 0, rec = 0) => ({ id, name, own, rank, mentioned: share(x, n), first: share(first, n), recommended: share(rec, n), byType: { bare: share(Math.min(x, 30), 30), context: share(Math.max(0, x - 30), 30) } })
const prompt = (id, verdict, x, leader = '') => ({ promptId: id, label: `Bare ask ${id}`, text: `prompt ${id}`, runs: 10, verdict, own: { x, rank: verdict === 'first' ? 1 : 2 }, above: leader ? [{ name: leader }] : [] })
const scored = (model, brands, prompts, started) => ({ started_at: started, score: { runs: 60, model, brands, own: brands.find((b) => b.own) }, prompts })
const T0 = '2026-11-27T00:00:00Z'
const T1 = '2026-12-27T00:00:00Z'

test('the comparison shows each score with Baseline, now, change and verdict, the rank, and competitors beside us', () => {
  const before = scored('gpt-6', [brand('own', 'Rupert', true, 24, 60, 2, 10, 6), brand('riv', 'RivalCo', false, 40, 60, 1)], [], T0)
  const now = scored('gpt-6', [brand('own', 'Rupert', true, 42, 60, 1, 20, 12), brand('riv', 'RivalCo', false, 38, 60, 2)], [], T1)
  const c = compareRuns(before, now)
  const mentioned = c.scores.find((s) => s.label === 'Mentioned')
  assert.deepEqual([mentioned.before.pct, mentioned.now.pct, mentioned.change, mentioned.real], [40, 70, 30, true])
  assert.equal(c.scores.find((s) => s.label === 'Recommended').real, false) // +10 points: within noise
  assert.ok(c.scores.some((s) => s.label === 'Mentioned, bare prompts') && c.scores.some((s) => s.label === 'Mentioned, context prompts'))
  // Answers of one type only (prompts written from personas are all one type): no split by type.
  const one = (r) => ({ ...r, score: { ...r.score, own: { ...r.score.own, byType: { medium: r.score.own.mentioned } } } })
  assert.deepEqual(compareRuns(one(before), one(now)).scores.map((s) => s.label), ['Mentioned', 'First named', 'Recommended'])
  assert.equal(c.unit, 'prompt')
  assert.equal(compareRuns(before, { ...now, prompts: [{ ...prompt('1', 'first', 3), persona: 'cost', label: 'Cost' }] }).unit, 'persona')
  assert.deepEqual(c.rank, { before: 2, now: 1, of: 2 })
  assert.equal(c.brands.find((b) => b.name === 'RivalCo').real, false)
  assert.equal(c.modelChanged, false)
  assert.equal(compareRuns(before, { ...now, score: { ...now.score, model: 'gpt-7' } }).modelChanged, true)
  // A higher threshold from the admin turns the same change into noise.
  assert.equal(compareRuns(before, now, { points: 35 }).scores[0].real, false)
})

test('when competitors moved the same way as us, the comparison says so', () => {
  const before = scored('gpt-6', [brand('own', 'Rupert', true, 12, 60, 3), brand('a', 'A', false, 15, 60, 2), brand('b', 'B', false, 18, 60, 1)], [], T0)
  const now = scored('gpt-6', [brand('own', 'Rupert', true, 36, 60, 3), brand('a', 'A', false, 39, 60, 2), brand('b', 'B', false, 42, 60, 1)], [], T1)
  const c = compareRuns(before, now)
  assert.equal(c.together, true)
  assert.deepEqual(c.around.rose.map((x) => x.name), ['A', 'B'])
})

test('each prompt is compared with itself, with the actions marked done between the two Runs that came from it', () => {
  const brands = [brand('own', 'Rupert', true, 30, 60, 1)]
  const before = scored('gpt-6', brands, [prompt('1', 'behind', 0, 'RivalCo'), prompt('2', 'first', 9), prompt('3', 'behind', 3, 'RivalCo'), prompt('gone', 'first', 9)], T0)
  const now = scored('gpt-6', brands, [prompt('1', 'first', 8), prompt('2', 'behind', 7, 'RivalCo'), prompt('3', 'behind', 5, 'RivalCo'), prompt('new', 'first', 9)], T1)
  const actions = [
    { id: 'x', type: 'commercial_page', title: 'A page for warm intros', status: 'done', done_at: '2026-12-10T00:00:00Z', evidence: [{ prompt_id: '1' }, { prompt_id: '3' }] },
    { id: 'y', type: 'faq', title: 'Done before the Baseline', status: 'done', done_at: '2026-11-01T00:00:00Z', evidence: [{ prompt_id: '1' }] },
    { id: 'z', type: 'faq', title: 'Done after the later Run', status: 'done', done_at: '2027-01-05T00:00:00Z', evidence: [{ prompt_id: '1' }] },
    { id: 'o', type: 'faq', title: 'Still open', status: 'open', done_at: null, evidence: [{ prompt_id: '1' }] },
  ]
  const c = compareRuns(before, now, { actions })
  // Only prompts both Runs asked are compared.
  assert.deepEqual(c.prompts.map((p) => p.promptId), ['1', '2', '3'])
  const [one, two, three] = c.prompts
  assert.deepEqual([one.before.named.x, one.now.named.x, one.real, one.done.map((d) => d.title)], [0, 8, true, ['A page for warm intros']])
  assert.deepEqual([two.change, two.real, two.done], [-20, false, []]) // 9 to 7 of 10 is noise
  assert.deepEqual([three.change, three.real, three.done.length], [20, false, 1]) // 3 to 5 of 10 is noise too, even with an action done
  assert.deepEqual(c.around.won, [{ label: 'Bare ask 1' }])
  assert.deepEqual(c.around.lost, [{ label: 'Bare ask 2', leader: 'RivalCo' }])
})

test('the re-run reminder is due after a month', () => {
  const today = new Date('2026-12-28T00:00:00Z')
  assert.equal(dueForRerun('2026-11-27T00:00:00Z', 30, today), true)
  assert.equal(dueForRerun('2026-12-01T00:00:00Z', 30, today), false)
  assert.equal(dueForRerun(null, 30, today), false)
})
