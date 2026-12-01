import test from 'node:test'
import assert from 'node:assert/strict'
import { NAMED_MIN, OUTCOMES, OUTCOME_KEYS, SEARCH_KINDS, SEARCH_KIND_KEYS, SEARCH_NOTE, applyGates, asksIfOurs, gateOf, outcomeLine, outcomeOf, outcomeRollupLine, promptResults, rollup, searchBrands, searchKind, searchRecord, searchThemes, splitLine, withOutcomes } from '../lib/fan-out/results.js'

const OWN = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
const RIVAL = { id: 'riv', name: 'RivalCo', name_patterns: [], domains: ['rivalco.com'], is_own: false }
const brands = [OWN, RIVAL]
const page = (url) => ({ url, domain: new URL(url).hostname, title: '' })
const HOME = page('https://www.heyrupert.com/')
const ARTICLE = page('https://www.heyrupert.com/articles/advisory/')
const RIVAL_HOME = page('https://rivalco.com/')
let n = 0
const cap = (promptId, { answer = '', tags = [], searches = ['q'], cited = [], found = [], status = 'ok' } = {}) => ({ id: `o${(n += 1)}`, status, prompt_id: promptId, answer, brand_entities: tags.map((name) => ({ name })), fan_out: searches, cited, search_results: found, searched: searches.length > 0 || cited.length > 0 })
const times = (k, f) => Array.from({ length: k }, f)

/** A result as `promptResult` returns it, with only what the outcome reads. */
const R = ({ x = 0, runs = 15, rival = 0, aside = 0, verdict = 'behind', states = { notRetrieved: 0, retrieved: 0, cited: 0 }, own = true } = {}) => ({
  own: own ? { name: 'Rupert', x } : null,
  runs,
  verdict,
  namesAny: runs,
  ranking: [{ name: 'Rupert', own: true, ignored: false, runs: x }, { name: 'RivalCo', own: false, ignored: false, runs: rival }, { name: 'DirectoryCo', own: false, ignored: true, runs: aside }].sort((a, b) => b.runs - a.runs),
  states,
  missed: runs - x,
  funnel: { noSearch: 0 },
})

test('NAMED_MIN is a third of the answers, rounded up', () => {
  assert.deepEqual([15, 14, 10, 3].map(NAMED_MIN), [5, 5, 4, 1])
})

test('the seven outcomes, with their ties', () => {
  // 1. No companies named: the verdict rule, whatever the counts.
  assert.equal(outcomeOf(R({ x: 9, verdict: 'none' })), 'none')
  // 2. Leads: named in at least 5 of 15, nobody named in more. A tie leads; a brand set aside does not count.
  assert.equal(outcomeOf(R({ x: 5, rival: 4 })), 'leads')
  assert.equal(outcomeOf(R({ x: 5, rival: 5 })), 'leads')
  assert.equal(outcomeOf(R({ x: 6, rival: 2, aside: 14 })), 'leads')
  // 3. Behind: named in at least 5, another named in more, a close call included.
  assert.equal(outcomeOf(R({ x: 5, rival: 6 })), 'behind')
  assert.equal(outcomeOf(R({ x: 9, rival: 10 })), 'behind')
  // 4. Not ours: named in fewer than 5, and the user confirmed it. An "ours" answer changes nothing.
  const split = { notRetrieved: 11, retrieved: 2, cited: 1 }
  assert.equal(outcomeOf(R({ x: 4, rival: 12, states: split }), { verdict: 'not_ours', reason: 'We do not work on a success fee.' }), 'not_ours')
  assert.equal(outcomeOf(R({ x: 4, rival: 12, states: split }), { verdict: 'ours' }), 'not_retrieved')
  // A gate does not apply where the company is named.
  assert.equal(outcomeOf(R({ x: 5, rival: 4 }), { verdict: 'not_ours' }), 'leads')
  // 5–7. Should have been named: the furthest step its pages reached in at least 5 of 15 answers.
  assert.equal(outcomeOf(R({ x: 1, rival: 12, states: split })), 'not_retrieved')
  assert.equal(outcomeOf(R({ x: 1, rival: 12, states: { notRetrieved: 3, retrieved: 9, cited: 2 } })), 'retrieved')
  assert.equal(outcomeOf(R({ x: 1, rival: 12, states: { notRetrieved: 2, retrieved: 3, cited: 9 } })), 'cited')
  // The furthest step counts, not the most common one: in the results of 9 answers is "retrieved", though 6 never saw it.
  assert.equal(outcomeOf(R({ x: 0, rival: 12, states: { notRetrieved: 6, retrieved: 4, cited: 5 } })), 'cited')
  assert.equal(outcomeOf(R({ x: 0, rival: 12, states: { notRetrieved: 8, retrieved: 5, cited: 2 } })), 'retrieved')
  assert.equal(outcomeOf(R({ x: 0, rival: 12, states: { notRetrieved: 10, retrieved: 1, cited: 4 } })), 'retrieved')
  assert.equal(outcomeOf(R({ x: 0, rival: 12, states: { notRetrieved: 11, retrieved: 2, cited: 2 } })), 'not_retrieved')
  // 4 of 14 is under the line (5).
  assert.equal(outcomeOf(R({ x: 4, runs: 14, rival: 2, states: { notRetrieved: 10, retrieved: 0, cited: 0 } })), 'not_retrieved')
  // No own brand: no outcome.
  assert.equal(outcomeOf(R({ own: false, rival: 9 })), '')
  assert.deepEqual(OUTCOME_KEYS, ['none', 'leads', 'behind', 'not_ours', 'not_retrieved', 'retrieved', 'cited'])
  assert.ok(OUTCOME_KEYS.every((k) => OUTCOMES[k]))
})

