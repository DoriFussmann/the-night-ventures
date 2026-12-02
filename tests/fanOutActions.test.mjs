import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_SETTINGS, PROMPT_KEYS, mergeSettings, placeholders } from '../lib/fan-out/core.js'
import { READING_VERSION, absentChecks, absentRoutes, isArticle, ownInventory, promptResults } from '../lib/fan-out/results.js'
import {
  ACTION_KINDS,
  ACTION_KIND_KEYS,
  E1_MAX,
  OTHERS_FACTS_NOTE,
  splitCause,
  MAX_PER_SCENARIO,
  MONITOR_KEY,
  PROOF_KEY,
  RULE_ORDER,
  altKey,
  buildActionsPrompt,
  finalizeActions,
  groupActions,
  searchedKey,
  comparesWith,
  mergeFresh,
  removeScenario,
  ruleKeysOf,
  searchesFor,
  isNewAction,
  pageKey,
  parseActions,
  planActionWrites,
  prepareCandidates,
  readingsMissing,
  sameKey,
  scenarioCandidates,
  themeKey,
} from '../lib/fan-out/actions.js'
import { ALT, FS_ALT, FS_SEARCH, STRIPE, VC_BLOG, ARTICLE, CASES, CONSULT, FOUNDERSUITE, HOW, LIST, OPENVC, OPENVC_HOME, OWN, case1, case2, prompts, replyFor } from './fixtures/fanOutActionsCases.mjs'

const summary = (cs) => cs.map((c) => [c.rules.join('+'), c.type, c.key])
const run = (c, reply = replyFor) => {
  const cands = prepareCandidates(scenarioCandidates(c))
  return { cands, finals: finalizeActions(cands, parseActions(typeof reply === 'function' ? reply(cands) : reply, cands), { company: 'Rupert' }) }
}

/* ---------- a small Scenario of one persona, for the rules one by one ---------- */

const page = (url, title = '') => ({ url, domain: new URL(url).hostname, title })
const FS_PRICING = page('https://www.foundersuite.com/pricing', 'Foundersuite pricing')
const SUBJECT = page('https://heyrupert.com/investor-outreach-services', 'Investor outreach services for founders')
let k = 0
const cap = (i, { answer = 'OpenVC is a free investor database.\nFoundersuite is a CRM.', searches = [], cited = [], found = [] } = {}) => ({ id: `x${(k += 1)}`, status: 'ok', prompt_id: `cost-${['polished', 'everyday', 'rough'][i % 3]}`, answer, brand_entities: [], fan_out: searches, cited, search_results: found, searched: searches.length > 0 })
function oneScenario(runs, { brands = [OWN, OPENVC, FOUNDERSUITE], analysis = {}, inventory = [], gates = [] } = {}) {
  const results = promptResults(prompts, runs, brands, { gates })
  const readings = results.map((r) => ({ id: `res-${r.persona}`, prompt_id: r.promptId, verdict: r.verdict, v: READING_VERSION, analysis: { outcome: r.outcome, v: READING_VERSION, kind: r.outcome === 'behind' ? 'behind' : r.outcome === 'leads' ? 'works' : 'absent', facts: r.absent || {}, checks: { pages: [], cited: null }, ...analysis } }))
  return { situation: { id: 'sit-x', code: 'F020', title: 'X' }, runId: 'run-x', results, readings, runs, brands, inventory }
}
const fifteen = (f) => Array.from({ length: 15 }, (_, i) => cap(i, f(i)))

test('rule A: personas that lead give one monitor per Scenario, written by the app with the record of what works', () => {
  const c = case1()
  const cands = prepareCandidates(scenarioCandidates(c))
  const mon = cands.filter((x) => x.type === 'monitor')
  assert.equal(mon.length, 1)
  assert.deepEqual([mon[0].key, mon[0].id, mon[0].target.url, mon[0].evidence.length], [MONITOR_KEY, '', HOW.url, 5])
  const win = mon[0].spec.wins[0]
  assert.deepEqual([win.code, win.personas.length, win.answers, win.pages[0].url, win.pages[0].answers], ['F010', 5, 75, HOW.url, 60])
  assert.equal(win.reasons[0].lesson, 'The page says who approves each message.')
  // Not sent to the AI; written by the app.
  assert.ok(!buildActionsPrompt({ candidates: cands }).includes('monitor ('))
  const f = finalizeActions(cands, [], { company: 'Rupert' }).find((x) => x.type === 'monitor')
  assert.equal(f.title, 'Keep what works')
  assert.ok(f.what.startsWith(`Keep these pages as they are: ${HOW.url}.`) && f.why.includes('Rupert leads in 5 personas') && f.spec.worded_by === 'app')
})

test('rule B: named, behind: a point not on the page, a reservation about proof, a limit of the offer; the drop search goes on them', () => {
  const c = case1()
  const raw = scenarioCandidates(c).filter((x) => x.rules.includes('B'))
  // "Founded by …" is on the page: no action. The playbook is not: an action on the page cited most, that may become a decision.
  const point = raw.filter((x) => x.allowDecision)
  assert.equal(point.length, 1)
  assert.deepEqual([point[0].type, point[0].target.url, point[0].key], ['change_core_page', HOW.url, pageKey('change_core_page', HOW.url)])
  assert.ok(point[0].ruleTexts[0].includes('institutional-quality fundraising materials and a playbook') && point[0].decisionHint.includes('ChatGPT credits RivalCo with it'))
  // Both reservations are about proof by others: one off-site action, and (a page of proof cited in 1 of 15) one change to bring it onto the page cited.
  assert.equal(raw.filter((x) => x.key === PROOF_KEY).length, 1)
  assert.deepEqual(raw.find((x) => x.key === PROOF_KEY).evidence[0].quotes.length, 2)
  const bring = raw.filter((x) => x.spec.proof_page === CASES.url)
  assert.ok(bring.length >= 1 && bring.every((x) => x.key === pageKey('change_core_page', HOW.url)))
  // The drop search is the search they are aimed at, word for word.
  assert.ok(raw.every((x) => x.searches[0] === 'investor outreach firm verifiable track record'))
  assert.ok(raw[0].evidence[0].line.includes('named in 1 of 4 answers where this search ran; 8 of 11 elsewhere'))
  // A reservation that is a limit of the offer is a decision.
  const limit = { ...c, readings: c.readings.map((r) => (r.analysis.kind === 'behind' ? { ...r, analysis: { ...r.analysis, aboutUs: [{ point: 'Rupert does not promise warm introductions.', quote: 'does not promise warm introductions', kind: 'reservation' }] } } : r)) }
  const dec = scenarioCandidates(limit).filter((x) => x.rules.includes('B') && x.type === 'decision')
  assert.equal(dec.length, 1)
  assert.ok(dec[0].key.startsWith('decision:limit:'))
  // The AI may make the point a decision; it then has its own key and the page change is the proof alone.
  const cands = prepareCandidates(scenarioCandidates(c))
  const id = cands.find((x) => x.allowDecision).id
  const finals = finalizeActions(cands, parseActions(replyFor(cands, { decide: [id] }), cands), { company: 'Rupert' })
  const d = finals.find((x) => x.type === 'decision')
  assert.ok(d.key.startsWith('decision:credit:rivalco:') && d.spec.options.length === 2)
  assert.equal(finals.filter((x) => x.type === 'change_core_page').length, 1)
})

