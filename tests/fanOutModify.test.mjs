// Additions to an existing article: the pure rules (lib/fan-out/modify.js) and the three server actions
// (lib/fan-out/modifyServer.js) on an in-memory database, with the AI and the site stubbed. Nothing leaves the machine.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fakeDb } from './fixtures/fanOutFakeDb.mjs'
import { DEFAULT_SETTINGS, PROMPT_KEYS, mergeSettings, placeholders } from '../lib/fan-out/core.js'
import { MAX_ADDITIONS, addOnly, additionsBranchName, anchorsOf, applyAdditions, buildModifyPrompt, checkAddition, modifiable, modificationMarkdown, modifiedFile, outlineOf, parseModify, placeLine, slugOfUrl } from '../lib/fan-out/modify.js'
import { actionModify, modificationDiscard, modificationPublish, modificationSend } from '../lib/fan-out/modifyServer.js'
import { mergeFresh } from '../lib/fan-out/actions.js'
import { bumpUpdatedDate } from '../lib/article-updates/wts.js'
import { parseArticleMarkdown } from '../lib/wire-internal-links/plan.js'

const BODY = [
  'Raising a seed round takes longer than founders plan for.',
  '',
  '## The Short Answer',
  '',
  'Most founders need 40 to 60 investor conversations.',
  '',
  '## How to build the list',
  '',
  'Start from investors who funded companies like yours.',
  '',
  '```md',
  '## not a heading: it is inside a code fence',
  '```',
  '',
  '## Where Things Stand',
  '',
  '<!-- WHERE-THINGS-STAND:START -->',
  'As of December 2026, rounds take about four months.',
  '<!-- WHERE-THINGS-STAND:END -->',
  '',
  '## Key Takeaways',
  '',
  '- Start early.',
  '',
].join('\n')
const RAW = `---\ntitle: "How to find seed investors"\nslug: how-to-find-seed-investors\ndate: 2026-10-01\nupdatedDate: 2026-10-02\ntargetKeyword: find seed investors\n---\n${BODY}`
const TABLE = '| Tool | Price |\n| --- | --- |\n| A | $10 |'
const add = (o) => ({ kind: 'line', place: 'section', anchor: 'How to build the list', heading: '', markdown: 'A new line about warm introductions.', why: 'x', serves: [], ...o })

test('the outline: ## sections outside code fences, the protected ones, and the anchors the AI may name', () => {
  const o = outlineOf(BODY)
  assert.deepEqual(o.sections.map((s) => [s.heading, s.protected]), [['The Short Answer', false], ['How to build the list', false], ['Where Things Stand', true], ['Key Takeaways', true]])
  assert.deepEqual(anchorsOf(BODY), ['- The Short Answer', '- How to build the list'])
  assert.equal(o.lines[o.intro.end], 'Raising a seed round takes longer than founders plan for.')
  // A section's end is its last line with text: the closing fence here, not the blank line after it.
  assert.equal(o.lines[o.sections[1].end], '```')
})

test('one addition: what is refused before it is ever placed', () => {
  assert.equal(checkAddition(add({})).ok, true)
  const why = (o) => checkAddition(add(o)).reason || ''
  assert.match(why({ kind: 'rewrite' }), /no kind/)
  assert.match(why({ place: 'replace' }), /no place/)
  assert.match(why({ markdown: '  \n ' }), /empty/)
  assert.match(why({ markdown: '## A heading of its own\ntext' }), /heading/)
  assert.match(why({ markdown: 'a\n---\nb' }), /"---"/)
  assert.match(why({ markdown: 'x <!-- CMS-INTERNAL --> y' }), /comment/)
  assert.match(why({ markdown: 'x <script>alert(1)</script>' }), /HTML/)
  assert.match(why({ markdown: '[x](javascript:alert(1))' }), /not a web address/)
  assert.match(why({ markdown: 'import X from "y"' }), /code/)
  assert.match(why({ kind: 'table', markdown: 'no table here' }), /table/)
  assert.match(why({ kind: 'section', place: 'new_section', heading: '' }), /no heading/)
  assert.match(why({ place: 'section', anchor: '' }), /which section/)
  assert.match(why({ kind: 'section', place: 'intro' }), /Only a line/)
  assert.match(why({ markdown: 'x'.repeat(700) }), /at most 600/)
  assert.match(why({ markdown: '```js\nopen fence' }), /fence/)
  // ### inside a block is fine, and a "## " inside a closed code fence is not a heading.
  assert.equal(checkAddition(add({ kind: 'faq', markdown: '### Is it free?\n\nYes.' })).ok, true)
  assert.equal(checkAddition(add({ kind: 'section', markdown: '```\n## in a fence\n```' })).ok, true)
})

