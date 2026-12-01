import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_SETTINGS } from '../lib/fan-out/core.js'
import { readSitemap, sitemapLocs } from '../lib/fan-out/pages.js'
import {
  ABSENT_MAX,
  APPEARS,
  ON_SUBJECT_MIN,
  READING_VERSION,
  absentChecks,
  absentFacts,
  absentPagesToRead,
  absentRoutes,
  routeLines,
  buildAbsentPrompt,
  companySearchLine,
  onSubject,
  onSubjectPages,
  ownInventory,
  pagesToRead,
  parseAbsent,
  promptResults,
  readingCurrent,
  readingKind,
  urlKey,
} from '../lib/fan-out/results.js'

const OWN = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
const OPENVC = { id: 'ovc', name: 'OpenVC', name_patterns: ['OpenVC'], domains: ['openvc.app'], is_own: false }
const brands = [OWN, OPENVC]
const page = (url, title = '') => ({ url, domain: new URL(url).hostname, title })
const ARTICLE = page('https://www.heyrupert.com/articles/best-investor-outreach-services', 'Best investor outreach services')
const PRICING = page('https://www.heyrupert.com/pricing', 'Pricing')
const OPENVC_HOME = page('https://openvc.app/', 'OpenVC')
const LIST = page('https://lists.example.com/fundraising-tools', 'Fundraising tools compared')
const STYLE_ORDER = ['polished', 'everyday', 'rough']
const prompts = STYLE_ORDER.map((s, i) => ({ id: `cost-${s}`, form: 'medium', persona: 'cost', style: s, origin: 'ai', angle: '', angle_no: null, sort: 12 + i, prompt: `I need investor outreach help, ${s}.` }))
let n = 0
const cap = (i, { answer, tags = [], searches = [], cited = [], found = [] }) => ({ id: `a${(n += 1)}`, status: 'ok', prompt_id: `cost-${STYLE_ORDER[i % 3]}`, prompt_form: 'medium', answer, brand_entities: tags.map((name) => ({ name })), fan_out: searches, cited, search_results: found, searched: searches.length > 0 })

const OVC_SEARCH = 'OpenVC investor database for founders official site'
const OPTIONS_SEARCH = 'best investor outreach services for seed founders'
const TOPIC_SEARCH = 'investor database for founders'
const CITED_LINE = 'OpenVC is a free investor database where founders can filter funds by stage and send their deck.'
/**
 * Rupert F002 in small: 15 answers, Rupert named in 1. In 8 of the 14 others its article is cited and ChatGPT names
 * OpenVC, Foundersuite and Waveup, which the article lists; in 4 its pages are retrieved, not a source; in 2 none is.
 */
function f002() {
  const runs = [cap(0, { answer: 'Rupert writes outreach for founders, and OpenVC is a database.', searches: [OPTIONS_SEARCH], cited: [ARTICLE] })]
  for (let i = 1; i <= 8; i += 1) runs.push(cap(i, { answer: `${CITED_LINE}\nFoundersuite is a fundraising CRM with an investor database and pipeline tracking.\nWaveup helps founders build their pitch deck and data room.`, tags: ['Foundersuite', 'Waveup'], searches: [OVC_SEARCH], cited: [ARTICLE, OPENVC_HOME], found: [ARTICLE] }))
  for (let i = 9; i <= 12; i += 1) runs.push(cap(i, { answer: `${CITED_LINE}\nFoundersuite is a fundraising CRM with an investor database and pipeline tracking.`, tags: ['Foundersuite'], searches: [OPTIONS_SEARCH], cited: [LIST, OPENVC_HOME], found: [{ ...ARTICLE, url: `${ARTICLE.url}?utm_source=chatgpt` }, PRICING] }))
  for (let i = 13; i <= 14; i += 1) runs.push(cap(i, { answer: 'Foundersuite is a fundraising CRM with an investor database and pipeline tracking.', tags: ['Foundersuite'], searches: [TOPIC_SEARCH], cited: [LIST] }))
  const results = promptResults(prompts, runs, brands)
  return { runs, results, r: results[0] }
}

