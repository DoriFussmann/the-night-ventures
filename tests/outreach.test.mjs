import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bounceTone,
  buildCards,
  CUMULATIVE_MAX_DAYS,
  cumulativeCapped,
  cumulativeFrom,
  labelEvery,
  withCumulative,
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
  assert.deepEqual(rangeWindow('28', NOW), { range: '28', from: '2026-11-11', to: '2026-12-08', prevFrom: '2026-10-14', prevTo: '2026-11-10' })
  assert.equal(rangeWindow('90', NOW).from, '2026-09-10')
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

import {
  bookingSource,
  bookingStatus,
  companyDomain,
  eventTypesOf,
  mergeEventTypes,
  filterEventTypes,
  normalizeEventTypes,
  shapeBookings,
} from '../lib/analytics/outreach.js'

const booking = (over) => ({
  uid: 'u1',
  status: 'accepted',
  title: 'Call',
  eventType: { slug: '30min' },
  createdAt: '2026-12-07T10:00:00Z',
  start: '2026-12-10T16:00:00Z',
  end: '2026-12-10T16:30:00Z',
  attendees: [{ name: 'Ana', email: 'Ana@Acme.io' }],
  ...over,
})

test('bookingStatus: upcoming, held, no-show, cancelled, rescheduled', () => {
  assert.equal(bookingStatus(booking(), NOW), 'Upcoming')
  assert.equal(bookingStatus(booking({ end: '2026-12-01T10:00:00Z' }), NOW), 'Held')
  assert.equal(bookingStatus(booking({ end: '2026-12-01T10:00:00Z', attendees: [{ email: 'a@b.c', absent: true }] }), NOW), 'No-show')
  assert.equal(bookingStatus(booking({ status: 'cancelled' }), NOW), 'Cancelled')
  assert.equal(bookingStatus(booking({ rescheduledToUid: 'u2' }), NOW), 'Rescheduled')
})

test('bookingSource: metadata src wins, hidden utm field as fallback', () => {
  assert.equal(bookingSource({ metadata: { src: 'Instantly' } }).source, 'instantly')
  assert.equal(bookingSource({ bookingFieldsResponses: { utm_source: { value: 'instantly' } } }).source, 'instantly')
  assert.equal(bookingSource({}).source, '')
})

test('companyDomain: free mail says nothing', () => {
  assert.equal(companyDomain('x@Acme.io'), 'acme.io')
  assert.equal(companyDomain('x@gmail.com'), '')
})

test('normalizeEventTypes and filters', () => {
  assert.deepEqual(normalizeEventTypes('30min, 15MIN'), ['30min', '15min'])
  assert.throws(() => normalizeEventTypes('a b/c'), /event type/)
  const list = [booking(), booking({ uid: 'u2', eventType: { slug: 'other' } })]
  assert.equal(filterEventTypes(list, ['30min']).length, 1)
  assert.equal(filterEventTypes(list, []).length, 2)
  assert.deepEqual(eventTypesOf(list).map((e) => e.slug), ['30min', 'other'])
})

test('shapeBookings: matches by lead address, company domain, link; counts skip cancelled and rescheduled', () => {
  const list = [
    booking(),
    booking({ uid: 'u2', attendees: [{ name: 'Bo', email: 'bo@acme.io' }] }),
    booking({ uid: 'u3', attendees: [{ name: 'Cy', email: 'cy@gmail.com' }], metadata: { src: 'instantly' } }),
    booking({ uid: 'u4', attendees: [{ name: 'Di', email: 'di@other.com' }] }),
    booking({ uid: 'u5', status: 'cancelled' }),
    booking({ uid: 'u6', rescheduledToUid: 'u1' }),
  ]
  const leads = { emails: new Set(['ana@acme.io']), domains: new Set(['acme.io']) }
  const out = shapeBookings(list, leads, 'instantly', NOW)
  const byUid = Object.fromEntries(out.rows.map((r) => [r.uid, r.match]))
  assert.equal(byUid.u1, 'Lead in campaign')
  assert.equal(byUid.u2, 'Same company as a lead')
  assert.equal(byUid.u3, 'Link from email')
  assert.equal(byUid.u4, '')
  assert.equal(out.all.total, 4)
  assert.equal(out.fromEmail.total, 3)
  assert.equal(out.cancelled, 1)
})

