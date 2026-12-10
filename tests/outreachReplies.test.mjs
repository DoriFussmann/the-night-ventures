import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ALERT_LIST_MAX,
  ALERT_OVERLAP_MS,
  addressOf,
  alertWindowStart,
  bodyText,
  buildAlertEmail,
  clip,
  escapeHtml,
  htmlToText,
  isRealReply,
  keepReplies,
  normalizeAlertEmail,
  normalizeCursor,
  pickAlerts,
  retrySeconds,
  shapeReply,
  shapeThread,
  sortReplies,
} from '../lib/analytics/outreachReplies.js'

const MINE = '019942fb-7278-768d-8148-8d9a988a2db2'
const OTHER = '019942fb-7278-768d-8148-8d9b89f5bc64'

const email = (over = {}) => ({
  id: 'e1',
  thread_id: 't1',
  campaign_id: MINE,
  ue_type: 2,
  subject: 'Re: Quick question',
  from_address_email: 'Ada Lovelace <Ada@Acme.com>',
  to_address_email_list: 'sales@send.co',
  lead: 'ada@acme.com',
  eaccount: 'Sales@send.co',
  content_preview: 'Sounds good, let us talk',
  timestamp_created: '2026-12-09T10:00:00.000Z',
  timestamp_email: '2026-12-09T09:59:00.000Z',
  is_unread: 1,
  is_auto_reply: 0,
  ai_interest_value: 0.8,
  ...over,
})

test('shapeReply: the row the list shows', () => {
  const r = shapeReply(email())
  assert.deepEqual(r, {
    id: 'e1',
    threadId: 't1',
    campaignId: MINE,
    from: 'ada@acme.com',
    lead: 'ada@acme.com',
    inbox: 'sales@send.co',
    subject: 'Re: Quick question',
    preview: 'Sounds good, let us talk',
    at: '2026-12-09T10:00:00.000Z',
    unread: true,
    auto: false,
    interest: 0.8,
  })
  const r2 = shapeReply(email({ is_unread: 0, is_auto_reply: 1, ai_interest_value: null, timestamp_created: null }))
  assert.equal(r2.unread, false)
  assert.equal(r2.auto, true)
  assert.equal(r2.interest, null)
  assert.equal(r2.at, '2026-12-09T09:59:00.000Z')
})

test('shapeReply: preview is one line, cut to 400 characters', () => {
  const r = shapeReply(email({ content_preview: `line one\n\nline two ${'x'.repeat(600)}` }))
  assert.ok(r.preview.startsWith('line one line two'))
  assert.equal(r.preview.length, 400)
  assert.ok(r.preview.endsWith('…'))
})

test('keepReplies: only received mail of the saved campaigns', () => {
  const items = [
    email({ id: 'a' }),
    email({ id: 'b', campaign_id: OTHER }),
    email({ id: 'c', ue_type: 1 }),
    email({ id: 'd', campaign_id: undefined }),
    email({ id: 'e', campaign_id: MINE.toUpperCase() }),
    email({ id: '' }),
  ]
  const { kept, unplaced, untyped } = keepReplies(items, [MINE])
  assert.deepEqual(
    kept.map((e) => e.id),
    ['a', 'e']
  )
  assert.equal(unplaced, false)
  assert.equal(untyped, false)
})

test('keepReplies: fails closed when no email says its campaign or type', () => {
  const noCampaign = keepReplies([email({ campaign_id: undefined }), email({ id: 'x', campaign_id: '' })], [MINE])
  assert.equal(noCampaign.kept.length, 0)
  assert.equal(noCampaign.unplaced, true)
  const noType = keepReplies([email({ ue_type: undefined })], [MINE])
  assert.equal(noType.kept.length, 0)
  assert.equal(noType.untyped, true)
  // Another company's campaign only: placed, just not ours.
  const others = keepReplies([email({ campaign_id: OTHER })], [MINE])
  assert.deepEqual(others, { kept: [], unplaced: false, untyped: false })
  assert.deepEqual(keepReplies([], [MINE]), { kept: [], unplaced: false, untyped: false })
  assert.equal(keepReplies([email()], []).kept.length, 0)
})