test('the facts where the company should have been named: counted over the answers that do not name it', () => {
  const { r, runs } = f002()
  assert.deepEqual([r.outcome, r.own.x, r.missed, readingKind(r)], ['cited', 1, 14, 'absent'])
  const f = r.absent
  assert.equal(f.n, 14)
  assert.deepEqual(f.states, { notRetrieved: 2, retrieved: 4, cited: 8 })
  // Kinds: the OpenVC search names a company; "best … services" asks for options; the database search is a topic.
  assert.deepEqual(f.searchKinds.byKind, { company: 8, compare: 0, options: 4, topic: 2 })
  assert.deepEqual(f.searchKinds.themes[0].brands, [{ key: 'b:ovc', name: 'OpenVC', answers: 8 }])
  assert.deepEqual(f.searchKinds.themes.map((t) => [t.id, t.kind, t.answers, t.retrieved, t.cited]), [['s1', 'company', 8, 8, 8], ['s2', 'options', 4, 4, 0], ['s3', 'topic', 2, 0, 0]])
  assert.equal(companySearchLine(f), 'In 8 of these 14 answers ChatGPT searched for a company by name.')
  // Winners: the most answers first; OpenVC through its own page (the route of the others needs the page text).
  assert.deepEqual(f.winners.map((w) => [w.name, w.answers, w.route]), [['Foundersuite', 14, ''], ['OpenVC', 12, 'own_page'], ['Waveup', 8, '']])
  assert.deepEqual(f.winners[1].pages.map((p) => [p.url, p.runs]), [[OPENVC_HOME.url, 12]])
  assert.deepEqual(f.winners[0].otherPages.map((p) => p.url), [OPENVC_HOME.url, LIST.url])
  assert.deepEqual(f.winners[1].quotes, [CITED_LINE])
  // Of the answers that name each: its own page cited, a search that named it.
  assert.deepEqual(f.winners.map((w) => [w.name, w.ownAnswers, w.searched]), [['Foundersuite', 0, 0], ['OpenVC', 12, 8], ['Waveup', 0, 0]])
  // Lists: neither the company's nor a named brand's page.
  assert.deepEqual(f.lists.map((p) => [p.url, p.runs]), [[LIST.url, 6]])
  assert.deepEqual(f.ownCited.map((p) => [p.url, p.runs]), [[ARTICLE.url, 8]])
  assert.deepEqual(f.ownRetrieved.map((p) => [p.url, p.runs]).sort(), [[`${ARTICLE.url}?utm_source=chatgpt`, 4], [PRICING.url, 4]])
  assert.deepEqual([f.chosenOf, f.chosenInstead.map((p) => [p.url, p.runs]).sort()], [4, [[LIST.url, 4], [OPENVC_HOME.url, 4]]])
  assert.equal(f.home, 'https://heyrupert.com/')
  // Persona named often enough: no facts. No own brand: empty facts that still render.
  assert.equal(promptResults(prompts, runs.map((x) => ({ ...x, answer: `Rupert. ${x.answer}` })), brands)[0].absent, null)
  const none = absentFacts({ prompts }, runs, [OPENVC])
  assert.deepEqual([none.n, none.winners, none.lists, none.ownCited, none.searchKinds.themes, none.home, companySearchLine(none)], [0, [], [], [], [], '', ''])
  assert.ok(ABSENT_MAX.themes === 8 && ABSENT_MAX.winners === 3)
})

test('the pages read: the outcome\'s own page, the pages behind the winners, the pages used, and always the home page', () => {
  const { r } = f002()
  const read = pagesToRead(r, 6)
  assert.deepEqual(read.map((p) => [p.url, p.role]), [[ARTICLE.url, 'own_cited'], [OPENVC_HOME.url, 'third_party'], [LIST.url, 'list'], ['https://heyrupert.com/', 'own_home']])
  // Within the limit, the least-cited other page makes room for the home page; the outcome's own page stays.
  assert.deepEqual(absentPagesToRead(r.absent, 3, 'cited').map((p) => p.role), ['own_cited', 'third_party', 'own_home'])
  assert.deepEqual(absentPagesToRead(r.absent, 1, 'cited').map((p) => p.role), ['own_home'])
  assert.deepEqual(absentPagesToRead(r.absent, 0, 'cited'), [])
  // Retrieved: the company's page in the results, and the pages cited instead.
  const ret = absentPagesToRead(r.absent, 6, 'retrieved').map((p) => p.role)
  assert.deepEqual(ret, ['own_retrieved', 'third_party', 'list', 'own_home'])
  assert.deepEqual(absentPagesToRead({ ...r.absent, home: '' }, 6, 'not_retrieved').map((p) => p.role), ['third_party', 'list'])
})

