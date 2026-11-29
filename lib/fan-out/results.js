// Fan-Out Engine: the results of a Run, prompt by prompt.
//
// Each prompt of a Scenario is asked several times. For each prompt the app counts, by fixed rules:
//   1. Does ChatGPT name companies in its answers at all? If not, there is nothing to do for that prompt.
//   2. If it does: who is named most (the top three), and where does the company stand?
//   3. Where the company is named most: which of its pages ChatGPT cited. That is what works.
//   4. Where others are named more: which pages ChatGPT cited in the answers that name them, and how far the
//      company's own pages got (not found / found and not used / cited and not named).
// The AI then reads those pages and writes the estimate: why the winner was a fit for the prompt, what the
// company needs to have, and the actions. It never touches a count.

import { nameMatchers } from '../prompt-tests/derive.js'
import { DEFAULT_SETTINGS, FORM_LABELS, fill, parseJsonReply, promptLabel, sortPrompts } from './core.js'
import { namedOrder, share } from './score.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const host = (d) => str(d).toLowerCase().replace(/^www\./, '')

export const VERDICTS = { none: 'No companies recommended', first: 'You are named most', behind: 'Others are named more' }
/** ChatGPT "names companies" for a prompt when it does so in at least this share of its answers (3 of 10). */
export const MIN_NAMED_SHARE = 0.3
/** Brands looked at when the company is not the one named most. */
export const TOP = 3

/** The kinds of action. Only an article goes to AEO Generation (later); the others are done by hand on the site or off it. */
export const ACTION_TYPES = {
  article: { label: 'Article', kind: 'article', hint: 'New content, written by AEO Generation' },
  commercial_page: { label: 'New commercial page', kind: 'manual', hint: 'A page that presents the company as a provider for this need' },
  core_page: { label: 'Change a core page', kind: 'manual', hint: 'Home, pricing, how it works or another existing page' },
  faq: { label: 'FAQ entry', kind: 'manual', hint: 'A question and answer added to an existing page' },
  off_site: { label: 'Get listed elsewhere', kind: 'manual', hint: 'A list, directory or review page ChatGPT cites' },
}
export const kindOf = (type) => ACTION_TYPES[type]?.kind || 'manual'

/** True when a site belongs to a tracked brand (its domains on file). */
export function ownsDomain(brand, domain) {
  const d = host(domain)
  return list(brand?.domains).some((x) => { const b = host(x); return b && (d === b || d.endsWith(`.${b}`)) })
}

/**
 * True when a site is named after a brand that has no domain on file ("HubSpot CRM" -> hubspot.com,
 * "Signal by NFX" -> signal.nfx.com). Names shorter than four letters are not guessed.
 */
export function namedAfter(name, domain) {
  const slug = str(name).toLowerCase().replace(/[^a-z0-9]+/g, '')
  const parts = host(domain).split('.')
  const labels = parts.slice(0, -1).filter((l) => l.length >= 4)
  return slug.length >= 4 && (parts.join('').includes(slug) || labels.some((l) => slug.startsWith(l) || slug.endsWith(l)))
}

/** Is this site the brand's own? By its domains when it is tracked with some, by its name otherwise. */
export function siteOf(entry, brands, domain) {
  const brand = list(brands).find((b) => b.id === entry.brandId)
  return brand && list(brand.domains).length ? ownsDomain(brand, domain) : namedAfter(entry.name, domain)
}

const pagesOf = (rows) => [...new Map(list(rows).filter((c) => c && (c.url || c.domain)).map((c) => [c.url || c.domain, { url: str(c.url), domain: host(c.domain), title: str(c.title) }])).values()]

/** Counts pages over a set of runs: in how many runs each was seen, most first. `pick` returns the pages of one run. */
function countPages(runs, pick) {
  const by = new Map()
  for (const r of runs) for (const p of pick(r)) {
    const key = p.url || p.domain
    const row = by.get(key) || { ...p, runs: 0 }
    row.runs += 1
    by.set(key, row)
  }
  return [...by.values()].sort((a, b) => b.runs - a.runs || a.domain.localeCompare(b.domain) || a.url.localeCompare(b.url))
}

