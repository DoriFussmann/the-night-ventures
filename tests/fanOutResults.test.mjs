import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, entityNames } from '../lib/fan-out/core.js'
import { scoreRuns } from '../lib/fan-out/score.js'
import { htmlToText, privateAddress, readPageAny, readRendered, readableUrl, renderedText } from '../lib/fan-out/pages.js'
import { ACTION_TYPES, RULINGS, buildGapPrompt, byPersona, styleLine, unitTitle, buildWorksPrompt, describedAs, funnelLines, howNamed, kindOf, kindOfResult, lessonBank, namedAfter, ownVoice, readingCurrent, ownsDomain, pageKind, pagesToRead, parseGap, parseWorks, plainTakeaway, promptResult, promptResults, reachOf, rollup, searchThemes, takeawayFacts, takeawayOk } from '../lib/fan-out/results.js'

const OWN = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
const RIVAL = { id: 'riv', name: 'RivalCo', name_patterns: [], domains: ['rivalco.com'], is_own: false }
const brands = [OWN, RIVAL]
const page = (url, title = '') => ({ url, domain: new URL(url).hostname, title })
const HOME = page('https://www.heyrupert.com/', 'Rupert')
const ARTICLE = page('https://www.heyrupert.com/articles/advisory/', 'Advisory services')
const RIVAL_HOME = page('https://rivalco.com/', 'RivalCo')
const LIST = page('https://lists.example.com/best-outreach', 'Best outreach services')
const SEC = page('https://www.sec.gov/guide', 'SEC guide')
let n = 0
/** One answer: who it names (in its text and as ChatGPT's own tags), what it searched, cited and found. */
const cap = (promptId, { answer = '', tags = [], searches = ['q'], cited = [], found = [] } = {}) => ({ id: `r${(n += 1)}`, status: 'ok', prompt_id: promptId, prompt_form: 'bare', answer, brand_entities: tags.map((name) => ({ name })), fan_out: searches, cited, search_results: found, searched: searches.length > 0 || cited.length > 0 })
const times = (k, f) => Array.from({ length: k }, f)
const P = (id, extra = {}) => ({ id, form: 'bare', angle_no: 1, angle: 'speed', sort: 0, prompt: `prompt ${id}`, ...extra })

test('a prompt where ChatGPT names companies in fewer than 3 of 10 answers needs no action', () => {
  const runs = [...times(2, () => cap('p', { answer: 'Try RivalCo.' })), ...times(8, () => cap('p', { answer: 'It depends on your stage.' }))]
  const r = promptResult(P('p'), runs, brands)
  assert.equal(r.verdict, 'none')
  assert.deepEqual([r.runs, r.namesAny, r.recommends], [10, 2, false])
  assert.deepEqual(pagesToRead(r), [])
  // Three of ten is the line.
  runs[2].answer = 'Try RivalCo.'
  assert.equal(promptResult(P('p'), runs, brands).verdict, 'behind')
  // Answers of other prompts and failed captures are not counted.
  assert.equal(promptResult(P('p'), [...runs, cap('other', { answer: 'Rupert' }), { ...cap('p', { answer: 'Rupert' }), status: 'failed' }], brands).runs, 10)
})

test('where the company is named most, the result shows which of its pages were cited', () => {
  const runs = [
    ...times(6, () => cap('p', { answer: 'Rupert is a good fit. RivalCo too.', cited: [HOME, RIVAL_HOME] })),
    ...times(2, () => cap('p', { answer: 'Rupert.', cited: [HOME, ARTICLE] })),
    ...times(2, () => cap('p', { answer: 'RivalCo.', cited: [RIVAL_HOME] })),
  ]
  const r = promptResult(P('p'), runs, brands)
  assert.equal(r.verdict, 'first')
  assert.deepEqual([r.own.x, r.own.rank, r.own.first], [8, 1, 8])
  assert.deepEqual(r.ranking.map((x) => [x.name, x.runs, x.rank]), [['Rupert', 8, 1], ['RivalCo', 8, 1]])
  assert.deepEqual(r.above, []) // named in as many answers is not "named more"
  assert.deepEqual(r.ownCited.map((p) => [p.url, p.runs]), [[HOME.url, 8], [ARTICLE.url, 2]])
  assert.deepEqual(pagesToRead(r).map((p) => [p.url, p.role]), [[HOME.url, 'own_works'], [ARTICLE.url, 'own_works']])
})

