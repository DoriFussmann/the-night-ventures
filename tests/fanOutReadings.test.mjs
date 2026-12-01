import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS } from '../lib/fan-out/core.js'
import {
  ownVoice,
  READING_VERSION,
  behindFacts,
  buildBehindPrompt,
  companySearches,
  dropLine,
  kindOfResult,
  leadSearchRecord,
  pagesToRead,
  parseBehind,
  promptResult,
  promptResults,
  quoteIn,
  readingCurrent,
  readingKind,
  rollup,
  searchDrops,
  searchViews,
  whyWeWin,
} from '../lib/fan-out/results.js'

const OWN = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
const RIVAL = { id: 'riv', name: 'RivalCo', name_patterns: [], domains: ['rivalco.com'], is_own: false }
const brands = [OWN, RIVAL]
const page = (url, title = '') => ({ url, domain: new URL(url).hostname, title })
const HOME = page('https://www.heyrupert.com/', 'Rupert')
const PRICING = page('https://www.heyrupert.com/pricing', 'Pricing')
const RIVAL_HOME = page('https://rivalco.com/', 'RivalCo')
const RIVAL_ABOUT = page('https://rivalco.com/about', 'About RivalCo')
let n = 0
const cap = (promptId, { answer = '', searches = ['q'], cited = [], found = [] } = {}) => ({ id: `x${(n += 1)}`, status: 'ok', prompt_id: promptId, prompt_form: 'medium', answer, brand_entities: [], fan_out: searches, cited, search_results: found, searched: searches.length > 0 })
const STYLE_ORDER = ['polished', 'everyday', 'rough']
const PP = (persona, style, i) => ({ id: `${persona}-${style}`, form: 'medium', persona, style, origin: 'ai', angle: '', angle_no: null, sort: i, prompt: `${persona} asks, ${style}` })
const personaPrompts = (keys) => keys.flatMap((k, pi) => STYLE_ORDER.map((s, si) => PP(k, s, pi * 3 + si)))

const RIVAL_LINE = 'RivalCo was founded by Joel Arberman and has a long track record with seed founders.'
const OWN_DOUBT = 'Rupert launched in 2026 and runs investor outreach from your inbox; independently verify its results.'
const OWN_PLAIN = 'Rupert researches investors and writes personalised outreach for founders raising a seed round.'
const WIN = 'Rupert is the investor outreach service for founders, with its fees stated on the pricing page.'

/**
 * The Run of the brief (F003, shortened): five personas where Rupert leads, and Quality, where it is named in 9 of
 * 15 answers and RivalCo in 10. In Quality, the search on track record ran in 4 answers and Rupert was named in 1
 * of them, against 8 of the 11 others.
 */
function f003() {
  const keys = ['new', 'knows', 'veteran', 'speed', 'cost', 'quality']
  const prompts = personaPrompts(keys)
  const runs = []
  for (const k of keys.slice(0, 5)) {
    for (let i = 0; i < 15; i += 1) runs.push(cap(`${k}-${STYLE_ORDER[i % 3]}`, { answer: WIN, searches: [i < 10 ? 'investor outreach service pricing' : 'seed fundraising outreach help'], cited: i < 5 ? [PRICING, HOME] : [PRICING] }))
  }
  const quality = (i) => {
    // Named with RivalCo: 0, 4, 5, 6. Named alone: 7–11. Not named (RivalCo only): 1, 2, 3, 12, 13, 14.
    const both = [0, 4, 5, 6].includes(i)
    const alone = i >= 7 && i <= 11
    const answer = both ? `${RIVAL_LINE}\n${OWN_DOUBT}` : alone ? OWN_PLAIN : RIVAL_LINE
    return cap(`quality-${STYLE_ORDER[i % 3]}`, { answer, searches: [i < 4 ? 'investor outreach track record case studies' : 'investor outreach agency pricing'], cited: both || !alone ? [RIVAL_HOME] : [HOME], found: [PRICING] })
  }
  for (let i = 0; i < 15; i += 1) runs.push(quality(i))
  return { prompts, runs, results: promptResults(prompts, runs, brands) }
}