function countSearches(runs) {
  const by = new Map()
  for (const r of runs) for (const q of new Set(list(r.fan_out).map(str).filter(Boolean))) by.set(q, (by.get(q) || 0) + 1)
  return [...by.entries()].map(([q, n]) => ({ q, runs: n })).sort((a, b) => b.runs - a.runs || a.q.localeCompare(b.q))
}

/**
 * The result of one prompt in one Run, counted from its answers.
 * @param {object} prompt { id, form, angle_no, angle, prompt }
 * @param {Array<object>} runs every capture of the Run (those of other prompts and failed ones are ignored)
 * @param {Array<object>} brands tracked brands (one may be `is_own`)
 */
export function promptResult(prompt, runs, brands, { minShare = MIN_NAMED_SHARE, top = TOP } = {}) {
  const ok = list(runs).filter((r) => r.status === 'ok' && r.prompt_id === prompt.id)
  const n = ok.length
  const own = list(brands).find((b) => b.is_own) || null
  const orders = new Map(ok.map((r) => [r.id, namedOrder(r, brands)]))
  const namesAny = ok.filter((r) => orders.get(r.id).length > 0).length
  const recommends = n > 0 && namesAny >= Math.max(1, Math.ceil(n * minShare))

  // Who is named, in how many answers, and how often first.
  const by = new Map()
  for (const r of ok) {
    orders.get(r.id).forEach((o, i) => {
      const row = by.get(o.key) || { key: o.key, name: o.name, brandId: o.brandId, own: o.own, tracked: o.tracked, runs: 0, first: 0 }
      row.runs += 1
      if (i === 0) row.first += 1
      by.set(o.key, row)
    })
  }
  const ranking = [...by.values()].sort((a, b) => b.runs - a.runs || b.first - a.first || Number(b.own) - Number(a.own) || a.name.localeCompare(b.name))
  // Brands named in the same number of answers share a rank: the company is "named most" when nobody is named in more.
  for (const row of ranking) row.rank = 1 + ranking.filter((x) => x.runs > row.runs).length
  const ownRow = ranking.find((x) => x.own) || null
  const ownRuns = ownRow?.runs || 0
  const verdict = !recommends ? 'none' : ownRow && ownRow.rank === 1 ? 'first' : 'behind'

  const isNamed = (r, key) => orders.get(r.id).some((o) => o.key === key)
  const ownNamed = (r) => orders.get(r.id).some((o) => o.own)
  const isOwnPage = (p) => Boolean(own) && ownsDomain(own, p.domain)
  const cited = (r) => pagesOf(r.cited)
  const found = (r) => pagesOf([...list(r.search_results), ...list(r.cited)])
  const named = ok.filter(ownNamed)
  const missed = ok.filter((r) => !ownNamed(r))

  // How far the company's pages got in the answers that do not name it.
  const funnel = { noSearch: 0, notFound: 0, foundNotCited: 0, citedNotNamed: 0 }
  for (const r of missed) {
    if (!r.searched) funnel.noSearch += 1
    else if (cited(r).some(isOwnPage)) funnel.citedNotNamed += 1
    else if (found(r).some(isOwnPage)) funnel.foundNotCited += 1
    else funnel.notFound += 1
  }

  // The brands named in more answers than the company: for each, the pages cited in the answers that name it.
  const above = ranking.filter((x) => !x.own && x.runs > ownRuns).slice(0, top).map((x) => {
    const theirs = ok.filter((r) => isNamed(r, x.key))
    const pages = countPages(theirs, cited)
    const ownPages = pages.filter((p) => siteOf(x, brands, p.domain))
    return {
      key: x.key, name: x.name, brandId: x.brandId, tracked: x.tracked, runs: x.runs, first: x.first, rank: x.rank,
      pages: ownPages.slice(0, 5), // their own pages, cited in those answers
      // Pages of others cited in those answers: where the brand may be named by someone else (a list, a directory).
      otherPages: pages.filter((p) => !siteOf(x, brands, p.domain) && !isOwnPage(p)).slice(0, 5),
    }
  })

  return {
    promptId: prompt.id,
    form: prompt.form,
    angleNo: prompt.angle_no || null,
    angle: str(prompt.angle),
    text: str(prompt.prompt),
    runs: n,
    searched: ok.filter((r) => r.searched).length,
    namesAny, // answers that name at least one company
    recommends,
    verdict,
    own: own ? { name: str(own.name), ...share(ownRuns, n), rank: ownRow ? ownRow.rank : null, first: ownRow?.first || 0 } : null,
    ranking: ranking.slice(0, 8).map(({ key, name, brandId, own: mine, tracked, runs: x, first, rank }) => ({ key, name, brandId, own: mine, tracked, runs: x, first, rank })),
    above,
    funnel,
    missed: missed.length,
    // What works: the company's pages cited in the answers that name it.
    ownCited: countPages(named, (r) => cited(r).filter(isOwnPage)).slice(0, 6),
    // Found and passed over: the company's pages ChatGPT retrieved, and did not cite, in answers that do not name it.
    ownUnused: countPages(missed, (r) => { const c = new Set(cited(r).map((p) => p.url || p.domain)); return found(r).filter((p) => isOwnPage(p) && !c.has(p.url || p.domain)) }).slice(0, 6),
    citedInstead: countPages(missed, (r) => cited(r).filter((p) => !isOwnPage(p))).slice(0, 8),
    searchesMissed: countSearches(missed).slice(0, 12),
    searchesNamed: countSearches(named).slice(0, 12),
  }
}

