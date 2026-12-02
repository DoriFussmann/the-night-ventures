// Fan-Out Engine: the actions of a Scenario, from the findings of its readings (stage 3 of the outcomes model).
//
// One principle: an action comes from what the data shows happened, is aimed at a search theme or a page, and may
// only state about the company what its own pages (as read) state. The app decides WHICH actions there are, of what
// type and aimed at what, by the fixed rules below (A to G); the AI only words them, and may say one should not be
// done. One list per company: the same action reached from several personas or Scenarios is one entry (its `key`).
//
// Everything here is pure; the handler reads the rows, the pages and the AI.

import { DEFAULT_SETTINGS, fill, parseJsonReply } from './core.js'
import { brandKey, namedOrder } from './score.js'
import { APPEARS, NAMED_MIN, NAMING_KINDS, OUTCOMES, SHOULD_HAVE, dropLine, isArticle, leadSearchRecord, onSubject, ownsDomain, readingCurrent, readingKind, searchRecord, searchTokens, siteOf, tokenOverlap, urlKey, whyWeWin } from './results.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const host = (d) => str(d).toLowerCase().replace(/^www\./, '')
const hostOfUrl = (u) => { try { return host(new URL(str(u)).hostname) } catch { return '' } }
const uniq = (xs) => [...new Set(list(xs).map(str).filter(Boolean))]

/** The seven kinds of action: the label, and who does it. In the order of work. */
export const ACTION_KINDS = {
  upgrade_article: { label: 'Upgrade an existing article', who: 'By hand, for now' },
  change_core_page: { label: 'Change a core page', who: 'By hand' },
  off_site: { label: 'Off-site: get listed or get proof on another site', who: 'By hand' },
  new_article: { label: 'Write a new article', who: 'AEO Generation, in one click (coming next)' },
  add_core_page: { label: 'Add a core page', who: 'By hand' },
  decision: { label: 'Decision for you', who: 'You' },
  monitor: { label: 'Keep watching', who: 'The engine' },
}
export const ACTION_KIND_KEYS = Object.keys(ACTION_KINDS)
/** An action written the new way has a key; the rows of the earlier gap reading have none. */
export const isNewAction = (a) => Boolean(str(a?.key)) && Boolean(ACTION_KINDS[a?.type])

/**
 * The rules that make actions, in the order of work: the company's cited pages first, then "named, behind", then
 * its pages that were retrieved, then what others have (lists, names searched, searches with no page of its own),
 * then the searches for one company by name, then what works.
 */
export const RULES = {
  C: 'A page of the company was cited and the company not named on it',
  B: 'Named, behind: what ChatGPT says about the leader and about the company',
  D: 'A page of the company was retrieved, not a source',
  E1: 'A page of others that names the brands named instead and not the company',
  E2: 'A search for one company by name',
  E3: 'A search with no page of the company on its subject',
  E4: 'A search with a page of the company on its subject that was not retrieved',
  G: 'ChatGPT searches for a company by name',
  A: 'What works',
}
export const RULE_ORDER = Object.keys(RULES)
/** Shown under every action the AI worded (the page and the report). */
export const OTHERS_FACTS_NOTE = 'Figures about other companies are the AI\'s reading of the pages listed; check them before publishing.'
/** At most this many actions come out of one Scenario. */
export const MAX_PER_SCENARIO = 10
/** Rule E1: a page of others counts from this many answers that cite it, and at most this many per Scenario. */
export const E1_MIN = 3
export const E1_MAX = 3
/** Rule E2: a search naming one company counts from this many answers. */
export const E2_MIN = 3
/** Rule E3: at most this many new articles from searches about a topic, per Scenario. */
export const E3_TOPIC_MAX = 2
/** The most points kept per kind of action. */
export const POINTS_MAX = { new_article: 6, upgrade_article: 5, change_core_page: 5, add_core_page: 6, off_site: 3, decision: 3, monitor: 0 }

/** A quote about proof by others: the remedy is proof on other sites, not another claim on the company's own. */
const PROOF = /\b(independent\w*|verif\w*|references?|track record|reviews?|testimonials?|case stud\w*|proof|proven|third[- ]party)\b/i
/** A page of the company that holds proof by others. */
const PROOF_PAGE = /(case[-_\s]?stud|testimonial|review|customer|success[-_\s]?stor|client)/i
/** Advice that names nothing concrete. */
const GENERIC = /\b(add more (detail|content|information)|improve (the )?seo|build (more )?authority|optimi[sz]e (the )?(page|content)|make it (better|clearer)|more engaging)\b/i
/**
 * ChatGPT's reasons cannot be seen: an action never says what ChatGPT chose, picked, selected, preferred, favoured,
 * read or ignored, or that it did something because a page lists or says something.
 */
const MOTIVE = [
  /\bChatGPT\b(?:\s+\w+){0,3}?\s+(chose|chooses|choose|picked|picks|selected|selects|prefer\w*|favou?r\w*|consider\w*|read|reads|ignor\w*|passed over|passes over|skipp\w*|trust\w*)\b/i,
  /\bChatGPT\b[^.!?]*\bbecause\b/i,
]
const motive = (t) => MOTIVE.some((re) => re.test(str(t)))
/** Words that join a count to a cause ("…not named, because the page…"). */
const JOINER = /(?:,|;)?\s+(?:because|which is why|meaning)\s+|(?:,|;)\s+(?:so|since)\s+/i
const COUNT = /\b\d+ of (?:the )?\d+\b|\ball \d+\b/i
/**
 * A "why" that joins a count to a cause is said as two facts side by side: split at the joiner into two sentences
 * when a count is on one side and both halves are complete (three words or more); otherwise left as it is.
 */
export function splitCause(why) {
  const t = str(why)
  const m = JOINER.exec(t)
  if (!m) return t
  const a = t.slice(0, m.index).trim().replace(/[,;]+$/, '')
  const b = t.slice(m.index + m[0].length).trim()
  if (!(COUNT.test(a) || COUNT.test(b))) return t
  if (a.split(/\s+/).length < 3 || b.split(/\s+/).length < 3) return t
  const end = (x) => (/[.!?]$/.test(x) ? x : `${x}.`)
  return `${end(a)} ${end(`${b[0].toUpperCase()}${b.slice(1)}`)}`
}

/* ---------- keys ---------- */

const tokenKey = (text) => [...searchTokens(text)].sort().join(' ')
/** The key of an action on a page (or an off-site action on another site's page): its type and the address without query, in lower case (`/Articles/X` and `/articles/x` are one page). */
export const pageKey = (type, url) => `${type}:${urlKey(url).toLowerCase()}`
/** The key of an action aimed at a search theme: its type and the words of the search, sorted. */
export const themeKey = (type, query) => `${type}:theme:${tokenKey(query)}`
/** The key of "{W} alternatives": the brand key of W. */
export const altKey = (name) => `new_article:alt:${brandKey(name)}`
export const MONITOR_KEY = 'monitor:keep-what-works'
export const PROOF_KEY = 'off_site:proof'
export const searchedKey = (name) => `decision:searched-by-name:${brandKey(name)}`
/** The one decision of a Scenario about companies ChatGPT searched by name that are not on the tracked list. */
export const untrackedKey = (situationId, names = []) => `decision:untracked-names:${str(situationId)}:${list(names).map((x) => brandKey(x)).sort().join('+')}`
const pointKey = (kind, text, by = '') => `decision:${kind}:${by ? `${brandKey(by)}:` : ''}${tokenKey(text)}`

/**
 * Two keys are the same action: equal, or two keys of a search theme of the same type whose words overlap as much as
 * two wordings of one search do (ChatGPT words the same search a little differently for every persona).
 */
export function sameKey(a, b) {
  const x = str(a)
  const y = str(b)
  if (!x || !y) return false
  if (x === y) return true
  const [px, tx] = x.split(':theme:')
  const [py, ty] = y.split(':theme:')
  if (tx == null || ty == null || px !== py) return false
  const sx = new Set(tx.split(' ').filter(Boolean))
  const sy = new Set(ty.split(' ').filter(Boolean))
  return sx.size > 0 && sy.size > 0 && tokenOverlap(sx, sy) >= 0.45
}

/** An action on a page of the company: an upgrade when the page is an article, a change of a core page otherwise. */
export const pageAction = (url) => (isArticle(url) ? 'upgrade_article' : 'change_core_page')

