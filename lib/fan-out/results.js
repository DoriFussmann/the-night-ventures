// Fan-Out Engine: the results of a Run, persona by persona (or prompt by prompt, for Scenarios written before personas).
//
// Each prompt of a Scenario is asked several times. Five answers to one prompt are too few to read, so a persona's
// three prompts are read together as one result (15 answers). A Scenario written before personas is read prompt by
// prompt, as before. For each result (a "unit") the app counts, by fixed rules:
//   1. Does ChatGPT name companies in its answers at all? If not, there is nothing to do for that prompt.
//   2. If it does: who is named most (the top three), and where does the company stand?
//   3. Where the company is named most: which of its pages ChatGPT cited. That is what works.
//   4. Where others are named more: which pages ChatGPT cited in the answers that name them, and how far the
//      company's own pages got (not retrieved / retrieved, not a source / cited and not named).
// The AI then reads those pages and writes the estimate: why the winner was a fit for the prompt, what the
// company needs to have, and the actions. It never touches a count.

import { nameMatchers } from '../prompt-tests/derive.js'
import { DEFAULT_SETTINGS, FORM_LABELS, PERSONA_BY_KEY, PERSONA_KEYS, PERSONA_SETS, STYLES, STYLE_BY_KEY, entityNames, fill, parseJsonReply, promptLabel, sortPrompts } from './core.js'
import { brandKey, namedOrder, plainQuote, share } from './score.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const host = (d) => str(d).toLowerCase().replace(/^www\./, '')

export const VERDICTS = { none: 'No companies recommended', first: 'You are named most', behind: 'Others are named more' }
/**
 * The four kinds of result a card can show. "Others are named more" is split in two: a clear gap, which is read
 * and acted on, and a close call, where the difference is no more than chance produces at this number of answers.
 * The close call exists for earlier-format results only: a persona is never a close call (its outcome replaces it).
 */
export const RESULTS = { gap: 'Others are named more', close: 'Close call', first: 'You are named most', none: 'No companies recommended' }
/** The kind of result a saved reading was made for (`close` is read from its stored counts). A reading counts only while the prompt still has that kind of result: setting a brand aside can change it. */
export const savedKind = (row) => (row?.verdict === 'behind' ? (row.close ? 'close' : 'gap') : row?.verdict || 'none')
/** Raised when the way pages are read changes, so readings made the earlier way are read again. */
export const READING_VERSION = 4
/** Readings of earlier-format results (one per prompt) did not change with version 4: any reading from version 3 on still counts for them. */
export const LEGACY_READING_VERSION = 3
export const kindOfResult = (r) => (r?.verdict === 'behind' ? (r.close ? 'close' : 'gap') : r?.verdict || 'none')

/**
 * Which reading a result gets (empty: none, nothing is read).
 * - A persona, by its outcome: `leads` -> 'works' ("why you win"); `behind` -> 'behind' (who is ahead, where the
 *   company drops, what ChatGPT says about each); `not_retrieved` / `retrieved` / `cited` -> 'absent' (where the
 *   company should have been named: who was named instead and how, the pages used, the company's own pages; no
 *   action); `none` and `not_ours` -> nothing. A persona never gets the earlier gap reading.
 * - An earlier-format prompt, by its kind of result, as before: 'works' where it is named most (in enough answers),
 *   'gap' for a clear gap, nothing for a close call or where no companies are named.
 */
export function readingKind(r) {
  if (!r) return ''
  const weak = r.verdict === 'first' && Boolean(r.own) && (r.own.x || 0) < NAMED_MIN(r.runs)
  if (r.persona && r.outcome) {
    if (r.outcome === 'leads') return 'works'
    if (r.outcome === 'behind') return 'behind'
    if (SHOULD_HAVE.includes(r.outcome)) return 'absent'
    return ''
  }
  const kind = kindOfResult(r)
  return kind === 'first' && !weak ? 'works' : kind === 'gap' ? 'gap' : ''
}

/**
 * Is this saved reading still good for this result?
 * - A persona: the reading was made for the outcome the persona has now (stored in `analysis.outcome`; a row saved
 *   where no companies were named counts as made for `none`), and, where pages are read, in the current version.
 *   Where the company should have been named, the reading must also be of the kind made for it ('absent'): a gap
 *   reading saved earlier for such a persona, with or without its outcome, is out of date.
 * - An earlier-format prompt: as before, the same kind of result and, where pages are read, version 3 or later.
 */
export function readingCurrent(row, r) {
  if (!row || !r) return false
  const v = Number(row.v ?? row.analysis?.v)
  if (r.persona && r.outcome) {
    const made = row.analysis?.outcome || (row.verdict === 'none' ? 'none' : '')
    const kind = readingKind(r)
    if (kind === 'absent') return made === r.outcome && row.analysis?.kind === 'absent' && v === READING_VERSION
    return made === r.outcome && (!kind || v === READING_VERSION)
  }
  return savedKind(row) === kindOfResult(r) && (!['first', 'gap'].includes(kindOfResult(r)) || v >= LEGACY_READING_VERSION)
}
/** ChatGPT "names companies" for a prompt when it does so in at least this share of its answers (3 of 10). */
export const MIN_NAMED_SHARE = 0.3
/** Brands looked at when the company is not the one named most. */
export const TOP = 3
/** A lead of fewer answers than this share of the answers (and fewer than 2) is a close call: 3 of 10, 3 of 7. */
export const CLOSE_SHARE = 0.3

/**
 * The outcome of a persona: one of seven, decided by fixed rules from its counts and the user's answer to
 * "should the company have been named here?". It is shown in place of the kinds of result above; those still
 * decide what is read and acted on.
 */
export const OUTCOMES = {
  none: 'No companies named',
  leads: 'You lead',
  behind: 'Named, behind',
  not_ours: 'Not ours',
  not_retrieved: 'Should have been named · page not retrieved',
  retrieved: 'Should have been named · page retrieved, not a source',
  cited: 'Should have been named · page cited, not named',
}
export const OUTCOME_KEYS = Object.keys(OUTCOMES)
/** The short name of each outcome, for a card. */
export const OUTCOME_SHORT = { none: 'No companies named', leads: 'You lead', behind: 'Named, behind', not_ours: 'Not ours', not_retrieved: 'Not retrieved', retrieved: 'Retrieved, not a source', cited: 'Cited, not named' }
/** The outcomes where the company should have been named and was not, with the state its pages reached. */
export const SHOULD_HAVE = ['not_retrieved', 'retrieved', 'cited']
/** The company is "named" for a persona when it is named in at least a third of its answers (5 of 15). */
export const NAMED_MIN = (n) => Math.ceil(Number(n || 0) / 3)

/**
 * The outcome of one result (a persona; an earlier-format prompt is read the same way).
 * 1. `none`: ChatGPT names no companies (the rule of `verdict`).
 * 2. `leads` / 3. `behind`: the company is named in at least NAMED_MIN answers; it leads unless a brand that is
 *    not set aside is named in more (a tie leads).
 * 4. `not_ours`: named in fewer, and the user confirmed this is not something the company offers.
 * 5–7. named in fewer, not confirmed: the state most of the answers that do not name it reached (no page retrieved,
 *    retrieved and not a source, cited and not named); on a tie, the one further along.
 * @param {object} result a result of `promptResult`
 * @param {{ verdict: 'ours'|'not_ours' }|null} gate the user's answer for this persona, if any
 * @returns {string} a key of OUTCOMES, or '' when the company has no own brand
 */
export function outcomeOf(result, gate = null) {
  if (!result?.own) return ''
  if (result.verdict === 'none') return 'none'
  const x = result.own.x || 0
  if (x >= NAMED_MIN(result.runs)) {
    const rival = list(result.ranking).filter((b) => !b.own && !b.ignored).reduce((m, b) => Math.max(m, b.runs), 0)
    return rival > x ? 'behind' : 'leads'
  }
  if (gate?.verdict === 'not_ours') return 'not_ours'
  const s = result.states || { notRetrieved: 0, retrieved: 0, cited: 0 }
  // How far the company's pages got, in enough answers to count (the same share that counts as "named"): cited
  // in that many -> 'cited'; else in the search results (cited or not) in that many -> 'retrieved'; else
  // 'not_retrieved'. The furthest step reached is the one to work on: a persona whose page is in the results of 9
  // of 15 answers is not "not retrieved" because 6 answers never saw it.
  const min = NAMED_MIN(result.runs)
  if (s.cited >= min) return 'cited'
  if (s.cited + s.retrieved >= min) return 'retrieved'
  return 'not_retrieved'
}

/** True when the page asks "should the company have been named here?": a persona where it is named in fewer than NAMED_MIN answers, and ChatGPT names companies. */
export const asksIfOurs = (r) => Boolean(r?.persona && r.own && r.verdict !== 'none' && (r.own.x || 0) < NAMED_MIN(r.runs))

/** The user's answer for a persona, from the Scenario's saved answers (`fo_gates` rows). */
export const gateOf = (gates, persona) => (persona ? list(gates).find((g) => g.persona === persona) || null : null)

/** The results with their outcome (and the user's answer, as `gate`) worked out again from the saved answers. Nothing is re-run. */
export function withOutcomes(results, gates = []) {
  return list(results).map((r) => {
    const g = gateOf(gates, r.persona)
    return { ...r, gate: g ? { verdict: g.verdict, reason: str(g.reason), decided_at: g.decided_at || null } : null, outcome: outcomeOf(r, g) }
  })
}

/** A scored Run with its outcomes and roll-up worked out again from the saved answers, after one of them changed. */
export function applyGates(run, gates = []) {
  if (!run) return run
  const prompts = withOutcomes(run.prompts, gates)
  return { ...run, prompts, rollup: rollup(prompts) }
}

/**
 * The outcome in one sentence, with the split for 5–7: "In the 14 answers that do not name you: page not retrieved
 * 9 · retrieved, not a source 3 · cited, not named 2". Empty when there is no outcome.
 */
export function outcomeLine(r) {
  const o = r?.outcome
  if (!o) return ''
  const who = r.own?.name || 'The company'
  const named = `${who} is named in ${r.own?.x ?? 0} of ${r.runs} answers`
  const rival = list(r.ranking).find((b) => !b.own && !b.ignored)
  if (o === 'none') return `${OUTCOMES.none}: ChatGPT names a company in ${r.namesAny} of ${r.runs} answers.`
  if (o === 'leads') return `${OUTCOMES.leads}: ${named}, and no other company is named in more.`
  if (o === 'behind') return `${OUTCOMES.behind}: ${named}; ${rival ? `${rival.name} is named in ${rival.runs}` : 'another company is named in more'}.`
  if (o === 'not_ours') return `${OUTCOMES.not_ours}: ${named}. You confirmed this is not something ${who} offers.`
  return `${OUTCOMES[o]}: ${named}. ${splitLine(r)}`
}

/** "In the 14 answers that do not name you: page not retrieved 9 · retrieved, not a source 3 · cited, not named 2". */
export function splitLine(r) {
  const s = r?.states
  if (!s || !r.missed) return ''
  const none = r.funnel?.noSearch || 0
  return `In the ${r.missed} answers that do not name you: page not retrieved ${s.notRetrieved}${none ? ` (no web search in ${none})` : ''} · retrieved, not a source ${s.retrieved} · cited, not named ${s.cited}`
}

/** The kinds of action. Only an article goes to AEO Generation (later); the others are done by hand on the site or off it. */
export const ACTION_TYPES = {
  article: { label: 'Article', kind: 'article', hint: 'New content, written by AEO Generation' },
  commercial_page: { label: 'New commercial page', kind: 'manual', hint: 'A page that presents the company as a provider for this need' },
  core_page: { label: 'Change a core page', kind: 'manual', hint: 'Home, pricing, how it works or another existing page' },
  faq: { label: 'FAQ entry', kind: 'manual', hint: 'A question and answer added to an existing page' },
  off_site: { label: 'Get listed elsewhere', kind: 'manual', hint: 'A list, directory or review page ChatGPT cites' },
}
export const kindOf = (type) => ACTION_TYPES[type]?.kind || 'manual'

/**
 * What the app rules about the kind of action, from the pages ChatGPT used. The AI writes the action; it does
 * not choose against this.
 */
export const RULINGS = {
  commercial_page: 'ChatGPT is choosing providers here: it cites the home or product pages of the brands above. The first action is a new commercial page (or a change to a core page, when a page of the company already presents it as a provider for this exact need). No article.',
  site: 'A page of the company was retrieved, not a source, or cited without the company being named, in most of these answers, so another article is not the remedy. The actions are a new commercial page, a change to a core page, or an FAQ entry. No article.',
  article: 'Nothing of the company was found for what ChatGPT searched, and the brands above are not named through provider pages. An article that answers those searches is the first action.',
  open: 'The pages do not settle it. Choose the kind of action the evidence above supports best.',
}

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

const STOP = new Set('the and for with from that this what who how are can you your best top near into about over under their them they our was has have not but all any its vs via per'.split(' '))
const tokensOf = (q) => new Set(str(q).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP.has(w)).map((w) => w.replace(/(ies)$/, 'y').replace(/s$/, '')))
const overlap = (a, b) => { let both = 0; for (const t of a) if (b.has(t)) both += 1; return both / (a.size + b.size - both || 1) }
/** The words of a search as they are compared (`searchThemes`): lower case, no short or stop words, singular. */
export const searchTokens = tokensOf
/** How much two word sets overlap: shared words over all words (two wordings of a search are one at 0.45). */
export const tokenOverlap = overlap