const readPages = (articleText = 'Best investor outreach services: OpenVC, Foundersuite and Waveup compared. Published by Rupert.') => [
  { ...ARTICLE, role: 'own_cited', ok: true, text: articleText, runs: 8 },
  { ...OPENVC_HOME, role: 'third_party', brand: 'Foundersuite', ok: true, text: 'OpenVC is free. Many founders compare it with Foundersuite.', runs: 12 },
  { ...LIST, role: 'list', ok: true, text: 'Fundraising tools: OpenVC, Foundersuite, Rupert.', runs: 6 },
  { url: 'https://heyrupert.com/', domain: 'heyrupert.com', role: 'own_home', ok: true, text: 'Rupert researches investors and writes outreach.', runs: null },
]

test('how each winner came to be named, and what the app reads off the page text', () => {
  const { r } = f002()
  const winners = absentRoutes(r.absent.winners, brands, readPages())
  assert.deepEqual(winners.map((w) => [w.name, w.route, w.via.map((p) => p.url)]), [['Foundersuite', 'third_party', [OPENVC_HOME.url, LIST.url]], ['OpenVC', 'own_page', []], ['Waveup', 'memory', []]])
  // Every route, with its count. OpenVC: its own page, the list that names it, and a search that named it.
  assert.deepEqual(winners[1].routes.map((x) => [x.how, x.answers]), [['own_page', 12], ['third_party', 4], ['searched', 8]])
  assert.deepEqual(routeLines(winners[1]), [
    `Its own page cited in 12 of the 12 answers that name it: ${OPENVC_HOME.url} (cited in 12 of those 12).`,
    `On someone else's page that names it: ${LIST.url} (cited in 4 of those 12).`,
    'Searched by name in 8 of the 12 answers that name it.',
  ])
  assert.deepEqual(winners[2].routes, [{ how: 'memory', answers: 0 }])
  assert.deepEqual(routeLines(winners[2]), ['No page behind it: named from what ChatGPT already knew.'])
  // A page of others cited in its answers that was not read: "not checked", never "no page behind it".
  const unread = absentRoutes(r.absent.winners, brands, readPages().filter((p) => p.role !== 'list'))
  assert.deepEqual(unread[0].routes.map((x) => x.how), ['third_party', 'unchecked'])
  assert.ok(routeLines(unread[0])[1].startsWith(`A page of others was cited, not checked: ${LIST.url}`))
  // A winner saved before routes were counted shows its one route.
  assert.deepEqual(routeLines({ name: 'X', answers: 3, route: 'memory' }), ['No page behind it: named from what ChatGPT already knew.'])
  const c = absentChecks(readPages(), winners, brands, { appears: 'entry' })
  assert.deepEqual(c.pages.map((p) => [p.url, p.names, p.listsUs]), [[OPENVC_HOME.url, ['Foundersuite', 'OpenVC'], false], [LIST.url, ['Foundersuite', 'OpenVC'], true]])
  // The company's own cited page names all three brands named instead: it feeds the answer and names others.
  assert.deepEqual([c.cited.names, c.cited.of, c.cited.listsUs, c.cited.confirmed], [['Foundersuite', 'OpenVC', 'Waveup'], 3, true, null]) // its name on its own page confirms nothing
  // "entry", and the page does not name the company: not confirmed. Another estimate: nothing to confirm.
  assert.equal(absentChecks(readPages('Best tools: OpenVC, Foundersuite, Waveup.'), winners, brands, { appears: 'entry' }).cited.confirmed, false)
  assert.equal(absentChecks(readPages(), winners, brands, { appears: 'author_only' }).cited.confirmed, null)
  // An unread page is not checked.
  assert.equal(absentChecks([{ ...readPages()[0], ok: false, text: '' }], winners, brands).cited, null)
})

