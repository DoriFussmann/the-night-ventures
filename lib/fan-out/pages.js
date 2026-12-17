// Reads a public web page as plain text, for the cards of the Fan-Out summary.
// The addresses come from ChatGPT's citations, so nothing about them is trusted: only public http(s) pages are
// fetched, every redirect is checked again, the name must resolve to a public address, the download is cut at
// a fixed size, and what comes back is text to read, never instructions.

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

const MAX_BYTES = 300_000
const MAX_HOPS = 3

/** Private, loopback, link-local, carrier-grade NAT, benchmark and multicast ranges: never fetched. */
export function privateAddress(ip) {
  const v = isIP(ip)
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
  }
  if (v === 6) {
    const x = ip.toLowerCase()
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x)
    if (mapped) return privateAddress(mapped[1])
    return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff') || x.startsWith('::ffff:') || x.startsWith('64:ff9b:')
  }
  return true // not an address at all
}

const LOCAL_NAME = /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home|.*\.corp)$/i

/** The address cleaned up, or "" when it is not a public web address by its form alone. */
export function readableUrl(url) {
  try {
    const u = new URL(String(url || ''))
    const host = u.hostname.replace(/^\[|\]$/g, '')
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return ''
    if (isIP(host) ? privateAddress(host) : LOCAL_NAME.test(host) || !host.includes('.')) return ''
    u.hash = ''
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k)
    return u.toString()
  } catch {
    return ''
  }
}

/** True when the name resolves only to public addresses. A name that points at a private address is refused. */
async function resolvesPublic(url) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) return !privateAddress(host)
  try {
    const found = await lookup(host, { all: true })
    return found.length > 0 && found.every((a) => !privateAddress(a.address))
  } catch {
    return false
  }
}

const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Math.min(Number(n) || 32, 0x10ffff)))

const SKIP = ['script', 'style', 'noscript', 'svg', 'nav', 'footer', 'header', 'form', 'iframe', 'template']

/** Removes whole elements (script, style, nav …) in one pass over the text, so a broken page cannot slow it down. */
function dropElements(html) {
  const lower = html.toLowerCase()
  let out = ''
  let i = 0
  while (i < html.length) {
    const lt = lower.indexOf('<', i)
    if (lt === -1) { out += html.slice(i); break }
    out += html.slice(i, lt)
    const tag = SKIP.find((t) => lower.startsWith(t, lt + 1) && /[\s>/]/.test(lower[lt + 1 + t.length] || '>'))
    if (!tag) { out += '<'; i = lt + 1; continue }
    const close = lower.indexOf(`</${tag}`, lt)
    if (close === -1) break // never closed: the rest of the page is inside it
    const end = lower.indexOf('>', close)
    i = end === -1 ? html.length : end + 1
    out += ' '
  }
  return out
}

const BREAK_AFTER = new Set(['br', '/p', '/div', '/li', '/tr', '/h1', '/h2', '/h3', '/h4', '/h5', '/h6', '/section', '/article'])

/** Tags out, in one pass: each "<" is matched with the next ">" once, so no input can make it slow. */
function stripTags(html) {
  let out = ''
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) { out += html.slice(i); break }
    out += html.slice(i, lt)
    const gt = html.indexOf('>', lt)
    if (gt === -1) break // an unclosed tag: nothing readable follows
    const name = (/^<\s*(\/?[a-z0-9]+)/i.exec(html.slice(lt, lt + 16))?.[1] || '').toLowerCase()
    if (/^h[1-6]$/.test(name)) out += `\n${'#'.repeat(Number(name[1]))} `
    else if (name === '/td' || name === '/th') out += ' | '
    else if (name === 'li') out += '- '
    else if (BREAK_AFTER.has(name)) out += '\n'
    else out += ' '
    i = gt + 1
  }
  return out
}

/** Comments out, in one pass. */
function dropComments(html) {
  let out = ''
  let i = 0
  while (i < html.length) {
    const start = html.indexOf('<!--', i)
    if (start === -1) { out += html.slice(i); break }
    out += html.slice(i, start)
    const end = html.indexOf('-->', start + 4)
    if (end === -1) break
    i = end + 3
  }
  return out
}

/** HTML to readable text: headings and table rows keep their own lines, so a comparison table stays recognizable. */
export function htmlToText(html, max = 7000) {
  const body = stripTags(dropElements(dropComments(String(html || '').slice(0, MAX_BYTES))))
  return decode(body).replace(/[ \t\r]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max)
}

