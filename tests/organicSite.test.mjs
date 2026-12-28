// Google's redirect links in DataForSEO results (lib/serp/organicSite.js), and the readers that depend on it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { isGoto, organicSite } from '../lib/serp/organicSite.js'
import { rankCheck, serpRead, staleRank } from '../lib/fan-out/checks.js'
import { serpRows } from '../lib/fan-out/pilot.js'
import { parseSerpForAi } from '../lib/analytics/aiVisibility.js'

const GOTO = 'https://google.com/goto?url=CAESiAEBxCJF16IR&gsessionid=vm1L'
const wrapped = (rank, breadcrumb, title, o = {}) => ({ type: 'organic', rank_group: rank, url: GOTO, domain: 'google.com', breadcrumb, title, ...o })

test('the site of a result: its own link, or behind Google\'s redirect the breadcrumb, then the website name', () => {
  assert.equal(isGoto(GOTO), true)
  assert.equal(isGoto('https://www.google.de/goto?url=x'), true)
  assert.equal(isGoto('/goto?url=x'), true)
  assert.equal(isGoto('https://google.com/search?q=goto'), false)
  assert.equal(isGoto('https://example.com/goto?url=x'), false)
  assert.deepEqual(organicSite({ url: 'https://www.heyrupert.com/pricing/', domain: 'www.heyrupert.com' }), { domain: 'heyrupert.com', url: 'https://www.heyrupert.com/pricing/', approx: false })
  assert.deepEqual(organicSite(wrapped(1, 'https://www.heyrupert.com › articles › fees', 'Fees')), { domain: 'heyrupert.com', url: '', approx: true })
  assert.equal(organicSite(wrapped(1, 'https://runwayteam.co > post', 'Top')).domain, 'runwayteam.co')
  assert.equal(organicSite(wrapped(1, '5 comments · 2 years ago', 'A thread', { website_name: 'reddit.com' })).domain, 'reddit.com')
  // Nothing names the site: unknown, never "google.com".
  assert.deepEqual(organicSite(wrapped(1, '5 comments', 'A thread', { website_name: 'Reddit' })), { domain: '', url: '', approx: true })
  assert.deepEqual(organicSite(null), { domain: '', url: '', approx: true })
})

test('a rank check behind the redirect finds the company\'s page; a stored check read before is asked again; a partial reply counts', async () => {
  const items = [wrapped(1, 'https://runwayteam.co › post', 'Top consultants'), wrapped(2, 'https://www.heyrupert.com › articles', 'Fixed-Fee Fundraising Advisory'), { type: 'organic', rank_group: 3, url: 'https://openvc.app/x', domain: 'openvc.app', title: 'OpenVC' }]
  const r = serpRead({ items }, ['heyrupert.com'])
  assert.deepEqual(r.ours, { position: 2, url: 'https://heyrupert.com/', approx: true, title: 'Fixed-Fee Fundraising Advisory' })
  assert.deepEqual(r.top3.map((x) => [x.domain, x.url, Boolean(x.approx)]), [['runwayteam.co', 'https://runwayteam.co/', true], ['heyrupert.com', 'https://heyrupert.com/', true], ['openvc.app', 'https://openvc.app/x', false]])
  assert.equal(staleRank({ ok: true, ours: null, top3: [{ url: GOTO, domain: 'google.com' }] }), true)
  assert.equal(staleRank({ ok: true, ours: null, top3: r.top3 }), false)
  assert.equal(staleRank({ ok: false, top3: [{ url: GOTO }] }), false)
  const partial = await rankCheck(async () => ({ ok: false, cost: 0.003, error: 'Task completed with partial results. Some pages could not be retrieved', result: [{ items }] }), 'google', 'q', ['heyrupert.com'])
  assert.deepEqual([partial.ok, partial.partial, partial.ours.position, partial.cost], [true, true, 2, 0.003])
  const failed = await rankCheck(async () => ({ ok: false, cost: 0, error: 'Internal SE Server Error.', result: [] }), 'google', 'q', ['heyrupert.com'])
  assert.deepEqual([failed.ok, failed.error], [false, 'Internal SE Server Error.'])
  assert.deepEqual(serpRows({ items }).map((x) => [x.domain, x.url]), [['runwayteam.co', ''], ['heyrupert.com', ''], ['openvc.app', 'https://openvc.app/x']])
})

test('AI visibility: the company is found in the organic results and the AI overview behind the redirect', () => {
  const out = parseSerpForAi({ items: [
    { type: 'ai_overview', references: [{ url: GOTO, domain: 'google.com', source: 'heyrupert.com', title: 'Rupert' }, { url: GOTO + '2', domain: 'google.com', source: 'openvc.app', title: 'OpenVC' }] },
    wrapped(4, 'https://www.heyrupert.com › pricing', 'Pricing'),
  ] }, 'heyrupert.com', [{ name: 'OpenVC', apex: 'openvc.app' }])
  assert.deepEqual([out.cited, out.citedDomains, out.competitorsCited, out.organicPosition, out.organicUrl], [true, ['openvc.app'], ['OpenVC'], 4, null])
})

test('a top-10 place read from the breadcrumb is of the site, not of a known page', async () => {
  const { ranksTop, ranksTopExact } = await import('../lib/fan-out/checks.js')
  const approx = { google: { ok: true, ours: { position: 4, approx: true } }, bing: { ok: true, ours: null } }
  assert.deepEqual([ranksTop(approx), ranksTopExact(approx)], [true, false])
  assert.equal(ranksTopExact({ google: { ok: true, ours: { position: 4 } }, bing: { ok: true, ours: null } }), true)
})

test('the audit\'s Google AI check: a reference behind the redirect counts by its site, never as a known page', async () => {
  const { parseGoogleAi } = await import('../lib/audit/checks/aiVisibility.js')
  const result = { items: [
    { type: 'ai_overview', references: [{ url: GOTO, domain: 'google.com', source: 'heyrupert.com' }, { url: 'https://waveup.com/blog/', domain: 'waveup.com' }] },
    wrapped(4, 'https://www.heyrupert.com › pricing', 'Pricing'),
  ] }
  const read = parseGoogleAi(result, 'heyrupert.com', [{ name: 'Waveup', apex: 'waveup.com' }], { mode: 'overview' })
  assert.equal(read.cited, true)
  assert.deepEqual(read.citedUrls, [])
  assert.deepEqual(read.competitorsCited, ['Waveup'])
  assert.deepEqual(read.sourceDomains, ['heyrupert.com', 'waveup.com'])
  assert.equal(read.organicPosition, 4)
  const resolved = parseGoogleAi({ items: [{ type: 'ai_overview', references: [{ url: 'https://www.heyrupert.com/pricing/', domain: 'www.heyrupert.com' }] }] }, 'heyrupert.com', [], { mode: 'ai_mode' })
  assert.deepEqual(resolved.citedUrls, ['https://www.heyrupert.com/pricing/'])
})