/** Words as compared for a brand on a page: lower case, letters and digits only, one space between. */
const wordsOf = (t) => ` ${str(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `
const ALT_WORD = /^(alternatives?|vs|versus|compare|compared|comparison|comparisons)$/
/**
 * True when a page of the company compares itself with a brand: the brand (one of its names) is a whole word in the
 * page's path or title, with "alternative(s)", "vs", "versus" or "compare/comparison" right before or after it
 * ("/openvc-alternatives", "Alternatives to OpenVC", "Rupert vs OpenVC"). "/invisible-tools" is not about Visible.
 */
export function comparesWith(page, names) {
  let path = ''
  try { path = new URL(str(page?.url)).pathname } catch { path = '' }
  return [path, str(page?.title)].some((field) => {
    const w = wordsOf(field).trim().split(' ').filter(Boolean)
    return uniq(names).some((name) => {
      const n = wordsOf(name).trim().split(' ').filter(Boolean)
      if (!n.length || n.join('').length < 3) return false
      for (let i = 0; i + n.length <= w.length; i += 1) {
        if (n.every((x, j) => w[i + j] === x)) {
          const before = w[i - 1] === 'to' ? w[i - 2] : w[i - 1]
          if (ALT_WORD.test(before || '') || ALT_WORD.test(w[i + n.length] || '')) return true
        }
      }
      return false
    })
  })
}
/** A search theme for rule E2 about brand `key`: it names that one company and no other, whether it asks for options or not ("OpenVC pricing", "FounderSuite platform features pricing"). */
export const searchesFor = (t, key) => NAMING_KINDS.includes(t?.kind) && list(t?.brands).length === 1 && t.brands[0].key === key

/* ---------- the facts of one persona ---------- */

const answersOf = (r, runs) => {
  const ids = new Set(list(r?.prompts).length ? r.prompts.map((p) => p.id) : [r?.promptId])
  return list(runs).filter((x) => x.status === 'ok' && ids.has(x.prompt_id))
}
const pagesOf = (rows) => list(rows).filter((c) => c && (c.url || c.domain)).map((c) => ({ url: str(c.url), domain: host(c.domain) || hostOfUrl(c.url), title: str(c.title) }))
const found = (r) => pagesOf([...list(r.search_results), ...list(r.cited)])
const citedOf = (r) => pagesOf(r.cited)
const hasUrl = (pages, url) => pages.some((p) => p.url && urlKey(p.url) === urlKey(url))
const quoteList = (qs, max = 3) => uniq(qs).slice(0, max)
const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** The evidence of one persona, as it is kept on an action: where it came from, with the app's counts in words. */
function evidenceOf(ctx, r, row, line, quotes = []) {
  return {
    result_id: str(row?.id),
    situation_id: ctx.situation.id,
    scenario_run_id: ctx.runId,
    prompt_id: r.promptId,
    code: str(ctx.situation.code),
    scenario: str(ctx.situation.title),
    persona: r.persona,
    prompt: r.label,
    outcome: r.outcome,
    named: `${r.own?.x ?? 0} of ${r.runs}`,
    line,
    quotes: quoteList(quotes, 3),
    at: ctx.at,
  }
}

const cand = (c) => ({ allowDecision: false, searches: [], notes: [], spec: {}, answers: 0, ...c, rules: [c.rule], ruleTexts: [c.ruleText] })

/** The searches (wordings, word for word) of the themes that ran in answers where `pick` holds, the most answers first. */
function themesWhere(rec, byId, pick, max = 3) {
  return list(rec?.themes).filter((t) => t.keys.some((k) => pick(byId.get(k)))).slice(0, max)
}

/**
 * The actions one Scenario's findings lead to, before they are worded, by fixed rules (no AI). Each is aimed at a
 * page or a search theme and carries its evidence; nothing in it is the AI's except what the readings said, which is
 * marked so in its lines.
 * @param {object} o
 * @param {{ id: string, code: string, title: string }} o.situation
 * @param {string} o.runId the latest Run
 * @param {Array<object>} o.results its persona results, with their outcomes (`promptResults`)
 * @param {Array<object>} o.readings the saved readings (`fo_prompt_results` rows) of that Run
 * @param {Array<object>} o.runs its captures
 * @param {Array<object>} o.brands tracked brands (one `is_own`)
 * @param {Array<{ url: string, title: string }>} o.inventory the company's own pages the app knows of (`ownInventory`)
 * @param {string[]} [o.ignored]
 * @param {string} [o.at]
 * @returns {Array<object>} the actions, in the order the rules make them (`prepareCandidates` merges, orders and caps them)
 */