/**
 * The searches of a set of answers grouped into themes: searches that share most of their words are one theme.
 * Each theme holds the answers that ran any of its wordings (`runs`, keyed by the answer's id) and how often each
 * wording was run (`texts`). Unsorted. Shared by `searchThemes` and `searchRecord`.
 */
function groupSearches(runs, same = 0.45, kindOf = null, brandsOf = null) {
  const themes = []
  for (const r of list(runs)) {
    for (const q of new Set(list(r.fan_out).map(str).filter(Boolean))) {
      const t = tokensOf(q)
      if (!t.size) continue
      let best = null
      let score = same
      // With `kindOf`, a search only joins a theme of its own kind: a search that names a company is never
      // counted together with one that does not, however many words they share.
      const kind = kindOf ? kindOf(q) : ''
      for (const th of themes) { if (th.kind !== kind) continue; const o = overlap(t, th.tokens); if (o >= score) { best = th; score = o } }
      if (!best) { best = { tokens: t, runs: new Set(), texts: new Map(), kind, brands: new Map() }; themes.push(best) }
      best.runs.add(r.id ?? r)
      best.texts.set(q, (best.texts.get(q) || 0) + 1)
      // With `brandsOf`, the brands each wording names, with the answers in which a wording naming it ran.
      if (brandsOf) {
        for (const b of brandsOf(q)) {
          const row = best.brands.get(b.key) || { key: b.key, name: b.name, runs: new Set() }
          row.runs.add(r.id ?? r)
          best.brands.set(b.key, row)
        }
      }
    }
  }
  return themes
}
/** The wordings of a theme, the one run most first (the shorter first on a tie). */
const wordingsOf = (th) => [...th.texts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).map(([q]) => q)

/**
 * The searches of a set of answers, with near-identical ones counted together. ChatGPT words the same search
 * differently every time, so a plain count shows every search once; here searches that share most of their words
 * are one line, counted by the answers that ran any of them.
 * @returns {Array<{ q: string, runs: number, variants: number }>} most answers first; `q` is the wording used most
 */
export function searchThemes(runs, { same = 0.45, max = 10 } = {}) {
  return groupSearches(runs, same)
    .map((th) => ({ q: wordingsOf(th)[0], runs: th.runs.size, variants: th.texts.size }))
    .sort((a, b) => b.runs - a.runs || b.variants - a.variants || a.q.localeCompare(b.q))
    .slice(0, max)
}

/* ---------- the record of what ChatGPT searched ---------- */

/** The four kinds of search, decided by fixed rules (no AI). `meaning` is one line on what each says. */
export const SEARCH_KINDS = {
  company: { label: 'Names a company', meaning: 'It names one company and asks for no options: ChatGPT may be checking one it already had in mind.' },
  compare: { label: 'Compares named companies', meaning: 'It names companies and asks for options, or names two or more: it is looking for options and names some itself.' },
  options: { label: 'Asks for options', meaning: 'It is looking for candidates.' },
  topic: { label: 'Asks about a topic', meaning: 'It is looking for knowledge.' },
}
export const SEARCH_KIND_KEYS = ['company', 'compare', 'options', 'topic']
/** The kinds of search that name a company (and carry the brands they name). */
export const NAMING_KINDS = ['company', 'compare']
/** Said wherever the per-search counts are shown: what they are counted over. */
export const SEARCH_NOTE = 'Counted over the answers in which the search ran: a returned page is not tied to the one search that returned it.'
const OPTION_WORDS = /(^|[^\p{L}\p{N}])(best|top|alternatives?|vs|versus|compare|comparison|platforms?|services?|tools?|providers?|companies|firms?|agency|agencies|consultants?|advisors?|software)(?![\p{L}\p{N}])/iu
/** The name matchers of `nameMatchers`, made to ignore case: ChatGPT often types its searches in lower case. */
const anyCase = (names) => nameMatchers(names).map((re) => (re.flags.includes('i') ? re : new RegExp(re.source, `${re.flags}i`)))
/** Words of a search about rules or how something works: it asks about a topic even when it mentions a kind of provider. */
const TOPIC_WORDS = /(^|[^\p{L}\p{N}])(sec|finra|regulations?|regulatory|rules?|guidance|legal|law|laws|compliance|registration|guide|how to|what is|explained)(?![\p{L}\p{N}])/iu
/** The brands a search names, each once: `matchers` are { key, name, re }. */
const brandsIn = (q, matchers) => [...new Map(list(matchers).filter((m) => m.re.test(q)).map((m) => [m.key, { key: m.key, name: m.name }])).values()]
const kindWith = (q, matchers) => {
  const named = brandsIn(q, matchers)
  if (named.length) return named.length >= 2 || OPTION_WORDS.test(q) ? 'compare' : 'company'
  return TOPIC_WORDS.test(q) ? 'topic' : OPTION_WORDS.test(q) ? 'options' : 'topic'
}
const plainMatchers = (names) => list(names).map(str).filter((x) => x.length >= 2).flatMap((name) => anyCase([name]).map((re) => ({ key: brandKey(name), name, re })))

/**
 * The kind of one search: `company` when it names exactly one brand (whole words, any case) and asks for no options
 * ("OpenVC pricing 2026"); `compare` when it names a brand and asks for options, or names two or more ("best tools
 * compare OpenVC Crunchbase Signal"); else `options` when it asks for candidates ("best", "top", "alternatives",
 * "vs", "platforms", "agencies"…), else `topic`. A search about rules or how something works ("SEC", "guidance",
 * "legal", "how to") that names no brand is `topic` even when it mentions a kind of provider.
 * @param {string} query
 * @param {string[]} names the names that make a search name a company (brands other than the company itself)
 */
export const searchKind = (query, names = []) => kindWith(str(query), plainMatchers(names))
/** The brands a search names, as { key, name } (`names` as for `searchKind`; the key is the brand key of the name). */
export const searchBrands = (query, names = []) => brandsIn(str(query), plainMatchers(names))

/**
 * The names that make a search name a company: every tracked brand other than the company's own (with its other
 * names), and every brand ChatGPT tagged in these answers that is not the company and was not set aside.
 */
function companyNames(runs, brands, ignored) {
  const own = list(brands).find((b) => b.is_own) || null
  const ownRes = own ? anyCase([own.name, ...list(own.name_patterns)]) : []
  const ownKeys = new Set(own ? [own.name, ...list(own.name_patterns)].map(brandKey) : [])
  const aside = new Set(list(ignored).map(brandKey).filter(Boolean))
  const uniq = (xs) => [...new Set(xs.map(str).filter(Boolean))]
  const others = list(brands).filter((b) => !b.is_own)
  const known = new Set(others.flatMap((b) => [b.name, ...list(b.name_patterns)]).map(brandKey))
  const discovered = uniq(list(runs).flatMap(entityNames).filter((x) => !aside.has(brandKey(x)) && !ownKeys.has(brandKey(x)) && !known.has(brandKey(x)) && !ownRes.some((re) => re.test(x))))
  // A tracked brand is matched in any case: ChatGPT often types its searches in lower case. A name ChatGPT only
  // tagged in an answer and that is one plain word ("Signal", "Seed", "Capital") is matched as it is written, capitals included, or ordinary
  // words in a search ("signal quality", "seed round") would count as naming a company.
  // A made-up name (inner capital or a digit: "OpenThing", "500Global") or one of several words cannot be an
  // ordinary word, so it is matched in any case too.
  // Each matcher carries the key the brand is counted under elsewhere (`namedOrder`): "b:<id>" for a tracked brand,
  // "d:<brand key>" for one ChatGPT tagged.
  const distinct = (x) => /\s/.test(x.trim()) || /\p{Ll}\p{Lu}|\p{N}/u.test(x)
  const tracked = others.flatMap((b) => anyCase(uniq([b.name, ...list(b.name_patterns)])).map((re) => ({ key: `b:${b.id}`, name: str(b.name), re })))
  const found = discovered.flatMap((x) => (distinct(x) ? anyCase([x]) : nameMatchers([x])).map((re) => ({ key: `d:${brandKey(x)}`, name: x, re })))
  return [...tracked, ...found]
}

/**
 * What ChatGPT searched over a set of answers (one persona, a Run, or several Scenarios together), by theme.
 * For each theme: the wording run most, every wording, in how many answers it ran, its kind, and, over the answers
 * in which it ran, in how many a page of the company was retrieved (in the search results, cited or not), cited
 * (among the sources), and the company named. A returned page is not tied to the one search that returned it, so
 * these are counts of answers, not of searches. Also, by kind: how many answers ran at least one search of that
 * kind, and in how many of those a page of the company was retrieved.
 * @param {Array<object>} runs captures (failed ones are ignored)
 * @param {Array<object>} brands tracked brands (one may be `is_own`)
 * @param {{ ignored?: string[], same?: number, keys?: boolean }} options brands set aside do not make a search name a company; `keys` keeps the ids of the answers
 * @returns {{ n: number, searched: number, hasOwn: boolean, themes: Array<{ query: string, wordings: string[], answers: number, kind: 'company'|'compare'|'options'|'topic', retrieved: number, cited: number, named: number, brands: Array<{ key: string, name: string, answers: number, keys?: any[] }>, keys?: any[] }>, byKind: Record<string, { answers: number, retrieved: number }> }}
 */
export function searchRecord(runs, brands, { ignored = [], same = 0.45, keys: keep = false } = {}) {
  const ok = list(runs).filter((r) => r.status === 'ok')
  const own = list(brands).find((b) => b.is_own) || null
  const mine = (p) => Boolean(own) && ownsDomain(own, p.domain)
  const res = companyNames(ok, brands, ignored)
  const facts = new Map(ok.map((r) => [r.id ?? r, {
    retrieved: pagesOf([...list(r.search_results), ...list(r.cited)]).some(mine),
    cited: pagesOf(r.cited).some(mine),
    named: Boolean(own) && namedOrder(r, brands).some((o) => o.own),
  }]))
  // Each search gets its kind first, and is then counted together only with searches of the same kind.
  const themes = groupSearches(ok, same, (q) => kindWith(q, res), (q) => brandsIn(q, res)).map((th) => {
    const kind = th.kind
    const keys = [...th.runs]
    const count = (f) => keys.filter((k) => facts.get(k)?.[f]).length
    // The brands a search of this theme names (searches that name a company only), each with the answers in which one ran.
    const naming = NAMING_KINDS.includes(kind) ? [...th.brands.values()].map((b) => ({ key: b.key, name: b.name, answers: b.runs.size, keys: [...b.runs] })).sort((a, b) => b.answers - a.answers || a.name.localeCompare(b.name)) : []
    return { query: wordingsOf(th)[0], wordings: wordingsOf(th), answers: keys.length, kind, retrieved: count('retrieved'), cited: count('cited'), named: count('named'), brands: naming, keys }
  }).sort((a, b) => b.answers - a.answers || b.wordings.length - a.wordings.length || a.query.localeCompare(b.query))
  const byKind = Object.fromEntries(SEARCH_KIND_KEYS.map((k) => {
    const keys = new Set(themes.filter((t) => t.kind === k).flatMap((t) => t.keys))
    return [k, { answers: keys.size, retrieved: [...keys].filter((x) => facts.get(x)?.retrieved).length }]
  }))
  return {
    n: ok.length,
    searched: ok.filter((r) => list(r.fan_out).some((q) => str(q))).length,
    hasOwn: Boolean(own),
    // With `keys`, each theme keeps the ids of the answers in which it ran (for the counts built on top of it).
    themes: keep ? themes : themes.map(({ keys: _keys, ...t }) => ({ ...t, brands: t.brands.map(({ keys: _k, ...b }) => b) })),
    byKind,
  }
}

/**
 * How ChatGPT described a brand, in its own words: the lines of the answers that name it, cleaned of formatting.
 * Why a brand was named is not visible; what ChatGPT said about it is, and it is the closest thing to a reason.
 */