test('the company\'s own pages: every page of its site seen in its captures and its sitemap; the one that looks on the subject of a search', () => {
  const rows = [
    { search_results: [{ ...ARTICLE, url: `${ARTICLE.url}?utm_source=chatgpt` }, OPENVC_HOME], cited: [] },
    { search_results: [], cited: [{ ...ARTICLE, url: `${ARTICLE.url}/` }, PRICING, { domain: 'www.heyrupert.com' }] },
  ]
  const inv = ownInventory(rows, OWN, ['https://www.heyrupert.com/how-it-works', 'https://www.heyrupert.com/pricing', 'https://other.example.com/x'])
  assert.deepEqual(inv.map((p) => [p.url, p.from.join('+')]), [[ARTICLE.url, 'runs'], [PRICING.url, 'runs+sitemap'], ['https://www.heyrupert.com/', 'runs'], ['https://www.heyrupert.com/how-it-works', 'sitemap']])
  assert.equal(inv[0].title, 'Best investor outreach services')
  assert.deepEqual(ownInventory(rows, null), [])
  assert.equal(urlKey('https://www.x.com/a/?q=1#f'), urlKey('https://x.com/a'))
  // On the subject: the words of the search against the words of the address and title.
  const opt = { id: 's2', kind: 'options', query: OPTIONS_SEARCH }
  const hit = onSubject(opt, inv)
  assert.equal(hit.url, ARTICLE.url)
  assert.ok(hit.score >= ON_SUBJECT_MIN)
  assert.equal(onSubject({ ...opt, kind: 'company' }, inv), null) // a search that names a company is about that company
  assert.equal(onSubject({ id: 's3', kind: 'topic', query: TOPIC_SEARCH }, inv), null) // one word in common is not enough
  // Two words of four in common is below the line (the overlap at which two wordings of a search are one: 0.45).
  assert.equal(ON_SUBJECT_MIN, 0.45)
  assert.equal(onSubject({ kind: 'topic', query: 'sec rules investor outreach' }, inv), null)
  // The threshold: two words in common out of many is below it.
  const wide = [{ url: 'https://heyrupert.com/investor-outreach-pricing-plans-teams-agencies', title: '' }]
  const q = { kind: 'options', query: 'investor outreach automation founders startups europe' }
  assert.equal(onSubject(q, wide), null)
  assert.ok(onSubject(q, wide, { min: 0.2 }))
  // With the answers in which it was retrieved, for each search of kind options or topic.
  const { r } = f002()
  const subj = onSubjectPages(r.absent.searchKinds.themes, inv, r.absent.ownSeen)
  assert.deepEqual(subj.map((x) => [x.id, x.page?.url || null, x.page?.retrieved ?? null]), [['s2', ARTICLE.url, 12], ['s3', null, null]])
})

test('the sitemap: addresses read once, an index followed one level, a sitemap that cannot be read is not an error', async () => {
  assert.deepEqual(sitemapLocs('<urlset><url><loc>https://a.com/x?a=1&amp;b=2</loc></url><url><loc><![CDATA[ https://a.com/y ]]></loc></url><url><loc>/relative</loc></url></urlset>'), { index: false, locs: ['https://a.com/x?a=1&b=2', 'https://a.com/y'] })
  assert.equal(sitemapLocs('<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap></sitemapindex>').index, true)
  assert.deepEqual(sitemapLocs('<urlset><url><loc>https://a.com/cut'), { index: false, locs: [] })
  const files = {
    'https://a.com/sitemap.xml': '<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap><sitemap><loc>https://a.com/s2.xml</loc></sitemap><sitemap><loc>https://a.com/s3.xml</loc></sitemap><sitemap><loc>https://a.com/s4.xml</loc></sitemap></sitemapindex>',
    'https://a.com/s1.xml': '<urlset><url><loc>https://a.com/one</loc></url><url><loc>https://a.com/two</loc></url></urlset>',
    'https://a.com/s2.xml': '<sitemapindex><sitemap><loc>https://a.com/deeper.xml</loc></sitemap></sitemapindex>',
    'https://a.com/s3.xml': '<urlset><url><loc>https://a.com/three</loc></url></urlset>',
    'https://a.com/s4.xml': '<urlset><url><loc>https://a.com/four</loc></url></urlset>',
  }
  const asked = []
  const fetchText = async (url) => { asked.push(url); return files[url] ? { ok: true, body: files[url] } : { ok: false, error: 'the site answered 404' } }
  const got = await readSitemap('a.com', { fetchText })
  assert.deepEqual(got.urls, ['https://a.com/one', 'https://a.com/two', 'https://a.com/three'])
  assert.ok(!asked.includes('https://a.com/deeper.xml') && !asked.includes('https://a.com/s4.xml'))
  assert.equal((await readSitemap('a.com', { fetchText, max: 1 })).urls.length, 1)
  assert.deepEqual(await readSitemap('b.com', { fetchText }), { ok: false, urls: [], error: 'the site answered 404' })
  assert.deepEqual((await readSitemap('', { fetchText })).urls, [])
  assert.deepEqual((await readSitemap('a.com', { fetchText: async () => { throw new Error('x') } })).urls, [])
})