test('additions are placed between the article\'s lines, and every line of the article survives, in order', () => {
  const made = applyAdditions(BODY, [
    add({ id: 'a1', place: 'intro', anchor: '', markdown: 'Rupert writes the outreach for you.' }),
    add({ id: 'a2' }),
    add({ id: 'a3', kind: 'table', place: 'new_section', anchor: '', heading: 'Seed investor tools compared', markdown: TABLE }),
    add({ id: 'a4', kind: 'faq', place: 'new_section', anchor: 'The Short Answer', heading: 'Common questions', markdown: '### How long?\n\nFour months.' }),
  ])
  assert.deepEqual(made.refused, [])
  assert.deepEqual(made.applied.map((a) => a.id), ['a1', 'a4', 'a2', 'a3'])
  assert.ok(addOnly(BODY, made.body))
  const lines = made.body.split('\n')
  const at = (t) => lines.indexOf(t)
  // The intro line sits under the introduction, before the first section.
  assert.ok(at('Rupert writes the outreach for you.') > 0 && at('Rupert writes the outreach for you.') < at('## The Short Answer'))
  // A new section after a named one comes before the next section.
  assert.ok(at('## Common questions') > at('Most founders need 40 to 60 investor conversations.') && at('## Common questions') < at('## How to build the list'))
  // An addition at the end of a section lands after its last line (the closing fence), before the next heading.
  assert.ok(at('A new line about warm introductions.') > at('```') && at('A new line about warm introductions.') < at('## Seed investor tools compared'))
  // A new section with no place named goes before the first protected section.
  assert.ok(at('## Seed investor tools compared') < at('## Where Things Stand'))
  // Every block has a blank line on each side, and no two blank lines were made where there was one.
  for (const m of made.marks) { assert.equal(lines[m.from - 1], ''); assert.equal(lines[m.to + 1], '') }
  assert.ok(!/\n\n\n\n/.test(made.body))
  // Taking the marked lines (and one blank beside each) out gives the article back, byte for byte.
  const drop = new Set()
  for (const m of [...made.marks].reverse()) { for (let i = m.from; i <= m.to; i += 1) drop.add(i); drop.add(lines[m.to + 1] === '' && lines[m.from - 1] === '' ? m.to + 1 : -1) }
  assert.equal(lines.filter((_, i) => !drop.has(i)).join('\n'), BODY)
})

test('an addition that does not fit the article is refused, and the rest still goes in', () => {
  const made = applyAdditions(BODY, [
    add({ id: 'gone', anchor: 'A section that is not there' }),
    add({ id: 'wts', anchor: 'Where Things Stand' }),
    add({ id: 'after-kt', kind: 'section', place: 'new_section', anchor: 'Key Takeaways', heading: 'More', markdown: 'Text.' }),
    add({ id: 'dup-h', kind: 'section', place: 'new_section', anchor: '', heading: 'the short answer', markdown: 'Text again.' }),
    add({ id: 'said', markdown: 'Start from investors who funded companies like yours.' }),
    add({ id: 'off', on: false }),
    add({ id: 'ok' }),
  ])
  assert.deepEqual(made.applied.map((a) => a.id), ['ok'])
  assert.deepEqual(made.refused.map((r) => r.id), ['gone', 'wts', 'after-kt', 'dup-h', 'said'])
  assert.match(made.refused[1].reason, /Nothing is added to "Where Things Stand"/)
  assert.match(made.refused[4].reason, /already says this/)
  // An article with no introduction takes no intro line; one with no sections takes a new section at its end.
  assert.match(applyAdditions('## Only\n\nText.', [add({ id: 'i', place: 'intro', anchor: '' })]).refused[0].reason, /no introduction/)
  const flat = applyAdditions('Just text.', [add({ id: 'n', kind: 'section', place: 'new_section', anchor: '', heading: 'New', markdown: 'More.' })])
  assert.equal(flat.body, 'Just text.\n\n## New\n\nMore.')
  // Two new sections of one pass never share a heading; at most MAX_ADDITIONS are placed.
  const twice = applyAdditions(BODY, [1, 2].map((n) => add({ id: `s${n}`, kind: 'section', place: 'new_section', anchor: '', heading: 'Same', markdown: `Text ${n}.` })))
  assert.deepEqual([twice.applied.length, twice.refused.length], [1, 1])
  const many = applyAdditions(BODY, Array.from({ length: MAX_ADDITIONS + 3 }, (_, i) => add({ id: `m${i}`, markdown: `Line number ${i} of the additions.` })))
  assert.equal(many.applied.length, MAX_ADDITIONS)
})

test('addOnly: true only when nothing of the original changed', () => {
  assert.equal(addOnly('a\nb\nc', 'a\nx\nb\nc\ny'), true)
  assert.equal(addOnly('a\nb\nc', 'a\nc'), false)
  assert.equal(addOnly('a\nb\nc', 'a\nB\nc'), false)
  assert.equal(addOnly('a\nb', 'b\na'), false)
  assert.equal(addOnly('a\na', 'a\nx'), false)
})

test('the file: frontmatter untouched but for updatedDate, the body with the additions, and it still parses', () => {
  const made = modifiedFile(RAW, parseArticleMarkdown(RAW, 'x.md').body, [add({ id: 'a1' })], { isoDate: '2026-12-21', bumpDate: bumpUpdatedDate })
  assert.equal(made.ok, true)
  const head = (s) => s.slice(0, s.indexOf('\n---\n', 4) + 5)
  assert.equal(head(made.content), head(RAW).replace('updatedDate: 2026-10-02', 'updatedDate: 2026-12-21'))
  const parsed = parseArticleMarkdown(made.content, 'x.md')
  assert.deepEqual([parsed.ok, parsed.data.title, parsed.data.targetKeyword, parsed.data.updatedDate], [true, 'How to find seed investors', 'find seed investors', '2026-12-21'])
  assert.ok(addOnly(BODY, parsed.body) && parsed.body.includes('A new line about warm introductions.'))
  // A date in the article's own text is never taken for the frontmatter's.
  const dated = modifiedFile(RAW.replace('Start from investors', 'date: 2020-01-01\nStart from investors'), BODY.replace('Start from investors', 'date: 2020-01-01\nStart from investors'), [add({ id: 'a1' })], { isoDate: '2026-12-21', bumpDate: bumpUpdatedDate })
  assert.ok(dated.content.includes('\ndate: 2020-01-01\nStart from investors'))
  // Nothing to place, or a body that is not the file's: nothing is produced.
  assert.equal(modifiedFile(RAW, BODY, [add({ id: 'x', anchor: 'Nope' })]).ok, false)
  assert.match(modifiedFile(RAW, 'another text', [add({})]).error, /could not be read/)
  assert.match(modifiedFile('---\na: 1\n---\n', '', [add({})]).error, /no text/)
})