test('the outcome in words, with the split of the answers that do not name the company', () => {
  const r = { ...R({ x: 1, rival: 12, states: { notRetrieved: 9, retrieved: 3, cited: 2 } }), outcome: 'not_retrieved' }
  assert.equal(splitLine(r), 'In the 14 answers that do not name you: page not retrieved 9 · retrieved, not a source 3 · cited, not named 2')
  assert.equal(outcomeLine(r), 'Should have been named · page not retrieved: Rupert is named in 1 of 15 answers. In the 14 answers that do not name you: page not retrieved 9 · retrieved, not a source 3 · cited, not named 2')
  assert.equal(splitLine({ ...r, funnel: { noSearch: 2 } }), 'In the 14 answers that do not name you: page not retrieved 9 (no web search in 2) · retrieved, not a source 3 · cited, not named 2')
  assert.equal(outcomeLine({ ...R({ x: 6, rival: 9 }), outcome: 'behind' }), 'Named, behind: Rupert is named in 6 of 15 answers; RivalCo is named in 9.')
  assert.equal(outcomeLine({ ...R({ x: 2, rival: 9 }), outcome: 'not_ours' }), 'Not ours: Rupert is named in 2 of 15 answers. You confirmed this is not something Rupert offers.')
  assert.equal(outcomeLine({ ...R({ own: false }), outcome: '' }), '')
})

const STYLE_ORDER = ['polished', 'everyday', 'rough']
const PP = (persona, style, i) => ({ id: `${persona}-${style}`, form: 'medium', persona, style, origin: 'ai', angle: '', angle_no: null, sort: i, prompt: `${persona} asks, ${style}` })
const personaPrompts = (keys) => keys.flatMap((k, pi) => STYLE_ORDER.map((s, si) => PP(k, s, pi * 3 + si)))

