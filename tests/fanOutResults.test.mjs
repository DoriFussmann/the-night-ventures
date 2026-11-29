import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS } from '../lib/fan-out/core.js'
import { scoreRuns } from '../lib/fan-out/score.js'
import { htmlToText, privateAddress, readPageAny, readRendered, readableUrl, renderedText } from '../lib/fan-out/pages.js'
import { ACTION_TYPES, buildGapPrompt, buildWorksPrompt, funnelLines, howNamed, kindOf, namedAfter, ownsDomain, pagesToRead, parseGap, parseWorks, plainTakeaway, promptResult, promptResults, rollup, takeawayFacts, takeawayOk } from '../lib/fan-out/results.js'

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
  assert.equal(r.verdict, 'behind')
  assert.deepEqual([r.own.x, r.own.rank, r.missed], [2, 3, 8])
  assert.deepEqual(r.above.map((a) => [a.name, a.runs, a.tracked]), [['RivalCo', 9, true], ['OpenThing', 5, false]])
  // RivalCo's own page is cited in the answers that name it; OpenThing has none, only pages of others.
  assert.deepEqual(r.above[0].pages.map((p) => [p.url, p.runs]), [[RIVAL_HOME.url, 9]])
  assert.deepEqual(r.above[1].pages, [])
  assert.ok(r.above[1].otherPages.some((p) => p.url === SEC.url) && !r.above[1].otherPages.some((p) => p.domain.includes('heyrupert')))
  // The funnel, over the 8 answers that do not name the company.
  assert.deepEqual(r.funnel, { noSearch: 1, notFound: 2, foundNotCited: 4, citedNotNamed: 1 })
  assert.deepEqual(r.ownUnused.map((p) => [p.url, p.runs]), [[ARTICLE.url, 4]])
  assert.deepEqual(r.searchesMissed.slice(0, 2).map((s) => [s.q, s.runs]), [['warm intro services', 6], ['sec finder rules', 4]])
  assert.deepEqual(funnelLines(r), [
    'ChatGPT did not search the web: 1 of 8 (no page can win these)',
    'No page of the company was found: 2 of 8',
    `A page of the company was found and not used: 4 of 8 (most often ${ARTICLE.url})`,
    'A page of the company was cited, and the company still not named: 1 of 8',
  ])
  // Pages to read: the first brand's own page, the pages cited where the second is named, and the company's unused page.
  const read = pagesToRead(r)
  assert.deepEqual(read.map((p) => [p.role, p.brand, p.url]), [['rival', 'RivalCo', RIVAL_HOME.url], ['third_party', 'OpenThing', SEC.url], ['own_unused', '', ARTICLE.url]])
  // How each came to be named: by its own page; by a page of someone else that names it; or with no page.
  const texts = (sec) => read.map((p) => ({ ...p, ok: true, text: p.url === SEC.url ? sec : 'text' }))
  assert.deepEqual(howNamed(r, brands, texts('A list: OpenThing, others')).map((h) => [h.name, h.how]), [['RivalCo', 'own_page'], ['OpenThing', 'third_party']])
  assert.deepEqual(howNamed(r, brands, texts('Rules on finders')).map((h) => [h.name, h.how]), [['RivalCo', 'own_page'], ['OpenThing', 'memory']])
})

test('a site belongs to a brand by its domains on file, or by its name when it has none', () => {
  assert.ok(ownsDomain(OWN, 'www.heyrupert.com') && ownsDomain(OWN, 'blog.heyrupert.com') && !ownsDomain(OWN, 'notheyrupert.com'))
  assert.ok(namedAfter('HubSpot CRM', 'hubspot.com') && namedAfter('Signal by NFX', 'signal.nfx.com') && namedAfter('Apollo.io', 'apollo.io'))
  assert.ok(!namedAfter('Bolt', 'lightning.com') && !namedAfter('AI', 'ai.com'))
})

test('the results of a Run are listed by angle when the prompts are pairs, and rolled up by kind of result', () => {
  const prompts = [P('b1'), P('c1', { form: 'context' }), P('b2', { angle_no: 2, sort: 1 }), P('c2', { form: 'context', angle_no: 2, sort: 1 }), P('unused', { angle_no: 3, sort: 2 })]
  const runs = [
    ...times(3, () => cap('b1', { answer: 'RivalCo.' })), ...times(3, () => cap('c1', { answer: 'Rupert.' })),
    ...times(3, () => cap('b2', { answer: 'Hard to say.' })), ...times(3, () => cap('c2', { answer: 'Rupert, then RivalCo.' })),
  ]
  const rs = promptResults(prompts, runs, brands)
  assert.deepEqual(rs.map((r) => [r.label, r.verdict]), [['Bare ask 1', 'behind'], ['With context 1', 'first'], ['Bare ask 2', 'none'], ['With context 2', 'first']])
  assert.deepEqual(rollup(rs), { prompts: 4, none: 1, first: 2, behind: 1 })
})

