import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LETTER_CATEGORY,
  LETTER_LIMITS,
  LETTER_MESSAGES,
  LETTER_SOURCE,
  MAX_PAYLOAD_BYTES,
  REPLACE_CLEARS,
  allowedLetterSource,
  apexOfDomain,
  buildLetterBody,
  convertInternalLinks,
  fetchLetter,
  letterProblems,
  companyPillars,
  letterPillarFields,
  pillarWords,
  suggestPillar,
  withoutImageInProgress,
  shortAnswerOfBody,
  letterSectionHeadings,
  letterSceneRequest,
  recentScenes,
  sceneHeroSource,
  canMakeLetterImage,
  tempHeroName,
  SLUG_RE,
  addBusy,
  removeBusy,
  PILLAR_FIELD_WEIGHTS,
  letterPublishBlockers,
  badSiteLinks,
  readCappedText,
  replaceDecision,
  replacementPatch,
  unsafeMarkup,
  yamlUnsafeValue,
  letterToArticleRow,
  parseLetterPayload,
} from '../src/pages/tools/articles/letterImport.js'
import { WTS_END, WTS_START, replaceWtsSection } from '../lib/article-updates/wts.js'
import { shortAnswerErrors } from '../lib/generate-article/shortAnswer.js'
import { isLetterRow, withoutLetters } from '../lib/letters.js'
import { heroSceneBody } from '../src/pages/tools/articleGeneration/sceneHeroBody.js'
import { loadGeneratedArticles, serializeTree } from '../lib/seo-advisor/pillars.js'
import { buildClusterModel, buildClusterIssues } from '../lib/audit/checks/clusters.js'

const DOMAIN = 'heyrupert.com'
const EXPORT = 'https://www.heyrupert.com/api/newsletter/export?t=abc123_XYZ-9'

const words = (n, w = 'word') => Array.from({ length: n }, () => w).join(' ')

function goodLetter(overrides = {}) {
  return {
    title: 'Investor Updates That Get Read: What Founders Should Send', // 58
    description: 'A plain guide to monthly investor updates: what to include, how long to make them, and how to turn a routine email into follow-on interest today.',
    slug: 'investor-updates-that-get-read',
    short_answer: words(70, 'answer'),
    body_md: '## Why updates matter\n\nUpdates keep investors close. See [our guide](https://www.heyrupert.com/articles/how-to-find-investors/) and [the list](https://www.heyrupert.com/articles/angel-list/).',
    key_takeaways: ['Send monthly.', '- Keep it short.', 'Ask for one thing.'],
    where_things_stand: 'Recent reporting indicates that founders send fewer updates in 2026. Investors still read them.',
    faqs: [
      { question: 'How long should an update be?', answer: 'One screen.' },
      { question: 'When should I send it?', answer: 'The first week of the month.' },
    ],
    target_keyword: 'investor updates',
    keywords: ['investor updates', 'monthly update'],
    tags: ['Fundraising', 'Investors', 'Updates', 'Founders'],
    internal_links: [
      { url: 'https://www.heyrupert.com/articles/how-to-find-investors/', anchor: 'find investors' },
      { url: 'https://heyrupert.com/articles/angel-list', anchor: 'angel list' },
      { url: 'https://www.heyrupert.com/pricing/', anchor: 'pricing' },
      { url: 'https://evil.example/articles/x/', anchor: 'elsewhere' },
      { url: 'https://www.heyrupert.com/articles/how-to-find-investors/', anchor: 'duplicate' },
      { url: 'https://www.heyrupert.com/articles/investor-updates-that-get-read/', anchor: 'itself' },
      { url: 'https://www.heyrupert.com/articles/no-anchor/', anchor: '' },
    ],
    external_links: [
      { label: 'Carta data', url: 'https://carta.com/data/' },
      { label: '', url: 'https://nvca.org/' },
    ],
    date: '2026-12-04',
    issue_id: 'issue-42',
    ...overrides,
  }
}

const payload = (letter = goodLetter(), extra = {}) => ({ version: 1, letter, ...extra })

function rowFor(letter = goodLetter()) {
  const parsed = parseLetterPayload(payload(letter))
  assert.ok(parsed.ok, parsed.error)
  return letterToArticleRow(parsed.letter, { companyId: 'c1', today: '2026-12-05', author: 'dori-fussmann', domain: DOMAIN, now: '2026-12-05T10:00:00.000Z' })
}

// ---------------------------------------------------------------------------

test('allowedLetterSource: only https on the company domain or www, the exact path, and t alone', () => {
  assert.equal(allowedLetterSource(EXPORT, DOMAIN), true)
  assert.equal(allowedLetterSource('https://heyrupert.com/api/newsletter/export?t=abc', DOMAIN), true)
  assert.equal(allowedLetterSource(EXPORT, { domain: 'https://www.heyrupert.com/' }), true)
  assert.equal(allowedLetterSource(EXPORT, 'HeyRupert.com'), true)
  const no = [
    'http://www.heyrupert.com/api/newsletter/export?t=abc', // http
    'https://evil.example/api/newsletter/export?t=abc', // other host
    'https://heyrupert.com.evil.example/api/newsletter/export?t=abc', // suffix trick
    'https://evilheyrupert.com/api/newsletter/export?t=abc',
    'https://app.heyrupert.com/api/newsletter/export?t=abc', // other subdomain
    'https://www.heyrupert.com/api/newsletter/export/x?t=abc', // extra path
    'https://www.heyrupert.com/api/newsletter/export/?t=abc',
    'https://www.heyrupert.com/api/newsletter/exports?t=abc',
    'https://user:pw@www.heyrupert.com/api/newsletter/export?t=abc', // userinfo
    'https://user@www.heyrupert.com/api/newsletter/export?t=abc',
    'https://www.heyrupert.com:8443/api/newsletter/export?t=abc', // port
    'https://www.heyrupert.com/api/newsletter/export', // missing token
    'https://www.heyrupert.com/api/newsletter/export?t=', // empty token
    'https://www.heyrupert.com/api/newsletter/export?t=abc&next=https://evil.example', // other parameter
    'https://www.heyrupert.com/api/newsletter/export?t=abc&t=def', // t twice
    'https://www.heyrupert.com/api/newsletter/export?t=a%20b', // odd token
    'https://www.heyrupert.com/api/newsletter/export?t=abc#frag', // fragment
    'https://www.heyrupert.com\\@evil.example/api/newsletter/export?t=abc', // backslash
    ' https://www.heyrupert.com/api/newsletter/export?t=abc',
    'javascript:alert(1)',
    '',
    null,
  ]
  for (const url of no) assert.equal(allowedLetterSource(url, DOMAIN), false, String(url))
  // No domain stored, or a junk one: nothing is allowed.
  assert.equal(allowedLetterSource(EXPORT, ''), false)
  assert.equal(allowedLetterSource(EXPORT, null), false)
  assert.equal(allowedLetterSource(EXPORT, 'not a domain'), false)
  assert.equal(apexOfDomain('https://www.HeyRupert.com/articles/'), 'heyrupert.com')
})

