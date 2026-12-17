// Fan-Out Engine: the ladder. Every answer of a persona gets exactly one rung, by fixed rules (no AI), from what the
// answer names, whether ChatGPT searched, where the company's pages got, and the mention label of the company.
// Pure; shared by the results (counts per persona), the diagnosis and the recommendations. It imports nothing from
// results.js, so results.js can use it without a cycle.

import { brandKey, namedOrder } from './score.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const host = (d) => str(d).toLowerCase().replace(/^www\./, '')
const hostOfUrl = (u) => { try { return host(new URL(str(u)).hostname) } catch { return '' } }
const ownsHost = (brand, domain) => {
  const d = host(domain)
  return Boolean(d) && list(brand?.domains).some((x) => { const b = host(x); return b && (d === b || d.endsWith(`.${b}`)) })
}

/**
 * The rungs, lowest first. `short` is for a bar or a card. The order of the keys is the order of the bar: the two
 * that are never diagnosed (no companies named, no search) first, then the ladder, then "not labeled yet".
 */
export const RUNGS = {
  none: { label: 'No companies named', short: 'None named', rule: 'The answer names no company at all.' },
  memory: { label: 'Not named, no search', short: 'No search', rule: 'You are not named, and ChatGPT ran no web search.' },
  not_retrieved: { label: 'Not retrieved', short: 'Not retrieved', rule: 'You are not named; no page of yours was in the search results or cited.' },
  retrieved: { label: 'Retrieved, not cited', short: 'Retrieved', rule: 'You are not named; a page of yours was in the search results, none was cited.' },
  cited: { label: 'Cited, not named', short: 'Cited', rule: 'You are not named; a page of yours was cited.' },
  qualified: { label: 'Named, qualified', short: 'Qualified', rule: 'You are named with a caveat.' },
  listed: { label: 'Named, listed', short: 'Listed', rule: 'You are named as one option among others.' },
  recommended: { label: 'Recommended, not #1', short: 'Recommended', rule: 'You are recommended, and another company is named before you.' },
  top: { label: 'Recommended, #1', short: '#1', rule: 'You are recommended and named first.' },
  unlabeled: { label: 'Named, not labeled yet', short: 'Not labeled', rule: 'You are named, and the answer has no label yet: label first.' },
}
export const RUNG_KEYS = Object.keys(RUNGS)
/** The rungs a persona is diagnosed on (when active). None and memory are shown with "no action"; unlabeled asks to label first. */
export const DIAGNOSED = ['not_retrieved', 'retrieved', 'cited', 'qualified', 'listed', 'recommended', 'top']
/** The rungs where the company is named. */
export const NAMED_RUNGS = ['qualified', 'listed', 'recommended', 'top', 'unlabeled']
/** A rung is active from this many answers: a third of them (5 of 15), the share that counts as "named". */
export const RUNG_MIN = (n) => Math.ceil(Number(n || 0) / 3)

const MENTION = ['recommended', 'listed', 'qualified']
/** The company's mention label in one answer ('' when none). */
export const ownLabel = (run, own) => {
  const l = str(run?.mention_labels?.[own?.id]?.label).toLowerCase()
  return MENTION.includes(l) ? l : ''
}

/** The pages of a capture's list, as { url, domain }. */
const pagesOf = (rows) => list(rows).filter((c) => c && (c.url || c.domain)).map((c) => ({ url: str(c.url), domain: host(c.domain) || hostOfUrl(c.url) }))

/** The brands one answer names, in order, brands the user set aside left out (tracked brands are never set aside). */
export function orderOf(run, brands, ignored = []) {
  const aside = new Set(list(ignored).map((x) => brandKey(x?.name ?? x)).filter(Boolean))
  return namedOrder(run, brands).filter((o) => o.tracked || !aside.has(brandKey(o.name)))
}

/**
 * The rung of one answer (an `ok` capture), by the rules of the spec, in this order:
 * none (names no brand) · memory (not named, no search) · cited / retrieved / not_retrieved (not named; how far the
 * company's pages got) · qualified / listed (named, by its label) · top / recommended (labeled recommended; named first
 * or not) · unlabeled (named, no label). '' when there is no own brand.
 */
export function rungOf(run, brands, { ignored = [] } = {}) {
  const own = list(brands).find((b) => b.is_own) || null
  if (!own) return ''
  const order = orderOf(run, brands, ignored)
  if (!order.length) return 'none'
  if (!order.some((o) => o.own)) {
    if (!run?.searched) return 'memory'
    const mine = (p) => ownsHost(own, p.domain || hostOfUrl(p.url))
    if (pagesOf(run.cited).some(mine)) return 'cited'
    if (pagesOf(run.search_results).some(mine)) return 'retrieved'
    return 'not_retrieved'
  }
  const label = ownLabel(run, own)
  if (label === 'qualified') return 'qualified'
  if (label === 'listed') return 'listed'
  if (label === 'recommended') return order[0]?.own ? 'top' : 'recommended'
  return 'unlabeled'
}

/**
 * The ladder of a set of answers (one persona): how many answers sit on each rung, the ids on each, and which rungs
 * are active (diagnosed rungs holding at least RUNG_MIN(n) answers).
 * @returns {{ n: number, counts: Record<string, number>, ids: Record<string, string[]>, active: string[], label: boolean }}
 *   `label`: some answers name the company and have no label yet (the page asks to label first).
 */
export function ladderOf(runs, brands, options = {}) {
  const ok = list(runs).filter((r) => r.status === 'ok')
  const counts = Object.fromEntries(RUNG_KEYS.map((k) => [k, 0]))
  const ids = Object.fromEntries(RUNG_KEYS.map((k) => [k, []]))
  if (!list(brands).some((b) => b.is_own)) return { n: ok.length, counts, ids, active: [], label: false }
  for (const r of ok) {
    const k = rungOf(r, brands, options)
    if (!k) continue
    counts[k] += 1
    ids[k].push(r.id)
  }
  const min = RUNG_MIN(ok.length)
  return { n: ok.length, counts, ids, active: DIAGNOSED.filter((k) => counts[k] > 0 && counts[k] >= min), label: counts.unlabeled > 0 }
}

/** "Not retrieved 6 · Cited 5 · Listed 4": the rungs that hold answers, in ladder order. */
export const ladderLine = (ladder) => RUNG_KEYS.filter((k) => ladder?.counts?.[k]).map((k) => `${RUNGS[k].short} ${ladder.counts[k]}`).join(' · ')

/** True when two ladders hold the same counts (a saved diagnosis is out of date when they differ). */
export const sameLadder = (a, b) => RUNG_KEYS.every((k) => (Number(a?.[k]) || 0) === (Number(b?.[k]) || 0))
