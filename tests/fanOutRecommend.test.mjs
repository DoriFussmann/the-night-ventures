import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_PER_SCENARIO, MONITOR_KEY, PROOF_KEY, RULE_ORDER, altKey, buildActionsPrompt, finalizeActions, pageKey, parseActions, planActionWrites, prepareCandidates, themeKey, untrackedKey } from '../lib/fan-out/actions.js'
import { PROOF_CORE_KEY, agencyKey, decisionKey, fixKey, keptKeys, pageFormat, pickPillar, recommendCandidates, riskOf } from '../lib/fan-out/recommend.js'
import { ALT, ARTICLE, BRANDS, CASES, HOME, LIST, LIST2, PRICING, SERVICES, diagnoseSync, fifteen, label } from './fixtures/fanOutDiagnosisCases.mjs'

const SIT = { id: 'sit-1', code: 'F010', title: 'Raising on a budget' }
const NOT_NAMED = 'OpenVC is a free investor database. Foundersuite is a CRM for fundraising.'
const SERVICES_Q = 'best investor outreach services for founders'
const RAISE_Q = 'how to raise a seed round step by step'
/** Google data connected, with no traffic on any page: every page is low-risk unless it is winning. */
const CONNECTED = { gsc: {}, bing: {}, rows: { gsc: 1, bing: 0 } }
const recs = (d, { inventory = [], risk = { traffic: CONNECTED }, pillars = [] } = {}) => recommendCandidates({ situation: SIT, runId: 'run-1', results: [d.result], readings: [d.row], brands: BRANDS, inventory, risk, pillars, at: '2026-12-17' })
const summary = (cs) => cs.map((c) => [c.rules[0], c.type, c.key])
const reply = (reasons, more = {}) => ({ reasons, ...more })
const yes = (key, extra = {}) => ({ key, verdict: 'yes', why: 'Shown by the pages.', ...extra })

test('not retrieved: A a new page per search with nothing on it (a core page where only providers were cited); B modify the page; C for the SEO agency; E alternatives; F a technical fix', () => {
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q, RAISE_Q, 'OpenVC pricing 2026'], found: [LIST], cited: [LIST] }))
  const checks = {
    serp: { [SERVICES_Q]: { google: { ok: true, ours: { position: 14, url: SERVICES.url }, top3: [{ position: 1, url: LIST.url }] }, bing: { ok: true, ours: null, top3: [] } } },
    robots: { groups: [{ agents: ['*'], rules: [{ allow: false, path: '/investor-outreach-services' }] }] },
  }
  const texts = { [SERVICES.url]: 'Our services. '.repeat(20), [LIST.url]: '- a\n- b\n- c\n- d\n- e\nPrices from $49' }
  const dB = diagnoseSync(runs, { inventory: [SERVICES], checks, texts, replies: { not_retrieved: reply([yes('B', { page: SERVICES.url, items: [{ text: 'a table of providers with prices' }] })]) } })
  const cs = recs(dB, { inventory: [SERVICES] })
  assert.deepEqual(summary(cs), [
    ['not_retrieved.A', 'new_article', themeKey('new_article', RAISE_Q)],
    ['not_retrieved.B', 'change_core_page', pageKey('change_core_page', SERVICES.url)],
    ['not_retrieved.E', 'new_article', altKey('OpenVC')],
    ['not_retrieved.F', 'technical_fix', fixKey(SERVICES.url, 'robots')],
  ])
  const a = cs[0]
  assert.deepEqual(a.searches, [RAISE_Q])
  assert.ok(a.notes.some((n) => n.includes('The persona\'s questions')))
  assert.equal(a.spec.rung, 'not_retrieved')
  assert.equal(a.evidence[0].rung, 'not_retrieved')
  assert.deepEqual(cs[1].spec.lacks, ['a table of providers with prices'])
  assert.equal(cs[1].spec.risk.verdict, 'low')
  // B "no": the rank check decides C, for the SEO agency, with the rank and the top 3.
  const dC = diagnoseSync(runs, { inventory: [SERVICES], checks: { serp: checks.serp, robots: { groups: [] } }, texts, replies: { not_retrieved: reply([{ key: 'B', verdict: 'no', why: 'x', page: SERVICES.url }]) } })
  const c = recs(dC, { inventory: [SERVICES] }).find((x) => x.type === 'agency_seo')
  assert.equal(c.key, agencyKey(SERVICES.url))
  assert.equal(c.spec.rank.google.position, 14)
  assert.ok(c.notes[0].includes(LIST.url))
  // The page cited where the search ran is a provider's own page: a core page, not an article.
  const providers = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q], found: [LIST], cited: [{ url: 'https://openvc.app/', domain: 'openvc.app' }, { url: 'https://www.foundersuite.com/pricing', domain: 'www.foundersuite.com' }] }))
  assert.deepEqual(summary(recs(diagnoseSync(providers))), [['not_retrieved.A', 'add_core_page', themeKey('add_core_page', SERVICES_Q)]])
  // A comparison page with OpenVC exists: it is changed, not written again.
  const alt = recs(diagnoseSync(runs, { inventory: [SERVICES, ALT], checks, texts }), { inventory: [SERVICES, ALT] }).find((x) => x.rules[0] === 'not_retrieved.E')
  assert.deepEqual([alt.type, alt.key], ['upgrade_article', pageKey('upgrade_article', ALT.url)])
  // A name searched alone that is not tracked: one "competitor or not" decision.
  const carta = fifteen(() => ({ answer: NOT_NAMED, searches: ['Carta pricing 2026'], found: [LIST] })).map((r) => ({ ...r, brand_entities: [{ name: 'Carta' }] }))
  const u = recs(diagnoseSync(carta)).find((x) => x.type === 'decision')
  assert.equal(u.key, untrackedKey(SIT.id, ['Carta']))
  assert.equal(u.uncapped, true)
})