test('parseLetterPayload: refuses an unknown version, a missing letter, wrong types, oversize fields and script markup', () => {
  assert.ok(parseLetterPayload(payload()).ok)
  const bad = (data, re) => {
    const r = parseLetterPayload(data)
    assert.equal(r.ok, false, JSON.stringify(data).slice(0, 80))
    if (re) assert.match(r.error, re)
  }
  bad(payload(goodLetter(), { version: 2 }), /version/)
  bad({ letter: goodLetter() }, /version/)
  bad({ version: '1', letter: goodLetter() }, /version/)
  bad(null)
  bad([])
  bad({ version: 1 }, /letter is missing/)
  bad({ version: 1, letter: 'text' }, /letter is missing/)
  bad(payload(goodLetter({ title: 42 })), /title is not text/)
  bad(payload(goodLetter({ title: '  ' })), /title is empty/)
  bad(payload(goodLetter({ slug: undefined })), /slug is missing/)
  bad(payload(goodLetter({ body_md: '' })), /body_md/)
  bad(payload(goodLetter({ tags: 'a,b' })), /tags is not a list/)
  bad(payload(goodLetter({ tags: ['a', 3] })), /tags item 2/)
  bad(payload(goodLetter({ faqs: [['q', 'a']] })), /faqs item 1 is not an object/)
  bad(payload(goodLetter({ faqs: [{ question: 'q', answer: { x: 1 } }] })), /answer is not text/)
  bad(payload(goodLetter({ internal_links: [{ url: 5, anchor: 'a' }] })), /internal_links item 1 url/)
  bad(payload(goodLetter({ date: '04/12/2026' })), /date/)
  bad(payload(goodLetter({ title: 'x'.repeat(LETTER_LIMITS.title + 1) })), /too long/)
  bad(payload(goodLetter({ body_md: 'x'.repeat(LETTER_LIMITS.body_md + 1) })), /too long/)
  bad(payload(goodLetter({ tags: Array.from({ length: LETTER_LIMITS.tags + 1 }, (_, i) => `t${i}`) })), /at most/)
  bad(payload(goodLetter({ body_md: 'Hello <script>alert(1)</script>' })), /raw HTML/)
  bad(payload(goodLetter({ body_md: '[x](javascript:alert(1))' })), /script/)
  bad(payload(goodLetter({ short_answer: '<iframe src="https://x"></iframe>' })), /raw HTML/)

  // Unknown fields ignored; optional fields default.
  const r = parseLetterPayload({ version: 1, extra: true, letter: { title: 'AB', slug: 's', body_md: 'Text', other: 1 } })
  assert.ok(r.ok)
  assert.equal(r.letter.title, 'AB')
  assert.deepEqual(r.letter.tags, [])
  assert.deepEqual(r.letter.faqs, [])
  assert.equal(r.letter.where_things_stand, '')
  assert.equal('other' in r.letter, false)
})

test('letterToArticleRow: the row shape of a drafted flex article in Letters, with source letter', () => {
  const row = rowFor()
  assert.equal(row.company_id, 'c1')
  assert.equal(row.type, 'flex')
  assert.equal(row.source, LETTER_SOURCE)
  assert.equal(row.source, 'letter')
  assert.equal(row.category, LETTER_CATEGORY)
  assert.equal(row.status, 'drafted')
  assert.equal(row.draft, true)
  assert.equal(row.h1, row.title)
  assert.equal(row.slug, 'investor-updates-that-get-read')
  assert.equal(row.date, '2026-12-04')
  assert.equal(row.updated_date, '2026-12-04')
  assert.equal(row.author, 'dori-fussmann')
  // No pillar chosen: no pillar, but still a supporting article (never read as a pillar article).
  assert.equal(row.pillar_keyword, '')
  assert.equal(row.supporting_keyword, 'investor updates')
  assert.equal(row.target_keyword, 'investor updates')
  assert.deepEqual(row.keywords, ['investor updates', 'monthly update'])
  assert.deepEqual(row.tags, ['Fundraising', 'Investors', 'Updates', 'Founders'])
  assert.equal(row.faqs.length, 2)
  assert.deepEqual(row.where_things_stand_sources, [])
  assert.ok(row.image_alt.length >= 10 && row.image_alt.includes(row.title))
  assert.equal(row.updated_at, '2026-12-05T10:00:00.000Z')
  // Same keys as buildGeneratedArticleRow (plus source), nothing else.
  const keys = ['company_id', 'pillar_keyword', 'supporting_keyword', 'type', 'target_keyword', 'status', 'title', 'h1', 'description', 'slug', 'date', 'updated_date', 'author', 'category', 'tags', 'image_alt', 'keywords', 'draft', 'internal_links', 'external_links', 'faqs', 'body', 'where_things_stand_sources', 'updated_at', 'source']
  assert.deepEqual(Object.keys(row).sort(), keys.sort())
  // No letter date: today.
  assert.equal(rowFor(goodLetter({ date: '' })).date, '2026-12-05')
})

test('letterToArticleRow: internal links become slugs of this site\'s articles; external links get addedAt', () => {
  const row = rowFor()
  assert.deepEqual(row.internal_links, [
    { slug: 'how-to-find-investors', anchor: 'find investors' },
    { slug: 'angel-list', anchor: 'angel list' },
  ])
  assert.deepEqual(row.external_links, [
    { label: 'Carta data', url: 'https://carta.com/data/', addedAt: '2026-12-04', kind: '' },
    { label: 'https://nvca.org/', url: 'https://nvca.org/', addedAt: '2026-12-04', kind: '' },
  ])
  // Query strings, other paths and nested paths are not articles.
  assert.deepEqual(
    convertInternalLinks(
      [
        { url: 'https://www.heyrupert.com/articles/a/?utm=1', anchor: 'a' },
        { url: 'https://www.heyrupert.com/articles/a/b/', anchor: 'b' },
        { url: 'https://www.heyrupert.com/articles/', anchor: 'c' },
        { url: '/articles/relative/', anchor: 'd' },
        { url: 'https://www.heyrupert.com/articles/Upper/', anchor: 'e' },
      ],
      { domain: DOMAIN }
    ),
    []
  )
  // Capped.
  const many = Array.from({ length: 80 }, (_, i) => ({ url: `https://www.heyrupert.com/articles/a${i}/`, anchor: `a${i}` }))
  assert.equal(convertInternalLinks(many, { domain: DOMAIN }).length, LETTER_LIMITS.internal_links)
})

