import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chunk,
  cleanDomain,
  filterByFirstName,
  isExcluded,
  isLiveCampaign,
  leadName,
  normalizeDailyLimit,
  normalizeExclusionInput,
  normalizeFirstName,
  planInboxChanges,
  shapeInboxRows,
  shapeLeadRow,
  splitHolding,
  usesTags,
} from '../lib/analytics/outreachControls.js'

const MINE = '019942fb-7278-768d-8148-8d9a988a2db2'
const OTHER = '019942fb-7278-768d-8148-8d9b89f5bc64'
const DONE = '019942fb-7278-768d-8148-8d9b89f5bc65'

const ACCOUNTS = [
  { email: 'a@send.co', status: 1, daily_limit: 30, warmup_status: 1 },
  { email: 'B@send.co', status: 1, daily_limit: 40, warmup_status: 0 },
  { email: 'c@send.co', status: 1, daily_limit: 20, warmup_status: 1 },
  { email: 'd@send.co', status: 2, warmup_status: 0 },
  { email: 'e@send.co', status: 1, daily_limit: 25, warmup_status: 1 },
]
const CAMPAIGNS = [
  { id: MINE, name: 'Ours', status: 1, email_list: ['a@send.co', 'b@send.co', 'shared@send.co'] },
  { id: OTHER, name: 'Client X', status: 2, email_list: ['c@send.co', 'shared@send.co'] },
  { id: DONE, name: 'Old one', status: 3, email_list: ['e@send.co'] },
]

const rows = () => shapeInboxRows([...ACCOUNTS, { email: 'shared@send.co', daily_limit: 50, warmup_status: 1 }], CAMPAIGNS, MINE)
const byEmail = (list) => Object.fromEntries(list.map((r) => [r.email, r]))

test('isLiveCampaign / usesTags', () => {
  assert.equal(isLiveCampaign({ status: 1 }), true)
  assert.equal(isLiveCampaign({ status: 0 }), true)
  assert.equal(isLiveCampaign({ status: 2 }), true)
  assert.equal(isLiveCampaign({ status: 3 }), false)
  assert.equal(usesTags({ email_tag_list: ['t1'] }), true)
  assert.equal(usesTags({ email_tag_list: [] }), false)
  assert.equal(usesTags({}), false)
})

test('shapeInboxRows: lower-cases, marks the campaign, locks inboxes of other live campaigns only', () => {
  const r = byEmail(rows())
  assert.equal(r['b@send.co'].inCampaign, true)
  assert.equal(r['b@send.co'].warmupOn, false)
  assert.equal(r['a@send.co'].dailyLimit, 30)
  assert.equal(r['a@send.co'].locked, false)
  assert.equal(r['c@send.co'].locked, true)
  assert.deepEqual(r['c@send.co'].otherCampaigns, [{ id: OTHER, name: 'Client X', status: 'Paused' }])
  assert.equal(r['shared@send.co'].inCampaign, true)
  assert.equal(r['shared@send.co'].locked, true)
  // Only on a completed campaign: free.
  assert.equal(r['e@send.co'].locked, false)
  assert.equal(r['e@send.co'].otherCampaigns.length, 1)
  assert.equal(r['d@send.co'].dailyLimit, null)
  // Campaign inboxes first, then free ones, then locked.
  const order = rows().map((x) => x.email)
  assert.deepEqual(order.slice(0, 3), ['a@send.co', 'b@send.co', 'shared@send.co'])
  assert.equal(order[order.length - 1], 'c@send.co')
})

test('shapeInboxRows: an inbox on the campaign that the account list lacks still shows', () => {
  const r = byEmail(shapeInboxRows([], CAMPAIGNS, MINE))
  assert.equal(r['a@send.co'].inCampaign, true)
  assert.equal(r['a@send.co'].known, false)
})

test('normalizeDailyLimit: whole numbers in range', () => {
  assert.equal(normalizeDailyLimit('30'), 30)
  assert.equal(normalizeDailyLimit(1), 1)
  assert.equal(normalizeDailyLimit(100), 100)
  assert.throws(() => normalizeDailyLimit(0), /1 to 100/)
  assert.throws(() => normalizeDailyLimit(101), /1 to 100/)
  assert.throws(() => normalizeDailyLimit(2.5), /whole number/)
  assert.throws(() => normalizeDailyLimit('abc', 'x@y.co'), /for x@y.co/)
})

