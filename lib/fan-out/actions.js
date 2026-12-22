// Fan-Out Engine: the actions of a Scenario: their kinds, keys, merging, wording and writing.
//
// Which actions there are is decided by the recommendations of the diagnosis by rung (`recommend.js`), by fixed
// rules; the AI only words them, and may say one should not be done. One list per company: the same action reached
// from several personas or Scenarios is one entry (its `key`).
//
// Everything here is pure; the handler reads the rows, the pages and the AI.

import { DEFAULT_SETTINGS, fill, parseJsonReply } from './core.js'
import { brandKey } from './score.js'
import { RUNGS } from './ladder.js'
import { NAMING_KINDS, OUTCOMES, isArticle, readingCurrent, readingKind, searchTokens, tokenOverlap, urlKey } from './results.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const uniq = (xs) => [...new Set(list(xs).map(str).filter(Boolean))]
const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`

/** The kinds of action: the label, and who does it. */
export const ACTION_KINDS = {
  upgrade_article: { label: 'Upgrade an existing article', who: 'AEO Generation: additions you review, then a pull request on the site' },
  change_core_page: { label: 'Change a core page', who: 'By hand' },
  off_site: { label: 'Off-site: get listed or get proof on another site', who: 'By hand' },
  new_article: { label: 'Write a new article', who: 'AEO Generation: a brief you complete, then the article' },
  add_core_page: { label: 'Add a core page', who: 'By hand' },
  decision: { label: 'Decision for you', who: 'You' },
  monitor: { label: 'Keep watching', who: 'The engine' },
  technical_fix: { label: 'Technical fix', who: 'Your SEO agency' },
  agency_seo: { label: 'Ranking work for the SEO agency', who: 'Your SEO agency' },
}
export const ACTION_KIND_KEYS = Object.keys(ACTION_KINDS)
/** An action written the new way has a key; the rows of the earlier gap reading have none. */
export const isNewAction = (a) => Boolean(str(a?.key)) && Boolean(ACTION_KINDS[a?.type])

/**
 * The rules that make actions (`recommend.js`): a rung and one of its reasons. In the order of work: the company is
 * closest to being named on the rungs it already reached (cited, then named with a caveat, then listed), then the
 * technical fixes and the pages that came back, then what was never retrieved; the optional work on "recommended,
 * not #1" and the monitor of the #1 last.
 */
export const RULES = {
  'cited.C': 'Cited, not named · only the author: add the company as one of the options',
  'cited.D': 'Cited, not named · the offer is not stated: one line on what it offers and to whom',
  'cited.B': 'Cited, not named · others are more relevant: state the offer more clearly',
  'cited.E': 'Cited, not named · a different category: ChatGPT\'s word for the brands it named',
  'cited.A': 'Cited, not named · the offer is not relevant: a decision',
  'qualified.B': 'Named, qualified · a misunderstanding: make the offer clear',
  'qualified.D': 'Named, qualified · price',
  'qualified.C': 'Named, qualified · proof',
  'qualified.E': 'Named, qualified · the caveat comes from another site',
  'qualified.A': 'Named, qualified · a real limit: a decision',
  'listed.AB': 'Named, listed · does not stand out: one line of difference',
  'retrieved.F': 'Retrieved, not cited · the page cannot be read without a browser',
  'not_retrieved.F': 'Not retrieved · blocked, not indexed or never crawled',
  'retrieved.D': 'Retrieved, not cited · the answer is buried: answer first',
  'retrieved.A': 'Retrieved, not cited · less on the subject than the cited pages',
  'retrieved.C': 'Retrieved, not cited · the wrong page came back',
  'retrieved.B': 'Retrieved, not cited · the page is off the subject',
  'retrieved.E': 'Retrieved, not cited · only neutral sources are cited',
  'not_retrieved.B': 'Not retrieved · the page on the subject is not enough',
  'not_retrieved.A': 'Not retrieved · nothing on the subject',
  'not_retrieved.E': 'Not retrieved · a rival searched by name',
  'not_retrieved.C': 'Not retrieved · ranks low (for the SEO agency)',
  'recommended.AB': 'Recommended, not #1 · what is said about the #1 (optional)',
  'recommended.D': 'Recommended, not #1 · more is written about the #1 (optional)',
  top: 'Recommended, #1 · keep what works',
}
export const RULE_ORDER = Object.keys(RULES)
/** Shown under every action the AI worded (the page and the report). */
export const OTHERS_FACTS_NOTE = 'Figures about other companies are the AI\'s reading of the pages listed; check them before publishing.'
/** At most this many actions come out of one Scenario. */
export const MAX_PER_SCENARIO = 10
/** The most points kept per kind of action. */
export const POINTS_MAX = { new_article: 6, upgrade_article: 5, change_core_page: 5, add_core_page: 6, off_site: 3, decision: 3, monitor: 0, technical_fix: 3, agency_seo: 3 }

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
/** The one decision of a Scenario about companies ChatGPT searched by name that are not on the tracked list. */
export const untrackedKey = (situationId, names = []) => `decision:untracked-names:${str(situationId)}:${list(names).map((x) => brandKey(x)).sort().join('+')}`
export const pointKey = (kind, text, by = '') => `decision:${kind}:${by ? `${brandKey(by)}:` : ''}${tokenKey(text)}`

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
  const optional = Boolean(m.spec?.optional && c.spec?.optional)
  m.spec = { ...joinSpec(m.spec, c.spec), optional }
  if (!optional) delete m.spec.optional
  if (c.uncapped) m.uncapped = true
  if (!m.target?.url && c.target?.url) m.target = c.target
  if (c.decisionHint && !m.decisionHint) m.decisionHint = c.decisionHint
}

/**
 * The actions of a Scenario as they are sent to be worded: the same action from several personas as one (same key;
 * an action that may become a decision is kept apart until it is worded), in the order of work (`RULES`, the most
 * answers first within a rule), at most `max` different actions besides the monitor, the optional ones and the
 * "competitor or not" decision, which are never cut. Each but the monitor gets an id ("c1"): the monitor is written
 * by the app. A merged action is optional only when every action merged into it is.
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
    // The monitor, the optional recommendations and the "competitor or not" decision are never cut: the cap applies to the rest.
    if (c.type !== 'monitor' && !c.spec?.optional && !c.uncapped && !keys.some((k) => sameKey(k, c.key))) {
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
  technical_fix: 'a technical fix for the SEO agency, on one page. points: what to change and how to check it is done, 1 to 3',
  agency_seo: 'ranking work for the SEO agency on one page and one search. points: what to look at, from the evidence, 1 to 3',
  new_article: 'a new article. points: 3 to 6 things it must cover',
  upgrade_article: 'changes to an existing article of the company. points: up to 5 specific additions or changes, each one that can be checked on the page afterwards',
  change_core_page: 'changes to a core page of the company (home, pricing, case studies, about…). points: up to 5 specific additions or changes, each one that can be checked on the page afterwards',
  add_core_page: 'a new core page of the company. points: its sections, 3 to 6',
  off_site: 'get listed, or get proof, on a site other than the company\'s. points: what to ask for, 1 to 3',
  decision: 'a choice for the company to make. points: 2 or 3 options to choose between',
}
const fromLine = (e) => `${e.code} · ${e.prompt} (${RUNGS[e.rung]?.label || OUTCOMES[e.outcome] || e.rung || e.outcome || ''}) · ${e.line}`

/** One action as the request gives it. */
export function candidateBlock(c) {
  return [
    `${c.id} · ${c.type} (${ACTION_KINDS[c.type]?.label || c.type})${c.spec?.optional ? ' · optional' : ''}${c.target?.url ? ` · target: ${c.target.url}${c.target.title ? ` ("${c.target.title}")` : ''}` : c.target?.title ? ` · aimed at: ${c.target.title}` : ''}`,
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
    const spec = { ...fresh.spec, points, searches, points_by: pointsBy, searches_by: searchesBy, ...(current?.spec?.brief ? { brief: current.spec.brief } : {}), ...(current?.spec?.modification ? { modification: current.spec.modification } : {}), ...(current?.spec?.accepted ? { accepted: current.spec.accepted } : {}) }
    // An entry is optional only while it already was and the pass still says so: a merge never moves a To Do entry to Optional.
    if (!(current?.spec?.optional && fresh.spec?.optional)) delete spec.optional
    return { type: fresh.type, title: fresh.title, what: fresh.what, why: fresh.why, page: str(fresh.target?.url), searches, evidence, spec, updated_at: at }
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
 * The personas of a Run whose diagnosis is missing or out of date, among those that need one: the recommendations
 * are worked out from current diagnoses only.
 */
export function readingsMissing(results, readings) {
  // An incomplete diagnosis (something skipped for the budget or the cap) is used as it is: what it settled makes
  // recommendations, and what it left unclear keeps the entries it made before (`keptKeys` of recommend.js).
  return list(results).filter((r) => r.persona && readingKind(r) && !list(readings).some((x) => x.prompt_id === r.promptId && readingCurrent(x, r, { incomplete: true }))).map((r) => r.label)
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

/** "F002 · Quality · Cited, not named · …": where one piece of evidence comes from (its rung; an earlier one, its outcome). */
export const evidenceLine = (e) => [str(e.code), str(e.prompt), RUNGS[e.rung]?.label || OUTCOMES[e.outcome] || '', str(e.line) || (e.named ? `named in ${e.named} answers` : '')].filter(Boolean).join(' · ')
/** The Scenario codes an action comes from. */
export const actionCodes = (a) => uniq(list(a?.evidence).map((e) => e.code)).sort()
/** How many actions came from one persona's reading (`result_id`). */
export const actionsFromResult = (actions, resultId) => (resultId ? list(actions).filter((a) => isNewAction(a) && a.status === 'open' && list(a.evidence).some((e) => e.result_id === resultId)).length : 0)