test('where others are named more, the result shows who, through which pages, and how far the company\'s own pages got', () => {
  const runs = [
    ...times(4, () => cap('p', { answer: 'RivalCo and OpenThing.', tags: ['OpenThing'], searches: ['warm intro services', 'sec finder rules'], cited: [RIVAL_HOME, SEC], found: [ARTICLE, RIVAL_HOME] })),
    ...times(2, () => cap('p', { answer: 'RivalCo.', searches: ['warm intro services'], cited: [RIVAL_HOME], found: [RIVAL_HOME] })),
    ...times(1, () => cap('p', { answer: 'OpenThing is listed.', tags: ['OpenThing'], searches: [], cited: [] })),
    ...times(1, () => cap('p', { answer: 'RivalCo.', cited: [ARTICLE, RIVAL_HOME] })),
    ...times(2, () => cap('p', { answer: 'Rupert and RivalCo.', cited: [HOME, RIVAL_HOME] })),
  ]
  const r = promptResult(P('p'), runs, brands)
  assert.deepEqual([r.verdict, r.close, r.lead, kindOfResult(r)], ['behind', false, 7, 'gap'])
  assert.deepEqual([r.own.x, r.own.rank, r.missed], [2, 3, 8])
  assert.deepEqual(r.above.map((a) => [a.name, a.runs, a.tracked]), [['RivalCo', 9, true], ['OpenThing', 5, false]])
  // RivalCo's own page is cited in the answers that name it; OpenThing has none, only pages of others.
  assert.deepEqual(r.above[0].pages.map((p) => [p.url, p.runs, p.kind]), [[RIVAL_HOME.url, 9, 'home']])
  assert.deepEqual(r.above[1].pages, [])
  assert.ok(r.above[1].otherPages.some((p) => p.url === SEC.url) && !r.above[1].otherPages.some((p) => p.domain.includes('heyrupert')))
  // The funnel, over the 8 answers that do not name the company.
  assert.deepEqual(r.funnel, { noSearch: 1, notFound: 2, foundNotCited: 4, citedNotNamed: 1 })
  assert.deepEqual(r.ownUnused.map((p) => [p.url, p.runs]), [[ARTICLE.url, 4]])
  assert.deepEqual(r.ownForOthers.map((p) => [p.url, p.runs]), [[ARTICLE.url, 1]])
  assert.deepEqual(r.searchesMissed.slice(0, 2).map((s) => [s.q, s.runs]), [['warm intro services', 6], ['sec finder rules', 4]])
  assert.deepEqual(funnelLines(r), [
    'ChatGPT did not search the web: 1 of 8 (no page can win these)',
    'No page of the company was retrieved: 2 of 8',
    `A page of the company was retrieved, not a source: 4 of 8 (most often ${ARTICLE.url})`,
    `A page of the company was cited as a source, and the company still not named: 1 of 8 (${ARTICLE.url}): ChatGPT used it to name others`,
  ])
  // The brand above is named through its home page, so ChatGPT is choosing providers: the app rules a commercial page.
  assert.equal(r.ruling, 'commercial_page')
  // Pages to read: the first brand's own page, the pages cited where the second is named, and the company's unused page.
  const read = pagesToRead(r)
  assert.deepEqual(read.map((p) => [p.role, p.brand, p.url]), [['rival', 'RivalCo', RIVAL_HOME.url], ['third_party', 'OpenThing', SEC.url], ['own_unused', '', ARTICLE.url]])
  // How each came to be named: by its own page; by a page of someone else that names it; or with no page.
  const texts = (sec) => read.map((p) => ({ ...p, ok: true, text: p.url === SEC.url ? sec : 'text' }))
  assert.deepEqual(howNamed(r, brands, texts('A list: OpenThing, others')).map((h) => [h.name, h.how]), [['RivalCo', 'own_page'], ['OpenThing', 'third_party']])
  assert.deepEqual(howNamed(r, brands, texts('Rules on finders')).map((h) => [h.name, h.how]), [['RivalCo', 'own_page'], ['OpenThing', 'memory']])
})

test('a lead of fewer than 3 of 10 answers is a close call: nothing is read and nothing is ruled', () => {
  const mk = (own, rival, n = 10) => promptResult(P('p'), times(n, (_, i) => cap('p', { answer: `${i < own ? 'Rupert. ' : ''}${i < rival ? 'RivalCo.' : 'Someone.'}`, cited: [RIVAL_HOME] })), brands)
  assert.deepEqual([kindOfResult(mk(4, 6)), mk(4, 6).lead, mk(4, 6).ruling], ['close', 2, ''])
  assert.equal(kindOfResult(mk(4, 7)), 'gap')
  assert.equal(kindOfResult(mk(2, 3, 7)), 'close') // 3 of 7 against 2 of 7
  assert.equal(kindOfResult(mk(4, 6, 7)), 'close') // 6 of 7 against 4 of 7
  assert.equal(kindOfResult(mk(0, 7, 7)), 'gap')
  assert.equal(kindOfResult(mk(6, 6)), 'first')
  assert.deepEqual(pagesToRead(mk(4, 6)), [])
})

test('a brand the user set aside is shown where it is named but does not decide the result', () => {
  const runs = times(10, (_, i) => cap('p', { answer: `${i < 4 ? 'Rupert. ' : ''}DirectoryCo is a database.`, tags: ['DirectoryCo'] }))
  const counted = promptResult(P('p'), runs, brands)
  assert.deepEqual([counted.verdict, counted.above.map((a) => a.name)], ['behind', ['DirectoryCo']])
  const aside = promptResult(P('p'), runs, brands, { ignored: ['directoryco'] })
  assert.deepEqual([aside.verdict, aside.above, aside.own.rank], ['first', [], 1])
  assert.deepEqual(aside.ranking.map((x) => [x.name, x.runs, x.ignored, x.rank]), [['DirectoryCo', 10, true, null], ['Rupert', 4, false, 1]])
  // Only brands set aside are named: for this purpose ChatGPT names no companies.
  assert.equal(promptResult(P('p'), times(10, () => cap('p', { answer: 'DirectoryCo.', tags: ['DirectoryCo'] })), brands, { ignored: ['DirectoryCo'] }).verdict, 'none')
})

test('searches worded differently are counted together, a brand is described in ChatGPT\'s own words, and a page is home, product or content', () => {
  const runs = [
    cap('p', { searches: ['seed fundraising advisors placement agents broker dealer success fee SEC transaction based compensation', 'warm intro services for founders 2026'] }),
    cap('p', { searches: ['SEC broker dealer transaction based compensation placement agent startup fundraising success fee'] }),
    cap('p', { searches: ['startup investor warm intro services founders', 'warm intro services for founders 2026'] }),
    cap('p', { searches: ['best pizza in Naples'] }),
  ]
  const themes = searchThemes(runs)
  assert.deepEqual(themes.map((t) => [t.runs, t.variants]), [[2, 2], [2, 2], [1, 1]])
  assert.equal(themes.find((t) => /warm intro/.test(t.q)).q, 'warm intro services for founders 2026') // the wording used most
  assert.deepEqual(searchThemes([cap('p', { searches: [] })]), [])
  const answers = [
    { id: 'a', answer: '## Options\n| **OpenThing** | Free investor database with a warm intro finder | Best for self-serve |\n- Other: something else entirely here' },
    { id: 'b', answer: '1. [OpenThing](https://openthing.app) is the fastest way to find who can introduce you to a seed investor.\nOpenThing again, a second line of this answer that is long enough.' },
    { id: 'c', answer: 'OpenThing.' },
  ]
  assert.deepEqual(describedAs(answers, [/\bOpenThing\b/]), ['OpenThing | Free investor database with a warm intro finder | Best for self-serve', 'OpenThing is the fastest way to find who can introduce you to a seed investor.'])
  assert.deepEqual(['https://x.com/', 'https://x.com/warm-intro-finder', 'https://x.com/blog/fees', 'https://x.com/a/b/c', 'nonsense'].map(pageKind), ['home', 'product', 'content', 'product', 'content'])
  assert.deepEqual(entityNames({ brand_entities: [{ name: 'Fundex / Fidelman & Co' }, { name: 'gateways/' }, { name: '/' }, { name: 'fundex' }, { name: 'https://x.com' }] }), ['Fundex', 'Fidelman & Co', 'gateways'])
})

