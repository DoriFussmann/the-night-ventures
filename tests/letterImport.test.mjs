import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LETTER_CATEGORY,
  LETTER_LIMITS,
  LETTER_MESSAGES,
  LETTER_SOURCE,
  MAX_PAYLOAD_CHARS,
  allowedLetterSource,
  apexOfDomain,
  bodyArticleLinks,
  buildLetterBody,
  convertInternalLinks,
  fetchLetter,
  letterProblems,
  letterToArticleRow,
  parseLetterPayload,
} from '../src/pages/tools/articles/letterImport.js'
import { WTS_END, WTS_START, replaceWtsSection } from '../lib/article-updates/wts.js'
import { shortAnswerErrors } from '../lib/generate-article/shortAnswer.js'

const DOMAIN = 'heyrupert.com'
const EXPORT = 'https://www.heyrupert.com/api/newsletter/export?t=abc123_XYZ-9'

const words = (n, w = 'word') => Array.from({ length: n }, () => w).join(' ')

function goodLetter(overrides = {}) {
  return {
    title: 'Investor Updates That Get Read: What Founders Should Send', // 58
    description: 'A plain guide to monthly investor updates: what to include, how long to make them, and how to turn a routine email into follow-on interest today.',
    slug: 'investor-updates-that-get-read',
    short_answer: words(70, 'answer'),
    body_md: '## Why updates matter\n\nUpdates keep investors close. See [our guide](/articles/how-to-find-investors/) and [the list](https://www.heyrupert.com/articles/angel-list/).',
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
      { label: 'bad', url: 'javascript:alert(1)' },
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
  bad(payload(goodLetter({ body_md: 'Hello <script>alert(1)</script>' })), /script/)
  bad(payload(goodLetter({ body_md: '[x](javascript:alert(1))' })), /script/)
  bad(payload(goodLetter({ short_answer: '<iframe src="https://x"></iframe>' })), /script/)

  // Control characters are dropped; unknown fields ignored; optional fields default.
  const r = parseLetterPayload({ version: 1, extra: true, letter: { title: 'A\u0000B', slug: 's', body_md: 'Text', other: 1 } })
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
  assert.equal(row.pillar_keyword, '')
  assert.equal(row.supporting_keyword, null)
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

test('letterProblems: a letter that meets the rules has none', () => {
  assert.deepEqual(letterProblems(rowFor()), [])
  assert.deepEqual(letterProblems(rowFor(), { domain: DOMAIN, publishedSlugs: ['how-to-find-investors', 'angel-list'] }), [])
})

test('letterProblems: each rule', () => {
  const has = (row, re, opts) => {
    const list = letterProblems(row, opts)
    assert.ok(list.some((p) => re.test(p)), `${re} not in ${JSON.stringify(list)}`)
  }
  has(rowFor(goodLetter({ title: 'Too short a title' })), /title is 17 characters\. It must be 55 to 60/)
  has(rowFor(goodLetter({ title: 'x'.repeat(61) })), /title is 61 characters/)
  has(rowFor(goodLetter({ description: 'Short.' })), /description is 6 characters\. It must be 140 to 160/)
  has(rowFor(goodLetter({ tags: ['a', 'b', 'c'] })), /are 3 tags\. It needs 4 to 6/)
  has(rowFor(goodLetter({ tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })), /are 7 tags/)
  has(rowFor(goodLetter({ slug: 'Bad_Slug' })), /lower-case letters, numbers and single hyphens/)
  has({ ...rowFor(), body: '' }, /no text/)
  has({ ...rowFor(), image_alt: 'short' }, /alt text/)
  has({ ...rowFor(), date: '' }, /date/)
  has(rowFor(goodLetter({ short_answer: '' })), /must open with "The Short Answer"/)
  has(rowFor(goodLetter({ short_answer: words(120) })), /Short Answer is 120 words/)
  has(rowFor(goodLetter({ body_md: '## The Short Answer\n\nAgain.' })), /must open with "The Short Answer"/)
  has(rowFor(goodLetter({ where_things_stand: '' })), /Where Things Stand section is missing/)
  has({ ...rowFor(), body: rowFor().body + `\n${WTS_START}\n` }, /markers must appear once each \(found 2 start, 1 end\)/)
  has({ ...rowFor(), body: rowFor().body.replace(/(<!-- WHERE-THINGS-STAND:START -->\n)[^\n]+\n/, '$1') }, /Where Things Stand section is empty/)
  has(rowFor(goodLetter({ key_takeaways: [] })), /Key Takeaways section is missing/)
  has(rowFor(goodLetter({ key_takeaways: ['One.', 'Two.'] })), /Key Takeaways has 2 points\. It needs 3 to 5/)
  has(rowFor(goodLetter({ key_takeaways: ['1', '2', '3', '4', '5', '6'] })), /has 6 points/)
  has(rowFor(goodLetter({ body_md: 'Text\n\n## Key Takeaways\n\n- a' })), /appears 2 times/)
  has(rowFor(goodLetter({ faqs: [{ question: 'Q?', answer: 'A.' }] })), /is 1 FAQ\. It needs 2 to 4/)
  has(rowFor(goodLetter({ faqs: [{ question: 'Q?', answer: '' }, { question: 'Q2?', answer: 'A.' }] })), /FAQ 1 has no answer/)
  has(rowFor(), /\/articles\/angel-list\/.*does not exist/, { domain: DOMAIN, publishedSlugs: ['how-to-find-investors'] })
})

test('bodyArticleLinks: relative and absolute links to this site\'s articles', () => {
  const body = '[a](/articles/one/) [b](https://www.heyrupert.com/articles/two/#x) [c](https://other.example/articles/three/) [d](/pricing/) [e](</articles/four/> "t")'
  assert.deepEqual(bodyArticleLinks(body, DOMAIN).sort(), ['four', 'one', 'two'])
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
  await rejects({ body: ' '.repeat(MAX_PAYLOAD_CHARS + 1) }, 'shape')
})