const action = {
  id: randomUUID(), type: 'upgrade_article', status: 'open', title: 'Add a comparison table to the seed investors article',
  what: 'Add a table of tools.', why: 'Retrieved in 9 of 15 answers, cited in 0.', page: 'https://www.rupert.localhost/articles/how-to-find-seed-investors/',
  searches: ['best tools to find seed investors'],
  spec: { target_url: 'https://www.rupert.localhost/articles/how-to-find-seed-investors/', risk: { verdict: 'low', clicks: 1, impressions: 20 }, modify: true, points: ['A table: tool, price'], lacks: ['a table of tools with prices'], rule: ['Retrieved, not cited · less on the subject than the cited pages'], searches: ['best tools to find seed investors', 'seed investor database comparison'], winning_pages: [{ url: 'https://lists.example/best', runs: 6 }] },
  evidence: [{ situation_id: 's1', code: 'F003' }, { situation_id: 's2', code: 'F001' }],
}
const reply = JSON.stringify({ additions: [
  { kind: 'table', place: 'new_section', anchor: 'How to build the list', heading: 'Best tools to find seed investors, compared', markdown: TABLE, why: 'The cited pages have a table.', serves: ['best tools to find seed investors'] },
  { kind: 'line', place: 'section', anchor: 'the short answer', markdown: 'A database gives you names; you still write the emails.', why: 'States the limit.', serves: [] },
  { kind: 'line', place: 'section', anchor: 'Key Takeaways', markdown: 'One more takeaway for the list.', why: '', serves: [] },
  { kind: 'section', place: 'new_section', anchor: '', heading: 'Best tools to find seed investors, compared', markdown: 'A second section under the same heading.', why: '', serves: [] },
  { kind: 'line', place: 'section', anchor: 'The Short Answer', markdown: '# A title', why: '', serves: [] },
] })

test('the request: the article as data, its sections as the only places, the searches word for word; a place in the admin settings', () => {
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_modify), ['{company}', '{action}', '{searches}', '{title}', '{url}', '{sections}', '{article}', '{cited_pages}', '{max}'])
  assert.ok(PROMPT_KEYS.includes('prompt_modify'))
  assert.equal(mergeSettings({ prompt_modify: 'an old template with {company} only' }).prompt_modify, DEFAULT_SETTINGS.prompt_modify)
  const p = buildModifyPrompt({ company: 'Rupert', action, article: { title: 'How to find seed investors', url: action.page, body: BODY }, citedPages: [{ url: 'https://lists.example/best', runs: 6, ok: true, text: 'Tool A costs $10.' }, { url: 'https://y.example', ok: false, text: '' }] })
  assert.ok(!/\{[a-z_]+\}/.test(p))
  for (const want of ['- best tools to find seed investors', '- seed investor database comparison', '- The Short Answer\n- How to build the list\n', 'Start from investors who funded companies like yours.', '--- https://lists.example/best (cited in 6 answers)\nTool A costs $10.', '(could not be read)', 'The cited pages have, and this article lacks: a table of tools with prices', 'you never rewrite, shorten, reorder, retitle or remove']) assert.ok(p.includes(want), want)
  // The protected sections are never offered as a place.
  assert.ok(!/^- Where Things Stand$/m.test(p) && !/^- Key Takeaways$/m.test(p))
})

test('the reply: additions that fit are kept with ids; a protected place, a repeated heading and a # heading are refused', () => {
  const out = parseModify(reply, { body: BODY })
  assert.deepEqual(out.additions.map((a) => [a.id, a.kind, a.place, a.on]), [['a1', 'table', 'new_section', true], ['a2', 'line', 'section', true]])
  assert.equal(out.refused.length, 3)
  assert.equal(placeLine(out.additions[0]), 'A new section "Best tools to find seed investors, compared", after "How to build the list"')
  assert.equal(placeLine(out.additions[1]), 'At the end of the section "the short answer"')
  assert.throws(() => parseModify('{"additions": []}', { body: BODY }), /held no addition/)
  assert.throws(() => parseModify(JSON.stringify({ additions: [{ kind: 'line', place: 'section', anchor: 'Nope', markdown: 'x y z' }] }), { body: BODY }), /No addition could be placed/)
  assert.throws(() => parseModify('not json', { body: BODY }), /incomplete/)
})