test('the app rules on the kind of action from the pages ChatGPT used', () => {
  const blog = page('https://rivalco.com/blog/how-to-raise')
  const mk = (rivalPage, found, cited = []) => promptResult(P('p'), times(10, () => cap('p', { answer: 'RivalCo.', cited: [rivalPage, ...cited], found })), brands)
  assert.equal(mk(RIVAL_HOME, [ARTICLE]).ruling, 'commercial_page') // named through its home page
  assert.equal(mk(blog, []).ruling, 'article') // named through an article, and nothing of ours was found
  assert.equal(mk(blog, [ARTICLE]).ruling, 'site') // named through an article, ours was retrieved, not a source
  assert.equal(mk(blog, [], [ARTICLE]).ruling, 'site') // ours was cited and we were still not named
  assert.ok(Object.keys(RULINGS).every((k) => RULINGS[k].length > 40))
})

test('a site belongs to a brand by its domains on file, or by its name when it has none', () => {
  assert.ok(ownsDomain(OWN, 'www.heyrupert.com') && ownsDomain(OWN, 'blog.heyrupert.com') && !ownsDomain(OWN, 'notheyrupert.com'))
  assert.ok(namedAfter('HubSpot CRM', 'hubspot.com') && namedAfter('Signal by NFX', 'signal.nfx.com') && namedAfter('Apollo.io', 'apollo.io'))
  assert.ok(!namedAfter('Bolt', 'lightning.com') && !namedAfter('AI', 'ai.com'))
})

test('the results of a Run are listed by angle when the prompts are pairs, each with its twin, and rolled up by kind of result', () => {
  const prompts = [P('b1'), P('c1', { form: 'context' }), P('b2', { angle_no: 2, sort: 1 }), P('c2', { form: 'context', angle_no: 2, sort: 1 }), P('b3', { angle_no: 3, sort: 2 }), P('unused', { form: 'context', angle_no: 3, sort: 2 })]
  const runs = [
    ...times(10, () => cap('b1', { answer: 'RivalCo.' })), ...times(10, () => cap('c1', { answer: 'Rupert.' })),
    ...times(10, () => cap('b2', { answer: 'Hard to say.' })), ...times(10, () => cap('c2', { answer: 'Rupert, then RivalCo.' })),
    ...times(10, (_, i) => cap('b3', { answer: i < 8 ? 'Rupert and RivalCo.' : 'RivalCo.' })),
  ]
  const rs = promptResults(prompts, runs, brands)
  assert.deepEqual(rs.map((r) => [r.label, kindOfResult(r)]), [['Bare ask 1', 'gap'], ['With context 1', 'first'], ['Bare ask 2', 'none'], ['With context 2', 'first'], ['Bare ask 3', 'close']])
  assert.deepEqual(rollup(rs), { prompts: 5, none: 1, first: 2, behind: 1, close: 1, outcomes: { none: 1, leads: 2, behind: 1, not_ours: 0, not_retrieved: 1, retrieved: 0, cited: 0 } })
  // The same question, asked the other way: the bare ask names the company in 0 of 10, the one with context in 10 of 10.
  assert.deepEqual(rs[0].pair, { label: 'With context 1', form: 'context', x: 10, n: 10 })
  assert.deepEqual(rs[1].pair, { label: 'Bare ask 1', form: 'bare', x: 0, n: 10 })
  assert.equal(rs[4].pair, null) // its twin was not asked
})

test('the request for a prompt the company wins carries the counts, the twin, the searches and the pages; a lesson already on file keeps its wording', () => {
  const prompts = [P('p'), P('c', { form: 'context' })]
  const runs = [...times(4, () => cap('p', { answer: 'Rupert runs investor outreach for founders, for a flat monthly fee.', searches: ['investor outreach service'], cited: [HOME] })), ...times(4, () => cap('c', { answer: 'Nobody.' }))]
  const r = promptResults(prompts, runs, brands)[0]
  const known = [{ id: 'w1', lesson: 'States the service in the first line.' }]
  const req = buildWorksPrompt({ result: r, person: 'A founder.', known, pagesRead: [{ ...HOME, runs: 4, role: 'own_works', ok: true, text: 'We run investor outreach for founders.' }] })
  assert.ok(!/\{[a-z0-9_]+\}/.test(req), 'no unfilled field')
  assert.ok(req.includes('named most: in 4 of the 4 answers') && req.includes('- investor outreach service · in 4 answers') && req.includes('We run investor outreach for founders.'))
  assert.ok(req.includes('THE SAME QUESTION WITH context (who they are and what happened): the company was named in 0 of 4 answers.'))
  assert.ok(req.includes('"Rupert runs investor outreach for founders, for a flat monthly fee."') && req.includes('w1 · States the service in the first line.'))
  assert.ok(/a page matching the prompt is not proof/.test(req))
  const out = parseWorks('{"fit":"The page says what the prompt asks for.","lessons":[{"lesson":"Opens with what it does","evidence":"Home page, first sentence","same_as":"W1"},{"lesson":"","evidence":"x"},{"lesson":"States the service in the first line.","evidence":"again"},{"lesson":"b","evidence":""},{"lesson":"c","evidence":""},{"lesson":"d","evidence":""}]}', { known })
  // The first lesson takes the wording on file; the same lesson said again is dropped; three at most.
  assert.deepEqual(out.lessons, [{ lesson: 'States the service in the first line.', evidence: 'Home page, first sentence' }, { lesson: 'b', evidence: '' }, { lesson: 'c', evidence: '' }])
  // With no page read there is nothing to draw a lesson from, whatever the AI wrote.
  assert.deepEqual(parseWorks('{"fit":"x","lessons":[{"lesson":"y","evidence":"z"}]}', { anyPageRead: false }), { fit: '', lessons: [] })
  // The company's lessons, each said once, with the number of prompts behind it.
  const bank = lessonBank([{ analysis: { lessons: [{ lesson: 'A', evidence: 'e1' }, { lesson: 'B', evidence: 'e2' }] }, stats: { label: 'Bare ask 1' }, fo_situations: { code: 'F001' } }, { analysis: { lessons: [{ lesson: 'a', evidence: 'e3' }] }, stats: { label: 'Bare ask 2' }, fo_situations: { code: 'F002' } }, { analysis: {} }])
  assert.deepEqual(bank.map((l) => [l.id, l.lesson, l.prompts, l.source]), [['w1', 'A', 2, 'F001 · Bare ask 1, F002 · Bare ask 2'], ['w2', 'B', 1, 'F001 · Bare ask 1']])
})