test('retrieved: A and D modify the page; B a new page (old page untouched); C the right page; E get listed (and an optional neutral page); F a technical fix', () => {
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q], found: [SERVICES, LIST], cited: [LIST, LIST2] }))
  const texts = { [SERVICES.url]: 'Our services. '.repeat(20), [LIST.url]: 'OpenVC and Foundersuite. '.repeat(10), [LIST2.url]: 'Foundersuite. '.repeat(20) }
  const d = diagnoseSync(runs, { inventory: [SERVICES], texts, rendered: [SERVICES.url], replies: { retrieved: reply([yes('A', { items: [{ text: 'a comparison table' }] }), yes('B'), yes('D', { items: [{ text: 'the price range in the first line' }] })]) } })
  const cs = recs(d, { inventory: [SERVICES] })
  assert.deepEqual(summary(cs), [
    ['retrieved.A', 'change_core_page', pageKey('change_core_page', SERVICES.url)],
    ['retrieved.B', 'new_article', themeKey('new_article', SERVICES_Q)],
    ['retrieved.D', 'change_core_page', pageKey('change_core_page', SERVICES.url)],
    ['retrieved.E', 'off_site', pageKey('off_site', LIST.url)],
    ['retrieved.E', 'off_site', pageKey('off_site', LIST2.url)],
    ['retrieved.F', 'technical_fix', fixKey(SERVICES.url, 'needs_js')],
  ])
  assert.deepEqual(cs[3].spec.names, ['OpenVC', 'Foundersuite'])
  // One rung, one theme, one new page: the optional neutral page of E is merged into B's, which is not optional.
  const merged = cs.find((x) => x.key === themeKey('new_article', SERVICES_Q))
  assert.equal(merged.spec.optional, undefined)
  assert.deepEqual(merged.rules, ['retrieved.B', 'retrieved.E'])
  assert.equal(merged.evidence.length, 2)
  // Alone, E's neutral page stays optional.
  const onlyE = recs(diagnoseSync(runs, { inventory: [SERVICES], texts })).find((x) => x.rules[0] === 'retrieved.E' && x.type === 'new_article')
  assert.equal(onlyE.spec.optional, true)
  // C: the home page came back and nothing of ours is on the subject.
  const home = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q], found: [HOME], cited: [{ url: 'https://openvc.app/', domain: 'openvc.app' }] }))
  const c = recs(diagnoseSync(home, { inventory: [HOME] }), { inventory: [HOME] }).filter((x) => x.rules[0] === 'retrieved.C')
  assert.deepEqual(summary(c), [['retrieved.C', 'add_core_page', themeKey('add_core_page', SERVICES_Q)]])
})

