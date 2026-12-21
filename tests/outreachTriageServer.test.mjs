// Server paths of the replies triage and the email-only exclusion, against an in-memory
// database and a faked Instantly / Anthropic / Resend (global fetch). No network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeSupabase, THREAD_DEFAULTS } from './fixtures/fakeSupabase.mjs'

process.env.LOGINS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')
const { encrypt } = await import('../lib/company-logins/crypto.js')
const { applyExclusions } = await import('../lib/analytics/outreachControlsServer.js')
const { syncThreads, excludeThreads, runDigests, syncOrder, BODY_RESERVE, EMAILS_CALLS_PER_RUN } = await import('../lib/analytics/outreachTriageServer.js')
const { REASON_CONFLICT, REASON_FAILED, REASON_NOTICE, isResolved, isUnread, buildDigestEmail, CLASS_ATTEMPTS_MAX } = await import('../lib/analytics/outreachTriage.js')
const { isExcluded, splitHolding } = await import('../lib/analytics/outreachControls.js')

const CO = '11111111-1111-4111-8111-111111111111'
const C1 = '019942fb-7278-768d-8148-8d9a988a2db2'
const C2 = '019942fb-7278-768d-8148-8d9b89f5bc64'
const START = '2026-12-09T09:00:00.000Z'

function source(over = {}) {
  return {
    company_id: CO,
    api_key_enc: encrypt('k'.repeat(30)),
    campaign_ids: [C1],
    triage_synced: { started: { [C1]: START, [C2]: START } },
    triage_started_at: START,
    holding_lists: {},
    alert_email: 'ceo@x.co',
    alert_secret_hash: 'h',
    alert_base_url: 'https://tnv.example',
    digest_sent_on: null,
    ...over,
  }
}

function db(over = {}, opts = {}) {
  return fakeSupabase(
    {
      outreach_sources: [source(over.source)],
      outreach_reply_threads: over.threads || [],
      outreach_exclusions: over.exclusions || [],
      companies: [{ id: CO, name: 'Rupert' }],
    },
    { defaults: { outreach_reply_threads: THREAD_DEFAULTS, outreach_exclusions: { email_only: false } }, ...opts }
  )
}

const email = (id, campaign, lead, at, text, over = {}) => ({
  id,
  campaign_id: campaign,
  ue_type: 2,
  lead,
  from_address_email: lead,
  subject: 'Re: hi',
  content_preview: text.slice(0, 80),
  timestamp_created: at,
  is_auto_reply: 0,
  body: { text },
  ...over,
})

/** Fake Instantly, Anthropic and Resend. */
function fakeNet({ emails = [], leads = [], ai = () => null, resend = () => true } = {}) {
  const log = { searches: [], deleted: [], aiCalls: 0, emailCalls: 0, sends: 0 }
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url)
    const method = init.method || 'GET'
    const ok = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
    if (u.hostname === 'api.anthropic.com') {
      log.aiCalls += 1
      const body = JSON.parse(init.body)
      const out = ai(body.messages[0].content)
      const text = out == null ? 'not json' : JSON.stringify(out)
      return ok({ id: 'm', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } })
    }
    if (u.hostname === 'api.resend.com') {
      log.sends += 1
      return resend(log.sends)
        ? ok({ id: 'r1' })
        : new Response(JSON.stringify({ name: 'application_error', message: 'down', statusCode: 500 }), { status: 500, headers: { 'content-type': 'application/json' } })
    }
    const p = u.pathname.replace('/api/v2', '')
    if (p === '/emails') {
      log.emailCalls += 1
      return ok({ items: emails.filter((e) => e.campaign_id === u.searchParams.get('campaign_id')) })
    }
    const one = p.match(/^\/emails\/(.+)$/)
    if (one) {
      log.emailCalls += 1
      return ok(emails.find((e) => e.id === one[1]))
    }
    if (p.startsWith('/campaigns/')) return ok({ id: p.split('/')[2], name: 'Campaign' })
    if (p === '/leads/list') {
      const b = JSON.parse(init.body)
      log.searches.push(b.search)
      const term = String(b.search || '').toLowerCase()
      return ok({
        items: leads.filter(
          (l) => (b.campaign ? l.campaign === b.campaign : l.list_id === b.list_id) && (l.email.includes(term) || l.last_name.toLowerCase().includes(term) || l.first_name.toLowerCase().startsWith(term))
        ),
      })
    }
    const del = p.match(/^\/leads\/(.+)$/)
    if (del && method === 'DELETE') {
      log.deleted.push(del[1])
      const i = leads.findIndex((l) => l.id === del[1])
      if (i >= 0) leads.splice(i, 1)
      return ok({})
    }
    return new Response('{}', { status: 404 })
  }
  return log
}