/** The start of a response body, as text: reading stops at MAX_BYTES however large the page is. */
async function readStart(res) {
  const reader = res.body?.getReader?.()
  if (!reader) return (await res.text()).slice(0, MAX_BYTES)
  const chunks = []
  let size = 0
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.length
  }
  reader.cancel().catch(() => null)
  return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks).subarray(0, MAX_BYTES))
}

/**
 * One public address, fetched with every check above: the address and every redirect must be public, the answer
 * must be of one of `types`, and at most MAX_BYTES of it are read, within `timeoutMs`. Never throws.
 * @returns {Promise<{ url: string, ok: boolean, body: string, error: string }>}
 */
async function fetchPublic(url, { timeoutMs = 12000, accept = 'text/html,application/xhtml+xml', types = /html|text\/plain/i } = {}) {
  const fail = (at, error) => ({ url: at, ok: false, body: '', error })
  let at = readableUrl(url)
  if (!at) return fail(String(url || ''), 'not a public web address')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    let res = null
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      if (!(await resolvesPublic(at))) return fail(at, 'not a public web address')
      res = await fetch(at, { signal: ctrl.signal, redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TNV-FanOut/1.0)', Accept: accept } })
      if (res.status < 300 || res.status >= 400) break
      // A redirect is followed by hand, and its target is checked like the first address.
      const next = readableUrl(new URL(res.headers.get('location') || '', at).toString())
      res.body?.cancel?.().catch(() => null)
      if (!next) return fail(at, 'it redirects to an address that is not public')
      if (hop === MAX_HOPS) return fail(at, 'too many redirects')
      at = next
    }
    if (!res.ok) return fail(at, `the site answered ${res.status}`)
    if (!types.test(res.headers.get('content-type') || '')) return fail(at, 'not a web page')
    return { url: at, ok: true, body: await readStart(res), error: '' }
  } catch (err) {
    return fail(at, err?.name === 'AbortError' ? 'the site took too long to answer' : 'the site could not be reached')
  } finally {
    clearTimeout(timer)
  }
}

/**
 * One page, read. Never throws: a page that cannot be read comes back as { ok: false, error }, and the card says so.
 * @returns {Promise<{ url: string, ok: boolean, title: string, text: string, modified: string, error: string }>}
 */