test('cited: A a decision; B a core page; C add us to the list; D one line; E the category word (or a decision)', () => {
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q], cited: [ARTICLE] }))
  const list = 'By Rupert. OpenVC is a database. Foundersuite is a CRM. '.repeat(5)
  const r = reply([yes('A', { items: [{ text: 'a free investor database' }] }), yes('B', { items: [{ text: 'Rupert runs outreach; OpenVC lists investors' }] }), yes('D', { items: [{ text: 'Rupert writes and sends your investor emails.' }] }), yes('E', { page: HOME.url, items: [{ text: 'investor CRM' }] })], { appears: { url: ARTICLE.url, appears: 'author_only' } })
  const d = diagnoseSync(runs, { inventory: [ARTICLE, HOME], texts: { [ARTICLE.url]: list, [HOME.url]: 'Rupert. '.repeat(40) }, replies: { cited: r } })
  assert.deepEqual(summary(recs(d, { inventory: [ARTICLE, HOME] })), [
    ['cited.A', 'decision', decisionKey('offer', SERVICES_Q)],
    ['cited.B', 'change_core_page', pageKey('change_core_page', HOME.url)],
    ['cited.C', 'upgrade_article', pageKey('upgrade_article', ARTICLE.url)],
    ['cited.D', 'upgrade_article', pageKey('upgrade_article', ARTICLE.url)],
    ['cited.E', 'change_core_page', pageKey('change_core_page', HOME.url)],
  ])
  const noPage = reply([yes('E', { items: [{ text: 'investor CRM' }] })])
  const e = recs(diagnoseSync(runs, { replies: { cited: noPage } })).find((x) => x.rules[0] === 'cited.E')
  assert.deepEqual([e.type, e.key], ['decision', decisionKey('category', 'investor CRM')])
})

test('qualified: A a decision; B make it clear; C proof (on our page, or a proof page) and off-site proof; D the pricing page or a decision; E ask the site, and state it on ours', () => {
  const q = 'it is new and unproven'
  const p = 'it costs $2,000 a month'
  const runs = fifteen(() => ({ answer: `OpenVC is a database. Rupert is an option, but ${q}, and ${p}.`, searches: [SERVICES_Q], cited: [ARTICLE, LIST], labels: label('own', 'qualified', `${q}, and ${p}`) }))
  const texts = { [LIST.url]: 'Rupert is new and unproven. '.repeat(8), [PRICING.url]: 'Plans from $500. '.repeat(20) }
  const r = reply([yes('B', { items: [{ text: 'The page says it works for seed rounds' }] }), yes('D', { page: PRICING.url, items: [{ text: 'ChatGPT says $2,000; the pricing page says $500' }] })], { caveats: [{ quote: `${q}, and ${p}`, kind: 'C' }, { quote: `${q}, and ${p}`, kind: 'A' }, { quote: `${q}, and ${p}`, kind: 'B' }, { quote: `${q}, and ${p}`, kind: 'D' }] })
  const d = diagnoseSync(runs, { inventory: [ARTICLE, PRICING, CASES], texts, replies: { qualified: r } })
  const cs = recs(d, { inventory: [ARTICLE, PRICING, CASES] })
  assert.deepEqual(summary(cs), [
    ['qualified.A', 'decision', decisionKey('limit', `${q}, and ${p}`)],
    ['qualified.B', 'upgrade_article', pageKey('upgrade_article', ARTICLE.url)],
    ['qualified.C', 'upgrade_article', pageKey('upgrade_article', ARTICLE.url)],
    ['qualified.C', 'off_site', PROOF_KEY],
    ['qualified.D', 'change_core_page', pageKey('change_core_page', PRICING.url)],
    ['qualified.E', 'off_site', pageKey('off_site', LIST.url)],
    ['qualified.E', 'upgrade_article', pageKey('upgrade_article', ARTICLE.url)],
  ])
  assert.deepEqual(cs[2].spec.proof_pages, [CASES.url])
  // No page of proof: add one. The pricing page states it as ChatGPT said: a decision on price.
  const r2 = reply([yes('D', { page: '' })], { caveats: [{ quote: `${q}, and ${p}`, kind: 'C' }, { quote: `${q}, and ${p}`, kind: 'D' }] })
  const cs2 = recs(diagnoseSync(runs, { inventory: [ARTICLE, PRICING], texts, replies: { qualified: r2 } }), { inventory: [ARTICLE, PRICING] })
  assert.ok(cs2.some((x) => x.key === PROOF_CORE_KEY && x.type === 'add_core_page'))
  assert.ok(cs2.some((x) => x.key === decisionKey('price', `${q}, and ${p}`)))
})