test('the reply for a prompt where others are named more is checked against the counts and the app\'s ruling', () => {
  const runs = [
    ...times(6, () => cap('p', { answer: 'RivalCo offers warm introductions to seed investors through its partner network.', searches: ['warm intro services', 'sec finder rules'], cited: [RIVAL_HOME], found: [ARTICLE] })),
    ...times(2, () => cap('p', { answer: 'Rupert and RivalCo.', cited: [HOME, RIVAL_HOME] })),
  ]
  const r = { ...promptResult(P('p'), runs, brands), label: 'Bare ask 1' }
  assert.equal(r.ruling, 'commercial_page')
  const how = [{ name: 'RivalCo', how: 'own_page', pages: r.above[0].pages }]
  const wins = [{ id: 'w1', lesson: 'States the service in the first line', evidence: 'Home page', prompts: 3, source: 'F002 · With context 1' }]
  const openActions = [
    { id: 'a1', actionId: 'uuid-1', type: 'commercial_page', title: 'A page for warm intros', page: '', evidence: [] },
    { id: 'a2', actionId: 'uuid-2', type: 'core_page', title: 'Sharpen another page', page: 'https://www.heyrupert.com/other/', evidence: [] },
  ]
  const req = buildGapPrompt({ result: r, person: 'A founder.', pagesRead: [{ ...RIVAL_HOME, runs: 8, role: 'rival', brand: 'RivalCo', ok: true, text: 'RivalCo makes warm intros.' }, { ...ARTICLE, runs: 6, role: 'own_unused', brand: '', ok: false, error: 'x' }], how, wins, openActions })
  assert.ok(!/\{[a-z0-9_]+\}/.test(req), 'no unfilled field')
  assert.ok(req.includes('Rupert was named in 2 of the 8') && req.includes('- RivalCo: named in 8 of 8 answers. Its own page is cited: https://rivalco.com/ (its home page).'))
  assert.ok(req.includes('  "RivalCo offers warm introductions to seed investors through its partner network."'))
  assert.ok(req.includes('q1 · 6 · sec finder rules') && req.includes('q2 · 6 · warm intro services') && req.includes('A page of the company was retrieved, not a source: 6 of 6'))
  assert.ok(req.includes(`THE APP'S RULING ON THE KIND OF ACTION: ${RULINGS.commercial_page}`))
  assert.ok(req.includes('w1 · States the service in the first line · 3') && req.includes('a1 · New commercial page · A page for warm intros') && req.includes("RivalCo's own page"))
  assert.ok(/AT MOST ONE lesson/.test(req) && /Never two changes to the same page/.test(req) && /may only claim what its own page above says it does/.test(req))
  const reply = JSON.stringify({
    rivals: [{ name: 'rivalco', why: 'Its home page offers warm intros in the first line.' }, { name: 'Invented', why: 'x' }],
    need: ['A page that offers warm intros', 'What RivalCo does well', 'Fees, stated plainly', 'Who it is for'],
    from_wins: [{ id: 'w1', search: 'q2', how: 'Open the new page with the service.' }, { id: 'w1', search: 'q1', how: 'a second one' }],
    actions: [
      { type: 'core_page', title: 'Sharpen the advisory article', what: 'Say it is a service.', why: 'x', page: ARTICLE.url, same_as: 'a2' },
      { type: 'faq', title: 'Add a fees question to the same page', what: 'Answer it.', why: 'x', page: ARTICLE.url },
      { type: 'article', title: 'Warm intro services, compared', what: 'Write it.', why: 'x', cover: ['What they do', 'What they cost', 'Who they suit'], searches: ['q2'] },
      { type: 'commercial_page', title: 'A page for warm intro services', what: 'Add a page that presents the company as a provider for this need.', why: 'Found and not used in 6 of 6.', same_as: 'a1' },
      { type: 'tweet', title: 'x', what: 'y' },
    ],
  })
  const out = parseGap(reply, { result: r, how, wins, openActions, brandNames: ['Rupert', 'RivalCo'] })
  assert.deepEqual(out.rivals, [{ name: 'RivalCo', why: 'Its home page offers warm intros in the first line.' }])
  assert.deepEqual(out.need, ['A page that offers warm intros', 'Fees, stated plainly', 'Who it is for']) // no company names
  // One lesson at most, tied to a search of this prompt.
  assert.deepEqual(out.fromWins, [{ lesson: 'States the service in the first line', how: 'Open the new page with the service.', search: 'warm intro services', source: 'F002 · With context 1' }])
  // The ruling is a commercial page: it comes first, and the article is dropped. The FAQ on the same page as the core change is dropped.
  // "The same as" a2 fails (a different page); "the same as" a1 holds (same kind, no page).
  assert.deepEqual(out.actions.map((a) => [a.type, a.sameAs, a.page]), [['commercial_page', 'uuid-1', ''], ['core_page', '', ARTICLE.url]])
  // A lesson with no search of this prompt behind it does not qualify.
  assert.deepEqual(parseGap(JSON.stringify({ from_wins: [{ id: 'w1', search: '', how: 'Use it.' }] }), { result: r, how, wins }).fromWins, [])
  // Where nothing of the company was found and the brands above are named through articles, an article stands.
  const blog = page('https://rivalco.com/blog/warm-intros')
  const open = { ...promptResult(P('p'), times(8, () => cap('p', { answer: 'RivalCo.', searches: ['warm intro services'], cited: [blog] })), brands), label: 'Bare ask 1' }
  assert.equal(open.ruling, 'article')
  const art = parseGap(JSON.stringify({ actions: [{ type: 'article', title: 'How warm intros work', what: 'Write it.', why: 'x', cover: ['a', 'b', 'Why RivalCo wins', 'c'], searches: ['q1', 'q9'], angle: 'One option.' }, { type: 'article', title: 'Too thin', what: 'x', why: 'y', cover: ['a'] }, { type: 'off_site', title: 'Get on a list', what: 'Ask.', why: 'x' }] }), { result: open, how: [{ name: 'RivalCo', how: 'own_page', pages: [] }], brandNames: ['RivalCo'] })
  assert.deepEqual(art.actions.map((a) => [a.type, a.searches, a.cover]), [['article', ['warm intro services'], ['a', 'b', 'c']]])
  // Off-site needs a brand named through someone else's page, or with no page at all.
  assert.deepEqual(parseGap(JSON.stringify({ actions: [{ type: 'off_site', title: 'Get on the list', what: 'Ask the editor.', why: 'x' }] }), { result: open, how: [{ name: 'RivalCo', how: 'third_party', pages: [] }] }).actions.map((a) => a.type), ['off_site'])
  assert.ok(kindOf('article') === 'article' && kindOf('faq') === 'manual' && Object.keys(ACTION_TYPES).length === 5)
  assert.ok(DEFAULT_SETTINGS.prompt_gap.includes('{open_actions}') && DEFAULT_SETTINGS.prompt_gap.includes('{ruling}') && DEFAULT_SETTINGS.prompt_works.includes('{known}'))
})