/** Every prompt of a Run that has answers, in the order the prompts are shown, each with its name ("Bare ask 2"). */
export function promptResults(prompts, runs, brands, options = {}) {
  const asked = new Set(list(runs).filter((r) => r.status === 'ok').map((r) => r.prompt_id))
  const mine = sortPrompts(list(prompts).filter((p) => asked.has(p.id)))
  // By angle first when the prompts are pairs, so the two prompts of an angle sit together.
  const ordered = mine.every((p) => p.angle_no) ? [...mine].sort((a, b) => a.angle_no - b.angle_no) : mine
  return ordered.map((p) => ({ ...promptResult(p, runs, brands, options), label: promptLabel(p, mine), type: FORM_LABELS[p.form] || p.form }))
}

/** The roll-up over the prompts of a Run. */
export function rollup(results) {
  const of = (v) => list(results).filter((r) => r.verdict === v)
  return { prompts: list(results).length, none: of('none').length, first: of('first').length, behind: of('behind').length }
}

/**
 * The pages to read for one prompt, a handful at most.
 * - Named most: the company's own most-cited pages (what works).
 * - Others named more: for each brand above, its own most-cited page, or else the pages of others cited in the
 *   answers that name it (they may be what names it); and one page of the company that was found and not used.
 * @returns {Array<{ url, domain, title, runs, role: 'own_works' | 'own_unused' | 'rival' | 'third_party', brand: string }>}
 */
export function pagesToRead(result, max = 6) {
  const out = []
  const add = (p, role, brand = '') => { if (p?.url && out.length < max && !out.some((x) => x.url === p.url)) out.push({ url: p.url, domain: p.domain, title: p.title, runs: p.runs, role, brand }) }
  if (result.verdict === 'first') {
    result.ownCited.slice(0, 3).forEach((p) => add(p, 'own_works'))
    return out
  }
  if (result.verdict !== 'behind') return out
  const mine = result.ownUnused[0] || result.ownCited[0]
  // One place is kept for the company's own page, whatever the brands above fill.
  const room = () => out.length < max - (mine ? 1 : 0)
  for (const [i, a] of result.above.entries()) {
    for (const p of a.pages.length ? a.pages.slice(0, i === 0 ? 2 : 1) : a.otherPages.slice(0, 2)) if (room()) add(p, a.pages.length ? 'rival' : 'third_party', a.name)
  }
  if (mine) add(mine, result.ownUnused[0] ? 'own_unused' : 'own_works')
  return out
}

/**
 * How each brand above the company came to be named, from the pages that were read: its own page was cited;
 * or a page of someone else that names it was cited; or neither, and ChatGPT knew it without a page.
 */