export function scenarioCandidates({ situation, runId = '', results = [], readings = [], runs = [], brands = [], inventory = [], ignored = [], at = '' }) {
  const own = list(brands).find((b) => b.is_own) || null
  if (!own) return []
  const company = str(own.name) || 'The company'
  const ctx = { situation, runId, at }
  const mine = (p) => ownsDomain(own, p.domain || hostOfUrl(p.url))
  const domain = host(list(own.domains)[0])
  const home = domain ? `https://${domain}/` : ''
  const titleOf = (url) => list(inventory).find((p) => urlKey(p.url) === urlKey(url))?.title || ''
  const personas = list(results).filter((r) => r.persona && r.outcome && r.own)
  const rowOf = (r) => list(readings).find((x) => x.prompt_id === r.promptId && readingCurrent(x, r)) || null
  const out = []
  const g = { n: 0, company: 0, brands: new Map(), evidence: [] }
  const untracked = new Map()
  const isTracked = (key) => list(brands).some((x) => !x.is_own && `b:${x.id}` === key)

  for (const r of personas) {
    const row = rowOf(r)
    if (!row || !readingKind(r)) continue
    const a = row.analysis || {}
    const all = answersOf(r, runs)
    const byId = new Map(all.map((x) => [x.id, x]))
    const cites = (url) => all.filter((x) => hasUrl(citedOf(x), url)).length

    /* B: named, behind */
    if (r.outcome === 'behind' && a.kind === 'behind') {
      const top = list(r.reach?.cited?.pages).find((p) => p.url) || null
      const target = top ? { url: top.url, title: top.title || titleOf(top.url) } : { url: home, title: titleOf(home) }
      const targetLine = top ? `the page of ${company} cited most in this persona's answers (in ${top.runs} of ${r.runs})` : `the home page of ${company} (no page of ${company} was cited in this persona's answers)`
      const drop = a.drop ? list(a.drops).find((d) => d.id === a.drop.search) || null : null
      const searches = drop ? uniq([drop.query, ...list(drop.wordings)]) : []
      const dropText = drop ? `Where ${company} drops most here: the search "${drop.query}": ${company} ${dropLine(drop)}.` : ''
      const leaderOf = (name) => list(a.leaders).find((l) => l.name === name) || list(r.above).find((x) => x.name === name) || null
      const type = target.url ? pageAction(target.url) : 'change_core_page'
      for (const m of list(a.missing).filter((x) => x.onOurPage === 'no' || x.onOurPage === 'unclear')) {
        const l = leaderOf(m.leader)
        const line = `${company} named in ${r.own.x} of ${r.runs} answers; ${m.leader} in ${l?.runs ?? '?'} of ${r.runs}.${dropText ? ` ${dropText}` : ''}`
        out.push(cand({
          rule: 'B', type, key: pageKey(type, target.url), prekey: `${pageKey(type, target.url)}#${brandKey(m.leader)}:${tokenKey(m.point)}`,
          decisionKey: pointKey('credit', m.point, m.leader),
          allowDecision: true,
          ruleText: `ChatGPT says this about ${m.leader} and not about ${company} (in the reading's words): "${m.point.replace(/\.$/, '')}". The reading found that ${targetLine} ${m.onOurPage === 'no' ? 'does not say it about ' + company : 'could not be checked for it'}. Add it to that page, but only if the pages of ${company} below show that ${company} offers it.`,
          decisionHint: `If the pages of ${company} below do not show that ${company} offers it, make this a decision: ChatGPT credits ${m.leader} with it ("${m.quote}"), and the pages of ${company} do not say ${company} offers it. Give 2 or 3 options.`,
          target, answers: r.runs, searches,
          evidence: [evidenceOf(ctx, r, row, line, [m.quote])],
          spec: { point: m.point, leader: m.leader, on_our_page: m.onOurPage },
        }))
      }
      const doubts = list(a.aboutUs).filter((y) => y.kind === 'reservation')
      const proofs = doubts.filter((x) => PROOF.test(x.quote))
      const line = `${company} named in ${r.own.x} of ${r.runs} answers; ${list(r.above)[0] ? `${r.above[0].name} in ${r.above[0].runs} of ${r.runs}` : 'another company in more'}.${dropText ? ` ${dropText}` : ''}`
      const said = proofs.map((x) => `"${x.quote}"`).join('; ')
      if (proofs.length) {
        out.push(cand({
          rule: 'B', type: 'off_site', key: PROOF_KEY, target: { url: '', title: 'Sites other than your own' }, answers: r.runs, searches,
          ruleText: `ChatGPT states ${proofs.length === 1 ? 'a reservation' : 'reservations'} about ${company} that ${proofs.length === 1 ? 'is' : 'are'} about proof by others (${said}). Get proof of ${company}'s work on sites other than its own: reviews, references, independent write-ups or listings that state results.`,
          evidence: [evidenceOf(ctx, r, row, line, proofs.map((x) => x.quote))],
          spec: { reservations: proofs.map((x) => x.point) },
        }))
        const pathOf = (u) => { try { return new URL(u).pathname } catch { return '' } }
        const proof = list(inventory).find((p) => PROOF_PAGE.test(`${pathOf(p.url)} ${p.title}`) && urlKey(p.url) !== urlKey(target.url))
        const proofCited = proof ? cites(proof.url) : 0
        if (proof && proofCited < NAMED_MIN(r.runs) && target.url) {
          out.push(cand({
            rule: 'B', type, key: pageKey(type, target.url), target, answers: r.runs, searches,
            ruleText: `ChatGPT states ${proofs.length === 1 ? 'a reservation' : 'reservations'} about ${company} that ${proofs.length === 1 ? 'is' : 'are'} about proof (${said}). ${company} has a page of proof (${proof.url}) that was cited in only ${proofCited} of the ${r.runs} answers. Bring that proof onto ${targetLine}.`,
            evidence: [evidenceOf(ctx, r, row, line, proofs.map((x) => x.quote))],
            notes: [`The page of proof: ${proof.url}${proof.title ? ` ("${proof.title}")` : ''}, cited in ${proofCited} of ${r.runs} answers.`],
            spec: { proof_page: proof.url, reservations: proofs.map((x) => x.point) },
          }))
        }
      }
      // A reservation that is a limit of the offer ("fixed monthly, not a single fixed price"): a decision for the company.
      for (const x of doubts.filter((y) => !PROOF.test(y.quote))) {
        out.push(cand({
          rule: 'B', type: 'decision', key: pointKey('limit', x.point), target: { url: '', title: '' }, answers: r.runs, searches,
          ruleText: `ChatGPT states a limit of what ${company} offers ("${x.quote}"). Whether to change the offer, to state plainly on the pages of ${company} what it does instead, or to leave it is a decision for ${company}.`,
          evidence: [evidenceOf(ctx, r, row, line, [x.quote])],
          spec: { reservation: x.point },
        }))
      }
      continue
    }

    if (!SHOULD_HAVE.includes(r.outcome) || a.kind !== 'absent') continue
    const facts = r.absent || a.facts || {}
    const stored = a.facts || {}
    const missed = all.filter((x) => !namedOrder(x, brands).some((o) => o.own))
    const n = missed.length
    if (!n) continue
    const missedById = new Map(missed.map((x) => [x.id, x]))
    const rec = searchRecord(missed, brands, { ignored, keys: true })
    const winners = list(stored.winners).length ? stored.winners : list(facts.winners)
    const named = `${company} named in ${r.own.x} of ${r.runs} answers`
    const retrievedIn = (url, keys) => keys.filter((k) => missedById.get(k) && hasUrl(found(missedById.get(k)), url)).length
    const citedIn = (url) => missed.filter((x) => hasUrl(citedOf(x), url)).length
    // The sites of brands named in these answers (and of every tracked brand): a page there is not "a page of others".
    const namedHere = [...new Map(missed.flatMap((x) => namedOrder(x, brands)).filter((o) => !o.own).map((o) => [o.key, o])).values()]
    // Names that mark a search as being about another company: the tracked ones, and names tagged in these answers that
    // cannot be an ordinary word (two words or more, an inner capital, a digit). Names the user set aside never count.
    const distinct = (x) => /\s/.test(x.trim()) || /[a-z][A-Z]/.test(x) || /\d/.test(x)
    const norm = (x) => str(x).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const trackedNames = uniq(list(brands).filter((b) => !b.is_own).flatMap((b) => [b.name, ...list(b.name_patterns)]).map(norm).filter((x) => x.length >= 3))
    // A name of two words or more, or with an inner capital or a digit ("Y Combinator", "OpenVC"), is a company whether
    // tracked, tagged or set aside, in any case. A plain one-word name tagged in these answers ("Republic") counts only
    // as it is written, capital and all, so "seed round" never names a company; one the user set aside never counts.
    const setAside = new Set(list(ignored).map((x) => str(x?.name || x).trim().toLowerCase()))
    const plainNames = uniq([...namedHere.map((o) => o.name), ...list(winners).map((w) => w.name)].map((x) => str(x).trim()).filter((x) => x.length >= 3 && /^[A-Z][A-Za-z]+$/.test(x) && !distinct(x) && !setAside.has(x.toLowerCase()) && !trackedNames.includes(norm(x)) && norm(x) !== norm(company)))
    const otherNames = uniq([...trackedNames, ...[...namedHere.map((o) => o.name), ...list(winners).map((w) => w.name), ...list(ignored).map((x) => x?.name || x)].filter((x) => distinct(str(x))).map(norm).filter((x) => x.length >= 3)])
    /** The companies a search names, the longest names first, a name inside a longer one counted once. */
    const namesIn = (query) => {
      let q = ` ${norm(query)} `
      const hit = []
      for (const x of [...otherNames].sort((a, b) => b.length - a.length)) if (q.includes(` ${x} `)) { hit.push(x); q = q.split(` ${x} `).join('  ') }
      const words = str(query).split(/[^A-Za-z0-9]+/)
      for (const x of plainNames) if (words.includes(x) && !hit.includes(norm(x)) && q.includes(` ${norm(x)} `)) hit.push(norm(x))
      return hit
    }
    const aboutNamed = (query) => namesIn(query).length > 0
    const brandSite = (url) => {
      const d = hostOfUrl(url)
      return list(brands).some((b) => !b.is_own && list(b.domains).length && ownsDomain(b, d)) || namedHere.some((o) => siteOf(o, brands, d))
    }

    /* C: a page of the company cited, the company not named */
    const oc = a.ourCited
    const notEntry = oc && (['author_only', 'mentioned', 'not_named'].includes(oc.appears) || (oc.appears === 'entry' && a.checks?.cited?.confirmed === false))
    if (oc?.url && notEntry) {
      const k = citedIn(oc.url)
      const c = a.checks?.cited
      const names = list(c?.names)
      out.push(cand({
        rule: 'C', type: pageAction(oc.url), key: pageKey(pageAction(oc.url), oc.url), target: { url: oc.url, title: titleOf(oc.url) }, answers: k,
        searches: themesWhere(rec, missedById, (x) => x && hasUrl(citedOf(x), oc.url)).flatMap((t) => t.wordings.slice(0, 1)),
        ruleText: `This page of ${company} was among the sources of ${k} of the ${n} answers that do not name ${company}, and ${company} was not named. The reading says ${company} appears on it as: ${(APPEARS[oc.appears] || oc.appears).toLowerCase()}${oc.appears === 'entry' ? ', which the page text does not bear out' : ''}. Make ${company} one of the options the page lists, in the same form as the others.`,
        notes: [c ? `The app read the page text: it names ${names.length} of the ${c.of} brands named instead${names.length ? ` (${names.join(', ')})` : ''}, and it ${c.listsUs ? 'names' : 'does not name'} ${company}.` : '', oc.note ? `The reading (AI estimate): ${oc.note}` : ''].filter(Boolean),
        evidence: [evidenceOf(ctx, r, row, `${named}; this page cited in ${k} of the ${n} answers that do not name ${company}${c ? `; it names ${names.length} of the ${c.of} brands named instead` : ''}.`)],
        spec: { appears: oc.appears, names },
      }))
    }

    /* D: a page of the company retrieved, not a source */
    const op = a.ourPage
    if (op?.url && list(op.lacks).length) {
      const keys = missed.map((x) => x.id)
      const k = retrievedIn(op.url, keys)
      const instead = list(facts.chosenInstead).length ? facts.chosenInstead : list(stored.chosenInstead)
      out.push(cand({
        rule: 'D', type: pageAction(op.url), key: pageKey(pageAction(op.url), op.url), target: { url: op.url, title: titleOf(op.url) }, answers: k,
        searches: themesWhere(rec, missedById, (x) => x && hasUrl(found(x), op.url) && !hasUrl(citedOf(x), op.url)).flatMap((t) => t.wordings.slice(0, 1)),
        ruleText: `This page of ${company} was in the search results of ${k} of the ${n} answers that do not name ${company}, and not among their sources. Add to it what the pages cited instead have on this subject and it does not (below), where ${company} can state it.`,
        notes: [
          `What the pages cited instead have that this page does not (the reading, AI estimate): ${op.lacks.map((l) => `"${l}"`).join('; ')}.`,
          instead.length ? `The pages cited instead, in the ${facts.chosenOf ?? stored.chosenOf ?? '?'} answers where this page was retrieved and not a source: ${instead.slice(0, 4).map((p) => `${p.url || p.domain} (${p.runs})`).join(', ')}.` : '',
        ].filter(Boolean),
        evidence: [evidenceOf(ctx, r, row, `${named}; this page retrieved, not a source, in ${k} of the ${n} answers that do not name ${company}.`)],
        spec: { lacks: list(op.lacks), winning_pages: instead.slice(0, 5).map((p) => ({ url: p.url || p.domain, runs: p.runs })) },
      }))
    }

    /* E1: a page of others, cited in 3 or more answers, that names one of the 3 brands named most instead and not the company */
    const top3 = new Set([...winners].sort((x, y) => (y.answers || 0) - (x.answers || 0)).slice(0, 3).map((w) => w.name))
    for (const c of list(a.checks?.pages)) {
      if (!c.url || mine({ url: c.url }) || brandSite(c.url) || !list(c.names).some((x) => top3.has(x)) || c.listsUs) continue
      const k = citedIn(c.url)
      if (k < E1_MIN) continue
      const title = list(stored.lists).find((p) => urlKey(p.url) === urlKey(c.url))?.title || list(facts.lists).find((p) => urlKey(p.url) === urlKey(c.url))?.title || ''
      out.push(cand({
        rule: 'E1', type: 'off_site', key: pageKey('off_site', c.url), target: { url: c.url, title }, answers: k,
        searches: themesWhere(rec, missedById, (x) => x && hasUrl(citedOf(x), c.url)).flatMap((t) => t.wordings.slice(0, 1)),
        ruleText: `This page of others was cited in ${k} of the ${n} answers that do not name ${company}. The app read its text: it names ${c.names.join(', ')} and does not name ${company}. Ask to have ${company} listed on it.`,
        evidence: [evidenceOf(ctx, r, row, `${named}; this page cited in ${k} of the ${n} answers that do not name ${company}; it names ${c.names.join(', ')}, not ${company}.`)],
        spec: { names: list(c.names) },
      }))
    }

    /* E2: a search that names one company (and no other), asking for options or not */
    const single = rec.themes.filter((t) => NAMING_KINDS.includes(t.kind) && list(t.brands).length === 1)
    const byBrand = new Map()
    for (const t of single) {
      const b = t.brands[0]
      const row2 = byBrand.get(b.key) || { key: b.key, name: b.name, keys: new Set(), wordings: [], kinds: new Set() }
      for (const k of b.keys) row2.keys.add(k)
      row2.wordings.push(...t.wordings)
      row2.kinds.add(t.kind)
      byBrand.set(b.key, row2)
    }
    for (const b of byBrand.values()) {
      const keys = [...b.keys]
      if (keys.length < E2_MIN) continue
      const w = winners.find((x) => x.key === b.key) || null
      const name = w?.name || b.name
      const tracked = list(brands).find((x) => `b:${x.id}` === b.key || (w?.brandId && x.id === w.brandId))
      const wordings = uniq(b.wordings)
      // A comparison page is proposed only against a company on the tracked list. Any other name ChatGPT searched
      // alone (a cap-table tool, a school, a programme) goes to one decision of the Scenario: competitor or not.
      if (!tracked || tracked.is_own) {
        const u = untracked.get(b.key) || { name, answers: 0, of: 0, personas: [], evidence: [] }
        u.answers += keys.length
        u.of += n
        u.personas.push(`${row.label || r.label}: ${keys.length} of ${n}`)
        u.evidence.push({ r, row, line: `${named}; in ${keys.length} of the ${n} answers that do not name ${company}, ChatGPT searched for ${name} by name.` })
        untracked.set(b.key, u)
        continue
      }
      const alt = list(inventory).find((p) => comparesWith(p, [name, b.name, ...list(tracked?.name_patterns)]))
      const how = b.kinds.has('compare') ? `ran a search that names ${name} and no other company` : `searched for ${name} by name`
      const line = `${named}; in ${keys.length} of the ${n} answers that do not name ${company}, ChatGPT ${how}${w ? `; ${name} is named in ${w.answers} of the ${n}` : ''}.`
      if (alt) {
        const k = retrievedIn(alt.url, keys)
        if (k * 3 >= keys.length) continue
        out.push(cand({
          rule: 'E2', type: pageAction(alt.url), key: pageKey(pageAction(alt.url), alt.url), target: { url: alt.url, title: alt.title || titleOf(alt.url) }, answers: keys.length, searches: wordings.slice(0, 6),
          ruleText: `In ${keys.length} of the ${n} answers that do not name ${company}, ChatGPT ${how}. ${company} already has a page that compares itself with ${name} (this one), and it was in the search results of only ${k} of those ${keys.length} answers. Change it so it answers those searches, in their own words.`,
          evidence: [evidenceOf(ctx, r, row, `${line} This page was retrieved in ${k} of those ${keys.length}.`, w?.quotes || [])],
          spec: { brand: name },
        }))
      } else {
        out.push(cand({
          rule: 'E2', type: 'new_article', key: altKey(name), target: { url: '', title: `${name} alternatives` }, answers: keys.length, searches: wordings.slice(0, 6),
          ruleText: `In ${keys.length} of the ${n} answers that do not name ${company}, ChatGPT ${how}, and ${company} has no page that compares itself with ${name}. Write an article on alternatives to ${name} that lists ${company} among them, stating only what the pages of ${company} state.`,
          evidence: [evidenceOf(ctx, r, row, line, w?.quotes || [])],
          spec: { brand: name },
        }))
      }
    }

    /* E3 / E4: searches that ask for options, compare named companies or ask about a topic */
    for (const t of rec.themes.filter((x) => ['compare', 'options', 'topic'].includes(x.kind) && x.answers >= 3)) {
      // A search that names exactly one brand is about that brand: it is rule E2's, never E3/E4's.
      if (list(t.brands).length === 1) continue
      // A search about a topic that names a company (its deal, its programme, its prices) is about that company, not a subject for a page of this one.
      if (t.kind === 'topic' && aboutNamed(t.query)) continue
      const page = onSubject(t, inventory)
      const line = `${named}; this search ran in ${t.answers} of the ${n} answers that do not name ${company}; a page of ${company} was retrieved in ${t.retrieved} of them.`
      if (page) {
        const k = retrievedIn(page.url, t.keys)
        if (k > 0) continue
        out.push(cand({
          rule: 'E4', type: pageAction(page.url), key: pageKey(pageAction(page.url), page.url), target: { url: page.url, title: page.title }, answers: t.answers, searches: t.wordings.slice(0, 6),
          ruleText: `ChatGPT ran this search in ${t.answers} of the ${n} answers that do not name ${company}. The page of ${company} that looks on its subject (this one) was not in the search results of any of them. Its title and headings do not carry the words of the search: make them carry them, and answer the search near the top of the page.`,
          evidence: [evidenceOf(ctx, r, row, line)],
          spec: { theme: t.query },
        }))
        continue
      }
      // An article of the company that came back in half or more of the answers where this search ran (3 at least) is the page
      // on its subject, whatever its title says: it is upgraded, and no new article is written beside it.
      const back = list(inventory).filter((p) => isArticle(p.url)).map((p) => ({ p, k: retrievedIn(p.url, t.keys) })).sort((x, y) => y.k - x.k)[0]
      if (back && back.k >= 3 && back.k * 2 >= t.answers) {
        out.push(cand({
          rule: 'E3', type: 'upgrade_article', key: pageKey('upgrade_article', back.p.url), target: { url: back.p.url, title: back.p.title || titleOf(back.p.url) }, answers: t.answers, searches: t.wordings.slice(0, 6),
          ruleText: `ChatGPT ran this search${t.kind === 'topic' ? ' about a topic' : ''} in ${t.answers} of the ${n} answers that do not name ${company}. This article of ${company} was in the search results of ${back.k} of them. Add to it what answers this search, where ${company} can state it; do not write a new article beside it.`,
          evidence: [evidenceOf(ctx, r, row, `${line} This article was retrieved in ${back.k} of them.`)],
          spec: { theme: t.query },
        }))
        continue
      }
      // No new page for a search about one company (rule E2's subject, or not a competitor), nor for one that compares
      // companies none of which is a tracked competitor (crowdfunding platforms' fees): neither is a search this company's page would answer.
      const inQuery = namesIn(t.query)
      if (inQuery.length === 1 || (inQuery.length >= 2 && !inQuery.some((x) => trackedNames.includes(x)))) continue
      // What was cited in the answers where it ran: the brands' own home, product or pricing pages, or guides, lists and comparisons.
      const pages = new Map()
      for (const k of t.keys) for (const p of citedOf(missedById.get(k) || {})) if (!mine(p)) { const key = urlKey(p.url || `https://${p.domain}/`); const row2 = pages.get(key) || { url: p.url || `https://${p.domain}/`, runs: 0, brand: brandSite(p.url || `https://${p.domain}/`), article: isArticle(p.url) }; row2.runs += 1; pages.set(key, row2) }
      const cited = [...pages.values()].sort((x, y) => y.runs - x.runs)
      const providers = cited.length > 0 && cited.every((p) => p.brand && !p.article)
      const type = t.kind === 'topic' || !providers ? 'new_article' : 'add_core_page'
      const shown = cited.slice(0, 4).map((p) => `${p.url} (${p.runs})`).join(', ')
      out.push(cand({
        rule: 'E3', type, key: themeKey(type, t.query), target: { url: '', title: t.query }, answers: t.answers, searches: t.wordings.slice(0, 6),
        ruleText: type === 'add_core_page'
          ? `ChatGPT ran this search in ${t.answers} of the ${n} answers that do not name ${company}, and no page of ${company} looks on its subject. The pages cited in those answers are the brands' own home, product or pricing pages, and no list of others was cited: ${shown}. Add a page of ${company} that presents its offer for this search.`
          : `ChatGPT ran this search${t.kind === 'topic' ? ' about a topic' : ''} in ${t.answers} of the ${n} answers that do not name ${company}, and no page of ${company} looks on its subject.${cited.length ? ` The pages cited in those answers include guides, lists or comparisons: ${shown}.` : ''} Write an article that answers this search.${t.kind === 'topic' ? ` Set "keep" to false when the search is about another company's own product, programme or terms, or when its subject is not one ${company} could answer from what its pages say it offers.` : ''}`,
        evidence: [evidenceOf(ctx, r, row, line)],
        spec: { theme: t.query, ...(t.kind === 'topic' && type === 'new_article' ? { topic: true } : {}), winning_pages: cited.slice(0, 5).map((p) => ({ url: p.url, runs: p.runs })) },
      }))
    }

    /* G: counted over every persona that should have named the company */
    g.n += n
    g.company += rec.byKind.company?.answers || 0
    for (const t of rec.themes.filter((x) => x.kind === 'company')) {
      for (const b of list(t.brands).filter((x) => isTracked(x.key))) {
        const row2 = g.brands.get(b.key) || { name: b.name, keys: new Set() }
        for (const k of b.keys) row2.keys.add(k)
        g.brands.set(b.key, row2)
      }
    }
    g.evidence.push({ r, row, line: `${named}; in ${rec.byKind.company?.answers || 0} of the ${n} answers that do not name ${company}, ChatGPT searched for one company by name.` })
  }

  /* G: ChatGPT searches for one company by name */
  const top = [...g.brands.values()].sort((x, y) => y.keys.size - x.keys.size || x.name.localeCompare(y.name))[0]
  if (g.n && top && g.company >= NAMED_MIN(g.n) && top.keys.size >= NAMED_MIN(g.n)) {
    out.push(cand({
      rule: 'G', type: 'decision', key: searchedKey(top.name), target: { url: '', title: `ChatGPT searches for ${top.name} by name` }, answers: g.company, fixedTitle: `ChatGPT searches for ${top.name} by name`,
      ruleText: `In ${top.keys.size} of the ${g.n} answers of this Scenario that do not name ${company}, ChatGPT ran a search naming ${top.name}, before or without looking for options (a search naming one company: ${g.company} of the ${g.n}). No single page changes this: it is about how widely ${company} is mentioned on other sites. Say so plainly, and give the choices ${company} has.`,
      evidence: g.evidence.map((e) => evidenceOf(ctx, e.r, e.row, e.line)),
      spec: { brand: top.name, searched: g.company, of: g.n },
    }))
  }

  /* The names ChatGPT searched alone that are not tracked: one decision for the Scenario */
  if (untracked.size) {
    const rowsU = [...untracked.values()].sort((x, y) => y.answers - x.answers || x.name.localeCompare(y.name)).slice(0, 6)
    const namesU = rowsU.map((u) => u.name)
    out.push(cand({
      rule: 'G', type: 'decision', key: untrackedKey(situation?.id, namesU), target: { url: '', title: '' }, answers: rowsU[0].answers, fixedTitle: `Competitor or not: ${namesU.join(', ')}`,
      ruleText: `In answers that do not name ${company}, ChatGPT searched for these companies by name, and none is on the list of tracked competitors of ${company}: ${rowsU.map((u) => `${u.name} (${u.personas.join('; ')})`).join(', ')}. The app proposes a comparison page only against a tracked competitor. State the choice for each name, with nothing about what those companies offer: add it to the tracked brands (AEO Playbook › Prompt Tests) if founders weigh it against ${company}, and the next pass proposes a comparison page; or leave it. The points are those two options.`,
      evidence: rowsU.flatMap((u) => u.evidence).map((e) => evidenceOf(ctx, e.r, e.row, e.line)),
      spec: { names: namesU },
    }))
  }

  // E3: at most E3_TOPIC_MAX new articles from searches about a topic per Scenario, those that ran in the most answers.
  const topics = []
  for (const c of out.filter((x) => x.spec?.topic)) {
    const t = topics.find((x) => sameKey(x.key, c.key))
    if (t) t.answers += c.answers
    else topics.push({ key: c.key, answers: c.answers })
  }
  const topicKept = topics.sort((x, y) => y.answers - x.answers || x.key.localeCompare(y.key)).slice(0, E3_TOPIC_MAX).map((x) => x.key)
  for (let i = out.length - 1; i >= 0; i -= 1) if (out[i].spec?.topic && !topicKept.some((x) => sameKey(x, out[i].key))) out.splice(i, 1)

  // E1: at most E1_MAX pages of others per Scenario, those cited in the most answers over its personas.
  const e1 = new Map()
  for (const c of out.filter((x) => x.rule === 'E1')) e1.set(c.key, (e1.get(c.key) || 0) + c.answers)
  const e1Kept = new Set([...e1.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, E1_MAX).map(([k]) => k))
  for (let i = out.length - 1; i >= 0; i -= 1) if (out[i].rule === 'E1' && !e1Kept.has(out[i].key)) out.splice(i, 1)

  /* A: what works */
  const leading = personas.filter((r) => r.outcome === 'leads')
  const leadRows = leading.map(rowOf).filter(Boolean)
  if (leading.length && leadRows.length) {
    const w = whyWeWin(results, leadRows, { searches: leadSearchRecord(results, runs, brands, { ignored }) })
    if (w) {
      const rowFor = (r) => leadRows.find((x) => x.prompt_id === r.promptId)
      out.push(cand({
        rule: 'A', type: 'monitor', key: MONITOR_KEY, target: { url: w.pages[0]?.url || '', title: w.pages[0]?.title || '' }, answers: w.answers,
        ruleText: `${company} leads in ${pl(w.personas.length, 'persona', 'personas')} of this Scenario.`,
        evidence: leading.filter(rowFor).map((r) => evidenceOf(ctx, r, rowFor(r), `${company} named in ${r.own.x} of ${r.runs} answers, and no other company in more.`)),
        spec: { wins: [{ situation_id: situation.id, code: str(situation.code), personas: w.personas, answers: w.answers, pages: w.pages.slice(0, 6), searches: w.searches.map((t) => ({ query: t.query, kind: t.kind, named: t.named, answers: t.answers })), reasons: w.reasons.map((l) => ({ lesson: l.lesson, personas: l.personas })), reservations: w.reservations }] },
      }))
    }
  }
  return out
}