export function describedAs(runs, res, max = 3) {
  const out = []
  const seen = new Set()
  for (const r of list(runs)) {
    for (const raw of str(r.answer).split('\n')) {
      if (!res.some((re) => re.test(raw))) continue
      const line = raw
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\\([:.!()\-])/g, '$1')
        .replace(/[*_`#>]/g, '')
        .replace(/^\s*(?:[-•|]+|\d+[.)])\s*/, '')
        .replace(/\s*\|\s*/g, ' | ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\|\s*|\s*\|$/g, '')
        // The run of site names ChatGPT prints after a paragraph is not part of what it said.
        .replace(/(?:\s*[·|]?\s*(?:[a-z0-9-]+\.)+[a-z]{2,}[^\s]*)+$/i, '')
        .trim()
      const key = line.toLowerCase().slice(0, 50)
      if (line.length < 40 || seen.has(key)) continue
      seen.add(key)
      const at = Math.min(...res.map((re) => line.search(re)).filter((i) => i >= 0), line.length)
      out.push({ at, text: line.length > 260 ? `${line.slice(0, line.lastIndexOf(' ', 260))}…` : line })
      break // one line an answer, so the quotes come from different answers
    }
  }
  // A line that opens with the brand is about the brand; among those, the fullest say the most.
  return out.sort((a, b) => Number(a.at > 25) - Number(b.at > 25) || b.text.length - a.text.length).slice(0, max).map((x) => x.text)
}

// Words of a doubt, a limit or a caveat about the company. Plain "not", "but" and "rather than" are left out: they
// are mostly said about the others ("rather than simply selling you software").
const RESERVE = /\b(caution|caveat|qualification|however|unproven|self-published|limited|launched in|relatively new|new service|verif\w*|independently|track record|does not|doesn't|is not|isn't|cannot|can't|no longer)\b/i
/**
 * How ChatGPT describes the company across a whole Run, where it does name it: its reservations first (the
 * answers labeled Qualified, and lines that say what the company is not or does not do), then plain descriptions.
 * It tells the reading of a prompt the company loses what ChatGPT already believes about the company.
 */
export function ownVoice(runs, brands, { reservations: maxR = 4, descriptions: maxD = 3 } = {}) {
  const own = list(brands).find((b) => b.is_own)
  if (!own) return { reservations: [], descriptions: [] }
  const res = nameMatchers(list(own.name_patterns).length ? own.name_patterns : [own.name])
  const ok = list(runs).filter((r) => r.status === 'ok')
  const labeled = ok.map((r) => r.mention_labels?.[own.id]).filter((l) => l?.label === 'qualified' && str(l.quote)).map((l) => str(l.quote))
  const lines = describedAs(ok, res, 40)
  const uniq = (rows) => [...new Map(rows.map((x) => [x.toLowerCase().slice(0, 50), x])).values()]
  const reservations = uniq([...lines.filter((x) => RESERVE.test(x)), ...labeled]).slice(0, maxR)
  return { reservations, descriptions: lines.filter((x) => !reservations.includes(x)).slice(0, maxD) }
}

const CONTENT = /^(blog|blogs|article|articles|guide|guides|resource|resources|news|learn|insights|library|post|posts|academy|glossary|stories|magazine|playbook|compare|vs)$/i
/** What kind of page an address is: the home page, a product or service page, or content (an article, a guide). */
export function pageKind(url) {
  // A citation with no address is the site itself.
  if (!str(url)) return 'home'
  let parts
  try { parts = new URL(url).pathname.split('/').filter(Boolean) } catch { return 'content' }
  if (!parts.length) return 'home'
  // A content section in the path, or a last part that reads like a headline, is an article; the rest are product or service pages.
  const last = parts[parts.length - 1]
  return parts.some((p) => CONTENT.test(p)) || last.split('-').length >= 5 ? 'content' : 'product'
}

/** True when a page of the company is an article (`/articles/…`, `/blog/…`, `/guides/…`, or a path that reads like a headline); otherwise it is a core page. */
export const isArticle = (url) => Boolean(str(url)) && pageKind(url) === 'content'

/**
 * How far the company's own pages got, over a set of answers: in how many ChatGPT searched the web, in how many
 * it retrieved a page of the company (found it, cited or not), and in how many it cited one. With the pages.
 */
export function reachOf(runs, brands) {
  const ok = list(runs).filter((r) => r.status === 'ok')
  const own = list(brands).find((b) => b.is_own) || null
  const mine = (p) => Boolean(own) && ownsDomain(own, p.domain)
  const cited = (r) => pagesOf(r.cited).filter(mine)
  const found = (r) => pagesOf([...list(r.search_results), ...list(r.cited)]).filter(mine)
  const n = ok.length
  const part = (pick) => ({ ...share(ok.filter((r) => pick(r).length).length, n), pages: countPages(ok, pick).slice(0, 12) })
  return { n, hasOwn: Boolean(own), searched: share(ok.filter((r) => r.searched).length, n), found: part(found), cited: part(cited) }
}

/**
 * The result of one unit in one Run, counted from its answers. A unit is one prompt, or a persona's prompts read
 * together: `ids` are the prompts whose answers belong to it (one prompt when left out), and `id` is the key the
 * result is stored and compared under (kept as `promptId`).
 * @param {object} unit { id, ids?, form, angle_no, angle, prompt | text }
 * @param {Array<object>} runs every capture of the Run (those of other prompts and failed ones are ignored)
 * @param {Array<object>} brands tracked brands (one may be `is_own`)
 */
export function promptResult(unit, runs, brands, { minShare = MIN_NAMED_SHARE, top = TOP, ignored = [] } = {}) {
  const prompt = unit
  const ids = new Set(list(unit.ids).length ? unit.ids : [unit.id])
  const ok = list(runs).filter((r) => r.status === 'ok' && ids.has(r.prompt_id))
  const n = ok.length
  const own = list(brands).find((b) => b.is_own) || null
  const orders = new Map(ok.map((r) => [r.id, namedOrder(r, brands)]))
  const namesAny = ok.filter((r) => orders.get(r.id).length > 0).length
  const recommends = n > 0 && namesAny >= Math.max(1, Math.ceil(n * minShare))
  // Brands the user set aside ("ignored") are still shown where they are named, but they are not competitors:
  // they do not decide the result and they are not read.
  // Matched the way the page matches them: "Clutch" set aside covers "Clutch.co".
  const aside = new Set(list(ignored).map(brandKey).filter(Boolean))

  // Who is named, in how many answers, and how often first.
  const by = new Map()
  for (const r of ok) {
    orders.get(r.id).forEach((o, i) => {
      const row = by.get(o.key) || { key: o.key, name: o.name, brandId: o.brandId, own: o.own, tracked: o.tracked, ignored: !o.tracked && aside.has(brandKey(o.name)), runs: 0, first: 0 }
      row.runs += 1
      if (i === 0) row.first += 1
      by.set(o.key, row)
    })
  }
  const ranking = [...by.values()].sort((a, b) => b.runs - a.runs || b.first - a.first || Number(b.own) - Number(a.own) || a.name.localeCompare(b.name))
  const counted = ranking.filter((x) => !x.ignored)
  // Brands named in the same number of answers share a rank: the company is "named most" when nobody is named in more.
  for (const row of ranking) row.rank = row.ignored ? null : 1 + counted.filter((x) => x.runs > row.runs).length
  const ownRow = ranking.find((x) => x.own) || null
  const ownRuns = ownRow?.runs || 0
  const verdict = !recommends || !counted.length ? 'none' : ownRow && ownRow.rank === 1 ? 'first' : 'behind'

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

  // The brands named in more answers than the company: for each, the pages cited in the answers that name it,
  // and how ChatGPT described it.
  const matcherOf = (x) => { const b = list(brands).find((y) => y.id === x.brandId); return nameMatchers(b && list(b.name_patterns).length ? b.name_patterns : [x.name]) }
  const above = verdict !== 'behind' ? [] : counted.filter((x) => !x.own && x.runs > ownRuns).slice(0, top).map((x) => {
    const theirs = ok.filter((r) => isNamed(r, x.key))
    const pages = countPages(theirs, cited)
    const ownPages = pages.filter((p) => siteOf(x, brands, p.domain))
    return {
      key: x.key, name: x.name, brandId: x.brandId, tracked: x.tracked, runs: x.runs, first: x.first, rank: x.rank,
      pages: ownPages.slice(0, 5).map((p) => ({ ...p, kind: pageKind(p.url) })), // their own pages, cited in those answers
      // Pages of others cited in those answers: where the brand may be named by someone else (a list, a directory).
      otherPages: pages.filter((p) => !siteOf(x, brands, p.domain) && !isOwnPage(p)).slice(0, 5),
      quotes: describedAs(theirs, matcherOf(x)),
    }
  })
  const lead = above.length ? above[0].runs - ownRuns : 0
  // A persona is never a close call: its outcome says where it stands. Earlier-format prompts keep the close call.
  const close = !unit.persona && verdict === 'behind' && lead < Math.max(2, Math.ceil(n * CLOSE_SHARE))

  // The app's ruling on the kind of action, from the pages ChatGPT used.
  const withPages = above.filter((a) => a.pages.length)
  const providers = withPages.filter((a) => a.pages[0].kind !== 'content').length
  const providerPages = withPages.length > 0 && providers * 2 >= withPages.length
  const passedOver = funnel.foundNotCited + funnel.citedNotNamed
  const ruling = verdict !== 'behind' || close ? '' : providerPages ? 'commercial_page' : missed.length && funnel.notFound * 2 > missed.length ? 'article' : missed.length && passedOver * 2 >= missed.length ? 'site' : 'open'

  return {
    promptId: prompt.id,
    form: prompt.form,
    angleNo: prompt.angle_no || null,
    angle: str(prompt.angle),
    text: str(prompt.text ?? prompt.prompt),
    runs: n,
    searched: ok.filter((r) => r.searched).length,
    namesAny, // answers that name at least one company
    reach: reachOf(ok, brands), // the company's pages over all the answers: retrieved, cited
    recommends,
    verdict,
    onlyAside: recommends && !counted.length, // companies are named, but only ones the user set aside
    close, // others are named more, but by no more than chance produces
    lead,
    ruling,
    own: own ? { name: str(own.name), ...share(ownRuns, n), rank: ownRow ? ownRow.rank : null, first: ownRow?.first || 0 } : null,
    ranking: ranking.slice(0, 8).map(({ key, name, brandId, own: mine, tracked, ignored: set, runs: x, first, rank }) => ({ key, name, brandId, own: mine, tracked, ignored: set, runs: x, first, rank })),
    above,
    funnel,
    // The same answers in the three states the outcome is read from: no page of the company retrieved (or no
    // search at all), retrieved and not a source, cited and the company still not named.
    states: { notRetrieved: funnel.notFound + funnel.noSearch, retrieved: funnel.foundNotCited, cited: funnel.citedNotNamed },
    missed: missed.length,
    // What works: the company's pages cited in the answers that name it, and how ChatGPT described the company.
    ownCited: countPages(named, (r) => cited(r).filter(isOwnPage)).slice(0, 6),
    ownQuotes: own ? describedAs(named, nameMatchers(list(own.name_patterns).length ? own.name_patterns : [own.name])) : [],
    // Retrieved, not a source: the company's pages in the search results, and not cited, in answers that do not name it.
    ownUnused: countPages(missed, (r) => { const c = new Set(cited(r).map((p) => p.url || p.domain)); return found(r).filter((p) => isOwnPage(p) && !c.has(p.url || p.domain)) }).slice(0, 6),
    // Used for others: the company's pages ChatGPT cited in answers that name other brands and not the company.
    ownForOthers: countPages(missed, (r) => cited(r).filter(isOwnPage)).slice(0, 4),
    citedInstead: countPages(missed, (r) => cited(r).filter((p) => !isOwnPage(p))).slice(0, 8),
    searchesMissed: searchThemes(missed),
    searchesNamed: searchThemes(named),
  }
}

/**
 * A persona's prompts as one unit: its key is the first of its prompts in order (the AI's three by style, then the
 * user's own), so the result is stored, compared and acted on under that prompt's id.
 */
function personaUnit(key, prompts) {
  const persona = PERSONA_BY_KEY[key]
  const items = prompts.map((p) => ({ id: p.id, style: STYLE_BY_KEY[p.style] && p.origin !== 'user' ? p.style : '', text: str(p.prompt) }))
  return {
    id: prompts[0].id,
    ids: prompts.map((p) => p.id),
    form: null,
    angle_no: null,
    angle: '',
    text: items.map((x) => `${x.style ? STYLE_BY_KEY[x.style].label : 'Your own'}: ${x.text}`).join('\n'),
    persona: key,
    set: persona.set,
    label: persona.label,
    prompts: items,
  }
}

/**
 * The answers of each writing style, measured the same way: the company named ("Polished 3 of 5"), the brand
 * named most, and how far the company's pages got.
 */
function byStyleOf(unit, runs, brands, options) {
  const own = list(brands).find((b) => b.is_own)
  return STYLES.filter((s) => unit.prompts.some((p) => p.style === s.key)).map((s) => {
    const ids = unit.prompts.filter((p) => p.style === s.key).map((p) => p.id)
    const r = promptResult({ id: ids[0], ids }, runs, brands, options)
    const lead = r.ranking.find((x) => !x.ignored) || null
    return { style: s.key, x: own ? r.own?.x ?? 0 : null, n: r.runs, top: lead ? { name: lead.name, runs: lead.runs, own: Boolean(lead.own) } : null, found: r.reach.found.x, cited: r.reach.cited.x }
  })
}

/**
 * Every unit of a Run that has answers, in the order they are shown. Prompts written from personas are read by
 * persona (experience personas, then priority personas), a user's own prompt with its persona; each unit carries
 * `byStyle`. Prompts of the earlier formats are read one by one, each with its name ("Bare ask 2"); a prompt of a
 * pair also carries its twin: the same question asked the other way (bare, or with context), so the effect of the
 * context can be read off the two counts.
 */
export function promptResults(prompts, runs, brands, options = {}) {
  const asked = new Set(list(runs).filter((r) => r.status === 'ok').map((r) => r.prompt_id))
  const all = sortPrompts(list(prompts).filter((p) => asked.has(p.id)))
  const voice = ownVoice(runs, brands)
  // A persona is keyed by its first prompt the Run asked, answered or not: a prompt whose answers all failed in
  // one Run must not move the persona to another key, or the Run would no longer compare with the one before.
  const tried = new Set(list(runs).map((r) => r.prompt_id))
  const sent = sortPrompts(list(prompts).filter((p) => tried.has(p.id)))
  const personas = PERSONA_KEYS.filter((k) => all.some((p) => p.persona === k)).map((k) => personaUnit(k, sent.filter((p) => p.persona === k)))
  const byPersona = personas.map((u) => {
    const ids = new Set(u.ids)
    const mine = list(runs).filter((r) => ids.has(r.prompt_id))
    // `voiceHere`: what ChatGPT says about the company in this persona's answers only (`ownVoice` is the whole Run).
    const res = promptResult(u, runs, brands, options)
    // Where the company is named in fewer than a third of the answers: the facts of the reading for "should have been named".
    const absent = res.own && res.verdict !== 'none' && (res.own.x || 0) < NAMED_MIN(res.runs) ? absentFacts({ ...res, prompts: u.prompts }, runs, brands, options) : null
    return { ...res, persona: u.persona, set: u.set, label: u.label, type: 'Persona', prompts: u.prompts, byStyle: byStyleOf(u, runs, brands, options), ownVoice: voice, voiceHere: ownVoice(mine, brands), pair: null, searchRecord: searchRecord(mine, brands, options), absent }
  })
  const mine = all.filter((p) => !PERSONA_BY_KEY[p.persona])
  // By angle first when the prompts are pairs, so the two prompts of an angle sit together.
  const ordered = mine.every((p) => p.angle_no) ? [...mine].sort((a, b) => a.angle_no - b.angle_no) : mine
  const out = ordered.map((p) => ({ ...promptResult(p, runs, brands, options), label: promptLabel(p, mine), type: FORM_LABELS[p.form] || p.form, ownVoice: voice }))
  for (const r of out) {
    const twin = r.angleNo ? out.find((x) => x.angleNo === r.angleNo && x.form !== r.form && x.promptId !== r.promptId && ordered.find((p) => p.id === x.promptId)?.origin !== 'user') : null
    r.pair = twin && r.own && twin.own ? { label: twin.label, form: twin.form, x: twin.own.x, n: twin.runs } : null
  }
  // The outcome of each, with the user's answers to "should the company have been named here?" (`gates`).
  return withOutcomes([...byPersona, ...out], options.gates)
}

/** True when the results of a Run are read by persona; the copy then says "persona" where it says "prompt". */
export const byPersona = (results) => list(results).some((r) => r.persona)
/** "New to this · By experience": a persona unit's name with its set. */
export const unitTitle = (r) => (r?.persona ? `${r.label} · ${PERSONA_SETS[r.set]?.label || ''}` : str(r?.label))
/** "Polished 3 of 5 · Everyday 2 of 5 · Rough 0 of 5". Empty when the company is not tracked. */
export const styleLine = (r) => list(r?.byStyle).filter((b) => b.x != null).map((b) => `${STYLE_BY_KEY[b.style]?.label || b.style} ${b.x} of ${b.n}`).join(' · ')

/**
 * The roll-up over the prompts of a Run. `behind` counts the clear gaps only; close calls are counted apart.
 * `outcomes` counts the results by outcome (none when the company has no own brand).
 */
export function rollup(results) {
  const of = (k) => list(results).filter((r) => kindOfResult(r) === k).length
  const outcomes = Object.fromEntries(OUTCOME_KEYS.map((k) => [k, list(results).filter((r) => r.outcome === k).length]))
  return { prompts: list(results).length, none: of('none'), first: of('first'), behind: of('gap'), close: of('close'), outcomes }
}

/**
 * Personas per outcome, the outcomes that occur only: "You lead 2 · Named, behind 1 · Should have been named 3
 * (not retrieved 2; cited, not named 1) · Not ours 0".
 */
export function outcomeRollupLine(roll) {
  const o = roll?.outcomes || {}
  const should = SHOULD_HAVE.filter((k) => o[k])
  const total = should.reduce((a, k) => a + o[k], 0)
  return [
    ...['leads', 'behind'].filter((k) => o[k]).map((k) => `${OUTCOME_SHORT[k]} ${o[k]}`),
    total ? `Should have been named ${total} (${should.map((k) => `${OUTCOME_SHORT[k].toLowerCase()} ${o[k]}`).join('; ')})` : '',
    ...['not_ours', 'none'].filter((k) => o[k]).map((k) => `${OUTCOME_SHORT[k]} ${o[k]}`),
  ].filter(Boolean).join(' · ')
}

/** The company's lessons, each said once, with the number of prompts that taught it. Newest wording first. */
export function lessonBank(rows, max = 12) {
  const by = new Map()
  for (const w of list(rows)) {
    for (const l of list(w.analysis?.lessons)) {
      const key = str(l.lesson).toLowerCase()
      // A lesson that was cut short is not kept as the wording to reuse.
      if (!key || key.endsWith('…')) continue
      const row = by.get(key) || { lesson: str(l.lesson), evidence: str(l.evidence), prompts: 0, sources: [] }
      row.prompts += 1
      const source = [w.fo_situations?.code, w.stats?.label].filter(Boolean).join(' · ')
      if (source && !row.sources.includes(source)) row.sources.push(source)
      by.set(key, row)
    }
  }
  return [...by.values()].sort((a, b) => b.prompts - a.prompts).slice(0, max).map((l, i) => ({ id: `w${i + 1}`, ...l, source: l.sources.slice(0, 3).join(', ') }))
}

/**
 * The pages to read for one prompt, a handful at most.
 * - Named most: the company's own most-cited pages (what works).
 * - Others named more: for each brand above, its own most-cited page, or else the pages of others cited in the
 *   answers that name it (they may be what names it); and one page of the company that was retrieved, not a source.
 * @returns {Array<{ url, domain, title, runs, role: 'own_works' | 'own_unused' | 'own_for_others' | 'rival' | 'third_party', brand: string }>}
 */
export function pagesToRead(result, max = 6) {
  const out = []
  const add = (p, role, brand = '') => { if (p?.url && out.length < max && !out.some((x) => x.url === p.url)) out.push({ url: p.url, domain: p.domain, title: p.title, runs: p.runs, role, brand }) }
  // A persona where the company should have been named: the pages of `absentPagesToRead`.
  if (readingKind(result) === 'absent') return absentPagesToRead(result.absent, max, result.outcome)
  // A persona where the company is named and behind: the pages cited for the (at most two) brands ahead of it, and
  // up to two of the company's own cited pages, for which room is kept.
  if (readingKind(result) === 'behind') {
    const mine = [...new Map([...list(result.ownCited), ...list(result.ownForOthers)].filter((p) => p.url).map((p) => [p.url, p])).values()].slice(0, 2)
    const room = () => out.length < max - mine.length
    for (const [i, a] of list(result.above).slice(0, BEHIND_LEADERS).entries()) {
      for (const p of a.pages.length ? a.pages.slice(0, i === 0 ? 2 : 1) : a.otherPages.slice(0, 1)) if (room()) add(p, a.pages.length ? 'rival' : 'third_party', a.name)
    }
    for (const p of mine) add(p, 'own_works')
    return out
  }
  if (result.verdict === 'first') {
    result.ownCited.slice(0, 3).forEach((p) => add(p, 'own_works'))
    return out
  }
  if (result.verdict !== 'behind' || result.close) return out
  const mine = result.ownUnused[0] || result.ownForOthers[0] || result.ownCited[0]
  // One place is kept for the company's own page, whatever the brands above fill.
  const room = () => out.length < max - (mine ? 1 : 0)
  for (const [i, a] of result.above.entries()) {
    for (const p of a.pages.length ? a.pages.slice(0, i === 0 ? 2 : 1) : a.otherPages.slice(0, 2)) if (room()) add(p, a.pages.length ? 'rival' : 'third_party', a.name)
  }
  if (mine) add(mine, result.ownUnused[0] ? 'own_unused' : result.ownForOthers[0] ? 'own_for_others' : 'own_works')
  return out
}

/**
 * How each brand above the company came to be named, from the pages that were read: its own page was cited;
 * or a page of someone else that names it was cited; or neither, and ChatGPT knew it without a page.
 */
export function howNamed(result, brands, pagesRead) {
  return result.above.map((a) => routeOf(a, brands, list(pagesRead).filter((p) => p.brand === a.name && p.role === 'third_party')))
}
/**
 * How one brand came to be named (`howNamed`): its own page cited (`a.pages`), else one of the pages of others
 * that were read (`candidates`) names it in its text, else no page (ChatGPT already knew it).
 */
function routeOf(a, brands, candidates) {
  if (list(a.pages).length) return { name: a.name, how: 'own_page', pages: a.pages.slice(0, 3) }
  const brand = list(brands).find((b) => b.id === a.brandId)
  const res = nameMatchers(brand && list(brand.name_patterns).length ? brand.name_patterns : [a.name])
  const naming = list(candidates).filter((p) => p.ok && res.some((re) => re.test(p.text)))
  return naming.length ? { name: a.name, how: 'third_party', pages: naming.map(({ url, domain, title, runs }) => ({ url, domain, title, runs })) } : { name: a.name, how: 'memory', pages: [] }
}
export const HOW = { own_page: 'Its own page is cited', third_party: 'A page of someone else that names it is cited', memory: 'No page behind it: ChatGPT named it from what it already knew' }

/* ---------- the readings by outcome: "why you win" and "named, behind" ---------- */

/** The brands read for a persona where the company is named and behind: the two named in the most answers above it. */
export const BEHIND_LEADERS = 2
const quoteKey = (q) => str(q).toLowerCase().slice(0, 50)
/** Quotes, each once (the first 50 letters decide, as in `describedAs`), at most `max`. */
const uniqQuotes = (qs, max) => { const seen = new Set(); return list(qs).map(str).filter((q) => q && !seen.has(quoteKey(q)) && seen.add(quoteKey(q))).slice(0, max) }

/** The record of searches over the answers of the personas where the company leads (null when none leads). */
export function leadSearchRecord(results, runs, brands, options = {}) {
  const ids = new Set(list(results).filter((r) => r.persona && r.outcome === 'leads').flatMap((r) => list(r.prompts).map((p) => p.id)))
  return ids.size ? searchRecord(list(runs).filter((r) => ids.has(r.prompt_id)), brands, { ignored: options.ignored }) : null
}

/**
 * "Why you win here": one record over every persona of a Run where the company leads. All of it is the app's
 * counts and ChatGPT's own words, except `reasons`, which are the AI's lessons from the saved readings.
 * @param {Array<object>} results the Run's results, with their outcomes
 * @param {Array<object>} savedReadings saved readings (`fo_prompt_results` rows) that are current for this Run
 * @param {{ searches?: object }} options `searches`: the `leadSearchRecord` of the Run
 * @returns {null | { personas, answers, pages, searches, quotes, reservations, reasons, read }}
 *   pages: the company's pages cited, with the answers they were cited in, most first; searches: the six themes
 *   with the company named in the most answers; quotes: up to 6 lines of ChatGPT about the company; reservations:
 *   up to 4; reasons: the lessons, each said once, with the number of personas whose reading gave it.
 */
export function whyWeWin(results, savedReadings = [], { searches = null } = {}) {
  const leading = list(results).filter((r) => r.persona && r.outcome === 'leads' && r.own)
  if (!leading.length) return null
  const byPage = new Map()
  for (const r of leading) {
    for (const p of list(r.reach?.cited?.pages)) {
      const key = p.url || p.domain
      const row = byPage.get(key) || { url: str(p.url), domain: str(p.domain), title: str(p.title), answers: 0, personas: 0 }
      row.answers += p.runs
      row.personas += 1
      byPage.set(key, row)
    }
  }
  const pages = [...byPage.values()].sort((a, b) => b.answers - a.answers || a.url.localeCompare(b.url))
  const themes = list(searches?.themes).filter((t) => t.named > 0)
    .sort((a, b) => b.named - a.named || b.answers - a.answers || a.query.localeCompare(b.query))
    .slice(0, 6)
    .map(({ query, wordings, kind, answers, retrieved, cited, named }) => ({ query, wordings, kind, answers, retrieved, cited, named }))
  const reservations = uniqQuotes(leading.flatMap((r) => list((r.voiceHere || r.ownVoice)?.reservations)), 4)
  const held = new Set(reservations.map(quoteKey))
  const quotes = uniqQuotes(leading.flatMap((r) => [...list(r.ownQuotes), ...list(r.voiceHere?.descriptions)]).filter((q) => !held.has(quoteKey(q))), 6)
  // The lessons of the saved readings, each said once (the way the company's lesson bank counts them), with the
  // personas that gave it.
  const labelOf = Object.fromEntries(leading.map((r) => [r.promptId, r.label]))
  const readRows = list(savedReadings).filter((row) => row && labelOf[row.prompt_id])
  const rows = readRows.filter((row) => list(row.analysis?.lessons).length)
  const reasons = lessonBank(rows.map((row) => ({ analysis: row.analysis, stats: { label: labelOf[row.prompt_id] } })), 8)
    .map((l) => ({ lesson: l.lesson, evidence: l.evidence, personas: l.prompts, labels: l.sources }))
  return {
    personas: leading.map((r) => ({ promptId: r.promptId, label: r.label, x: r.own.x, runs: r.runs })),
    answers: leading.reduce((a, r) => a + r.runs, 0),
    pages,
    searches: themes,
    searchedIn: searches?.n || 0,
    quotes,
    reservations,
    reasons,
    read: readRows.length, // personas whose reading is saved, with or without a reason
  }
}

/** The answers of one result (a persona's prompts together, or one prompt). */
const answersOf = (result, runs) => {
  const ids = new Set(list(result?.prompts).length ? result.prompts.map((p) => p.id) : [result?.promptId])
  return list(runs).filter((r) => r.status === 'ok' && ids.has(r.prompt_id))
}

/**
 * Where the company drops, in one persona: the searches (themes, from its record of searches) that ran in at least
 * `min` answers and where the company is named in a smaller share of those answers than of the persona's other
 * answers. Each with both shares as counts, the widest difference first, at most `max`, with an id ("s1").
 */
export function searchDrops(result, runs, brands, { ignored = [], min = 2, max = 4 } = {}) {
  const ok = answersOf(result, runs)
  if (!list(brands).some((b) => b.is_own) || !ok.length) return []
  const named = ok.filter((r) => namedOrder(r, brands).some((o) => o.own)).length
  const rate = (d) => d.elsewhere.named / d.elsewhere.answers - d.here.named / d.here.answers
  return searchRecord(ok, brands, { ignored, keys: true }).themes
    .filter((t) => t.answers >= min)
    .map((t) => ({ query: t.query, wordings: t.wordings, kind: t.kind, here: { named: t.named, answers: t.answers }, elsewhere: { named: named - t.named, answers: ok.length - t.answers } }))
    .filter((d) => d.elsewhere.answers > 0 && d.here.named * d.elsewhere.answers < d.elsewhere.named * d.here.answers)
    .sort((a, b) => rate(b) - rate(a) || b.here.answers - a.here.answers || a.query.localeCompare(b.query))
    .slice(0, max)
    .map((d, i) => ({ id: `s${i + 1}`, ...d }))
}
/** "named in 1 of 4 answers where this search ran; 8 of 11 elsewhere" */
export const dropLine = (d) => `named in ${d.here.named} of ${d.here.answers} answers where this search ran; ${d.elsewhere.named} of ${d.elsewhere.answers} elsewhere`

/**
 * What the reading of a persona where the company is named and behind is built on, worked out by the app:
 * - leaders: the (at most two) brands named in more answers than the company, with their counts and up to four
 *   lines of what ChatGPT said about each, from the answers that name it;
 * - drops: `searchDrops`;
 * - ownQuotes: up to six lines of what ChatGPT said about the company in this persona's answers, the lines the
 *   word test reads as reservations first (up to three), then the others.
 */
export function behindFacts(result, runs, brands, { ignored = [] } = {}) {
  const ok = answersOf(result, runs)
  const orders = new Map(ok.map((r) => [r.id, namedOrder(r, brands)]))
  const leaders = list(result?.above).slice(0, BEHIND_LEADERS).map((a) => {
    const brand = list(brands).find((b) => b.id === a.brandId)
    const res = nameMatchers(brand && list(brand.name_patterns).length ? brand.name_patterns : [a.name])
    const theirs = ok.filter((r) => orders.get(r.id).some((o) => o.key === a.key))
    return { name: a.name, key: a.key, brandId: a.brandId || null, runs: a.runs, first: a.first, quotes: describedAs(theirs, res, 4) }
  })
  const v = ownVoice(ok, brands, { reservations: 6, descriptions: 6 })
  const doubts = v.reservations.slice(0, 3)
  const plainLines = v.descriptions.slice(0, 6 - doubts.length)
  const ownQuotes = [...doubts, ...plainLines, ...v.reservations.slice(3, 3 + 6 - doubts.length - plainLines.length)]
  return { leaders, drops: searchDrops(result, runs, brands, { ignored }), ownQuotes }
}

/** Quotes as a list, one a line (`fill` trims a value, so a list is not indented). */
const bullets = (quotes) => list(quotes).map((q) => `- "${q}"`).join('\n')
/** The request for a persona where the company is named and behind. `how` is `howNamed` for the leaders. */
export function buildBehindPrompt({ result, facts, how = [], pagesRead = [], template = DEFAULT_SETTINGS.prompt_behind }) {
  const company = result.own?.name || 'The company'
  const howOf = Object.fromEntries(list(how).map((h) => [h.name, h]))
  const leaders = list(facts?.leaders)
  return fill(template, {
    company,
    runs: result.runs,
    named: result.own?.x ?? 0,
    prompt: promptText(result),
    pair: pairLine(result),
    leaders: leaders.map((l) => `- ${l.name}: named in ${l.runs} of ${result.runs} answers (first in ${l.first}). ${HOW[howOf[l.name]?.how || 'memory']}${list(howOf[l.name]?.pages).length ? `: ${howOf[l.name].pages.map((p) => p.url).join(', ')}` : ''}.`).join('\n') || '(none)',
    leader_quotes: leaders.map((l) => [`About ${l.name}:`, bullets(l.quotes) || '(no line found)'].join('\n')).join('\n') || '(none)',
    own_quotes: bullets(facts?.ownQuotes) || '(no line found)',
    drops: list(facts?.drops).map((d) => `${d.id} · ${d.query}${d.wordings.length > 1 ? ` (+${d.wordings.length - 1} close variants)` : ''} · ${company} ${dropLine(d)}`).join('\n') || '(none: no search ran in at least 2 of these answers with the company named in a smaller share of them)',
    pages: list(pagesRead).map((p, i) => pageBlock(p, i, result.runs)).join('\n\n') || '(no page could be read)',
  })
}

/** Quote text as it is compared: formatting, curly quotes and spacing evened out (as the mention-label check does), outer quote marks and ellipses off, lower case. */
const quoteNorm = (q) => plainQuote(q).replace(/[\s\u00a0]+/g, ' ').replace(/^["'\s]+|["'\s]+$/g, '').replace(/^(?:…|\.\.\.)\s*|\s*(?:…|\.\.\.)$/g, '').toLowerCase()
/** True when `quote` is, word for word, one of `pool` or a part of one (two words at least). */
export const quoteIn = (quote, pool) => {
  const q = quoteNorm(quote)
  return q.split(' ').filter(Boolean).length >= 2 && list(pool).some((x) => quoteNorm(x).includes(q))
}
/** A quote as kept: on one line, without the quote marks around it. */
const bareQuote = (q) => short(q, 400).replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, '')
const ON_PAGE = ['yes', 'no', 'unclear']
const ABOUT_KINDS = ['strength', 'reservation']

/**
 * The reply for a persona where the company is named and behind, kept to what was given. An item is dropped when
 * its quote is not, word for word, among the lines given (about that leader, or about the company), when its
 * leader is not one of the leaders, or when its search id is unknown. "on_our_page" is "unclear" when no page of
 * the company was read. Lists are capped at four. Proposes nothing: no action is taken from it.
 * @param {{ leaders: Array<{ name: string }>, quotes: { leaders: Record<string, string[]>, own: string[] }, drops: Array<{ id: string, query: string }>, ownPageRead?: boolean }} given
 */
export function parseBehind(text, { leaders = [], quotes = {}, drops = [], ownPageRead = true } = {}) {
  const p = parseJsonReply(text)
  const leaderOf = Object.fromEntries(list(leaders).map((l) => [str(l.name).toLowerCase(), str(l.name)]))
  const about = quotes?.leaders || {}
  const missing = list(p.missing)
    .map((m) => ({ point: short(m?.point, 300), leader: leaderOf[str(m?.leader).toLowerCase()] || '', quote: bareQuote(m?.quote), onOurPage: ownPageRead && ON_PAGE.includes(str(m?.on_our_page).toLowerCase()) ? str(m.on_our_page).toLowerCase() : 'unclear' }))
    .filter((m) => m.point && m.leader && quoteIn(m.quote, about[m.leader]))
    .filter((m, i, all) => all.findIndex((o) => o.leader === m.leader && o.point === m.point) === i)
    .slice(0, 4)
  const aboutUs = list(p.about_us)
    .map((a) => ({ point: short(a?.point, 300), quote: bareQuote(a?.quote), kind: str(a?.kind).toLowerCase() }))
    .filter((a) => a.point && ABOUT_KINDS.includes(a.kind) && quoteIn(a.quote, quotes?.own))
    .filter((a, i, all) => all.findIndex((o) => o.point === a.point) === i)
    .slice(0, 4)
  const dropOf = Object.fromEntries(list(drops).map((d) => [d.id.toLowerCase(), d]))
  const d = p.drop && typeof p.drop === 'object' ? dropOf[str(p.drop.search).toLowerCase()] : null
  const why = d ? short(p.drop.why, 300) : ''
  return { missing, aboutUs, drop: d && why ? { search: d.id, query: d.query, why } : null }
}

/* ---------- the reading where the company should have been named ---------- */

/** How a brand named instead came to be named, in words (`route` of a winner, and each of its `routes`). */
export const ROUTES = {
  own_page: 'through its own page',
  third_party: "through someone else's page that lists it",
  unchecked: 'a page of others was cited, not checked',
  searched: 'searched by name',
  memory: 'no page behind it: named from what ChatGPT already knew',
}
/**
 * Every route of a winner, as lines with their counts (`routes` of `absentRoutes`; a winner saved before routes
 * were counted shows its one `route`). The counts are of the answers that name the winner.
 */
export function routeLines(w) {
  const of = Number(w?.answers) || 0
  const urls = (pages) => list(pages).map((p) => `${p.url || p.domain}${p.runs != null ? ` (cited in ${p.runs} of those ${of})` : ''}`).join(', ')
  const rows = list(w?.routes)
  if (!rows.length) {
    if (!w?.route) return []
    const pages = w.route === 'third_party' ? w.via : w.pages
    return [`${cap1(ROUTES[w.route] || w.route)}${list(pages).length ? `: ${urls(pages)}` : ''}.`]
  }
  return rows.map((r) => {
    if (r.how === 'own_page') return `Its own page cited in ${r.answers} of the ${of} answers that name it: ${urls(r.pages)}.`
    if (r.how === 'third_party') return `On someone else's page that names it: ${urls(r.pages)}.`
    if (r.how === 'unchecked') return `${cap1(ROUTES.unchecked)}: ${urls(r.pages)}.`
    if (r.how === 'searched') return `Searched by name in ${r.answers} of the ${of} answers that name it.`
    return `${cap1(ROUTES.memory)}.`
  })
}
const cap1 = (t) => (t ? `${t[0].toUpperCase()}${t.slice(1)}` : '')
/** How the company appears on its own page that was cited (the AI's estimate, `our_cited.appears`). */
export const APPEARS = {
  entry: 'One of the listed options, like the others',
  author_only: 'The publisher or author, not one of the listed options',
  mentioned: 'Named in passing',
  not_named: 'Not named in the page text',
}
/** The AI's estimate of whether the prompt asks for something the company offers. */
export const FIT_VERDICTS = ['ours', 'not_ours', 'unsure']
/** The most of each fact kept. */
export const ABSENT_MAX = { themes: 8, winners: 3, lists: 5, own: 5, chosen: 5 }
/**
 * A page of the company "looks on the subject" of a search from this overlap of their words (and two words shared):
 * the overlap at which two wordings of a search are counted as one (`searchThemes`).
 */
export const ON_SUBJECT_MIN = 0.45
/** The kinds of search a page of the company can be on the subject of: a search that names one company is about that company. */
export const SUBJECT_KINDS = ['compare', 'options', 'topic']

/** An address as compared: host without "www.", path without a trailing slash, no query string, no fragment. */
export const urlKey = (u) => {
  try {
    const x = new URL(str(u))
    return `${x.hostname.toLowerCase().replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '')}`
  } catch {
    return str(u).toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '')
  }
}
const sameUrl = (a, b) => Boolean(str(a)) && urlKey(a) === urlKey(b)
const hostOfUrl = (u) => { try { return host(new URL(str(u)).hostname) } catch { return '' } }
const slim = (p) => ({ url: p.url, domain: p.domain, title: p.title, runs: p.runs })

