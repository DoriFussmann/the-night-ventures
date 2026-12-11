import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chunk,
  emailOnlyFor,
  mergeExclusionRow,
  excludedBy,
  exclusionRow,
  holdingListName,
  jobState,
  keepFromSource,
  nameKey,
  sameEmailSet,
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

test('normalizeDailyLimit: number or numeric string only, whole, in range', () => {
  assert.equal(normalizeDailyLimit('30'), 30)
  assert.equal(normalizeDailyLimit(' 30 '), 30)
  assert.equal(normalizeDailyLimit(1), 1)
  assert.equal(normalizeDailyLimit(100), 100)
  assert.throws(() => normalizeDailyLimit(0), /1 to 100/)
  assert.throws(() => normalizeDailyLimit(101), /1 to 100/)
  assert.throws(() => normalizeDailyLimit(2.5), /whole number/)
  assert.throws(() => normalizeDailyLimit('2.5'), /whole number/)
  assert.throws(() => normalizeDailyLimit('1e1'), /whole number/)
  assert.throws(() => normalizeDailyLimit(true), /whole number/)
  assert.throws(() => normalizeDailyLimit([30]), /whole number/)
  assert.throws(() => normalizeDailyLimit(null), /whole number/)
  assert.throws(() => normalizeDailyLimit('abc', 'x@y.co'), /for x@y.co/)
})

const LIST = CAMPAIGNS[0].email_list
const sel = (email, from, to) => ({ email, field: 'selected', from, to })
const lim = (email, from, to) => ({ email, field: 'dailyLimit', from, to })
const warm = (email, from, to) => ({ email, field: 'warmup', from, to })

test('planInboxChanges: adds, removes, limit and warm-up diffs, order and Instantly casing kept', () => {
  const plan = planInboxChanges(
    rows(),
    [
      sel('a@send.co', true, false),
      lim('b@send.co', 40, '45'),
      warm('b@send.co', false, true),
      sel('d@send.co', false, true),
      lim('d@send.co', null, 10),
      sel('e@send.co', false, true),
      warm('e@send.co', true, false),
    ],
    ['A@send.co', 'b@send.co', 'shared@send.co']
  )
  // B@send.co is how the account list spells it.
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
  // An added inbox is written as Instantly spells it.
  const added = planInboxChanges(shapeInboxRows([{ email: 'New@Send.co', daily_limit: 5 }], CAMPAIGNS, MINE), [sel('new@send.co', false, true)], LIST)
  assert.deepEqual(added.emailList, [...LIST, 'New@Send.co'])
})

test('planInboxChanges: no change → empty plan', () => {
  const plan = planInboxChanges(rows(), [lim('a@send.co', 30, 30), warm('a@send.co', true, true), sel('a@send.co', true, true)], LIST)
  assert.equal(plan.listChanged, false)
  assert.deepEqual(plan.limitChanges, [])
  assert.deepEqual(plan.warmupOn, [])
  assert.deepEqual(plan.warmupOff, [])
})

test('planInboxChanges: refuses a change whose starting value Instantly no longer has', () => {
  assert.throws(() => planInboxChanges(rows(), [sel('a@send.co', false, true)], LIST), /changed in Instantly since you opened this/)
  assert.throws(() => planInboxChanges(rows(), [lim('a@send.co', 25, 40)], LIST), /changed in Instantly/)
  assert.throws(() => planInboxChanges(rows(), [lim('d@send.co', 10, 40), sel('d@send.co', false, true)], LIST), /changed in Instantly/)
  assert.throws(() => planInboxChanges(rows(), [warm('a@send.co', false, true)], LIST), /changed in Instantly/)
  try {
    planInboxChanges(rows(), [warm('a@send.co', false, true)], LIST)
  } catch (err) {
    assert.equal(err.statusCode, 400)
  }
})