test('rule C: a cited page where the company is not one of the options; none where it already is one', () => {
  const c = case2()
  const cands = scenarioCandidates(c).filter((x) => x.rules.includes('C'))
  assert.deepEqual(summary(cands), [['C', 'upgrade_article', pageKey('upgrade_article', CONSULT.url)]])
  assert.ok(cands[0].ruleTexts[0].includes('The publisher or author, not one of the listed options'.toLowerCase()))
  assert.ok(cands[0].notes[0].includes('it names 2 of the 2 brands named instead (OpenVC, Foundersuite)'))
  // "entry" on the comparison article: no action from it. An "entry" the page text does not bear out: an action.
  assert.ok(!cands.some((x) => x.target.url === ARTICLE.url))
  const unconfirmed = { ...c, readings: c.readings.map((r) => (r.analysis.ourCited?.appears === 'entry' ? { ...r, analysis: { ...r.analysis, checks: { ...r.analysis.checks, cited: { ...r.analysis.checks.cited, confirmed: false } } } } : r)) }
  assert.ok(scenarioCandidates(unconfirmed).some((x) => x.rules.includes('C') && x.target.url === ARTICLE.url))
})

test('rule D: a page retrieved, not a source, gets one action with what the pages used instead have', () => {
  const c = case2()
  const cands = scenarioCandidates(c).filter((x) => x.rules.includes('D'))
  assert.equal(cands.length, 2) // one per persona; one entry once merged
  const merged = prepareCandidates(cands)
  assert.equal(merged.length, 1)
  assert.deepEqual([merged[0].type, merged[0].target.url, merged[0].evidence.length], ['upgrade_article', ARTICLE.url, 2])
  assert.deepEqual(merged[0].spec.lacks, ['A price for each service', 'A named free tier', 'The number of investors in each database', 'A table of features by service'])
  assert.ok(merged[0].notes[0].includes('"A named free tier"'))
})

test('rule E1: a page of others cited in 2 or more answers that names the winners and not the company, read by the app', () => {
  const c = case2()
  const e1 = scenarioCandidates(c).filter((x) => x.rules.includes('E1'))
  assert.equal(e1.length, 2)
  assert.ok(e1.every((x) => x.key === pageKey('off_site', LIST.url) && x.type === 'off_site'))
  assert.ok(e1[0].ruleTexts[0].includes('cited in 10 of the 15 answers') && e1[0].ruleTexts[0].includes('names OpenVC, Foundersuite and does not name Rupert'))
  // Not read: no check, no action. Names the company: no action. A winner's own site: no action.
  const strip = (patch) => ({ ...c, readings: c.readings.map((r) => (r.analysis.outcome === 'not_retrieved' ? { ...r, analysis: { ...r.analysis, checks: patch(r.analysis.checks) } } : r)) })
  assert.ok(!scenarioCandidates(strip((ch) => ({ ...ch, pages: [] }))).some((x) => x.rules.includes('E1')))
  assert.ok(!scenarioCandidates(strip((ch) => ({ ...ch, pages: ch.pages.map((p) => ({ ...p, listsUs: true })) }))).some((x) => x.rules.includes('E1')))
  assert.ok(!scenarioCandidates(strip((ch) => ({ ...ch, pages: [{ url: OPENVC_HOME.url, role: 'third_party', names: ['Foundersuite'], listsUs: false }] }))).some((x) => x.rules.includes('E1')))
})

test('rule E2: a search for one company by name in a third of the answers: "{W} alternatives", or the page the company already has', () => {
  const c = case2()
  // The company has /articles/openvc-alternatives/, retrieved in 1 of the 14 answers: an upgrade of it, not a new article.
  const e2 = scenarioCandidates(c).filter((x) => x.rules.includes('E2') && x.spec.brand === 'OpenVC')
  assert.deepEqual(summary(e2), [['E2', 'upgrade_article', pageKey('upgrade_article', ALT.url)], ['E2', 'upgrade_article', pageKey('upgrade_article', ALT.url)]])
  assert.ok(e2[0].ruleTexts[0].includes('in the search results of only 1 of those 14 answers'))
  assert.deepEqual(e2[0].searches.sort(), ['OpenVC investor database free 2026', 'OpenVC investor database review'])
  // No such page: a new article "OpenVC alternatives".
  const none = scenarioCandidates({ ...c, inventory: c.inventory.filter((p) => p.url !== ALT.url) }).filter((x) => x.rules.includes('E2') && x.spec.brand === 'OpenVC')
  assert.deepEqual([none[0].type, none[0].key, none[0].target.title], ['new_article', altKey('OpenVC'), 'OpenVC alternatives'])
  // The page was retrieved in a third or more of those answers: nothing.
  const often = { ...c, runs: c.runs.map((r) => (/^(new|knows)-/.test(r.prompt_id) && r.fan_out[0]?.startsWith('OpenVC') ? { ...r, search_results: [...r.search_results, ALT] } : r)) }
  assert.ok(!scenarioCandidates(often).some((x) => x.rules.includes('E2') && x.spec.brand === 'OpenVC'))
})

test('rule E3: a search with no page of the company on its subject: an article where guides win, a core page where providers\' own pages win', () => {
  const q = 'best investor outreach services founders'
  const providers = oneScenario(fifteen((i) => ({ searches: i < 4 ? [q] : [], cited: [OPENVC_HOME, FS_PRICING] })))
  const e3 = scenarioCandidates(providers).filter((x) => x.rules.includes('E3'))
  assert.deepEqual(summary(e3), [['E3', 'add_core_page', themeKey('add_core_page', q)]])
  const guides = oneScenario(fifteen((i) => ({ searches: i < 4 ? [q] : [], cited: [OPENVC_HOME, LIST] })))
  assert.deepEqual(summary(scenarioCandidates(guides).filter((x) => x.rules.includes('E3'))), [['E3', 'new_article', themeKey('new_article', q)]])
  // A topic with no page on the subject: an article. Fewer than 3 answers: nothing.
  const topic = oneScenario(fifteen((i) => ({ searches: i < 3 ? ['how to find seed investors'] : [], cited: [OPENVC_HOME] })))
  assert.deepEqual(scenarioCandidates(topic).filter((x) => x.rules.includes('E3')).map((x) => x.type), ['new_article'])
  const few = oneScenario(fifteen((i) => ({ searches: i < 2 ? [q] : [], cited: [OPENVC_HOME, FS_PRICING] })))
  assert.ok(!scenarioCandidates(few).some((x) => x.rules.includes('E3')))
})