/**
 * What the reading of a persona where the company should have been named is built on, counted by the app over the
 * persona's answers that do NOT name the company:
 * - states: the three counts of the outcome (no page retrieved / retrieved, not a source / cited, not named);
 * - searchKinds: per kind of search, in how many of those answers at least one ran; the themes (at most 8, ids
 *   s1…), each with its kind and, over the answers in which it ran, a page of the company retrieved and cited;
 * - winners: the (at most 3) brands named in the most of those answers, not the company and not set aside, each
 *   with its count, its own pages cited in the answers that name it (`route` 'own_page' when there are some; the
 *   other routes need the page text: `absentRoutes`), the pages of others cited there, and ChatGPT's lines about it;
 * - lists: pages cited in those answers that belong neither to the company nor to a brand named in them (at most 5);
 * - ownRetrieved: the company's pages in the search results and not a source; ownCited: its pages cited (at most 5 each);
 * - chosenInstead: in the answers where a page of the company was retrieved, not a source (`chosenOf` of them), the
 *   pages that were cited, most first (at most 5);
 * - ownSeen: every page of the company retrieved (cited or not), for the check of the pages on the subject;
 * - home: the company's home page, read with the others so the reading knows what the company offers.
 */
export function absentFacts(result, runs, brands, { ignored = [] } = {}) {
  const own = list(brands).find((b) => b.is_own) || null
  const ok = answersOf(result, runs)
  const orders = new Map(ok.map((r) => [r.id, namedOrder(r, brands)]))
  const missed = own ? ok.filter((r) => !orders.get(r.id).some((o) => o.own)) : []
  const aside = new Set(list(ignored).map(brandKey).filter(Boolean))
  const mine = (p) => Boolean(own) && ownsDomain(own, p.domain)
  const cited = (r) => pagesOf(r.cited)
  const found = (r) => pagesOf([...list(r.search_results), ...list(r.cited)])
  const unused = (r) => { const c = new Set(cited(r).map((p) => p.url || p.domain)); return found(r).filter((p) => mine(p) && !c.has(p.url || p.domain)) }

  const rec = searchRecord(missed, brands, { ignored, keys: true })
  const searchKinds = {
    n: missed.length,
    searched: rec.searched,
    byKind: Object.fromEntries(SEARCH_KIND_KEYS.map((k) => [k, rec.byKind[k].answers])),
    themes: rec.themes.slice(0, ABSENT_MAX.themes).map((t, i) => ({ id: `s${i + 1}`, query: t.query, wordings: t.wordings, kind: t.kind, answers: t.answers, retrieved: t.retrieved, cited: t.cited, brands: t.brands.map(({ key, name, answers }) => ({ key, name, answers })) })),
  }
  // In which answers a search named each brand (every theme, not only those kept).
  const searchedFor = new Map()
  for (const t of rec.themes) for (const b of t.brands) searchedFor.set(b.key, new Set([...(searchedFor.get(b.key) || []), ...b.keys]))

  // Who is named in these answers. Every brand named counts for "a page of a named brand"; only those not set aside can be winners.
  const named = new Map()
  const by = new Map()
  for (const r of missed) {
    orders.get(r.id).forEach((o, i) => {
      if (o.own) return
      named.set(o.key, o)
      if (!o.tracked && aside.has(brandKey(o.name))) return
      const row = by.get(o.key) || { key: o.key, name: o.name, brandId: o.brandId || '', tracked: o.tracked, answers: 0, first: 0 }
      row.answers += 1
      if (i === 0) row.first += 1
      by.set(o.key, row)
    })
  }
  const winners = [...by.values()]
    .sort((a, b) => b.answers - a.answers || b.first - a.first || a.name.localeCompare(b.name))
    .slice(0, ABSENT_MAX.winners)
    .map((x) => {
      const theirs = missed.filter((r) => orders.get(r.id).some((o) => o.key === x.key))
      const pages = countPages(theirs, cited)
      const brand = list(brands).find((b) => b.id === x.brandId)
      const res = nameMatchers(brand && list(brand.name_patterns).length ? brand.name_patterns : [x.name])
      const ownPages = pages.filter((p) => siteOf(x, brands, p.domain))
      const searchedIn = searchedFor.get(x.key) || new Set()
      return {
        ...x,
        route: ownPages.length ? 'own_page' : '',
        pages: ownPages.slice(0, 3).map(slim),
        // Of the answers that name it: in how many its own page was cited, and in how many a search named it.
        ownAnswers: theirs.filter((r) => cited(r).some((p) => siteOf(x, brands, p.domain))).length,
        searched: theirs.filter((r) => searchedIn.has(r.id ?? r)).length,
        otherPages: pages.filter((p) => !siteOf(x, brands, p.domain) && !mine(p)).slice(0, 5).map(slim),
        quotes: describedAs(theirs, res, 3),
      }
    })
  const brandSite = (p) => [...named.values()].some((o) => siteOf(o, brands, p.domain))
  const lists = countPages(missed, (r) => cited(r).filter((p) => !mine(p) && !brandSite(p))).slice(0, ABSENT_MAX.lists).map(slim)
  const withUnused = missed.filter((r) => unused(r).length)
  // In how many answers each page of the company was retrieved (cited or not), one count per address without its query string.
  const seen = new Map()
  for (const r of missed) {
    for (const k of new Set(found(r).filter(mine).map((p) => urlKey(p.url || `https://${p.domain}/`)))) {
      const row = seen.get(k) || { key: k, runs: 0 }
      row.runs += 1
      seen.set(k, row)
    }
  }
  const domain = own ? host(list(own.domains)[0]) : ''
  return {
    n: missed.length,
    states: result?.states || { notRetrieved: 0, retrieved: 0, cited: 0 },
    noSearch: missed.filter((r) => !r.searched).length,
    searchKinds,
    winners,
    lists,
    ownRetrieved: countPages(missed, unused).slice(0, ABSENT_MAX.own).map(slim),
    ownCited: countPages(missed, (r) => cited(r).filter(mine)).slice(0, ABSENT_MAX.own).map(slim),
    chosenInstead: countPages(withUnused, (r) => cited(r).filter((p) => !mine(p))).slice(0, ABSENT_MAX.chosen).map(slim),
    chosenOf: withUnused.length,
    ownSeen: [...seen.values()].sort((a, b) => b.runs - a.runs).slice(0, 100),
    home: domain ? `https://${domain}/` : '',
  }
}