test('planInboxChanges: settings only for inboxes that send the campaign after the save', () => {
  assert.throws(() => planInboxChanges(rows(), [lim('d@send.co', null, 10)], LIST), /does not send this campaign/)
  assert.throws(() => planInboxChanges(rows(), [sel('a@send.co', true, false), warm('a@send.co', true, false)], LIST), /does not send this campaign/)
})

test('planInboxChanges: refuses locked inboxes, unknown inboxes, bad input, an empty campaign', () => {
  assert.throws(() => planInboxChanges(rows(), [sel('c@send.co', false, true)], LIST), /another campaign \(Client X\)/)
  assert.throws(() => planInboxChanges(rows(), [lim('shared@send.co', 50, 10)], LIST), /emails per day in Instantly/)
  assert.throws(() => planInboxChanges(rows(), [warm('shared@send.co', true, false)], LIST), /warm-up in Instantly/)
  assert.throws(() => planInboxChanges(rows(), [sel('nobody@send.co', false, true)], LIST), /not an inbox/)
  assert.throws(() => planInboxChanges(rows(), [lim('a@send.co', 30, 9999)], LIST), /1 to 100/)
  assert.throws(() => planInboxChanges(rows(), [lim('a@send.co', 30, true)], LIST), /whole number/)
  assert.throws(() => planInboxChanges(rows(), [sel('a@send.co', 'true', false)], LIST), /true or false/)
  assert.throws(() => planInboxChanges(rows(), [{ email: 'a@send.co', field: 'status', from: 1, to: 2 }], LIST), /Unknown inbox setting/)
  assert.throws(() => planInboxChanges(rows(), [lim('a@send.co', 30, 31), lim('a@send.co', 30, 32)], LIST), /changed twice/)
  assert.throws(() => planInboxChanges(rows(), LIST.map((e) => sel(e, true, false)), LIST), /at least one inbox/)
  assert.throws(() => planInboxChanges(rows(), 'nope', LIST), /must be a list/)
  // An inbox on the campaign that the account list lacks: can be removed, not configured.
  const partial = shapeInboxRows(ACCOUNTS.slice(0, 1), CAMPAIGNS, MINE)
  assert.throws(() => planInboxChanges(partial, [lim('b@send.co', null, 10)], LIST), /not found in the workspace/)
  assert.throws(() => planInboxChanges(partial, [warm('b@send.co', false, true)], LIST), /not found in the workspace/)
  assert.deepEqual(planInboxChanges(partial, [sel('b@send.co', true, false)], LIST).removed, ['b@send.co'])
  // Removing a shared inbox from this campaign is allowed: it changes nothing for the other one.
  assert.deepEqual(planInboxChanges(rows(), [sel('shared@send.co', true, false)], LIST).removed, ['shared@send.co'])
})

test('sameEmailSet: ignores case, order and repeats', () => {
  assert.equal(sameEmailSet(['A@x.co', 'b@x.co'], ['b@x.co', 'a@x.co', 'a@x.co']), true)
  assert.equal(sameEmailSet(['a@x.co'], ['a@x.co', 'b@x.co']), false)
  assert.equal(sameEmailSet(null, []), true)
})

test('keepFromSource: only leads that name the source; none placed → unverified', () => {
  const leads = [
    { id: '1', campaign: MINE.toUpperCase() },
    { id: '2', campaign: OTHER },
    { id: '3' },
  ]
  const r = keepFromSource(leads, 'campaign', MINE)
  assert.deepEqual(r.kept.map((l) => l.id), ['1'])
  assert.equal(r.unverified, false)
  assert.equal(keepFromSource([{ id: '3' }, { id: '4', list_id: '' }], 'list_id', MINE).unverified, true)
  assert.equal(keepFromSource([], 'list_id', MINE).unverified, false)
  assert.deepEqual(keepFromSource([{ id: '5', list_id: '' }], 'list_id', '').kept, [])
})