test('rule E4: a search with a page of the company on its subject that was not retrieved: an action on that page', () => {
  const q = 'best investor outreach services founders'
  const s = oneScenario(fifteen((i) => ({ searches: i < 4 ? [q] : [], cited: [OPENVC_HOME] })), { inventory: [{ url: SUBJECT.url, title: SUBJECT.title }] })
  const e4 = scenarioCandidates(s).filter((x) => x.rules.includes('E4'))
  assert.deepEqual(summary(e4), [['E4', 'change_core_page', pageKey('change_core_page', SUBJECT.url)]])
  assert.ok(e4[0].ruleTexts[0].includes('Its title and headings do not carry the words of the search'))
  assert.ok(!scenarioCandidates(s).some((x) => x.rules.includes('E3')))
  // Retrieved in one of those answers: nothing.
  const seen = oneScenario(fifteen((i) => ({ searches: i < 4 ? [q] : [], cited: [OPENVC_HOME], found: i === 0 ? [SUBJECT] : [] })), { inventory: [{ url: SUBJECT.url, title: SUBJECT.title }] })
  assert.ok(!scenarioCandidates(seen).some((x) => x.rules.includes('E4')))
})

test('rule F: no companies named, or not ours: no action', () => {
  const none = oneScenario(fifteen(() => ({ answer: 'It depends on your stage.', searches: ['how to find seed investors'] })))
  assert.equal(none.results[0].outcome, 'none')
  assert.deepEqual(scenarioCandidates(none), [])
  const q = 'best investor outreach services founders'
  const ours = oneScenario(fifteen((i) => ({ searches: i < 4 ? [q] : [], cited: [OPENVC_HOME, LIST] })), { gates: [{ persona: 'cost', verdict: 'not_ours', reason: 'We do not run a database.' }] })
  assert.equal(ours.results[0].outcome, 'not_ours')
  assert.deepEqual(scenarioCandidates(ours), [])
})

test('rule G: ChatGPT searches for one company by name: one decision, keyed by that company, with the counts, no claim of a motive', () => {
  const c = case2()
  const g = scenarioCandidates(c).filter((x) => x.rules.includes('G'))
  assert.equal(g.length, 1)
  assert.deepEqual([g[0].type, g[0].key, g[0].evidence.length, g[0].target.title], ['decision', searchedKey('OpenVC'), 6, 'ChatGPT searches for OpenVC by name'])
  assert.ok(g[0].ruleTexts[0].startsWith('In 32 of the 90 answers of this Scenario that do not name Rupert, ChatGPT ran a search naming OpenVC, before or without looking for options') && g[0].ruleTexts[0].includes('No single page changes this'))
  // The title is the app's, whatever the AI writes.
  const cands = prepareCandidates(scenarioCandidates(c))
  assert.equal(finalizeActions(cands, parseActions(replyFor(cands), cands)).find((x) => x.type === 'decision').title, 'ChatGPT searches for OpenVC by name')
  // Nowhere does an action say what ChatGPT "has in mind".
  for (const f of ['../lib/fan-out/actions.js', '../src/pages/tools/fanOut/Results.jsx', '../lib/fan-out/report.js']) assert.ok(!/in mind/i.test(readFileSync(new URL(f, import.meta.url), 'utf8')), f)
  assert.ok(!/in mind/i.test(DEFAULT_SETTINGS.prompt_actions))
  // Fewer than a third: none.
  const few = { ...c, runs: c.runs.map((r) => (/^knows-/.test(r.prompt_id) ? { ...r, fan_out: ['seed round investor database'] } : r)) }
  assert.ok(!scenarioCandidates(few).some((x) => x.rules.includes('G')))
})

test('order, cap and keys: the order of work, the most answers first, at most 10 actions besides "Keep what works", which is never cut', () => {
  assert.deepEqual(RULE_ORDER, ['C', 'B', 'D', 'E1', 'E2', 'E3', 'E4', 'G', 'A'])
  const c2 = prepareCandidates(scenarioCandidates(case2()))
  assert.deepEqual(c2.map((x) => [x.id, x.rules.join('+'), x.type]), [['c1', 'C', 'upgrade_article'], ['c2', 'D', 'upgrade_article'], ['c3', 'E1', 'off_site'], ['c4', 'E2', 'upgrade_article'], ['c5', 'E2', 'upgrade_article'], ['c6', 'G', 'decision']])
  const many = Array.from({ length: 14 }, (_, i) => ({ rule: 'E3', rules: ['E3'], ruleTexts: ['x'], type: 'new_article', key: themeKey('new_article', `alpha${'abcdefghijklmn'[i]} beta${'abcdefghijklmn'[i]} gamma${'abcdefghijklmn'[i]}`), answers: i, evidence: [], searches: [], notes: [], spec: {}, target: {} }))
  const capped = prepareCandidates([...many, { ...many[0], rule: 'A', rules: ['A'], type: 'monitor', key: MONITOR_KEY }])
  assert.equal(capped.filter((x) => x.type !== 'monitor').length, MAX_PER_SCENARIO)
  assert.equal(capped[0].answers, 13) // the most answers first
  assert.deepEqual([capped.length, capped[capped.length - 1].type], [MAX_PER_SCENARIO + 1, 'monitor']) // last, and kept
  // Keys: a page without its query, its path in lower case; the words of a search, sorted; near wordings of a search are one.
  assert.equal(pageKey('off_site', 'https://www.x.com/a/?utm=1'), 'off_site:x.com/a')
  assert.equal(pageKey('upgrade_article', 'https://Heyrupert.com/Articles/OpenVC-Alternatives/'), pageKey('upgrade_article', 'http://www.heyrupert.com/articles/openvc-alternatives'))
  assert.equal(themeKey('new_article', 'Best investor outreach services 2026'), 'new_article:theme:investor outreach service')
  assert.ok(sameKey(themeKey('new_article', 'best investor outreach services'), themeKey('new_article', 'investor outreach services for seed founders')))
  assert.ok(!sameKey(themeKey('new_article', 'best investor outreach services'), themeKey('add_core_page', 'best investor outreach services')))
  assert.ok(!sameKey(pageKey('off_site', LIST.url), pageKey('off_site', OPENVC_HOME.url)))
  assert.ok(isArticle(ALT.url) && isArticle('https://x.com/blog/a') && isArticle('https://x.com/guides/a') && !isArticle(CASES.url) && !isArticle('https://x.com/'))
})