test('the request for a prompt the company wins carries the counts, the searches and the pages, and its reply is kept short', () => {
  const runs = times(4, () => cap('p', { answer: 'Rupert.', searches: ['investor outreach service'], cited: [HOME] }))
  const r = { ...promptResult(P('p'), runs, brands), label: 'Bare ask 1' }
  const req = buildWorksPrompt({ result: r, person: 'A founder.', pagesRead: [{ ...HOME, runs: 4, role: 'own_works', ok: true, text: 'We run investor outreach for founders.' }] })
  assert.ok(!/\{[a-z0-9_]+\}/.test(req) && req.includes('named most: in 4 of the 4 answers') && req.includes('- investor outreach service (4×)') && req.includes('We run investor outreach for founders.'))
  const out = parseWorks('{"fit":"The page says what the prompt asks for.","lessons":[{"lesson":"States the service in the first line","evidence":"Home page, first sentence"},{"lesson":"","evidence":"x"},{"lesson":"b","evidence":""},{"lesson":"c","evidence":""},{"lesson":"d","evidence":""}]}')
  assert.equal(out.lessons.length, 3)
  assert.deepEqual(out.lessons[0], { lesson: 'States the service in the first line', evidence: 'Home page, first sentence' })
  // With no page read there is nothing to draw a lesson from, whatever the AI wrote.
  assert.deepEqual(parseWorks('{"fit":"x","lessons":[{"lesson":"y","evidence":"z"}]}', { anyPageRead: false }), { fit: '', lessons: [] })
})

test('the reply for a prompt where others are named more is checked: lessons and actions must exist, an article needs three lines, a page must be the company\'s own', () => {
  const runs = [
    ...times(6, () => cap('p', { answer: 'RivalCo.', searches: ['warm intro services', 'sec finder rules'], cited: [RIVAL_HOME], found: [ARTICLE] })),
    ...times(2, () => cap('p', { answer: 'Rupert and RivalCo.', cited: [HOME, RIVAL_HOME] })),
  ]
  const r = { ...promptResult(P('p'), runs, brands), label: 'Bare ask 1' }
  const how = [{ name: 'RivalCo', how: 'own_page', pages: r.above[0].pages }]
  const wins = [{ id: 'w1', lesson: 'States the service in the first line', evidence: 'Home page', source: 'F002 · With context 1' }]
  const openActions = [{ id: 'a1', actionId: 'uuid-1', type: 'commercial_page', title: 'A page for warm intros', evidence: [] }, { id: 'a2', actionId: 'uuid-2', type: 'article', title: 'How finder rules work', evidence: [] }]
  const req = buildGapPrompt({ result: r, person: 'A founder.', pagesRead: [{ ...RIVAL_HOME, runs: 8, role: 'rival', brand: 'RivalCo', ok: true, text: 'RivalCo makes warm intros.' }, { ...ARTICLE, runs: 6, role: 'own_unused', brand: '', ok: false, error: 'x' }], how, wins, openActions })
  assert.ok(!/\{[a-z0-9_]+\}/.test(req), 'no unfilled field')
  assert.ok(req.includes('named in 2 of the 8') && req.includes('- RivalCo: named in 8 of 8 answers. Its own page is cited: https://rivalco.com/.'))
  assert.ok(req.includes('q1 · 6 · sec finder rules') && req.includes('q2 · 6 · warm intro services') && req.includes('A page of the company was found and not used: 6 of 6'))
  assert.ok(req.includes('w1 · States the service in the first line (Home page)') && req.includes('a1 · New commercial page · A page for warm intros') && req.includes("RivalCo's own page"))
  assert.ok(/It is normal for none to fit/.test(req) && /another article is not the remedy/.test(req))
  const reply = JSON.stringify({
    rivals: [{ name: 'rivalco', why: 'Its home page offers warm intros in the first line.' }, { name: 'Invented', why: 'x' }],
    need: ['A page that offers warm intros', 'What RivalCo does well', 'Fees, stated plainly', 'Who it is for'],
    from_wins: [{ id: 'w1', how: 'Open the new page with the service, as the home page does.' }, { id: 'w9', how: 'no such lesson' }, { id: 'w1', how: 'twice' }],
    actions: [
      { type: 'commercial_page', title: 'A page for warm intro services', what: 'Add a page that presents the company as a warm intro service.', why: 'Found and not used in 6 of 6.', same_as: 'a1' },
      { type: 'article', title: 'How to choose a warm intro service', what: 'Write it.', why: 'x', cover: ['a', 'b'], searches: ['q1'] },
      { type: 'article', title: 'Warm intro services, compared', what: 'Write it.', why: 'x', cover: ['What they do', 'What they cost', 'Why RivalCo wins', 'Who they suit'], searches: ['q2', 'q9'], angle: 'One option among them.', same_as: 'a1' },
      { type: 'core_page', title: 'Sharpen the advisory article', what: 'Say it is a service.', why: 'x', page: ARTICLE.url },
      { type: 'faq', title: 'Add a fees question', what: 'Answer it.', why: 'x', page: 'https://elsewhere.com/faq' },
      { type: 'off_site', title: 'Get on a list', what: 'Ask.', why: 'x' },
      { type: 'tweet', title: 'x', what: 'y' },
    ],
  })
  const out = parseGap(reply, { result: r, how, wins, openActions, brandNames: ['Rupert', 'RivalCo'] })
  assert.deepEqual(out.rivals, [{ name: 'RivalCo', why: 'Its home page offers warm intros in the first line.' }])
  assert.deepEqual(out.need, ['A page that offers warm intros', 'Fees, stated plainly', 'Who it is for']) // no company names
  assert.deepEqual(out.fromWins, [{ lesson: 'States the service in the first line', how: 'Open the new page with the service, as the home page does.', source: 'F002 · With context 1' }])
  // Kept: the commercial page (the same as one on the list), the article with three clean lines, the core page. Three at most.
  assert.deepEqual(out.actions.map((a) => [a.type, a.sameAs, a.page]), [['commercial_page', 'uuid-1', ''], ['article', '', ''], ['core_page', '', ARTICLE.url]])
  // The article: its searches by id, lines that name a company dropped, and "the same as" only for the same kind of action.
  assert.deepEqual(out.actions[1].searches, ['warm intro services'])
  assert.deepEqual(out.actions[1].cover, ['What they do', 'What they cost', 'Who they suit'])
  // Off-site needs a brand named through someone else's page, or with no page at all.
  const off = parseGap(JSON.stringify({ actions: [{ type: 'off_site', title: 'Get on the list', what: 'Ask the editor.', why: 'x' }] }), { result: r, how: [{ name: 'RivalCo', how: 'third_party', pages: [] }] })
  assert.deepEqual(off.actions.map((a) => a.type), ['off_site'])
  // It is fine for no lesson to fit.
  assert.deepEqual(parseGap('{"rivals":[],"need":[],"from_wins":[],"actions":[]}', { result: r, how, wins }).fromWins, [])
  assert.ok(kindOf('article') === 'article' && kindOf('faq') === 'manual' && Object.keys(ACTION_TYPES).length === 5)
  assert.ok(DEFAULT_SETTINGS.prompt_gap.includes('{open_actions}') && DEFAULT_SETTINGS.prompt_works.includes('{pages}'))
})