const given = (outcome) => {
  const { r } = f002()
  const winners = absentRoutes(r.absent.winners, brands, readPages())
  return {
    outcome,
    winners,
    quotes: Object.fromEntries(winners.map((w) => [w.name, w.quotes])),
    lists: r.absent.lists,
    ownPages: outcome === 'cited' ? r.absent.ownCited.map((p) => p.url) : outcome === 'retrieved' ? r.absent.ownRetrieved.map((p) => p.url) : [],
    pagesRead: readPages(),
  }
}

test('the reply where the company should have been named keeps only what was given', () => {
  const reply = JSON.stringify({
    fit: { verdict: 'NOT_OURS', why: 'The prompt asks for an investor database, which the pages of Rupert do not offer.' },
    winners: [
      { brand: 'openvc', why: 'ChatGPT says founders can filter funds by stage.', quote: '“filter funds by   stage”' },
      { brand: 'OpenVC', why: 'Twice.', quote: 'filter funds by stage' },
      { brand: 'Foundersuite', why: 'Invented.', quote: 'used by ten thousand founders' },
      { brand: 'Visible', why: 'Not a winner.', quote: 'investor database' },
      { brand: 'Waveup', why: '', quote: 'pitch deck and data room' },
    ],
    lists: [{ url: `${LIST.url}/`, what: 'a comparison of fundraising tools' }, { url: 'https://unknown.example.com/', what: 'a list' }],
    our_page: { url: ARTICLE.url, lacks: ['a price table'] },
    our_cited: { url: ARTICLE.url, appears: 'Entry', note: 'Rupert publishes the page and lists the others.' },
  })
  const out = parseAbsent(`Here:\n${reply}`, given('cited'))
  assert.deepEqual(out.fit, { verdict: 'not_ours', why: 'The prompt asks for an investor database, which the pages of Rupert do not offer.' })
  assert.equal(out.winners, undefined) // no sentence per brand: it only repeated ChatGPT's own lines
  assert.deepEqual(out.lists, [{ url: LIST.url, what: 'a comparison of fundraising tools' }])
  // our_page belongs to "retrieved" only; our_cited to "cited", for a page given and read.
  assert.equal(out.ourPage, null)
  assert.deepEqual(out.ourCited, { url: ARTICLE.url, appears: 'entry', note: 'Rupert publishes the page and lists the others.' })
  assert.equal(parseAbsent(reply, given('not_retrieved')).ourCited, null)
  assert.equal(parseAbsent(reply, { ...given('cited'), pagesRead: readPages().map((p) => ({ ...p, ok: false })) }).ourCited, null) // not read
  assert.equal(parseAbsent(JSON.stringify({ our_cited: { url: ARTICLE.url, appears: 'listed' } }), given('cited')).ourCited, null) // unknown "appears"
  // Retrieved: the page in the results, given and read; at most 4 things it lacks.
  const ret = given('retrieved')
  const pr = parseAbsent(JSON.stringify({ our_page: { url: PRICING.url, lacks: ['a', 'b', 'c', 'd', 'e', 'a'] } }), { ...ret, pagesRead: [...ret.pagesRead, { ...PRICING, ok: true, text: 'Pricing' }] })
  assert.deepEqual(pr.ourPage, { url: PRICING.url, lacks: ['a', 'b', 'c', 'd'] })
  assert.equal(parseAbsent(JSON.stringify({ our_page: { url: PRICING.url, lacks: [] } }), ret).ourPage, null) // not read
  assert.equal(parseAbsent(JSON.stringify({ our_page: { url: 'https://www.heyrupert.com/other', lacks: [] } }), ret).ourPage, null) // not given
  // An unknown verdict is "unsure"; an empty but valid reply is fine.
  assert.equal(parseAbsent('{"fit": {"verdict": "maybe"}}', given('cited')).fit.verdict, 'unsure')
  assert.deepEqual(parseAbsent('{}', {}), { fit: { verdict: 'unsure', why: '' }, lists: [], ourPage: null, ourCited: null })
  assert.deepEqual(parseAbsent('{"fit": null, "lists": [], "our_page": null, "our_cited": null}', given('retrieved')), { fit: { verdict: 'unsure', why: '' }, lists: [], ourPage: null, ourCited: null })
  assert.ok(!DEFAULT_SETTINGS.prompt_absent.includes('"winners"'))
  assert.ok(Object.keys(APPEARS).join() === 'entry,author_only,mentioned,not_named')
})

