// Fan-Out Engine: the diagnosis of a persona, rung by rung (spec sections 1 to 5).
//
// Every answer of a persona sits on one rung (`ladder.js`). A rung that holds a third of the answers is active and
// is diagnosed: each of its reasons gets a verdict (yes / no / unclear) with its evidence. Most verdicts are the
// app's, by fixed rules over the stored answers and the checks (`checks.js`); where texts must be compared, one AI
// call per persona and rung decides (`prompt_diagnose`), and the app never lets it decide one of its own reasons.
//
// Pure. The handler reads the pages, runs the checks and the AI, and saves what `finishRung` returns.

import { nameMatchers } from '../prompt-tests/derive.js'
import { DEFAULT_SETTINGS, PERSONA_BY_KEY, STYLE_BY_KEY, fill, parseJsonReply } from './core.js'
import { brandKey } from './score.js'
import { DIAGNOSED, RUNGS, RUNG_KEYS, RUNG_MIN, ladderOf, orderOf, ownLabel } from './ladder.js'
import { behindFacts, describedAs, isArticle, onSubject, ownsDomain, pageKind, quoteIn, searchRecord, searchThemes, searchTokens, siteOf, subjectScore, urlKey } from './results.js'
import { crawlDataConnected, ranksLow, ranksTop, robotsBlocks, searchKey, neverSeen, pageSignals, ranksTopExact } from './checks.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const host = (d) => str(d).toLowerCase().replace(/^www\./, '')
const hostOfUrl = (u) => { try { return host(new URL(str(u)).hostname) } catch { return '' } }
const uniq = (xs) => [...new Set(list(xs).map(str).filter(Boolean))]
const words = (v, max) => str(v).replace(/\s+/g, ' ').split(' ').filter(Boolean).slice(0, max).join(' ')
const short = (v, max) => { const t = str(v).replace(/\s+/g, ' '); return t.length <= max ? t : `${t.slice(0, t.lastIndexOf(' ', max)).replace(/[,;:]+$/, '')}…` }

/** The kind of reading a persona's diagnosis is saved as, and its version (`READING_VERSION` of results.js). */
export const DIAGNOSIS_KIND = 'diagnosis'
export const DIAGNOSIS_VERSION = 6
/** A search counts for a rung when it ran in this many of the rung's answers (E2_MIN of the spec). */
export const SEARCH_MIN = 3
/** At most this many pages read for one rung. */
export const PAGES_MAX = 7
/** The pages of the company the AI judges for "on the subject" (reason S): the best matches by shared words, any score. */
export const CANDIDATES = 3
/** The persona priorities, for the line of difference (listed A/B): Cost by price, Speed by time, Quality by proof. */
export const PRIORITY = { cost: 'price', speed: 'time', quality: 'proof' }

/** The question of reason S: which candidate page of the company, if any, is on the subject of the searches. */
const SUBJECT_ASK = 'Which of the pages of {company} given as candidates (THE PAGES, "a candidate page of the company", and the page that was retrieved) is on the subject of the searches that ask for options or about a topic: it answers the search by what it is about, whatever its exact words. Give one entry per page that is on the subject: verdict "yes", "page" its address. When no candidate is, one entry: verdict "no", page "". A page that could not be read is "unclear".'

/**
 * The reasons of each rung. `by`: 'app' (fixed rules, never sent to the AI) or 'ai' (one call per persona and rung).
 * `ask` is what the AI is asked for that reason; `items` what its items must be.
 */
export const REASONS = {
  not_retrieved: {
    S: { label: 'A page on the subject', by: 'ai', page: true, ask: SUBJECT_ASK, items: 'the searches it is on, each copied exactly from SEARCHES' },
    A: { label: 'Nothing on it', by: 'app' },
    B: { label: 'Not enough', by: 'ai', page: true, ask: 'For each page of {company} you said is on the subject (S): does it answer its searches less fully than the pages retrieved for them? Give one entry per page, with "page" set to its address.', items: 'what the pages retrieved for that search have on its subject and this page does not: each a concrete thing (a table and its columns, a list of providers, prices, steps, a named feature)' },
    C: { label: 'Ranks low', by: 'app' },
    E: { label: 'A rival searched by name', by: 'app' },
    F: { label: 'Blocked or not indexed', by: 'app' },
  },
  retrieved: {
    S: { label: 'A page on the subject', by: 'ai', page: true, ask: SUBJECT_ASK, items: 'the searches it is on, each copied exactly from SEARCHES' },
    A: { label: 'Not relevant enough', by: 'ai', ask: 'The page of {company} that was retrieved is on the subject of the searches, but has less on it than the pages cited.', items: 'what the cited pages have on the subject that this page does not: each a concrete thing' },
    B: { label: 'Irrelevant', by: 'ai', ask: 'The page of {company} that was retrieved is off the subject of the searches.', items: '' },
    C: { label: 'Wrong page', by: 'app' },
    D: { label: 'Answer buried', by: 'ai', ask: 'The cited pages give the answer in their first lines, or as a list, a table or prices; the page of {company} does not.', items: 'the answer to put first, and the columns of the table to add, as the cited pages show them' },
    E: { label: 'Neutral sources wanted', by: 'app' },
    F: { label: 'Unreadable', by: 'app' },
  },
  cited: {
    A: { label: 'Offer not relevant', by: 'ai', ask: 'The brands named offer something the pages of {company} do not.', items: 'what they offer that {company} does not, each in a few words' },
    B: { label: 'Others more relevant', by: 'ai', ask: '{company} offers it, but its page states it less clearly, or with less, than the pages of the brands named.', items: 'each: what {company} offers, as its own page states it, against what the others state' },
    C: { label: 'Only the author', by: 'app' },
    D: { label: 'Offer not stated', by: 'ai', ask: 'The cited page of {company} never says in one line what {company} offers and to whom.', items: 'the one line, drawn only from what the pages of {company} state' },
    E: { label: 'Different category', by: 'ai', ask: 'The words ChatGPT uses for the brands it named (the quotes) name a category the pages of {company} do not use for {company}. Set "page" to a page of {company} above that supports that word for {company}, or "" when none does.', items: 'the category word, with the quote that uses it' },
  },
  qualified: {
    A: { label: 'A real limit of the offer', by: 'ai' },
    B: { label: 'A misunderstanding', by: 'ai', page: true, ask: 'Where a caveat is a misunderstanding: what the page of {company} says about it.', items: 'the caveat, and what the page of {company} says (quoted from the page)' },
    C: { label: 'Proof', by: 'ai' },
    D: { label: 'Price', by: 'ai', ask: 'Where a caveat is about price: set "page" to the pricing page above when the price is missing from it or differs from what ChatGPT said; "" when the pricing page states it as ChatGPT said, or no pricing page was given.', items: 'the price ChatGPT stated, and what the pricing page says' },
    E: { label: 'From another site', by: 'app' },
  },
  listed: {
    C: { label: 'Nobody recommended', by: 'app' },
    AB: { label: "Don't stand out / difference unclear", by: 'ai', ask: "ChatGPT's words about {company} (its listed quotes) against its words about the brand recommended most; and whether the page of {company} says in one line what makes it different, the way theirs does.", items: 'the line of difference {company} could state, by the priority given, drawn only from the pages of {company}' },
  },
  recommended: {
    C: { label: 'For another case', by: 'ai', ask: "The quote that recommends {company} is conditional (\"if you want X\"): {company} is recommended for another case than the #1.", items: '' },
    D: { label: 'More written about them', by: 'app' },
    AB: { label: 'What is said about the #1 and not about you', by: 'ai', ask: 'What ChatGPT says about the #1 and not about {company} (each with the quote about the #1), and whether the page of {company} says it.', items: 'each: a point said about the #1 and not about {company}, with the quote about the #1' },
  },
  top: {
    B: { label: 'Only one known', by: 'app' },
    C: { label: 'Our own page wrote it', by: 'app' },
    S: { label: 'Stability by writing style', by: 'app' },
    L: { label: 'Why you win (lessons)', by: 'ai' },
  },
}
/** The caveat kinds of the qualified rung: what the AI sorts each caveat into. */
export const CAVEATS = { A: 'a real limit of the offer', B: 'a misunderstanding', C: 'proof (new, unproven, few reviews)', D: 'price' }
export const VERDICTS = ['yes', 'no', 'unclear']
/** The AI reasons of a rung. */
export const aiReasons = (rung) => Object.entries(REASONS[rung] || {}).filter(([, r]) => r.by === 'ai').map(([k]) => k)

/* ---------- helpers over answers ---------- */

