// The machinery of the actions: kinds, keys, merging, the reply that words them, the plan of writes, the list as
// shown. (The rules A to G of the outcomes model were replaced by the recommendations of the diagnosis by rung:
// fanOutRecommend.test.mjs.)
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_SETTINGS, PROMPT_KEYS, mergeSettings, placeholders } from '../lib/fan-out/core.js'
import {
  ACTION_KINDS,
  ACTION_KIND_KEYS,
  MONITOR_KEY,
  comparesWith,
  evidenceLine,
  groupActions,
  isNewAction,
  mergeFresh,
  newRow,
  pageKey,
  parseActions,
  planActionWrites,
  removeScenario,
  salvageActions,
  sameKey,
  themeKey,
} from '../lib/fan-out/actions.js'

const page = (url, title = '') => ({ url, domain: new URL(url).hostname, title })
const fin = (key, sid, points, extra = {}) => ({ key, type: 'new_article', worded: true, dropWhy: '', title: `Write ${key}`, what: 'Write it.', why: 'In 3 of 9.', points, searches: [key], target: { url: '' }, evidence: [{ situation_id: sid, result_id: `r-${key}`, prompt_id: 'p', code: 'F1', line: key }], spec: { order: 5 }, ...extra })

/** The operations of a plan applied to rows in memory, the way the handler applies them. */
function applyOps(ops, existing, sid, personaIds = []) {
  let rows = existing.map((r) => ({ ...r }))
  let n = 0
  for (const o of ops.filter((x) => x.op !== 'remove')) {
    if (o.op === 'merge') { const r = rows.find((x) => x.id === o.id); Object.assign(r, mergeFresh(r, o.fresh, sid, 'now')); continue }
    const clash = rows.find((x) => x.status === 'open' && x.key === o.row.key)
    if (clash) Object.assign(clash, mergeFresh(clash, o.fresh, sid, 'now'))
    else rows.push({ ...o.row, id: `new${(n += 1)}`, created_at: `z${n}` })
  }
  for (const o of ops.filter((x) => x.op === 'remove')) {
    const r = rows.find((x) => x.id === o.id)
    const patch = removeScenario(r, sid, personaIds, 'now')
    if (patch) Object.assign(r, patch)
    else rows = rows.filter((x) => x !== r)
  }
  return rows
}

test('two actions of one pass that match the same open entry make one merge; two that match each other make one entry', () => {
  // The reviewer's example: {apple banana cherry damson elder fig} matches both; the two do not match each other.
  const entry = { id: 'e1', company_id: 'co', key: 'new_article:theme:apple banana cherry damson elder fig', type: 'new_article', status: 'open', title: 'Fruit', what: 'x', evidence: [{ situation_id: 'old', result_id: 'r0', line: 'old' }], spec: {} }
  const a = fin('new_article:theme:apple banana cherry damson', 's1', ['A1'])
  const b = fin('new_article:theme:cherry damson elder fig', 's1', ['B1'])
  assert.ok(sameKey(a.key, entry.key) && sameKey(b.key, entry.key) && !sameKey(a.key, b.key))
  const { ops } = planActionWrites({ finals: [a, b], ruleKeys: [a.key, b.key], existing: [entry], situationId: 's1' })
  assert.deepEqual(ops.map((o) => [o.op, o.id]), [['merge', 'e1']])
  const [row] = applyOps(ops, [entry], 's1')
  assert.deepEqual(row.evidence.map((e) => e.line), ['old', a.key, b.key])
  assert.deepEqual(row.spec.points, ['A1', 'B1'])
  // No entry: a chain of near wordings is one new entry.
  const c3 = fin('new_article:theme:apple banana cherry damson elder', 's1', ['C1']) // matches a and b, which do not match each other
  const plan = planActionWrites({ finals: [a, b, c3], ruleKeys: [], existing: [], situationId: 's1' })
  assert.equal(plan.ops.length, 1)
  assert.deepEqual(plan.ops[0].row.evidence.length, 3)
})

test('a page compares itself with a brand only when the brand is a whole word next to "alternatives", "vs" or "compare"', () => {
  const p = (path, title = '') => ({ url: `https://heyrupert.com${path}`, title })
  assert.ok(comparesWith(p('/articles/openvc-alternatives/'), ['OpenVC']))
  assert.ok(comparesWith(p('/x', 'Alternatives to OpenVC for founders'), ['OpenVC']))
  assert.ok(comparesWith(p('/rupert-vs-visible'), ['Visible']))
  assert.ok(!comparesWith(p('/invisible-alternatives'), ['Visible']))
  assert.ok(!comparesWith(p('/signals-vs-noise'), ['Signal']))
  assert.ok(!comparesWith(p('/openvc-review'), ['OpenVC']))
  assert.ok(comparesWith(p('/signal-by-nfx-alternatives'), ['Signal by NFX']))
})