test('the user\'s answer to "should the company have been named?" changes the outcome without running anything again', () => {
  const prompts = personaPrompts(['new', 'cost', 'quality'])
  const runs = prompts.flatMap((p) => times(5, () => cap(p.id, {
    answer: p.persona === 'quality' ? 'Rupert, then RivalCo.' : 'RivalCo.',
    cited: p.persona === 'cost' ? [ARTICLE, RIVAL_HOME] : [RIVAL_HOME],
    found: p.persona === 'new' && p.style === 'polished' ? [HOME] : [],
  })))
  const rs = promptResults(prompts, runs, brands)
  assert.deepEqual(rs.map((r) => [r.persona, r.outcome, r.gate]), [['new', 'retrieved', null], ['cost', 'cited', null], ['quality', 'leads', null]])
  assert.deepEqual(rs[0].states, { notRetrieved: 10, retrieved: 5, cited: 0 })
  assert.deepEqual(rs.map(asksIfOurs), [true, true, false])
  const gates = [{ persona: 'cost', verdict: 'not_ours', reason: 'We do not work on a success fee.', decided_at: '2026-11-30T10:00:00Z' }]
  assert.equal(gateOf(gates, 'cost').reason, 'We do not work on a success fee.')
  assert.equal(gateOf(gates, undefined), null)
  // Given with the results, or applied afterwards: the same.
  const gated = promptResults(prompts, runs, brands, { gates })
  assert.deepEqual(gated.map((r) => r.outcome), ['retrieved', 'not_ours', 'leads'])
  assert.deepEqual(gated[1].gate, { verdict: 'not_ours', reason: 'We do not work on a success fee.', decided_at: '2026-11-30T10:00:00Z' })
  assert.deepEqual(withOutcomes(rs, gates).map((r) => r.outcome), gated.map((r) => r.outcome))
  const run = { id: 'run1', prompts: rs, rollup: rollup(rs) }
  assert.deepEqual(run.rollup.outcomes, { none: 0, leads: 1, behind: 0, not_ours: 0, not_retrieved: 0, retrieved: 1, cited: 1 })
  const after = applyGates(run, gates)
  assert.deepEqual(after.rollup.outcomes, { none: 0, leads: 1, behind: 0, not_ours: 1, not_retrieved: 0, retrieved: 1, cited: 0 })
  assert.equal(after.rollup.behind, run.rollup.behind) // the earlier keys are kept and unchanged
  assert.equal(outcomeRollupLine(run.rollup), 'You lead 1 · Should have been named 2 (retrieved, not a source 1; cited, not named 1)')
  assert.equal(outcomeRollupLine(after.rollup), 'You lead 1 · Should have been named 1 (retrieved, not a source 1) · Not ours 1')
  // Undone: back to "should have been named".
  assert.equal(applyGates(after, []).prompts[1].outcome, 'cited')
  // No own brand: no outcome, nothing counted.
  const bare = promptResults(prompts, runs, [RIVAL])
  assert.ok(bare.every((r) => r.outcome === '') && Object.values(rollup(bare).outcomes).every((v) => v === 0))
  assert.equal(outcomeRollupLine(rollup(bare)), '')
})

test('earlier-format prompts get an outcome too, and are never asked "should you have been named"', () => {
  const old = [{ id: 'b1', form: 'bare', angle_no: 1, angle: 'speed', sort: 0, prompt: 'b1' }]
  const rs = promptResults(old, times(10, () => cap('b1', { answer: 'RivalCo.' })), brands, { gates: [{ persona: 'new', verdict: 'not_ours', reason: 'x' }] })
  assert.deepEqual([rs[0].outcome, rs[0].gate, asksIfOurs(rs[0]), rs[0].searchRecord], ['not_retrieved', null, false, undefined])
})

test('a search is of one of three kinds, by fixed rules', () => {
  assert.equal(searchKind('Bench accounting pricing', ['Bench']), 'company')
  assert.equal(searchKind('openthing review 2026', ['OpenThing']), 'company') // any case
  assert.equal(searchKind('benchmark for saas metrics', ['Bench']), 'topic') // whole words only
  assert.equal(searchKind('best investor outreach services', ['Bench']), 'options')
  assert.equal(searchKind('top-rated fundraising firms', []), 'options')
  assert.equal(searchKind('carta vs pulley', []), 'options')
  assert.equal(searchKind('how founders find investors', []), 'topic')
  assert.equal(searchKind('topical guide to fundraising', []), 'topic') // "top" inside a word is not "top"
  assert.ok(['company', 'options', 'topic'].every((k) => SEARCH_KINDS[k].label && SEARCH_KINDS[k].meaning))
  assert.equal(SEARCH_KINDS.company.label, 'Names a company')
  assert.ok(SEARCH_NOTE.startsWith('Counted over the answers in which the search ran'))
})

