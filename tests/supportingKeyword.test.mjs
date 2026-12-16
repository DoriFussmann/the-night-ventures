import test from 'node:test'
import assert from 'node:assert/strict'
import { supportingKeywordFor } from '../lib/aeo/supportingKeyword.js'
import { blockingOverlaps, findKeywordOverlaps } from '../lib/keyword-overlap.js'

test('a pillar group has no supporting keyword; every other draft has one', () => {
  assert.equal(supportingKeywordFor({ group: { page_type: 'pillar' }, targetKeyword: 'capital raising services' }), '')
  assert.equal(supportingKeywordFor({ group: { page_type: 'supporting' }, targetKeyword: ' placement agent series a ' }), 'placement agent series a')
  assert.equal(supportingKeywordFor({ group: { page_type: 'supporting' }, targetKeyword: '', title: 'A title' }), 'A title')
  assert.equal(supportingKeywordFor({ group: null, targetKeyword: 'x' }), 'x')
  assert.equal(supportingKeywordFor(), '')
})

test('a comprehensive supporting draft is not refused as a second pillar article', () => {
  const live = [
    { slug: 'capital-raising-services', articleType: 'comprehensive', pillarKeyword: 'capital raising services', supportingKeyword: '', targetKeyword: 'capital raising services' },
  ]
  const draft = { slug: 'placement-agent-series-a', articleType: 'comprehensive', pillarKeyword: 'capital raising services', targetKeyword: 'placement agent series a' }
  // As saved before: no supporting keyword, so it reads as a pillar article.
  assert.equal(blockingOverlaps(findKeywordOverlaps({ ...draft, supportingKeyword: '' }, live))[0]?.rule, 'second-pillar')
  const supportingKeyword = supportingKeywordFor({ group: { page_type: 'supporting' }, targetKeyword: draft.targetKeyword })
  assert.deepEqual(blockingOverlaps(findKeywordOverlaps({ ...draft, supportingKeyword }, live)), [])
  // A real second pillar article is still refused.
  const pillarDraft = { ...draft, supportingKeyword: supportingKeywordFor({ group: { page_type: 'pillar' }, targetKeyword: draft.targetKeyword }) }
  assert.equal(blockingOverlaps(findKeywordOverlaps(pillarDraft, live))[0]?.rule, 'second-pillar')
})
