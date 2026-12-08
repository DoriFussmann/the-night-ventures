import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bounceTone,
  buildCards,
  normalizeCampaignIds,
  normalizeUtmSource,
  rangeWindow,
  shapeCampaigns,
  shapeDaily,
  shapeInboxes,
  shapeSiteVisits,
  shapeSteps,
  shapeTotals,
  stepLabel,
} from '../lib/analytics/outreach.js'

const A = '019942fb-7278-768d-8148-8d9a988a2db2'
const B = '019942fb-7278-768d-8148-8d9b89f5bc64'
const NOW = new Date('2026-12-08T20:00:00Z')

test('rangeWindow: presets in UTC days with the window before', () => {
  assert.deepEqual(rangeWindow('today', NOW), { range: 'today', from: '2026-12-08', to: '2026-12-08', prevFrom: '2026-12-07', prevTo: '2026-12-07' })
  assert.deepEqual(rangeWindow('7', NOW), { range: '7', from: '2026-12-02', to: '2026-12-08', prevFrom: '2026-11-25', prevTo: '2026-12-01' })
  assert.deepEqual(rangeWindow('all', NOW), { range: 'all', from: null, to: '2026-12-08', prevFrom: null, prevTo: null })
  assert.equal(rangeWindow('nonsense', NOW).range, '7')
})

test('normalizeCampaignIds: string or list, deduped, lowercased; rejects junk', () => {
  assert.deepEqual(normalizeCampaignIds(`${A.toUpperCase()}, ${B}\n${A}`), [A, B])
  assert.deepEqual(normalizeCampaignIds([]), [])
  assert.throws(() => normalizeCampaignIds('abc'), /not an Instantly campaign ID/)
})

test('normalizeUtmSource: default and validation', () => {
  assert.equal(normalizeUtmSource(''), 'instantly')
  assert.equal(normalizeUtmSource(' Instantly '), 'instantly')
  assert.throws(() => normalizeUtmSource('a b'), /utm_source/)
})

test('shapeTotals: prefers per-step unique counts, sums arrays, delivered = sent − bounced', () => {
  const t = shapeTotals([
    { emails_sent_count: 100, bounced_count: 4, open_count_unique: 30, open_count_unique_by_step: 40, reply_count_unique: 3, reply_count: 5, total_meeting_booked: 1 },
    { emails_sent_count: 50, bounced_count: 1, open_count_unique: 10, reply_count_unique: 2 },
  ])
  assert.equal(t.sent, 150)
  assert.equal(t.delivered, 145)
  assert.equal(t.opened, 50)
  assert.equal(t.replied, 5)
  assert.equal(t.meetings, 1)
  assert.equal(shapeTotals({ emails_sent_count: 7 }).sent, 7)
  assert.equal(shapeTotals(null).sent, 0)
})

test('buildCards: rates of delivered, change vs before, bounce tone', () => {
  const now = shapeTotals({ emails_sent_count: 100, bounced_count: 5, open_count_unique_by_step: 38, reply_count_unique_by_step: 4 })
  const before = shapeTotals({ emails_sent_count: 50, bounced_count: 0, reply_count_unique_by_step: 2 })
  const c = buildCards(now, before)
  assert.equal(c.rates.delivered, 0.95)
  assert.equal(c.rates.opened, 38 / 95)
  assert.equal(c.change.sent, 1)
  assert.equal(c.change.replied, 1)
  assert.equal(c.bounceTone, 'bad')
  assert.equal(buildCards(now, null).change, null)
})

test('bounceTone: Rupert lines, judged from 30 sent', () => {
  assert.equal(bounceTone(5, 20), null)
  assert.equal(bounceTone(0, 100), 'ok')
  assert.equal(bounceTone(3, 100), 'warn')
  assert.equal(bounceTone(5, 100), 'bad')
})

test('shapeDaily: sums campaigns per day and fills empty days', () => {
  const rows = shapeDaily(
    [
      [{ date: '2026-12-07', sent: 40, unique_replies: 1 }],
      [{ date: '2026-12-07', sent: 10 }, { date: '2026-12-08', sent: 30, unique_opened: 5 }],
    ],
    { from: '2026-12-06', to: '2026-12-08' }
  )
  assert.deepEqual(rows.map((r) => [r.day, r.sent, r.replied]), [
    ['2026-12-06', 0, 0],
    ['2026-12-07', 50, 1],
    ['2026-12-08', 30, 0],
  ])
  const all = shapeDaily([[{ date: '2026-12-01', sent: 1 }, { date: '2026-12-03', sent: 2 }]], { from: null, to: '2026-12-08' })
  assert.deepEqual(all.map((r) => r.day), ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'])
  assert.deepEqual(shapeDaily([[]], { from: null, to: '2026-12-08' }), [])
})

test('shapeSteps: labels, 0-based steps shifted, variants only when A/B exists', () => {
  const one = shapeSteps([[{ step: '1', variant: '0', sent: 60, unique_opened: 30, unique_replies: 3 }, { step: '2', variant: '0', sent: 30 }]])
  assert.deepEqual(one.steps.map((s) => s.label), ['First email', 'Follow-up 1'])
  assert.equal(one.steps[0].replyRate, 0.05)
  assert.deepEqual(one.variants, [])
  const ab = shapeSteps([[{ step: '0', variant: '0', sent: 10 }, { step: '0', variant: '1', sent: 12 }, { step: '1', variant: '0', sent: 5 }]])
  assert.deepEqual(ab.steps.map((s) => [s.label, s.sent]), [['First email', 22], ['Follow-up 1', 5]])
  assert.deepEqual(ab.variants.map((v) => `${v.label} ${v.variantLabel}`), ['First email A', 'First email B', 'Follow-up 1 A'])
  assert.equal(stepLabel(3), 'Follow-up 2')
})

test('shapeCampaigns: keeps the chosen order, flags a missing campaign', () => {
  const rows = shapeCampaigns([{ campaign_id: B, campaign_name: 'Rupert Dec', campaign_status: 1, emails_sent_count: 90, bounced_count: 2 }], [A, B])
  assert.equal(rows[0].status, 'Not found')
  assert.equal(rows[1].name, 'Rupert Dec')
  assert.equal(rows[1].status, 'Active')
  assert.equal(rows[1].delivered, 88)
})

test('shapeInboxes: health tone from score and inbox placement', () => {
  const rows = shapeInboxes(['B@x.com', 'a@x.com', 'c@x.com'], {
    aggregate_data: { 'a@x.com': { health_score: 98, landed_inbox: 95, landed_spam: 5 }, 'b@x.com': { health_score: 60 } },
  })
  assert.deepEqual(rows.map((r) => [r.email, r.tone]), [['a@x.com', 'good'], ['b@x.com', 'warn'], ['c@x.com', 'muted']])
})

test('shapeSiteVisits: totals and tables by campaign and page', () => {
  const v = shapeSiteVisits([
    { dims: ['dec', '/'], metrics: [5, 3, 1] },
    { dims: ['dec', '/pricing'], metrics: [2, 2, 0] },
  ])
  assert.equal(v.sessions, 7)
  assert.equal(v.keyEvents, 1)
  assert.equal(v.campaigns[0].sessions, 7)
  assert.equal(v.pages[0].name, '/')
})

test('buildCards: no change shown for a running day', () => {
  const t = shapeTotals({ emails_sent_count: 10 })
  assert.equal(buildCards(t, shapeTotals({ emails_sent_count: 90 }), { partial: true }).change, null)
})