test('the takeaway may only use numbers the app calculated, names the company, and points to the largest gap', () => {
  const prompts = [P('a'), P('b', { form: 'context' }), P('c', { angle_no: 2, sort: 1 })]
  const runs = [...times(10, (_, i) => cap('a', { answer: i < 2 ? 'Rupert and RivalCo.' : 'RivalCo.' })), ...times(10, () => cap('b', { answer: 'Rupert.' })), ...times(10, () => cap('c', { answer: 'RivalCo.' }))]
  const score = scoreRuns(runs, brands)
  const results = promptResults(prompts, runs, brands)
  const facts = takeawayFacts(score, results)
  assert.ok(facts.includes("The company's name: Rupert") && facts.includes('Mentioned: 40% (12 of 30 answers), margin ±17'))
  assert.ok(facts.includes('Prompts: 3 asked. Rupert is the brand named most on 1; others are clearly named more on 2; 0 are close calls; ChatGPT names no companies on 0'))
  // The widest gap first: 0 of 10 against 10 of 10, before 2 of 10 against 10 of 10.
  assert.ok(facts.includes('The largest gap: prompt "Bare ask 2": Rupert is named in 0 of 10 answers; named most: RivalCo (10 of 10)'))
  assert.ok(facts.includes('Another gap: prompt "Bare ask 1": Rupert is named in 2 of 10 answers; named most: RivalCo (10 of 10)'))
  assert.ok(takeawayOk('Rupert is named in 40% of answers. RivalCo is named in 10 of 10 answers on Bare ask 2. Work on that prompt first.', facts))
  assert.ok(!takeawayOk('The company is named in 40% of answers. RivalCo leads. Work on Bare ask 2.', facts)) // not called by its name
  assert.ok(!takeawayOk('Rupert is named in 40% of answers. RivalCo dominates Bare ask 2. Work on it.', facts)) // a strong word
  assert.ok(!takeawayOk('Rupert is named in 41% of answers. RivalCo leads. Work on it.', facts)) // a number that is not in the facts
  assert.ok(!takeawayOk('Rupert is named in more than half of answers. RivalCo leads. Work on it.', facts)) // a quantity in words
  assert.ok(!takeawayOk('Rupert is named in 40% of answers. RivalCo leads.', facts)) // two sentences
  assert.equal(plainTakeaway(score, results), 'Rupert is named in 40% of the answers (12 of 30). RivalCo leads at 67%. The prompt to work on first is "Bare ask 2": Rupert is named in 0 of 10 answers, RivalCo in 10 of 10.')
  const fine = takeawayFacts(scoreRuns(runs.slice(10, 20), brands), promptResults(prompts, runs.slice(10, 20), brands))
  assert.ok(fine.includes('There is no clear gap: no prompt where others are clearly named more. Nothing here calls for action'))
})

test('pages are read only from public web addresses, and HTML becomes plain text with table rows kept', () => {
  assert.equal(readableUrl('https://example.com/a?utm_source=x&b=1#top'), 'https://example.com/a?b=1')
  for (const bad of ['http://localhost/x', 'http://127.0.0.1/', 'http://10.0.0.5/a', 'http://192.168.1.1', 'file:///etc/passwd', 'http://intranet/', 'http://169.254.169.254/latest', 'nonsense']) assert.equal(readableUrl(bad), '', bad)
  const text = htmlToText('<html><head><style>p{}</style><script>alert(1)</script></head><body><nav>Menu</nav><h2>Pricing</h2><p>From &amp; to $5&nbsp;k</p><table><tr><td>Plan</td><td>Price</td></tr></table></body></html>')
  for (const bad of ['http://100.100.100.200/', 'http://user:pw@example.com/', 'http://198.18.0.1/', 'http://[fd00::1]/', 'http://[::ffff:10.0.0.1]/']) assert.equal(readableUrl(bad), '', bad)
  assert.equal(readableUrl('https://shop.localbusiness.com/a'), 'https://shop.localbusiness.com/a')
  for (const [ip, want] of [['10.1.2.3', true], ['100.64.0.1', true], ['172.31.0.1', true], ['172.32.0.1', false], ['8.8.8.8', false], ['::1', true], ['fe80::1', true], ['2606:4700::1', false], ['nonsense', true]]) assert.equal(privateAddress(ip), want, ip)
  // A broken or hostile page cannot slow the reader down.
  const t0 = Date.now()
  for (const hostile of ['<nav>'.repeat(60000), '<'.repeat(300000), '<!--'.repeat(70000), '<script '.repeat(40000)]) htmlToText(hostile)
  assert.ok(Date.now() - t0 < 1500)
  assert.ok(text.includes('## Pricing') && text.includes('From & to $5 k') && text.includes('Plan | Price') && !/alert|Menu|p\{\}/.test(text))
})