/**
 * The pages read for a persona where the company should have been named, `max` at most: for `retrieved` the
 * company's top page retrieved, not a source, for `cited` its top page cited (kept first, never dropped while another
 * can go); the page behind each winner (its own page, or else a page of others cited in the answers that name it);
 * the top two pages of others used; for `retrieved` the top two pages cited instead. The company's home page is
 * always read, within `max`: the least-cited of the other pages makes room for it.
 */
export function absentPagesToRead(facts, max = 6, outcome = '') {
  if (!facts || max <= 0) return []
  const out = []
  const add = (p, role, brand = '') => { if (p?.url && !out.some((x) => sameUrl(x.url, p.url))) out.push({ url: p.url, domain: p.domain || hostOfUrl(p.url), title: p.title || '', runs: p.runs ?? null, role, brand }) }
  if (outcome === 'retrieved') add(list(facts.ownRetrieved)[0], 'own_retrieved')
  if (outcome === 'cited') add(list(facts.ownCited)[0], 'own_cited')
  const kept = out.length
  for (const w of list(facts.winners)) {
    if (list(w.pages).length) add(w.pages[0], 'rival', w.name)
    else if (list(w.otherPages).length) add(w.otherPages[0], 'third_party', w.name)
  }
  for (const p of list(facts.lists).slice(0, 2)) add(p, 'list')
  if (outcome === 'retrieved') for (const p of list(facts.chosenInstead).slice(0, 2)) add(p, 'chosen')
  const home = str(facts.home)
  const homeIn = home && out.some((p) => sameUrl(p.url, home))
  const room = home && !homeIn ? max - 1 : max
  while (out.length > room) {
    // The least-cited page goes; on a tie, the one added last. The outcome's own page goes only when nothing else is left.
    const pick = (from) => { let at = -1; for (let i = from; i < out.length; i += 1) if (at < 0 || (out[i].runs || 0) <= (out[at].runs || 0)) at = i; return at }
    const at = out.length > kept ? pick(kept) : pick(0)
    out.splice(at, 1)
  }
  if (home && !homeIn) add({ url: home, domain: hostOfUrl(home), title: '' }, 'own_home')
  return out
}