const lead = (n, email, first, last, campaign = C1) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, email, first_name: first, last_name: last, campaign })
const aiByText = (text) =>
  /remove/i.test(text)
    ? { class: 'no_interest', certain: true, reason: 'Asks to be removed' }
    : /talk/i.test(text)
      ? { class: 'interest', certain: true, reason: 'Wants to talk' }
      : /junk/i.test(text)
        ? null
        : { class: 'not_sure', certain: false, reason: 'Unclear' }

// --- A: email-only exclusion ------------------------------------------------------------

test('applyExclusions emailOnly: only that address is searched and deleted; saved as email_only', async () => {
  const leads = [lead(1, 'ann@acme.com', 'Ann', 'Lee'), lead(2, 'a.lee@acme.com', 'Ann', 'Lee')]
  const log = fakeNet({ leads })
  const svc = db()
  const r = await applyExclusions(svc, CO, { campaignId: C1, exclude: [{ email: 'ann@acme.com' }] }, null, { emailOnly: true })
  assert.equal(r.deleted, 1)
  assert.deepEqual(log.deleted, [lead(1).id])
  assert.ok(!log.searches.includes('Lee'), 'no last-name search')
  assert.equal(leads.length, 1)
  assert.equal(svc.db.outreach_exclusions[0].email_only, true)

  // A manual (person) exclusion upgrades the row and then matches by name.
  const r2 = await applyExclusions(svc, CO, { campaignId: C1, exclude: [{ email: 'ann@acme.com', firstName: 'Ann', lastName: 'Lee' }] }, null)
  assert.equal(svc.db.outreach_exclusions[0].email_only, false)
  assert.equal(r2.deleted, 1, 'the same person at another address')
  assert.equal(leads.length, 0)

  // An automatic exclusion later never downgrades the person row.
  await applyExclusions(svc, CO, { campaignId: C1, exclude: [{ email: 'ann@acme.com' }] }, null, { emailOnly: true })
  assert.equal(svc.db.outreach_exclusions[0].email_only, false)
})

test('applyExclusions emailOnly on an address with a person row: still deletes only that address', async () => {
  const leads = [lead(1, 'ann@acme.com', 'Ann', 'Lee'), lead(2, 'a.lee@acme.com', 'Ann', 'Lee')]
  const log = fakeNet({ leads })
  const svc = db({ exclusions: [{ company_id: CO, campaign_id: C1, email: 'ann@acme.com', first_name: 'Ann', last_name: 'Lee', company_domain: 'acme.com', email_only: false }] })
  await applyExclusions(svc, CO, { campaignId: C1, exclude: [{ email: 'ann@acme.com' }] }, null, { emailOnly: true })
  assert.deepEqual(log.deleted, [lead(1).id])
})

// --- C, E, O: the sync ------------------------------------------------------------------------