test('the record of what ChatGPT searched: themes, kinds, and counts over the answers in which each ran', () => {
  const runs = [
    cap('p', { answer: 'RivalCo.', searches: ['RivalCo pricing 2026', 'best investor outreach services'], found: [ARTICLE] }),
    cap('p', { answer: 'Rupert and RivalCo.', searches: ['rivalco pricing'], cited: [HOME] }),
    cap('p', { answer: 'OpenThing.', tags: ['OpenThing'], searches: ['best investor outreach services 2026'] }),
    cap('p', { answer: 'Rupert.', searches: ['how founders find investors'], found: [HOME] }),
    cap('p', { answer: 'OpenThing.', tags: ['OpenThing'], searches: ['openthing review'] }),
    cap('p', { searches: ['ignored: a failed answer'], status: 'failed' }),
    cap('p', { answer: 'DirectoryCo.', tags: ['DirectoryCo'], searches: ['DirectoryCo listing fees'] }),
    cap('p', { answer: 'Rupert is new.', tags: ['Rupert'], searches: ['Rupert fundraising review'] }),
    cap('p', { answer: 'It depends.', searches: [] }),
  ]
  const rec = searchRecord(runs, brands, { ignored: ['DirectoryCo'] })
  assert.deepEqual([rec.n, rec.searched, rec.hasOwn], [8, 7, true])
  assert.deepEqual(rec.themes.map((t) => [t.query, t.wordings.length, t.answers, t.kind, t.retrieved, t.cited, t.named]), [
    ['best investor outreach services', 2, 2, 'options', 1, 0, 0],
    ['rivalco pricing', 2, 2, 'company', 2, 1, 1],
    ['DirectoryCo listing fees', 1, 1, 'topic', 0, 0, 0], // a brand set aside does not make a search name a company
    ['how founders find investors', 1, 1, 'topic', 1, 0, 1],
    ['openthing review', 1, 1, 'company', 0, 0, 0], // a brand ChatGPT tagged, not tracked
    ['Rupert fundraising review', 1, 1, 'topic', 0, 0, 1], // the company's own name does not count
  ])
  assert.deepEqual(rec.themes[1].wordings, ['rivalco pricing', 'RivalCo pricing 2026'])
  assert.deepEqual(rec.byKind, { company: { answers: 3, retrieved: 2 }, compare: { answers: 0, retrieved: 0 }, options: { answers: 2, retrieved: 1 }, topic: { answers: 3, retrieved: 1 } })
  // A search that names a company carries the brand it names, with the answers in which it ran; the others carry none.
  assert.deepEqual(rec.themes[1].brands, [{ key: 'b:riv', name: 'RivalCo', answers: 2 }])
  assert.deepEqual(rec.themes[4].brands.map((b) => [b.key, b.answers]), [['d:openthing', 1]])
  assert.deepEqual(rec.themes[0].brands, [])
  // A plain-word name ChatGPT only tagged counts as a company as written, not as an ordinary word in lower case.
  const plain = [cap('p', { answer: 'Signal.', tags: ['Signal', 'Seed'], searches: ['signal quality of investors'] }), cap('p', { answer: 'Signal.', tags: ['Signal'], searches: ['Signal investor database official'] }), cap('p', { answer: 'x', tags: ['Seed'], searches: ['seed round size 2026'] })]
  assert.deepEqual(searchRecord(plain, brands).themes.map((t) => [t.query, t.kind]).sort(), [['Signal investor database official', 'company'], ['seed round size 2026', 'topic'], ['signal quality of investors', 'topic']])
  // Not set aside, DirectoryCo is a company.
  assert.equal(searchRecord(runs, brands).themes.find((t) => t.query === 'DirectoryCo listing fees').kind, 'company')
  // The themes are the same groups as searchThemes.
  assert.deepEqual(searchThemes(runs.filter((r) => r.status === 'ok'), { max: 99 }).map((t) => [t.q, t.runs]).sort(), rec.themes.map((t) => [t.query, t.answers]).sort())
  // No own brand: the counts about the company are zero, and it says so.
  const bare = searchRecord(runs, [RIVAL])
  assert.equal(bare.hasOwn, false)
  assert.ok(bare.themes.every((t) => t.retrieved === 0 && t.cited === 0 && t.named === 0))
  // Fed answers of several Scenarios at once, it groups them all together.
  const more = searchRecord([...runs, cap('other', { answer: 'RivalCo.', searches: ['RivalCo pricing plans'] })], brands)
  assert.equal(more.themes.find((t) => t.kind === 'company' && /pricing/.test(t.query)).answers, 3)
  assert.deepEqual(searchRecord([], brands), { n: 0, searched: 0, hasOwn: true, themes: [], byKind: { company: { answers: 0, retrieved: 0 }, compare: { answers: 0, retrieved: 0 }, options: { answers: 0, retrieved: 0 }, topic: { answers: 0, retrieved: 0 } } })
})