test('a page that needs a browser is read through the scraping service, and only a public address is passed on', async () => {
  const content = { header: { primary_content: [{ text: 'Menu' }] }, main_topic: [{ h_title: 'Warm Intro Finder', primary_content: [{ text: 'Find who can introduce you.' }, { text: 'Find who can introduce you.' }], secondary_content: [{ text: `Free for founders. ${'More detail. '.repeat(20)}` }] }], footer: { primary_content: [{ text: 'Legal' }] } }
  const text = renderedText(content)
  assert.ok(text.startsWith('## Warm Intro Finder\nFind who can introduce you.\nFree for founders.') && !/Menu|Legal/.test(text))
  assert.equal(text.match(/Find who can introduce you\./g).length, 1)
  const calls = []
  const fetchRendered = async (url) => { calls.push(url); return { ok: true, cost: 0.0004, result: [{ items: [{ page_content: content }] }] } }
  const page = await readRendered('https://example.com/tool?utm_source=x', fetchRendered)
  assert.deepEqual([page.ok, page.rendered, page.cost, calls[0]], [true, true, 0.0004, 'https://example.com/tool'])
  assert.equal((await readRendered('http://10.0.0.5/admin', fetchRendered)).error, 'not a public web address')
  assert.equal((await readRendered('https://example.com/x', async () => ({ ok: false, cost: 0, result: [] }))).ok, false)
  assert.equal((await readRendered('https://example.com/x', async () => { throw new Error('down') })).error, 'the page could not be loaded')
  assert.equal(calls.length, 1)
  // An address that is not public never reaches the service, by either reader.
  const refused = await readPageAny('http://127.0.0.1/secret', fetchRendered)
  assert.deepEqual([refused.ok, refused.error, calls.length], [false, 'not a public web address', 1])
})

test('one place among the pages to read is kept for the company\'s own page, and a user\'s own prompt is not numbered like an angle', () => {
  const third = (k) => Array.from({ length: 2 }, (_, i) => ({ ...page(`https://site${k}${i}.example.com/list`), runs: 3 }))
  const result = { verdict: 'behind', ownUnused: [{ ...ARTICLE, runs: 5 }], ownCited: [], above: [1, 2, 3].map((k) => ({ name: `Brand${k}`, pages: [], otherPages: third(k) })) }
  const read = pagesToRead(result, 6)
  assert.equal(read.length, 6)
  assert.deepEqual(read.filter((p) => p.role === 'own_unused').map((p) => p.url), [ARTICLE.url])
  const prompts = [P('b1'), P('mine', { angle_no: null, origin: 'user' })]
  const rs = promptResults(prompts, [cap('b1', { answer: 'RivalCo.' }), cap('mine', { answer: 'RivalCo.' })], brands)
  assert.deepEqual(rs.map((r) => r.label).sort(), ['Bare ask 1', 'Bare ask, your own'])
})

test('a saved reading counts only for the kind of result it was made for and the current way of reading; names are not quantities', () => {
  const gap = { verdict: 'behind', close: false }
  const close = { verdict: 'behind', close: true }
  assert.equal(readingCurrent({ verdict: 'behind', close: null, v: 3 }, gap), true)
  assert.equal(readingCurrent({ verdict: 'behind', close: null }, gap), false) // read the earlier way
  assert.equal(readingCurrent({ verdict: 'behind', close: null, v: 3 }, close), false) // a gap then, a close call now
  assert.equal(readingCurrent({ verdict: 'behind', close: true }, close), true) // nothing is read for a close call
  assert.equal(readingCurrent({ verdict: 'first', v: 3 }, gap), false)
  assert.equal(readingCurrent({ verdict: 'none' }, { verdict: 'none' }), true)
  assert.equal(readingCurrent(null, gap), false)
  // "Clutch" set aside covers "Clutch.co".
  const r = promptResult(P('p'), times(10, () => cap('p', { answer: 'Clutch.co lists agencies.', tags: ['Clutch.co'] })), brands, { ignored: ['Clutch'] })
  assert.deepEqual([r.verdict, r.onlyAside, r.ranking[0].ignored], ['none', true, true])
  // A brand name with a number word in it does not fail the takeaway; a number word outside a name still does.
  const facts = ["The company's name: Two Sigma", 'Mentioned: 40% (4 of 10 answers), margin ±30']
  assert.ok(takeawayOk('Two Sigma is named in 40% of answers. Third Bridge leads. Work on the gap.', facts, ['Two Sigma', 'Third Bridge']))
  assert.ok(!takeawayOk('Two Sigma is named in two of the answers. Third Bridge leads. Work on the gap.', facts, ['Two Sigma', 'Third Bridge']))
  // A list number is stripped from a quote; a name that starts with a digit is kept.
  assert.deepEqual(describedAs([{ id: 'a', answer: '3. 3M Consulting is a firm that helps founders plan a seed raise.' }], [/3M Consulting/]), ['3M Consulting is a firm that helps founders plan a seed raise.'])
  assert.deepEqual(entityNames({ brand_entities: [{ name: '3M' }, { name: 'Q2' }, { name: '42' }, { name: 'x' }] }), ['3M', 'Q2'])
  assert.deepEqual(['https://x.com/en/services/outreach', 'https://x.com/products/crm/pricing', 'https://x.com/how-to-raise-a-seed-round-fast', ''].map(pageKind), ['product', 'product', 'content', 'home'])
})