test('syncThreads: backlog never automatic, new stop excluded (address only), conflict filed not sure, AI failure retried then given up', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'
  const emails = [
    email('e-old', C1, 'old@x.co', '2026-12-08T10:00:00.000Z', 'Please remove me'),
    email('e-new', C1, 'new@x.co', '2026-12-09T10:00:00.000Z', 'Please remove me'),
    email('e-b1', C1, 'both@x.co', '2026-12-09T10:00:00.000Z', 'Please remove me'),
    email('e-b2', C2, 'both@x.co', '2026-12-09T11:00:00.000Z', 'Actually happy to talk'),
    email('e-junk', C1, 'junk@x.co', '2026-12-09T10:30:00.000Z', 'junk'),
  ]
  const leads = [lead(1, 'new@x.co', 'New', 'Person'), lead(2, 'n.person@x.co', 'New', 'Person'), lead(3, 'old@x.co', 'Old', 'One'), lead(4, 'both@x.co', 'Bo', 'Th')]
  const log = fakeNet({ emails, leads, ai: aiByText })
  const svc = db({ source: { campaign_ids: [C1, C2] } })
  const res = await syncThreads(svc, CO, { budgetMs: 60000, now: new Date('2026-12-09T12:00:00.000Z') })
  const row = (l, c = C1) => svc.db.outreach_reply_threads.find((t) => t.lead_email === l && t.campaign_id === c)

  assert.equal(row('old@x.co').class, 'no_interest')
  assert.equal(row('old@x.co').excluded_at, null, 'backlog is never automatic')
  assert.ok(res.threads.length >= 4)

  assert.ok(row('new@x.co').excluded_at, 'new stop excluded')
  assert.deepEqual(log.deleted, [lead(1).id], 'only that address, not the same person elsewhere')
  assert.ok(svc.db.outreach_exclusions.every((x) => x.email_only === true))
  assert.deepEqual(new Set(svc.db.outreach_exclusions.map((x) => x.campaign_id)), new Set([C1, C2]), 'every saved campaign')

  assert.equal(row('both@x.co').class, 'not_sure')
  assert.equal(row('both@x.co').class_reason, REASON_CONFLICT)
  assert.equal(row('both@x.co').excluded_at, null)

  assert.equal(row('junk@x.co').classified_email_id, '', 'left to be sorted')
  assert.equal(row('junk@x.co').class_attempts, 1)
  for (let i = 1; i < CLASS_ATTEMPTS_MAX; i += 1) await syncThreads(svc, CO, { budgetMs: 60000, now: new Date('2026-12-09T12:05:00.000Z') })
  assert.equal(row('junk@x.co').class, 'not_sure')
  assert.equal(row('junk@x.co').class_reason, REASON_FAILED)
  assert.equal(row('junk@x.co').class_attempts, CLASS_ATTEMPTS_MAX)

  // The CEO's "Exclude" clears the backlog row, address only.
  const out = await excludeThreads(svc, CO, { items: [{ campaignId: C1, leadEmail: 'old@x.co' }] })
  assert.equal(out.excluded, 1)
  assert.ok(row('old@x.co').excluded_at)
  assert.ok(log.deleted.includes(lead(3).id))
})

test('syncThreads: no AI key leaves replies pending without burning attempts', async () => {
  delete process.env.ANTHROPIC_API_KEY
  const log = fakeNet({ emails: [email('e1', C1, 'a@x.co', '2026-12-09T10:00:00.000Z', 'hello')], ai: aiByText })
  const svc = db()
  const res = await syncThreads(svc, CO, { budgetMs: 60000 })
  assert.equal(res.noAiKey, true)
  assert.equal(res.pending, 1)
  assert.equal(log.aiCalls, 0)
  assert.equal(svc.db.outreach_reply_threads[0].class_attempts, 0)
})

test('syncThreads: an exclusion is never started with too little time left (D)', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'
  const log = fakeNet({ emails: [email('e1', C1, 'new@x.co', '2026-12-09T10:00:00.000Z', 'remove me')], leads: [lead(1, 'new@x.co', 'N', 'P')], ai: aiByText })
  const svc = db()
  const res = await syncThreads(svc, CO, { budgetMs: 5000 })
  assert.equal(res.excluded, 0)
  assert.equal(log.deleted.length, 0)
  assert.equal(svc.db.outreach_reply_threads[0].class, 'no_interest')
  assert.equal(svc.db.outreach_reply_threads[0].exclude_attempts, 0, 'not counted as a failure')
})

test('syncThreads: a row another run inserted first is updated with the newer reply (O)', async () => {
  delete process.env.ANTHROPIC_API_KEY
  fakeNet({ emails: [email('new', C1, 'a@x.co', '2026-12-09T11:00:00.000Z', 'hello')] })
  let once = false
  const svc = db(
    {},
    {
      beforeUpsert: (table, rows, data) => {
        if (table !== 'outreach_reply_threads' || once) return
        once = true
        data.outreach_reply_threads.push({ ...THREAD_DEFAULTS, company_id: CO, campaign_id: C1, lead_email: 'a@x.co', last_email_id: 'older', last_reply_at: '2026-12-09T10:00:00.000Z' })
      },
    }
  )
  const res = await syncThreads(svc, CO, { budgetMs: 60000 })
  assert.equal(svc.db.outreach_reply_threads.length, 1)
  assert.equal(svc.db.outreach_reply_threads[0].last_email_id, 'new')
  assert.equal(res.updated, 1)
})