test('nameKey: case, accents and spaces folded', () => {
  assert.equal(nameKey('  José  María '), 'jose maria')
  assert.equal(nameKey('ZOË'), 'zoe')
})

test('holdingListName and jobState', () => {
  assert.equal(holdingListName('Q1 founders'), 'Q1 founders — holding (TNV)')
  assert.equal(holdingListName(''), 'Campaign — holding (TNV)')
  assert.equal(jobState({ status: 'success' }), 'done')
  assert.equal(jobState({ status: 'failed' }), 'failed')
  assert.equal(jobState({ status: 'in-progress' }), 'running')
  assert.equal(jobState(null), 'running')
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
  assert.deepEqual(filterByFirstName([{ email: 'e@x.co', first_name: 'Élodie' }], 'elo').length, 1)
  assert.deepEqual(filterByFirstName([{ email: 'e@x.co', first_name: 'Elodie' }], 'Él').length, 1)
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
  // Accents folded.
  assert.equal(isExcluded({ email: 'a@acme.com', first_name: 'Ánn', last_name: 'Lée' }, ex), true)
})

test('excludedBy: a second address of the same person names the saved one', () => {
  const ex = [{ email: 'ann@acme.com', first_name: 'Ann', last_name: 'Lee' }]
  assert.equal(excludedBy({ email: 'ann.lee@acme.com', first_name: 'Ann', last_name: 'Lee' }, ex).email, 'ann@acme.com')
  assert.equal(excludedBy({ email: 'ann@acme.com' }, ex).email, 'ann@acme.com')
  assert.equal(excludedBy({ email: 'ann.lee@other.com', first_name: 'Ann', last_name: 'Lee' }, ex), null)
})

test('exclusionRow: from the lead Instantly has, else from the browser', () => {
  assert.deepEqual(
    exclusionRow('ann@acme.com', { first_name: 'Ann', last_name: 'Lee', company_name: 'Acme Inc' }, { firstName: 'Typo', companyName: 'Wrong' }),
    { email: 'ann@acme.com', first_name: 'Ann', last_name: 'Lee', company_name: 'Acme Inc', company_domain: 'acme.com' }
  )
  assert.deepEqual(exclusionRow('bob@gmail.com', null, { firstName: 'Bob', lastName: 'Ray', companyDomain: 'bobco.io' }), {
    email: 'bob@gmail.com',
    first_name: 'Bob',
    last_name: 'Ray',
    company_name: '',
    company_domain: 'bobco.io',
  })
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
  assert.deepEqual(row, { id: 'l1', email: 'ann@acme.com', firstName: 'Ann', lastName: 'Lee', companyName: 'Acme', where: 'holding', status: 'Unsubscribed', excluded: true, excludedBy: 'ann@acme.com', emailOnly: false })
})

test('email-only exclusions match only their own address (excludedBy, isExcluded, splitHolding, shapeLeadRow)', () => {
  const only = [{ email: 'ann@acme.com', first_name: 'Ann', last_name: 'Lee', company_domain: 'acme.com', email_only: true }]
  assert.equal(excludedBy({ email: 'ANN@acme.com' }, only)?.email, 'ann@acme.com')
  assert.equal(isExcluded({ email: 'a.lee@acme.com', first_name: 'Ann', last_name: 'Lee' }, only), false)
  assert.equal(isExcluded({ email: 'ann.lee@gmail.com', first_name: 'Ann', last_name: 'Lee', company_domain: 'acme.com' }, only), false)
  // A person row next to it still matches by name.
  const both = [...only, { email: 'bob@acme.com', first_name: 'Bob', last_name: 'Ray', company_domain: 'acme.com' }]
  assert.equal(isExcluded({ email: 'b.ray@acme.com', first_name: 'Bob', last_name: 'Ray' }, both), true)
  const { allowed, heldBack } = splitHolding(
    [
      { id: '1', email: 'ann@acme.com', first_name: 'Ann', last_name: 'Lee' },
      { id: '2', email: 'a.lee@acme.com', first_name: 'Ann', last_name: 'Lee' },
    ],
    only
  )
  assert.deepEqual(heldBack.map((l) => l.id), ['1'])
  assert.deepEqual(allowed.map((l) => l.id), ['2'])
  const exact = shapeLeadRow({ id: 'l', email: 'ann@acme.com', first_name: 'Ann', last_name: 'Lee' }, 'campaign', only)
  assert.equal(exact.excluded, true)
  assert.equal(exact.emailOnly, true)
  const other = shapeLeadRow({ id: 'm', email: 'a.lee@acme.com', first_name: 'Ann', last_name: 'Lee' }, 'campaign', only)
  assert.equal(other.excluded, false)
})