test('listed: one line of difference by the persona\'s priority; nothing when nobody is recommended. Recommended, not #1: optional, and nothing when the quote is conditional. #1: one monitor', () => {
  const listed = fifteen(() => ({ answer: 'OpenVC is a database. Rupert runs outreach.', searches: [SERVICES_Q], cited: [ARTICLE], labels: { ...label('own', 'listed', 'Rupert runs outreach'), ...label('ovc', 'recommended', 'OpenVC is a database') } }))
  const r = reply([yes('AB', { items: [{ text: 'Rupert costs less than hiring an agency' }] })])
  const l = recs(diagnoseSync(listed, { inventory: [ARTICLE], replies: { listed: r } }), { inventory: [ARTICLE] })
  assert.deepEqual(summary(l), [['listed.AB', 'upgrade_article', pageKey('upgrade_article', ARTICLE.url)]])
  assert.equal(l[0].spec.priority, 'price')
  // Nobody recommended: C "yes" makes no action (and A/B "unclear" without a reading makes none either).
  const nobody = fifteen(() => ({ answer: 'OpenVC is a database. Rupert runs outreach.', searches: [SERVICES_Q], labels: label('own', 'listed', 'Rupert runs outreach') }))
  assert.deepEqual(recs(diagnoseSync(nobody)), [])

  const rec = fifteen(() => ({ answer: 'OpenVC is the best pick. Rupert is also recommended.', searches: [SERVICES_Q], cited: [LIST, LIST2], labels: label('own', 'recommended', 'Rupert is also recommended') }))
  const texts = { [LIST.url]: 'OpenVC is great. '.repeat(20), [LIST2.url]: 'Try OpenVC. '.repeat(20) }
  const rr = reply([yes('AB', { items: [{ text: 'free to start', quote: 'OpenVC is the best pick' }] }), { key: 'C', verdict: 'no', why: 'x' }])
  const cs = recs(diagnoseSync(rec, { texts, replies: { recommended: rr } }))
  assert.deepEqual(summary(cs), [['recommended.D', 'off_site', PROOF_KEY], ['recommended.AB', 'change_core_page', pageKey('change_core_page', HOME.url)]])
  assert.equal(cs.every((c) => c.spec.optional), true)
  const conditional = reply([{ key: 'C', verdict: 'yes', why: 'if you want X' }])
  assert.deepEqual(summary(recs(diagnoseSync(rec, { replies: { recommended: conditional } }))), [])

  const top = fifteen(() => ({ answer: 'Rupert is my top recommendation. OpenVC is another.', searches: [SERVICES_Q], cited: [ARTICLE], labels: label('own', 'recommended', 'Rupert is my top recommendation') }))
  const m = recs(diagnoseSync(top, { lessons: [{ lesson: 'The page lists prices.' }] }))
  assert.deepEqual(summary(m), [['top', 'monitor', MONITOR_KEY]])
  assert.equal(m[0].spec.wins[0].pages[0].url, ARTICLE.url)
  assert.equal(m[0].spec.wins[0].reasons[0].lesson, 'The page lists prices.')
})

test('the low-risk rule: a winning page or one with Google traffic is not modified; the action becomes a new page on the subject', () => {
  assert.equal(riskOf(SERVICES.url, { traffic: CONNECTED }).verdict, 'low')
  // It fails closed: no Google data at all (not readable, or no GSC row for the company) = not modified.
  assert.equal(riskOf(SERVICES.url).verdict, 'unknown')
  assert.equal(riskOf(SERVICES.url, { traffic: { gsc: {}, bing: {}, rows: { gsc: 0, bing: 9 } } }).verdict, 'unknown')
  assert.equal(riskOf(SERVICES.url, { winning: new Set(['heyrupert.com/investor-outreach-services']) }).verdict, 'high')
  const traffic = { gsc: { 'heyrupert.com/investor-outreach-services': { clicks: 12, impressions: 50 } }, bing: {}, rows: { gsc: 3, bing: 0 } }
  assert.deepEqual(riskOf(SERVICES.url, { traffic }), { winning: false, clicks: 12, impressions: 50, verdict: 'high' })
  assert.equal(riskOf(SERVICES.url, { traffic, clicks: 20 }).verdict, 'low')
  assert.equal(riskOf(SERVICES.url, { traffic: { gsc: { 'heyrupert.com/investor-outreach-services': { clicks: 0, impressions: 200 } }, bing: {}, rows: { gsc: 1, bing: 0 } } }).verdict, 'high')
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q], found: [SERVICES, LIST], cited: [LIST] }))
  const d = diagnoseSync(runs, { inventory: [SERVICES], replies: { retrieved: reply([yes('A', { items: [{ text: 'a comparison table' }] })]) } })
  const low = recs(d, { inventory: [SERVICES] })[0]
  assert.deepEqual([low.type, low.spec.modify], ['change_core_page', true])
  const high = recs(d, { inventory: [SERVICES], risk: { traffic } })[0]
  assert.deepEqual([high.type, high.key, high.spec.modify, high.spec.instead_of], ['new_article', themeKey('new_article', SERVICES_Q), false, SERVICES.url])
  assert.equal(high.spec.risk.clicks, 12)
  const unknown = recs(d, { inventory: [SERVICES], risk: { traffic: null } })[0]
  assert.deepEqual([unknown.type, unknown.spec.risk.verdict], ['new_article', 'unknown'])
  assert.ok(unknown.ruleText.includes('no Google data'))
})