test('planInboxChanges: adds, removes, limit and warm-up diffs, order kept', () => {
  const plan = planInboxChanges(
    rows(),
    [
      { email: 'a@send.co', selected: false },
      { email: 'b@send.co', selected: true, dailyLimit: 45, warmup: true },
      { email: 'd@send.co', selected: true, dailyLimit: 10, warmup: false },
      { email: 'e@send.co', selected: true, dailyLimit: 25, warmup: false },
    ],
    CAMPAIGNS[0].email_list
  )
  assert.deepEqual(plan.emailList, ['b@send.co', 'shared@send.co', 'd@send.co', 'e@send.co'])
  assert.equal(plan.listChanged, true)
  assert.deepEqual(plan.added, ['d@send.co', 'e@send.co'])
  assert.deepEqual(plan.removed, ['a@send.co'])
  assert.deepEqual(plan.limitChanges, [
    { email: 'b@send.co', from: 40, to: 45 },
    { email: 'd@send.co', from: null, to: 10 },
  ])
  assert.deepEqual(plan.warmupOn, ['b@send.co'])
  assert.deepEqual(plan.warmupOff, ['e@send.co'])
})

test('planInboxChanges: no change → empty plan', () => {
  const plan = planInboxChanges(rows(), [{ email: 'a@send.co', selected: true, dailyLimit: 30, warmup: true }], CAMPAIGNS[0].email_list)
  assert.equal(plan.listChanged, false)
  assert.deepEqual(plan.limitChanges, [])
  assert.deepEqual(plan.warmupOn, [])
  assert.deepEqual(plan.warmupOff, [])
})

test('planInboxChanges: unselected inboxes get no limit or warm-up change', () => {
  const plan = planInboxChanges(rows(), [{ email: 'd@send.co', selected: false, dailyLimit: 10, warmup: true }], CAMPAIGNS[0].email_list)
  assert.deepEqual(plan.limitChanges, [])
  assert.deepEqual(plan.warmupOn, [])
})

test('planInboxChanges: refuses locked inboxes, unknown inboxes, bad limits, an empty campaign', () => {
  const list = CAMPAIGNS[0].email_list
  assert.throws(() => planInboxChanges(rows(), [{ email: 'c@send.co', selected: true }], list), /another campaign \(Client X\)/)
  assert.throws(() => planInboxChanges(rows(), [{ email: 'shared@send.co', selected: true, dailyLimit: 10 }], list), /emails per day in Instantly/)
  assert.throws(() => planInboxChanges(rows(), [{ email: 'shared@send.co', selected: true, warmup: false }], list), /warm-up in Instantly/)
  assert.throws(() => planInboxChanges(rows(), [{ email: 'nobody@send.co', selected: true }], list), /not an inbox/)
  assert.throws(() => planInboxChanges(rows(), [{ email: 'a@send.co', selected: true, dailyLimit: 9999 }], list), /1 to 100/)
  assert.throws(
    () =>
      planInboxChanges(
        rows(),
        ['a@send.co', 'b@send.co', 'shared@send.co'].map((email) => ({ email, selected: false })),
        list
      ),
    /at least one inbox/
  )
  assert.throws(() => planInboxChanges(rows(), 'nope', list), /must be a list/)
  // Removing a shared inbox from this campaign is allowed: it changes nothing for the other one.
  const plan = planInboxChanges(rows(), [{ email: 'shared@send.co', selected: false }], list)
  assert.deepEqual(plan.removed, ['shared@send.co'])
  // Unchanged values on a locked inbox are fine.
  assert.doesNotThrow(() => planInboxChanges(rows(), [{ email: 'shared@send.co', selected: true, dailyLimit: 50, warmup: true }], list))
  // The thrown error carries a 400 for the handler.
  try {
    planInboxChanges(rows(), [{ email: 'c@send.co', selected: true }], list)
  } catch (err) {
    assert.equal(err.statusCode, 400)
  }
})

test('normalizeFirstName: trimmed, min 2 letters', () => {
  assert.equal(normalizeFirstName('  Jo  '), 'Jo')
  assert.throws(() => normalizeFirstName('J'), /at least 2/)
  assert.throws(() => normalizeFirstName(''), /at least 2/)
})

test('filterByFirstName: starts-with on first name only, case-insensitive, by last name', () => {
  const leads = [
    { email: 'z@x.co', first_name: 'John', last_name: 'Zane' },
    { email: 'a@x.co', first_name: 'joanna', last_name: 'Adams' },
    { email: 'jo@x.co', first_name: 'Mary', last_name: 'Jones' },
    { email: 'b@x.co', first_name: ' Jo ', last_name: 'Brown' },
  ]
  assert.deepEqual(
    filterByFirstName(leads, ' jo').map((l) => l.email),
    ['a@x.co', 'b@x.co', 'z@x.co']
  )
  assert.deepEqual(filterByFirstName(leads, 'j'), [])
})