test('isRealReply / sortReplies', () => {
  assert.equal(isRealReply({ auto: false }), true)
  assert.equal(isRealReply({ auto: true }), false)
  const sorted = sortReplies([
    { id: 'b', at: '2026-12-01T00:00:00.000Z' },
    { id: 'a', at: '2026-12-03T00:00:00.000Z' },
    { id: 'c', at: '2026-12-01T00:00:00.000Z' },
  ])
  assert.deepEqual(
    sorted.map((r) => r.id),
    ['a', 'b', 'c']
  )
})

test('pickAlerts: real replies in the window, newest first, once each', () => {
  const rows = [
    shapeReply(email({ id: 'old', timestamp_created: '2026-12-09T08:00:00.000Z' })),
    shapeReply(email({ id: 'new1', timestamp_created: '2026-12-09T10:00:00.000Z' })),
    shapeReply(email({ id: 'new2', timestamp_created: '2026-12-09T11:00:00.000Z' })),
    shapeReply(email({ id: 'new2', timestamp_created: '2026-12-09T11:00:00.000Z' })),
    shapeReply(email({ id: 'auto', is_auto_reply: 1 })),
    shapeReply(email({ id: 'notime', timestamp_created: null, timestamp_email: null })),
  ]
  assert.deepEqual(
    pickAlerts(rows, '2026-12-09T09:00:00.000Z').map((r) => r.id),
    ['new2', 'new1']
  )
  assert.deepEqual(pickAlerts(rows, ''), [])
})

test('alertWindowStart: last check minus the overlap', () => {
  assert.equal(alertWindowStart('2026-12-09T10:00:00.000Z'), new Date(Date.parse('2026-12-09T10:00:00.000Z') - ALERT_OVERLAP_MS).toISOString())
  const now = new Date('2026-12-09T12:00:00.000Z')
  assert.equal(alertWindowStart(null, now), '2026-12-09T11:50:00.000Z')
})

test('normalizeAlertEmail', () => {
  assert.equal(normalizeAlertEmail(''), '')
  assert.equal(normalizeAlertEmail('  '), '')
  assert.equal(normalizeAlertEmail(' CEO@Example.com '), 'ceo@example.com')
  for (const bad of ['nope', 'a@b', 'a b@c.co', 'a@b.co, c@d.co', 'x<a@b.co>', `${'a'.repeat(320)}@b.co`]) {
    assert.throws(() => normalizeAlertEmail(bad), /not an email address/, bad)
  }
})

test('buildAlertEmail: escapes everything from the reply, cuts previews, lists 20 then "and N more"', () => {
  const evil = shapeReply(
    email({
      id: 'x',
      subject: '<script>alert(1)</script>',
      lead: 'a@acme.com',
      content_preview: `<img src=x onerror=alert(1)> "quoted" & ${'y'.repeat(800)}`,
    })
  )
  const one = buildAlertEmail({ companyName: 'Rupert & Co', replies: [evil], link: 'https://tnv.example/company/1/analytics?view=outreach' })
  assert.ok(one.subject.startsWith('New reply from a@acme.com: <script>'))
  assert.ok(!one.html.includes('<script>'))
  assert.ok(!one.html.includes('<img'))
  assert.ok(one.html.includes('&lt;script&gt;'))
  assert.ok(one.html.includes('&quot;quoted&quot; &amp;'))
  assert.ok(one.html.includes('Rupert &amp; Co'))
  assert.ok(one.text.includes('https://tnv.example/company/1/analytics?view=outreach'))
  const quoted = one.text.split('\n').find((l) => l.startsWith('"<img'))
  assert.ok(quoted && quoted.length <= 402)

  const many = Array.from({ length: 25 }, (_, i) => shapeReply(email({ id: `r${i}`, lead: `p${i}@acme.com` })))
  const mail = buildAlertEmail({ companyName: 'Rupert', replies: many, link: 'https://tnv.example/x' })
  assert.equal(mail.subject, "25 new replies to Rupert's outreach")
  assert.ok(mail.text.includes('And 5 more.'))
  assert.equal((mail.html.match(/<li /g) || []).length, ALERT_LIST_MAX)
})