test('a persona is never a close call: what was one is "named, behind" and gets the new reading; earlier prompts keep it', () => {
  const { results } = f003()
  const q = results.find((r) => r.persona === 'quality')
  assert.deepEqual([q.outcome, q.own.x, q.above[0].runs, q.lead, q.close, kindOfResult(q), readingKind(q)], ['behind', 9, 10, 1, false, 'gap', 'behind'])
  assert.deepEqual(results.map((r) => r.outcome), ['leads', 'leads', 'leads', 'leads', 'leads', 'behind'])
  assert.equal(rollup(results).close, 0)
  // The same counts on one prompt of an earlier format: still a close call, nothing read.
  const old = promptResult({ id: 'b1', form: 'bare' }, [...Array.from({ length: 4 }, () => cap('b1', { answer: 'Rupert and RivalCo.' })), ...Array.from({ length: 2 }, () => cap('b1', { answer: 'RivalCo.' })), ...Array.from({ length: 4 }, () => cap('b1', { answer: 'Someone else entirely, no brand here.' }))], brands)
  assert.deepEqual([old.close, kindOfResult(old), readingKind(old)], [true, 'close', ''])
})

test('which reading a result gets, and when a saved one is still current', () => {
  const p = (outcome, extra = {}) => ({ persona: 'cost', outcome, verdict: outcome === 'leads' ? 'first' : outcome === 'none' ? 'none' : 'behind', own: { x: 6 }, runs: 15, ...extra })
  assert.deepEqual(['leads', 'behind', 'not_retrieved', 'retrieved', 'cited', 'not_ours', 'none'].map((o) => readingKind(p(o))), ['works', 'behind', 'absent', 'absent', 'absent', '', ''])
  // Should have been named, with the company named most but in too few answers: the same reading.
  assert.equal(readingKind(p('not_retrieved', { verdict: 'first', own: { x: 2 } })), 'absent')
  // Earlier format, by kind of result.
  assert.deepEqual([{ verdict: 'first', own: { x: 5 }, runs: 10 }, { verdict: 'first', own: { x: 1 }, runs: 10 }, { verdict: 'behind' }, { verdict: 'behind', close: true }, { verdict: 'none' }].map(readingKind), ['works', '', 'gap', '', ''])
  // A persona's reading is current for the outcome it was made for, in this version.
  const row = (outcome, v = READING_VERSION, verdict = 'behind') => ({ verdict, v, analysis: { outcome, v } })
  assert.equal(READING_VERSION, 4)
  assert.equal(readingCurrent(row('behind'), p('behind')), true)
  assert.equal(readingCurrent(row('behind', 3), p('behind')), false) // read the earlier way
  assert.equal(readingCurrent({ verdict: 'behind', close: true, v: null, analysis: {} }, p('behind')), false) // a close call then: nothing was read
  assert.equal(readingCurrent(row('not_retrieved'), p('not_ours')), false) // the user answered "not ours" since
  assert.equal(readingCurrent(row('leads', 4, 'first'), p('leads')), true)
  assert.equal(readingCurrent({ verdict: 'behind', v: 3, analysis: { v: 3 } }, p('cited')), false) // a gap reading saved before outcomes: out of date since stage 2b
  // Nothing is read where no companies are named: a row saved then counts, with or without its outcome.
  assert.equal(readingCurrent({ verdict: 'none', analysis: {} }, p('none')), true)
  assert.equal(readingCurrent({ verdict: 'none', analysis: { outcome: 'none' } }, p('none')), true)
  // Earlier-format readings are untouched by the new version: version 3 still counts.
  assert.equal(readingCurrent({ verdict: 'behind', close: null, v: 3 }, { verdict: 'behind', close: false }), true)
  assert.equal(readingCurrent({ verdict: 'behind', close: null, v: 4 }, { verdict: 'behind', close: false }), true)
  assert.equal(readingCurrent({ verdict: 'behind', close: null, v: 2 }, { verdict: 'behind', close: false }), false)
})