test('each persona carries the record of its own searches', () => {
  const prompts = personaPrompts(['speed'])
  const runs = prompts.flatMap((p) => times(5, () => cap(p.id, { answer: 'RivalCo.', searches: ['fast investor outreach services'], found: [HOME] })))
  const [speed] = promptResults(prompts, [...runs, cap('elsewhere', { searches: ['not this persona'] })], brands)
  assert.deepEqual(speed.searchRecord.themes.map((t) => [t.query, t.answers, t.kind, t.retrieved]), [['fast investor outreach services', 15, 'options', 15]])
})

test('a search is counted only with searches of its own kind, and a search about rules asks about a topic', () => {
  const tracked = [...brands, { id: 'w', name: 'Waveup', name_patterns: ['Waveup'], domains: ['waveup.com'], is_own: false }]
  const runs = [
    cap('p', { answer: 'x', searches: ['Waveup fundraising services pricing fixed fee startup fundraising'] }),
    cap('p', { answer: 'x', searches: ['fundraising services pricing fixed fee startup fundraising advisory'] }),
    cap('p', { answer: 'x', searches: ['fundraising services pricing fixed fee startup fundraising firms'] }),
    cap('p', { answer: 'x', searches: ['SEC broker dealer transaction based compensation capital raising consultant fixed fee'] }),
    cap('p', { answer: 'x', searches: ['SEC broker dealer transaction based compensation fundraising finder success fee guidance'] }),
  ]
  const rec = searchRecord(runs, tracked)
  // "services" is a word that asks for options: with a brand named, the search compares named companies.
  assert.deepEqual(rec.themes.map((t) => [t.kind, t.answers]).sort(), [['compare', 1], ['options', 2], ['topic', 2]])
  assert.equal(rec.themes.find((t) => t.kind === 'compare').query, 'Waveup fundraising services pricing fixed fee startup fundraising')
  assert.deepEqual(rec.byKind, { company: { answers: 0, retrieved: 0 }, compare: { answers: 1, retrieved: 0 }, options: { answers: 2, retrieved: 0 }, topic: { answers: 2, retrieved: 0 } })
})

test('a search that names one company and asks for no options checks that company; one that asks for options with names in mind compares', () => {
  const tracked = [...brands, { id: 'ovc', name: 'OpenVC', name_patterns: ['OpenVC'], domains: ['openvc.app'], is_own: false }, { id: 'cb', name: 'Crunchbase', name_patterns: ['Crunchbase'], domains: ['crunchbase.com'], is_own: false }]
  const names = ['OpenVC', 'Crunchbase', 'Signal', 'NFX']
  assert.equal(searchKind('OpenVC pricing 2026', names), 'company')
  assert.equal(searchKind('best tools find startup investors compare OpenVC Crunchbase Signal NFX 2026', names), 'compare')
  assert.equal(searchKind('OpenVC Crunchbase investor data', names), 'compare') // two companies named, no option word
  assert.equal(searchKind('OpenVC alternatives', names), 'compare')
  assert.equal(searchKind('best investor databases 2026', names), 'options')
  assert.equal(searchKind('SEC rules for finders', names), 'topic')
  assert.deepEqual(searchBrands('best tools compare OpenVC crunchbase', names).map((b) => b.name), ['OpenVC', 'Crunchbase'])
  const runs = [
    cap('p', { answer: 'x', searches: ['OpenVC pricing 2026'] }),
    cap('p', { answer: 'x', searches: ['openvc pricing plans 2026'] }),
    cap('p', { answer: 'x', searches: ['best tools find startup investors compare OpenVC Crunchbase 2026'] }),
  ]
  const rec = searchRecord(runs, tracked)
  const company = rec.themes.find((t) => t.kind === 'company')
  const compare = rec.themes.find((t) => t.kind === 'compare')
  assert.deepEqual([company.answers, company.brands.map((b) => [b.key, b.answers])], [2, [['b:ovc', 2]]])
  assert.deepEqual(compare.brands.map((b) => b.name), ['Crunchbase', 'OpenVC'])
  assert.deepEqual([rec.byKind.company.answers, rec.byKind.compare.answers], [2, 1])
  assert.deepEqual(SEARCH_KIND_KEYS, ['company', 'compare', 'options', 'topic'])
  assert.equal(SEARCH_KINDS.compare.label, 'Compares named companies')
})