/* ---------- merging, order, cap ---------- */

const ruleRank = (c) => Math.min(...list(c.rules).map((x) => RULE_ORDER.indexOf(x)).filter((i) => i >= 0), RULE_ORDER.length)
const evKey = (e) => `${e.situation_id}|${e.result_id}|${e.prompt_id}|${e.line}`
/** Two lists of evidence as one, each piece once. */
const joinEvidence = (a, b) => [...new Map([...list(a), ...list(b)].map((e) => [evKey(e), e])).values()]
const joinSpec = (a, b) => {
  const out = { ...a }
  for (const [k, v] of Object.entries(b || {})) {
    if (Array.isArray(v) && Array.isArray(out[k])) out[k] = k === 'wins' ? [...new Map([...out[k], ...v].map((x) => [x.situation_id, x])).values()] : [...new Map([...out[k], ...v].map((x) => [JSON.stringify(x), x])).values()]
    else if (out[k] == null || out[k] === '') out[k] = v
  }
  return out
}
function mergeInto(m, c) {
  m.keys = uniq([...list(m.keys), c.key])
  m.rules = uniq([...m.rules, ...c.rules])
  m.ruleTexts = uniq([...m.ruleTexts, ...c.ruleTexts])
  m.evidence = joinEvidence(m.evidence, c.evidence)
  m.searches = uniq([...m.searches, ...c.searches])
  m.notes = uniq([...m.notes, ...c.notes])
  m.answers = Math.max(m.answers || 0, c.answers || 0)
  m.spec = joinSpec(m.spec, c.spec)
  if (!m.target?.url && c.target?.url) m.target = c.target
  if (c.decisionHint && !m.decisionHint) m.decisionHint = c.decisionHint
}