test('syncThreads: listing leaves GET /emails calls for reading replies (I)', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'
  const emails = Array.from({ length: 8 }, (_, i) => email(`e${i}`, C1, `p${i}@x.co`, `2026-12-09T10:0${i}:00.000Z`, 'hello'))
  const log = fakeNet({ emails, ai: aiByText })
  const svc = db()
  await syncThreads(svc, CO, { budgetMs: 60000 })
  assert.ok(log.emailCalls <= EMAILS_CALLS_PER_RUN)
  assert.equal(log.aiCalls, 8, 'bodies were read')
  assert.ok(BODY_RESERVE > 0)
  assert.deepEqual(syncOrder([C1, C2], { [C1]: '2026-12-09T10:00:00.000Z', [C2]: '2026-12-09T09:00:00.000Z' }), [C2, C1])
  assert.deepEqual(syncOrder([C1, C2], { [C1]: '2026-12-09T10:00:00.000Z' }), [C2, C1], 'never synced first')
})

// --- H: the summary send is retried once ---------------------------------------------------------

test('runDigests: a failed send is retried once within the run; the date is claimed once', async () => {
  delete process.env.ANTHROPIC_API_KEY
  process.env.RESEND_API_KEY = 're_test'
  const log = fakeNet({ resend: (n) => n > 1 })
  const svc = db({
    threads: [{ ...THREAD_DEFAULTS, company_id: CO, campaign_id: C1, lead_email: 'a@x.co', last_email_id: 'e1', last_reply_at: '2026-12-09T10:00:00.000Z', class: 'interest', classified_email_id: 'e1', class_reason: 'Wants a call' }],
    source: { triage_synced: { [C1]: '2026-12-10T01:00:00.000Z', started: { [C1]: START } } },
  })
  const now = new Date('2026-12-10T01:10:00.000Z')
  const res = await runDigests(svc, { now, retryMs: 10 })
  assert.equal(res.results[0].sent, true)
  assert.equal(log.sends, 2)
  assert.equal(svc.db.outreach_sources[0].digest_sent_on, '2026-12-09')
  const again = await runDigests(svc, { now, retryMs: 10 })
  assert.equal(again.results[0].skipped, 'already sent today')
  assert.equal(log.sends, 2)
  delete process.env.RESEND_API_KEY
})

// --- round 3 -----------------------------------------------------------------------------------

test('BLOCKER: an email-only exclusion never blanks a person row; the same person elsewhere stays held back', async () => {
  const leads = []
  fakeNet({ leads })
  const svc = db({
    exclusions: [
      { company_id: CO, campaign_id: C1, email: 'ada@acme.com', first_name: 'Ada', last_name: 'Lovelace', company_name: 'Acme', company_domain: 'acme.com', email_only: false, created_by: 'u1' },
    ],
  })
  await applyExclusions(svc, CO, { campaignId: C1, exclude: [{ email: 'ada@acme.com' }] }, null, { emailOnly: true })
  const row = svc.db.outreach_exclusions[0]
  assert.equal(svc.db.outreach_exclusions.length, 1)
  assert.deepEqual(
    [row.first_name, row.last_name, row.company_name, row.company_domain, row.email_only, row.created_by],
    ['Ada', 'Lovelace', 'Acme', 'acme.com', false, 'u1']
  )
  const other = { id: '9', email: 'ada.love@acme.com', first_name: 'Ada', last_name: 'Lovelace' }
  assert.equal(isExcluded(other, svc.db.outreach_exclusions), true)
  assert.equal(splitHolding([other], svc.db.outreach_exclusions).heldBack.length, 1)
  // A manual exclusion from the browser with empty names does not blank it either.
  await applyExclusions(svc, CO, { campaignId: C1, exclude: [{ email: 'ada@acme.com', firstName: '', lastName: '' }] }, null)
  assert.equal(svc.db.outreach_exclusions[0].last_name, 'Lovelace')
  assert.equal(svc.db.outreach_exclusions[0].created_by, 'u1')
})

const noRow = (lead, over = {}) => ({
  ...THREAD_DEFAULTS,
  company_id: CO,
  campaign_id: C1,
  lead_email: lead,
  last_email_id: 'e1',
  last_reply_at: '2026-12-09T10:00:00.000Z',
  class: 'no_interest',
  ai_class: 'no_interest',
  ai_confident: true,
  classified_email_id: 'e1',
  ...over,
})

