import test from 'node:test'
import assert from 'node:assert/strict'
import { PASS_BUDGET, aiCost, aiEstimate, botHitsByPath, createBudget, missingColumn, neverSeen, normPath, normUrl, pageSignals, parseRobots, ranksLow, ranksTop, robotsBlocks, robotsVerdict, saveChecks, loadChecks, serpRead, trafficByPage } from '../lib/fan-out/checks.js'

test('addresses are normalized: lower-case host, no www, no query, no trailing slash', () => {
  assert.equal(normUrl('https://WWW.HeyRupert.com/Articles/X/?utm_source=a#top'), 'heyrupert.com/Articles/X')
  assert.equal(normUrl('https://heyrupert.com/'), 'heyrupert.com')
  assert.equal(normUrl('heyrupert.com/pricing/'), 'heyrupert.com/pricing')
  assert.equal(normUrl(''), '')
  assert.equal(normPath('https://heyrupert.com/pricing/?x=1'), '/pricing')
  assert.equal(normPath('https://heyrupert.com/'), '/')
  assert.equal(normPath('pricing'), '/pricing')
})

test('robots.txt: groups, the bot\'s own group over "*", the longest rule, Allow on a tie', () => {
  const groups = parseRobots([
    '# comment',
    'User-agent: *',
    'Disallow: /private/',
    'Allow: /private/open',
    '',
    'User-agent: GPTBot',
    'User-agent: OAI-SearchBot',
    'Disallow: /articles/',
    'Allow: /articles/public',
    'Disallow: /*.pdf$',
    'Sitemap: https://heyrupert.com/sitemap.xml',
  ].join('\n'))
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[1].agents, ['gptbot', 'oai-searchbot'])
  // OAI-SearchBot has its own group: "*" does not apply to it.
  assert.equal(robotsVerdict(groups, 'OAI-SearchBot', '/private/x').allowed, true)
  assert.equal(robotsVerdict(groups, 'OAI-SearchBot', '/articles/x').allowed, false)
  assert.equal(robotsVerdict(groups, 'OAI-SearchBot', '/articles/public-page').allowed, true)
  assert.equal(robotsVerdict(groups, 'OAI-SearchBot', '/files/a.pdf').allowed, false)
  // ChatGPT-User has no group of its own: "*" applies.
  const v = robotsVerdict(groups, 'ChatGPT-User', '/private/x')
  assert.deepEqual(v, { allowed: false, group: '*', rule: 'Disallow: /private/' })
  assert.equal(robotsVerdict(groups, 'ChatGPT-User', '/private/open').allowed, true)
  // A trailing slash on the page address does not escape a rule.
  assert.equal(robotsBlocks(groups, 'https://heyrupert.com/articles/x/').rule, 'Disallow: /articles/')
  assert.equal(robotsBlocks(groups, 'https://heyrupert.com/pricing'), null)
  // Allow wins a tie of the same length.
  assert.equal(robotsVerdict(parseRobots('User-agent: *\nDisallow: /a\nAllow: /a'), 'x', '/a').allowed, true)
  // An empty Disallow allows everything; no group at all allows everything.
  assert.equal(robotsVerdict(parseRobots('User-agent: *\nDisallow:'), 'OAI-SearchBot', '/x').allowed, true)
  assert.equal(robotsVerdict([], 'OAI-SearchBot', '/x').allowed, true)
  assert.equal(robotsVerdict(parseRobots('User-agent: *\nDisallow: /'), 'OAI-SearchBot', '/').allowed, false)
})

test('the budget of a pass stops paid calls past its limit, counting what the pass already spent', () => {
  assert.equal(PASS_BUDGET, 10)
  const b = createBudget({ limit: 10, spent: 9.5 })
  assert.equal(b.can(0.3), true)
  b.add(0.3, 'serp')
  assert.equal(b.can(0.3), false) // 9.8 + 0.3 > 10
  assert.equal(b.over, true)
  assert.equal(b.skipped, 1)
  assert.equal(b.total, 9.8)
  assert.equal(b.used, 0.3)
  assert.deepEqual(b.by, { serp: 0.3, render: 0, ai: 0 })
  assert.equal(b.can(0.2), true)
  // An unusable limit falls back to the default.
  assert.equal(createBudget({ limit: 0 }).limit, 10)
  assert.equal(aiCost({ input_tokens: 1_000_000, output_tokens: 100_000 }), 4.5)
  assert.ok(aiEstimate('x'.repeat(35_000), 2000) > 0.05)
})