test('why you win: pages cited, searches, quotes and reservations counted over the personas that lead, the reasons merged', () => {
  const { runs, results } = f003()
  const searches = leadSearchRecord(results, runs, brands)
  assert.equal(searches.n, 75) // the answers of the five personas that lead, not Quality's
  const lessons = [{ lesson: 'States the fee on the pricing page.', evidence: 'Pricing page.' }, { lesson: 'Names the service in the first line.', evidence: 'Home page.' }, { lesson: 'Says who it is for.', evidence: 'Home page.' }]
  const saved = results.filter((r) => r.outcome === 'leads').map((r, i) => ({ prompt_id: r.promptId, analysis: { outcome: 'leads', v: 4, lessons: i === 4 ? [{ lesson: 'States the fee on the pricing page.', evidence: 'Pricing.' }, { lesson: 'Lists its steps.', evidence: 'Home.' }] : lessons } }))
  // A reading of the persona that does not lead is not taken.
  saved.push({ prompt_id: results[5].promptId, analysis: { lessons: [{ lesson: 'Not from a win.' }] } })
  const w = whyWeWin(results, saved, { searches })
  assert.deepEqual([w.personas.length, w.answers, w.read], [5, 75, 5])
  assert.deepEqual(w.pages.map((p) => [p.url, p.answers, p.personas]), [[PRICING.url, 75, 5], [HOME.url, 25, 5]])
  assert.deepEqual(w.searches.map((t) => [t.query, t.named, t.answers]), [['investor outreach service pricing', 50, 50], ['seed fundraising outreach help', 25, 25]])
  assert.deepEqual(w.quotes, [WIN])
  assert.deepEqual(w.reservations, [])
  assert.deepEqual(w.reasons.map((l) => [l.lesson, l.personas]), [['States the fee on the pricing page.', 5], ['Names the service in the first line.', 4], ['Says who it is for.', 4], ['Lists its steps.', 1]])
  assert.ok(w.reasons[0].labels.includes('New to this') && !w.reasons.some((l) => l.lesson === 'Not from a win.'))
  // No reading yet: the counts are there, the reasons are not.
  assert.deepEqual([whyWeWin(results, []).reasons, whyWeWin(results, []).read, whyWeWin(results, []).searches], [[], 0, []])
  // No persona leads, or no own brand: no block.
  assert.equal(whyWeWin(results.filter((r) => r.outcome !== 'leads')), null)
  assert.equal(whyWeWin(promptResults(f003().prompts, runs, [RIVAL])), null)
})

test('where the company drops: the searches where it is named in a smaller share of the answers, as counts', () => {
  const { runs, results } = f003()
  const q = results.find((r) => r.persona === 'quality')
  const drops = searchDrops(q, runs, brands)
  assert.equal(drops.length, 1)
  assert.deepEqual([drops[0].id, drops[0].query, drops[0].here, drops[0].elsewhere], ['s1', 'investor outreach track record case studies', { named: 1, answers: 4 }, { named: 8, answers: 11 }])
  assert.equal(dropLine(drops[0]), 'named in 1 of 4 answers where this search ran; 8 of 11 elsewhere')
  // The search where it is named more often than elsewhere is not a drop; a search of one answer is not counted.
  const extra = [...runs, cap('quality-rough', { answer: RIVAL_LINE, searches: ['one off search on fees'] })]
  assert.ok(!searchDrops(q, extra, brands).some((d) => /agency pricing|one off/.test(d.query)))
  // At most four, the widest difference first.
  const many = Array.from({ length: 6 }, (_, k) => Array.from({ length: 4 }, (__, i) => cap('p', { answer: i < k % 3 ? 'Rupert.' : 'RivalCo.', searches: [['alpha fees', 'bravo terms', 'charlie reviews', 'delta founders', 'echo timing', 'foxtrot contracts'][k]] }))).flat()
  const filler = Array.from({ length: 10 }, () => cap('p', { answer: 'Rupert.', searches: [] }))
  const d = searchDrops({ promptId: 'p' }, [...many, ...filler], brands)
  assert.equal(d.length, 4)
  assert.deepEqual(d.map((x) => x.id), ['s1', 's2', 's3', 's4'])
  assert.ok(d.every((x, i) => i === 0 || x.here.named >= d[i - 1].here.named))
  assert.deepEqual(searchDrops(q, runs, [RIVAL]), [])
})