test('per-campaign start: a campaign added later keeps its older certain "no"s for the CEO', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'
  const log = fakeNet({ leads: [lead(1, 'a@x.co', 'A', 'B')] })
  const svc = db({ source: { triage_synced: { started: { [C1]: '2026-12-09T11:00:00.000Z' } } }, threads: [noRow('a@x.co')] })
  const res = await syncThreads(svc, CO, { budgetMs: 60000, now: new Date('2026-12-09T12:00:00.000Z') })
  assert.equal(res.excluded, 0)
  assert.equal(log.deleted.length, 0)
  assert.equal(res.threads[0].excluded_at, null)
  // A campaign seen for the first time gets its start now.
  const svc2 = db({ source: { campaign_ids: [C1, C2], triage_synced: { started: { [C1]: START } } } })
  await syncThreads(svc2, CO, { budgetMs: 60000, now: new Date('2026-12-09T12:00:00.000Z') })
  const started = svc2.db.outreach_sources[0].triage_synced.started
  assert.equal(started[C1], START)
  assert.equal(started[C2], '2026-12-09T12:00:00.000Z')
})

test('the row is read again right before deleting (another run moved it meanwhile)', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'
  const log = fakeNet({ leads: [lead(1, 'a@x.co', 'A', 'B')] })
  let reads = 0
  const svc = db({ threads: [noRow('a@x.co')] })
  const from = svc.from
  svc.from = (table) => {
    const q = from(table)
    if (table !== 'outreach_reply_threads') return q
    const maybe = q.maybeSingle
    q.maybeSingle = () => {
      reads += 1
      // The CEO moved it between the candidate list and the delete.
      const row = svc.db.outreach_reply_threads[0]
      row.class = 'interest'
      row.class_manual = true
      return maybe()
    }
    return q
  }
  const res = await syncThreads(svc, CO, { budgetMs: 60000, now: new Date('2026-12-09T12:00:00.000Z') })
  assert.ok(reads >= 1)
  assert.equal(res.excluded, 0)
  assert.equal(log.deleted.length, 0)
})

test('running out of time is not a failed attempt; an unconfirmed result is not tagged excluded', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'
  // Two campaigns need 16 s; 12 s is not enough to start.
  fakeNet({ leads: [lead(1, 'a@x.co', 'A', 'B')] })
  const svc = db({ source: { campaign_ids: [C1, C2] }, threads: [noRow('a@x.co')] })
  await syncThreads(svc, CO, { budgetMs: 12000, now: new Date('2026-12-09T12:00:00.000Z') })
  const t = svc.db.outreach_reply_threads[0]
  assert.equal(t.excluded_at, null)
  assert.equal(t.exclude_attempts, 0)
  assert.equal(t.exclude_error, '')

  // The lead is still found after the delete (Instantly did not remove it): saved, but not tagged.
  const leads = [lead(1, 'a@x.co', 'A', 'B')]
  const net = fakeNet({ leads })
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const res = await realFetch(url, init)
    if ((init.method || 'GET') === 'DELETE') leads.push(lead(1, 'a@x.co', 'A', 'B'))
    return res
  }
  const svc2 = db({ threads: [noRow('a@x.co')] })
  const res = await syncThreads(svc2, CO, { budgetMs: 60000, now: new Date('2026-12-09T12:00:00.000Z') })
  const t2 = svc2.db.outreach_reply_threads[0]
  assert.equal(res.excludeFailed, 1)
  assert.equal(t2.excluded_at, null)
  assert.match(t2.exclude_error, /On the excluded list, but not confirmed gone/)
  assert.equal(t2.exclude_attempts, 1)
  assert.equal(svc2.db.outreach_exclusions.length, 1, 'the exclusion row is saved')
  assert.ok(net.deleted.length >= 1)
})