const pagesOf = (rows) => list(rows).filter((c) => c && (c.url || c.domain)).map((c) => ({ url: str(c.url) || `https://${host(c.domain)}/`, domain: host(c.domain) || hostOfUrl(c.url), title: str(c.title) }))
/** Pages counted over answers: in how many each was seen (one count per address without query), most first. */
function countPages(answers, pick) {
  const by = new Map()
  for (const r of list(answers)) {
    for (const p of new Map(pick(r).map((x) => [urlKey(x.url), x])).values()) {
      const k = urlKey(p.url)
      const row = by.get(k) || { ...p, runs: 0 }
      row.runs += 1
      by.set(k, row)
    }
  }
  return [...by.values()].sort((a, b) => b.runs - a.runs || a.url.localeCompare(b.url))
}
const tokenShare = (quote, text) => {
  const q = searchTokens(quote)
  if (!q.size) return 0
  const t = searchTokens(text)
  let both = 0
  for (const w of q) if (t.has(w)) both += 1
  return both / q.size
}
const res = (b, name) => nameMatchers(b && list(b.name_patterns).length ? b.name_patterns : [name])

/** The context of one persona: its answers, brands, own brand and the helpers every rung uses. */
export function personaContext(result, runs, brands, { ignored = [], inventory = [] } = {}) {
  const own = list(brands).find((b) => b.is_own) || null
  const ids = new Set(list(result?.prompts).length ? result.prompts.map((p) => p.id) : [result?.promptId])
  const answers = list(runs).filter((r) => r.status === 'ok' && ids.has(r.prompt_id))
  const ladder = ladderOf(answers, brands, { ignored })
  const mine = (p) => Boolean(own) && ownsDomain(own, p.domain || hostOfUrl(p.url))
  const domain = own ? host(list(own.domains)[0]) : ''
  // The home page is never "the page on the subject" of a search: it is about everything the company does.
  const subjectPages = list(inventory).filter((p) => pageKind(p.url) !== 'home')
  return { result, own, brands: list(brands), ignored, inventory: list(inventory), subjectPages, answers, ladder, mine, home: domain ? `https://${domain}/` : '', byId: new Map(answers.map((r) => [r.id, r])) }
}
const rungAnswers = (ctx, rung) => list(ctx.ladder.ids[rung]).map((id) => ctx.byId.get(id)).filter(Boolean)
const titleOf = (ctx, url) => ctx.inventory.find((p) => urlKey(p.url) === urlKey(url))?.title || ''

/** The searches of a set of answers that ran in at least SEARCH_MIN of them, with the ids of those answers. */
export function rungSearches(answers, brands, ignored = []) {
  return searchRecord(answers, brands, { ignored, keys: true }).themes.filter((t) => t.answers >= SEARCH_MIN).map((t) => ({ query: t.query, wordings: t.wordings.slice(0, 6), kind: t.kind, answers: t.answers, brands: t.brands.map(({ key, name, answers: a, keys }) => ({ key, name, answers: a, keys })), keys: t.keys }))
}

/** The `n` pages sharing the most words with any of the searches (any score above none), best first. */
export function bestMatches(pages, queries, n) {
  return list(pages).map((p) => ({ ...p, score: Math.max(0, ...list(queries).map((q) => subjectScore(q, p))) })).filter((p) => p.score > 0).sort((a, b) => b.score - a.score || str(a.url).localeCompare(str(b.url))).slice(0, Math.max(0, n))
}

/** The brands named in a set of answers other than the company (set aside ones left out), with counts and first places. */
function namedIn(ctx, answers) {
  const by = new Map()
  for (const r of answers) {
    orderOf(r, ctx.brands, ctx.ignored).forEach((o, i) => {
      if (o.own) return
      const row = by.get(o.key) || { key: o.key, name: o.name, brandId: o.brandId || '', tracked: o.tracked, answers: 0, first: 0 }
      row.answers += 1
      if (i === 0) row.first += 1
      by.set(o.key, row)
    })
  }
  return [...by.values()].sort((a, b) => b.answers - a.answers || b.first - a.first || a.name.localeCompare(b.name))
}
/** True when a page is the site of a brand named in these answers (or of any tracked competitor). */
const brandSiteOf = (ctx, named) => (url) => {
  const d = hostOfUrl(url)
  return ctx.brands.some((b) => !b.is_own && list(b.domains).length && ownsDomain(b, d)) || named.some((o) => siteOf(o, ctx.brands, d))
}

/* ---------- the summary table of a persona ---------- */

/**
 * The summary of one persona (spec 8, CEO 2026-12-15): mentioned x of n and %, the label counts, first named,
 * retrieved and cited (answers and distinct pages), the top rival with its count, and the ladder.
 */
export function personaSummary(result, runs, brands, options = {}) {
  const ctx = personaContext(result, runs, brands, options)
  const { own, answers } = ctx
  const n = answers.length
  const out = { label: str(result?.label), persona: str(result?.persona), set: str(result?.set), n, ladder: ctx.ladder, hasOwn: Boolean(own) }
  if (!own) return out
  const orders = answers.map((r) => orderOf(r, brands, options.ignored))
  const named = answers.filter((r, i) => orders[i].some((o) => o.own))
  const labels = { recommended: 0, listed: 0, qualified: 0 }
  for (const r of named) { const l = ownLabel(r, own); if (l) labels[l] += 1 }
  const retrieved = countPages(answers, (r) => pagesOf([...list(r.search_results), ...list(r.cited)]).filter(ctx.mine))
  const cited = countPages(answers, (r) => pagesOf(r.cited).filter(ctx.mine))
  const rival = namedIn(ctx, answers)[0] || null
  return {
    ...out,
    mentioned: { x: named.length, n, pct: n ? Math.round((named.length / n) * 100) : 0 },
    labels,
    first: orders.filter((o) => o[0]?.own).length,
    retrieved: { answers: answers.filter((r) => pagesOf([...list(r.search_results), ...list(r.cited)]).some(ctx.mine)).length, pages: retrieved.map(({ url, title, runs: x }) => ({ url, title, runs: x })) },
    cited: { answers: answers.filter((r) => pagesOf(r.cited).some(ctx.mine)).length, pages: cited.map(({ url, title, runs: x }) => ({ url, title, runs: x })) },
    rival: rival ? { name: rival.name, answers: rival.answers } : null,
  }
}

/* ---------- facts of a rung: what the app works out before any page is read ---------- */

const SUBJECT = ['options', 'topic']
const PRICING = /\/(pricing|prices?|plans?|cost)(\/|$)/i

/**
 * What the diagnosis of one active rung is built on, worked out by the app, and the pages to read for it.
 * @returns {Record<string, any>} { rung, answers, of, ids, searches, pages: [{ url, role, brand?, search? }], and the facts of that rung }
 */