test('no recommendation without its content: a "yes" with nothing to add is dropped', () => {
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q], found: [SERVICES, LIST], cited: [LIST] }))
  const d = diagnoseSync(runs, { inventory: [SERVICES], replies: { retrieved: reply([yes('A'), yes('D')]) } })
  assert.deepEqual(recs(d, { inventory: [SERVICES] }).filter((c) => ['retrieved.A', 'retrieved.D'].includes(c.rules[0])), [])
  // No search ran in 3 or more answers: nothing that needs a search.
  const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima', 'mike', 'november', 'oscar']
  const noSearch = fifteen((i) => ({ answer: NOT_NAMED, searches: [`${WORDS[i]} ${WORDS[(i + 7) % 15]}zz`], found: [SERVICES], cited: [LIST] }))
  const e = diagnoseSync(noSearch, { inventory: [SERVICES], replies: { retrieved: reply([yes('B')]) } })
  assert.deepEqual(recs(e, { inventory: [SERVICES] }).filter((c) => c.rules[0] === 'retrieved.B'), [])
})

test('one entry per key across personas; the cap leaves the monitor, the optional ones and "competitor or not" alone', () => {
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q, RAISE_Q], found: [LIST], cited: [LIST] }))
  const d1 = diagnoseSync(runs, { inventory: [] })
  const d2 = { result: { ...d1.result, persona: 'speed', promptId: 'p2', label: 'Speed' }, row: { ...d1.row, id: 'res-speed', prompt_id: 'p2' } }
  const raw = recommendCandidates({ situation: SIT, runId: 'run-1', results: [d1.result, d2.result], readings: [d1.row, d2.row], brands: BRANDS, inventory: [], at: '' })
  assert.equal(raw.length, 4)
  const merged = prepareCandidates(raw)
  assert.equal(merged.length, 2)
  assert.deepEqual(merged[0].evidence.map((e) => e.prompt), ['Cost', 'Speed'])
  // The cap.
  const c = (i, spec = {}, extra = {}) => ({ rule: 'not_retrieved.A', rules: ['not_retrieved.A'], ruleTexts: ['x'], type: 'new_article', key: themeKey('new_article', `topic ${'abcdefghijklmnop'[i]}zz qq${i}`), evidence: [], searches: [], notes: [], answers: 5, spec, ...extra })
  const many = [...Array.from({ length: 12 }, (_, i) => c(i)), c(12, { optional: true }), c(13, {}, { uncapped: true, type: 'decision', key: 'decision:untracked-names:x:carta' }), { ...c(14), type: 'monitor', key: MONITOR_KEY, rule: 'top', rules: ['top'] }]
  const kept = prepareCandidates(many)
  assert.equal(kept.filter((x) => !x.spec.optional && !x.uncapped && x.type !== 'monitor').length, MAX_PER_SCENARIO)
  assert.equal(kept.some((x) => x.spec.optional), true)
  assert.equal(kept.some((x) => x.uncapped), true)
  assert.equal(kept.some((x) => x.type === 'monitor'), true)
  assert.equal(RULE_ORDER[0], 'cited.C')
})

