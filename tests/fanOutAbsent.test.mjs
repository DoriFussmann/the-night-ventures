// The company's own pages (its captures and its sitemap), the page on the subject of a search, and the sitemap reader.
// (The reading "should have been named" of the outcomes model was replaced by the diagnosis by rung: fanOutDiagnosis.)
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS } from '../lib/fan-out/core.js'
import { readSitemap, sitemapLocs } from '../lib/fan-out/pages.js'
import { ON_SUBJECT_MIN, onSubject, ownInventory, urlKey } from '../lib/fan-out/results.js'

const OWN = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
const page = (url, title = '') => ({ url, domain: new URL(url).hostname, title })
const ARTICLE = page('https://www.heyrupert.com/articles/best-investor-outreach-services', 'Best investor outreach services')
const PRICING = page('https://www.heyrupert.com/pricing', 'Pricing')
const OPENVC_HOME = page('https://openvc.app/', 'OpenVC')
const OPTIONS_SEARCH = 'best investor outreach services for seed founders'
const TOPIC_SEARCH = 'investor database for founders'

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

test('"named, behind": a point must be about what the brand is, offers or has proven, not how ChatGPT ranks it', () => {
  const t = DEFAULT_SETTINGS.prompt_behind
  assert.ok(t.includes('A point must be about what the brand IS, OFFERS or HAS PROVEN; that ChatGPT ranks, recommends, shortlists or lists the brand is not a point.'))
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
