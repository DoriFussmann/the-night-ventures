import test from 'node:test'
import assert from 'node:assert/strict'
import { freshness, freshenAnalytics, _forgetTried, AI_OLD_AFTER_MS } from '../lib/analytics/freshness.js'

const NOW = Date.parse('2026-12-30T12:00:00Z')
const ago = (h) => new Date(NOW - h * 3_600_000).toISOString()

test('freshness: never, just now, hours, days; out of date after 20 hours', () => {
  assert.deepEqual(freshness(null, NOW), { never: true, stale: true, ageMs: null, age: 'never' })
  assert.deepEqual([freshness(ago(0.5), NOW).age, freshness(ago(0.5), NOW).stale], ['just now', false])
  assert.deepEqual([freshness(ago(3), NOW).age, freshness(ago(19), NOW).stale], ['3 hours ago', false])
  assert.deepEqual([freshness(ago(21), NOW).age, freshness(ago(21), NOW).stale], ['21 hours ago', true])
  assert.deepEqual([freshness(ago(50), NOW).age, freshness(ago(50), NOW).stale], ['2 days ago', true])
  assert.equal(freshness(ago(24 * 6), NOW, AI_OLD_AFTER_MS).stale, false)
  assert.equal(freshness(ago(24 * 8), NOW, AI_OLD_AFTER_MS).stale, true)
})

const db = (row, error = null) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error }) }) }) }) })

test('freshenAnalytics pulls only when the data is out of date, never the paid check, and never throws', async () => {
  _forgetTried()
  const calls = []
  const sync = async (s, id, o) => { calls.push([id, o]) }
  assert.equal(await freshenAnalytics(db({ synced_at: ago(2) }), 'a', { sync, now: NOW }), 'fresh')
  assert.equal(await freshenAnalytics(db(null), 'b', { sync, now: NOW }), 'skipped')
  assert.equal(calls.length, 0)
  assert.equal(await freshenAnalytics(db({ synced_at: ago(48) }), 'c', { sync, now: NOW }), 'refreshed')
  assert.deepEqual(calls, [['c', { ai: false }]])
  // Tried a moment ago and still out of date (the pull failed): not tried again right away.
  assert.equal(await freshenAnalytics(db({ synced_at: ago(48) }), 'c', { sync, now: NOW + 1000 }), 'skipped')
  assert.equal(await freshenAnalytics(db({ synced_at: ago(48) }), 'd', { sync: async () => { throw new Error('no') }, now: NOW }), 'failed')
  assert.equal(await freshenAnalytics(db({ synced_at: ago(48) }), 'e', { sync: () => new Promise(() => {}), now: NOW, capMs: 20 }), 'failed')
  assert.equal(await freshenAnalytics(db(null, { message: 'x' }), 'f', { sync, now: NOW }), 'failed')
})
