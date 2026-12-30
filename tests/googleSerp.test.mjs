import test from 'node:test'
import assert from 'node:assert/strict'
import { googleSerp, worthPlainRetry, RESOLVED_MS, PLAIN_MS, PLAIN_TRIES } from '../lib/serp/googleSerp.js'

const ok = (extra = {}) => ({ ok: true, cost: 0.002, result: [{ items: [{ type: 'organic', url: 'https://a.com/x' }] }], error: null, ...extra })
const fail = (error, extra = {}) => ({ ok: false, cost: 0, result: [], error, ...extra })
const PATH = '/v3/serp/google/organic/live/regular'
const TASK = { keyword: 'fixed fee fundraising', location_code: 2840, language_code: 'en', depth: 20 }

test('a reply with the links followed is kept, one request', async () => {
  const sent = []
  const res = await googleSerp(async (path, o) => { sent.push(o); return ok() }, PATH, TASK)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].task.resolve_goto_urls, true)
  assert.equal(sent[0].timeoutMs, RESOLVED_MS)
  assert.equal(res.ok, true)
  assert.equal(res.unresolved, undefined)
})

for (const reason of ['DataForSEO request timed out', 'Internal SE Server Error.']) {
  test(`"${reason}" is asked again without following the links`, async () => {
    const sent = []
    const res = await googleSerp(async (path, o) => { sent.push(o); return sent.length === 1 ? fail(reason, { cost: 0.001 }) : ok() }, PATH, TASK)
    assert.equal(sent.length, 2)
    assert.equal(sent[1].task.resolve_goto_urls, false)
    assert.equal(sent[1].task.keyword, TASK.keyword)
    assert.equal(sent[1].timeoutMs, PLAIN_MS)
    assert.equal(res.ok, true)
    assert.equal(res.unresolved, true)
    assert.equal(Math.round(res.cost * 1000), 3) // both tries are paid for
  })
}

test('a search with no results, a partial reply and a bad request are not asked again', async () => {
  for (const reason of ['No Search Results.', 'Partial results: page 2 failed', 'Invalid Field: keyword', 'Payment Required']) {
    let n = 0
    const res = await googleSerp(async () => { n += 1; return fail(reason) }, PATH, TASK)
    assert.equal(n, 1, reason)
    assert.equal(res.error, reason)
  }
})

test('both tries failing says both reasons and stays a failure', async () => {
  const res = await googleSerp(async (path, o) => fail(o.task.resolve_goto_urls ? 'DataForSEO request timed out' : 'Internal SE Server Error.'), PATH, TASK)
  assert.equal(res.ok, false)
  assert.match(res.error, /timed out; without following links: Internal SE/)
})

test('a call that throws is a failure, never an exception', async () => {
  let n = 0
  const res = await googleSerp(async () => { n += 1; if (n === 1) throw new Error('fetch failed'); return ok() }, PATH, TASK)
  assert.equal(res.ok, true)
  assert.equal(res.unresolved, true)
})

test('worthPlainRetry', () => {
  assert.equal(worthPlainRetry(ok()), false)
  assert.equal(worthPlainRetry(null), false)
  assert.equal(worthPlainRetry(fail('DataForSEO HTTP 502')), true)
})

test('the plain request is tried again when the search engine fails again, and stops at the limit', async () => {
  let n = 0
  const res = await googleSerp(async () => { n += 1; return n < 3 ? fail('Internal SE Server Error.') : ok() }, PATH, TASK)
  assert.equal(n, 3)
  assert.equal(res.ok, true)
  assert.equal(res.unresolved, true)
  n = 0
  const dead = await googleSerp(async () => { n += 1; return fail('Internal SE Server Error.') }, PATH, TASK)
  assert.equal(n, 1 + PLAIN_TRIES)
  assert.equal(dead.ok, false)
  assert.equal(dead.error, 'Internal SE Server Error.')
})

test('resolveThenPlain: a caller with its own request function gets the same order of tries', async () => {
  const { resolveThenPlain } = await import('../lib/serp/googleSerp.js')
  const errorOf = (r) => (r.available ? '' : r.reason)
  let seen = []
  let out = await resolveThenPlain(async (resolve) => { seen.push(resolve); return { available: true } }, { errorOf })
  assert.deepEqual([seen, out.unresolved], [[true], false])
  seen = []
  out = await resolveThenPlain(async (resolve) => { seen.push(resolve); return resolve ? { available: false, reason: 'DataForSEO request timed out' } : { available: true } }, { errorOf })
  assert.deepEqual([seen, out.unresolved, out.result.available], [[true, false], true, true])
  seen = []
  out = await resolveThenPlain(async (resolve) => { seen.push(resolve); return { available: false, reason: 'Internal SE Server Error.' } }, { errorOf, tries: 2, pauseMs: 1 })
  assert.deepEqual([seen, out.result.available], [[true, false, false], false])
  seen = []
  out = await resolveThenPlain(async (resolve) => { seen.push(resolve); return { available: false, reason: 'No Search Results.' } }, { errorOf })
  assert.deepEqual(seen, [true])
})