test('worded and written: the new kinds go through the request, the reply, the rows and the plan of writes', () => {
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q], found: [SERVICES, LIST], cited: [LIST] }))
  const d = diagnoseSync(runs, { inventory: [SERVICES], rendered: [SERVICES.url], texts: { [SERVICES.url]: 'x '.repeat(200) } })
  const cands = prepareCandidates(recs(d, { inventory: [SERVICES] }))
  const fix = cands.find((x) => x.type === 'technical_fix')
  assert.ok(fix)
  const request = buildActionsPrompt({ company: 'Rupert', situation: SIT, candidates: cands })
  assert.ok(request.includes('technical_fix (Technical fix)'))
  assert.ok(request.includes('Retrieved, not cited'))
  const parsed = parseActions(JSON.stringify({ actions: [{ id: fix.id, keep: true, type: 'technical_fix', title: 'Serve the page text without JavaScript', what: 'Render the services page on the server.', points: ['Check the HTML has the text'], why: 'The page needs JavaScript.' }] }), cands)
  const finals = finalizeActions(cands, parsed, { company: 'Rupert' })
  const { ops } = planActionWrites({ companyId: 'co', finals, existing: [], situationId: SIT.id })
  assert.equal(ops[0].op, 'insert')
  assert.equal(ops[0].row.type, 'technical_fix')
  assert.equal(ops[0].row.spec.issue, 'needs_js')
  assert.equal(ops[0].row.evidence[0].rung, 'retrieved')
})

test('content helpers: what a cited page is; the pillar of a search', () => {
  assert.deepEqual(pageFormat('A | B | C\n1 | 2 | 3\n4 | 5 | 6\n7 | 8 | 9'), ['table'])
  assert.deepEqual(pageFormat('Step 1: write. Plans from $20.'), ['prices', 'steps'])
  assert.deepEqual(pageFormat(''), [])
  const pillars = [{ code: 'P1', name: 'Fundraising', topic_name: 'Raising a seed round' }, { code: 'P2', name: 'Outreach', topic_name: 'Investor outreach' }]
  assert.equal(pickPillar(RAISE_Q, pillars).code, 'P1')
  assert.equal(pickPillar(SERVICES_Q, pillars).code, 'P2')
  assert.equal(pickPillar('weather today', pillars), null)
})

test('the monitor of the #1 rung is written by the app, with the winning pages', () => {
  const top = fifteen(() => ({ answer: 'Rupert is my top recommendation. OpenVC is another.', searches: [SERVICES_Q], cited: [ARTICLE], labels: label('own', 'recommended', 'Rupert is my top recommendation') }))
  const cands = prepareCandidates(recs(diagnoseSync(top)))
  const [m] = finalizeActions(cands, [], { company: 'Rupert' })
  assert.equal(m.type, 'monitor')
  assert.equal(m.title, 'Keep what works')
  assert.ok(m.what.includes(ARTICLE.url))
  assert.ok(m.why.startsWith('Rupert leads in 1 persona (Cost: 15 of 15)'))
})

test('the entries a pass keeps without making them: from an incomplete diagnosis, or whose own reason was left unclear', () => {
  const readings = [
    { id: 'r1', analysis: { kind: 'diagnosis', incomplete: true, rungs: {} } },
    { id: 'r2', analysis: { kind: 'diagnosis', rungs: { cited: { reasons: [{ key: 'A', verdict: 'yes' }, { key: 'B', verdict: 'unclear' }] }, retrieved: { reasons: [{ key: 'A', verdict: 'no' }] } } } },
  ]
  const e = (result_id, rung, situation_id = 's1', reason = 'B') => ({ situation_id, result_id, rung, reason, prompt_id: 'p', line: 'x' })
  const existing = [
    { key: 'k1', status: 'open', evidence: [e('r1', 'not_retrieved')] },
    { key: 'k2', status: 'open', evidence: [e('r2', 'cited')] },
    { key: 'k3', status: 'open', evidence: [e('r2', 'retrieved')] }, // settled: taken off when no longer made
    { key: 'k4', status: 'open', evidence: [e('r1', 'not_retrieved', 's2')] }, // another Scenario's
    { key: 'k5', status: 'done', evidence: [e('r1', 'not_retrieved')] },
    { key: 'k6', status: 'open', evidence: [{ situation_id: 's1', result_id: 'r1', line: 'old rule, no rung' }] },
    { key: 'k7', status: 'open', evidence: [e('r2', 'cited', 's1', 'A')] }, // its own reason A is settled; B being unclear does not keep it
  ]
  assert.deepEqual(keptKeys(existing, readings, 's1'), ['k1', 'k2'])
})

