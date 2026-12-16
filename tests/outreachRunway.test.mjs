import test from 'node:test'
import assert from 'node:assert/strict'
import { leadRunway, sendingWeekdays, RUNWAY_ALERT_DAYS } from '../lib/analytics/outreach.js'

const A = '019942fb-7278-768d-8148-8d9a988a2db2'
const B = '019942fb-7278-768d-8148-8d9b89f5bc64'
// A Wednesday.
const NOW = new Date('2026-12-16T18:00:00Z')
const row = (id, leads, contacted, status = 1, name = 'Rupert') => ({ campaign_id: id, campaign_name: name, campaign_status: status, leads_count: leads, contacted_count: contacted })
const inboxes = (n, limit = 30) => Array.from({ length: n }, (_, i) => ({ email: `i${i}@x.com`, daily_limit: limit }))
const detail = (n, extra = {}) => ({ daily_limit: 420, email_list: inboxes(n).map((a) => a.email), ...extra })

test('leads left, per day and days: the lower of the campaign limit and the inboxes', () => {
  const r = leadRunway({ rows: [row(A, 5000, 1564)], ids: [A], details: [detail(13)], accounts: inboxes(13), now: NOW })
  assert.equal(r.left, 3436)
  assert.equal(r.perDay, 390) // 13 inboxes x 30, under the campaign's 420
  assert.equal(r.campaigns[0].campaignLimit, 420)
  assert.equal(r.campaigns[0].inboxLimit, 390)
  assert.ok(Math.abs(r.days - 3436 / 390) < 1e-9)
  assert.equal(r.alert, false)
  // 9 sending days from Wed Dec 16, weekdays only: 16,17,18,21,22,23,24,25,28.
  assert.equal(r.lastDay, '2026-12-28')
  assert.equal(r.alertDays, RUNWAY_ALERT_DAYS)
})

test('alerts at three sending days or fewer, not above', () => {
  const at = leadRunway({ rows: [row(A, 2000, 2000 - 1260)], ids: [A], details: [detail(14)], accounts: inboxes(14), now: NOW })
  assert.equal(at.perDay, 420)
  assert.equal(at.days, 3)
  assert.equal(at.alert, true)
  assert.equal(at.lastDay, '2026-12-18')
  const above = leadRunway({ rows: [row(A, 2000, 2000 - 1261)], ids: [A], details: [detail(14)], accounts: inboxes(14), now: NOW })
  assert.equal(above.alert, false)
  // Over a weekend: 4 sending days from Wednesday end on Monday.
  assert.equal(above.lastDay, '2026-12-21')
})

test('a campaign that ran dry alerts, Completed included; a paused one never does', () => {
  const dry = leadRunway({ rows: [row(A, 900, 900, 3)], ids: [A], details: [detail(14)], accounts: inboxes(14), now: NOW })
  assert.equal(dry.left, 0)
  assert.equal(dry.days, 0)
  assert.equal(dry.alert, true)
  assert.equal(dry.lastDay, null)
  const paused = leadRunway({ rows: [row(A, 900, 890, 2)], ids: [A], details: [detail(14)], accounts: inboxes(14), now: NOW })
  assert.equal(paused.left, 10)
  assert.equal(paused.alert, false)
  assert.equal(paused.days, null)
  assert.equal(paused.perDay, null)
  assert.equal(paused.campaigns[0].status, 'Paused')
})

test('no plan known: leads left still shown, no days and no alert', () => {
  const r = leadRunway({ rows: [row(A, 100, 40)], ids: [A], details: [null], accounts: null, now: NOW })
  assert.equal(r.left, 60)
  assert.equal(r.days, null)
  assert.equal(r.alert, false)
})

test('inbox limits: all must be known for the sum; otherwise the campaign limit stands', () => {
  // One of the campaign's inboxes is missing from the list: the sum would be too low.
  const r = leadRunway({ rows: [row(A, 5000, 0)], ids: [A], details: [detail(13)], accounts: inboxes(12), now: NOW })
  assert.equal(r.campaigns[0].inboxLimit, null)
  assert.equal(r.perDay, 420)
  // Inboxes not read at all.
  assert.equal(leadRunway({ rows: [row(A, 5000, 0)], ids: [A], details: [detail(13)], accounts: null, now: NOW }).perDay, 420)
  // Addresses are matched whatever their case; a cap on new leads a day is the lowest.
  const d = { daily_limit: 420, daily_max_leads: 100, email_list: ['I0@X.com '] }
  const capped = leadRunway({ rows: [row(A, 5000, 0)], ids: [A], details: [d], accounts: inboxes(1, 250), now: NOW })
  assert.equal(capped.campaigns[0].inboxLimit, 250)
  assert.equal(capped.perDay, 100)
})

test('several campaigns: leads add up, the one that runs dry first speaks', () => {
  const r = leadRunway({
    rows: [row(A, 5000, 1000, 1, 'Big'), row(B, 300, 200, 1, 'Small')],
    ids: [A, B],
    details: [{ daily_limit: 400 }, { daily_limit: 50 }],
    accounts: null,
    now: NOW,
  })
  assert.equal(r.left, 4100)
  assert.equal(r.perDay, 450)
  assert.equal(r.days, 2)
  assert.equal(r.alert, true)
  assert.equal(r.campaigns[0].alert, false)
  assert.equal(r.campaigns[1].alert, true)
})

test('a campaign Instantly did not return is listed as not found and counts for nothing', () => {
  const r = leadRunway({ rows: [row(A, 100, 0)], ids: [A, B], details: [{ daily_limit: 10 }, null], accounts: null, now: NOW })
  assert.equal(r.campaigns[1].found, false)
  assert.equal(r.left, 100)
  // contacted above leads never goes negative; an empty answer gives nothing.
  assert.equal(leadRunway({ rows: [row(A, 10, 25)], ids: [A], details: [{ daily_limit: 10 }], now: NOW }).left, 0)
  assert.deepEqual(leadRunway({ rows: null, ids: [], now: NOW }).campaigns, [])
})

test('follow-ups and sending days come from the campaign', () => {
  const one = { daily_limit: 10, sequences: [{ steps: [{}] }] }
  const three = { daily_limit: 10, sequences: [{ steps: [{}, {}, {}] }] }
  assert.equal(leadRunway({ rows: [row(A, 100, 0)], ids: [A], details: [one], now: NOW }).campaigns[0].followUps, false)
  assert.equal(leadRunway({ rows: [row(A, 100, 0)], ids: [A], details: [three], now: NOW }).campaigns[0].followUps, true)
  assert.equal(leadRunway({ rows: [row(A, 100, 0)], ids: [A], details: [{ daily_limit: 10 }], now: NOW }).campaigns[0].followUps, null)
  assert.deepEqual(sendingWeekdays(null), [1, 2, 3, 4, 5])
  assert.deepEqual(sendingWeekdays({ campaign_schedule: { schedules: [{ days: { 0: false, 1: true, 2: true, 6: true } }] } }), [1, 2, 6])
  assert.deepEqual(sendingWeekdays({ campaign_schedule: { schedules: [{ days: {} }] } }), [1, 2, 3, 4, 5])
  // Every day: 3 days from Wednesday end on Friday; weekdays only would be the same, 4 days differ.
  const daily = { daily_limit: 10, campaign_schedule: { schedules: [{ days: { 0: true, 1: true, 2: true, 3: true, 4: true, 5: true, 6: true } }] } }
  assert.equal(leadRunway({ rows: [row(A, 40, 0)], ids: [A], details: [daily], now: NOW }).lastDay, '2026-12-19')
})