test('every address from the data is a link only when it is a web address', () => {
  const ui = readFileSync(new URL('../src/pages/tools/fanOut/Results.jsx', import.meta.url), 'utf8')
  const hrefs = ui.match(/href=\{[^}]*\}/g) || []
  assert.deepEqual(hrefs, ['href={url}'])
  assert.ok(ui.includes('return isWebUrl(url) ? <a'))
})

test('the placeholders of the actions template are registered like the others', () => {
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_actions), ['{company}', '{scenario}', '{count}', '{candidates}', '{own_pages}', '{not_offered}', '{types}'])
  assert.ok(PROMPT_KEYS.includes('prompt_actions'))
  // A saved template with other fields falls back to the default.
  assert.equal(mergeSettings({ prompt_actions: 'Only {company}.' }).prompt_actions, DEFAULT_SETTINGS.prompt_actions)
  const card = readFileSync(new URL('../src/pages/admin/FanOutSettingsCard.jsx', import.meta.url), 'utf8')
  const line = card.split('\n').find((l) => l.includes('["prompt_actions"'))
  assert.ok(line)
  for (const f of placeholders(DEFAULT_SETTINGS.prompt_actions)) assert.ok(line.includes(f), f)
})

test('the list as shown: the kinds in the order of work, open first; the rows of the earlier reading under "Earlier"', () => {
  assert.equal(ACTION_KINDS.monitor.who, 'The engine')
  const rows = [
    { id: 1, key: MONITOR_KEY, type: 'monitor', status: 'open', evidence: [{ situation_id: 's1' }], spec: { order: 8 } },
    { id: 2, key: 'upgrade_article:x.com/a', type: 'upgrade_article', status: 'done', evidence: [{ situation_id: 's1' }], spec: { order: 0 } },
    { id: 3, key: 'upgrade_article:x.com/b', type: 'upgrade_article', status: 'open', evidence: [{ situation_id: 's2' }], spec: { order: 2 } },
    { id: 4, key: null, type: 'article', status: 'done', evidence: [{ situation_id: 's1' }] },
  ]
  const all = groupActions(rows, { situationId: 's1' })
  assert.deepEqual(all.groups.map((g) => [g.type, g.rows.map((r) => r.id)]), [['upgrade_article', [3, 2]], ['monitor', [1]]])
  assert.deepEqual(all.earlier.map((r) => r.id), [4])
  assert.deepEqual(groupActions(rows, { situationId: 's1', all: false }).groups.map((g) => g.rows.map((r) => r.id)), [[2], [1]])
  assert.ok(isNewAction(rows[0]) && !isNewAction(rows[3]))
})

test('a reply cut off before its end still gives the actions it finished; one with nothing whole is refused', async () => {
  const { parseActions, salvageActions } = await import('../lib/fan-out/actions.js')
  const cands = [{ id: 'c1', type: 'upgrade_article' }, { id: 'c2', type: 'off_site' }, { id: 'c3', type: 'new_article' }]
  const cut = '```json\n{\n  "actions": [\n    {"id": "c1", "keep": true, "type": "upgrade_article", "title": "Add a cost column", "what": "Add a column that says \\"cost\\" {per month}.", "points": ["one"], "why": "Cited in 3 of 15 answers."},\n    {"id": "c2", "keep": true, "type": "off_site", "title": "Get listed", "what": "Ask the owner.", "points": [], "why": "Cited in 11 of 15."},\n    {"id": "c3", "keep": true, "type": "new_article", "title": "Write a gui'
  assert.deepEqual(salvageActions(cut).map((x) => x.id), ['c1', 'c2'])
  const got = parseActions(cut, cands)
  assert.deepEqual(got.map((x) => [x.id, x.keep]), [['c1', true], ['c2', true]])
  assert.ok(got[0].what.includes('{per month}'))
  assert.throws(() => parseActions('{"actions": [{"id": "c1", "title": "cut', cands))
})

test('the new kinds: a technical fix and ranking work, both for the SEO agency', () => {
  assert.deepEqual(ACTION_KIND_KEYS, ['upgrade_article', 'change_core_page', 'off_site', 'new_article', 'add_core_page', 'decision', 'monitor', 'technical_fix', 'agency_seo'])
  assert.equal(ACTION_KINDS.technical_fix.who, 'Your SEO agency')
  assert.equal(isNewAction({ key: 'technical_fix:heyrupert.com/x:robots', type: 'technical_fix' }), true)
  assert.equal(evidenceLine({ code: 'F010', prompt: 'Cost', rung: 'cited', line: 'Cited, not named in 6 of 15 answers.' }), 'F010 · Cost · Cited, not named · Cited, not named in 6 of 15 answers.')
  assert.equal(evidenceLine({ code: 'F002', prompt: 'Quality', outcome: 'behind', line: 'x' }), 'F002 · Quality · Named, behind · x')
})