export function howNamed(result, brands, pagesRead) {
  return result.above.map((a) => {
    if (a.pages.length) return { name: a.name, how: 'own_page', pages: a.pages.slice(0, 3) }
    const brand = list(brands).find((b) => b.id === a.brandId)
    const res = nameMatchers(brand && list(brand.name_patterns).length ? brand.name_patterns : [a.name])
    const naming = list(pagesRead).filter((p) => p.ok && p.brand === a.name && p.role === 'third_party' && res.some((re) => re.test(p.text)))
    return naming.length ? { name: a.name, how: 'third_party', pages: naming.map(({ url, domain, title, runs }) => ({ url, domain, title, runs })) } : { name: a.name, how: 'memory', pages: [] }
  })
}
export const HOW = { own_page: 'Its own page is cited', third_party: 'A page of someone else that names it is cited', memory: 'No page behind it: ChatGPT named it from what it already knew' }

/* ---------- the AI's reading ---------- */

const pageBlock = (p, i, of) => (p.ok ? `<page ${i + 1} · ${p.domain} · ${p.role === 'rival' ? `${p.brand}'s own page` : p.role === 'third_party' ? `cited in answers that name ${p.brand}` : p.role === 'own_unused' ? "the company's own page: FOUND by ChatGPT and NOT used" : "the company's own page, cited"} · cited or found in ${p.runs} of ${of} answers · ${p.title}>\n${p.text}\n</page ${i + 1}>` : `<page ${i + 1} · ${p.domain}> could not be read </page ${i + 1}>`)

const searchLines = (rows, ids = false) => list(rows).map((s, i) => `${ids ? `q${i + 1} · ` : '- '}${ids ? `${s.runs} · ${s.q}` : `${s.q} (${s.runs}×)`}`).join('\n') || '(ChatGPT ran no search in those answers)'

export function buildWorksPrompt({ result, person, pagesRead, template = DEFAULT_SETTINGS.prompt_works }) {
  return fill(template, {
    runs: result.runs,
    named: result.own?.x ?? 0,
    person,
    prompt: result.text,
    searches: searchLines(result.searchesNamed),
    pages: list(pagesRead).map((p, i) => pageBlock(p, i, result.runs)).join('\n\n') || '(no page of the company was cited)',
  })
}

/** The funnel as the lines the request gets, and the card shows. Only the steps that happened are listed. */
export function funnelLines(result) {
  const f = result.funnel
  const of = result.missed
  return [
    f.noSearch ? `ChatGPT did not search the web: ${f.noSearch} of ${of} (no page can win these)` : '',
    f.notFound ? `No page of the company was found: ${f.notFound} of ${of}` : '',
    f.foundNotCited ? `A page of the company was found and not used: ${f.foundNotCited} of ${of}${result.ownUnused[0] ? ` (most often ${result.ownUnused[0].url})` : ''}` : '',
    f.citedNotNamed ? `A page of the company was cited, and the company still not named: ${f.citedNotNamed} of ${of}` : '',
  ].filter(Boolean)
}

/**
 * The request for a prompt where others are named more.
 * `wins` are lessons from prompts the company wins, each with a short id ("w1"); `openActions` are the actions
 * already on the company's list, each with a short id ("a1").
 */
export function buildGapPrompt({ result, person, pagesRead, how, wins = [], openActions = [], template = DEFAULT_SETTINGS.prompt_gap }) {
  const howOf = Object.fromEntries(list(how).map((h) => [h.name, h]))
  return fill(template, {
    runs: result.runs,
    named: result.own?.x ?? 0,
    missed: result.missed,
    person,
    prompt: result.text,
    rivals: result.above.map((a) => `- ${a.name}: named in ${a.runs} of ${result.runs} answers. ${HOW[howOf[a.name]?.how || 'memory']}${list(howOf[a.name]?.pages).length ? `: ${howOf[a.name].pages.map((p) => p.url).join(', ')}` : ''}.`).join('\n') || '(none)',
    funnel: funnelLines(result).map((l) => `- ${l}`).join('\n') || '(the company is named in every answer)',
    searches: searchLines(result.searchesMissed, true),
    pages: list(pagesRead).map((p, i) => pageBlock(p, i, result.runs)).join('\n\n') || '(no page could be read)',
    wins: list(wins).map((w) => `${w.id} · ${w.lesson} (${w.evidence})`).join('\n') || '(none yet)',
    open_actions: list(openActions).map((a) => `${a.id} · ${ACTION_TYPES[a.type]?.label || a.type} · ${a.title}`).join('\n') || '(none)',
  })
}

/** One line, at most `max` characters, never cut in the middle of a word. */
const short = (v, max) => {
  const t = str(v).replace(/\s+/g, ' ')
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const sentence = cut.lastIndexOf('. ')
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).replace(/[,;:—-]+$/, '')}…`
}

export function parseWorks(text, { anyPageRead = true } = {}) {
  const p = parseJsonReply(text)
  const lessons = anyPageRead ? list(p.lessons).map((l) => ({ lesson: short(l?.lesson, 240), evidence: short(l?.evidence, 300) })).filter((l) => l.lesson).slice(0, 3) : []
  return { fit: anyPageRead ? short(p.fit, 400) : '', lessons }
}

/**
 * The reply for a prompt where others are named more, kept inside its formats. The app checks what it can:
 * a lesson or an action it points to must exist; an article needs three lines to cover; an off-site action
 * needs a brand that is named through someone else's page or with no page; a page to change must be one of
 * the company's own that the Run showed.
 */
export function parseGap(text, { result, how = [], wins = [], openActions = [], brandNames = [] }) {
  const p = parseJsonReply(text)
  const res = nameMatchers(list(brandNames))
  const clean = (line) => !res.some((re) => re.test(line))
  const whys = Object.fromEntries(list(p.rivals).map((r) => [str(r?.name).toLowerCase(), short(r?.why, 400)]))
  const rivals = result.above.map((a) => ({ name: a.name, why: whys[a.name.toLowerCase()] || '' }))
  const winOf = Object.fromEntries(list(wins).map((w) => [w.id.toLowerCase(), w]))
  const seenWin = new Set()
  const fromWins = list(p.from_wins)
    .map((w) => ({ win: winOf[str(w?.id).toLowerCase()], how: short(w?.how, 300) }))
    .filter((w) => w.win && w.how && !seenWin.has(w.win.id) && seenWin.add(w.win.id))
    .map((w) => ({ lesson: w.win.lesson, how: w.how, source: w.win.source || '' }))
  const actionOf = Object.fromEntries(list(openActions).map((a) => [a.id.toLowerCase(), a]))
  const ownPages = new Set([...result.ownUnused, ...result.ownCited].map((x) => x.url).filter(Boolean))
  const offSiteOk = list(how).some((h) => h.how !== 'own_page')
  const searchOf = Object.fromEntries(result.searchesMissed.map((s, i) => [`q${i + 1}`, s.q]))
  const actions = list(p.actions)
    .map((a) => {
      const type = str(a?.type).toLowerCase()
      const same = actionOf[str(a?.same_as).toLowerCase()]
      const article = type === 'article'
      return {
        type,
        title: short(a?.title, 140),
        what: short(a?.what, 500),
        why: short(a?.why, 300),
        searches: article ? [...new Set(list(a?.searches).map((id) => searchOf[str(id).toLowerCase()]).filter(Boolean))] : [],
        cover: article ? list(a?.cover).map((l) => short(l, 200)).filter((l) => l && clean(l)).slice(0, 6) : [],
        angle: article ? short(a?.angle, 300) : '',
        page: ['core_page', 'faq'].includes(type) && ownPages.has(str(a?.page)) ? str(a.page) : '',
        // The same action can only be the same kind of thing.
        sameAs: same && same.type === type ? same.actionId : '',
      }
    })
    .filter((a) => ACTION_TYPES[a.type] && a.title && a.what)
    .filter((a) => a.type !== 'off_site' || offSiteOk)
    .filter((a) => a.type !== 'article' || (a.cover.length >= 3 && clean(a.title)))
    // Two actions that are both "the same as" one entry on the list are one action.
    .filter((a, i, all) => !a.sameAs || all.findIndex((x) => x.sameAs === a.sameAs) === i)
    .slice(0, 3)
  return { rivals, need: list(p.need).map((l) => short(l, 200)).filter((l) => l && clean(l)).slice(0, 6), fromWins, actions }
}

/* ---------- the takeaway ---------- */

/** The numbers the takeaway may point to, as the app calculated them. */
export function takeawayFacts(score, results) {
  const own = score?.own
  const r = rollup(results)
  const facts = []
  if (own) {
    facts.push(`Mentioned: ${own.mentioned.pct}% (${own.mentioned.x} of ${own.mentioned.n} answers), margin ±${own.mentioned.margin}`)
    facts.push(`First named: ${own.first.pct}% (${own.first.x} of ${own.first.n})`)
    facts.push(`Recommended: ${own.recommended.pct}% (${own.recommended.x} of ${own.recommended.n})`)
    if (own.mentioned.x > 0) facts.push(`Rank among tracked brands: ${own.rank} of ${score.brands.length}`)
    if (score.leader && !score.leader.own) facts.push(`Leader: ${score.leader.name} at ${score.leader.pct}%, ${score.gap} points ahead`)
  }
  facts.push(`Prompts: ${r.prompts} asked. The company is the brand named most on ${r.first}; others are named more on ${r.behind}; ChatGPT names no companies on ${r.none}`)
  const behind = list(results).filter((x) => x.verdict === 'behind').sort((a, b) => (a.own?.x ?? 0) - (b.own?.x ?? 0))
  if (!behind.length) facts.push('There is no prompt where others are named more: nothing here calls for action')
  for (const x of behind.slice(0, 3)) facts.push(`Prompt "${x.label}": the company is named in ${x.own?.x ?? 0} of ${x.runs} answers${x.above[0] ? `; named most: ${x.above[0].name} (${x.above[0].runs} of ${x.runs})` : ''}`)
  return facts
}

/**
 * The takeaway may only point to numbers the app calculated. It must be exactly three sentences; every
 * percentage and every "N of M" in it must be one the facts state, every other number must appear in the facts,
 * and quantities in words ("half", "twice", "two of three") are refused, because they cannot be checked.
 */
export function takeawayOk(text, facts) {
  const t = str(text)
  const all = list(facts).join('\n')
  const found = (re, src) => [...src.matchAll(re)].map((m) => m[0].replace(/\s+/g, ' '))
  const PCT = /\d+(?:\.\d+)?%/g
  const PAIR = /\d+ of \d+/g
  const sentences = t.split(/(?<=[.!?])\s+/).filter(Boolean)
  if (sentences.length !== 3) return false
  if (/\b(half|halves|twice|thrice|double[ds]?|triple[ds]?|quarter|third|thirds|majority|minority|most of|percent)\b/i.test(t)) return false
  if (/\b(two|three|four|five|six|seven|eight|nine|ten|both|several|dozen)\b/i.test(t) || /\bone\s+(of|in|out|time|point)\b/i.test(t)) return false
  const pcts = new Set(found(PCT, all))
  const pairs = new Set(found(PAIR, all))
  if (!found(PCT, t).every((x) => pcts.has(x)) || !found(PAIR, t).every((x) => pairs.has(x))) return false
  const rest = t.replace(PCT, ' ').replace(PAIR, ' ')
  const allowed = new Set(all.match(/\d+(?:\.\d+)?/g) || [])
  return (rest.match(/\d+(?:\.\d+)?/g) || []).every((n) => allowed.has(n))
}

/** A takeaway written by the app from the same facts, used when the AI's does not pass the check. */
export function plainTakeaway(score, results) {
  const own = score?.own
  const behind = list(results).filter((x) => x.verdict === 'behind').sort((a, b) => (a.own?.x ?? 0) - (b.own?.x ?? 0))
  const a = own ? `${own.name} is named in ${own.mentioned.pct}% of the answers (${own.mentioned.x} of ${own.mentioned.n}).` : 'No own brand is tracked, so there is no score.'
  const b = score.leader && !score.leader.own ? `${score.leader.name} leads at ${score.leader.pct}%.` : own && own.mentioned.x ? 'No tracked brand is named more often.' : ''
  const c = behind.length ? `The prompt to work on first is "${behind[0].label}".` : 'There is no prompt where others are named more.'
  return [a, b, c].filter(Boolean).join(' ')
}