test('the body: Short Answer, the letter, Where Things Stand between the wts.js markers, Key Takeaways', () => {
  const letter = goodLetter()
  const row = rowFor(letter)
  const body = row.body
  const wtsExpected = replaceWtsSection(`## Where Things Stand\n${WTS_START}\n${WTS_END}`, letter.where_things_stand).content
  assert.equal(
    body,
    `## The Short Answer\n\n${letter.short_answer}\n\n${letter.body_md}\n\n${wtsExpected}\n\n## Key Takeaways\n\n- Send monthly.\n- Keep it short.\n- Ask for one thing.\n`
  )
  assert.ok(body.includes(`## Where Things Stand\n${WTS_START}\n${letter.where_things_stand}\n${WTS_END}`))
  const order = ['## The Short Answer', '## Why updates matter', '## Where Things Stand', WTS_START, WTS_END, '## Key Takeaways'].map((t) => body.indexOf(t))
  assert.deepEqual([...order].sort((a, b) => a - b), order)
  assert.ok(order.every((i) => i >= 0))
  // The generator's own Short Answer check accepts it.
  assert.deepEqual(shortAnswerErrors(body), [])
  // A WTS update later finds exactly one pair of markers.
  assert.equal(replaceWtsSection(body, 'New paragraph.').ok, true)
  // Empty parts are left out.
  const bare = buildLetterBody({ body_md: 'Just text.' })
  assert.equal(bare, 'Just text.\n')
})

const PUBLISHED = ['how-to-find-investors', 'angel-list']
const OPTS = { domain: 'https://www.heyrupert.com/', publishedSlugs: PUBLISHED }

test('letterProblems: a letter that meets the rules has none, blocking or advisory', () => {
  assert.deepEqual(letterProblems(rowFor(), OPTS), { blocking: [], advisory: [] })
})

test('letterProblems: each rule', () => {
  // kind: 'blocking' | 'advisory'
  const has = (row, re, kind = 'blocking', opts = OPTS) => {
    const result = letterProblems(row, opts)
    assert.ok(result[kind].some((p) => re.test(p)), `${re} not in ${kind}: ${JSON.stringify(result)}`)
  }
  has(rowFor(goodLetter({ title: 'Too short a title' })), /title is 17 characters\. It must be 55 to 60/)
  has(rowFor(goodLetter({ title: 'x'.repeat(61) })), /title is 61 characters/)
  has(rowFor(goodLetter({ description: 'Short.' })), /description is 6 characters\. It must be 140 to 160/)
  has(rowFor(goodLetter({ tags: ['a', 'b', 'c'] })), /are 3 tags\. It needs 4 to 6/)
  has(rowFor(goodLetter({ tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })), /are 7 tags/)
  has({ ...rowFor(), slug: 'Bad_Slug' }, /lower-case letters, numbers and single hyphens/)
  has({ ...rowFor(), body: '' }, /no text/)
  has({ ...rowFor(), image_alt: 'short' }, /alt text/)
  has({ ...rowFor(), date: '' }, /date/)
  has(rowFor(goodLetter({ short_answer: '' })), /should open with "The Short Answer"/, 'advisory')
  has(rowFor(goodLetter({ short_answer: words(120) })), /Short Answer is 120 words/, 'advisory')
  has(rowFor(goodLetter({ body_md: '## The Short Answer\n\nAgain.' })), /should open with "The Short Answer"/, 'advisory')
  has(rowFor(goodLetter({ where_things_stand: '' })), /Where Things Stand section is missing/)
  has({ ...rowFor(), body: rowFor().body + `\n${WTS_START}\n` }, /markers must appear once each \(found 2 start, 1 end\)/)
  has({ ...rowFor(), body: rowFor().body.replace(/(<!-- WHERE-THINGS-STAND:START -->\n)[^\n]+\n/, '$1') }, /Where Things Stand section is empty/, 'advisory')
  has(rowFor(goodLetter({ key_takeaways: [] })), /Key Takeaways section is missing/)
  has(rowFor(goodLetter({ key_takeaways: ['One.', 'Two.'] })), /Key Takeaways has 2 points\. It needs 3 to 5/, 'advisory')
  has(rowFor(goodLetter({ key_takeaways: ['1', '2', '3', '4', '5', '6'] })), /has 6 points/, 'advisory')
  has(rowFor(goodLetter({ body_md: 'Text\n\n## Key Takeaways\n\n- a' })), /appears 2 times/)
  has(rowFor(goodLetter({ faqs: [{ question: 'Q?', answer: 'A.' }] })), /is 1 FAQ\. It needs 2 to 4/, 'advisory')
  has(rowFor(goodLetter({ faqs: [{ question: 'Q?', answer: '' }, { question: 'Q2?', answer: 'A.' }] })), /FAQ 1 has no answer/, 'advisory')
  has(rowFor(), /https:\/\/www\.heyrupert\.com\/articles\/angel-list\/.*does not exist/, 'blocking', { domain: DOMAIN, publishedSlugs: ['how-to-find-investors'] })
})

// ---------------------------------------------------------------------------

function fakeFetch({ status = 200, body = JSON.stringify(payload()), throws, hang } = {}) {
  const calls = []
  const impl = (url, init) => {
    calls.push({ url, init })
    if (throws) return Promise.reject(throws)
    if (hang) {
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })
    }
    return Promise.resolve({ status, ok: status >= 200 && status < 300, text: () => Promise.resolve(body) })
  }
  return { impl, calls }
}

test('fetchLetter: no cookies, no redirects; plain errors for expired, network, timeout, server and wrong shape', async () => {
  const ok = fakeFetch()
  const letter = await fetchLetter(EXPORT, { fetchImpl: ok.impl })
  assert.equal(letter.slug, 'investor-updates-that-get-read')
  assert.equal(ok.calls[0].init.credentials, 'omit')
  assert.equal(ok.calls[0].init.redirect, 'error')
  assert.equal(ok.calls[0].init.method, 'GET')

  const rejects = async (opts, kind, message) => {
    await assert.rejects(fetchLetter(EXPORT, { fetchImpl: fakeFetch(opts).impl, timeoutMs: 30 }), (err) => {
      assert.equal(err.kind, kind)
      if (message) assert.equal(err.message, message)
      return true
    })
  }
  await rejects({ status: 410, body: JSON.stringify({ error: 'expired' }) }, 'expired', LETTER_MESSAGES.expired)
  await rejects({ status: 404, body: 'not json' }, 'expired', LETTER_MESSAGES.expired)
  await rejects({ status: 500, body: '' }, 'server', LETTER_MESSAGES.server)
  await rejects({ throws: new TypeError('Failed to fetch') }, 'network', LETTER_MESSAGES.network)
  await rejects({ hang: true }, 'timeout', LETTER_MESSAGES.timeout)
  await rejects({ body: '<html>' }, 'shape')
  await rejects({ body: JSON.stringify(payload(goodLetter(), { version: 9 })) }, 'shape')
  await rejects({ body: ' '.repeat(MAX_PAYLOAD_BYTES + 1) }, 'shape')
})

// ---------------------------------------------------------------------------
// Review fixes

const refused = (letter, re) => {
  const r = parseLetterPayload(payload(letter))
  assert.equal(r.ok, false, `accepted: ${JSON.stringify(letter).slice(0, 120)}`)
  if (re) assert.match(r.error, re)
}
const accepted = (letter) => {
  const r = parseLetterPayload(payload(letter))
  assert.ok(r.ok, r.error)
  return r.letter
}