test('the reading of "named, behind" is built on the leaders, their words, the company\'s words and the drops', () => {
  const { runs, results } = f003()
  const q = results.find((r) => r.persona === 'quality')
  const facts = behindFacts(q, runs, brands)
  assert.deepEqual(facts.leaders.map((l) => [l.name, l.runs, l.first]), [['RivalCo', 10, 10]])
  assert.deepEqual(facts.leaders[0].quotes, [RIVAL_LINE])
  // ChatGPT's words about Rupert, its reservation first: "launched in 2026", "independently verify".
  assert.deepEqual(facts.ownQuotes, [OWN_DOUBT, OWN_PLAIN])
  assert.equal(facts.drops[0].id, 's1')
  // At most two leaders.
  const three = behindFacts({ promptId: 'z', above: ['A', 'B', 'C'].map((x) => ({ name: `${x}Co`, key: x, runs: 9, first: 0 })) }, [], brands)
  assert.equal(three.leaders.length, 2)
  // Pages read: the leader's cited pages and the company's own cited pages, within the limit.
  const read = pagesToRead({ ...q, above: [{ ...q.above[0], pages: [{ ...RIVAL_HOME, runs: 10 }, { ...RIVAL_ABOUT, runs: 3 }] }] }, 6)
  assert.deepEqual(read.map((p) => [p.url, p.role]), [[RIVAL_HOME.url, 'rival'], [RIVAL_ABOUT.url, 'rival'], [HOME.url, 'own_works']])
  assert.equal(pagesToRead({ ...q, above: [{ ...q.above[0], pages: [{ ...RIVAL_HOME, runs: 10 }, { ...RIVAL_ABOUT, runs: 3 }] }] }, 2).map((p) => p.role).join(), 'rival,own_works')
  const req = buildBehindPrompt({ result: q, facts, how: [{ name: 'RivalCo', how: 'own_page', pages: [{ ...RIVAL_HOME, runs: 10 }] }], pagesRead: [{ ...RIVAL_HOME, ok: true, text: 'RivalCo helps founders.', role: 'rival', brand: 'RivalCo', runs: 10 }] })
  assert.ok(!/\{[a-z0-9_]+\}/.test(req), 'no unfilled field')
  assert.ok(req.includes('Rupert was named in 9 of the 15 answers') && req.includes('- RivalCo: named in 10 of 15 answers (first in 10). Its own page is cited: https://rivalco.com/.'))
  assert.ok(req.includes(`About RivalCo:\n- "${RIVAL_LINE}"`) && req.includes(`Rupert):\n- "${OWN_DOUBT}"\n- "${OWN_PLAIN}"`))
  assert.ok(req.includes('s1 · investor outreach track record case studies · Rupert named in 1 of 4 answers where this search ran; 8 of 11 elsewhere'))
  assert.ok(req.includes('Propose no action') && req.includes('An empty list is a good answer') && req.includes('three wordings of one question'))
  assert.equal(DEFAULT_SETTINGS.prompt_behind.includes('{drops}'), true)
})

test('the reply of "named, behind" keeps only what quotes the lines given, for a known leader and a known search', () => {
  const given = {
    leaders: [{ name: 'RivalCo' }],
    quotes: { leaders: { RivalCo: [RIVAL_LINE] }, own: [OWN_DOUBT, OWN_PLAIN] },
    drops: [{ id: 's1', query: 'investor outreach track record case studies' }],
  }
  const reply = JSON.stringify({
    missing: [
      { point: 'ChatGPT names a founder for RivalCo.', leader: 'rivalco', quote: '“founded by   Joel Arberman”', on_our_page: 'no' },
      { point: 'Invented.', leader: 'RivalCo', quote: 'has offices in ten countries', on_our_page: 'no' },
      { point: 'Wrong leader.', leader: 'OtherCo', quote: 'founded by Joel Arberman', on_our_page: 'yes' },
      { point: 'Rupert words given as a leader quote.', leader: 'RivalCo', quote: 'launched in 2026', on_our_page: 'yes' },
      { point: 'A track record.', leader: 'RivalCo', quote: 'has a long track record…', on_our_page: 'maybe' },
    ],
    about_us: [
      { point: 'New.', quote: 'launched in 2026', kind: 'reservation' },
      { point: 'Researches investors.', quote: 'Rupert researches investors', kind: 'strength' },
      { point: 'No kind.', quote: 'Rupert researches investors', kind: 'neutral' },
      { point: 'One word.', quote: 'Rupert', kind: 'strength' },
    ],
    drop: { search: 'S1', why: 'Where ChatGPT looks for a track record, it names RivalCo.' },
  })
  const out = parseBehind(`Here it is:\n${reply}`, given)
  assert.deepEqual(out.missing.map((m) => [m.leader, m.quote, m.onOurPage]), [['RivalCo', 'founded by Joel Arberman', 'no'], ['RivalCo', 'has a long track record…', 'unclear']])
  assert.deepEqual(out.aboutUs.map((a) => [a.kind, a.quote]), [['reservation', 'launched in 2026'], ['strength', 'Rupert researches investors']])
  assert.deepEqual(out.drop, { search: 's1', query: 'investor outreach track record case studies', why: 'Where ChatGPT looks for a track record, it names RivalCo.' })
  // No page of the company read: never "yes" or "no".
  assert.deepEqual(parseBehind(reply, { ...given, ownPageRead: false }).missing.map((m) => m.onOurPage), ['unclear', 'unclear'])
  // An unknown search, or none: no drop. An empty but valid reply is fine.
  assert.equal(parseBehind(JSON.stringify({ drop: { search: 's9', why: 'x' } }), given).drop, null)
  assert.deepEqual(parseBehind('{"missing": [], "about_us": [], "drop": null}', given), { missing: [], aboutUs: [], drop: null })
  assert.deepEqual(parseBehind('{}', {}), { missing: [], aboutUs: [], drop: null })
  // At most four of each.
  const lots = JSON.stringify({ missing: Array.from({ length: 6 }, (_, i) => ({ point: `p${i}`, leader: 'RivalCo', quote: 'Joel Arberman', on_our_page: 'no' })) })
  assert.equal(parseBehind(lots, given).missing.length, 4)
  assert.equal(quoteIn('“a long  track record”', [RIVAL_LINE]), true)
  assert.equal(quoteIn('track', [RIVAL_LINE]), false)
})