test('the request: one template for the three outcomes, each with the facts that apply', () => {
  const { r } = f002()
  const winners = absentRoutes(r.absent.winners, brands, readPages())
  const inv = ownInventory([{ search_results: [ARTICLE, PRICING], cited: [] }], OWN)
  const facts = { ...r.absent, winners, onSubject: onSubjectPages(r.absent.searchKinds.themes, inv, r.absent.ownSeen) }
  const req = (outcome) => buildAbsentPrompt({ result: { ...r, outcome }, facts, notOffered: ['We do not run an investor database.'], known: inv.length, pagesRead: readPages() })
  for (const o of ['not_retrieved', 'retrieved', 'cited']) assert.ok(!/\{[a-z][a-z0-9_]*\}/.test(req(o)), `no unfilled field (${o})`)
  const cited = req('cited')
  assert.ok(cited.includes('Rupert was named in only 1 of the 15') && cited.includes('the 14 answers that do NOT name Rupert'))
  assert.ok(cited.includes('THE OUTCOME (decided by the app): "cited"'))
  assert.ok(cited.includes(`s1 · names a company · ${OVC_SEARCH} · in 8 · retrieved 8 · cited 8`))
  assert.ok(cited.includes('- OpenVC: named in 12 of these 14 answers (first in 12). Its own page cited in 12 of the 12 answers that name it: https://openvc.app/ (cited in 12 of those 12). On someone else\'s page that names it: https://lists.example.com/fundraising-tools (cited in 4 of those 12). Searched by name in 8 of the 12 answers that name it.'))
  assert.ok(cited.includes("- Foundersuite: named in 14 of these 14 answers (first in 2). On someone else's page that names it: https://openvc.app/ (cited in 12 of those 14), https://lists.example.com/fundraising-tools (cited in 6 of those 14)."))
  assert.ok(cited.includes('- Waveup: named in 8 of these 14 answers. No page behind it: named from what ChatGPT already knew.'))
  assert.ok(cited.includes(`About OpenVC:\n- "${CITED_LINE}"`))
  assert.ok(cited.includes(`THE PAGES OF Rupert CITED AS A SOURCE in these answers, while Rupert was not named (in how many of these answers):\n- ${ARTICLE.url} (8)`))
  assert.ok(cited.includes('- "We do not run an investor database."'))
  assert.ok(cited.includes(`s2 · ${OPTIONS_SEARCH} · ${ARTICLE.url} ("Best investor outreach services") · in the search results of 12 of these answers`))
  assert.ok(cited.includes("the company's home page (read so you know what the company offers"))
  assert.ok(!cited.includes('THE PAGES CITED INSTEAD'))
  const ret = req('retrieved')
  assert.ok(ret.includes('"retrieved"') && ret.includes('THE PAGES CITED INSTEAD, in the 4 answers where a page of Rupert was in the search results and not a source') && !ret.includes('CITED AS A SOURCE in these answers, while'))
  assert.ok(req('not_retrieved').includes('In 2 of these 14 answers no page of Rupert was in the search results.'))
  // Rules of the template.
  const t = DEFAULT_SETTINGS.prompt_absent
  assert.ok(t.includes('Propose no action') && t.includes('An empty list or null is a good answer') && t.includes('ONLY when THE OUTCOME is "retrieved"') && t.includes('ONLY when THE OUTCOME is "cited"'))
  assert.ok(!/\b(considered|passed over|ignored)\b/i.test(t))
  // No facts at all still builds.
  assert.ok(!/\{[a-z][a-z0-9_]*\}/.test(buildAbsentPrompt({ result: { ...r, outcome: 'not_retrieved' }, facts: absentFacts({ prompts }, [], brands) })))
})