test('what ChatGPT says about the company across the Run reaches the reading of a prompt it loses, reservations first', () => {
  const runs = [
    cap('c', { answer: 'Important: Rupert is not a placement agent and does not promise warm introductions.' }),
    cap('c', { answer: 'Rupert researches investors and manages personalized outreach from your inbox with your approval.' }),
    { ...cap('c', { answer: 'Rupert, worth a look.' }), mention_labels: { own: { label: 'qualified', quote: 'Rupert launched in 2026 and its track record deserves checking' } } },
    ...times(8, () => cap('p', { answer: 'RivalCo makes warm introductions to seed investors for founders.', searches: ['warm intro services'], cited: [RIVAL_HOME] })),
  ]
  const voice = ownVoice(runs, brands)
  assert.deepEqual(voice.reservations, ['Important: Rupert is not a placement agent and does not promise warm introductions.', 'Rupert launched in 2026 and its track record deserves checking'])
  assert.deepEqual(voice.descriptions, ['Rupert researches investors and manages personalized outreach from your inbox with your approval.'])
  assert.deepEqual(ownVoice(runs, [RIVAL]), { reservations: [], descriptions: [] })
  const r = promptResults([P('p'), P('c', { form: 'context' })], runs, brands).find((x) => x.promptId === 'p')
  const req = buildGapPrompt({ result: r, pagesRead: [], how: [{ name: 'RivalCo', how: 'own_page', pages: [] }] })
  assert.ok(!/\{[a-z0-9_]+\}/.test(req), 'no unfilled field')
  assert.ok(req.indexOf('"Important: Rupert is not a placement agent') < req.indexOf('"Rupert researches investors') && req.indexOf('"Rupert researches investors') > 0)
  assert.ok(/this is all ChatGPT was given/.test(req) && /ChatGPT never saw it/.test(req) && /ChatGPT itself says Rupert does not do it/.test(req) && !/THE PERSON/.test(req))
  // The site names ChatGPT prints after a paragraph are not part of what it said; a line that opens with the brand comes first.
  const quotes = describedAs([
    { id: 'a', answer: 'I would interview two providers and use OpenThing in parallel for this. www.openthing.appl.village.aiwww.heyrupert.com' },
    { id: 'b', answer: 'My take\\: OpenThing is a free investor database with a warm intro finder.' },
  ], [/OpenThing/])
  assert.deepEqual(quotes, ['My take: OpenThing is a free investor database with a warm intro finder.', 'I would interview two providers and use OpenThing in parallel for this.'])
  // A lesson that was cut short is not kept as wording to reuse.
  assert.deepEqual(lessonBank([{ analysis: { lessons: [{ lesson: 'Cut short at the limit…' }, { lesson: 'Whole.' }] } }]).map((l) => l.lesson), ['Whole.'])
})

/* ---------- results by persona ---------- */

const STYLE_ORDER = ['polished', 'everyday', 'rough']
const PP = (persona, style, i, extra = {}) => ({ id: `${persona}-${style}`, form: 'medium', persona, style, origin: 'ai', angle: '', angle_no: null, sort: i, prompt: `${persona} asks, ${style}`, ...extra })
const personaPrompts = (keys) => keys.flatMap((k, pi) => STYLE_ORDER.map((s, si) => PP(k, s, pi * 3 + si)))

test('prompts written from personas are read by persona: one unit of three prompts, keyed by its first prompt, experience before priority', () => {
  const prompts = personaPrompts(['quality', 'new', 'cost'])
  // Five answers to each prompt. New to this: named in the polished ones only. Cost: never. Quality: always.
  const runs = prompts.flatMap((p) => times(5, () => cap(p.id, { answer: p.persona === 'quality' || (p.persona === 'new' && p.style === 'polished') ? 'Rupert, then RivalCo.' : 'RivalCo.', cited: [RIVAL_HOME] })))
  const rs = promptResults(prompts, runs, brands)
  assert.deepEqual(rs.map((r) => [r.label, r.set, r.promptId, r.runs]), [['New to this', 'experience', 'new-polished', 15], ['Cost', 'priority', 'cost-polished', 15], ['Quality', 'priority', 'quality-polished', 15]])
  assert.deepEqual(rs[0].byStyle.map((b) => [b.style, b.x, b.n, b.top?.name, b.found, b.cited]), [['polished', 5, 5, 'Rupert', 0, 0], ['everyday', 0, 5, 'RivalCo', 0, 0], ['rough', 0, 5, 'RivalCo', 0, 0]])
  assert.deepEqual(rs[0].prompts.map((p) => [p.id, p.style]), [['new-polished', 'polished'], ['new-everyday', 'everyday'], ['new-rough', 'rough']])
  assert.equal(rs[0].text, 'Polished: new asks, polished\nEveryday: new asks, everyday\nRough: new asks, rough')
  assert.deepEqual([rs[0].own.x, kindOfResult(rs[0]), rs[0].lead], [5, 'gap', 10])
  assert.deepEqual([kindOfResult(rs[1]), kindOfResult(rs[2])], ['gap', 'first'])
  assert.ok(rs.every((r) => r.pair === null && r.type === 'Persona'))
  assert.deepEqual(rollup(rs), { prompts: 3, none: 0, first: 1, behind: 2, close: 0, outcomes: { none: 0, leads: 1, behind: 1, not_ours: 0, not_retrieved: 1, retrieved: 0, cited: 0 } })
  assert.deepEqual(rs.map((r) => r.outcome), ['behind', 'not_retrieved', 'leads'])
  assert.deepEqual(byPersona(rs), true)
  assert.equal(unitTitle(rs[1]), 'Cost · By priority')
  assert.equal(styleLine(rs[0]), 'Polished 5 of 5 · Everyday 0 of 5 · Rough 0 of 5')
  // A prompt not asked in this Run is not part of its unit; the unit is keyed by its first asked prompt.
  const later = promptResults(prompts, runs.filter((r) => r.prompt_id !== 'new-polished'), brands)
  assert.deepEqual([later[0].promptId, later[0].runs, later[0].byStyle.map((b) => b.style)], ['new-everyday', 10, ['everyday', 'rough']])
  // With no own brand tracked, the counts by style are not counted.
  assert.deepEqual(promptResults(prompts, runs, [RIVAL])[0].byStyle.map((b) => b.x), [null, null, null])
  assert.equal(styleLine(promptResults(prompts, runs, [RIVAL])[0]), '')
})