/**
 * The actions of a Scenario as they are sent to be worded: the same action from several personas as one (same key;
 * an action that may become a decision is kept apart until it is worded), in the order of work (the rules C, B, D,
 * E1, E2, E3, E4, G, A, the most answers first within a rule), at most `max` different actions besides the
 * monitor (rule A) and rule G, which are never cut. Each but the
 * monitor gets an id ("c1"): the monitor is written by the app.
 */
export function prepareCandidates(raw, max = MAX_PER_SCENARIO) {
  const merged = []
  for (const c of list(raw)) {
    const k = c.prekey || c.key
    const m = merged.find((x) => sameKey(x.prekey || x.key, k))
    if (m) mergeInto(m, c)
    else merged.push({ ...c, keys: [c.key], rules: [...c.rules], ruleTexts: [...c.ruleTexts], evidence: [...c.evidence], searches: [...c.searches], notes: [...c.notes] })
  }
  merged.sort((a, b) => ruleRank(a) - ruleRank(b) || (b.answers || 0) - (a.answers || 0) || a.key.localeCompare(b.key))
  const keys = []
  const kept = []
  for (const c of merged) {
    // "Keep what works" and "ChatGPT searches for {W} by name" (one per brand) are never cut: the cap applies to the other rules.
    if (c.type !== 'monitor' && !c.rules.includes('G') && !keys.some((k) => sameKey(k, c.key))) {
      if (keys.length >= max) continue
      keys.push(c.key)
    }
    kept.push(c)
  }
  let i = 0
  return kept.map((c) => (c.type === 'monitor' ? { ...c, id: '' } : { ...c, id: `c${(i += 1)}` }))
}