/** The handler's writes, in memory: merges and inserts first (an insert that meets an open entry with its key merges into it), removals last. */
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
const pass = (c, existing, reply = replyFor) => {
  const raw = scenarioCandidates({ ...c, existing })
  const cands = prepareCandidates(raw)
  const finals = finalizeActions(cands, parseActions(typeof reply === 'function' ? reply(cands) : reply, cands), { company: 'Rupert' })
  const { ops } = planActionWrites({ companyId: 'co', finals, ruleKeys: ruleKeysOf(raw), existing, situationId: c.situation.id, personaPromptIds: prompts.map((p) => p.id) })
  return { cands, ops, rows: applyOps(ops, existing, c.situation.id, prompts.map((p) => p.id)) }
}

test('merging: one entry per key across personas and Scenarios; done and dismissed entries are never reopened or rewritten', () => {
  const c = case2()
  const base = { company_id: 'co', created_at: '2026-11-01' }
  const ev = (sid, extra = {}) => ({ situation_id: sid, result_id: `r-${sid}`, prompt_id: 'p', code: sid, line: 'x', ...extra })
  const existing = [
    // Open, from another Scenario, same key: evidence added quietly, wording kept.
    { ...base, id: 'a1', key: pageKey('upgrade_article', CONSULT.url), type: 'upgrade_article', status: 'open', title: 'Old title', what: 'Old.', evidence: [ev('sit-9')], searches: ['a'], spec: { points: ['p1'] } },
    // Done: skipped, even though the same key comes up.
    { ...base, id: 'a2', key: pageKey('off_site', LIST.url), type: 'off_site', status: 'done', title: 'Listed', evidence: [ev('sit-2')], spec: {} },
    // Dismissed: skipped.
    { ...base, id: 'a3', key: searchedKey('OpenVC'), type: 'decision', status: 'dismissed', title: 'No', evidence: [ev('sit-2')], spec: {} },
    // Open, this Scenario only, a key the rules no longer make: deleted.
    { ...base, id: 'a4', key: themeKey('new_article', 'seed round investor database'), type: 'new_article', status: 'open', title: 'Gone', evidence: [ev('sit-2')], spec: {} },
    // Open, this Scenario and another, no longer made here: this Scenario's evidence comes off.
    { ...base, id: 'a5', key: altKey('Visible'), type: 'new_article', status: 'open', title: 'Stay', evidence: [ev('sit-2'), ev('sit-9')], spec: {} },
    // Earlier gap reading of a persona of this Scenario, open: removed. Done: kept as history. Of an earlier-format prompt: untouched.
    { ...base, id: 'o1', key: null, type: 'article', status: 'open', title: 'Old article', evidence: [ev('sit-2', { prompt_id: 'new-polished' })], spec: {} },
    { ...base, id: 'o2', key: null, type: 'core_page', status: 'done', title: 'Old done', evidence: [ev('sit-2', { prompt_id: 'new-polished' })], spec: {} },
    { ...base, id: 'o3', key: null, type: 'faq', status: 'open', title: 'Earlier format', evidence: [ev('sit-2', { prompt_id: 'legacy-prompt' })], spec: {} },
    // Open, same key as an action of this Scenario, this Scenario only: rewritten.
    { ...base, id: 'a6', key: pageKey('upgrade_article', ARTICLE.url), type: 'upgrade_article', status: 'open', title: 'Before', what: 'Before.', evidence: [ev('sit-2')], spec: {} },
  ]
  const { ops, rows } = pass(c, existing)
  const by = Object.fromEntries(rows.map((r) => [r.id, r]))
  assert.ok(!by.a4 && !by.o1)
  assert.equal(by.a1.title, 'Old title') // quietly
  assert.deepEqual(by.a1.evidence.map((e) => e.situation_id), ['sit-9', 'sit-2'])
  assert.ok(by.a1.spec.points.includes('p1'))
  for (const id of ['a2', 'a3', 'o2', 'o3']) assert.deepEqual(by[id], existing.find((r) => r.id === id), id)
  assert.deepEqual(by.a5.evidence.map((e) => e.situation_id), ['sit-9'])
  assert.ok(by.a6.title !== 'Before' && by.a6.evidence.every((e) => e.situation_id === 'sit-2'))
  // New keys only: the alternatives page upgrade. Merges and inserts come before removals. Never two open entries with one key.
  assert.deepEqual(ops.filter((o) => o.op === 'insert').map((o) => o.row.key), [pageKey('upgrade_article', ALT.url), pageKey('upgrade_article', FS_ALT.url)])
  assert.ok(ops.findIndex((o) => o.op === 'remove') > ops.map((o) => o.op).lastIndexOf('insert'))
  const keys = rows.filter((r) => r.status === 'open' && r.key).map((r) => r.key)
  assert.equal(new Set(keys).size, keys.length)
  // The same action from two personas is one entry with both as evidence.
  assert.deepEqual(rows.find((r) => r.key === pageKey('upgrade_article', ARTICLE.url)).evidence.map((e) => e.persona).sort(), ['speed', 'veteran'])
  // A second pass that meets the entry another pass inserted meanwhile merges into it.
  const again = pass(c, [])
  const raced = applyOps(again.ops, rows, c.situation.id)
  const k2 = raced.filter((r) => r.status === 'open' && r.key).map((r) => r.key)
  assert.equal(new Set(k2).size, k2.length)
})

const fin = (key, sid, points, extra = {}) => ({ key, type: 'new_article', worded: true, dropWhy: '', title: `Write ${key}`, what: 'Write it.', why: 'In 3 of 9.', points, searches: [key], target: { url: '' }, evidence: [{ situation_id: sid, result_id: `r-${key}`, prompt_id: 'p', code: 'F1', line: key }], spec: { order: 5 }, ...extra })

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