test('emailOnlyFor: manual upgrades to person, automatic never downgrades a person row', () => {
  assert.equal(emailOnlyFor(false, null), false)
  assert.equal(emailOnlyFor(false, { email_only: true }), false, 'manual upgrades')
  assert.equal(emailOnlyFor(true, null), true)
  assert.equal(emailOnlyFor(true, { email_only: true }), true)
  assert.equal(emailOnlyFor(true, { email_only: false }), false, 'never downgraded')
})

test('normalizeExclusionInput: cleans, dedupes, rejects bad addresses and too many', () => {
  const { exclude, restore, recheck } = normalizeExclusionInput({
    exclude: [
      { email: ' Ann@Acme.com ', firstName: 'Ann', lastName: 'Lee', companyName: 'Acme' },
      { email: 'ann@acme.com' },
      { email: 'bob@gmail.com', firstName: 'Bob', companyDomain: 'https://bobco.io' },
    ],
    restore: ['ANN@acme.com', 'old@x.co', { email: 'old@x.co' }, { email: 'Cy@x.co', firstName: 'Cy', lastName: 'Ng' }],
    recheck: ['gone@x.co', 'GONE@x.co', 'old@x.co', 'nope'],
  })
  assert.deepEqual(exclude, [
    { email: 'ann@acme.com', firstName: 'Ann', lastName: 'Lee', companyName: 'Acme', companyDomain: '' },
    { email: 'bob@gmail.com', firstName: 'Bob', lastName: '', companyName: '', companyDomain: 'https://bobco.io' },
  ])
  // An address both excluded and let back in stays excluded.
  assert.deepEqual(restore, [
    { email: 'old@x.co', first_name: '', last_name: '' },
    { email: 'cy@x.co', first_name: 'Cy', last_name: 'Ng' },
  ])
  assert.deepEqual(recheck, ['gone@x.co'])
  assert.throws(() => normalizeExclusionInput({ exclude: [{ email: 'nope' }] }), /not an email/)
  assert.throws(() => normalizeExclusionInput({ exclude: [{ email: 'a@b.co' }], recheck: ['c@b.co'] }, 1), /At most 1/)
})

test('chunk', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
  assert.deepEqual(chunk([], 2), [])
})

test('isExcluded: regional free mail and placeholder names never match by name', () => {
  const saved = [{ email: 'john.smith@hotmail.co.uk', first_name: 'John', last_name: 'Smith', company_domain: '' }]
  assert.equal(isExcluded({ email: 'jsmith77@hotmail.co.uk', first_name: 'John', last_name: 'Smith' }, saved), false)
  assert.equal(isExcluded({ email: 'john.smith@hotmail.co.uk', first_name: 'J', last_name: 'S' }, saved), true)
  const dots = [{ email: 'a@acme.com', first_name: 'John', last_name: '.', company_domain: 'acme.com' }]
  assert.equal(isExcluded({ email: 'b@acme.com', first_name: 'John', last_name: '.' }, dots), false)
})