test('excludeThreads: a bad item is reported and the others still run', async () => {
  fakeNet({ leads: [lead(1, 'a@x.co', 'A', 'B')] })
  const svc = db({ threads: [noRow('a@x.co', { last_reply_at: '2026-12-08T10:00:00.000Z' })] })
  const out = await excludeThreads(svc, CO, {
    items: [
      { campaignId: C1, leadEmail: 'nobody@x.co' },
      { campaignId: 'not-a-campaign', leadEmail: 'a@x.co' },
      { campaignId: C1, leadEmail: 'a@x.co' },
    ],
  })
  assert.deepEqual(out.results.map((r) => r.outcome), ['failed', 'failed', 'excluded'])
  assert.match(out.results[0].error, /not found/)
  assert.equal(out.excluded, 1)
  assert.equal(out.failed, 2)
})

// --- reminders of the CEO's own mail tool ---------------------------------------------------

const REMINDER = { from_address_email: 'Reminder <reminder@superhuman.com>', is_auto_reply: 0 }

test('a Superhuman reminder is labelled and resolved with no AI call; a real reply then opens the thread', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'
  const emails = [
    email('n1', C1, 'ann@x.co', '2026-12-09T10:00:00.000Z', "Hey Ann, I'll keep it brief", REMINDER),
    email('r1', C1, 'bob@x.co', '2026-12-09T10:00:00.000Z', 'hm'),
  ]
  const log = fakeNet({ emails, ai: aiByText })
  const svc = db()
  await syncThreads(svc, CO, { budgetMs: 60000, now: new Date('2026-12-09T12:00:00.000Z') })
  const row = (l) => svc.db.outreach_reply_threads.find((t) => t.lead_email === l)
  assert.equal(log.aiCalls, 1, 'only the real reply is sent to the AI')
  assert.equal(row('ann@x.co').class_reason, REASON_NOTICE)
  assert.ok(isResolved(row('ann@x.co')) && !isUnread(row('ann@x.co')))
  assert.ok(!isResolved(row('bob@x.co')))
  assert.equal(buildDigestEmail({ rows: [row('ann@x.co')], link: 'x' }).counts.notSure, 0)

  emails.push(email('r2', C1, 'ann@x.co', '2026-12-09T13:00:00.000Z', 'Happy to talk'))
  await syncThreads(svc, CO, { budgetMs: 60000, now: new Date('2026-12-09T14:00:00.000Z') })
  assert.equal(row('ann@x.co').class, 'interest')
  assert.ok(!isResolved(row('ann@x.co')))
})

test('a reminder never replaces what the person sent, resolved or not', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'
  const emails = [email('r1', C1, 'ann@x.co', '2026-12-09T10:00:00.000Z', 'Happy to talk'), email('o1', C1, 'bob@x.co', '2026-12-09T10:00:00.000Z', 'Out of office', { is_auto_reply: 1 })]
  fakeNet({ emails, ai: aiByText })
  const svc = db()
  await syncThreads(svc, CO, { budgetMs: 60000, now: new Date('2026-12-09T12:00:00.000Z') })
  emails.push(email('n1', C1, 'ann@x.co', '2026-12-09T13:00:00.000Z', 'Hey Ann', REMINDER), email('n2', C1, 'bob@x.co', '2026-12-09T13:00:00.000Z', 'Hey Bob', REMINDER))
  await syncThreads(svc, CO, { budgetMs: 60000, now: new Date('2026-12-09T14:00:00.000Z') })
  assert.deepEqual(svc.db.outreach_reply_threads.map((t) => t.last_email_id).sort(), ['o1', 'r1'])
  assert.ok(svc.db.outreach_reply_threads.every((t) => !isResolved(t)))
})

test('a waiting row whose email turns out to be a reminder is labelled when sorted, not sent to the AI', async () => {
  process.env.ANTHROPIC_API_KEY = 'test'
  const id = '01a2979d-5991-74bb-a96c-a07542aa37f1'
  const log = fakeNet({ emails: [email(id, C1, 'ann@x.co', '2026-12-09T10:00:00.000Z', 'Hey Ann', REMINDER)], ai: aiByText })
  const svc = db({ threads: [{ ...THREAD_DEFAULTS, company_id: CO, campaign_id: C1, lead_email: 'ann@x.co', last_email_id: id, last_reply_at: '2026-12-09T10:00:00.000Z' }] })
  await syncThreads(svc, CO, { budgetMs: 60000, now: new Date('2026-12-09T12:00:00.000Z') })
  const row = svc.db.outreach_reply_threads[0]
  assert.equal(log.aiCalls, 0)
  assert.equal(row.class_reason, REASON_NOTICE)
  assert.ok(isResolved(row))
})