/* ---------- the request and the reply ---------- */

const TYPE_HELP = {
  new_article: 'a new article. points: 3 to 6 things it must cover',
  upgrade_article: 'changes to an existing article of the company. points: up to 5 specific additions or changes, each one that can be checked on the page afterwards',
  change_core_page: 'changes to a core page of the company (home, pricing, case studies, about…). points: up to 5 specific additions or changes, each one that can be checked on the page afterwards',
  add_core_page: 'a new core page of the company. points: its sections, 3 to 6',
  off_site: 'get listed, or get proof, on a site other than the company\'s. points: what to ask for, 1 to 3',
  decision: 'a choice for the company to make. points: 2 or 3 options to choose between',
}
const fromLine = (e) => `${e.code} · ${e.prompt} (${OUTCOMES[e.outcome] || e.outcome}) · ${e.line}`

/** One action as the request gives it. */
export function candidateBlock(c) {
  return [
    `${c.id} · ${c.type} (${ACTION_KINDS[c.type]?.label || c.type})${c.target?.url ? ` · target: ${c.target.url}${c.target.title ? ` ("${c.target.title}")` : ''}` : c.target?.title ? ` · aimed at: ${c.target.title}` : ''}`,
    'Why the app made it:',
    ...c.ruleTexts.map((t) => `- ${t}`),
    'Evidence (counted by the app):',
    ...c.evidence.map((e) => [`- ${fromLine(e)}`, ...list(e.quotes).map((q) => `  ChatGPT's words: "${q}"`)].join('\n')),
    ...(c.notes.length ? c.notes.map((n) => `- ${n}`) : []),
    c.searches.length ? ['Searches it is aimed at (word for word):', ...c.searches.map((q) => `- "${q}"`)].join('\n') : 'Searches it is aimed at: (none given)',
    c.allowDecision ? `It may become a decision. ${c.decisionHint || ''}`.trim() : 'It may not change type.',
  ].join('\n')
}

const pageText = (p, i) => (p.ok ? `<page ${i + 1} · ${p.url} · ${p.role === 'own_home' ? 'the home page' : 'a page an action is aimed at'}>\n${p.text}\n</page ${i + 1}>` : `<page ${i + 1} · ${p.url}> could not be read </page ${i + 1}>`)

/**
 * The request that words the actions of one Scenario: the actions (`prepareCandidates`, the monitor left out) with
 * their rules and evidence, and what the company's own pages say it offers (its home page and each of its pages an
 * action is aimed at, as read).
 */
export function buildActionsPrompt({ company = 'The company', situation = {}, candidates = [], ownPages = [], notOffered = [], template = DEFAULT_SETTINGS.prompt_actions }) {
  const worded = list(candidates).filter((c) => c.id)
  return fill(template, {
    company,
    scenario: `${str(situation.code)}${situation.title ? ` · ${str(situation.title)}` : ''}`,
    count: worded.length,
    types: Object.entries(TYPE_HELP).map(([k, v]) => `- ${k}: ${v}.`).join('\n'),
    candidates: worded.map(candidateBlock).join('\n\n') || '(none)',
    own_pages: list(ownPages).map(pageText).join('\n\n') || `(no page of ${company} could be read)`,
    not_offered: list(notOffered).map((x) => `- "${x}"`).join('\n') || '(nothing on file)',
  })
}

/** At most `max` words, on one line. */
const words = (v, max) => str(v).replace(/\s+/g, ' ').split(' ').filter(Boolean).slice(0, max).join(' ').replace(/[,;:]+$/, '')
/** At most `n` sentences and `max` characters, on one line. */
const sentences = (v, n, max) => {
  const t = str(v).replace(/\s+/g, ' ')
  // A sentence ends at ".", "!" or "?" followed by a space: the dots of an address or a number do not end one.
  const cut = t.split(/(?<=[.!?])\s+/).slice(0, n).join(' ').trim()
  return cut.length <= max ? cut : `${cut.slice(0, cut.lastIndexOf(' ', max)).replace(/[,;:]+$/, '')}…`
}

/**
 * The reply that words the actions, kept to what was given: an unknown id is dropped, each id once; the type stays,
 * or becomes "decision" where the action allows it (anything else stays as given); title at most 12 words, "what"
 * at most 3 sentences, the points capped per type; a kept action with no title or no "what" is dropped; a point that
 * is generic advice, and any line that says why ChatGPT chose or ignored something, is dropped. `keep: false` is
 * returned as it is (with its "why"), and written nowhere. Never throws on a valid empty reply.
 * @returns {Array<{ id: string, keep: boolean, type: string, title: string, what: string, points: string[], why: string }>}
 */
/**
 * The whole objects of a reply that was cut off before its end: each `{…}` that closes and has an "id". A reply cut
 * off at its length limit still gives the actions it finished.
 */
export function salvageActions(text) {
  const t = str(text)
  const out = []
  let depth = 0
  let start = -1
  let inStr = false
  let esc = false
  for (let i = 0; i < t.length; i += 1) {
    const ch = t[i]
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') { depth += 1; if (depth === 2) start = i; continue }
    if (ch === '}') {
      if (depth === 2 && start >= 0) { try { const o = JSON.parse(t.slice(start, i + 1)); if (o && o.id) out.push(o) } catch { /* not a whole object */ } start = -1 }
      depth = Math.max(0, depth - 1)
    }
  }
  return out
}