test('neutral sources (retrieved E) look at every page cited in the rung\'s answers, not the first six', () => {
  const others = Array.from({ length: 7 }, (_, i) => ({ url: `https://list${i}.example/best`, domain: `list${i}.example` }))
  const brandPage = { url: 'https://openvc.app/pricing', domain: 'openvc.app' }
  // Seven lists cited in every answer; the brand's own page in only one: it is not among the top six.
  const runs = fifteen((i) => ({ answer: NOT_NAMED, searches: [SERVICES_Q], found: [SERVICES], cited: i === 0 ? [...others, brandPage] : others }))
  const e = diagnoseSync(runs, { inventory: [SERVICES] }).rungs.retrieved.reasons.find((x) => x.key === 'E')
  assert.equal(e.verdict, 'no')
})

/* ---------- live fixes (F003, 2026-12-17) ---------- */

test('on the subject is the AI\'s (S): a long search the page answers is not "wrong page" because the words differ', () => {
  const LONG = 'fixed fee startup fundraising advisory services track record pre-seed seed founders investor introductions'
  const GUIDE = { url: 'https://heyrupert.com/articles/startup-fundraising-consultant/', domain: 'heyrupert.com', title: 'Hiring a Startup Fundraising Consultant' }
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: [LONG], found: [GUIDE, LIST], cited: [LIST] }))
  // Word overlap alone says the guide is off the subject; the AI says it is on it: C is "no".
  const on = diagnoseSync(runs, { inventory: [GUIDE], subject: { retrieved: [GUIDE.url] }, replies: { retrieved: reply([{ key: 'B', verdict: 'no', why: 'It is about hiring a fundraising consultant.' }]) } }).rungs.retrieved
  assert.equal(on.reasons.find((x) => x.key === 'C').verdict, 'no')
  // The AI did not say: C is unclear, never "yes" from word overlap.
  assert.equal(diagnoseSync(runs, { inventory: [GUIDE], subject: { retrieved: null } }).rungs.retrieved.reasons.find((x) => x.key === 'C').verdict, 'unclear')
  // The AI says no page is on the subject but does not call the retrieved page irrelevant (B): still not settled.
  const split = diagnoseSync(runs, { inventory: [GUIDE], subject: { retrieved: [] }, replies: { retrieved: reply([{ key: 'B', verdict: 'no', why: 'On the subject.' }]) } }).rungs.retrieved
  assert.equal(split.reasons.find((x) => x.key === 'C').verdict, 'unclear')
  // Both agree it is off the subject: C is "yes".
  const off = diagnoseSync(runs, { inventory: [GUIDE], subject: { retrieved: [] }, replies: { retrieved: reply([yes('B')]) } }).rungs.retrieved
  assert.equal(off.reasons.find((x) => x.key === 'C').verdict, 'yes')
  // Not retrieved A: the same; the candidates read are the best matches by shared words, any score.
  const nr = fifteen(() => ({ answer: NOT_NAMED, searches: [LONG], found: [LIST] }))
  const silent = diagnoseSync(nr, { inventory: [GUIDE, CASES], subject: { not_retrieved: null } }).rungs.not_retrieved
  assert.equal(silent.reasons.find((x) => x.key === 'A').verdict, 'unclear')
  assert.deepEqual(silent.facts.candidates.map((c) => c.url), [GUIDE.url])
  const named = diagnoseSync(nr, { inventory: [GUIDE, CASES], subject: { not_retrieved: [GUIDE.url] } }).rungs.not_retrieved
  assert.equal(named.reasons.find((x) => x.key === 'A').verdict, 'no')
})