test('a reply that leaves actions out never deletes or rewrites an open entry the rules still make', () => {
  const c = case2()
  const first = pass(c, []).rows
  assert.equal(first.length, 6)
  const same = (rows) => rows.map((r) => [r.key, r.title, r.what]).sort()
  for (const reply of ['{}', '{"actions": []}']) {
    const { ops, rows } = pass(c, first, reply)
    assert.ok(!ops.some((o) => o.op === 'remove' || o.op === 'insert'), reply)
    assert.deepEqual(same(rows), same(first), reply)
    assert.ok(rows.every((r) => r.evidence.length), reply) // evidence refreshed, not lost
  }
  // A forgotten id, and a kept item with an empty "what": their entries stay as they were.
  const forget = pass(c, first, (cands) => { const r = JSON.parse(replyFor(cands)); r.actions = r.actions.filter((x) => x.id !== 'c1'); r.actions.find((x) => x.id === 'c2').what = ''; return JSON.stringify(r) }).rows
  for (const k of [pageKey('upgrade_article', CONSULT.url), pageKey('upgrade_article', ARTICLE.url)]) assert.deepEqual(same(forget.filter((r) => r.key === k)), same(first.filter((r) => r.key === k)))
  // keep: false, said in so many words with its reason: the entry comes off the list for this Scenario. The others stay.
  const afterDrop = pass(c, first, (cands) => replyFor(cands, { drop: ['c3'] })).rows
  assert.ok(!afterDrop.some((r) => r.key === pageKey('off_site', LIST.url)))
  assert.equal(afterDrop.length, first.length - 1)
  // The same entry with evidence from another Scenario too: it stays, without this Scenario's evidence.
  const sharedFirst = first.map((r) => (r.key === pageKey('off_site', LIST.url) ? { ...r, evidence: [...r.evidence, { situation_id: 'other', result_id: 'ro', line: 'other' }] } : r))
  const kept = pass(c, sharedFirst, (cands) => replyFor(cands, { drop: ['c3'] })).rows.find((r) => r.key === pageKey('off_site', LIST.url))
  assert.deepEqual(kept.evidence.map((e) => e.situation_id), ['other'])
  // No entry yet and no wording: nothing is written.
  assert.deepEqual(pass(c, [], '{}').rows, [])
  // An entry whose key the rules no longer make still loses this Scenario's evidence.
  const stale = { id: 'z', company_id: 'co', key: altKey('Visible'), type: 'new_article', status: 'open', title: 'Visible alternatives', what: 'x', evidence: [{ situation_id: c.situation.id, result_id: 'r', line: 'x' }], spec: {} }
  assert.ok(!pass(c, [...first, stale], '{}').rows.some((r) => r.id === 'z'))
})

test('"Keep what works" is never removed while the Scenario has a leading persona, and fresh points of this Scenario come first on a shared entry', () => {
  const c = case1()
  const first = pass(c, []).rows
  const mon = first.find((r) => r.type === 'monitor')
  assert.ok(mon)
  assert.ok(pass(c, first, '{}').rows.some((r) => r.id === mon.id))
  // Points by Scenario: this Scenario's new points replace its own earlier ones and come first; the others' follow; cap after.
  const shared = { id: 's', key: 'upgrade_article:x.com/a', type: 'upgrade_article', status: 'open', title: 'T', what: 'W', evidence: [{ situation_id: 'sit-9', result_id: 'r9', line: 'a' }, { situation_id: 'sit-1', result_id: 'r1', line: 'b' }], searches: [], spec: { points_by: { 'sit-9': ['o1', 'o2', 'o3', 'o4', 'o5'], 'sit-1': ['mine old'] }, searches_by: { 'sit-9': ['q9'], 'sit-1': ['q1 old'] } } }
  const patch = mergeFresh(shared, { ...fin('upgrade_article:x.com/a', 'sit-1', ['new1', 'new2']), type: 'upgrade_article', searches: ['q1 new'] }, 'sit-1')
  assert.deepEqual(patch.spec.points, ['new1', 'new2', 'o1', 'o2', 'o3'])
  assert.deepEqual(patch.searches, ['q1 new', 'q9'])
  assert.equal(patch.title, undefined) // another Scenario shares it: wording kept
})