test('writing the list: done and dismissed entries are never reopened or rewritten; an entry the pass no longer makes loses this Scenario\'s evidence', () => {
  const ev = (sit, extra = {}) => ({ situation_id: sit, result_id: `r-${sit}`, prompt_id: 'p', line: 'x', ...extra })
  const fresh = (key, extra = {}) => ({ key, type: 'new_article', worded: true, dropWhy: '', title: 'T', what: 'W', why: 'Y', points: ['a'], searches: ['q'], target: { url: '' }, evidence: [ev('s1')], spec: { rung: 'not_retrieved' }, ...extra })
  const k1 = themeKey('new_article', 'investor outreach pricing')
  const k2 = themeKey('new_article', 'raise seed round')
  const k3 = pageKey('change_core_page', 'https://heyrupert.com/pricing')
  const existing = [
    { id: 'done1', key: k1, type: 'new_article', status: 'done', evidence: [ev('s1')], created_at: '1' },
    { id: 'open2', key: k2, type: 'new_article', status: 'open', evidence: [ev('s1'), ev('s2')], spec: {}, created_at: '2' },
    { id: 'open3', key: k3, type: 'change_core_page', status: 'open', evidence: [ev('s1')], spec: {}, created_at: '3' },
  ]
  const { ops } = planActionWrites({ companyId: 'co', finals: [fresh(k1), fresh(k2)], existing, situationId: 's1' })
  assert.deepEqual(ops.map((o) => [o.op, o.id || o.row?.key]), [['merge', 'open2'], ['remove', 'open3']])
  // The entry another Scenario also leads to keeps that Scenario's evidence; one with none left is deleted (WIP: kept by the handler).
  assert.deepEqual(removeScenario(existing[1], 's1').evidence.map((e) => e.situation_id), ['s2'])
  assert.equal(removeScenario(existing[2], 's1'), null)
})

test('a merge keeps what the user did: the brief made, and an optional recommendation accepted', () => {
  const cur = { id: 'a', key: 'k', type: 'new_article', status: 'open', evidence: [{ situation_id: 's1', result_id: 'r', prompt_id: 'p', line: 'x' }], spec: { optional: true, accepted: '2026-12-17T10:00:00Z', brief: { id: 'b1' } } }
  const patch = mergeFresh(cur, { key: 'k', type: 'new_article', worded: true, title: 'T', what: 'W', why: 'Y', points: [], searches: [], target: {}, evidence: [{ situation_id: 's1', result_id: 'r', prompt_id: 'p', line: 'y' }], spec: { optional: true } }, 's1', 'now')
  assert.equal(patch.spec.accepted, '2026-12-17T10:00:00Z')
  assert.deepEqual(patch.spec.brief, { id: 'b1' })
  assert.equal(newRow({ key: 'k', type: 'technical_fix', title: 'T', what: 'W', why: 'Y', points: ['a', 'b', 'c', 'd'], searches: [], target: { url: 'https://heyrupert.com/x' }, evidence: [], spec: { issue: 'robots' } }, { companyId: 'co', situationId: 's1' }).spec.points.length, 3)
  assert.equal(MONITOR_KEY, 'monitor:keep-what-works')
})

test('a merge never moves a To Do entry to Optional: it stays optional only if it already was', () => {
  const ev = [{ situation_id: 's1', result_id: 'r', prompt_id: 'p', line: 'x' }]
  const fresh = (key, optional) => ({ key, type: key.startsWith('off_site') ? 'off_site' : 'new_article', worded: true, title: 'T', what: 'W', why: 'Y', points: [], searches: [], target: {}, evidence: ev, spec: optional ? { optional: true } : {} })
  for (const key of ['off_site:proof', 'new_article:theme:investor outreach pricing']) {
    const todo = { id: 'a', key, type: fresh(key).type, status: 'open', evidence: ev, spec: {} }
    assert.equal(mergeFresh(todo, fresh(key, true), 's1', 'now').spec.optional, undefined, key)
    const opt = { ...todo, spec: { optional: true } }
    assert.equal(mergeFresh(opt, fresh(key, true), 's1', 'now').spec.optional, true, key)
    assert.equal(mergeFresh(opt, fresh(key, false), 's1', 'now').spec.optional, undefined, key)
  }
})
