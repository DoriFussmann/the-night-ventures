import test from 'node:test'
import assert from 'node:assert/strict'
import { likeTerm, matchesExcluded, shapeExcluded, toCsv } from '../lib/analytics/outreachDnc.js'

test('shapeExcluded: one row per address, manual wins, earliest date, newest first', () => {
  const rows = shapeExcluded([
    { email: 'A@x.io', first_name: 'Ada', last_name: 'L', email_only: true, campaign_id: 'c1', created_at: '2026-12-10T00:00:00Z' },
    { email: 'a@x.io', email_only: false, campaign_id: 'c2', created_at: '2026-12-09T00:00:00Z', company_name: 'X' },
    { email: 'b@y.io', email_only: true, campaign_id: 'c1', created_at: '2026-12-11T00:00:00Z' },
    { email: '' },
  ])
  assert.deepEqual(rows.map((r) => r.email), ['b@y.io', 'a@x.io'])
  const a = rows[1]
  assert.equal(a.reason, 'manual')
  assert.equal(a.at, '2026-12-09T00:00:00Z')
  assert.equal(a.name, 'Ada L')
  assert.equal(a.company, 'X')
  assert.deepEqual(a.campaigns, ['c1', 'c2'])
  assert.equal(rows[0].reason, 'reply')
})

test('likeTerm escapes ilike wildcards; matchesExcluded searches email, name, company', () => {
  assert.equal(likeTerm(' 50%_off\\ '), '50\\%\\_off\\\\')
  assert.equal(likeTerm(''), '')
  const r = { email: 'ada@x.io', name: 'Ada Lovelace', company: 'Engines' }
  assert.ok(matchesExcluded(r, 'love'))
  assert.ok(matchesExcluded(r, 'ENGI'))
  assert.ok(matchesExcluded(r, ''))
  assert.ok(!matchesExcluded(r, 'bob'))
})

test('toCsv quotes and defuses formulas', () => {
  assert.equal(toCsv(['a', 'b'], [['x,y', '=SUM(1)'], ['say "hi"', '-1']]), 'a,b\r\n"x,y",\'=SUM(1)\r\n"say ""hi""",\'-1\r\n')
})