export async function readPage(url, { timeoutMs = 12000, max = 7000 } = {}) {
  const got = await fetchPublic(url, { timeoutMs })
  if (!got.ok) return { url: got.url, ok: false, title: '', text: '', modified: '', error: got.error }
  const html = got.body
  const title = decode((/<title[^>]*>([^<]{0,300})/i.exec(html)?.[1] || '').replace(/\s+/g, ' ').trim()).slice(0, 160)
  const modified = /(?:dateModified|article:modified_time|datePublished|article:published_time)["'\s:=>]{1,12}(?:content=)?["']?(\d{4}-\d{2}-\d{2})/i.exec(html)?.[1] || ''
  const text = htmlToText(html, max)
  if (text.length < 200) return { url: got.url, ok: false, title, text: '', modified, error: 'the page has no readable text (it may need a browser to load)' }
  return { url: got.url, ok: true, title, text, modified, error: '' }
}

/**
 * A plain text file of a public site (robots.txt), through the same checks as a page: public address, every redirect
 * checked, size cap. Never throws.
 * @returns {Promise<{ ok: boolean, text: string, status: string, error: string }>}
 */
export async function readPublicText(url, { timeoutMs = 8000 } = {}) {
  const got = await fetchPublic(url, { timeoutMs, accept: 'text/plain,*/*;q=0.5', types: /text\/plain|text\/html|octet-stream|^$/i })
  return { ok: got.ok, text: got.ok ? got.body : '', error: got.error }
}

/* ---------- the company's sitemap ---------- */

/** The addresses of a sitemap (`<loc>`), and whether it is an index of other sitemaps. Tolerates a cut-off file. */
export function sitemapLocs(xml) {
  const t = String(xml || '')
  const locs = [...t.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => decode(m[1]).trim()).filter((u) => /^https?:\/\//i.test(u))
  return { index: /<sitemapindex[\s>]/i.test(t), locs: [...new Set(locs)] }
}

const fetchXml = (url, { timeoutMs }) => fetchPublic(url, { timeoutMs, accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5', types: /xml|text\/plain|html/i })

/**
 * The addresses in a site's sitemap (`https://<domain>/sitemap.xml`), through the same checks as a page. An index
 * is followed one level, at most `children` sitemaps, and at most `max` addresses are kept. Never throws: a sitemap
 * that cannot be read gives no addresses.
 * @returns {Promise<{ ok: boolean, urls: string[], error: string }>}
 */
export async function readSitemap(domain, { max = 300, children = 3, timeoutMs = 8000, fetchText = fetchXml } = {}) {
  const d = String(domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (!d) return { ok: false, urls: [], error: 'no domain' }
  try {
    const first = await fetchText(`https://${d}/sitemap.xml`, { timeoutMs })
    if (!first.ok) return { ok: false, urls: [], error: first.error || 'not read' }
    const top = sitemapLocs(first.body)
    const urls = top.index ? [] : [...top.locs]
    if (top.index) {
      // An address inside a sitemap comes from the web: a child sitemap is followed only on the site's own host,
      // over https. Anything else is left unread.
      const sameSite = (u) => { try { const x = new URL(u); const h = x.hostname.toLowerCase().replace(/^www\./, ''); const base = d.replace(/^www\./, ''); return x.protocol === 'https:' && (h === base || h.endsWith(`.${base}`)) } catch { return false } }
      for (const child of top.locs.filter(sameSite).slice(0, children)) {
        if (urls.length >= max) break
        const got = await fetchText(child, { timeoutMs })
        const c = got.ok ? sitemapLocs(got.body) : null
        if (c && !c.index) urls.push(...c.locs)
      }
    }
    const found = [...new Set(urls)].slice(0, max)
    // A sitemap that gave no address was not read, whatever the reason (an index of files that could not be opened).
    return { ok: found.length > 0, urls: found, error: found.length ? '' : 'no address in the sitemap' }
  } catch {
    return { ok: false, urls: [], error: 'not read' }
  }
}

/* ---------- pages that need a browser to load ---------- */

/**
 * The text of a page as DataForSEO's content parser returns it (`page_content`): every heading and every piece
 * of text, in page order. The shape varies by page, so the tree is walked, not read by fixed paths.
 */
export function renderedText(pageContent, max = 7000) {
  const out = []
  const seen = new Set()
  const walk = (node) => {
    if (out.join('\n').length > max * 1.2 || node == null) return
    if (Array.isArray(node)) return node.forEach(walk)
    if (typeof node !== 'object') return
    const title = typeof node.h_title === 'string' ? node.h_title.trim() : ''
    if (title && !seen.has(`h:${title}`)) { seen.add(`h:${title}`); out.push(`\n## ${title}`) }
    const text = typeof node.text === 'string' ? node.text.replace(/\s+/g, ' ').trim() : ''
    if (text && !seen.has(text)) { seen.add(text); out.push(text) }
    for (const [k, v] of Object.entries(node)) if (k !== 'h_title' && k !== 'text' && k !== 'footer' && k !== 'header' && v && typeof v === 'object') walk(v)
  }
  walk(pageContent)
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max)
}

/**
 * One page, read through a real browser by the scraping service the app already uses. For pages the plain
 * reader cannot read (they build their text with JavaScript, or refuse a plain request). `fetchRendered` is
 * given by the caller: (url) => { ok, cost, result }. Never throws.
 */
export async function readRendered(url, fetchRendered, { max = 7000 } = {}) {
  const at = readableUrl(url)
  const fail = (error, cost = 0) => ({ url: at || String(url || ''), ok: false, title: '', text: '', modified: '', error, cost })
  if (!at) return fail('not a public web address')
  try {
    const res = await fetchRendered(at)
    const cost = Number(res?.cost) || 0
    const item = res?.ok ? res.result?.[0]?.items?.[0] : null
    if (!item) return fail('the page could not be loaded', cost)
    const text = renderedText(item.page_content, max)
    if (text.length < 200) return fail('the page has no readable text', cost)
    return { url: at, ok: true, title: '', text, modified: '', error: '', cost, rendered: true }
  } catch {
    return fail('the page could not be loaded')
  }
}

/**
 * Reads a page the plain way and, when that fails for a reason a browser could fix, once more through one.
 * An address that is not public is never passed on.
 */
export async function readPageAny(url, fetchRendered, options = {}) {
  const plain = await readPage(url, options)
  if (plain.ok || !fetchRendered || plain.error === 'not a public web address' || /redirects to an address/.test(plain.error)) return { ...plain, cost: 0 }
  const rendered = await readRendered(plain.url || url, fetchRendered, options)
  // The plain reader may have got the title even when it found no text.
  return rendered.ok ? { ...rendered, title: plain.title || rendered.title, modified: plain.modified || '' } : { ...plain, cost: rendered.cost || 0 }
}