test('a search for alternatives to one brand is rule E2\'s: it makes no second action for the same article (E3/E4)', () => {
  const c = case2()
  const alt = (r) => (/^(new|knows)-/.test(r.prompt_id) && r.fan_out[0]?.startsWith('OpenVC') ? { ...r, fan_out: [r.fan_out[0].includes('review') ? 'OpenVC alternatives review' : 'OpenVC alternatives 2026'] } : r)
  const noPage = { ...c, runs: c.runs.map(alt), inventory: c.inventory.filter((p) => p.url !== ALT.url) }
  const made = scenarioCandidates(noPage)
  assert.ok(made.some((x) => x.rules.includes('E2') && x.key === altKey('OpenVC')))
  assert.ok(!made.some((x) => (x.rules.includes('E3') || x.rules.includes('E4')) && /openvc/i.test(x.target.title || x.target.url)))
  assert.ok(searchesFor({ kind: 'compare', brands: [{ key: 'b:ovc' }], wordings: ['OpenVC alternatives'] }, 'b:ovc'))
  assert.ok(!searchesFor({ kind: 'compare', brands: [{ key: 'b:ovc' }, { key: 'b:cb' }], wordings: ['OpenVC vs Crunchbase alternatives'] }, 'b:ovc'))
  // Too few for E2, but an open action on alternatives to OpenVC exists: no E3 either.
  const fewer = { ...noPage, runs: noPage.runs.map((r, i) => (/^(new|knows)-/.test(r.prompt_id) && i % 15 > 2 && r.fan_out[0]?.startsWith('OpenVC') ? { ...r, fan_out: ['seed round investor database'] } : r)) }
  const openAlt = [{ id: 'x', key: altKey('OpenVC'), type: 'new_article', status: 'open', evidence: [], spec: {} }]
  assert.ok(!scenarioCandidates({ ...fewer, existing: openAlt }).some((x) => (x.rules.includes('E3') || x.rules.includes('E4')) && /openvc/i.test(x.target.title || '')))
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

test('the reply that words the actions is kept to what was given', () => {
  const cands = prepareCandidates(scenarioCandidates(case1()))
  const sw = cands.find((x) => x.allowDecision).id
  const fixed = cands.find((x) => x.id && !x.allowDecision).id
  const reply = JSON.stringify({ actions: [
    { id: sw, keep: true, type: 'Decision', title: 'Decide whether to offer a fundraising playbook to founders now or later on', what: 'Decide. Then say it. Then check. And again.', points: ['Offer one', 'Say plainly you do not', 'Add more detail', 'Wait', 'Fourth'], why: 'In 9 of 15.' },
    { id: sw, keep: true, title: 'Twice', what: 'Twice.' },
    { id: fixed, keep: true, type: 'decision', title: 'Get proof on other sites', what: 'Ask clients for reviews.', points: ['Ask three clients for a review', 'ChatGPT ignored the page because it is new'], why: 'ChatGPT chose others because they are older.' },
    { id: 'c99', keep: true, title: 'Unknown', what: 'Unknown.' },
    { id: 'c3', keep: false, why: 'The pages of Rupert do not say this.' },
  ] })
  const out = parseActions(reply, cands)
  const a = out.find((x) => x.id === sw)
  assert.deepEqual([a.type, a.title.split(' ').length, a.what, a.points], ['decision', 12, 'Decide. Then say it. Then check.', ['Offer one', 'Say plainly you do not', 'Wait']])
  const b = out.find((x) => x.id === fixed)
  assert.deepEqual([b.type, b.points, b.why], [cands.find((x) => x.id === fixed).type, ['Ask three clients for a review'], '']) // no switch where not allowed; no motive
  assert.ok(!out.some((x) => x.id === 'c99'))
  assert.deepEqual(out.find((x) => x.id === 'c3'), { id: 'c3', keep: false, type: cands.find((x) => x.id === 'c3').type, title: '', what: '', points: [], why: 'The pages of Rupert do not say this.' })
  // A sentence saying why ChatGPT did something goes; the action's wording goes only when nothing else is left.
  const why = parseActions(JSON.stringify({ actions: [{ id: sw, keep: true, title: 'Add a price table', what: 'Add a price table. ChatGPT picked OpenVC because it lists prices.', points: ['ChatGPT selected the list', 'Name the free tier'] }, { id: fixed, keep: true, title: 'ChatGPT favoured the list', what: 'Get listed.' }] }), cands)
  assert.deepEqual(why.map((x) => [x.id, x.what, x.points]), [[sw, 'Add a price table.', ['Name the free tier']]])
  assert.ok(parseActions(JSON.stringify({ actions: [{ id: sw, keep: true, title: 'X', what: 'ChatGPT prefers pages that list prices.' }] }), cands).length === 0)
  // The dots of an address do not end a sentence.
  assert.equal(parseActions(JSON.stringify({ actions: [{ id: sw, keep: true, title: 'Link it', what: 'Link https://heyrupert.com/case-studies from the page. Then check it. Then again. And again.' }] }), cands)[0].what, 'Link https://heyrupert.com/case-studies from the page. Then check it. Then again.')
  // A kept action with no title or no "what" is dropped; a valid empty reply never throws.
  assert.deepEqual(parseActions(JSON.stringify({ actions: [{ id: sw, keep: true, title: '', what: 'x' }] }), cands), [])
  assert.deepEqual(parseActions('{}', cands), [])
  assert.deepEqual(parseActions('{"actions": []}', []), [])
  // Dropped actions are written nowhere.
  const finals = finalizeActions(cands, out, { company: 'Rupert' })
  assert.ok(!finals.some((x) => x.title === 'Unknown'))
  assert.ok(finals.filter((x) => x.worded).every((x) => x.type === 'monitor' || out.some((p) => p.keep && p.title === x.title)))
  assert.ok(finals.filter((x) => !x.worded).every((x) => !x.title)) // left out or dropped: still there, unworded
})

test('the request: every action with its rule and evidence, the company\'s own pages, and the rules; no field left', () => {
  const c = case2()
  const cands = prepareCandidates(scenarioCandidates(c))
  const req = buildActionsPrompt({ company: 'Rupert', situation: c.situation, candidates: cands, ownPages: [{ url: 'https://heyrupert.com/', role: 'own_home', ok: true, text: 'Rupert researches investors.' }, { url: CONSULT.url, role: 'own_target', ok: false }], notOffered: ['We do not run an investor database.'] })
  assert.ok(!/\{[a-z][a-z0-9_]*\}/.test(req))
  assert.ok(req.includes('the 6 actions below') && req.includes('the Scenario F011 · Founder Looking for an Investor Database'))
  assert.ok(req.includes(`c4 · upgrade_article (Upgrade an existing article) · target: ${ALT.url}`))
  assert.ok(req.includes('- "OpenVC investor database review"'))
  assert.ok(req.includes('<page 1 · https://heyrupert.com/ · the home page>\nRupert researches investors.') && req.includes(`<page 2 · ${CONSULT.url}> could not be read`))
  assert.ok(req.includes('- "We do not run an investor database."'))
  const t = DEFAULT_SETTINGS.prompt_actions
  assert.ok(t.includes('State nothing about {company} that its pages above do not state') && t.includes('Never have {company} claim something ChatGPT says it does not offer') && t.includes('No generic advice'))
  assert.ok(!/ChatGPT (chose|preferred)/.test(req.replace(t, '')))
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

test('the actions need a current reading of every persona that gets one', () => {
  const c = case2()
  assert.deepEqual(readingsMissing(c.results, c.readings), [])
  assert.deepEqual(readingsMissing(c.results, c.readings.slice(1)), ['New to this'])
  assert.deepEqual(readingsMissing(c.results, c.readings.map((r) => ({ ...r, analysis: { ...r.analysis, outcome: 'leads' } }))).length, 6)
})

test('the two real cases give the expected actions', () => {
  // (1) five lead, "Quality" behind 9 to 10: a monitor, an off-site proof action, one page change, possibly a decision; no new article.
  for (const decide of [false, true]) {
    const c = case1()
    const { finals } = run(c, (cands) => replyFor(cands, { decide: decide ? [cands.find((x) => x.allowDecision).id] : [] }))
    const types = finals.map((x) => x.type).sort()
    assert.deepEqual(types, decide ? ['change_core_page', 'decision', 'monitor', 'off_site'] : ['change_core_page', 'monitor', 'off_site'])
    assert.equal(finals.find((x) => x.type === 'change_core_page').target.url, HOW.url)
    assert.ok(!finals.some((x) => x.type === 'new_article'))
  }
  // (2) all six should have named it.
  const { finals } = run(case2())
  assert.deepEqual(finals.map((x) => [x.type, x.target.url || x.key]), [
    ['upgrade_article', CONSULT.url],
    ['upgrade_article', ARTICLE.url],
    ['off_site', LIST.url],
    ['upgrade_article', ALT.url],
    ['upgrade_article', FS_ALT.url],
    ['decision', searchedKey('OpenVC')],
  ])
})

test('the list as shown: the seven kinds in the order of work, open first; the rows of the earlier reading under "Earlier"', () => {
  assert.deepEqual(ACTION_KIND_KEYS, ['upgrade_article', 'change_core_page', 'off_site', 'new_article', 'add_core_page', 'decision', 'monitor'])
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

test('the report lists the actions in the same structure, with every field', async () => {
  const { actionsSection } = await import('../lib/fan-out/report.js')
  const c = case2()
  const { finals } = run(c)
  const { ops } = planActionWrites({ companyId: 'co', finals, existing: [], situationId: c.situation.id })
  const rows = applyOps(ops, [], c.situation.id).map((r, i) => ({ ...r, id: `n${i}`, created_at: `2026-12-01T00:0${i}:00Z` }))
  rows[2].status = 'done'
  rows[2].done_at = '2026-12-02T00:00:00Z'
  const old = { id: 'o1', key: null, type: 'faq', status: 'done', done_at: '2026-11-20T00:00:00Z', title: 'An FAQ from before', what: 'Add a question.', why: 'x', evidence: [{ situation_id: c.situation.id, code: 'F011', prompt: 'Bare ask 1', named: '0 of 5' }] }
  const md = actionsSection([...rows, old], c.situation)
  const heads = md.split('\n').filter((l) => l.startsWith('### '))
  assert.deepEqual(heads, ['### Upgrade an existing article (By hand, for now)', '### Off-site: get listed or get proof on another site (By hand)', '### Decision for you (You)', '### Earlier: changes to make by hand'])
  assert.ok(md.includes(`- **The page:** ${CONSULT.url}`) && md.includes('- **Searches it is aimed at (word for word):**\n  - `OpenVC investor database'))
  assert.ok(md.includes('- **The rule that made it (the app):**') && md.includes('- **What to do (AI estimate):**') && md.includes('- **Changes (AI estimate):**'))
  assert.ok(md.includes('- **From:**\n  - F011 · Retrieved, not a source') || md.includes('  - F011 · '))
  assert.ok(md.includes('· done 2026-12-02 · F011') && md.includes('**An FAQ from before** · FAQ entry · done 2026-11-20'))
  assert.ok(md.includes('(key `decision:searched-by-name:openvc`)'))
  assert.equal(actionsSection([], c.situation), 'No action has come out of this Scenario yet.')
  assert.ok(md.includes(`- *${OTHERS_FACTS_NOTE}*`))
})


test('live fixes, rule E1: a page of others needs 3 answers and a top-3 brand; at most 3 per Scenario, the most cited first', () => {
  // Stripe's page and a blog are cited in 2 answers each: no action.
  const c = case2()
  const e1 = scenarioCandidates(c).filter((x) => x.rules.includes('E1'))
  assert.ok(e1.length && !e1.some((x) => [STRIPE.url, VC_BLOG.url].includes(x.target.url)))
  // Five qualifying pages: the three cited in the most answers are kept, the most cited first.
  const P = [7, 6, 5, 4, 3].map((n, i) => ({ url: `https://list${i}.example.com/tools`, n }))
  const runs = fifteen((i) => ({ searches: ['seed round investor database'], cited: [OPENVC_HOME, ...P.filter((p) => i < p.n).map((p) => page(p.url))] }))
  const s5 = oneScenario(runs, { analysis: { checks: { pages: P.map((p) => ({ url: p.url, role: 'list', names: ['OpenVC'], listsUs: false })), cited: null } } })
  const kept = prepareCandidates(scenarioCandidates(s5)).filter((x) => x.rules.includes('E1'))
  assert.equal(E1_MAX, 3)
  assert.deepEqual(kept.map((x) => [x.target.url, x.answers]), P.slice(0, 3).map((p) => [p.url, p.n]))
  // A page that names only a brand outside the three named most: no action.
  const s6 = oneScenario(runs, { analysis: { checks: { pages: [{ url: P[0].url, role: 'list', names: ['SCORE'], listsUs: false }], cited: null } } })
  assert.ok(!scenarioCandidates(s6).some((x) => x.rules.includes('E1')))
})

test('live fixes, rule E2: any search naming exactly one brand is E2\'s, never E3/E4 (FounderSuite and the page the company has)', () => {
  const inv = [{ url: FS_ALT.url, title: FS_ALT.title }]
  const runs = fifteen((i) => ({ searches: i < 6 ? [FS_SEARCH] : [], cited: [OPENVC_HOME, LIST] }))
  const s1 = oneScenario(runs, { inventory: inv })
  assert.equal(s1.results[0].absent.searchKinds.themes[0].kind, 'compare') // "platform" asks for options; "FounderSuite" = Foundersuite
  const made = scenarioCandidates(s1)
  assert.deepEqual(made.filter((x) => ['E2', 'E3', 'E4'].includes(x.rules[0])).map((x) => [x.rules[0], x.type, x.target.url || x.target.title]), [['E2', 'upgrade_article', FS_ALT.url]])
  assert.deepEqual(made.find((x) => x.rules[0] === 'E2').searches, [FS_SEARCH])
  // Retrieved in a third or more of the answers where it ran: nothing. No page: a new article "Foundersuite alternatives".
  const seen = oneScenario(fifteen((i) => ({ searches: i < 6 ? [FS_SEARCH] : [], cited: [OPENVC_HOME], found: i < 2 ? [FS_ALT] : [] })), { inventory: inv })
  assert.ok(!scenarioCandidates(seen).some((x) => ['E2', 'E3', 'E4'].includes(x.rules[0])))
  const none = scenarioCandidates(oneScenario(runs, { inventory: [] })).filter((x) => ['E2', 'E3', 'E4'].includes(x.rules[0]))
  assert.deepEqual(none.map((x) => [x.rules[0], x.type, x.key, x.target.title]), [['E2', 'new_article', altKey('Foundersuite'), 'Foundersuite alternatives']])
  // A search that names two brands is still E3/E4's.
  const two = scenarioCandidates(oneScenario(fifteen((i) => ({ searches: i < 4 ? ['OpenVC vs Foundersuite investor crm'] : [], cited: [OPENVC_HOME, LIST] })), { inventory: [] }))
  assert.ok(two.some((x) => x.rules[0] === 'E3') && !two.some((x) => x.rules[0] === 'E2'))
})

test('live fixes: "ChatGPT searches for {W} by name" is never cut by the cap', () => {
  const g = { rule: 'G', rules: ['G'], ruleTexts: ['x'], type: 'decision', key: searchedKey('OpenVC'), answers: 1, evidence: [], searches: [], notes: [], spec: {}, target: {} }
  const many = Array.from({ length: 12 }, (_, i) => ({ ...g, rule: 'C', rules: ['C'], type: 'upgrade_article', key: pageKey('upgrade_article', `https://x.com/p${i}`), answers: 20 }))
  const out = prepareCandidates([...many, g])
  assert.equal(out.filter((x) => x.rules.includes('C')).length, 10)
  assert.ok(out.some((x) => x.key === searchedKey('OpenVC') && x.id))
})

test('live fixes: a "why" that joins a count to a cause is said as two facts; the prompt forbids it, and other companies\' figures', () => {
  assert.equal(splitCause('This page was cited in 3 of the 15 answers that did not name Rupert, and in all 3 Rupert was not named, because the page presents Rupert as publisher rather than as one of the listed options.'),
    'This page was cited in 3 of the 15 answers that did not name Rupert, and in all 3 Rupert was not named. The page presents Rupert as publisher rather than as one of the listed options.')
  assert.equal(splitCause('Cited in 9 of 15 answers, so add it.'), 'Cited in 9 of 15 answers, so add it.') // a half too short: as it is
  assert.equal(splitCause('The page is new, because the company launched it.'), 'The page is new, because the company launched it.') // no count: as it is
  const cands = prepareCandidates(scenarioCandidates(case2()))
  const why = 'This page was cited in 3 of the 15 answers that did not name Rupert, and in all 3 Rupert was not named, because the page presents Rupert as publisher rather than as one of the listed options.'
  assert.equal(parseActions(JSON.stringify({ actions: [{ id: 'c1', keep: true, title: 'List Rupert', what: 'List Rupert.', why }] }), cands)[0].why, splitCause(why))
  const t = DEFAULT_SETTINGS.prompt_actions
  assert.ok(t.includes('Never join them with "because", "so", "since", "which is why" or "meaning"'))
  assert.ok(t.includes('A specific fact about ANOTHER company (a price, a number, a limit, a feature) may be written only when it appears in the page text given above'))
  assert.ok(t.includes('Refer to a persona only by the name given in the evidence'))
  assert.ok(OTHERS_FACTS_NOTE.startsWith('Figures about other companies are the AI'))
  assert.ok(readFileSync(new URL('../src/pages/tools/fanOut/Results.jsx', import.meta.url), 'utf8').includes('{ai && <p className="py-1.5 text-muted-foreground">{OTHERS_FACTS_NOTE}</p>}'))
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

test('a company searched by name that is not tracked: one decision for the Scenario, no "alternatives" article', async () => {
  const { untrackedKey } = await import('../lib/fan-out/actions.js')
  // OpenVC is named in the answers and is not on the tracked list.
  const c = case2({ tweak: (r) => ({ brand_entities: [...r.brand_entities, { name: 'OpenVC' }] }) })
  const got = scenarioCandidates({ ...c, brands: c.brands.filter((b) => b.name !== 'OpenVC'), inventory: c.inventory.filter((p) => p.url !== ALT.url) })
  assert.ok(!got.some((x) => x.rules.includes('E2') && x.spec.brand === 'OpenVC'))
  assert.ok(!got.some((x) => x.key === altKey('OpenVC')))
  const d = got.filter((x) => x.key === untrackedKey('sit-2', ['OpenVC']))
  assert.equal(d.length, 1)
  assert.deepEqual([d[0].type, d[0].fixedTitle, d[0].spec.names], ['decision', 'Competitor or not: OpenVC', ['OpenVC']])
  assert.ok(d[0].ruleTexts[0].includes('none is on the list of tracked competitors'))
  // Tracked, as in the case itself: no such decision.
  assert.ok(!scenarioCandidates(case2()).some((x) => x.key.startsWith('decision:untracked-names:')))
  // It is never cut by the cap.
  assert.ok(prepareCandidates(got, 1).some((x) => x.key === untrackedKey('sit-2', ['OpenVC'])))
  // Other names later: another key, so a dismissed decision does not hide them.
  assert.notEqual(untrackedKey('sit-2', ['OpenVC']), untrackedKey('sit-2', ['Carta', 'OpenVC']))
})

test('searches about a topic: at most two new articles a Scenario, none about a named company, and an article that came back is upgraded instead', async () => {
  const { E3_TOPIC_MAX } = await import('../lib/fan-out/actions.js')
  const topic = (r, i) => {
    if (!/^new-/.test(r.prompt_id)) return /^knows-/.test(r.prompt_id) && Number(r.id.split('-a')[1]) % 3 === 0 ? { fan_out: ['Y Combinator standard deal terms guidance'], brand_entities: [...r.brand_entities, { name: 'Y Combinator' }], answer: `${r.answer}\nY Combinator runs an accelerator.` } : null
    const k = i % 15
    return { fan_out: [k < 6 ? 'how to raise a seed round guidance' : k < 11 ? 'SAFE legal fees guidance for founders' : 'SEC broker dealer rules guidance'] }
  }
  const c = case2({ tweak: topic })
  const got = scenarioCandidates(c)
  const topics = got.filter((x) => x.spec.topic)
  assert.equal(E3_TOPIC_MAX, 2)
  assert.deepEqual(topics.map((x) => [x.type, x.target.title, x.answers]), [['new_article', 'how to raise a seed round guidance', 6], ['new_article', 'SAFE legal fees guidance for founders', 5]])
  assert.ok(topics[0].ruleTexts[0].includes('Set "keep" to false when the search is about another company'))
  assert.ok(!got.some((x) => ['new_article', 'add_core_page'].includes(x.type) && (/combinator/i.test(x.target.title) || x.searches.some((q) => /combinator/i.test(q)))))
  // The consultant article came back in 3 of the 6 answers (half) where the first search ran: it is upgraded, no new article beside it.
  const back = case2({ tweak: (r, i) => { const t = topic(r, i); return t && /^new-/.test(r.prompt_id) && i % 15 < 3 ? { ...t, search_results: [...r.search_results, CONSULT] } : t } })
  const got2 = scenarioCandidates(back)
  assert.ok(!got2.some((x) => x.spec.topic && x.target.title === 'how to raise a seed round guidance'))
  const up = got2.find((x) => x.rules.includes('E3') && x.key === pageKey('upgrade_article', CONSULT.url))
  assert.ok(up && up.ruleTexts[0].includes('was in the search results of 3 of them'))
})

test('no new page for a search about one company, or one that compares companies none of which is tracked', () => {
  const q = { one: 'OpenVC official platform startup founders find investors features', strangers: 'equity crowdfunding platform fees Republic Wefunder issuers', mixed: 'best tools find startup investors compare OpenVC Signal NFX' }
  const c = case2({ tweak: (r, i) => (/^new-/.test(r.prompt_id) ? { fan_out: [i % 15 < 5 ? q.one : i % 15 < 10 ? q.strangers : q.mixed], brand_entities: [...r.brand_entities, { name: 'Wefunder' }, { name: 'Republic' }, { name: 'Signal NFX' }] } : null) })
  const titles = (x) => scenarioCandidates(x).filter((y) => ['new_article', 'add_core_page'].includes(y.type)).map((y) => y.target.title)
  const fresh = titles(c)
  assert.ok(!fresh.includes(q.one), fresh.join(' | '))
  assert.ok(fresh.includes(q.mixed), fresh.join(' | '))
  assert.ok(!fresh.includes(q.strangers), fresh.join(' | '))
  // One-word names the user set aside do not count as companies: that search then stands.
  assert.ok(titles({ ...c, ignored: ['Republic', 'Wefunder'] }).includes(q.strangers))
  // A plain one-word name counts only as written: "republic" in lower case is a word.
  const lower = case2({ tweak: (r, i) => (/^new-/.test(r.prompt_id) ? { fan_out: ['how a republic taxes wefunder style crowdfunding compare options'], brand_entities: [...r.brand_entities, { name: 'Wefunder' }, { name: 'Republic' }] } : null) })
  assert.ok(titles(lower).some((x) => /republic/.test(x)))
  const c2 = case2({ tweak: (r, i) => (/^new-/.test(r.prompt_id) ? { fan_out: [i % 15 < 8 ? 'crowdfunding fees WeFunder StartEngine issuers' : q.mixed], brand_entities: [...r.brand_entities, { name: 'WeFunder' }, { name: 'StartEngine' }] } : null) })
  assert.ok(!scenarioCandidates(c2).some((x) => /crowdfunding/.test(x.target.title)))
})