test('mergeExclusionRow: a saved row is never blanked or downgraded', () => {
  const saved = { email: 'ada@acme.com', first_name: 'Ada', last_name: 'Lovelace', company_name: 'Acme', company_domain: 'acme.com', email_only: false, created_by: 'u1' }
  const blank = { email: 'ada@acme.com', first_name: '', last_name: '', company_name: '', company_domain: 'acme.com' }
  // Email-only over a person row: names untouched, stays a person row, author kept.
  assert.deepEqual(mergeExclusionRow(saved, blank, { emailOnly: true }), { ...saved })
  // Email-only over an email-only row: stays email-only, names untouched.
  assert.equal(mergeExclusionRow({ ...saved, email_only: true }, { ...blank, first_name: 'X' }, { emailOnly: true }).first_name, 'Ada')
  assert.equal(mergeExclusionRow({ ...saved, email_only: true }, blank, { emailOnly: true }).email_only, true)
  // Manual with blank values keeps the saved ones; non-empty ones win; upgrades; author only replaced by a real user.
  const manual = mergeExclusionRow({ ...saved, email_only: true }, { ...blank, company_name: 'Acme Ltd' }, { userId: null })
  assert.deepEqual(manual, { ...saved, company_name: 'Acme Ltd', email_only: false, created_by: 'u1' })
  assert.equal(mergeExclusionRow(saved, blank, { userId: 'u2' }).created_by, 'u2')
  // No saved row: the new values.
  assert.deepEqual(mergeExclusionRow(null, blank, { emailOnly: true }), { ...blank, email_only: true, created_by: null })
})

test('splitContacted keeps out addresses already contacted, by address only, case-insensitive', async () => {
  const { splitContacted, leadEmails } = await import('../lib/analytics/outreachControls.js')
  const leads = [
    { id: '1', email: 'Ada@Startup.io', first_name: 'Ada' },
    { id: '2', email: 'bob@startup.io', first_name: 'Bob' },
    { id: '3', email: '' },
    { email: 'noid@x.io' },
  ]
  const { fresh, already } = splitContacted(leads, new Set(['ada@startup.io']))
  assert.deepEqual(already.map((l) => l.id), ['1'])
  assert.deepEqual(fresh.map((l) => l.id), ['2'])
  assert.deepEqual(splitContacted(leads, null).fresh.map((l) => l.id), ['1', '2'])
  assert.deepEqual(leadEmails([{ email: 'A@x.io' }, { email: 'a@x.io' }, { email: '' }, { email: 'nope' }]), ['a@x.io'])
})

test('filterLeads searches one field; parseEmailList cleans pasted addresses', async () => {
  const { filterLeads, parseEmailList } = await import('../lib/analytics/outreachControls.js')
  const leads = [
    { id: '1', email: 'ada@engines.io', first_name: 'Ada', last_name: 'Lovelace', company_name: 'Analytical Engines' },
    { id: '2', email: 'bob@acme.com', first_name: 'Bob', last_name: 'Adams', company_name: 'Acme' },
  ]
  assert.deepEqual(filterLeads(leads, 'first', 'ad').map((l) => l.id), ['1'])
  assert.deepEqual(filterLeads(leads, 'last', 'ad').map((l) => l.id), ['2'])
  assert.deepEqual(filterLeads(leads, 'email', '@acme').map((l) => l.id), ['2'])
  assert.deepEqual(filterLeads(leads, 'company', 'ENGINE').map((l) => l.id), ['1'])
  assert.deepEqual(filterLeads(leads, 'company', 'a'), [])
  assert.deepEqual(filterLeads(leads, 'nonsense', 'bo').map((l) => l.id), ['2'])
  const p = parseEmailList('Jane@Acme.com\nbob@x.io, "Ceo" <ceo@y.co>; mailto:a@b.cd jane@acme.com nope')
  assert.deepEqual(p.valid, ['jane@acme.com', 'bob@x.io', 'ceo@y.co', 'a@b.cd'])
  assert.ok(p.invalid.includes('nope'))
  assert.equal(parseEmailList('a@b.co c@d.co', 1).over, 1)
})