test('the takeaway may only use numbers the app calculated', () => {
  const prompts = [P('a'), P('b', { form: 'context' })]
  const runs = [...times(10, (_, i) => cap('a', { answer: i < 2 ? 'Rupert and RivalCo.' : 'RivalCo.' })), ...times(10, () => cap('b', { answer: 'Rupert.' }))]
  const score = scoreRuns(runs, brands)
  const results = promptResults(prompts, runs, brands)
  const facts = takeawayFacts(score, results)
  assert.ok(facts.includes('Mentioned: 60% (12 of 20 answers), margin ±20') && facts.includes('Prompts: 2 asked. The company is the brand named most on 1; others are named more on 1; ChatGPT names no companies on 0'))
  assert.ok(facts.includes('Prompt "Bare ask 1": the company is named in 2 of 10 answers; named most: RivalCo (10 of 10)'))
  assert.ok(takeawayOk('Rupert is named in 60% of answers. RivalCo is named in 10 of 10 answers on the bare ask. Work on that prompt first.', facts))
  assert.ok(!takeawayOk('Rupert is named in 61% of answers. RivalCo leads. Work on it.', facts)) // a number that is not in the facts
  assert.ok(!takeawayOk('Rupert is named in more than half of answers. RivalCo leads. Work on it.', facts)) // a quantity in words
  assert.ok(!takeawayOk('Rupert is named in 60% of answers. RivalCo leads.', facts)) // two sentences
  assert.equal(plainTakeaway(score, results), 'Rupert is named in 60% of the answers (12 of 20). No tracked brand is named more often. The prompt to work on first is "Bare ask 1".')
  const fine = takeawayFacts(scoreRuns(runs.slice(10), brands), promptResults(prompts, runs.slice(10), brands))
  assert.ok(fine.includes('There is no prompt where others are named more: nothing here calls for action'))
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