test('what ChatGPT searched across Scenarios: one record, each search with the Scenarios it ran in, in two fixed views', () => {
  const a = [...Array.from({ length: 4 }, () => cap('a1', { answer: 'Rupert.', searches: ['investor outreach agency pricing'], found: [PRICING] })), cap('a1', { answer: 'RivalCo.', searches: ['sec rules for fundraising outreach'] })]
  const b = [...Array.from({ length: 2 }, () => cap('b1', { answer: 'RivalCo.', searches: ['investor outreach agencies pricing'] })), ...Array.from({ length: 3 }, () => cap('b1', { answer: 'RivalCo.', searches: ['sec rules on fundraising outreach'] })), { ...cap('b1', { answer: 'RivalCo.', searches: ['investor outreach agency pricing'] }), status: 'failed' }]
  const rec = companySearches([{ code: 'F001', runs: a }, { code: 'F003', runs: b }], brands)
  assert.deepEqual([rec.n, rec.scenarios], [10, ['F001', 'F003']]) // a failed answer is not counted
  const pricing = rec.themes.find((t) => /pricing/.test(t.query))
  const sec = rec.themes.find((t) => /sec rules/.test(t.query))
  assert.deepEqual([pricing.answers, pricing.retrieved, pricing.named, pricing.scenarios], [6, 4, 4, ['F001', 'F003']])
  assert.deepEqual([sec.answers, sec.retrieved, sec.kind, sec.scenarios], [4, 0, 'topic', ['F001', 'F003']])
  const views = searchViews(rec)
  assert.deepEqual(views.back.map((t) => t.query), [pricing.query])
  assert.deepEqual(views.never.map((t) => t.query), [sec.query])
  // Fewer than 3 answers: not in "where they never do".
  assert.deepEqual(searchViews({ themes: [{ query: 'x', answers: 2, retrieved: 0 }] }).never, [])
  // The highest share first, then the most answers.
  assert.deepEqual(searchViews({ themes: [{ query: 'a', answers: 10, retrieved: 2 }, { query: 'b', answers: 2, retrieved: 2 }, { query: 'c', answers: 4, retrieved: 4 }] }).back.map((t) => t.query), ['c', 'b', 'a'])
})

test('a gap reading saved for a persona, before or with outcomes, is out of date: the persona gets the reading of its outcome', () => {
  const p = (outcome, verdict = 'behind') => ({ persona: 'cost', outcome, verdict, runs: 15, own: { x: 1 } })
  const old = { verdict: 'behind', close: false, v: 3, analysis: { v: 3, fits: [] } }
  assert.equal(readingCurrent(old, p('not_retrieved')), false)
  // Saved by stage 2a with its outcome: still a gap reading, so out of date too.
  assert.equal(readingCurrent({ verdict: 'behind', close: false, v: 4, analysis: { outcome: 'not_retrieved', v: 4, rivals: [], need: [] } }, p('not_retrieved')), false)
  assert.equal(readingCurrent({ ...old, close: true }, p('retrieved')), false)
  assert.equal(readingCurrent(old, p('behind')), false) // now named, behind: it gets the new reading
  assert.equal(readingCurrent(old, p('not_ours')), false)
})

test('reservations are doubts about the company, not every line with "not" or "rather than"', () => {
  const own = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
  const a = (answer) => ({ id: Math.random(), status: 'ok', answer, brands: [], brand_entities: [], cited: [], search_results: [], fan_out: [] })
  const v = ownVoice([
    a('My pick: Rupert would be my first call. It does the research and outreach rather than simply selling you software.'),
    a('Caution: Rupert launched in 2026, so I would verify closed-round references before signing.'),
    a('Rupert charges a flat fee rather than taking a cut of the raise.'),
    a('Rupert does not negotiate terms or close your round for you.'),
  ], [own], { reservations: 4, descriptions: 6 })
  assert.equal(v.reservations.length, 2)
  assert.ok(v.reservations.some((x) => /launched in 2026/.test(x)) && v.reservations.some((x) => /does not negotiate/.test(x)))
  assert.ok(v.descriptions.some((x) => /rather than simply selling/.test(x)) && v.descriptions.some((x) => /flat fee rather than/.test(x)))
})