test('a saved reading for "should have been named" is current only when it is of that kind, for that outcome, in this version', () => {
  const p = (outcome) => ({ persona: 'cost', outcome, verdict: 'behind', runs: 15, own: { x: 1 } })
  const row = (outcome, extra = {}) => ({ verdict: 'behind', v: READING_VERSION, analysis: { outcome, kind: 'absent', v: READING_VERSION, ...extra } })
  for (const o of ['not_retrieved', 'retrieved', 'cited']) assert.equal(readingCurrent(row(o), p(o)), true, o)
  assert.equal(readingCurrent(row('cited'), p('retrieved')), false) // the outcome changed
  assert.equal(readingCurrent({ ...row('cited'), v: 3, analysis: { ...row('cited').analysis, v: 3 } }, p('cited')), false)
  assert.equal(readingCurrent(row('cited'), p('not_ours')), false) // the user answered "not ours" since
  // An old gap reading, with its outcome or without: out of date, and it renders as no reading.
  assert.equal(readingCurrent({ verdict: 'behind', v: 4, analysis: { outcome: 'cited', v: 4, rivals: [{ name: 'OpenVC', why: '' }], need: ['x'] } }, p('cited')), false)
  assert.equal(readingCurrent({ verdict: 'behind', v: 3, analysis: { v: 3, rivals: [] } }, p('retrieved')), false)
  // Earlier-format results keep the gap reading.
  assert.equal(readingKind({ verdict: 'behind', close: false }), 'gap')
  assert.equal(readingCurrent({ verdict: 'behind', close: false, v: 3 }, { verdict: 'behind', close: false }), true)
})

test('"named, behind": a point must be about what the brand is, offers or has proven, not how ChatGPT ranks it', () => {
  const t = DEFAULT_SETTINGS.prompt_behind
  assert.ok(t.includes('A point must be about what the brand IS, OFFERS or HAS PROVEN; that ChatGPT ranks, recommends, shortlists or lists the brand is not a point.'))
})

test('the page and the report say no action, no kind of action and no list of what to have for a persona', () => {
  const ui = readFileSync(new URL('../src/pages/tools/fanOut/Results.jsx', import.meta.url), 'utf8')
  const absent = ui.slice(ui.indexOf('function Absent('), ui.indexOf('export function WhyYouWin'))
  assert.ok(absent.length > 1000 && !/Kind of action|What you need to have|Actions/.test(absent))
  assert.ok(!/\b(funnel|gate|ruling|verdict)\b/i.test(absent))
  assert.ok(ui.includes("The engine&apos;s suggestion (AI estimate): this may not be something {who} offers.") && ui.includes('Use this as my reason'))
})

test('review fixes: a sitemap is followed only on its own site; only web addresses enter the list of pages', async () => {
  const { readSitemap } = await import('../lib/fan-out/pages.js')
  const asked = []
  const fetchText = async (url) => {
    asked.push(url)
    if (url === 'https://heyrupert.com/sitemap.xml') return { ok: true, body: '<sitemapindex><sitemap><loc>https://evil.example/huge.xml</loc></sitemap><sitemap><loc>http://heyrupert.com/a.xml</loc></sitemap><sitemap><loc>https://www.heyrupert.com/pages.xml</loc></sitemap></sitemapindex>' }
    if (url === 'https://www.heyrupert.com/pages.xml') return { ok: true, body: '<urlset><url><loc>https://www.heyrupert.com/pricing/</loc></url></urlset>' }
    return { ok: false, error: 'refused' }
  }
  const got = await readSitemap('heyrupert.com', { fetchText })
  assert.deepEqual(asked, ['https://heyrupert.com/sitemap.xml', 'https://www.heyrupert.com/pages.xml'])
  assert.deepEqual([got.ok, got.urls], [true, ['https://www.heyrupert.com/pricing/']])
  const none = await readSitemap('heyrupert.com', { fetchText: async () => ({ ok: true, body: '<sitemapindex><sitemap><loc>https://heyrupert.com/x.xml.gz</loc></sitemap></sitemapindex>' }) })
  assert.equal(none.ok, false)
  const own = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
  const inv = ownInventory([{ search_results: [{ url: 'javascript://heyrupert.com/%0aalert(1)//investor-outreach', title: 'x' }, { url: 'https://www.heyrupert.com/pricing/?utm=1', title: 'Pricing' }], cited: [] }], own)
  assert.deepEqual(inv.map((p) => p.url), ['https://www.heyrupert.com/pricing/'])
})