test('a rank check reply: our best position and page, and the first three results', () => {
  const r = serpRead({ items: [
    { type: 'organic', rank_group: 1, url: 'https://openvc.app/', title: 'OpenVC', domain: 'openvc.app' },
    { type: 'paid', rank_group: 1, url: 'https://ads.example/', domain: 'ads.example' },
    { type: 'organic', rank_group: 2, url: 'https://www.seedtable.example/x', domain: 'www.seedtable.example' },
    { type: 'organic', rank_group: 3, url: 'https://foundersuite.com/', domain: 'foundersuite.com' },
    { type: 'organic', rank_group: 12, url: 'https://www.heyrupert.com/investor-outreach-services', domain: 'www.heyrupert.com' },
  ] }, ['heyrupert.com'])
  assert.deepEqual(r.ours, { position: 12, url: 'https://www.heyrupert.com/investor-outreach-services' })
  assert.deepEqual(r.top3.map((x) => x.position), [1, 2, 3])
  assert.equal(r.top3[1].domain, 'seedtable.example')
  assert.equal(serpRead({ items: [] }, ['heyrupert.com']).ours, null)
  const low = { google: { ok: true, ours: { position: 12 } }, bing: { ok: true, ours: null } }
  assert.equal(ranksLow(low), true)
  assert.equal(ranksTop(low), false)
  const top = { google: { ok: true, ours: { position: 12 } }, bing: { ok: true, ours: { position: 4 } } }
  assert.equal(ranksTop(top), true)
  assert.equal(ranksLow(top), false)
  // One engine not checked: not "low".
  assert.equal(ranksLow({ google: { ok: true, ours: null }, bing: { ok: false } }), false)
})

test('Google and Bing data by page, bot hits by path, and "never crawled"', () => {
  const traffic = trafficByPage([
    { source: 'gsc', page: 'https://heyrupert.com/pricing/', clicks: 3, impressions: 100 },
    { source: 'gsc', page: 'https://www.heyrupert.com/pricing', clicks: 9, impressions: 150 },
    { source: 'bing', page: 'https://heyrupert.com/pricing', clicks: 0, impressions: 7 },
    { source: 'ga', page: 'https://heyrupert.com/pricing', clicks: 99, impressions: 99 },
  ])
  assert.deepEqual(traffic.gsc['heyrupert.com/pricing'], { clicks: 12, impressions: 250 })
  const hits = botHitsByPath([{ bot: 'OAI-SearchBot', path: '/pricing/', hits: 2 }, { bot: 'bingbot', path: '/pricing', hits: 5 }, { bot: 'Googlebot', path: '/pricing', hits: 50 }])
  assert.deepEqual(hits['/pricing'], { 'OAI-SearchBot': 2, Bingbot: 5 })
  const s = pageSignals('https://heyrupert.com/pricing', traffic, hits)
  assert.deepEqual(s, { clicks: 12, impressions: 250, bing_impressions: 7, bingbot: 5, oai: 2, chatgpt_user: 0 })
  assert.equal(neverSeen(s), false)
  assert.equal(neverSeen(pageSignals('https://heyrupert.com/new', traffic, hits)), true)
})

test('the checks column is optional: before migration 109 nothing is read or written, and nothing fails', async () => {
  const missing = { code: '42703', message: 'column fo_scenario_runs.checks does not exist' }
  assert.equal(missingColumn(missing), true)
  assert.equal(missingColumn({ code: '23505' }), false)
  const supabase = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: missing }) }) }), update: () => { throw new Error('must not write') } }) }
  assert.deepEqual(await loadChecks(supabase, 'r'), { checks: {}, missing: true })
  assert.equal(await saveChecks(supabase, 'r', { serp: {} }), false)
})