export function parseActions(text, candidates = []) {
  let p = null
  try { p = parseJsonReply(text) } catch (err) {
    const saved = salvageActions(text)
    if (!saved.length) throw err
    p = { actions: saved }
  }
  const rows = Array.isArray(p?.actions) ? p.actions : []
  const byId = new Map(list(candidates).filter((c) => c.id).map((c) => [c.id.toLowerCase(), c]))
  const seen = new Set()
  const out = []
  for (const x of rows) {
    const c = byId.get(str(x?.id).toLowerCase())
    if (!c || seen.has(c.id)) continue
    seen.add(c.id)
    const type = str(x.type).toLowerCase() === 'decision' && c.allowDecision ? 'decision' : c.type
    let why = splitCause(sentences(x.why, 1, 300))
    if (motive(why)) why = ''
    if (x.keep === false || str(x.keep).toLowerCase() === 'false') {
      out.push({ id: c.id, keep: false, type, title: '', what: '', points: [], why })
      continue
    }
    const title = words(x.title, 12)
    // A sentence that says why ChatGPT did something is taken out; the wording goes only when nothing else is left.
    const what = sentences(x.what, 3, 600).split(/(?<=[.!?])\s+/).filter((t) => t && !motive(t)).join(' ').trim()
    // Kept with no wording: the action stays as the rules made it, unworded (an open entry keeps its wording; no new one is written).
    if (!title || !what || motive(title)) continue
    const points = uniq(list(x.points).map((v) => sentences(v, 2, 240))).filter((v) => !GENERIC.test(v) && !motive(v)).slice(0, POINTS_MAX[type] || 0)
    out.push({ id: c.id, keep: true, type, title, what, points, why })
  }
  return out
}

/* ---------- the actions as written ---------- */

const short = (t, max) => (t.length > max ? `${t.slice(0, t.lastIndexOf(' ', max))}…` : t)

/** The monitor action, written by the app: what works, to keep as it is. */
export function monitorAction(c, company = 'The company') {
  const w = list(c.spec?.wins)[0] || { personas: [], pages: [], answers: 0 }
  const pages = list(w.pages).slice(0, 3)
  return {
    title: 'Keep what works',
    what: pages.length
      ? `Keep these pages as they are: ${pages.map((p) => p.url || p.domain).join(', ')}. After a change to one of them, run this Scenario again to see that ${company} is still named.`
      : `Keep what ${company}'s pages say for these prompts as it is. After a change, run this Scenario again to see that ${company} is still named.`,
    points: [],
    why: `${company} leads in ${pl(list(w.personas).length, 'persona', 'personas')} (${list(w.personas).map((p) => `${p.label}: ${p.x} of ${p.runs}`).join(', ')})${pages[0] ? `; ChatGPT cited ${pages[0].url || pages[0].domain} in ${pages[0].answers} of their ${w.answers} answers` : ''}.`,
  }
}

/**
 * The actions of a Scenario as the rules made them, each with the AI's wording where it gave one (`worded`), and the
 * actions that ended with the same key as one (their points and evidence together; the wording of the first that has
 * one). An action the AI skipped, kept with no wording or returned with `keep: false` (`dropWhy`) is still here,
 * unworded: it keeps an open entry with that key as it is, and writes no new one. The monitor is written by the app.
 * @returns {Array<{ key, type, worded: boolean, dropWhy: string, title, what, why, points, searches, target, evidence, spec }>}
 */
export function finalizeActions(candidates, parsed, { company = 'The company' } = {}) {
  const byId = new Map(list(parsed).map((p) => [p.id, p]))
  const out = []
  for (const c of list(candidates)) {
    const p = c.type === 'monitor' ? null : byId.get(c.id)
    let row
    if (c.type === 'monitor') row = { type: 'monitor', key: c.key, ...monitorAction(c, company), by: 'app', worded: true, dropWhy: '' }
    else if (p?.keep) {
      const key = p.type === c.type ? c.key : c.decisionKey || pointKey('choice', c.ruleTexts[0] || c.key)
      row = { type: p.type, key, title: c.fixedTitle || p.title, what: p.what, points: p.points, why: p.why || c.evidence[0]?.line || '', by: 'ai', worded: true, dropWhy: '' }
    } else row = { type: c.type, key: c.key, title: '', what: '', points: [], why: '', by: '', worded: false, dropWhy: p && !p.keep ? p.why || 'no reason given' : '' }
    const spec = {
      ...c.spec,
      rules: c.rules,
      rule: c.ruleTexts,
      target_url: str(c.target?.url),
      target_title: str(c.target?.title),
      searches: c.searches,
      notes: c.notes,
      points: row.points,
      quotes: uniq(c.evidence.flatMap((e) => list(e.quotes))).slice(0, 6),
      worded_by: row.by,
      ...(row.type === 'decision' ? { options: row.points } : {}),
      order: ruleRank(c),
    }
    const m = out.find((x) => sameKey(x.key, row.key))
    if (m) {
      if (!m.worded && row.worded) Object.assign(m, { type: row.type, title: row.title, what: row.what, why: short(row.why, 400), worded: true, dropWhy: '', spec: { ...m.spec, worded_by: row.by } })
      m.points = uniq([...m.points, ...row.points]).slice(0, POINTS_MAX[m.type] || 0)
      m.evidence = joinEvidence(m.evidence, c.evidence)
      m.searches = uniq([...m.searches, ...c.searches])
      if (!m.worded && row.dropWhy && !m.dropWhy) m.dropWhy = row.dropWhy
      m.spec = { ...joinSpec(m.spec, spec), points: m.points, worded_by: m.spec.worded_by, order: Math.min(m.spec.order, spec.order) }
      continue
    }
    out.push({ key: row.key, type: row.type, worded: row.worded, dropWhy: row.dropWhy, title: row.title, what: row.what, why: short(row.why, 400), points: row.points, searches: c.searches, target: c.target, evidence: c.evidence, spec })
  }
  return out
}

/* ---------- writing the list ---------- */

const DROP_NOTE = 'The engine would now drop this: '
/** The points (or searches) of an entry by Scenario. An entry written before they were kept by Scenario counts its own as "earlier". */
const bySituation = (row, field) => {
  const by = row?.spec?.[`${field}_by`]
  if (by && typeof by === 'object') return { ...by }
  const own = list(field === 'points' ? row?.spec?.points : row?.spec?.searches?.length ? row.spec.searches : row?.searches)
  return own.length ? { earlier: own } : {}
}
/** This Scenario's items first (they replace its own earlier ones), then the other Scenarios', each once, capped after. */
const ordered = (by, situationId, max) => uniq([...list(by[situationId]), ...Object.entries(by).filter(([k]) => k !== situationId).flatMap(([, v]) => list(v))]).slice(0, max)

/**
 * What one pass of a Scenario changes on one open entry, computed against the entry as it is NOW (read again just
 * before the write): its evidence from this Scenario replaced by `fresh.evidence`; points and searches by Scenario
 * (this Scenario's new ones first, the others' after, capped after); the wording rewritten only when the pass worded
 * it and no other Scenario's evidence is on the entry, otherwise left as it is. A `dropWhy` is recorded in
 * `spec.notes` ("The engine would now drop this: …"); nothing is deleted for it.
 * @param {object} current the row of `fo_actions`
 * @param {{ type, title, what, why, worded, dropWhy, points, searches, evidence, target, spec }} fresh one action of the pass (or several merged)
 * @returns {object} the patch
 */
export function mergeFresh(current, fresh, situationId, at = '') {
  const others = list(current?.evidence).filter((e) => e.situation_id !== situationId)
  const evidence = joinEvidence(others, fresh.evidence)
  const pointsBy = bySituation(current, 'points')
  const searchesBy = bySituation(current, 'searches')
  if (fresh.worded) pointsBy[situationId] = list(fresh.points)
  searchesBy[situationId] = list(fresh.searches)
  const max = POINTS_MAX[current?.type] ?? POINTS_MAX[fresh.type] ?? 0
  const points = ordered(pointsBy, situationId, max)
  const searches = ordered(searchesBy, situationId, 12)
  if (fresh.worded && !others.length) {
    return { type: fresh.type, title: fresh.title, what: fresh.what, why: fresh.why, page: str(fresh.target?.url), searches, evidence, spec: { ...fresh.spec, points, searches, points_by: pointsBy, searches_by: searchesBy, ...(current?.spec?.brief ? { brief: current.spec.brief } : {}) }, updated_at: at }
  }
  const notes = [...list(current?.spec?.notes).filter((n) => !str(n).startsWith(DROP_NOTE)), ...(fresh.dropWhy ? [`${DROP_NOTE}${fresh.dropWhy}`] : [])]
  return { searches, evidence, spec: { ...(current?.spec || {}), points, searches, points_by: pointsBy, searches_by: searchesBy, notes }, updated_at: at }
}