test('which actions can be sent, the slug of a page, the branch, the download', () => {
  assert.equal(modifiable(action), '')
  assert.match(modifiable({ ...action, type: 'new_article' }), /upgrade an existing article/)
  assert.match(modifiable({ ...action, status: 'done' }), /Reopen/)
  assert.match(modifiable({ ...action, spec: { ...action.spec, risk: { verdict: 'unknown' } } }), /low-risk/)
  assert.match(modifiable({ ...action, spec: { target_url: action.page } }), /low-risk/)
  assert.match(modifiable(null), /no longer exists/)
  assert.deepEqual(['https://x.example/articles/My-Post/', 'https://x.example/a/b.html?x=1', 'not a url'].map(slugOfUrl), ['my-post', 'b', ''])
  assert.equal(additionsBranchName('how-to/../x', new Date('2026-12-21T09:05:07Z')), 'additions/2026-12-21-090507-how-tox')
  const md = modificationMarkdown({ title: 'How to find seed investors', url: action.page, status: 'draft', source: { action_title: action.title, why: action.why, searches: action.spec.searches, codes: ['F001', 'F003'] }, additions: [...parseModify(reply, { body: BODY }).additions, add({ id: 'a3', on: false })] })
  for (const want of ['# Additions to: How to find seed investors', '(F001, F003)', '`seed investor database comparison`', '## 1. A table', '## Best tools to find seed investors, compared', '| A | $10 |', '## 3. A line or short paragraph (left out)', 'Only additions']) assert.ok(md.includes(want), want)
})

test('working the actions out again keeps the additions an action was sent as', () => {
  const current = { type: 'upgrade_article', evidence: [{ situation_id: 's1', result_id: 'r', line: 'old' }], spec: { modification: { id: 'm1', status: 'draft' } } }
  const patch = mergeFresh(current, { title: 'New', what: 'w', why: 'y', page: 'https://x', searches: [], evidence: [{ situation_id: 's1', result_id: 'r', line: 'new' }], spec: { rules: ['retrieved.A'], points: [] } }, 's1')
  assert.equal(patch.spec.modification.id, 'm1')
})

/* ---------- the server actions ---------- */

function seed({ act = action, article = { slug: 'how-to-find-seed-investors', path: 'site/src/content/articles/how-to-find-seed-investors.md', sha: 'sha1', raw: RAW }, contract = '', aiReply = reply } = {}) {
  const co = randomUUID()
  const db = fakeDb({
    fo_actions: [{ ...structuredClone(act), company_id: co }],
    aeo_modifications: [],
    pt_brands: [{ id: randomUUID(), company_id: co, name: 'Rupert', domains: ['rupert.localhost'], is_own: true }],
  }, { newId: () => randomUUID() })
  const calls = { ask: [], read: [], load: [], send: [], merge: [], close: [] }
  const live = { ...article }
  const site = {
    load: async (slug, path) => { calls.load.push([slug, path || '']); return live.raw && slug === live.slug ? { ...parseArticleMarkdown(live.raw, live.path), path: live.path, sha: live.sha } : null },
    contract: async () => contract,
    send: async (file, o) => { calls.send.push({ file, ...o }); return { branch: o.branch, url: 'https://github.com/o/r/pull/7', merged: true, sha: 'abc123' } },
    state: async () => live.prState || 'open',
    merge: async (branch, path) => { calls.merge.push([branch, path]); return { sha: 'def456' } },
    close: async (branch) => { calls.close.push(branch) },
  }
  const deps = {
    ask: async (prompt) => { calls.ask.push(prompt); return { text: aiReply } },
    readPage: async (url) => { calls.read.push(url); return { ok: true, text: 'Tool A costs $10.' } },
    companyActions: async (s, c) => (await s.from('fo_actions').select('*').eq('company_id', c)).data,
    loadBrands: async (s, c) => (await s.from('pt_brands').select('*').eq('company_id', c)).data,
    loadSettings: async () => mergeSettings({}),
    site: async () => site,
  }
  return { co, db, deps, calls, live }
}

test('action_modify: one AI call, a draft with the additions that fit, the link kept on the action; asked twice, the same draft', async () => {
  const s = seed()
  const out = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  assert.deepEqual([out.existed, out.modification.status, out.modification.additions, out.refused.length], [false, 'draft', 2, 3])
  const row = s.db.tables.aeo_modifications[0]
  assert.deepEqual([row.slug, row.path, row.base_sha, row.status, row.additions.length, row.source.codes.join()], ['how-to-find-seed-investors', 'site/src/content/articles/how-to-find-seed-investors.md', 'sha1', 'draft', 2, 'F001,F003'])
  assert.equal(row.base_body, BODY)
  assert.deepEqual(s.calls.read, ['https://lists.example/best'])
  assert.equal(out.actions[0].spec.modification.id, row.id)
  // Nothing was sent anywhere.
  assert.equal(s.calls.send.length, 0)
  const again = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  assert.deepEqual([again.existed, again.modification.id, s.calls.ask.length, s.db.tables.aeo_modifications.length], [true, row.id, 1, 1])
})