/**
 * How each winner came to be named, once the pages are read: 'own_page' when its own page was cited in the answers
 * that name it; else 'third_party' when a page of others cited in those answers was read and names it in its text
 * (`via`); else 'memory'.
 */
export function absentRoutes(winners, brands, pagesRead) {
  // Any page of others that was read: a page of another brand named (read for that brand) counts too.
  const others = list(pagesRead).filter((p) => ['third_party', 'list', 'chosen', 'rival'].includes(p.role))
  return list(winners).map((w) => {
    const mine = others.filter((p) => list(w.otherPages).some((o) => sameUrl(o.url, p.url)))
    const r = routeOf(w, brands, mine)
    // Every route that applies, with its count: its own page; each page of others that was read and names it; the
    // pages of others cited in its answers that were not read; a search that named it.
    const naming = r.how === 'own_page' ? routeOf({ ...w, pages: [] }, brands, mine) : r
    const checked = new Set(mine.filter((p) => p.ok).map((p) => urlKey(p.url)))
    const unchecked = list(w.otherPages).filter((p) => !checked.has(urlKey(p.url))).slice(0, 3).map(slim)
    const most = (pages) => list(pages).reduce((m, p) => Math.max(m, p.runs || 0), 0)
    // A page's count as cited in the answers that name this winner (a page read for another role carries that role's count).
    const theirs = (pages) => list(pages).map((p) => ({ ...p, runs: list(w.otherPages).find((o) => sameUrl(o.url, p.url))?.runs ?? p.runs }))
    const routes = [
      list(w.pages).length ? { how: 'own_page', answers: w.ownAnswers ?? most(w.pages), pages: w.pages.slice(0, 3) } : null,
      naming.how === 'third_party' ? { how: 'third_party', answers: most(theirs(naming.pages)), pages: theirs(naming.pages) } : null,
      unchecked.length ? { how: 'unchecked', answers: most(unchecked), pages: unchecked } : null,
      w.searched ? { how: 'searched', answers: w.searched } : null,
    ].filter(Boolean)
    if (!routes.some((x) => x.how !== 'searched')) routes.push({ how: 'memory', answers: 0 })
    return { ...w, route: r.how, via: r.how === 'third_party' ? r.pages : [], routes }
  })
}

/**
 * The company's own pages the app knows of: every page of its domain retrieved or cited in any of its captures
 * (`rows`: { search_results, cited }), and the addresses of its sitemap. One entry per address without its query
 * string, with the title when a capture gave one. At most `max`.
 */