test('escapeHtml / clip / addressOf', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;')
  assert.equal(clip('  a \n b  '), 'a b')
  assert.equal(clip('abcdef', 4), 'abc…')
  assert.equal(addressOf('Ada <ADA@acme.com>'), 'ada@acme.com')
  assert.equal(addressOf('ada@acme.com'), 'ada@acme.com')
  assert.equal(addressOf('not an address'), '')
})

test('htmlToText: tags, scripts and styles dropped, blocks become lines, entities decoded', () => {
  const html =
    '<html><head><title>T</title><style>p{color:red}</style></head><body><p>Hi&nbsp;there,</p><div>Yes &amp; no &lt;b&gt;</div>' +
    '<script>alert("x")</script><!-- hidden --><br>Line&#33; &#x41;<b>bold</b></body></html>'
  assert.equal(htmlToText(html), 'Hi there,\n\nYes & no <b>\n\nLine! Abold')
  assert.equal(htmlToText('<p>unclosed <script>evil'), 'unclosed')
  assert.equal(htmlToText('a < b and c > d'), 'a < b and c > d')
  assert.equal(htmlToText('x <b>y</b> <i'), 'x y')
  assert.equal(htmlToText(''), '')
  // Linear time on hostile input.
  const t = Date.now()
  htmlToText('<script>'.repeat(30000))
  htmlToText('<'.repeat(200000))
  assert.ok(Date.now() - t < 2000)
})

test('bodyText: text first, else HTML as text', () => {
  assert.equal(bodyText({ body: { text: 'Plain\r\nreply', html: '<p>ignored</p>' } }), 'Plain\nreply')
  assert.equal(bodyText({ body: { text: '  ', html: '<p>From <b>HTML</b></p>' } }), 'From HTML')
  assert.equal(bodyText({}), '')
})

test('shapeThread: this campaign only, oldest first, sent vs received, scheduled left out', () => {
  const items = [
    email({ id: 'r1', ue_type: 2, timestamp_created: '2026-12-09T10:00:00.000Z', body: { text: 'Reply' } }),
    email({ id: 's1', ue_type: 1, from_address_email: 'sales@send.co', to_address_email_list: 'ada@acme.com, Bob <bob@acme.com>', timestamp_created: '2026-12-08T10:00:00.000Z', body: { html: '<p>Hello <b>Ada</b></p>' } }),
    email({ id: 's2', ue_type: 4, timestamp_created: '2026-12-10T10:00:00.000Z' }),
    email({ id: 'x', campaign_id: OTHER }),
    email({ id: 'y', campaign_id: undefined }),
    email({ id: 'r1', ue_type: 2 }),
  ]
  const thread = shapeThread(items, MINE)
  assert.deepEqual(
    thread.map((m) => [m.id, m.direction, m.body]),
    [
      ['s1', 'sent', 'Hello Ada'],
      ['r1', 'received', 'Reply'],
    ]
  )
  assert.deepEqual(thread[0].to, ['ada@acme.com', 'bob@acme.com'])
  assert.deepEqual(shapeThread(items, ''), [])
})

test('normalizeCursor: start all, keep only chosen campaigns, refuse junk', () => {
  assert.deepEqual(normalizeCursor(null, [MINE, OTHER]), { [MINE]: '', [OTHER]: '' })
  assert.deepEqual(normalizeCursor({ [MINE]: 'abc', 'not-ours': 'x' }, [MINE, OTHER]), { [MINE]: 'abc' })
  assert.deepEqual(normalizeCursor({}, [MINE]), {})
  assert.throws(() => normalizeCursor('abc', [MINE]), /cursor/)
  assert.throws(() => normalizeCursor({ [MINE]: 5 }, [MINE]), /cursor/)
})

test('retrySeconds', () => {
  assert.equal(retrySeconds('12'), 12)
  assert.equal(retrySeconds('1.2'), 2)
  assert.equal(retrySeconds(null), 60)
  assert.equal(retrySeconds('soon'), 60)
})