test('a user\'s own prompt joins its persona\'s unit; prompts of the earlier formats stay one unit each, with their twin', () => {
  const prompts = [...personaPrompts(['speed']), { id: 'mine', form: 'medium', persona: 'speed', style: null, origin: 'user', prompt: 'my own', sort: 99 }]
  const runs = prompts.flatMap((p) => times(5, () => cap(p.id, { answer: p.id === 'mine' ? 'Rupert.' : 'RivalCo.' })))
  const [speed] = promptResults(prompts, runs, brands)
  assert.deepEqual([speed.promptId, speed.runs, speed.own.x], ['speed-polished', 20, 5])
  assert.deepEqual(speed.prompts.map((p) => [p.id, p.style]), [['speed-polished', 'polished'], ['speed-everyday', 'everyday'], ['speed-rough', 'rough'], ['mine', '']])
  assert.ok(speed.text.endsWith('Your own: my own') && speed.byStyle.length === 3)
  // Earlier prompts: unchanged, pairs included.
  const old = [P('b1'), P('c1', { form: 'context' })]
  const rs = promptResults(old, [...times(4, () => cap('b1', { answer: 'RivalCo.' })), ...times(4, () => cap('c1', { answer: 'Rupert.' }))], brands)
  assert.deepEqual(rs.map((r) => [r.label, r.promptId, r.persona, r.pair?.label]), [['Bare ask 1', 'b1', undefined, 'With context 1'], ['With context 1', 'c1', undefined, 'Bare ask 1']])
  assert.equal(byPersona(rs), false)
})

test('the reading of a persona says it is three wordings of one question, with the count by wording', () => {
  const prompts = personaPrompts(['cost'])
  const runs = prompts.flatMap((p) => times(5, (_, i) => cap(p.id, { answer: p.style === 'polished' && i < 2 ? 'Rupert and RivalCo.' : 'RivalCo offers this.', searches: ['outreach prices'], cited: [RIVAL_HOME] })))
  const [r] = promptResults(prompts, runs, brands)
  const gap = buildGapPrompt({ result: r, pagesRead: [], how: [{ name: 'RivalCo', how: 'own_page', pages: [] }] })
  assert.ok(!/\{[a-z0-9_]+\}/.test(gap), 'no unfilled field')
  assert.ok(gap.includes('typed into ChatGPT 15 times in all') && gap.includes('this is all ChatGPT was given; it knew nothing else about the person): three wordings of one question, typed by the same kind of person.'))
  assert.ok(gap.includes('- Polished: cost asks, polished\n- Everyday: cost asks, everyday\n- Rough: cost asks, rough'))
  assert.ok(gap.includes('BY WORDING (counted by the app): the company was named in Polished 2 of 5, Everyday 0 of 5, Rough 0 of 5 answers.'))
  const won = promptResults(prompts, prompts.flatMap((p) => times(5, () => cap(p.id, { answer: 'Rupert.', cited: [HOME] }))), brands)[0]
  const works = buildWorksPrompt({ result: won, pagesRead: [] })
  assert.ok(!/\{[a-z0-9_]+\}/.test(works) && works.includes('three wordings of one question') && works.includes('Rough 5 of 5'))
})

test('the takeaway speaks of personas when the results are read by persona', () => {
  const prompts = personaPrompts(['new', 'cost'])
  const runs = prompts.flatMap((p) => times(5, () => cap(p.id, { answer: p.persona === 'new' ? 'Rupert.' : 'RivalCo.' })))
  const score = scoreRuns(runs, brands)
  const results = promptResults(prompts, runs, brands)
  const facts = takeawayFacts(score, results)
  // Personas are counted by outcome: no close calls.
  assert.ok(facts.includes('Personas: 2 read. By outcome: You lead 1 · Should have been named 1 (not retrieved 1)'))
  assert.ok(facts.includes('The largest gap: persona "Cost": Rupert is named in 0 of 15 answers; named most: RivalCo (15 of 15)'))
  assert.ok(takeawayOk('Rupert is named in 50% of answers. RivalCo is named in 15 of 15 answers for the persona Cost. Work on that persona first.', facts))
  assert.equal(plainTakeaway(score, results), 'Rupert is named in 50% of the answers (15 of 30). No tracked brand is named more often. The persona to work on first is "Cost": Rupert is named in 0 of 15 answers, RivalCo in 15 of 15.')
  const fine = promptResults(prompts.slice(0, 3), runs.slice(0, 15), brands)
  assert.ok(takeawayFacts(scoreRuns(runs.slice(0, 15), brands), fine).includes('There is no persona where Rupert should have been named and is not, and none where another company is named in more answers'))
  assert.ok(plainTakeaway(scoreRuns(runs.slice(0, 15), brands), fine).endsWith('There is no persona where another company is named in more answers.'))
})

test('a persona keeps its key when every answer to its first prompt failed in a Run', () => {
  const prompts = personaPrompts(['new'])
  const good = prompts.flatMap((p) => times(5, () => cap(p.id, { answer: 'RivalCo.' })))
  const broken = good.map((r) => (r.prompt_id === 'new-polished' ? { ...r, status: 'error', answer: '' } : r))
  const [a] = promptResults(prompts, good, brands)
  const [b] = promptResults(prompts, broken, brands)
  assert.equal(a.promptId, 'new-polished')
  assert.equal(b.promptId, 'new-polished')
  assert.equal(b.runs, 10)
})

test('reach counts the answers where a page of the company was retrieved and where one was cited, named or not', () => {
  const fees = page('https://www.heyrupert.com/articles/fees/')
  const runs = [
    cap('a', { answer: 'RivalCo.', found: [fees] }),
    cap('a', { answer: 'RivalCo.', found: [fees], cited: [fees] }),
    cap('a', { answer: 'Rupert.', cited: [HOME] }),
    cap('a', { answer: 'RivalCo.', searches: [] }),
    { ...cap('a', { cited: [HOME] }), status: 'error' },
  ]
  const r = reachOf(runs, brands)
  assert.deepEqual([r.n, r.searched.x, r.found.x, r.cited.x], [4, 3, 3, 2])
  assert.deepEqual(r.found.pages.map((p) => [p.url, p.runs]), [[fees.url, 2], [HOME.url, 1]])
  assert.equal(reachOf(runs, [RIVAL]).hasOwn, false)
})