export function ownInventory(rows, own, sitemap = [], max = 600) {
  if (!own) return []
  const by = new Map()
  const add = (url, title, from) => {
    const u = str(url).replace(/[?#].*$/, '')
    // Web addresses only: an address is shown as a link, and it came from a capture or a sitemap.
    if (!/^https?:\/\//i.test(u)) return
    const d = hostOfUrl(u)
    if (!d || !ownsDomain(own, d)) return
    const k = urlKey(u)
    const row = by.get(k)
    if (row) {
      if (!row.title && str(title)) row.title = str(title)
      if (!row.from.includes(from)) row.from.push(from)
    } else if (by.size < max) by.set(k, { url: u, title: str(title), from: [from] })
  }
  for (const r of list(rows)) for (const p of [...list(r?.search_results), ...list(r?.cited)]) add(p?.url || (p?.domain ? `https://${p.domain}/` : ''), p?.title, 'runs')
  for (const u of list(sitemap)) add(u, '', 'sitemap')
  return [...by.values()]
}

/** The words of a page for `onSubject`: its path (sections such as "blog" left out) and its title. */
const pageWords = (p) => {
  let path = ''
  try { path = new URL(str(p?.url)).pathname } catch { path = '' }
  const parts = path.split('/').filter(Boolean).map((x) => x.replace(/\.(html?|php|aspx?)$/i, '')).filter((x) => !CONTENT.test(x))
  return tokensOf(`${parts.join(' ')} ${str(p?.title)}`)
}

/**
 * The company's page that looks most on the subject of one search: for a search that asks for options, compares
 * named companies or asks about a topic (a search that names one company is about that company), the page whose address and title share the most
 * of the search's words (`overlap`, the measure `searchThemes` groups by; at least two words in common and at
 * least `min`). No AI. Null when none does.
 */
export function onSubject(theme, inventory, { min = ON_SUBJECT_MIN } = {}) {
  if (!theme || !SUBJECT_KINDS.includes(theme.kind)) return null
  const want = tokensOf(theme.query)
  if (want.size < 2) return null
  let best = null
  for (const p of list(inventory)) {
    const have = pageWords(p)
    let both = 0
    for (const t of want) if (have.has(t)) both += 1
    if (both < 2) continue
    const score = overlap(want, have)
    if (score >= min && (!best || score > best.score)) best = { url: str(p.url), title: str(p.title), score: Math.round(score * 100) / 100 }
  }
  return best
}

/** `onSubject` for each search that asks for options, compares named companies or asks about a topic, with the answers in which that page was retrieved (`ownSeen` of the facts). */
export function onSubjectPages(themes, inventory, ownSeen = [], options = {}) {
  return list(themes).filter((t) => SUBJECT_KINDS.includes(t.kind)).map((t) => {
    const page = onSubject(t, inventory, options)
    const seen = page ? list(ownSeen).find((p) => p.key === urlKey(page.url))?.runs || 0 : 0
    return { id: t.id, query: t.query, kind: t.kind, answers: t.answers, page: page ? { ...page, retrieved: seen } : null }
  })
}

/**
 * What the app reads off the text of the pages it read, for a persona where the company should have been named:
 * for each page of others (a page behind a winner that is not its own, a page used, a page cited instead), which
 * winners it names (`names`) and whether it names the company (`listsUs`); for the company's own page that was
 * cited, the same, with the number of winners and, when the AI said the company is one of the listed options
 * ("entry"), whether the page text bears it out (`confirmed`; null when the AI said something else or nothing).
 */
export function absentChecks(pagesRead, winners, brands, ourCited = null) {
  const own = list(brands).find((b) => b.is_own) || null
  const ownRes = own ? nameMatchers(list(own.name_patterns).length ? own.name_patterns : [own.name]) : []
  const brandOf = (w) => list(brands).find((x) => x.id === w.brandId) || null
  const resOf = (w) => { const b = brandOf(w); return nameMatchers(b && list(b.name_patterns).length ? b.name_patterns : [w.name]) }
  // A brand's own "does not count" phrases ("Republic of Ireland" for Republic) are taken out of the text first.
  const without = (text, b) => list(b?.exclude_patterns).map(str).filter(Boolean).reduce((t, x) => t.replace(new RegExp(x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), ' '), str(text))
  const check = (p) => ({ url: p.url, role: p.role, names: list(winners).filter((w) => resOf(w).some((re) => re.test(without(p.text, brandOf(w))))).map((w) => w.name), listsUs: ownRes.some((re) => re.test(without(p.text, own))) })
  const readable = list(pagesRead).filter((p) => p?.ok && str(p.text))
  const pages = readable.filter((p) => ['third_party', 'list', 'chosen'].includes(p.role)).map(check)
  const page = readable.find((p) => p.role === 'own_cited')
  const c = page ? check(page) : null
  return { pages, cited: c ? { ...c, of: list(winners).length, // The company's own page nearly always names the company, so its name there confirms nothing. Only its
    // absence says something: an "entry" estimate on a page whose text never names the company is not confirmed.
    confirmed: ourCited?.appears === 'entry' && !c.listsUs ? false : null } : null }
}

/** The outcome as the request says it: its key, then what it means, with the split. */
function outcomeText(result, company) {
  const s = result.states || {}
  const of = result.missed
  const split = `page not retrieved ${s.notRetrieved || 0} · retrieved, not a source ${s.retrieved || 0} · cited, not named ${s.cited || 0}`
  const say = {
    not_retrieved: `a page of ${company} was in the search results of too few of these answers to count`,
    retrieved: `a page of ${company} was in the search results of ${(s.retrieved || 0) + (s.cited || 0)} of these answers, and among the sources of too few to count`,
    cited: `a page of ${company} was among the sources of ${s.cited || 0} of these answers, and ${company} was still not named`,
  }
  return `"${result.outcome}": ${say[result.outcome] || ''}. Of the ${of} answers that do not name ${company}: ${split}.`
}

/** The facts that belong to one outcome only, as the request gives them. */
function outcomeFacts(result, facts, company) {
  const rows = (pages, of) => list(pages).map((p) => `- ${p.url} (${p.runs}${of ? ` of ${of}` : ''})`).join('\n')
  if (result.outcome === 'retrieved') {
    return [
      `THE PAGES OF ${company} IN THE SEARCH RESULTS, NOT A SOURCE (in how many of these answers):`,
      rows(facts.ownRetrieved) || '(none)',
      '',
      `THE PAGES CITED INSTEAD, in the ${facts.chosenOf} answers where a page of ${company} was in the search results and not a source (in how many of those answers):`,
      rows(facts.chosenInstead, facts.chosenOf) || '(none)',
    ].join('\n')
  }
  if (result.outcome === 'cited') return [`THE PAGES OF ${company} CITED AS A SOURCE in these answers, while ${company} was not named (in how many of these answers):`, rows(facts.ownCited) || '(none)'].join('\n')
  const s = result.states || {}
  return `In ${s.notRetrieved || 0} of these ${facts.n} answers no page of ${company} was in the search results${facts.noSearch ? ` (in ${facts.noSearch} of them ChatGPT ran no web search)` : ''}.`
}

/** "In 10 of these 12 answers ChatGPT searched for a company by name." Empty when fewer than half of them did. */
export function companySearchLine(facts) {
  const n = facts?.searchKinds?.n || 0
  const x = facts?.searchKinds?.byKind?.company || 0
  return n && x * 2 > n ? `In ${x} of these ${n} answers ChatGPT searched for a company by name.` : ''
}

/**
 * The request for a persona where the company should have been named. `facts`: `absentFacts`, with the winners'
 * routes (`absentRoutes`) and the pages on the subject (`onSubjectPages`); `notOffered`: what the company has said it
 * does not offer (the reasons of its "not ours" answers); `known`: how many of its pages the app knows (`sitemapRead`:
 * its sitemap was among them).
 */
export function buildAbsentPrompt({ result, facts, notOffered = [], known = 0, sitemapRead = false, pagesRead = [], template = DEFAULT_SETTINGS.prompt_absent }) {
  const company = result.own?.name || 'The company'
  const f = facts || {}
  const sk = f.searchKinds || { n: 0, byKind: {}, themes: [] }
  const kindLine = `By kind, in how many of these ${sk.n} answers at least one ran: ${SEARCH_KIND_KEYS.map((k) => `${SEARCH_KINDS[k].label.toLowerCase()} ${sk.byKind?.[k] || 0}`).join(' · ')}.`
  const searches = list(sk.themes).length
    ? [kindLine, ...sk.themes.map((t) => `${t.id} · ${SEARCH_KINDS[t.kind]?.label.toLowerCase() || t.kind} · ${t.query}${list(t.wordings).length > 1 ? ` (+${t.wordings.length - 1} close variants)` : ''} · in ${t.answers} · retrieved ${t.retrieved} · cited ${t.cited}`)].join('\n')
    : '(ChatGPT ran no web search in these answers)'
  const routeLine = (w) => (routeLines(w).join(' ') || 'No page of its own was cited in those answers.')
  const winners = list(f.winners).map((w) => `- ${w.name}: named in ${w.answers} of these ${f.n} answers${w.first ? ` (first in ${w.first})` : ''}. ${routeLine(w)}`).join('\n')
  const ownPages = list(f.onSubject)
  const subject = ownPages.length
    ? [`(the app knows ${known} ${known === 1 ? 'page' : 'pages'} of ${company}, from its Runs${sitemapRead ? ' and its sitemap' : ''})`, ...ownPages.map((x) => `- ${x.id} · ${x.query} · ${x.page ? `${x.page.url}${x.page.title ? ` ("${x.page.title}")` : ''} · in the search results of ${x.page.retrieved} of these answers` : `no page of ${company} looks on this subject`}`)].join('\n')
    : '(no search of these answers asks for options, compares named companies or asks about a topic)'
  return fill(template, {
    company,
    runs: result.runs,
    named: result.own?.x ?? 0,
    missed: f.n ?? result.missed,
    prompt: promptText(result),
    pair: pairLine(result),
    outcome: outcomeText(result, company),
    searches,
    winners: winners || '(no other company is named in these answers)',
    winner_quotes: list(f.winners).map((w) => [`About ${w.name}:`, bullets(w.quotes) || '(no line found)'].join('\n')).join('\n') || '(none)',
    lists: list(f.lists).map((p) => `- ${p.url}${p.title ? ` ("${p.title}")` : ''} · cited in ${p.runs} of these answers`).join('\n') || '(none: every page cited belongs to the company or to a brand named)',
    own_pages: subject,
    outcome_facts: outcomeFacts(result, f, company),
    not_offered: bullets(notOffered) || '(nothing on file)',
    pages: list(pagesRead).map((p, i) => pageBlock(p, i, f.n ?? result.missed)).join('\n\n') || '(no page could be read)',
  })
}

/**
 * The reply for a persona where the company should have been named, kept to what was given:
 * - fit: an unknown verdict is "unsure";
 * - lists: a page whose address was not given is dropped;
 * - our_page (outcome `retrieved` only) and our_cited (outcome `cited` only): only for an address that was given AND
 *   read, else null; an unknown "appears" is null too.
 * At most 3 lists, 4 things a page lacks. Proposes nothing: no action is taken from it. (The reply no longer has a
 * sentence per brand named instead: it only repeated ChatGPT's own lines, which the app shows.)
 * @param {{ outcome: string, lists: Array<{ url: string }>, ownPages: string[], pagesRead: Array<{ url: string, ok: boolean }> }} given
 */
export function parseAbsent(text, { outcome = '', lists = [], ownPages = [], pagesRead = [] } = {}) {
  const p = parseJsonReply(text)
  const f = p.fit && typeof p.fit === 'object' ? p.fit : {}
  const verdict = str(f.verdict).toLowerCase()
  const fit = { verdict: FIT_VERDICTS.includes(verdict) ? verdict : 'unsure', why: short(f.why, 300) }
  const givenUrl = (url, pool) => { const g = list(pool).map((x) => str(x?.url ?? x)).find((x) => sameUrl(x, url)); return g || '' }
  const ls = list(p.lists)
    .map((l) => ({ url: givenUrl(l?.url, lists), what: short(l?.what, 80) }))
    .filter((l) => l.url && l.what)
    .filter((l, i, all) => all.findIndex((o) => o.url === l.url) === i)
    .slice(0, 3)
  const readOk = (url) => list(pagesRead).some((x) => x?.ok && sameUrl(x.url, url))
  const ownUrl = (o) => { const u = o && typeof o === 'object' ? givenUrl(o.url, ownPages) : ''; return u && readOk(u) ? u : '' }
  const opUrl = outcome === 'retrieved' ? ownUrl(p.our_page) : ''
  const ourPage = opUrl ? { url: opUrl, lacks: [...new Set(list(p.our_page.lacks).map((x) => short(x, 200)).filter(Boolean))].slice(0, 4) } : null
  const ocUrl = outcome === 'cited' ? ownUrl(p.our_cited) : ''
  const appears = ocUrl ? str(p.our_cited.appears).toLowerCase() : ''
  const ourCited = ocUrl && APPEARS[appears] ? { url: ocUrl, appears, note: short(p.our_cited.note, 300) } : null
  return { fit, lists: ls, ourPage, ourCited }
}

/* ---------- what ChatGPT searched, across the Scenarios of a company ---------- */

/**
 * The record of searches over the answers of several Scenarios together (`groups`: one per Scenario, each with
 * its code and the answers of its latest finished Run), each theme with the codes of the Scenarios it ran in.
 */
export function companySearches(groups, brands, options = {}) {
  const codeOf = new Map()
  const all = []
  for (const g of list(groups)) for (const r of list(g.runs)) { codeOf.set(r.id ?? r, str(g.code)); all.push(r) }
  const rec = searchRecord(all, brands, { ignored: options.ignored, keys: true })
  return {
    ...rec,
    scenarios: list(groups).map((g) => str(g.code)).filter(Boolean),
    themes: rec.themes.map(({ keys, ...t }) => ({ ...t, brands: t.brands.map(({ keys: _k, ...b }) => b), scenarios: [...new Set(keys.map((k) => codeOf.get(k)).filter(Boolean))].sort() })),
  }
}

/**
 * The two fixed views of a record of searches: `back`, where a page of the company comes back (retrieved in at
 * least one answer), the highest share of answers first; `never`, searches in at least `min` answers where it was
 * never retrieved, the most answers first.
 */
export function searchViews(rec, { min = 3 } = {}) {
  const themes = list(rec?.themes)
  return {
    back: themes.filter((t) => t.retrieved > 0).sort((a, b) => b.retrieved * a.answers - a.retrieved * b.answers || b.answers - a.answers || a.query.localeCompare(b.query)),
    never: themes.filter((t) => t.answers >= min && t.retrieved === 0).sort((a, b) => b.answers - a.answers || a.query.localeCompare(b.query)),
  }
}

/* ---------- the AI's reading ---------- */

const ROLE = {
  rival: (p) => `${p.brand}'s own page`,
  third_party: (p) => `cited in answers that name ${p.brand}`,
  own_unused: () => "the company's own page: FOUND by ChatGPT and NOT used",
  own_for_others: () => "the company's own page: CITED in answers that name other brands and not the company",
  own_works: () => "the company's own page, cited",
  list: () => 'a page of others, cited in these answers',
  chosen: () => "cited instead, in the answers where a page of the company was retrieved, not a source",
  own_retrieved: () => "the company's own page: in the search results of these answers, not among the sources",
  own_cited: () => "the company's own page: cited as a source in these answers, while the company was not named",
  own_home: () => "the company's home page (read so you know what the company offers; it may not have been retrieved)",
}
const pageBlock = (p, i, of) => (p.ok ? `<page ${i + 1} · ${p.url} · ${(ROLE[p.role] || ROLE.own_works)(p)}${p.runs != null ? ` · in ${p.runs} of ${of} answers` : ''}>\n${p.text}\n</page ${i + 1}>` : `<page ${i + 1} · ${p.url} · ${(ROLE[p.role] || ROLE.own_works)(p)}> could not be read </page ${i + 1}>`)
const quoteLines = (quotes) => list(quotes).map((q) => `  "${q}"`).join('\n')
const searchLines = (rows, ids = false) => list(rows).map((s, i) => `${ids ? `q${i + 1} · ${s.runs} · ` : '- '}${s.q}${s.variants > 1 ? ` (+${s.variants - 1} close variants)` : ''}${ids ? '' : ` · in ${s.runs} answers`}`).join('\n') || '(ChatGPT ran no search in those answers)'
/**
 * The same question asked another way, as one line of fact: for a persona, its three writing styles; for a prompt
 * of a pair, its twin.
 */
const pairLine = (r) => {
  if (r.persona) return styleLine(r) ? `BY WORDING (counted by the app): the company was named in ${styleLine(r).replace(/ · /g, ', ')} answers.` : '(the company is not tracked, so nothing is counted by wording)'
  return !r.pair ? '(this prompt was not asked a second way)' : `THE SAME QUESTION ${r.pair.form === 'bare' ? 'WITHOUT the context (the question only)' : 'WITH context (who they are and what happened)'}: the company was named in ${r.pair.x} of ${r.pair.n} answers.`
}
/** What ChatGPT was given: one prompt, or a persona's three wordings of one question. */
const promptText = (r) => (!r.persona ? r.text : [
  'three wordings of one question, typed by the same kind of person. ChatGPT was given one of them each time; below, "the prompt" means the three together.',
  ...list(r.prompts).map((p) => `- ${p.style ? STYLE_BY_KEY[p.style].label : 'Another wording'}: ${p.text}`),
].join('\n'))

/** `known` are the lessons already on file for the company, each with a short id ("w1"). */
export function buildWorksPrompt({ result, person, pagesRead, known = [], template = DEFAULT_SETTINGS.prompt_works }) {
  return fill(template, {
    runs: result.runs,
    named: result.own?.x ?? 0,
    person,
    prompt: promptText(result),
    pair: pairLine(result),
    searches: searchLines(result.searchesNamed),
    quotes: quoteLines(result.ownQuotes) || '  (none found)',
    pages: list(pagesRead).map((p, i) => pageBlock(p, i, result.runs)).join('\n\n') || '(no page of the company was cited)',
    known: list(known).map((l) => `${l.id} · ${l.lesson}`).join('\n') || '(none yet)',
  })
}

/** The funnel as the lines the request gets, and the card shows. Only the steps that happened are listed. */
export function funnelLines(result) {
  const f = result.funnel
  const of = result.missed
  const used = list(result.ownForOthers)[0]
  return [
    f.noSearch ? `ChatGPT did not search the web: ${f.noSearch} of ${of} (no page can win these)` : '',
    f.notFound ? `No page of the company was retrieved: ${f.notFound} of ${of}` : '',
    f.foundNotCited ? `A page of the company was retrieved, not a source: ${f.foundNotCited} of ${of}${result.ownUnused[0] ? ` (most often ${result.ownUnused[0].url})` : ''}` : '',
    f.citedNotNamed ? `A page of the company was cited as a source, and the company still not named: ${f.citedNotNamed} of ${of}${used ? ` (${used.url}): ChatGPT used it to name others` : ''}` : '',
  ].filter(Boolean)
}

/**
 * The request for a prompt where others are clearly named more. `wins` are the company's lessons, each with a
 * short id ("w1"); `openActions` are the actions already on its list, each with a short id ("a1").
 */
export function buildGapPrompt({ result, person, pagesRead, how, wins = [], openActions = [], template = DEFAULT_SETTINGS.prompt_gap }) {
  const howOf = Object.fromEntries(list(how).map((h) => [h.name, h]))
  return fill(template, {
    company: result.own?.name || 'The company',
    runs: result.runs,
    named: result.own?.x ?? 0,
    missed: result.missed,
    person,
    prompt: promptText(result),
    pair: pairLine(result),
    rivals: result.above.map((a) => [`- ${a.name}: named in ${a.runs} of ${result.runs} answers. ${HOW[howOf[a.name]?.how || 'memory']}${list(howOf[a.name]?.pages).length ? `: ${howOf[a.name].pages.map((p) => `${p.url}${p.kind ? ` (${p.kind === 'content' ? 'an article or guide' : p.kind === 'home' ? 'its home page' : 'a product or service page'})` : ''}`).join(', ')}` : ''}.`, quoteLines(a.quotes)].filter(Boolean).join('\n')).join('\n') || '(none)',
    own_voice: [...list(result.ownVoice?.reservations), ...list(result.ownVoice?.descriptions)].map((q) => `  "${q}"`).join('\n') || '  (ChatGPT does not name it anywhere in this Run)',
    funnel: funnelLines(result).map((l) => `- ${l}`).join('\n') || '(the company is named in every answer)',
    searches: searchLines(result.searchesMissed.length ? result.searchesMissed : result.searchesNamed, true),
    pages: list(pagesRead).map((p, i) => pageBlock(p, i, result.runs)).join('\n\n') || '(no page could be read)',
    ruling: RULINGS[result.ruling] || RULINGS.open,
    wins: list(wins).map((w) => `${w.id} · ${w.lesson} · ${w.prompts || 1}`).join('\n') || '(none yet)',
    open_actions: list(openActions).map((a) => `${a.id} · ${ACTION_TYPES[a.type]?.label || a.type} · ${a.title}${a.page ? ` · ${a.page}` : ''}`).join('\n') || '(none)',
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

/** A lesson the AI says is the same as one on file takes that one's wording, so a lesson is counted, not repeated. */
export function parseWorks(text, { anyPageRead = true, known = [] } = {}) {
  const p = parseJsonReply(text)
  const onFile = Object.fromEntries(list(known).map((l) => [l.id.toLowerCase(), l.lesson]))
  const seen = new Set()
  const lessons = anyPageRead
    ? list(p.lessons)
        .map((l) => ({ lesson: onFile[str(l?.same_as).toLowerCase()] || short(l?.lesson, 400), evidence: short(l?.evidence, 600) }))
        .filter((l) => l.lesson && !seen.has(l.lesson.toLowerCase()) && seen.add(l.lesson.toLowerCase()))
        .slice(0, 3)
    : []
  return { fit: anyPageRead ? short(p.fit, 500) : '', lessons }
}

/**
 * The reply for a prompt where others are named more, kept inside its formats. The app checks what it can:
 * - at most one lesson from the wins, and only one that exists and is tied to a search of this prompt;
 * - the kind of action follows the app's ruling (no article where a page was retrieved and not a source, or where
 *   ChatGPT is choosing providers; a commercial page first where it is);
 * - an article needs three lines to cover; an off-site action needs a brand named through someone else's page
 *   or with no page; a page to change must be one of the company's own that the Run showed;
 * - "the same as" an action on the list holds only for the same kind of action and, where there is a page, the same page;
 * - two actions never change the same page.
 */
export function parseGap(text, { result, how = [], wins = [], openActions = [], brandNames = [] }) {
  const p = parseJsonReply(text)
  const res = nameMatchers(list(brandNames))
  const clean = (line) => !res.some((re) => re.test(line))
  const whys = Object.fromEntries(list(p.rivals).map((r) => [str(r?.name).toLowerCase(), short(r?.why, 600)]))
  const rivals = result.above.map((a) => ({ name: a.name, why: whys[a.name.toLowerCase()] || '' }))
  const searches = result.searchesMissed.length ? result.searchesMissed : result.searchesNamed
  const searchOf = Object.fromEntries(searches.map((s, i) => [`q${i + 1}`, s.q]))
  const winOf = Object.fromEntries(list(wins).map((w) => [w.id.toLowerCase(), w]))
  const fromWins = list(p.from_wins)
    .map((w) => ({ win: winOf[str(w?.id).toLowerCase()], search: searchOf[str(w?.search).toLowerCase()] || '', how: short(w?.how, 400) }))
    // A lesson is used only when it answers a search this prompt led to.
    .filter((w) => w.win && w.how && (w.search || !searches.length))
    .slice(0, 1)
    .map((w) => ({ lesson: w.win.lesson, how: w.how, search: w.search, source: w.win.source || '' }))
  const actionOf = Object.fromEntries(list(openActions).map((a) => [a.id.toLowerCase(), a]))
  // A page to change is one of the company's own that this Run showed, or one an action on the list already names.
  const ownPages = new Set([...[...result.ownUnused, ...result.ownForOthers, ...result.ownCited].map((x) => x.url), ...list(openActions).map((a) => a.page)].map(str).filter(Boolean))
  const offSiteOk = list(how).some((h) => h.how !== 'own_page')
  const noArticle = result.ruling === 'commercial_page' || result.ruling === 'site'
  const pages = new Set()
  const proposed = list(p.actions)
    .map((a) => {
      const type = str(a?.type).toLowerCase()
      const article = type === 'article'
      const page = ['core_page', 'faq'].includes(type) && ownPages.has(str(a?.page)) ? str(a.page) : ''
      const same = actionOf[str(a?.same_as).toLowerCase()]
      return {
        type,
        title: short(a?.title, 160),
        what: short(a?.what, 800),
        why: short(a?.why, 500),
        searches: article ? [...new Set(list(a?.searches).map((id) => searchOf[str(id).toLowerCase()]).filter(Boolean))] : [],
        cover: article ? list(a?.cover).map((l) => short(l, 240)).filter((l) => l && clean(l)).slice(0, 6) : [],
        angle: article ? short(a?.angle, 400) : '',
        page,
        // The same piece of work: the same kind of action and, where there is a page, the same page.
        sameAs: same && same.type === type && str(same.page) === page ? same.actionId : '',
      }
    })
    .filter((a) => ACTION_TYPES[a.type] && a.title && a.what)
  // What the AI proposed against the app's ruling is dropped, and counted, so the card can say so.
  const ruledOut = proposed.filter((a) => a.type === 'article' && noArticle).length
  const actions = proposed
    .filter((a) => a.type !== 'off_site' || offSiteOk)
    .filter((a) => a.type !== 'article' || (!noArticle && a.cover.length >= 3 && clean(a.title)))
    // Two actions that are both "the same as" one entry on the list are one action.
    .filter((a, i, all) => !a.sameAs || all.findIndex((x) => x.sameAs === a.sameAs) === i)
    // Two actions never change the same page.
    .filter((a) => !a.page || (!pages.has(a.page) && pages.add(a.page)))
    // Where ChatGPT is choosing providers, the commercial page comes first.
    .sort((a, b) => (result.ruling === 'commercial_page' ? Number(b.type === 'commercial_page') - Number(a.type === 'commercial_page') : 0))
    .slice(0, 2)
  return { rivals, need: list(p.need).map((l) => short(l, 260)).filter((l) => l && clean(l)).slice(0, 5), fromWins, actions, ruledOut }
}

/* ---------- the takeaway ---------- */

/** The clear gaps of a Run, the widest first: where others are named in the most answers more than the company. */
export const gapsOf = (results) => list(results).filter((x) => (x.persona && x.outcome ? SHOULD_HAVE.includes(x.outcome) && x.verdict === 'behind' : kindOfResult(x) === 'gap')).sort((a, b) => b.lead - a.lead || (a.own?.x ?? 0) - (b.own?.x ?? 0))

/** The numbers the takeaway may point to, as the app calculated them. */
export function takeawayFacts(score, results) {
  const own = score?.own
  const r = rollup(results)
  const who = own?.name || 'The company'
  const facts = []
  if (own) {
    facts.push(`The company's name: ${own.name}`)
    facts.push(`Mentioned: ${own.mentioned.pct}% (${own.mentioned.x} of ${own.mentioned.n} answers), margin ±${own.mentioned.margin}`)
    facts.push(`First named: ${own.first.pct}% (${own.first.x} of ${own.first.n})`)
    facts.push(`Recommended: ${own.recommended.pct}% (${own.recommended.x} of ${own.recommended.n})`)
    if (own.mentioned.x > 0) facts.push(`Rank among tracked brands: ${own.rank} of ${score.brands.length}`)
    if (score.leader && !score.leader.own) facts.push(`Leader: ${score.leader.name} at ${score.leader.pct}%, ${score.gap} points ahead`)
  }
  // Results read by persona are called personas: the facts, and so the takeaway, say what the page shows.
  const unit = byPersona(results) ? 'persona' : 'prompt'
  // Personas are counted by outcome (they are never close calls); earlier-format prompts by kind of result, as before.
  if (unit === 'persona') facts.push(`Personas: ${r.prompts} read. ${outcomeRollupLine(r) ? `By outcome: ${outcomeRollupLine(r)}` : `${who} is the brand named most on ${r.first}; others are named more on ${r.behind}; ChatGPT names no companies on ${r.none}`}`)
  else facts.push(`Prompts: ${r.prompts} asked. ${who} is the brand named most on ${r.first}; others are clearly named more on ${r.behind}; ${r.close} are close calls; ChatGPT names no companies on ${r.none}`)
  const gaps = gapsOf(results)
  // A persona where the company is named and another is named in more answers is said as it is: it is not a gap
  // to close from nothing, and it is not nothing either.
  const behind = unit === 'persona' ? list(results).filter((x) => x.outcome === 'behind') : []
  behind.slice(0, 3).forEach((x) => facts.push(`Named, behind: persona "${x.label}": ${who} is named in ${x.own?.x ?? 0} of ${x.runs} answers${x.above?.[0] ? `; named most: ${x.above[0].name} (${x.above[0].runs} of ${x.runs})` : ''}`))
  if (!gaps.length) facts.push(unit === 'persona' ? `There is no persona where ${who} should have been named and is not${behind.length ? '' : ', and none where another company is named in more answers'}` : `There is no clear gap: no ${unit} where others are clearly named more. Nothing here calls for action`)
  gaps.slice(0, 3).forEach((x, i) => facts.push(`${i === 0 ? 'The largest gap' : 'Another gap'}: ${unit} "${x.label}": ${who} is named in ${x.own?.x ?? 0} of ${x.runs} answers${x.above[0] ? `; named most: ${x.above[0].name} (${x.above[0].runs} of ${x.runs})` : ''}`))
  return facts
}

/**
 * The takeaway may only point to numbers the app calculated. It must be exactly three sentences; every
 * percentage and every "N of M" in it must be one the facts state, every other number must appear in the facts,
 * and quantities in words ("half", "twice", "two of three") are refused, because they cannot be checked.
 */
export function takeawayOk(text, facts, names = []) {
  const t = str(text)
  // Brand names are taken out before the wording is checked: "Two Sigma" is a name, not a quantity.
  const plain = list(names).map(str).filter((x) => x.length >= 2).sort((a, b) => b.length - a.length).reduce((acc, name) => acc.split(name).join(' '), t)
  const all = list(facts).join('\n')
  const found = (re, src) => [...src.matchAll(re)].map((m) => m[0].replace(/\s+/g, ' '))
  const PCT = /\d+(?:\.\d+)?%/g
  const PAIR = /\d+ of \d+/g
  const sentences = t.split(/(?<=[.!?])\s+/).filter(Boolean)
  if (sentences.length !== 3) return false
  // The company is called by its name, and nobody "dominates": the facts are counts.
  if (/The company's name: /.test(all) && /\bthe company\b/i.test(t)) return false
  if (/\bdominat/i.test(t)) return false
  if (/\b(half|halves|twice|thrice|double[ds]?|triple[ds]?|quarter|third|thirds|majority|minority|most of|percent)\b/i.test(plain)) return false
  if (/\b(two|three|four|five|six|seven|eight|nine|ten|both|several|dozen)\b/i.test(plain) || /\bone\s+(of|in|out|time|point)\b/i.test(plain)) return false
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
  const gaps = gapsOf(results)
  const a = own ? `${own.name} is named in ${own.mentioned.pct}% of the answers (${own.mentioned.x} of ${own.mentioned.n}).` : 'No own brand is tracked, so there is no score.'
  const b = score.leader && !score.leader.own ? `${score.leader.name} leads at ${score.leader.pct}%.` : own && own.mentioned.x ? 'No tracked brand is named more often.' : ''
  const g = gaps[0]
  const unit = byPersona(results) ? 'persona' : 'prompt'
  const b1 = unit === 'persona' && !g ? list(results).find((x) => x.outcome === 'behind') : null
  if (b1) return [a, b, `In the persona "${b1.label}" ${b1.above?.[0]?.name || 'another company'} is named in more answers: ${b1.above?.[0]?.runs ?? 0} of ${b1.runs}, against ${b1.own?.x ?? 0}.`].filter(Boolean).join(' ')
  const c = g ? `The ${unit} to work on first is "${g.label}": ${own ? own.name : 'the company'} is named in ${g.own?.x ?? 0} of ${g.runs} answers${g.above[0] ? `, ${g.above[0].name} in ${g.above[0].runs} of ${g.runs}` : ''}.` : unit === 'persona' ? 'There is no persona where another company is named in more answers.' : `There is no ${unit} where others are clearly named more.`
  return [a, b, c].filter(Boolean).join(' ')
}