/** A new open entry for an action of the pass (only for an action the AI worded). */
export function newRow(fresh, { companyId = '', situationId = '' } = {}) {
  const pointsBy = { [situationId]: list(fresh.points) }
  const searchesBy = { [situationId]: list(fresh.searches) }
  return { company_id: companyId, key: fresh.key, type: fresh.type, title: fresh.title, what: fresh.what, why: fresh.why, searches: list(fresh.searches), cover: [], angle: '', page: str(fresh.target?.url), evidence: fresh.evidence, spec: { ...fresh.spec, points: list(fresh.points).slice(0, POINTS_MAX[fresh.type] || 0), points_by: pointsBy, searches_by: searchesBy }, status: 'open' }
}

/**
 * This Scenario's evidence taken off an open entry (`fromHere`: of the new kind, every piece of this Scenario; of
 * the earlier gap reading, the pieces of its personas): the patch, or `null` when the entry is left with none and is
 * to be deleted. Computed against the entry as it is now.
 */
export function removeScenario(current, situationId, personaPromptIds = [], at = '') {
  const persona = new Set(list(personaPromptIds))
  const fromHere = (e) => e.situation_id === situationId && (isNewAction(current) || persona.has(e.prompt_id))
  const rest = list(current?.evidence).filter((e) => !fromHere(e))
  if (!rest.length) return null
  const spec = current?.spec && typeof current.spec === 'object' ? { ...current.spec } : null
  if (spec?.points_by) { spec.points_by = { ...spec.points_by }; delete spec.points_by[situationId] }
  if (spec?.searches_by) { spec.searches_by = { ...spec.searches_by }; delete spec.searches_by[situationId] }
  return { evidence: rest, ...(spec && isNewAction(current) ? { spec } : {}), updated_at: at }
}

/** Two or more actions of one pass as one: the wording of the first that has one; evidence, points and searches together. */
function mergeFinals(group) {
  const first = group.find((f) => f.worded) || group[0]
  const out = { ...first, evidence: [], points: [], searches: [], spec: { ...first.spec } }
  for (const f of group) {
    out.evidence = joinEvidence(out.evidence, f.evidence)
    out.points = uniq([...out.points, ...f.points]).slice(0, POINTS_MAX[out.type] || 0)
    out.searches = uniq([...out.searches, ...f.searches])
    if (f !== first) out.spec = joinSpec(out.spec, f.spec)
    if (!out.worded && f.dropWhy && !out.dropWhy) out.dropWhy = f.dropWhy
  }
  out.spec = { ...out.spec, points: out.points, searches: out.searches, worded_by: first.spec?.worded_by || '', order: Math.min(...group.map((f) => f.spec?.order ?? 99)) }
  return out
}

/**
 * What writing a Scenario's actions changes on the company's list (`existing`: every row of `fo_actions` of the
 * company), as operations the handler applies in order (merges and inserts first, removals last), each against the
 * row as it is at that moment:
 * - each open entry that one or more actions of the pass match (same key, or near wordings of one search) gets ONE
 *   merge with all of them (`mergeFresh`): two actions matching one entry never overwrite each other;
 * - an action whose key is on the list as done or dismissed: nothing (never reopened or rewritten);
 * - actions of the pass that match no entry and match each other: ONE new entry, written only when the AI worded one
 *   of them;
 * - an open entry with this Scenario's evidence and a key THE RULES no longer produce (`ruleKeys`, decided before the
 *   AI call): this Scenario's evidence comes off (`remove`), and the entry is deleted when none is left. An entry the
 *   rules still produce is never removed, whatever the reply left out;
 * - an open entry of the earlier gap reading (no key) with evidence from this Scenario's personas: the same.
 * @returns {{ ops: Array<{ op: 'merge', id, fresh } | { op: 'insert', row, fresh } | { op: 'remove', id }> }}
 */
export function planActionWrites({ companyId = '', finals = [], ruleKeys = [], existing = [], situationId, personaPromptIds = [] }) {
  const rows = [...list(existing)].sort((a, b) => str(a.created_at).localeCompare(str(b.created_at)) || str(a.id).localeCompare(str(b.id)))
  const open = rows.filter((r) => r.status === 'open' && isNewAction(r))
  const closed = rows.filter((r) => r.status !== 'open' && isNewAction(r))
  const toEntry = new Map()
  const loose = []
  for (const f of list(finals)) {
    const hit = open.find((r) => sameKey(r.key, f.key))
    if (hit) toEntry.set(hit.id, [...(toEntry.get(hit.id) || []), f])
    else if (!closed.some((r) => sameKey(r.key, f.key))) loose.push(f)
  }
  // Actions that match no entry: grouped when any two of them match (a chain of near wordings is one group).
  const groups = []
  for (const f of loose) {
    const into = groups.filter((g) => g.some((x) => sameKey(x.key, f.key)))
    if (!into.length) { groups.push([f]); continue }
    const joined = [...into.flat(), f]
    for (const g of into) groups.splice(groups.indexOf(g), 1)
    groups.push(joined)
  }
  const ops = []
  // An entry the pass still makes gets its merge. One the AI said in so many words not to do (keep: false, with its
  // reason) and worded for no other action comes off the list for this Scenario; a reply that merely left it out, or
  // a part that failed, never removes anything.
  const refused = []
  for (const r of open) {
    if (!toEntry.has(r.id)) continue
    const fresh = mergeFinals(toEntry.get(r.id))
    if (!fresh.worded && fresh.dropWhy) refused.push(r.id)
    else ops.push({ op: 'merge', id: r.id, fresh })
  }
  for (const g of groups) {
    const fresh = mergeFinals(g)
    if (fresh.worded) ops.push({ op: 'insert', row: newRow(fresh, { companyId, situationId }), fresh })
  }
  const persona = new Set(list(personaPromptIds))
  const produced = (key) => list(ruleKeys).some((k) => sameKey(k, key))
  for (const r of rows) {
    if (r.status !== 'open') continue
    if (refused.includes(r.id)) { ops.push({ op: 'remove', id: r.id }); continue }
    if (toEntry.has(r.id)) continue
    if (isNewAction(r) && produced(r.key)) continue
    const fromHere = (e) => e.situation_id === situationId && (isNewAction(r) || persona.has(e.prompt_id))
    if (list(r.evidence).some(fromHere)) ops.push({ op: 'remove', id: r.id })
  }
  return { ops }
}

/** Every key the rules produced for a Scenario, before the cap and the AI: an action the rules still make is never removed. */
/** The keys an action of the pass may take when the AI words it as a decision: an entry under such a key is still the pass's own, and is not removed when the wording did not come this time. Every other entry the pass makes is found by its action's own key. */
export const ruleKeysOf = (candidates) => uniq(list(candidates).map((c) => c.decisionKey)).filter(Boolean)

/**
 * The personas of a Run whose reading is missing or out of date, among those that need one: the actions are worked
 * out from current readings only.
 */
export function readingsMissing(results, readings) {
  return list(results).filter((r) => r.persona && readingKind(r) && !list(readings).some((x) => x.prompt_id === r.promptId && readingCurrent(x, r))).map((r) => r.label)
}

/* ---------- the list as shown ---------- */

/** The company's list in the order it is shown: the new kinds grouped in the order of work, the earlier rows under "Earlier". */
export function groupActions(actions, { situationId = '', all = true } = {}) {
  const here = (a) => list(a.evidence).some((e) => e.situation_id === situationId)
  const shown = list(actions).filter((a) => all || !situationId || here(a))
  const fresh = shown.filter(isNewAction)
  const status = (a) => (a.status === 'open' ? 0 : a.status === 'done' ? 1 : 2)
  const order = (a, b) => status(a) - status(b) || (a.spec?.order ?? 99) - (b.spec?.order ?? 99) || list(b.evidence).length - list(a.evidence).length || str(a.created_at).localeCompare(str(b.created_at))
  return {
    groups: ACTION_KIND_KEYS.map((type) => ({ type, ...ACTION_KINDS[type], rows: fresh.filter((a) => a.type === type).sort(order) })).filter((g) => g.rows.length),
    earlier: shown.filter((a) => !isNewAction(a)).sort(order),
  }
}

/** "F002 · Quality · Named, behind · Rupert named in 9 of 15 answers; …": where one piece of evidence comes from. */
export const evidenceLine = (e) => [str(e.code), str(e.prompt), OUTCOMES[e.outcome] || '', str(e.line) || (e.named ? `named in ${e.named} answers` : '')].filter(Boolean).join(' · ')
/** The Scenario codes an action comes from. */
export const actionCodes = (a) => uniq(list(a?.evidence).map((e) => e.code)).sort()
/** How many actions came from one persona's reading (`result_id`). */
export const actionsFromResult = (actions, resultId) => (resultId ? list(actions).filter((a) => isNewAction(a) && a.status === 'open' && list(a.evidence).some((e) => e.result_id === resultId)).length : 0)