test('M1: the slug must match the generator rule, or the letter is refused and nothing can be built from it', () => {
  for (const slug of ['ok\nrobots: noindex', 'Good-Slug', '../../etc/passwd', 'a/b', 'a--b', '-a', 'a-', 'a_b', 'a b', 'a.md', 'é', 'x'.repeat(LETTER_LIMITS.slug + 1)]) {
    refused(goodLetter({ slug }))
  }
  accepted(goodLetter({ slug: 'a1-b2-c3' }))
  assert.throws(() => letterToArticleRow({ ...goodLetter(), slug: '../x' }, { companyId: 'c1' }), /not valid/)
})

test('M1: line breaks and control characters are refused in every single-line field', () => {
  const nl = 'x\ny'
  refused(goodLetter({ title: nl }), /title contains a line break/)
  refused(goodLetter({ description: 'a\u0000b' }), /description/)
  refused(goodLetter({ target_keyword: 'a\rb' }), /target_keyword/)
  refused(goodLetter({ tags: ['Fundraising', 'a\tb', 'c', 'd'] }), /tags item 2/)
  refused(goodLetter({ keywords: ['a b'] }), /keywords item 1/)
  refused(goodLetter({ faqs: [{ question: 'Q\nrobots: x', answer: 'A' }] }), /question/)
  refused(goodLetter({ external_links: [{ label: 'L\nx', url: 'https://a.example/' }] }), /label/)
  refused(goodLetter({ internal_links: [{ url: 'https://www.heyrupert.com/articles/a/', anchor: 'a\nb' }] }), /anchor/)
  refused(goodLetter({ key_takeaways: ['one\ntwo', 'b', 'c'] }), /key_takeaways item 1/)
  // Multi-line fields keep newlines (CRLF normalised) but not other control characters.
  assert.equal(accepted(goodLetter({ body_md: 'One\r\n\r\nTwo' })).body_md, 'One\n\nTwo')
  refused(goodLetter({ body_md: 'One\u0007Two' }), /control character/)
  assert.ok(accepted(goodLetter({ faqs: [{ question: 'Q?', answer: 'Line one.\nLine two.' }, { question: 'Q2?', answer: 'A.' }] })))
})

test('S1: raw HTML, entities and script/data schemes are refused in every field; a plain "<" is text', () => {
  const bodies = [
    '<div>x</div>', '</p>', '<!-- note -->', '<!DOCTYPE html>', '<img src=x onerror=alert(1)>', 'see <a href="https://x">x</a>',
    'a &#106;avascript b', '&#x6A;', 'java&colon;script', 'x &Tab; y', '&NewLine;',
    'javascript:alert(1)', 'JaVaScRiPt :alert(1)', 'java script:alert(1)', 'java\tscript:alert(1)', 'vbscript:msgbox', 'data:text/html;base64,xx',
    '[x](javascript:alert(1))', '[x](mailto:a@b.c)', '![i](data:image/png;base64,xx)', '[x](//evil.example/)', '[x](ftp://a.example/)', '[ref]: javascript:alert(1)',
  ]
  for (const body_md of bodies) refused(goodLetter({ body_md }))
  refused(goodLetter({ tags: ['<b>', 'b', 'c', 'd'] }))
  refused(goodLetter({ keywords: ['javascript:x'] }))
  refused(goodLetter({ target_keyword: '<script>' }), /raw HTML/)
  refused(goodLetter({ title: 'Read &#60;this&#62;' }), /entity/)
  refused(goodLetter({ external_links: [{ label: 'x', url: 'data:text/html,hi' }] }))
  // Plain text that only looks close.
  for (const body_md of ['Rounds < $2M close fast.', 'Teams of <5 people.', 'a < b and c > d', 'The data: three rounds.', 'Use [the guide](https://example.com/guide) and [this](https://www.heyrupert.com/articles/angel-list/).', 'A & B', 'R&D']) {
    accepted(goodLetter({ body_md }))
  }
  assert.equal(unsafeMarkup('5 < 6'), '')
})

test('S2: section markers in any field are refused', () => {
  refused(goodLetter({ body_md: `Text\n${WTS_START}\nx\n${WTS_END}` }), /section marker/)
  refused(goodLetter({ where_things_stand: 'WHERE-THINGS-STAND:END' }), /section marker/)
  refused(goodLetter({ short_answer: '<!-- CMS-INTERNAL:START -->' }), /section marker/)
  refused(goodLetter({ key_takeaways: ['A CMS-INTERNAL:END b', 'b', 'c'] }), /section marker/)
  refused(goodLetter({ faqs: [{ question: 'q', answer: 'where-things-stand' }] }), /section marker/)
})

