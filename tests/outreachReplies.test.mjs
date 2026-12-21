import test from 'node:test'
import assert from 'node:assert/strict'
import { privateHost, publicBase } from '../lib/analytics/outreachRepliesServer.js'
import {
  addressOf,
  HOOK_GAP_MS,
  hookDecision,
  hookWaitMs,
  bodyText,
  clip,
  escapeHtml,
  htmlToText,
  isToolNotice,
  keepReplies,
  nameOf,
  normalizeAlertEmail,
  retrySeconds,
  shapeReply,
  shapeThread,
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
    fromName: 'Ada Lovelace',
    lead: 'ada@acme.com',
    inbox: 'sales@send.co',
    subject: 'Re: Quick question',
    preview: 'Sounds good, let us talk',
    at: '2026-12-09T10:00:00.000Z',
    unread: true,
    auto: false,
    notice: false,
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

test('normalizeAlertEmail', () => {
  assert.equal(normalizeAlertEmail(''), '')
  assert.equal(normalizeAlertEmail('  '), '')
  assert.equal(normalizeAlertEmail(' CEO@Example.com '), 'ceo@example.com')
  for (const bad of ['nope', 'a@b', 'a b@c.co', 'a@b.co, c@d.co', 'x<a@b.co>', `${'a'.repeat(320)}@b.co`]) {
    assert.throws(() => normalizeAlertEmail(bad), /not an email address/, bad)
  }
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
  assert.equal(htmlToText('x <b>y</b> <i'), 'x y <i')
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

test('retrySeconds', () => {
  assert.equal(retrySeconds('12'), 12)
  assert.equal(retrySeconds('1.2'), 2)
  assert.equal(retrySeconds(null), 60)
  assert.equal(retrySeconds('soon'), 60)
})

test('htmlToText: a tag that never ends keeps the rest as text', () => {
  assert.equal(htmlToText('<p>Hi</p> see <a href="x" and more text'), 'Hi\n see <a href="x" and more text')
  assert.equal(htmlToText('price <b>5</b> <i class="a'), 'price 5 <i class="a')
})

test('htmlToText: unclosed style or script drops only its own content, the text after is kept', () => {
  assert.equal(htmlToText('<style>p{color:red}<p>After style</p>'), 'After style')
  assert.equal(htmlToText('Before<script>evil()<div>After script</div>'), 'Before\nAfter script')
  assert.equal(htmlToText('<p>Hi</p><!-- unclosed comment then text'), 'Hi\n unclosed comment then text')
})

test('htmlToText: ">" inside a quoted attribute value does not leak attribute text', () => {
  assert.equal(htmlToText('<a title="1 > 0" href=\'x>y\'>link</a> after'), 'link after')
  assert.equal(htmlToText('<img alt="a>b">text'), 'text')
})

test('htmlToText: hostile input stays linear', () => {
  const t = Date.now()
  for (const x of ['<script>'.repeat(30000), '<!--'.repeat(70000), '<a x="'.repeat(40000), '<style>'.repeat(40000)]) htmlToText(x)
  assert.ok(Date.now() - t < 2000)
})

test('webhook bursts: run now, wait for the claimed slot, or skip', () => {
  const now = new Date('2026-12-09T12:00:30.000Z')
  assert.equal(hookWaitMs(null, now), 0)
  assert.equal(hookWaitMs('2026-12-09T11:59:00.000Z', now), 0)
  assert.equal(hookWaitMs('2026-12-09T12:00:20.000Z', now), 20000)
  // A check point in the future (clock skew) never waits more than the gap.
  assert.equal(hookWaitMs('2026-12-09T12:10:00.000Z', now), HOOK_GAP_MS)
  assert.deepEqual(hookDecision({ waitMs: 0 }), { run: 'now', ms: 0 })
  assert.deepEqual(hookDecision({ waitMs: 0, claimed: true }), { run: 'now', ms: 0 })
  assert.deepEqual(hookDecision({ waitMs: 20000, claimed: true }), { run: 'wait', ms: 20000 })
  assert.deepEqual(hookDecision({ waitMs: 20000, claimed: false }), { run: 'skip', ms: 0 })
})

test('privateHost / publicBase refuse local, private and IPv6 literal hosts', () => {
  for (const h of ['localhost', 'app.localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '[::1]', '[fe80::1]', '[fd00::1]', '[fc00::2]:8080']) {
    assert.equal(privateHost(h), true, h)
  }
  for (const h of ['172.15.0.1', '172.32.0.1', '8.8.8.8', 'tnv.example.com', 'tnv.example.com:443']) assert.equal(privateHost(h), false, h)
  const prev = process.env.VERCEL_PROJECT_PRODUCTION_URL
  delete process.env.VERCEL_PROJECT_PRODUCTION_URL
  try {
    assert.equal(publicBase({ headers: { host: 'tnv.example.com' } }), 'https://tnv.example.com')
    assert.equal(publicBase({ headers: { 'x-forwarded-host': 'tnv.example.com, other', host: 'x' } }), 'https://tnv.example.com')
    for (const host of ['[::1]:3000', '172.20.0.5', '169.254.169.254', 'localhost:5173', 'intranet']) {
      assert.throws(() => publicBase({ headers: { host } }), /public address/, host)
    }
  } finally {
    if (prev !== undefined) process.env.VERCEL_PROJECT_PRODUCTION_URL = prev
  }
})

test('nameOf: the display name of "Name <address>"', () => {
  assert.equal(nameOf('Ada Lovelace <ada@acme.com>'), 'Ada Lovelace')
  assert.equal(nameOf('"Lovelace, Ada" <ada@acme.com>'), 'Lovelace, Ada')
  assert.equal(nameOf('ada@acme.com'), '')
  assert.equal(nameOf(''), '')
})

test('isToolNotice: the exact reminder addresses only', () => {
  assert.equal(isToolNotice({ from_address_email: 'Reminder <Reminder@Superhuman.com>' }), true)
  assert.equal(isToolNotice({ from_address_email: 'reminders@superhuman.com' }), true)
  assert.equal(isToolNotice({ from_address_email: 'jo@superhuman.com' }), false)
  assert.equal(isToolNotice({ from_address_email: '"reminder@superhuman.com" <jo@acme.com>' }), false)
  assert.equal(isToolNotice({}), false)
})