test('cleanDomain: URL or bare, free mail dropped', () => {
  assert.equal(cleanDomain('https://www.Acme.com/about'), 'acme.com')
  assert.equal(cleanDomain('acme.co.uk'), 'acme.co.uk')
  assert.equal(cleanDomain('gmail.com'), '')
  assert.equal(cleanDomain('not a domain'), '')
})

test('isExcluded: same address, or same full name at the same company domain (not free mail)', () => {
  const ex = [
    { email: 'ann@acme.com', first_name: 'Ann', last_name: 'Lee', company_domain: 'acme.com' },
    { email: 'bob@gmail.com', first_name: 'Bob', last_name: 'Ray', company_domain: '' },
  ]
  assert.equal(isExcluded({ email: 'ANN@acme.com ' }, ex), true)
  assert.equal(isExcluded({ email: 'a.lee@acme.com', first_name: ' ann', last_name: 'LEE ' }, ex), true)
  // Same name, other company.
  assert.equal(isExcluded({ email: 'ann@other.com', first_name: 'Ann', last_name: 'Lee' }, ex), false)
  // Same name, free mail: a shared domain says nothing.
  assert.equal(isExcluded({ email: 'bob.ray@gmail.com', first_name: 'Bob', last_name: 'Ray' }, ex), false)
  // Name parts must both be there.
  assert.equal(isExcluded({ email: 'x@acme.com', first_name: 'Ann', last_name: '' }, ex), false)
  // company_domain stands in when the address is free mail.
  assert.equal(isExcluded({ email: 'ann.lee@gmail.com', first_name: 'Ann', last_name: 'Lee', company_domain: 'www.acme.com' }, ex), true)
  assert.equal(isExcluded({ email: 'x@y.co' }, []), false)
})

test('splitHolding: excluded people held back, rows without id or email ignored', () => {
  const ex = [{ email: 'no@acme.com', first_name: '', last_name: '' }]
  const { allowed, heldBack } = splitHolding(
    [
      { id: '1', email: 'yes@acme.com' },
      { id: '2', email: 'NO@acme.com', first_name: 'Nora' },
      { id: '', email: 'x@acme.com' },
      { id: '3', email: '' },
    ],
    ex
  )
  assert.deepEqual(allowed.map((l) => l.id), ['1'])
  assert.deepEqual(heldBack.map((l) => l.id), ['2'])
})

test('leadName and shapeLeadRow', () => {
  assert.equal(leadName({ first_name: 'Ann', last_name: 'Lee' }), 'Ann Lee')
  assert.equal(leadName({ email: 'X@y.co' }), 'x@y.co')
  const row = shapeLeadRow({ id: 'l1', email: 'Ann@Acme.com', first_name: 'Ann', last_name: 'Lee', company_name: 'Acme', status: -2 }, 'holding', [
    { email: 'ann@acme.com' },
  ])
  assert.deepEqual(row, { id: 'l1', email: 'ann@acme.com', firstName: 'Ann', lastName: 'Lee', companyName: 'Acme', where: 'holding', status: 'Unsubscribed', excluded: true })
})

test('normalizeExclusionInput: cleans, dedupes, rejects bad addresses and too many', () => {
  const { exclude, restore } = normalizeExclusionInput({
    exclude: [
      { email: ' Ann@Acme.com ', firstName: 'Ann', lastName: 'Lee', companyName: 'Acme' },
      { email: 'ann@acme.com' },
      { email: 'bob@gmail.com', firstName: 'Bob', companyDomain: 'https://bobco.io' },
    ],
    restore: ['ANN@acme.com', 'old@x.co', 'old@x.co'],
  })
  assert.deepEqual(exclude, [
    { email: 'ann@acme.com', first_name: 'Ann', last_name: 'Lee', company_name: 'Acme', company_domain: 'acme.com' },
    { email: 'bob@gmail.com', first_name: 'Bob', last_name: '', company_name: '', company_domain: 'bobco.io' },
  ])
  // An address both excluded and restored stays excluded.
  assert.deepEqual(restore, ['old@x.co'])
  assert.throws(() => normalizeExclusionInput({ exclude: [{ email: 'nope' }] }), /not an email/)
  assert.throws(() => normalizeExclusionInput({ exclude: [{ email: 'a@b.co' }, { email: 'c@b.co' }] }, 1), /At most 1/)
})

test('chunk', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
  assert.deepEqual(chunk([], 2), [])
})