test('S3: tags and keywords must be plain words; YAML-unsafe values are blocking problems', () => {
  for (const tag of ['- list', "'quoted", '"q"', '~', 'null', 'True', 'false', '2026', '1e3', '[a]', '{a}', '&a', '*a', '!a', '|a', '>a', '%a', '@a', '`a`', 'a, b', 'a: b', 'Yes']) {
    refused(goodLetter({ tags: [tag, 'b', 'c', 'd'] }), /plain words|raw HTML/)
    refused(goodLetter({ keywords: [tag] }), /plain words|raw HTML/)
  }
  accepted(goodLetter({ tags: ['Seed round', 'B2B SaaS', 'Côte d', 'Series-A'] }))

  for (const v of ['2026', '1e3', '0x1F', '.5', '- item', "'quoted", '~', 'n', 'Y']) assert.equal(yamlUnsafeValue(v), true, v)
  // The serializer already quotes these, so they reach the site as text.
  for (const v of ['null', 'TRUE', 'yes', 'off']) assert.equal(yamlUnsafeValue(v), false, v)
  for (const v of ['How long should it be?', 'Rounds: what to know', '"Quoted" answer', '2026-12-05', 'Plain answer.', '-5% drop', '5 ways']) assert.equal(yamlUnsafeValue(v), false, v)

  const has = (row, re) => {
    const { blocking } = letterProblems(row, OPTS)
    assert.ok(blocking.some((p) => re.test(p)), `${re} not in ${JSON.stringify(blocking)}`)
  }
  has(rowFor(goodLetter({ faqs: [{ question: '2026', answer: 'A.' }, { question: 'Q?', answer: 'B.' }] })), /FAQ 1's question would not be read as text/)
  has(rowFor(goodLetter({ faqs: [{ question: '- Why not', answer: 'A.' }, { question: 'Q?', answer: '~' }] })), /FAQ 1's question, FAQ 2's answer/)
  has(rowFor(goodLetter({ target_keyword: '1e3' })), /target keyword/)
  has({ ...rowFor(), tags: ['a', 'b', 'c', '2026'] }, /plain words.*"2026"/)
  has({ ...rowFor(), keywords: ['ok', 'a: b'] }, /plain words.*"a: b"/)
  has({ ...rowFor(), external_links: [{ label: '2026', url: 'https://a.example/', addedAt: '2026-12-04' }] }, /link 1's label/i)
})

test('S4: problems split into blocking (site schema and build) and advisory (generator only)', () => {
  const { blocking, advisory } = letterProblems(rowFor(goodLetter({ title: 'Short', short_answer: words(20), faqs: [] })), OPTS)
  assert.ok(blocking.some((p) => /title is 5/.test(p)))
  assert.ok(!blocking.some((p) => /Short Answer|FAQ/.test(p)))
  assert.ok(advisory.some((p) => /Short Answer is 20 words/.test(p)))
  assert.ok(advisory.some((p) => /are 0 FAQs/.test(p)))
})

test('S4: the gate before a commit checks only letters, needs the domain, and returns the blocking list', () => {
  const good = rowFor()
  assert.deepEqual(letterPublishBlockers(good, OPTS), [])
  const bad = { ...good, title: 'Short' }
  assert.ok(letterPublishBlockers(bad, OPTS).some((p) => /title is 5/.test(p)))
  // Advisory problems do not block.
  assert.deepEqual(letterPublishBlockers({ ...good, faqs: [] }, OPTS), [])
  // Not a letter: never blocked here.
  assert.deepEqual(letterPublishBlockers({ ...bad, source: 'cluster' }, OPTS), [])
  // No domain: blocked with a reason.
  assert.match(letterPublishBlockers(good, { publishedSlugs: PUBLISHED })[0], /site address could not be loaded/)
  // An edit in the dialog that adds an H1 or HTML is caught.
  assert.ok(letterPublishBlockers({ ...good, body: `# Title\n\n${good.body}` }, OPTS).some((p) => /top-level heading/.test(p)))
  assert.ok(letterPublishBlockers({ ...good, body: `${good.body}\n<iframe src="x"></iframe>` }, OPTS).some((p) => /raw HTML/.test(p)))
})

test('S5: links to this site must be https://www.<domain>/articles/<slug>/ of a published article', () => {
  const body = [
    '[a](https://www.heyrupert.com/articles/angel-list/)', // ok
    '[b](/articles/angel-list/)', // relative
    '[c](https://heyrupert.com/articles/angel-list/)', // bare domain
    '[d](https://www.heyrupert.com/pricing/)', // other page
    '[e](https://www.heyrupert.com/articles/not-published/)', // unpublished
    '[f](https://www.heyrupert.com/articles/angel-list)', // no trailing slash
    '[g](http://www.heyrupert.com/articles/angel-list/)', // http
    '[h](https://www.heyrupert.com/articles/angel-list/?utm=1)', // query
    '[i](https://example.com/x)', // other site: fine
    '[j](#section)', // fragment: fine
    '[k](page.html)', // relative
    '```\n[l](/in-code/)\n```', // code: ignored
  ].join('\n')
  assert.deepEqual(badSiteLinks(body, { domain: 'https://www.heyrupert.com/', publishedSlugs: PUBLISHED }), [
    '/articles/angel-list/', 'https://heyrupert.com/articles/angel-list/', 'https://www.heyrupert.com/pricing/',
    'https://www.heyrupert.com/articles/not-published/', 'https://www.heyrupert.com/articles/angel-list',
    'http://www.heyrupert.com/articles/angel-list/', 'https://www.heyrupert.com/articles/angel-list/?utm=1', 'page.html',
  ])
  // No list of published articles: every article link is blocking.
  assert.deepEqual(badSiteLinks('[a](https://www.heyrupert.com/articles/angel-list/)', { domain: DOMAIN }), ['https://www.heyrupert.com/articles/angel-list/'])
  const { blocking } = letterProblems(rowFor(goodLetter({ body_md: 'See [x](/articles/angel-list/).' })), OPTS)
  assert.ok(blocking.some((p) => /not published articles at https:\/\/www\.heyrupert\.com\/articles\/<address>\/: \/articles\/angel-list\//.test(p)))
})

test('S5: an H1 in the body is blocking (#, setext, <h1> after an edit); ## and # inside code are not', () => {
  const blockingOf = (body_md) => letterProblems({ ...rowFor(), body: rowFor(goodLetter({ body_md })).body }, OPTS).blocking
  assert.ok(blockingOf('# A heading\n\nText').some((p) => /top-level heading/.test(p)))
  assert.ok(blockingOf('A heading\n===\n\nText').some((p) => /top-level heading/.test(p)))
  assert.ok(letterProblems({ ...rowFor(), body: rowFor().body + '\n<h1>x</h1>' }, OPTS).blocking.some((p) => /top-level heading/.test(p)))
  assert.ok(!blockingOf('## Fine\n\n```\n# comment\n```').some((p) => /top-level heading/.test(p)))
})

test('M2: replacing an existing draft only when it is a plain earlier import of a letter', () => {
  const draft = { id: 'd1', status: 'drafted', source: 'letter', hero_storage_path: null, hero_source: null, published_url: null, published_at: null, last_synced_at: null }
  assert.deepEqual(replaceDecision(draft), { ok: true })
  assert.deepEqual(replaceDecision(null), { ok: true })
  assert.equal(replaceDecision({ ...draft, status: 'published' }).message, LETTER_MESSAGES.publishedTaken)
  assert.equal(replaceDecision({ ...draft, source: 'cluster' }).message, LETTER_MESSAGES.replaceNotLetter)
  assert.equal(replaceDecision({ ...draft, source: undefined }).message, LETTER_MESSAGES.replaceNotLetter)
  // An earlier import with its image may be replaced (the image is kept).
  assert.deepEqual(replaceDecision({ ...draft, hero_storage_path: 'c1/x.png', hero_source: { source: 'openai' } }), { ok: true })
  for (const patch of [{ published_url: 'https://x' }, { published_at: '2026-12-01T00:00:00Z' }, { last_synced_at: '2026-12-01T00:00:00Z' }]) {
    assert.equal(replaceDecision({ ...draft, ...patch }).message, LETTER_MESSAGES.replaceRefused, JSON.stringify(patch))
  }
  assert.equal(replaceDecision(draft, { scheduled: true }).message, LETTER_MESSAGES.replaceRefused)
  assert.equal(replaceDecision(draft, { briefed: true }).message, LETTER_MESSAGES.replaceRefused)
  assert.match(LETTER_MESSAGES.replaceRefused, /already scheduled, tied to a brief, or has been on the site/)
  // The update clears the old draft's image and live fields and keeps its company and slug.
  const patch = replacementPatch(rowFor())
  for (const [key, value] of Object.entries(REPLACE_CLEARS)) assert.equal(patch[key], value, key)
  assert.deepEqual(Object.keys(REPLACE_CLEARS).sort(), ['last_synced_at', 'published_at', 'published_url'])
  // The image columns are not in the update at all, so the earlier draft's image stays.
  assert.equal('hero_storage_path' in patch, false)
  assert.equal('hero_source' in patch, false)
  assert.equal('company_id' in patch, false)
  assert.equal('slug' in patch, false)
  assert.equal(patch.source, 'letter')
})

test('nit: the body is read with a byte cap; Content-Length over the cap stops before reading', async () => {
  let read = false
  await assert.rejects(
    readCappedText({ headers: { get: (h) => (h === 'content-length' ? '999999' : null) }, text: () => { read = true; return Promise.resolve('{}') } }, 1000),
    /too large/
  )
  assert.equal(read, false)

  // Streamed: stops and cancels once the count passes the cap.
  let cancelled = false
  let pulls = 0
  const chunk = new Uint8Array(400).fill(32)
  const stream = { getReader: () => ({ read: () => { pulls += 1; return Promise.resolve(pulls > 100 ? { done: true } : { done: false, value: chunk }) }, cancel: () => { cancelled = true; return Promise.resolve() } }) }
  await assert.rejects(readCappedText({ headers: { get: () => null }, body: stream }, 1000), /too large/)
  assert.equal(cancelled, true)
  assert.equal(pulls, 3)

  // Under the cap, multi-byte text decodes across chunks.
  const bytes = new TextEncoder().encode('{"a":"é€"}')
  const parts = [bytes.slice(0, 7), bytes.slice(7)]
  const small = { getReader: () => ({ read: () => Promise.resolve(parts.length ? { done: false, value: parts.shift() } : { done: true }), cancel: () => Promise.resolve() }) }
  assert.equal(await readCappedText({ headers: { get: () => '13' }, body: small }, 1000), '{"a":"é€"}')
  // No stream: the text is checked in bytes.
  await assert.rejects(readCappedText({ headers: { get: () => null }, text: () => Promise.resolve('é'.repeat(600)) }, 1000), /too large/)
})

// ---------------------------------------------------------------------------
// Related Pillar

test('pillar fields: stored like a generated cluster article, always supporting', () => {
  assert.deepEqual(letterPillarFields({ pillarKeyword: 'investor outreach', targetKeyword: 'investor updates', title: 'T' }), {
    pillar_keyword: 'investor outreach',
    supporting_keyword: 'investor updates',
  })
  // The "(no volume data)" marker is stripped from both, as saveGeneratedArticles does.
  assert.deepEqual(letterPillarFields({ pillarKeyword: 'pitch deck (no volume data)', targetKeyword: 'deck tips (No Volume Data)' }), {
    pillar_keyword: 'pitch deck',
    supporting_keyword: 'deck tips',
  })
  // No target keyword: the title; never empty, because an empty supporting_keyword means "the pillar article".
  assert.equal(letterPillarFields({ pillarKeyword: 'p', targetKeyword: '', title: 'A  letter' }).supporting_keyword, 'A letter')
  assert.equal(letterPillarFields({}).supporting_keyword, 'letter')
  assert.equal(letterPillarFields({}).pillar_keyword, '')

  const parsed = parseLetterPayload(payload())
  const row = letterToArticleRow(parsed.letter, { companyId: 'c1', domain: DOMAIN, pillarKeyword: 'investor outreach' })
  assert.equal(row.pillar_keyword, 'investor outreach')
  assert.equal(row.supporting_keyword, 'investor updates')
  // Articles.jsx isPillarArticle: !supporting_keyword. The letter is supporting.
  assert.ok(String(row.supporting_keyword).trim())
})

test('pillarWords: lower case, stop words out, plurals folded', () => {
  assert.deepEqual([...pillarWords('How to Find the Investors')], ['find', 'investor'])
  assert.deepEqual([...pillarWords('Companies, classes & boxes; pitches')], ['company', 'class', 'box', 'pitch'])
  assert.deepEqual([...pillarWords('business status analysis')], ['business', 'status', 'analysis'])
  assert.deepEqual([...pillarWords('')], [])
})

test('companyPillars: AEO Playbook topic names first, then the keyword map, then the library; published counts', () => {
  const libraryRows = [
    { pillar_keyword: 'investor outreach', status: 'published' },
    { pillar_keyword: 'investor outreach', status: 'published' },
    { pillar_keyword: 'investor outreach', status: 'drafted' },
    { pillar_keyword: 'pitch deck (no volume data)', status: 'published' },
    { pillar_keyword: '', status: 'published' },
  ]
  const aeo = [
    { name: 'Finding investors', topic_name: 'how to find investors' },
    { name: 'Investor outreach', topic_name: 'investor outreach' },
    { name: 'No topic yet', topic_name: '' },
    { name: 'Dup', topic_name: 'investor outreach' },
  ]
  assert.deepEqual(companyPillars({ aeoPillars: aeo, coveragePillars: [{ keyword: 'other' }], libraryRows }), [
    { keyword: 'how to find investors', label: 'how to find investors (Finding investors)', published: 0 },
    { keyword: 'investor outreach', label: 'investor outreach', published: 2 },
  ])
  assert.deepEqual(companyPillars({ aeoPillars: [], coveragePillars: [{ keyword: 'pitch deck (no volume data)' }, { keyword: 'x' }], libraryRows }).map((p) => [p.keyword, p.published]), [
    ['pitch deck', 1],
    ['x', 0],
  ])
  assert.deepEqual(companyPillars({ libraryRows }).map((p) => p.keyword), ['investor outreach', 'pitch deck'])
  assert.deepEqual(companyPillars({}), [])
})

test('suggestPillar: weighted word overlap (target keyword > keywords > tags > title), ties by published then name', () => {
  const pillars = [
    { keyword: 'how to find investors', published: 5 },
    { keyword: 'investor outreach', published: 3 },
    { keyword: 'startup funding stages', published: 1 },
    { keyword: 'pitch deck', published: 0 },
  ]
  // The fixture letter (target "investor updates") shares only "investor" with two pillars, equally:
  // the one with more published articles wins.
  assert.deepEqual(suggestPillar(goodLetter(), pillars), { keyword: 'how to find investors', score: 7.5 })
  assert.equal(suggestPillar({ ...goodLetter(), target_keyword: 'investor outreach emails' }, pillars).keyword, 'investor outreach')
  // The target keyword outweighs the title.
  assert.equal(suggestPillar({ target_keyword: 'pitch deck mistakes', title: 'Finding investors for your startup funding' }, pillars).keyword, 'pitch deck')
  assert.ok(PILLAR_FIELD_WEIGHTS.target_keyword > PILLAR_FIELD_WEIGHTS.keywords)
  assert.ok(PILLAR_FIELD_WEIGHTS.keywords > PILLAR_FIELD_WEIGHTS.tags && PILLAR_FIELD_WEIGHTS.tags > PILLAR_FIELD_WEIGHTS.title)
  // Keywords beat tags.
  assert.equal(suggestPillar({ keywords: ['funding stages'], tags: ['Pitch deck'] }, pillars).keyword, 'startup funding stages')
  // A tie on score goes to the pillar with more published articles, then alphabetically.
  const tied = [{ keyword: 'investor outreach', published: 1 }, { keyword: 'investor relations', published: 4 }]
  assert.equal(suggestPillar({ title: 'Investors' }, tied).keyword, 'investor relations')
  const tiedAlpha = [{ keyword: 'investor relations' }, { keyword: 'investor outreach' }]
  assert.equal(suggestPillar({ title: 'Investors' }, tiedAlpha).keyword, 'investor outreach')
  // Nothing in common: no suggestion (the CEO chooses).
  assert.equal(suggestPillar({ title: 'Weather report', tags: ['rain'] }, pillars), null)
  assert.equal(suggestPillar(goodLetter(), []), null)
})

// ---------------------------------------------------------------------------
// Second review of the pillar and image work

test('isLetterRow / withoutLetters: source letter, or category Letters for a row synced back without it', () => {
  assert.equal(isLetterRow({ source: 'letter' }), true)
  assert.equal(isLetterRow({ source: 'cluster', category: ' Letters ' }), true)
  assert.equal(isLetterRow({ source: 'cluster', category: 'letter' }), true)
  assert.equal(isLetterRow({ source: 'cluster', category: 'investor outreach' }), false)
  assert.equal(isLetterRow({ category: 7 }), false)
  assert.equal(isLetterRow(null), false)
  assert.deepEqual(withoutLetters([{ source: 'letter' }, { source: 'cluster', id: 1 }]), [{ source: 'cluster', id: 1 }])
  assert.deepEqual(withoutLetters(null), [])
})

test('S1: the SEO Advisor keyword tree never sees letters', async () => {
  let selected = ''
  const fake = {
    from: () => ({
      select(cols) {
        selected = cols
        return this
      },
      eq() {
        return Promise.resolve({
          data: [
            { pillar_keyword: 'investor outreach', supporting_keyword: 'investor updates', source: 'letter', category: 'Letters' },
            { pillar_keyword: 'investor outreach', supporting_keyword: 'cold email', source: 'cluster', category: 'investor outreach' },
            { pillar_keyword: 'investor outreach', supporting_keyword: 'warm intros', source: 'cluster', category: 'Letters' },
          ],
          error: null,
        })
      },
    }),
  }
  const rows = await loadGeneratedArticles(fake, 'c1')
  assert.match(selected, /source/)
  assert.match(selected, /category/)
  assert.deepEqual(rows, [{ pillar_keyword: 'investor outreach', supporting_keyword: 'cold email' }])
  // So a supporting keyword named like the letter's is not shown as drafted or locked.
  const map = [{ slug: 'investor-outreach', keyword: 'investor outreach', supporting: [{ slug: 'investor-updates', keyword: 'investor updates', plannedArticles: [] }] }]
  const tree = serializeTree(map, rows)
  assert.equal(tree[0].supporting[0].locked, false)
  // A pillar whose only article is a letter is not locked.
  const lettersOnly = await loadGeneratedArticles({ from: () => ({ select() { return this }, eq: () => Promise.resolve({ data: [{ pillar_keyword: 'pitch deck', supporting_keyword: 'x', source: 'letter' }], error: null }) }) }, 'c1')
  assert.equal(serializeTree([{ slug: 'pitch-deck', keyword: 'pitch deck', supporting: [] }], lettersOnly)[0].locked, false)
  // Had the letter been fed in, it would lock that keyword and its pillar.
  const withLetter = serializeTree(map, [{ pillar_keyword: 'investor outreach', supporting_keyword: 'investor updates' }])
  assert.equal(withLetter[0].supporting[0].locked, true)
})

test('S5: a published letter is not a member of any pillar cluster in the Clusters audit', () => {
  const pillars = [{ slug: 'investor-outreach', keyword: 'investor outreach', supporting: [] }]
  const base = { pillar_keyword: 'investor outreach', target_keyword: 'x', title: 'X' }
  const library = [
    { ...base, supporting_keyword: '', published_url: 'https://www.heyrupert.com/articles/pillar/', title: 'Pillar' },
    { ...base, supporting_keyword: 'cold email', published_url: 'https://www.heyrupert.com/articles/cold-email/' },
    { ...base, supporting_keyword: 'investor updates', published_url: 'https://www.heyrupert.com/articles/letter-1/', source: 'letter', category: 'Letters' },
    { ...base, supporting_keyword: 'weekly', published_url: 'https://www.heyrupert.com/articles/letter-2/', category: 'Letters' },
  ]
  const model = buildClusterModel(pillars, library)
  const urls = model.clusters.flatMap((c) => c.articles.map((a) => a.url))
  assert.deepEqual(urls, ['https://www.heyrupert.com/articles/cold-email/'])
  assert.equal(model.unclustered, 0)
  // And so no missing-link issue can name a letter.
  const issues = JSON.stringify(buildClusterIssues([], { model }))
  assert.ok(!/letter-1|letter-2/.test(issues))
})

test('S2: the bulk publish never takes the letter whose image is being made', () => {
  const rows = [{ id: 'a' }, { id: 'b' }]
  assert.deepEqual(withoutImageInProgress(rows, 'a'), [{ id: 'b' }])
  assert.deepEqual(withoutImageInProgress(rows, null), rows)
  assert.deepEqual(withoutImageInProgress(null, 'a'), [])
})

test('N2: a Related Pillar or supporting keyword YAML would misread is blocking', () => {
  const blockingOf = (row) => letterProblems(row, OPTS).blocking
  assert.ok(blockingOf({ ...rowFor(), pillar_keyword: "'quoted" }).some((p) => /Related Pillar "'quoted" would not be read as text.*Content Map/.test(p)))
  assert.ok(blockingOf({ ...rowFor(), pillar_keyword: '2026' }).some((p) => /Related Pillar "2026"/.test(p)))
  assert.ok(blockingOf({ ...rowFor(), supporting_keyword: '- list (no volume data)' }).some((p) => /supporting keyword would not be read as text/i.test(p)))
  assert.deepEqual(blockingOf({ ...rowFor(), pillar_keyword: 'investor outreach' }), [])
})

test('N3: companyPillars ignores names that are not text', () => {
  assert.deepEqual(
    companyPillars({ aeoPillars: [{ topic_name: 42, name: 'x' }, { topic_name: 'pitch deck', name: { a: 1 } }], libraryRows: [{ pillar_keyword: ['x'], status: 'published' }] }),
    [{ keyword: 'pitch deck', label: 'pitch deck', published: 0 }]
  )
})

// ---------------------------------------------------------------------------
// The art-director image for letters

test('shortAnswerOfBody: the first paragraph of The Short Answer section of a saved body', () => {
  const row = rowFor()
  assert.equal(shortAnswerOfBody(row.body), goodLetter().short_answer)
  assert.equal(shortAnswerOfBody('## The Short Answer\n\nLine one\nline two.\n\nSecond paragraph.\n\n## Next'), 'Line one line two.')
  assert.equal(shortAnswerOfBody('## The Short Answer\n## Next\n\nText'), '')
  assert.equal(shortAnswerOfBody('No section here.'), '')
  assert.equal(shortAnswerOfBody(''), '')
})

test('letterSectionHeadings: the body\'s own ## headings, without the three standard sections or code', () => {
  const row = rowFor(goodLetter({ body_md: '## Why updates matter\n\nText.\n\n### A sub point\n\n## What to send ##\n\n```\n## not a heading\n```\n\nMore.' }))
  assert.deepEqual(letterSectionHeadings(row.body), ['Why updates matter', 'What to send'])
  assert.deepEqual(letterSectionHeadings(''), [])
})

test('letterSceneRequest: title, description, the Short Answer as the angle, the section headings as the outline', () => {
  const row = rowFor()
  const fromBody = letterSceneRequest(row)
  assert.deepEqual(fromBody, {
    title: row.title,
    description: row.description,
    angle: goodLetter().short_answer,
    outline: [{ heading: 'Why updates matter' }],
  })
  // While the payload is in memory its short_answer is used.
  assert.equal(letterSceneRequest(row, { shortAnswer: '  The payload\'s answer. ' }).angle, "The payload's answer.")
  // makeHero sends outline headings as `headings`.
  assert.deepEqual(fromBody.outline.map((s) => s.heading), ['Why updates matter'])
  assert.deepEqual(letterSceneRequest({}), { title: '', description: '', angle: '', outline: [] })
})

test('recentScenes: distinct scenes of recent images, newest first, at most 6, not this row\'s', () => {
  const rows = [
    { id: 'self', hero_source: { scene: 'Own scene' } },
    { id: 'a', hero_source: { scene: 'A desk with a term sheet' } },
    { id: 'b', hero_source: { scene: '  A desk   with a term sheet ' } },
    { id: 'c', hero_source: { source: 'unsplash', sourceId: '1' } },
    { id: 'd', hero_source: null },
    ...Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, hero_source: { scene: `Scene ${i}` } })),
  ]
  assert.deepEqual(recentScenes(rows, { excludeId: 'self' }), ['A desk with a term sheet', 'Scene 0', 'Scene 1', 'Scene 2', 'Scene 3', 'Scene 4'])
  assert.deepEqual(recentScenes(rows, { excludeId: 'self', max: 2 }), ['A desk with a term sheet', 'Scene 0'])
  assert.deepEqual(recentScenes(null), [])
})

test('sceneHeroSource: the hero_source AEO Generation writes for a scene image', () => {
  assert.deepEqual(sceneHeroSource('A notebook open to a funnel', ''), { source: 'openai', sourceId: null, attribution: null, scene: 'A notebook open to a funnel', note: null })
  assert.deepEqual(sceneHeroSource('S', ' morning light '), { source: 'openai', sourceId: null, attribution: null, scene: 'S', note: 'morning light' })
})

test('canMakeLetterImage: draft letters only', () => {
  assert.equal(canMakeLetterImage({ id: '1', source: 'letter', status: 'drafted' }), true)
  assert.equal(canMakeLetterImage({ id: '1', source: 'letter', status: 'published' }), false)
  assert.equal(canMakeLetterImage({ id: '1', source: 'cluster', status: 'drafted' }), false)
  assert.equal(canMakeLetterImage({ source: 'letter' }), false)
  assert.equal(canMakeLetterImage(null), false)
})

// ---------------------------------------------------------------------------
// Review of the art-director image

test('heroSceneBody: the body makeHero sends; no avoid key when the list is empty', () => {
  const base = { title: 'T', description: 'D', angle: 'A', outline: [{ heading: 'One' }, { heading: '' }, { heading: 'Two' }], imageStyle: 'S', note: 'N' }
  const body = heroSceneBody(base)
  assert.deepEqual(body, { title: 'T', description: 'D', angle: 'A', headings: ['One', 'Two'], imageStyle: 'S', note: 'N' })
  assert.equal('avoid' in body, false)
  // The keys and their order are exactly AEO Generation's request before the move.
  assert.deepEqual(Object.keys(body), ['title', 'description', 'angle', 'headings', 'imageStyle', 'note'])
  assert.equal('avoid' in heroSceneBody({ ...base, avoid: [] }), false)
  assert.equal('avoid' in heroSceneBody({ ...base, avoid: ['', null] }), false)
  assert.deepEqual(heroSceneBody({ ...base, avoid: ['x', '', 'y'] }).avoid, ['x', 'y'])
  assert.deepEqual(heroSceneBody({ title: 'T' }), { title: 'T', description: undefined, angle: undefined, headings: [], imageStyle: undefined, note: '' })
})

test('letterSectionHeadings and shortAnswerOfBody read CRLF bodies', () => {
  const body = '## The Short Answer\r\n\r\nThe answer.\r\n\r\n## Why it matters\r\n\r\nText.\r\n\r\n```\r\n## code\r\n```\r\n\r\n## Key Takeaways\r\n\r\n- a'
  assert.deepEqual(letterSectionHeadings(body), ['Why it matters'])
  assert.equal(shortAnswerOfBody(body), 'The answer.')
})

test('recentScenes ignores a hero_source that is a string or a scene that is not text', () => {
  const rows = [
    { id: 'a', hero_source: 'openai' },
    { id: 'b', hero_source: { scene: 42 } },
    { id: 'c', hero_source: { scene: { text: 'x' } } },
    { id: 'd', hero_source: { scene: 'A real scene' } },
  ]
  assert.deepEqual(recentScenes(rows), ['A real scene'])
})

test('tempHeroName: deterministic for a clock value, never a real slug, safe as a storage name', () => {
  assert.equal(tempHeroName('investor-updates', 1700000000000), `investor-updates--new-${(1700000000000).toString(36)}`)
  assert.equal(tempHeroName('a', 0), 'a--new-0')
  const name = tempHeroName('investor-updates', Date.UTC(2026, 11, 6))
  // Contains "--", which the slug rule forbids: no row has this slug, so the upload's row update matches nothing.
  assert.ok(name.includes('--'))
  assert.equal(SLUG_RE.test(name), false)
  // heroStoragePath keeps it as is (lower-case letters, digits, hyphens).
  assert.match(name, /^[a-z0-9-]+$/)
  assert.notEqual(tempHeroName('s', 1), tempHeroName('s', 2))
})

test('busy image runs are a set: one run ending never clears another', () => {
  let busy = new Set()
  busy = addBusy(busy, 'card-letter')
  busy = addBusy(busy, 'dialog-letter')
  busy = removeBusy(busy, 'card-letter')
  assert.deepEqual([...busy], ['dialog-letter'])
  // Immutable: each call returns a new set.
  const before = busy
  assert.notEqual(addBusy(before, 'x'), before)
  assert.deepEqual([...removeBusy(addBusy(null, ''), 'y')], [])
  // The bulk path skips every busy id.
  assert.deepEqual(withoutImageInProgress([{ id: 'dialog-letter' }, { id: 'other' }], busy), [{ id: 'other' }])
  assert.deepEqual(withoutImageInProgress([{ id: 'a' }, { id: 'b' }], ['a', 'b']), [])
})