test('action_modify refuses: another kind of action, a page that is not the company\'s, an article not on the site, a draft, a reply with nothing to add', async () => {
  const no = async (o, re, status) => { const s = seed(o); await assert.rejects(actionModify(s.db, s.co, { actionId: (o.act || action).id }, s.deps), (e) => re.test(e.message) && (!status || e.status === status)); assert.equal(s.db.tables.aeo_modifications.length, 0); return s }
  await no({ act: { ...action, type: 'change_core_page' } }, /upgrade an existing article/)
  await no({ act: { ...action, spec: { ...action.spec, risk: { verdict: 'high' } } } }, /low-risk/)
  const other = await no({ act: { ...action, spec: { ...action.spec, target_url: 'https://evil.example/articles/how-to-find-seed-investors/' } } }, /not on this company's site/)
  assert.equal(other.calls.load.length, 0)
  await no({ act: { ...action, spec: { ...action.spec, target_url: 'https://rupert.localhost/' } } }, /not an article/)
  await no({ article: { slug: 'another', raw: RAW } }, /No article "how-to-find-seed-investors"/, 404)
  await no({ article: { slug: 'how-to-find-seed-investors', path: 'p.md', sha: 's', raw: RAW.replace('date: 2026-10-01', 'date: 2026-10-01\ndraft: true') } }, /is a draft/)
  await no({ aiReply: '{"additions": []}' }, /held no addition/, 502)
  const s = seed()
  await assert.rejects(actionModify(s.db, randomUUID(), { actionId: action.id }, s.deps), /no longer exists/)
  await assert.rejects(actionModify(s.db, s.co, { actionId: 'nope' }, s.deps), /UUID/)
})

test('modification_send: the live article read again, only additions in the file, a pull request and never a merge', async () => {
  const s = seed()
  const made = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  // The user turns the second addition off and edits the first in AEO Generation.
  const row = s.db.tables.aeo_modifications[0]
  row.additions[1].on = false
  const out = await modificationSend(s.db, s.co, { modificationId: made.modification.id }, s.deps)
  assert.deepEqual([out.modification.status, out.modification.pr_url, out.existed], ['sent', 'https://github.com/o/r/pull/7', false])
  // Published: merged into the live branch, recorded on the row and on the action.
  assert.deepEqual([out.published, Boolean(out.modification.source.published_at), out.modification.source.commit, s.db.tables.fo_actions[0].spec.modification.published], [true, true, 'abc123', true])
  assert.equal(s.calls.send.length, 1)
  const sent = s.calls.send[0]
  assert.equal(sent.file.path, 'site/src/content/articles/how-to-find-seed-investors.md')
  assert.match(sent.branch, /^additions\/\d{4}-\d\d-\d\d-\d{6}-how-to-find-seed-investors$/)
  assert.match(sent.title, /^Additions to "How to find seed investors"$/)
  assert.match(sent.body, /Nothing of the article is rewritten/)
  const parsed = parseArticleMarkdown(sent.file.content, 'x.md')
  assert.ok(parsed.ok && addOnly(BODY, parsed.body))
  assert.ok(parsed.body.includes('## Best tools to find seed investors, compared') && !parsed.body.includes('you still write the emails'))
  assert.notEqual(parsed.data.updatedDate, '2026-10-02')
  assert.equal(s.db.tables.fo_actions[0].spec.modification.status, 'sent')
  assert.equal(s.db.tables.fo_actions[0].status, 'open')
  // Sent twice: the same pull request, nothing sent again.
  const twice = await modificationSend(s.db, s.co, { modificationId: made.modification.id }, s.deps)
  assert.deepEqual([twice.existed, s.calls.send.length], [true, 1])
  await assert.rejects(modificationDiscard(s.db, s.co, { modificationId: made.modification.id }, s.deps), /are published/)
})

test('modification_send sends nothing when the article changed under an addition, the site refuses, or all is off; the draft stays a draft', async () => {
  const s = seed()
  const made = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  const id = made.modification.id
  const row = () => s.db.tables.aeo_modifications[0]
  // The section an addition goes after was renamed on the site since.
  s.live.raw = RAW.replace('## How to build the list', '## Building the list')
  await assert.rejects(modificationSend(s.db, s.co, { modificationId: id }, s.deps), (e) => /addition 1 no longer fits/.test(e.message) && e.status === 409)
  assert.deepEqual([row().status, s.calls.send.length], ['draft', 0])
  // The article is gone.
  s.live.raw = ''
  await assert.rejects(modificationSend(s.db, s.co, { modificationId: id }, s.deps), /no longer in the site's repository/)
  assert.equal(row().status, 'draft')
  // The site's core version is not one TNV writes to.
  const c = seed({ contract: 'This site pins a core version TNV cannot write to.' })
  const m = await actionModify(c.db, c.co, { actionId: action.id }, c.deps)
  await assert.rejects(modificationSend(c.db, c.co, { modificationId: m.modification.id }, c.deps), /core version/)
  assert.deepEqual([c.db.tables.aeo_modifications[0].status, c.calls.send.length], ['draft', 0])
  // Everything turned off.
  for (const a of c.db.tables.aeo_modifications[0].additions) a.on = false
  await assert.rejects(modificationSend(c.db, c.co, { modificationId: m.modification.id }, { ...c.deps, site: async () => ({ ...(await c.deps.site()), contract: async () => '' }) }), /nothing to send/)
  // A text edited in the browser into something that is not allowed is caught here, not on the site.
  const e = seed()
  const em = await actionModify(e.db, e.co, { actionId: action.id }, e.deps)
  e.db.tables.aeo_modifications[0].additions[0].markdown = '<!-- WHERE-THINGS-STAND:START -->\n| a | b |'
  await assert.rejects(modificationSend(e.db, e.co, { modificationId: em.modification.id }, e.deps), /comment/)
  assert.equal(e.calls.send.length, 0)
  // A failure of GitHub while sending leaves a draft that can be sent again.
  const g = seed()
  const gm = await actionModify(g.db, g.co, { actionId: action.id }, g.deps)
  const broken = { ...g.deps, site: async () => ({ ...(await g.deps.site()), send: async () => { throw new Error('Reference already exists') } }) }
  await assert.rejects(modificationSend(g.db, g.co, { modificationId: gm.modification.id }, broken), (err) => /could not be published: Reference already exists/.test(err.message) && err.status === 502)
  assert.equal(g.db.tables.aeo_modifications[0].status, 'draft')
  assert.equal((await modificationSend(g.db, g.co, { modificationId: gm.modification.id }, g.deps)).modification.status, 'sent')
})

test('modification_discard: the draft is set aside and the action can be sent again', async () => {
  const s = seed()
  const made = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  const out = await modificationDiscard(s.db, s.co, { modificationId: made.modification.id })
  assert.equal(out.modification.status, 'discarded')
  assert.equal(s.db.tables.fo_actions[0].spec.modification, undefined)
  await assert.rejects(modificationSend(s.db, s.co, { modificationId: made.modification.id }, s.deps), /discarded/)
  const again = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  assert.deepEqual([again.existed, s.db.tables.aeo_modifications.length, s.calls.ask.length], [false, 2, 2])
  // Another company's id finds nothing.
  await assert.rejects(modificationDiscard(s.db, randomUUID(), { modificationId: again.modification.id }), /no longer exist/)
})

/* ---------- from the review of 2026-12-21: ways the add-only rule could be bent ---------- */

test('code fences: a fence closes only on its own character, as long, with nothing after it', () => {
  const why = (markdown) => checkAddition(add({ kind: 'section', markdown })).reason || ''
  for (const md of ['```\ncode\n~~~', '````\ncode\n```', '```\ncode\n```js', '~~~\ncode']) assert.match(why(md), /fence/, md)
  for (const md of ['```js\ncode\n```', '~~~\n```\n~~~', '````\n```\n````']) assert.equal(why(md), '', md)
  // In the article too: a "## " inside a block closed by another character is not a section, the one after it is.
  const o = outlineOf('```\n~~~\n## X\ncode\n```\n\n## B\n\nText.')
  assert.deepEqual(o.sections.map((s) => s.heading), ['B'])
  // A section that ends inside an open code block takes nothing.
  assert.match(applyAdditions('## A\n\nText.\n\n```\nopen code', [add({ id: 'x', anchor: 'A' })]).refused[0].reason, /code block/)
})

test('no HTML, no link that is not a web address, no link definition, no underline that makes a heading', () => {
  const why = (markdown, o = {}) => checkAddition(add({ kind: 'section', markdown, ...o })).reason || ''
  for (const md of ['<pre>', 'x <textarea>', '<?php', '<![CDATA[', '<details>\nopen', '<base href="https://evil.example">', '</div>', '<https://x.example>']) assert.match(why(md), /HTML|comment/, md)
  for (const md of ['[x](java&#115;cript:alert(1))', '[x](data:text/html,hi)', '[x](<javascript:alert(1)>)', '[x]( vbscript:x)']) assert.match(why(md), /link|HTML/, md)
  assert.match(why('[guide]: https://evil.example'), /link definition/)
  assert.match(why('[^1]: a footnote'), /link definition/)
  for (const md of ['Title\n----', 'Title\n====', '  ## sneaky', 'a\n***\nb', '# one']) assert.notEqual(why(md), '', md)
  assert.match(why('    indented first line'), /indented/)
  // Plain text that only looks like it is still fine.
  for (const md of ['The base case is one = 1 seat, and 3 < 5.', 'See [the guide](https://x.example/a) or [this](/articles/b/) or [mail](mailto:a@b.co).', '- one\n- two', '| a | b |\n| --- | --- |\n| 1 | 2 |', 'Use `<div>` sparingly? No: inline code is text.'.replace('`<div>`', 'a div')]) assert.equal(why(md), '', md)
  // The heading of a new section is checked like the text.
  for (const heading of ['Hi <script>alert(1)</script>', 'Hi <!-- x', 'A\nB', 'With `code`', '[x](javascript:1)']) assert.notEqual(checkAddition(add({ kind: 'section', place: 'new_section', heading, markdown: 'Text.' })).reason || '', '', heading)
})

test('nothing lands inside a block another tool maintains, wherever its markers sit', () => {
  const above = 'Intro.\n\n<!-- WHERE-THINGS-STAND:START -->\n## Where Things Stand\n\nAs of now.\n<!-- WHERE-THINGS-STAND:END -->\n\n## Key Takeaways\n\n- One.'
  const made = applyAdditions(above, [add({ id: 'i', place: 'intro', anchor: '', markdown: 'An intro line.' }), add({ id: 'n', kind: 'section', place: 'new_section', anchor: '', heading: 'New', markdown: 'Text.' })])
  assert.deepEqual(made.refused, [])
  const lines = made.body.split('\n')
  const start = lines.indexOf('<!-- WHERE-THINGS-STAND:START -->')
  assert.ok(lines.indexOf('An intro line.') < start && lines.indexOf('## New') < start && lines.indexOf('## New') > 0)
  assert.ok(addOnly(above, made.body))
  // Two headings inside one block: neither is a place.
  const two = '## A\n\nText.\n\n<!-- CMS-INTERNAL:START -->\n## B\n\nx\n\n## C\n\ny\n<!-- CMS-INTERNAL:END -->'
  assert.deepEqual(outlineOf(two).sections.map((s) => [s.heading, s.protected]), [['A', false], ['B', true], ['C', true]])
  // "The Key Takeaways:" is the protected section too; a part (###) of a protected section is protected with it.
  assert.deepEqual(outlineOf('## The Key Takeaways:\n\n### Part\n\nx').sections.map((s) => s.protected), [true, true])
})

test('places: a part (###) of a section, a heading used twice, a list under a list', () => {
  const body = '## Services\n\nThree services.\n\n### Rupert\n\nWrites the emails.\n\n### OpenVC\n\nA database.\n\n## Fees\n\n- Setup fee\n- Monthly fee\n\n## Fees\n\nAgain.'
  const made = applyAdditions(body, [add({ id: 'p', anchor: 'rupert', markdown: 'Rupert also researches investors.' })])
  const lines = made.body.split('\n')
  assert.ok(lines.indexOf('Rupert also researches investors.') > lines.indexOf('Writes the emails.') && lines.indexOf('Rupert also researches investors.') < lines.indexOf('### OpenVC'))
  assert.match(applyAdditions(body, [add({ id: 'd', anchor: 'Fees' })]).refused[0].reason, /more than one section "Fees"/)
  assert.match(applyAdditions(body, [add({ id: 'h3', kind: 'section', place: 'new_section', anchor: 'Rupert', heading: 'New', markdown: 'x y z' })]).refused[0].reason, /no ## section/)
  const lists = '## Fees\n\n- Setup fee\n- Monthly fee\n\n## Next\n\nText.'
  assert.match(applyAdditions(lists, [add({ id: 'l', anchor: 'Fees', markdown: '- A third fee' })]).refused[0].reason, /list/)
  assert.deepEqual(applyAdditions(lists, [add({ id: 'l', anchor: 'Fees', markdown: 'Other fees:\n\n- A third fee' })]).refused, [])
})

test('the file: Windows line endings are refused rather than rewritten', () => {
  assert.match(modifiedFile(RAW.replace(/\n/g, '\r\n'), BODY.replace(/\n/g, '\r\n'), [add({})]).error, /line endings/)
})

test('modification_send: only an article file is ever read or written; the row as claimed is what is sent; a # heading in the text stops it', async () => {
  // A path edited in the browser to another file of the repository.
  const s = seed()
  const made = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  s.db.tables.aeo_modifications[0].path = 'site/src/content/pages/about.md'
  const elsewhere = { ...s.deps, site: async () => ({ ...(await s.deps.site()), load: async (slug, path) => ({ ...parseArticleMarkdown(RAW, 'x.md'), path, sha: 's' }) }) }
  await assert.rejects(modificationSend(s.db, s.co, { modificationId: made.modification.id }, elsewhere), /not this article/)
  assert.deepEqual([s.calls.send.length, s.db.tables.aeo_modifications[0].status], [0, 'draft'])
  // The publisher's heading guard would rewrite this article's own text.
  const h = seed({ article: { slug: 'how-to-find-seed-investors', path: 'site/src/content/articles/how-to-find-seed-investors.md', sha: 's', raw: RAW.replace('## How to build the list', '# A stray title\n\n## How to build the list') } })
  const hm = await actionModify(h.db, h.co, { actionId: action.id }, h.deps)
  await assert.rejects(modificationSend(h.db, h.co, { modificationId: hm.modification.id }, h.deps), /"# " heading/)
  assert.equal(h.calls.send.length, 0)
})

test('modification_send: once the pull request is open the row is never a draft again; a send that died can be discarded later', async () => {
  const s = seed()
  const made = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  const id = made.modification.id
  // The database refuses to record "sent".
  const real = s.db.from
  s.db.from = (name) => { const q = real(name); const upd = q.update; q.update = (p) => (name === 'aeo_modifications' && p.status === 'sent' ? { eq() { return this }, select: async () => ({ data: null, error: { message: 'down' } }) } : upd(p)); return q }
  await assert.rejects(modificationSend(s.db, s.co, { modificationId: id }, s.deps), (e) => /were published \(https:\/\/github.com\/o\/r\/pull\/7\) but could not be recorded/.test(e.message))
  s.db.from = real
  assert.deepEqual([s.db.tables.aeo_modifications[0].status, s.calls.send.length], ['sending', 1])
  await assert.rejects(modificationSend(s.db, s.co, { modificationId: id }, s.deps), /being sent/)
  assert.equal(s.calls.send.length, 1)
  await assert.rejects(modificationDiscard(s.db, s.co, { modificationId: id }), /being sent/)
  s.db.tables.aeo_modifications[0].updated_at = new Date(Date.now() - 11 * 60 * 1000).toISOString()
  assert.equal((await modificationDiscard(s.db, s.co, { modificationId: id })).modification.status, 'discarded')
})

test('action_modify: a link lost on the action is written again', async () => {
  const s = seed()
  const made = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  delete s.db.tables.fo_actions[0].spec.modification
  const again = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  assert.deepEqual([again.existed, s.db.tables.fo_actions[0].spec.modification.id], [true, made.modification.id])
})

test('publishing is direct; when GitHub refuses the merge the change waits as a pull request and can be published later from TNV', async () => {
  const s = seed()
  const made = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  const id = made.modification.id
  const refused = { ...s.deps, site: async () => ({ ...(await s.deps.site()), send: async (file, o) => ({ branch: 'additions/2026-12-22-133554-how-to-find-seed-investors', url: 'https://github.com/o/r/pull/9', merged: false, error: 'Merge conflict' }) }) }
  const out = await modificationSend(s.db, s.co, { modificationId: id }, refused)
  assert.deepEqual([out.published, out.modification.status, out.modification.source.published_at, out.modification.source.publish_error], [false, 'sent', undefined, 'Merge conflict'])
  assert.match(out.note, /did not accept the merge \(Merge conflict\)/)
  assert.equal(s.db.tables.fo_actions[0].spec.modification.published, false)
  // Published later: the branch is merged, only for this article's own file.
  const pub = await modificationPublish(s.db, s.co, { modificationId: id }, s.deps)
  assert.deepEqual([pub.published, pub.modification.source.commit, pub.modification.source.publish_error, s.db.tables.fo_actions[0].spec.modification.published], [true, 'def456', undefined, true])
  assert.deepEqual(s.calls.merge, [['additions/2026-12-22-133554-how-to-find-seed-investors', 'site/src/content/articles/how-to-find-seed-investors.md']])
  // Asked again: nothing is merged twice.
  assert.deepEqual([(await modificationPublish(s.db, s.co, { modificationId: id }, s.deps)).existed, s.calls.merge.length], [true, 1])
})

test('modification_publish: merged on GitHub meanwhile is only recorded; closed, a foreign branch or path, or a draft are refused', async () => {
  const start = async () => { const s = seed(); const m = await actionModify(s.db, s.co, { actionId: action.id }, s.deps); const row = s.db.tables.aeo_modifications[0]; Object.assign(row, { status: 'sent', branch: 'additions/2026-12-22-133554-how-to-find-seed-investors', pr_url: 'https://github.com/o/r/pull/9' }); return { s, id: m.modification.id, row } }
  const a = await start()
  a.s.live.prState = 'merged'
  assert.deepEqual([(await modificationPublish(a.s.db, a.s.co, { modificationId: a.id }, a.s.deps)).published, a.s.calls.merge.length], [true, 0])
  const b = await start()
  b.s.live.prState = 'closed'
  await assert.rejects(modificationPublish(b.s.db, b.s.co, { modificationId: b.id }, b.s.deps), /closed on GitHub/)
  for (const patch of [{ branch: 'main' }, { branch: 'additions/2026-12-22-133554-another-article' }, { branch: 'publish/2026-12-22-1335' }, { path: 'site/src/content/pages/about.md' }]) {
    const c = await start()
    Object.assign(c.row, patch)
    await assert.rejects(modificationPublish(c.s.db, c.s.co, { modificationId: c.id }, c.s.deps), /Open the pull request on GitHub instead/)
    assert.equal(c.s.calls.merge.length, 0)
  }
  const d = await start()
  d.row.status = 'draft'
  await assert.rejects(modificationPublish(d.s.db, d.s.co, { modificationId: d.id }, d.s.deps), /Only additions that were sent/)
  const e = await start()
  await assert.rejects(modificationPublish(e.s.db, e.s.co, { modificationId: e.id }, { ...e.s.deps, site: async () => ({ ...(await e.s.deps.site()), merge: async () => { throw new Error('Base branch was modified') } }) }), /could not be published: Base branch was modified/)
  assert.equal(e.row.source.published_at, undefined)
})

test('review of 2026-12-22: long and underscore slugs publish; waiting additions can be discarded; a rewritten link keeps "published"', async () => {
  // The branch name carries the slug cut and cleaned: the check uses the same form.
  const slug = `a_${'b'.repeat(70)}`
  const s = seed()
  const made = await actionModify(s.db, s.co, { actionId: action.id }, s.deps)
  const row = s.db.tables.aeo_modifications[0]
  Object.assign(row, { status: 'sent', slug, path: `site/src/content/articles/${slug}.md`, branch: `additions/2026-12-22-133554-a${'b'.repeat(59)}`, pr_url: '' })
  assert.equal((await modificationPublish(s.db, s.co, { modificationId: made.modification.id }, s.deps)).published, true)
  // Waiting additions are discarded with their pull request, and the action is free again.
  const w = seed()
  const wm = await actionModify(w.db, w.co, { actionId: action.id }, w.deps)
  Object.assign(w.db.tables.aeo_modifications[0], { status: 'sent', branch: 'additions/2026-12-22-133554-how-to-find-seed-investors' })
  assert.equal((await modificationDiscard(w.db, w.co, { modificationId: wm.modification.id }, w.deps)).modification.status, 'discarded')
  assert.deepEqual([w.calls.close, w.db.tables.fo_actions[0].spec.modification], [['additions/2026-12-22-133554-how-to-find-seed-investors'], undefined])
  assert.equal((await actionModify(w.db, w.co, { actionId: action.id }, w.deps)).existed, false)
  // A link lost after publishing comes back as published.
  const p = seed()
  const pm = await actionModify(p.db, p.co, { actionId: action.id }, p.deps)
  await modificationSend(p.db, p.co, { modificationId: pm.modification.id }, p.deps)
  p.db.tables.fo_actions[0].spec.modification = { id: pm.modification.id, status: 'sent' }
  await actionModify(p.db, p.co, { actionId: action.id }, p.deps)
  assert.equal(p.db.tables.fo_actions[0].spec.modification.published, true)
})