export function rungFacts(ctx, rung) {
  const answers = rungAnswers(ctx, rung)
  const searches = rungSearches(answers, ctx.brands, ctx.ignored)
  const base = { rung, answers: answers.length, of: ctx.answers.length, ids: answers.map((r) => r.id), searches: searches.map(({ keys: _k, brands, ...t }) => ({ ...t, brands: brands.map(({ keys: _x, ...b }) => b) })) }
  const named = namedIn(ctx, answers)
  const brandSite = brandSiteOf(ctx, named)
  const citedOthers = countPages(answers, (r) => pagesOf(r.cited).filter((p) => !ctx.mine(p)))
  const ownCited = countPages(answers, (r) => pagesOf(r.cited).filter(ctx.mine))
  const pages = []
  const add = (p, role, extra = {}) => { if (p?.url && /^https?:\/\//i.test(p.url) && !pages.some((x) => urlKey(x.url) === urlKey(p.url)) && pages.length < PAGES_MAX) pages.push({ url: p.url, title: p.title || '', runs: p.runs ?? null, role, ...extra }) }
  const quotesOf = (b, theirs) => describedAs(theirs, res(ctx.brands.find((x) => x.id === b.brandId), b.name), 3)
  const theirsOf = (b) => answers.filter((r) => orderOf(r, ctx.brands, ctx.ignored).some((o) => o.key === b.key))

  if (rung === 'not_retrieved') {
    // Searches that ask for options or about a topic: the page of the company on their subject, and what was cited where they ran.
    const subject = searches.filter((t) => SUBJECT.includes(t.kind)).map((t) => {
      const page = onSubject(t, ctx.subjectPages)
      const where = answers.filter((r) => t.keys.includes(r.id))
      const cited = countPages(where, (r) => pagesOf(r.cited).filter((p) => !ctx.mine(p))).slice(0, 4).map((p) => ({ url: p.url, title: p.title, runs: p.runs, brand: brandSite(p.url), article: isArticle(p.url) }))
      return { query: t.query, wordings: t.wordings, kind: t.kind, answers: t.answers, page: page ? { url: page.url, title: page.title, score: page.score } : null, cited }
    })
    // The candidates for "on the subject" (S, judged by the AI): the company's pages sharing the most words with these searches.
    const candidates = bestMatches(ctx.subjectPages, subject.map((x) => x.query), CANDIDATES)
    // Searches that name exactly one brand and ask for nothing else: tracked rivals, and names not on the list.
    const rivals = []
    const untracked = []
    for (const t of searches.filter((x) => ['company', 'compare'].includes(x.kind) && x.brands.length === 1)) {
      const b = t.brands[0]
      const tracked = ctx.brands.find((x) => !x.is_own && `b:${x.id}` === b.key)
      const into = tracked ? rivals : untracked
      const row = into.find((x) => x.key === b.key) || (into.push({ key: b.key, name: tracked ? str(tracked.name) : b.name, brandId: tracked?.id || '', searches: [], keys: new Set() }), into[into.length - 1])
      row.searches.push(...t.wordings)
      for (const k of t.keys) row.keys.add(k)
    }
    const slim = (x) => ({ key: x.key, name: x.name, brandId: x.brandId, searches: uniq(x.searches).slice(0, 6), answers: x.keys.size, cited: countPages(answers.filter((r) => x.keys.has(r.id)), (r) => pagesOf(r.cited).filter((p) => !ctx.mine(p))).slice(0, 3).map((p) => ({ url: p.url, runs: p.runs })) })
    for (const c of candidates) add(c, 'own_candidate')
    // The top cited page of each search: to compare with (B), and to say what kind of page answers it (A).
    for (const s of subject) for (const p of s.cited.slice(0, 1)) add(p, 'cited', { search: s.query })
    for (const s of subject) for (const p of s.cited.slice(1, 2)) add(p, 'cited', { search: s.query })
    return { ...base, subject, candidates: candidates.map(({ url, title }) => ({ url, title })), rivals: rivals.map(slim), untracked: untracked.map(slim), pages }
  }

  if (rung === 'retrieved') {
    const ownRetrieved = countPages(answers, (r) => { const c = new Set(pagesOf(r.cited).map((p) => urlKey(p.url))); return pagesOf(r.search_results).filter((p) => ctx.mine(p) && !c.has(urlKey(p.url))) })
    const page = ownRetrieved[0] || null
    const subject = searches.filter((t) => SUBJECT.includes(t.kind))
    const onIt = page ? subject.some((t) => onSubject(t, [page])) : false
    const anyOwn = subject.map((t) => onSubject(t, ctx.subjectPages)).find(Boolean) || null
    const lists = citedOthers.filter((p) => !brandSite(p.url))
    // The candidates for "on the subject" (S): the retrieved page, and the company's pages sharing the most words with the searches.
    const candidates = bestMatches(ctx.subjectPages.filter((x) => !page || urlKey(x.url) !== urlKey(page.url)), subject.map((x) => x.query), CANDIDATES - 1)
    if (page) add(page, 'own_retrieved')
    for (const c of candidates) add(c, 'own_candidate')
    for (const p of citedOthers.slice(0, 2)) add(p, 'cited')
    if (ctx.home) add({ url: ctx.home, title: '' }, 'own_home')
    for (const p of lists.slice(0, 2)) add(p, 'cited')
    return {
      ...base,
      ownRetrieved: ownRetrieved.slice(0, 4).map(({ url, title, runs: x }) => ({ url, title: title || titleOf(ctx, url), runs: x, kind: pageKind(url) })),
      page: page ? { url: page.url, title: page.title || titleOf(ctx, page.url), runs: page.runs, kind: pageKind(page.url), onSubject: onIt } : null,
      subjectOwn: anyOwn ? { url: anyOwn.url, title: anyOwn.title } : null,
      subjectSearches: subject.length,
      subjectQueries: subject.map((x) => x.query),
      candidates: candidates.map(({ url, title }) => ({ url, title })),
      cited: citedOthers.slice(0, 6).map((p) => ({ url: p.url, title: p.title, runs: p.runs, brand: brandSite(p.url), article: isArticle(p.url) })),
      // Every page of others cited in these answers, for "neutral sources wanted" (E): all of them, not the top 6.
      citedAll: citedOthers.map((p) => ({ url: p.url, runs: p.runs, brand: brandSite(p.url) })),
      named: named.slice(0, 5).map(({ key, name, brandId, answers: a }) => ({ key, name, brandId, answers: a })),
      pages,
    }
  }

  if (rung === 'cited') {
    const page = ownCited[0] || null
    const top = named.slice(0, 3).map((b) => ({ key: b.key, name: b.name, brandId: b.brandId, answers: b.answers, quotes: quotesOf(b, theirsOf(b)) }))
    if (page) add(page, 'own_cited')
    if (ctx.home) add({ url: ctx.home, title: '' }, 'own_home')
    for (const b of top.slice(0, 2)) {
      const theirs = countPages(theirsOf(b), (r) => pagesOf(r.cited).filter((p) => siteOf(b, ctx.brands, p.domain)))[0]
      if (theirs) add(theirs, 'leader', { brand: b.name })
    }
    return { ...base, page: page ? { url: page.url, title: page.title || titleOf(ctx, page.url), runs: page.runs, article: isArticle(page.url) } : null, named: top, all: named.map((b) => ({ key: b.key, name: b.name, brandId: b.brandId })), pages }
  }

  if (rung === 'qualified') {
    const quotes = uniq(answers.map((r) => ctx.own && r.mention_labels?.[ctx.own.id]?.label === 'qualified' ? r.mention_labels[ctx.own.id].quote : '')).slice(0, 6)
    const ourPage = ownCited[0] || null
    const pricing = ctx.inventory.find((p) => { try { return PRICING.test(new URL(p.url).pathname) } catch { return false } }) || null
    if (ourPage) add(ourPage, 'own_page')
    else if (ctx.home) add({ url: ctx.home, title: '' }, 'own_home')
    if (pricing) add(pricing, 'own_pricing')
    for (const p of citedOthers.slice(0, 3)) add(p, 'cited')
    if (ctx.home) add({ url: ctx.home, title: '' }, 'own_home')
    return { ...base, quotes, page: ourPage ? { url: ourPage.url, title: ourPage.title || titleOf(ctx, ourPage.url), runs: ourPage.runs } : null, pricing: pricing ? { url: pricing.url, title: pricing.title } : null, cited: citedOthers.slice(0, 5).map((p) => ({ url: p.url, title: p.title, runs: p.runs })), pages }
  }

  if (rung === 'listed') {
    const own = ctx.own
    const quotes = uniq(answers.map((r) => own && r.mention_labels?.[own.id]?.label === 'listed' ? r.mention_labels[own.id].quote : '')).slice(0, 6)
    // The tracked brands labeled recommended in these answers (labels exist for tracked brands only).
    const recs = ctx.brands.filter((b) => !b.is_own).map((b) => {
      const mine = answers.filter((r) => str(r.mention_labels?.[b.id]?.label).toLowerCase() === 'recommended')
      return { key: `b:${b.id}`, name: str(b.name), brandId: b.id, answers: mine.length, quotes: uniq(mine.map((r) => r.mention_labels[b.id].quote)).slice(0, 4) }
    }).filter((x) => x.answers > 0).sort((a, b) => b.answers - a.answers || a.name.localeCompare(b.name))
    const positions = answers.map((r) => orderOf(r, ctx.brands, ctx.ignored).findIndex((o) => o.own)).filter((i) => i >= 0)
    const ourPage = ownCited[0] || null
    if (ourPage) add(ourPage, 'own_page')
    if (ctx.home) add({ url: ctx.home, title: '' }, 'own_home')
    const lead = recs[0]
    if (lead) {
      const theirs = countPages(answers.filter((r) => str(r.mention_labels?.[lead.brandId]?.label).toLowerCase() === 'recommended'), (r) => pagesOf(r.cited).filter((p) => ownsDomain(ctx.brands.find((b) => b.id === lead.brandId), p.domain)))[0]
      if (theirs) add(theirs, 'leader', { brand: lead.name })
    }
    return { ...base, quotes, recommended: recs.slice(0, 3), position: positions.length ? Math.round((positions.reduce((a, b) => a + b, 0) / positions.length + 1) * 10) / 10 : null, priority: PRIORITY[ctx.result?.persona] || 'strongest', page: ourPage ? { url: ourPage.url, title: ourPage.title || titleOf(ctx, ourPage.url), runs: ourPage.runs } : null, pages }
  }

  if (rung === 'recommended') {
    const own = ctx.own
    const firsts = new Map()
    for (const r of answers) { const o = orderOf(r, ctx.brands, ctx.ignored)[0]; if (o && !o.own) firsts.set(o.key, { ...(firsts.get(o.key) || { key: o.key, name: o.name, brandId: o.brandId || '', first: 0 }), first: (firsts.get(o.key)?.first || 0) + 1 }) }
    const leader = [...firsts.values()].sort((a, b) => b.first - a.first || a.name.localeCompare(b.name))[0] || null
    const leaderRow = leader ? named.find((x) => x.key === leader.key) : null
    const quotes = uniq(answers.map((r) => own && r.mention_labels?.[own.id]?.label === 'recommended' ? r.mention_labels[own.id].quote : '')).slice(0, 6)
    // The facts of "named, behind" (`behindFacts`), with the #1 as the one leader, over this rung's answers.
    const bf = leader ? behindFacts({ prompts: ctx.result?.prompts, promptId: ctx.result?.promptId, above: [{ ...leader, runs: leaderRow?.answers || leader.first }] }, answers, ctx.brands, { ignored: ctx.ignored }) : null
    const leaderQuotes = list(bf?.leaders?.[0]?.quotes)
    const ownQuotes = bf ? bf.ownQuotes.slice(0, 4) : own ? describedAs(answers, res(own, own.name), 4) : []
    const ourPage = ownCited[0] || null
    if (ourPage) add(ourPage, 'own_page')
    else if (ctx.home) add({ url: ctx.home, title: '' }, 'own_home')
    for (const p of citedOthers.slice(0, 4)) add(p, 'cited')
    return { ...base, leader: leader ? { key: leader.key, name: leader.name, brandId: leader.brandId, first: leader.first, answers: leaderRow?.answers || leader.first, quotes: leaderQuotes } : null, quotes, ownQuotes, page: ourPage ? { url: ourPage.url, title: ourPage.title || titleOf(ctx, ourPage.url), runs: ourPage.runs } : null, cited: citedOthers.slice(0, 6).map((p) => ({ url: p.url, title: p.title, runs: p.runs })), pages }
  }

  if (rung === 'top') {
    const others = named
    const byStyle = {}
    for (const p of list(ctx.result?.prompts)) {
      const all = ctx.answers.filter((r) => r.prompt_id === p.id).length
      const here = answers.filter((r) => r.prompt_id === p.id).length
      const k = p.style || 'own'
      byStyle[k] = { here: (byStyle[k]?.here || 0) + here, of: (byStyle[k]?.of || 0) + all }
    }
    for (const p of ownCited.slice(0, 3)) add(p, 'own_works')
    // The searches of these answers, counted over all the persona's answers: in how many each ran and named the company.
    const here = new Set(answers.map((r) => r.id))
    const rec = searchRecord(ctx.answers, ctx.brands, { ignored: ctx.ignored, keys: true })
    return {
      ...base,
      others: others.map((b) => ({ name: b.name, answers: b.answers })),
      ownCited: ownCited.slice(0, 6).map(({ url, title, runs: x }) => ({ url, title: title || titleOf(ctx, url), runs: x })),
      byStyle,
      winSearches: rec.themes.filter((t) => t.keys.some((k) => here.has(k))).sort((a, b) => b.named - a.named || b.answers - a.answers || a.query.localeCompare(b.query)).slice(0, 6).map((t) => ({ query: t.query, kind: t.kind, answers: t.answers, named: t.named, cited: t.cited })),
      quotes: ctx.own ? describedAs(answers, res(ctx.own, ctx.own.name), 4) : [],
      pages,
    }
  }
  return { ...base, pages }
}

/* ---------- the app's verdicts ---------- */

/**
 * What the AI said about "on the subject" (reason S): whether it said anything (`known`), the pages it said are on
 * the subject (each with the searches it named, or all of them), and the page on the subject of one search.
 */
export function subjectOf(ai, facts) {
  const rows = list(ai?.reasons).filter((r) => r.key === 'S')
  const queries = list(facts?.subject).length ? facts.subject.map((x) => x.query) : list(facts?.subjectQueries)
  const norm = (q) => [...searchTokens(q)].sort().join(' ')
  // The home page is never "the page on the subject" of a search: it is about everything the company does.
  const pages = rows.filter((r) => r.verdict === 'yes' && r.page && pageKind(r.page) !== 'home').map((r) => {
    const named = list(r.items).map((i) => i.text).filter((t) => queries.some((q) => norm(q) === norm(t)))
    return { page: r.page, searches: named.length ? queries.filter((q) => named.some((t) => norm(t) === norm(q))) : queries }
  })
  const known = rows.some((r) => r.verdict === 'yes' && r.page) || rows.some((r) => r.verdict === 'no')
  return { known, pages, pageFor: (q) => pages.find((x) => x.searches.includes(q))?.page || null }
}

const verdict = (key, v, why, extra = {}) => ({ key, label: '', by: 'app', verdict: v, why: short(why, 400), items: [], ...extra })
const pageText = (pagesRead, url) => list(pagesRead).find((p) => p?.ok && urlKey(p.url) === urlKey(url)) || null
const namesOn = (text, brandList, brands) => list(brandList).filter((b) => res(list(brands).find((x) => x.id === b.brandId), b.name).some((re) => re.test(text))).map((b) => b.name)

/**
 * The app's reasons of a rung, from the facts, the checks of the Run, the pages read and the Google / Bing signals.
 * AI reasons are not touched here. Some app reasons need the AI's reply first (not_retrieved C needs B; cited C needs
 * the AI's "appears"): `ai` is the parsed reply when it is known, and those reasons stay `unclear` without it.
 * @param {object} ctx `personaContext`
 * @param {object} facts `rungFacts`
 * @param {{ checks?: object, pagesRead?: Array<object>, signals?: { traffic, hits }, ai?: object, skipped?: string }} o `skipped`: why paid calls were left out, in words ('over budget', 'monthly cap reached'), or ''
 */
export function appReasons(ctx, facts, { checks = {}, pagesRead = [], signals = null, ai = null, skipped = '' } = {}) {
  const out = []
  const company = ctx.own?.name || 'The company'
  const rung = facts.rung
  if (rung === 'not_retrieved') {
    // Which page is on the subject of each search is the AI's (S), never word overlap alone.
    const sub = subjectOf(ai, facts)
    const subj = list(facts.subject).map((x) => { const u = sub.known ? sub.pageFor(x.query) : null; return { ...x, page: u ? { url: u, title: '' } : null } })
    const none = subj.filter((x) => !x.page)
    out.push(!subj.length
      ? verdict('A', 'unclear', `No search asking for options or about a topic ran in ${SEARCH_MIN} or more of these answers.`)
      : !sub.known
        ? verdict('A', 'unclear', `Whether a page of ${company} is on the subject of these searches was not settled (${skipped ? `the reading was skipped: ${skipped}` : 'the AI reading did not say'}).`)
        : none.length
          ? verdict('A', 'yes', `${none.length} of ${subj.length} ${subj.length === 1 ? 'search has' : 'searches have'} no page of ${company} on the subject (of the candidates read: ${list(facts.candidates).map((c) => c.url).join(', ') || 'none'}).`, { targets: none.map((x) => ({ search: x.query, wordings: x.wordings, answers: x.answers, cited: x.cited })) })
          : verdict('A', 'no', `Every search asking for options or about a topic has a page of ${company} on its subject.`))
    // C and F, page by page.
    const withPage = subj.filter((x) => x.page)
    const bOf = (url) => list(ai?.reasons).find((r) => r.key === 'B' && urlKey(r.page) === urlKey(url)) || null
    const groups = checks.robots?.groups || null
    if (!withPage.length) {
      const v = sub.known ? 'no' : 'unclear'
      const why = sub.known ? `No page of ${company} is on the subject of these searches.` : `Whether a page of ${company} is on the subject was not settled${skipped ? ` (the reading was skipped: ${skipped})` : ''}.`
      out.push(verdict('C', v, why))
      out.push(verdict('F', v, why))
    }
    for (const s of withPage) {
      const rank = checks.serp?.[searchKey(s.query)] || null
      const b = bOf(s.page.url)
      const target = { search: s.query, wordings: s.wordings, page: s.page.url, rank: rank ? { google: rank.google?.ours || null, bing: rank.bing?.ours || null, top3: { google: rank.google?.top3 || [], bing: rank.bing?.top3 || [] } } : null }
      if (!rank || !rank.google?.ok || !rank.bing?.ok) out.push(verdict('C', 'unclear', rank?.over ? `The rank check was skipped: ${rank.over === 'cap' ? 'monthly cap reached' : 'over budget'}.` : skipped && !rank ? `The rank check was skipped: ${skipped}.` : 'The rank check could not run for this search.', { page: s.page.url, targets: [target] }))
      else if (b?.verdict === 'yes') out.push(verdict('C', 'no', 'The page does not answer the search fully (reason B), so rank is not the first thing to fix.', { page: s.page.url, targets: [target] }))
      else if (!b || b.verdict !== 'no') out.push(verdict('C', 'unclear', ranksLow(rank) ? 'Not in the top 10 on Google or Bing, and whether the page answers the search is unclear.' : 'Whether the page answers the search is unclear.', { page: s.page.url, targets: [target] }))
      else out.push(verdict('C', ranksLow(rank) ? 'yes' : 'no', ranksLow(rank) ? `Not in the top ${10} on Google (${rank.google.ours ? `#${rank.google.ours.position}` : 'not in the first 20'}) or on Bing (${rank.bing.ours ? `#${rank.bing.ours.position}` : 'not in the first 20'}).` : `${ranksTopExact(rank) ? 'In' : 'A page of the site (which page is not known) is in'} the top 10 on ${ranksTop(rank) ? [rank.google.ours?.position <= 10 ? `Google (#${rank.google.ours.position})` : '', rank.bing.ours?.position <= 10 ? `Bing (#${rank.bing.ours.position})` : ''].filter(Boolean).join(' and ') : 'an engine'}.`, { page: s.page.url, targets: [target] }))
      // F: blocked, or ranks and never retrieved, or never seen by Bing or the bots.
      const block = groups ? robotsBlocks(groups, s.page.url) : null
      const seen = list(ctx.answers).some((r) => pagesOf([...list(r.search_results), ...list(r.cited)]).some((p) => urlKey(p.url) === urlKey(s.page.url)))
      const sig = signals ? pageSignals(s.page.url, signals.traffic, signals.hits) : null
      if (block) out.push(verdict('F', 'yes', `robots.txt blocks OAI-SearchBot for this page (${block.rule}, group "${block.group}").`, { page: s.page.url, issue: 'robots', targets: [{ ...target, evidence: block }] }))
      // Behind Google's redirect only the site is known, not the page: that alone never says "this page ranks".
      else if (rank?.google?.ok && rank?.bing?.ok && ranksTopExact(rank) && !seen) out.push(verdict('F', 'yes', `It ranks in the top 10 for this search and was never retrieved in this persona's ${ctx.answers.length} answers.`, { page: s.page.url, issue: 'not_indexed', targets: [target] }))
      // "Never crawled" only where the company's Bing data and bot hits are connected: without them every page looks so.
      else if (sig && crawlDataConnected(signals) && neverSeen(sig)) out.push(verdict('F', 'yes', 'No Bing impressions, and no Bingbot or OAI-SearchBot visit in 90 days.', { page: s.page.url, issue: 'never_crawled', targets: [{ ...target, evidence: sig }] }))
      else if (!groups && !sig) out.push(verdict('F', 'unclear', 'robots.txt and the Bing data could not be read.', { page: s.page.url }))
      else if (!crawlDataConnected(signals)) out.push(verdict('F', 'unclear', `${groups ? 'Not blocked by robots.txt. ' : ''}Whether Bing and the bots have seen the page cannot be told: the company's Bing data or bot hits are not connected.`, { page: s.page.url }))
      else out.push(verdict('F', 'no', `Not blocked, and seen by Bing or the bots${sig ? ` (Bing impressions ${sig.bing_impressions}, Bingbot ${sig.bingbot}, OAI-SearchBot ${sig.oai})` : ''}.`, { page: s.page.url, evidence: sig }))
    }
    out.push(list(facts.rivals).length
      ? verdict('E', 'yes', `ChatGPT searched for ${facts.rivals.map((x) => `${x.name} (in ${x.answers} answers)`).join(', ')} by name, and for nothing else in those searches.`, { targets: facts.rivals })
      : verdict('E', 'no', list(facts.untracked).length ? `The names searched alone are not tracked competitors: ${facts.untracked.map((x) => x.name).join(', ')}.` : 'No search names one tracked competitor alone.', { untracked: list(facts.untracked) }))
  }

  if (rung === 'retrieved') {
    const p = facts.page
    // On the subject is the AI's (S), and "irrelevant" (B) must agree: C never says "no page on the subject" from word overlap.
    const sub = subjectOf(ai, facts)
    const bIs = list(ai?.reasons).find((r) => r.key === 'B')?.verdict || ''
    const retrievedOn = p && sub.pages.some((x) => urlKey(x.page) === urlKey(p.url))
    const other = sub.pages.find((x) => !p || urlKey(x.page) !== urlKey(p.url))
    if (!p) out.push(verdict('C', 'unclear', 'No page of the company was retrieved without being cited.'))
    else if (!facts.subjectSearches) out.push(verdict('C', 'unclear', `No search asking for options or about a topic ran in ${SEARCH_MIN} or more of these answers.`))
    else if (!sub.known) out.push(verdict('C', 'unclear', `Whether a page of ${company} is on the subject was not settled (the AI reading did not say).`, { page: p.url }))
    else if (other) out.push(verdict('C', 'no', `A page of ${company} is on the subject: ${other.page}.`, { page: p.url, subject: other.page }))
    else if (p.kind !== 'home' && retrievedOn) out.push(verdict('C', 'no', 'The page retrieved is on the subject of the searches.', { page: p.url }))
    else if (p.kind !== 'home' && bIs !== 'yes') out.push(verdict('C', 'unclear', `The reading says no page of ${company} is on the subject, and does not say the page retrieved is off it (reason B): not settled.`, { page: p.url }))
    else out.push(verdict('C', 'yes', `The page retrieved is ${p.kind === 'home' ? 'the home page' : 'not on the subject of the searches'}, and no page of ${company} is on their subject (of the candidates read: ${[p.url, ...list(facts.candidates).map((c) => c.url)].join(', ')}).`, { page: p.url }))
    const cited = list(facts.citedAll).length ? list(facts.citedAll) : list(facts.cited)
    const all = cited.length && cited.every((x) => !x.brand)
    const lists = list(facts.cited).filter((x) => !x.brand).slice(0, 3).map((x) => { const t = pageText(pagesRead, x.url); return { url: x.url, title: x.title, runs: x.runs, names: t ? namesOn(t.text, facts.named, ctx.brands) : null, listsUs: t ? res(ctx.own, ctx.own?.name).some((re) => re.test(t.text)) : null } })
    out.push(!cited.length ? verdict('E', 'unclear', 'No page was cited in these answers.') : all ? verdict('E', 'yes', `Every page cited in these answers (${cited.length}) is a third party's: none is ${company}'s or the site of a brand named.`, { targets: lists }) : verdict('E', 'no', `${cited.filter((x) => x.brand).length} of the ${cited.length} pages cited are brands' own sites.`))
    const read = p ? list(pagesRead).find((x) => urlKey(x.url) === urlKey(p.url)) : null
    if (!p) out.push(verdict('F', 'unclear', 'No page of the company was retrieved without being cited.'))
    else if (!read) out.push(verdict('F', 'unclear', skipped ? `The page was not read: ${skipped}.` : 'The page was not read.', { page: p.url }))
    else if (!read.ok) out.push(verdict('F', 'yes', `The page could not be read (${read.error || 'no text'}).`, { page: p.url, issue: 'unreadable' }))
    else if (read.rendered) out.push(verdict('F', 'yes', 'The page has text only once JavaScript runs: a plain reader gets none.', { page: p.url, issue: 'needs_js' }))
    else out.push(verdict('F', 'no', 'The page reads without a browser.', { page: p.url }))
  }

  if (rung === 'cited') {
    const p = facts.page
    const t = p ? pageText(pagesRead, p.url) : null
    const appears = ai?.appears || null
    if (!p) out.push(verdict('C', 'unclear', 'No page of the company was cited in these answers.'))
    else if (!t) out.push(verdict('C', 'unclear', 'The cited page could not be read.', { page: p.url }))
    else {
      const names = namesOn(t.text, facts.all, ctx.brands)
      const listLike = names.length >= 2
      const how = appears?.appears || ''
      if (!how) out.push(verdict('C', 'unclear', `The page names ${names.length} of the brands named in these answers; how ${company} appears on it is unclear.`, { page: p.url, names }))
      else out.push(verdict('C', listLike && ['author_only', 'not_named'].includes(how) ? 'yes' : 'no', `${listLike ? `A list: the page names ${names.join(', ')}` : `Not a list: the page names ${names.length} of the brands named`}; ${company} appears on it as ${APPEARS[how] || how}.`, { page: p.url, names, appears: how }))
    }
  }

  if (rung === 'qualified') {
    const caveats = list(ai?.caveats)
    const hits = []
    for (const c of caveats) {
      for (const x of list(facts.cited)) {
        const tx = pageText(pagesRead, x.url)
        if (tx && tokenShare(c.quote, tx.text) >= 0.5 && !hits.some((h) => h.page === x.url && h.quote === c.quote)) hits.push({ page: x.url, quote: c.quote, kind: c.kind })
      }
    }
    if (!caveats.length) out.push(verdict('E', 'unclear', ai ? 'No caveat was sorted.' : 'The caveats were not sorted.'))
    else out.push(hits.length ? verdict('E', 'yes', `A page of another site cited in these answers carries the words of the caveat: ${uniq(hits.map((h) => h.page)).join(', ')}.`, { targets: hits }) : verdict('E', 'no', 'No page of another site cited here carries the words of a caveat.'))
  }

  if (rung === 'listed') {
    out.push(list(facts.recommended).length ? verdict('C', 'no', `Recommended in these answers: ${facts.recommended.map((b) => `${b.name} (${b.answers})`).join(', ')}.`) : verdict('C', 'yes', 'No tracked brand is recommended in these answers: ChatGPT lists without picking.'))
  }

  if (rung === 'recommended') {
    const l = facts.leader
    const read = list(facts.cited).map((x) => pageText(pagesRead, x.url)).filter(Boolean)
    if (!l) out.push(verdict('D', 'unclear', 'No other brand is named first in these answers.'))
    else if (!read.length) out.push(verdict('D', 'unclear', 'No cited page could be read.'))
    else {
      const lb = ctx.brands.find((b) => b.id === l.brandId)
      const them = read.filter((t) => res(lb, l.name).some((re) => re.test(t.text))).length
      const us = read.filter((t) => res(ctx.own, ctx.own?.name).some((re) => re.test(t.text))).length
      out.push(verdict('D', them > us && them >= 2 ? 'yes' : 'no', `Of the ${read.length} cited pages read, ${them} name ${l.name} and ${us} name ${company}.`, { counts: { them, us, read: read.length }, targets: read.filter((t) => res(lb, l.name).some((re) => re.test(t.text))).map((t) => ({ url: t.url })) }))
    }
  }

  if (rung === 'top') {
    const others = list(facts.others)
    out.push(others.length < 2 ? verdict('B', 'yes', `Only ${others.length} other ${others.length === 1 ? 'brand is' : 'brands are'} named in these answers.`) : verdict('B', 'no', `${others.length} other brands are named in these answers.`))
    const top = list(facts.ownCited)[0]
    out.push(top && top.runs * 2 > facts.answers ? verdict('C', 'yes', `One page of ${company} is cited in ${top.runs} of these ${facts.answers} answers: ${top.url}.`, { page: top.url }) : verdict('C', 'no', top ? `The page of ${company} cited most is cited in ${top.runs} of these ${facts.answers} answers.` : `No page of ${company} is cited in these answers.`))
    const rows = Object.entries(facts.byStyle || {}).filter(([, v]) => v.of)
    out.push(verdict('S', 'info', rows.map(([k, v]) => `${STYLE_BY_KEY[k]?.label || 'Your own'} ${v.here} of ${v.of}`).join(' · ') || 'No answer by style.'))
  }
  return out.map((r) => ({ ...r, label: REASONS[rung]?.[r.key]?.label || r.key }))
}

/* ---------- the AI reading ---------- */

const ROLES = {
  own_subject: (p) => `a page of the company that looks on the subject of the search "${p.search}"`,
  own_candidate: () => 'a candidate page of the company (it shares words with the searches: say whether it is on their subject, S)',
  own_retrieved: () => 'the page of the company that was in the search results and not cited (also a candidate for S)',
  own_cited: () => 'the page of the company that was cited while the company was not named',
  own_page: () => 'the page of the company cited most in these answers',
  own_home: () => "the company's home page (read so you know what the company offers)",
  own_pricing: () => "the company's pricing page",
  own_works: () => 'a page of the company cited in these answers',
  cited: (p) => (p.search ? `a page cited in the answers where the search "${p.search}" ran` : 'a page of others cited in these answers'),
  leader: (p) => `${p.brand}'s own page, cited in these answers`,
}
const pageBlock = (p, i) => (p.ok ? `<page ${i + 1} · ${p.url} · ${(ROLES[p.role] || ROLES.cited)(p)}>\n${p.text}\n</page ${i + 1}>` : `<page ${i + 1} · ${p.url} · ${(ROLES[p.role] || ROLES.cited)(p)}> could not be read </page ${i + 1}>`)
const bullets = (xs) => list(xs).map((q) => `- "${q}"`).join('\n')

/**
 * The AI reasons of a rung that have no evidence to be judged on: they are "unclear" by the app and not asked.
 * Listed A/B with no quote about the company nor about a recommended brand; recommended A/B with none about either
 * side, C with no "recommended" quote; cited E with no quote about the brands named; qualified with no caveat quote.
 * @returns {Record<string, string>} reason key -> why
 */
export function evidenceGaps(facts) {
  const r = facts?.rung
  const none = (xs) => !list(xs).some((x) => str(x))
  /** @type {Record<string, string>} */
  const out = {}
  if (r === 'listed' && none(facts.quotes) && none(list(facts.recommended).flatMap((b) => list(b.quotes)))) out.AB = 'No quote of ChatGPT about you or about a recommended brand on this rung: nothing to compare.'
  if (r === 'recommended') {
    if (none(facts.leader?.quotes) && none(facts.ownQuotes) && none(facts.quotes)) out.AB = 'No quote of ChatGPT about the #1 or about you on this rung: nothing to compare.'
    if (none(facts.quotes)) out.C = 'No quote recommending you on this rung: nothing to read.'
  }
  if (r === 'cited' && none(list(facts.named).flatMap((b) => list(b.quotes)))) out.E = 'No quote of ChatGPT about the brands named on this rung: no category word to read.'
  if (r === 'qualified' && none(facts.quotes)) for (const k of ['A', 'B', 'C', 'D']) out[k] = 'No caveat quote of ChatGPT on this rung: nothing to sort.'
  return out
}
/** The AI reasons of a rung still to ask, once the gaps are left out. */
export const openReasons = (facts) => { const gaps = evidenceGaps(facts); return aiReasons(facts?.rung).filter((k) => !gaps[k]) }
/** The reading of a rung where nothing is left to ask: every AI reason "unclear" with its gap, or "not read". */
export const gapsAi = (facts, why = 'Not read.') => {
  const gaps = evidenceGaps(facts)
  const u = unclearAi(facts.rung, why)
  return { ...u, reasons: u.reasons.map((r) => (gaps[r.key] ? { ...r, why: gaps[r.key] } : r)) }
}

/** The quotes of ChatGPT the AI may cite for a rung (a quote the reply gives must be one of these, or in a page). */
export function rungQuotes(facts) {
  return uniq([
    ...list(facts.quotes), ...list(facts.ownQuotes), ...list(facts.leader?.quotes),
    ...list(facts.named).flatMap((b) => list(b.quotes)), ...list(facts.recommended).flatMap((b) => list(b.quotes)),
  ])
}

/** The facts of a rung, as the request gives them (counted by the app). */
export function factsText(facts, company) {
  const s = list(facts.searches)
  const out = [`${facts.answers} of the persona's ${facts.of} answers are on this rung.`]
  out.push(s.length ? `SEARCHES that ran in ${SEARCH_MIN} or more of them (word for word; kind; in how many):\n${s.map((t) => `- "${t.query}"${t.wordings.length > 1 ? ` (also: ${t.wordings.slice(1, 3).map((w) => `"${w}"`).join(', ')})` : ''} · ${t.kind} · ${t.answers}`).join('\n')}` : `SEARCHES: none ran in ${SEARCH_MIN} or more of these answers.`)
  if (facts.rung === 'not_retrieved') out.push(`THE CANDIDATE PAGES OF ${company} (the pages sharing the most words with the searches; whether one is on the subject is for you to say, S): ${list(facts.candidates).map((c) => c.url).join(', ') || '(none)'}\nWHERE EACH SEARCH RAN, THE PAGES CITED:\n${list(facts.subject).map((x) => `- "${x.query}": ${x.cited.length ? x.cited.map((p) => `${p.url} (${p.runs})`).join(', ') : '(none)'}`).join('\n') || '(none)'}`)
  if (facts.rung === 'retrieved') out.push(`THE PAGE OF ${company} RETRIEVED, NOT CITED: ${facts.page ? `${facts.page.url} (in ${facts.page.runs} answers)` : '(none)'}\nTHE OTHER CANDIDATE PAGES OF ${company} (for S): ${list(facts.candidates).map((c) => c.url).join(', ') || '(none)'}\nTHE PAGES CITED INSTEAD: ${list(facts.cited).map((p) => `${p.url} (${p.runs})`).join(', ') || '(none)'}`)
  if (facts.rung === 'cited') out.push(`THE PAGE OF ${company} CITED: ${facts.page ? `${facts.page.url} (in ${facts.page.runs} answers)` : '(none)'}\nTHE BRANDS NAMED INSTEAD: ${list(facts.named).map((b) => `${b.name} (in ${b.answers})`).join(', ') || '(none)'}`)
  if (facts.rung === 'qualified') out.push(`THE PRICING PAGE OF ${company}: ${facts.pricing ? facts.pricing.url : '(none found)'}`)
  if (facts.rung === 'listed') out.push(`RECOMMENDED IN THESE ANSWERS (tracked brands): ${list(facts.recommended).map((b) => `${b.name} (in ${b.answers})`).join(', ') || '(none)'}\n${company}'s average place in the list: ${facts.position ?? '–'}\nTHE PERSONA'S PRIORITY: ${facts.priority === 'strongest' ? 'none: give the strongest of price, time and proof' : facts.priority}`)
  if (facts.rung === 'recommended') out.push(`THE #1 (named first most often in these answers): ${facts.leader ? `${facts.leader.name} (first in ${facts.leader.first})` : '(none)'}`)
  return out.join('\n\n')
}
/** ChatGPT's quotes of a rung, labeled. */
function quotesText(facts, company) {
  const out = []
  if (list(facts.quotes).length) out.push(`ABOUT ${company} (${facts.rung === 'qualified' ? 'the caveats: each quote is one' : 'the label quotes'}):\n${bullets(facts.quotes)}`)
  if (list(facts.ownQuotes).length) out.push(`OTHER LINES ABOUT ${company}:\n${bullets(facts.ownQuotes)}`)
  for (const b of list(facts.named)) if (list(b.quotes).length) out.push(`ABOUT ${b.name}:\n${bullets(b.quotes)}`)
  for (const b of list(facts.recommended)) if (list(b.quotes).length) out.push(`ABOUT ${b.name} (recommended):\n${bullets(b.quotes)}`)
  if (facts.leader && list(facts.leader.quotes).length) out.push(`ABOUT ${facts.leader.name} (the #1):\n${bullets(facts.leader.quotes)}`)
  return out.join('\n\n') || '(none)'
}

/** The request of the AI reading of one rung (`prompt_diagnose`). */
export function buildDiagnosePrompt({ company = 'The company', result, facts, pagesRead = [], template = DEFAULT_SETTINGS.prompt_diagnose }) {
  const rung = facts.rung
  const open = openReasons(facts)
  const fillCo = (t) => str(t).replaceAll('{company}', company)
  const reasons = open.filter((k) => REASONS[rung][k].ask || (rung === 'qualified' && open.length)).map((k) => {
    const r = REASONS[rung][k]
    if (rung === 'qualified' && !r.ask) return `- ${k} · ${r.label}: decided from the caveats you sort (no entry needed).`
    return `- ${k} · ${r.label}: ${fillCo(r.ask)}${r.items ? ` Items: ${fillCo(r.items)}.` : ' No items.'}`
  }).join('\n')
  const extra = [
    rung === 'qualified' ? `- "caveats": every quote under ABOUT ${company} above, sorted: "kind" A (${CAVEATS.A}), B (${CAVEATS.B}), C (${CAVEATS.C}) or D (${CAVEATS.D}); "quote" copied exactly; "why" at most 20 words. Whether a caveat is true is not for you to say.` : '',
    rung === 'cited' ? `- "appears": how ${company} appears on its cited page: {"url": its address exactly as given, "appears": "entry" (one of the listed options, like the others) | "author_only" (the publisher or author, not one of the options) | "mentioned" (named in passing) | "not_named" (the page text does not name it)}. null when that page could not be read.` : '',
  ].filter(Boolean).join('\n') || '(nothing else)'
  const persona = PERSONA_BY_KEY[result?.persona]
  return fill(template, {
    company,
    persona: persona ? `${persona.label} (${persona.definition})` : str(result?.label) || '(none)',
    rung: `${RUNGS[rung]?.label || rung}: ${RUNGS[rung]?.rule || ''}`,
    prompt: list(result?.prompts).map((p) => `- ${p.style ? STYLE_BY_KEY[p.style]?.label || p.style : 'Another wording'}: ${p.text}`).join('\n') || str(result?.text),
    facts: factsText(facts, company),
    quotes: quotesText(facts, company),
    reasons: reasons || '(none)',
    extra,
    pages: list(pagesRead).map(pageBlock).join('\n\n') || '(no page could be read)',
  })
}

/**
 * The reply of the AI reading of one rung, kept to what was given: only the AI reasons of that rung (an app reason is
 * never taken from it); verdicts yes / no / unclear; "why" at most 35 words; a quote that is not, word for word, in
 * the quotes or the page texts given makes the verdict `unclear`; a page must be one that was given (else ''); items
 * at most 5, each at most 200 characters, an item whose quote is not found is dropped. A reason with several pages
 * (not_retrieved B) may come once per page. An open reason the reply left out is `unclear`.
 * @returns {{ reasons: Array<object>, caveats: Array<{ quote, kind, why }>, appears: { url, appears } | null }}
 */
/** A "why" that says the evidence was missing: the verdict cannot be "yes" or "no". */
// Only explicit wording about the quotes or lines given: a finding such as "our page gives no evidence of results" stays a finding.
const NO_EVIDENCE = /\bno (chatgpt )?(quotes?|lines?) (about [^.]{1,40} )?(exist|exists|are given|were given|is given|was given|on this rung)\b|\bnothing to compare\b|\bno comparison can be made\b/i

export function parseDiagnose(text, { rung, quotes = [], pagesRead = [], facts = null } = {}) {
  const p = parseJsonReply(text)
  const gaps = facts ? evidenceGaps(facts) : {}
  const open = aiReasons(rung).filter((k) => !gaps[k])
  const pool = [...list(quotes), ...list(pagesRead).filter((x) => x?.ok).map((x) => x.text)]
  const pageGiven = (u) => { const g = list(pagesRead).find((x) => str(u) && urlKey(x.url) === urlKey(u)); return g ? g.url : '' }
  const perPage = (k) => Boolean(REASONS[rung]?.[k]?.page)
  const out = []
  for (const r of list(p?.reasons)) {
    const key = str(r?.key).toUpperCase()
    if (!open.includes(key)) continue
    const page = pageGiven(r?.page)
    if (out.some((x) => x.key === key && (!perPage(key) || urlKey(x.page) === urlKey(page)))) continue
    let v = str(r?.verdict).toLowerCase()
    if (!VERDICTS.includes(v)) v = 'unclear'
    const quote = str(r?.quote).replace(/^["'“”\s]+|["'“”\s]+$/g, '')
    if (quote && !quoteIn(quote, pool)) v = 'unclear'
    // Missing evidence is "unclear", whatever verdict came with it.
    if (v !== 'unclear' && key !== 'S' && NO_EVIDENCE.test(str(r?.why))) v = 'unclear'
    const items = list(r?.items).map((x) => (typeof x === 'string' ? { text: x, quote: '' } : { text: str(x?.text), quote: str(x?.quote).replace(/^["'“”\s]+|["'“”\s]+$/g, '') }))
      .map((x) => ({ text: short(x.text, 200), quote: short(x.quote, 300) }))
      .filter((x) => x.text && (!x.quote || quoteIn(x.quote, pool)))
      .slice(0, 5)
    out.push({ key, label: REASONS[rung][key].label, by: 'ai', verdict: v, why: words(r?.why, 35), quote: v === 'unclear' && quote && !quoteIn(quote, pool) ? '' : quote, page, items })
  }
  for (const k of open) if (!out.some((x) => x.key === k) && !(rung === 'qualified')) out.push({ key: k, label: REASONS[rung][k].label, by: 'ai', verdict: 'unclear', why: 'The reading gave no answer.', quote: '', page: '', items: [] })
  for (const [k, why] of Object.entries(gaps)) if (!out.some((x) => x.key === k) && rung !== 'qualified') out.push({ key: k, label: REASONS[rung][k].label, by: 'ai', verdict: 'unclear', why, quote: '', page: '', items: [] })
  const qpool = list(quotes)
  const caveats = rung === 'qualified'
    ? list(p?.caveats).map((c) => ({ quote: str(c?.quote).replace(/^["'“”\s]+|["'“”\s]+$/g, ''), kind: str(c?.kind).toUpperCase(), why: words(c?.why, 20) })).filter((c) => CAVEATS[c.kind] && c.quote && quoteIn(c.quote, qpool)).slice(0, 8)
    : []
  const a = rung === 'cited' && p?.appears && typeof p.appears === 'object' ? p.appears : null
  const aUrl = a ? pageGiven(a.url) : ''
  const appears = aUrl && list(pagesRead).some((x) => x.ok && urlKey(x.url) === urlKey(aUrl)) && APPEARS[str(a.appears).toLowerCase()] ? { url: aUrl, appears: str(a.appears).toLowerCase() } : null
  // The qualified rung: A to D are decided by the caveats (B and D may also come as entries, for their items and page).
  if (rung === 'qualified') {
    for (const k of ['A', 'B', 'C', 'D']) {
      const mine = caveats.filter((c) => c.kind === k)
      const given = out.find((x) => x.key === k)
      const row = { key: k, label: REASONS.qualified[k].label, by: 'ai', verdict: mine.length ? 'yes' : caveats.length ? 'no' : 'unclear', why: mine.length ? `${mine.length} ${mine.length === 1 ? 'caveat is' : 'caveats are'} ${CAVEATS[k]}.` : caveats.length ? `No caveat is ${CAVEATS[k]}.` : gaps[k] || 'No caveat was sorted.', quote: mine[0]?.quote || '', page: given?.page || '', items: given?.items?.length ? given.items : mine.map((c) => ({ text: c.why || c.quote, quote: c.quote })) }
      if (given) Object.assign(given, row)
      else out.push(row)
    }
  }
  return { reasons: out, caveats, appears }
}
export const APPEARS = { entry: 'one of the listed options, like the others', author_only: 'the publisher or author, not one of the listed options', mentioned: 'named in passing', not_named: 'not named in the page text' }

/**
 * One rung as it is saved: its count, the facts, every reason with its verdict (the app's and the AI's together,
 * in the order of the spec), and the lessons of the top rung. An app reason always comes from `app`.
 */
export function finishRung(facts, app = [], ai = null, { lessons = [], pagesRead = [], over = false } = {}) {
  const order = Object.keys(REASONS[facts.rung] || {})
  // No reading at all (no call was made): the AI reasons are "unclear". The top rung's AI part is its lessons.
  if (!ai && facts.rung !== 'top') ai = gapsAi(facts)
  const fromAi = list(ai?.reasons).filter((r) => REASONS[facts.rung]?.[r.key]?.by === 'ai')
  const reasons = [...list(app).filter((r) => REASONS[facts.rung]?.[r.key]?.by === 'app'), ...fromAi]
    .map((r) => (over && r.by === 'ai' && r.verdict === 'unclear' && r.why === 'The reading gave no answer.' ? { ...r, why: 'Not read: over budget.' } : r))
    .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
  const { pages, ...kept } = facts
  // What each cited page that was read is (a table, a list, prices, steps), for the content of the recommendations.
  const fmt = (p) => { const t = list(pagesRead).find((x) => x?.ok && urlKey(x.url) === urlKey(p.url)); return t ? { ...p, format: pageFormat(t.text) } : p }
  if (Array.isArray(kept.subject)) kept.subject = kept.subject.map((s) => ({ ...s, cited: list(s.cited).map(fmt) }))
  if (Array.isArray(kept.cited)) kept.cited = kept.cited.map(fmt)
  const withFmt = reasons.map((r) => (r.key === 'A' && facts.rung === 'not_retrieved' ? { ...r, targets: list(r.targets).map((t) => ({ ...t, cited: list(t.cited).map(fmt) })) } : r))
  return {
    answers: facts.answers,
    active: true,
    reasons: withFmt,
    facts: { ...kept, caveats: list(ai?.caveats), appears: ai?.appears || null },
    lessons: list(lessons),
    pages: list(pagesRead).map((p) => ({ url: p.url, role: p.role, ok: Boolean(p.ok), rendered: Boolean(p.rendered), error: str(p.error) })),
  }
}
/** The AI reasons of a rung all `unclear`, when its reading could not be made (over budget, or the call failed). */
export const unclearAi = (rung, why) => ({ reasons: aiReasons(rung).map((k) => ({ key: k, label: REASONS[rung][k].label, by: 'ai', verdict: 'unclear', why, quote: '', page: '', items: [] })), caveats: [], appears: null })

/**
 * The whole diagnosis of a persona as saved in `fo_prompt_results.analysis`: the ladder counts (to tell whether it is
 * still current), the summary, every rung (active ones with their reasons; the others with their count only), the
 * gate. `rungs` maps a rung key to what `finishRung` returned.
 */
export function diagnosisRecord({ result, summary, rungs = {}, outcome = '', gate = null, cost = 0 }) {
  const ladder = summary?.ladder || { counts: {}, active: [] }
  const all = Object.fromEntries(RUNG_KEYS.map((k) => [k, rungs[k] || { answers: ladder.counts?.[k] || 0, active: false }]))
  return { kind: DIAGNOSIS_KIND, v: DIAGNOSIS_VERSION, outcome, ladder: ladder.counts, active: ladder.active, summary: summary ? { ...summary, ladder: undefined } : null, rungs: all, gate: gate?.verdict || '', cost, persona: str(result?.persona) }
}

/** What a cited page is, by its text as the app read it: a table, a list, prices, steps (any that apply). */
export function pageFormat(text) {
  const t = str(text)
  if (!t) return []
  const out = []
  if ((t.match(/ \| /g) || []).length >= 6) out.push('table')
  if ((t.match(/^\s*-\s+\S/gm) || []).length >= 5 || (t.match(/^#{2,3} /gm) || []).length >= 5) out.push('list')
  if (/[$€£]\s?\d/.test(t)) out.push('prices')
  if (/\bstep\s*\d|^\s*\d+[.)]\s+\S/im.test(t)) out.push('steps')
  return out
}

/* ---------- the pages that won, across the company ---------- */

/**
 * The company's pages cited in answers on the `top` or `recommended` rung of any persona, over the latest Runs of
 * its Scenarios (`groups`: { runs } each, read with `id, status, cited, mention_labels`: the answer text is not needed,
 * since both rungs are the answers labeled "recommended"): a page here is "winning" and is not modified (low-risk rule).
 * @returns {Set<string>} `urlKey`s
 */
export function winningPages(groups, brands) {
  const own = list(brands).find((b) => b.is_own)
  const out = new Set()
  if (!own) return out
  for (const g of list(groups)) {
    for (const r of list(g.runs).filter((x) => x.status === 'ok')) {
      // Labeled "recommended" for the company = on the rung "recommended" or "#1" (a label exists only where it is named).
      if (str(r.mention_labels?.[own.id]?.label).toLowerCase() !== 'recommended') continue
      for (const p of pagesOf(r.cited)) if (ownsDomain(own, p.domain)) out.add(urlKey(p.url))
    }
  }
  return out
}

/** The searches of a rung word for word (the themes in SEARCH_MIN or more answers). */
export const searchesOfRung = (rung) => uniq(list(rung?.facts?.searches).flatMap((t) => [t.query, ...list(t.wordings).slice(1, 2)]))

/** The persona's answers in the "top" rung, as a result the "why you win" request reads (`buildWorksPrompt`). */
export function topAsResult(result, ctx, facts) {
  const answers = rungAnswers(ctx, 'top')
  return { ...result, runs: answers.length, own: { ...(result?.own || {}), x: answers.length }, searchesNamed: searchThemes(answers), ownQuotes: list(facts.quotes) }
}

export { RUNGS, RUNG_KEYS, DIAGNOSED, RUNG_MIN, brandKey }

/**
 * The summary of a persona as the page and the report show it: the saved diagnosis's, or, before one is saved, what
 * the persona's result already counts (no label counts then).
 */
export function summaryOf(r, saved = null) {
  const a = saved?.analysis?.kind === DIAGNOSIS_KIND ? saved.analysis : null
  if (a?.summary) return { ...a.summary, ladder: r?.ladder || { counts: a.ladder || {}, active: list(a.active) } }
  if (!r?.own) return null
  const rival = list(r.ranking).find((b) => !b.own && !b.ignored) || null
  return {
    label: str(r.label), persona: str(r.persona), set: str(r.set), n: r.runs, hasOwn: true, ladder: r.ladder || { counts: {}, active: [] },
    mentioned: { x: r.own.x || 0, n: r.runs, pct: r.runs ? Math.round(((r.own.x || 0) / r.runs) * 100) : 0 },
    labels: null,
    first: r.own.first || 0,
    retrieved: { answers: r.reach?.found?.x || 0, pages: list(r.reach?.found?.pages).map((p) => ({ url: p.url || `https://${p.domain}/`, title: p.title, runs: p.runs })) },
    cited: { answers: r.reach?.cited?.x || 0, pages: list(r.reach?.cited?.pages).map((p) => ({ url: p.url || `https://${p.domain}/`, title: p.title, runs: p.runs })) },
    rival: rival ? { name: rival.name, answers: rival.runs } : null,
  }
}
/** The verdict of a reason, in words. */
export const VERDICT_LABELS = { yes: 'Yes', no: 'No', unclear: 'Unclear', info: 'Fact' }
/** What a rung that is shown but not diagnosed says. */
export const RUNG_NOTE = { none: 'No action: ChatGPT names no company in these answers.', memory: 'No action: ChatGPT ran no web search in these answers.', unlabeled: 'Label first: these answers name you and have no label yet.' }
/** The actions that came from one persona's diagnosis and one of its rungs (by their evidence). */
export const actionsOfRung = (actions, resultId, rung) => list(actions).filter((a) => list(a.evidence).some((e) => e.result_id === resultId && e.rung === rung))