test('mergeEventTypes: real titles, unbooked types listed, slug-only ones kept', () => {
  const merged = mergeEventTypes(
    [{ slug: 'Free-Consult', title: ' Free Consultation Call ' }, { slug: 'intro', title: '' }, { slug: '' }],
    [{ slug: 'free-consult', title: 'free consult', count: 4 }, { slug: 'old', title: 'old', count: 1 }]
  )
  assert.deepEqual(merged, [
    { slug: 'free-consult', title: 'Free Consultation Call', count: 4 },
    { slug: 'old', title: 'old', count: 1 },
    { slug: 'intro', title: 'intro', count: 0 },
  ])
  assert.deepEqual(mergeEventTypes(null, []), [])
})

test('companyDomain: regional and ISP mail says nothing either', () => {
  for (const d of ['yahoo.co.uk', 'hotmail.fr', 'gmx.de', 'mail.ru', 'web.de', 'comcast.net', 'btinternet.com', 'qq.com']) {
    assert.equal(companyDomain(`x@${d}`), '', d)
  }
  assert.equal(companyDomain('x@acme.co.uk'), 'acme.co.uk')
})

test('withCumulative: totals from the campaign start, not the range start', () => {
  const all = [
    { day: '2026-12-01', sent: 10, replied: 1 },
    { day: '2026-12-02', sent: 0, replied: 0 },
    { day: '2026-12-03', sent: 20, replied: 1 },
    { day: '2026-12-05', sent: 10, replied: 2 },
  ]
  const range = [{ day: '2026-12-04', sent: 0 }, { day: '2026-12-05', sent: 10 }, { day: '2026-12-06', sent: 0 }]
  const out = withCumulative(range, [...all].reverse())
  assert.deepEqual(
    out.map((r) => [r.day, r.cumSent, r.cumReplied]),
    [
      ['2026-12-04', 30, 2],
      ['2026-12-05', 40, 4],
      ['2026-12-06', 40, 4],
    ]
  )
  assert.equal(out[1].cumRate, 0.1)
  assert.equal(out[1].sent, 10, 'range fields kept')
  assert.equal(withCumulative([{ day: '2026-11-30' }], all)[0].cumRate, null, 'nothing sent yet')
})

test('cumulativeFrom / cumulativeCapped: 365 days back at most', () => {
  assert.equal(CUMULATIVE_MAX_DAYS, 365)
  assert.equal(cumulativeFrom('2026-12-08'), '2025-12-09')
  const from = '2025-12-09'
  assert.equal(cumulativeCapped(['2026-01-05', ''], [], from), false)
  assert.equal(cumulativeCapped(['2025-06-01', '2026-01-05'], [], from), true)
  // Creation dates unknown: capped when sending already ran on the first day read.
  assert.equal(cumulativeCapped(['', ''], [{ day: from, sent: 3 }], from), true)
  assert.equal(cumulativeCapped([], [{ day: from, sent: 0 }, { day: '2026-02-01', sent: 3 }], from), false)
})

test('labelEvery: all up to 14 points, else every Nth counted back from the latest', () => {
  const seven = labelEvery(7)
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(seven), [true, true, true, true, true, true, true])
  const fourteen = labelEvery(14)
  assert.equal(Array.from({ length: 14 }, (_, i) => i).filter(fourteen).length, 14)
  const thirty = labelEvery(30)
  const shown = Array.from({ length: 30 }, (_, i) => i).filter(thirty)
  assert.equal(shown.length, 10)
  assert.equal(shown[shown.length - 1], 29)
  assert.ok(shown.every((i, k) => k === 0 || i - shown[k - 1] === 3))
  const year = labelEvery(365)
  assert.ok(Array.from({ length: 365 }, (_, i) => i).filter(year).length <= 14)
  assert.equal(labelEvery(30)(30), false)
  assert.equal(labelEvery(0)(0), false)
})