test('one rung, one theme: two reasons that each create a page make one, a core page where the cited pages are providers\' own', () => {
  const WIN = { url: 'https://heyrupert.com/articles/startup-fundraising-consultant/', domain: 'heyrupert.com', title: 'Hiring a Startup Fundraising Consultant' }
  const providers = [{ url: 'https://openvc.app/pricing', domain: 'openvc.app' }, { url: 'https://www.foundersuite.com/pricing', domain: 'www.foundersuite.com' }]
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: [SERVICES_Q], found: [WIN], cited: providers }))
  // D: the answer is buried, the page is winning -> a new page; C: no page on the subject -> a core page.
  const d = diagnoseSync(runs, { inventory: [WIN], subject: { retrieved: [] }, replies: { retrieved: reply([yes('B'), yes('D', { items: [{ text: 'the fee in the first line' }] })]) } })
  const cs = recs(d, { inventory: [WIN], risk: { traffic: CONNECTED, winning: new Set(['heyrupert.com/articles/startup-fundraising-consultant']) } })
  const creates = cs.filter((c) => ['new_article', 'add_core_page'].includes(c.type))
  assert.equal(creates.length, 1)
  assert.deepEqual([creates[0].type, creates[0].key], ['add_core_page', themeKey('add_core_page', SERVICES_Q)])
  assert.deepEqual(creates[0].rules, ['retrieved.B', 'retrieved.C', 'retrieved.D'])
  assert.ok(creates[0].notes.some((n) => n.includes('What to put first')))
})

test('a page of the company already on the subject is added to before anything is created', () => {
  const WIN = { url: 'https://heyrupert.com/articles/startup-fundraising-consultant/', domain: 'heyrupert.com', title: 'Hiring a Startup Fundraising Consultant' }
  // The searches ask for case studies, as F003's do: the case studies page is a candidate the AI judges.
  const runs = fifteen(() => ({ answer: NOT_NAMED, searches: ['startup fundraising consultant fixed fee case studies successful raises'], found: [WIN, LIST], cited: [LIST] }))
  const winning = new Set(['heyrupert.com/articles/startup-fundraising-consultant'])
  // The retrieved page is winning; the AI says the case studies are on the subject too: D is added there, not to a new page.
  const d = diagnoseSync(runs, { inventory: [WIN, CASES], subject: { retrieved: [WIN.url, CASES.url] }, replies: { retrieved: reply([yes('D', { items: [{ text: 'results first' }] })]) } })
  const dd = recs(d, { inventory: [WIN, CASES], risk: { traffic: CONNECTED, winning } }).find((c) => c.rules[0] === 'retrieved.D')
  assert.deepEqual([dd.type, dd.key], ['change_core_page', pageKey('change_core_page', CASES.url)])
  assert.ok(dd.ruleText.includes('is on the same subject'))
  // B: the retrieved page is off the subject, the case studies are on it: add to them rather than create.
  const b = diagnoseSync(runs, { inventory: [WIN, CASES], subject: { retrieved: [CASES.url] }, replies: { retrieved: reply([yes('B')]) } })
  const bb = recs(b, { inventory: [WIN, CASES] }).find((c) => c.rules[0] === 'retrieved.B')
  assert.deepEqual([bb.type, bb.key], ['change_core_page', pageKey('change_core_page', CASES.url)])
  // The page on the subject is itself winning: a new page after all.
  const none = recs(d, { inventory: [WIN, CASES], risk: { traffic: CONNECTED, winning: new Set([...winning, 'heyrupert.com/case-studies']) } }).find((c) => c.rules[0] === 'retrieved.D')
  assert.equal(none.type, 'new_article')
})

test('the monitor carries the searches where you are named most, with their counts, and the report says them', async () => {
  const { actionsSection } = await import('../lib/fan-out/report.js')
  const top = fifteen((i) => ({ answer: 'Rupert is my top recommendation. OpenVC is another.', searches: [SERVICES_Q], cited: [ARTICLE], labels: i < 12 ? label('own', 'recommended', 'Rupert is my top recommendation') : {} }))
  const cands = prepareCandidates(recs(diagnoseSync(top)))
  const [m] = finalizeActions(cands, [], { company: 'Rupert' })
  assert.deepEqual(m.spec.wins[0].searches, [{ query: SERVICES_Q, kind: 'options', answers: 15, named: 15 }])
  const md = actionsSection([{ ...m, id: 'a1', status: 'open', evidence: m.evidence }], { id: SIT.id })
  assert.ok(md.includes(`Searches where you are named most: \`${SERVICES_Q}\` (named in 15 of 15)`), md)
  assert.ok(!md.includes('undefined'))
  // An entry saved before the counts were kept shows the search alone.
  const old = { ...m, id: 'a2', status: 'open', spec: { ...m.spec, wins: [{ ...m.spec.wins[0], searches: [{ query: SERVICES_Q }] }] } }
  const md2 = actionsSection([old], { id: SIT.id })
  assert.ok(md2.includes(`Searches where you are named most: \`${SERVICES_Q}\``) && !md2.includes('undefined'))
})
