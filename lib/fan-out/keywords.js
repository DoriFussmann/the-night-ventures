/**
 * Fan-Out › the top keywords of a Run, for SEO work done beside the engine. Pure.
 *
 * The keywords are the searches ChatGPT ran (a `searchRecord`), by theme. The ten "that can help" are those where
 * the gap is: the search ran in the most answers without a page of the company coming back. A search that only
 * names a company (ChatGPT checking one it had in mind) is not a keyword to rank for and is left out.
 * Google's volume, difficulty, cost per click and intent are looked up on request (DataForSEO Labs, one paid call
 * for the whole list) and kept on the Run.
 */
import { SEARCH_KINDS, SEARCH_NOTE } from './results.js'

const str = (x) => (x == null ? '' : String(x))
const list = (x) => (Array.isArray(x) ? x : [])
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
/** A keyword as DataForSEO keys it: lower case, single spaces. */
export const kwKey = (q) => str(q).toLowerCase().replace(/\s+/g, ' ').trim()

export const TOP_KEYWORDS = 10
/** A search counts from this many answers; with fewer than ten such, those that ran in fewer fill the list. */
export const MIN_ANSWERS = 2
/** Wordings of one keyword looked up (ChatGPT words a search differently each time; Google may know only one). */
export const WORDINGS_LOOKED_UP = 3
export const OVERVIEW_PATH = '/v3/dataforseo_labs/google/keyword_overview/live'
/** What one lookup costs at most (a request plus a few cents per hundred keywords), for the monthly cap. */
export const OVERVIEW_ESTIMATE = 0.05
export const RANK_NOTE = 'Ranked by the answers in which ChatGPT ran the search and no page of yours came back, then by the answers it ran in. Searches that only name one company are left out.'
export const VOLUME_NOTE = 'Volume, difficulty, cost per click and intent are Google\'s, United States, English (DataForSEO). A long search worded by ChatGPT often has no volume of its own: the figures are then those of its closest wording that has, named beside them.'

/**
 * The top keywords of a record of searches.
 * @param {object} rec a `searchRecord` (of a Run, or of a company's Scenarios together)
 * @returns {Array<{ rank, keyword, wordings: string[], kind, kindLabel, answers, missed, retrieved, cited, named, scenarios?: string[] }>}
 */
export function topKeywords(rec, { max = TOP_KEYWORDS, min = MIN_ANSWERS } = {}) {
  const hasOwn = Boolean(rec?.hasOwn)
  const rows = list(rec?.themes)
    .filter((t) => t.kind !== 'company' && str(t.query).trim())
    .map((t) => ({
      keyword: str(t.query),
      wordings: [...new Set([str(t.query), ...list(t.wordings).map(str)])].filter(Boolean),
      kind: t.kind,
      kindLabel: SEARCH_KINDS[t.kind]?.label || str(t.kind),
      answers: Number(t.answers) || 0,
      missed: hasOwn ? Math.max(0, (Number(t.answers) || 0) - (Number(t.retrieved) || 0)) : Number(t.answers) || 0,
      retrieved: hasOwn ? Number(t.retrieved) || 0 : null,
      cited: hasOwn ? Number(t.cited) || 0 : null,
      named: hasOwn ? Number(t.named) || 0 : null,
      ...(t.scenarios ? { scenarios: t.scenarios } : {}),
    }))
    // A search where a page of the company came back every time has no gap to close.
    .filter((r) => r.missed > 0)
  const order = (a, b) => b.missed - a.missed || b.answers - a.answers || (a.named ?? 0) - (b.named ?? 0) || a.keyword.localeCompare(b.keyword)
  const strong = rows.filter((r) => r.answers >= min).sort(order)
  const weak = rows.filter((r) => r.answers < min).sort(order)
  return [...strong, ...weak].slice(0, max).map((r, i) => ({ rank: i + 1, ...r }))
}

/** The wordings to look up for a list: the first few of each keyword, each once, as DataForSEO takes them. */
export function lookupList(rows) {
  const ok = (q) => q.length <= 80 && q.split(' ').length <= 10 && !/[^\p{L}\p{N}\s'&.+\-/$%]/u.test(q)
  return [...new Set(list(rows).flatMap((r) => list(r.wordings).slice(0, WORDINGS_LOOKED_UP).map(kwKey)).filter((q) => q && ok(q)))]
}

/** The reply of Keyword Overview as figures by keyword. */
export function readOverview(result) {
  const out = {}
  for (const it of list(list(result)[0]?.items)) {
    const key = kwKey(it?.keyword)
    if (!key) continue
    const info = it?.keyword_info || {}
    out[key] = {
      volume: num(info.search_volume),
      difficulty: num(it?.keyword_properties?.keyword_difficulty),
      cpc: num(info.cpc),
      competition: str(info.competition_level).toLowerCase() || null,
      intent: str(it?.search_intent_info?.main_intent).toLowerCase() || null,
    }
  }
  return out
}

/**
 * Each keyword with its figures: those of its own wording when Google has a volume for it, else those of its
 * wording with the highest volume (`figuresOf` names it). `figures` is null when nothing was found, and undefined
 * when nothing was looked up.
 */
export function withFigures(rows, items) {
  if (!items || typeof items !== 'object') return list(rows)
  return list(rows).map((r) => {
    const found = list(r.wordings).slice(0, WORDINGS_LOOKED_UP).map((w) => ({ w, f: items[kwKey(w)] })).filter((x) => x.f)
    const own = found.find((x) => kwKey(x.w) === kwKey(r.keyword) && x.f.volume)
    const best = own || [...found].sort((a, b) => (b.f.volume || 0) - (a.f.volume || 0))[0] || null
    return { ...r, figures: best ? best.f : null, figuresOf: best && kwKey(best.w) !== kwKey(r.keyword) ? best.w : '' }
  })
}

const cell = (v) => (v == null || v === '' ? '–' : str(v).replace(/\|/g, '\\|'))
const of = (v, n) => (v == null ? '–' : `${v} of ${n}`)
const money = (v) => (v == null ? '–' : `$${Number(v).toFixed(2)}`)

/**
 * The list as Markdown: what it is, the table with every figure, then each keyword with all its wordings.
 * @param {object} o
 * @param {Array<object>} o.rows `topKeywords`, with or without figures
 * @param {{ at?: string } | null} [o.figures] when the figures were looked up
 */
export function keywordsMarkdown({ company = '', scenario = '', run = '', answers = 0, rows = [], figures = null, generatedAt = new Date().toISOString() } = {}) {
  const looked = list(rows).some((r) => r.figures !== undefined)
  const scen = list(rows).some((r) => list(r.scenarios).length)
  const out = [`# Top ${list(rows).length} keywords for SEO${company ? `: ${company}` : ''}`, '']
  out.push(`- **From:** ${[scenario, run, answers ? `${answers} answers` : ''].filter(Boolean).join(' · ') || 'Fan-Out'}`)
  out.push(`- **Made:** ${str(generatedAt).slice(0, 10)}`)
  out.push(`- **What these are:** the searches ChatGPT ran while answering the buyers' prompts, worded as it worded them. ${RANK_NOTE}`)
  if (looked) out.push(`- **Google figures:** ${figures?.at ? `looked up ${str(figures.at).slice(0, 10)}. ` : ''}${VOLUME_NOTE}`)
  else out.push('- **Google figures:** not looked up yet (step 5, "Get volume and difficulty").')
  out.push('')
  if (!list(rows).length) return `${out.join('\n')}No search with a gap was found in these answers.\n`
  const head = ['#', 'Keyword', 'Kind', ...(scen ? ['Scenarios'] : []), 'Answers', 'No page of yours', 'Page retrieved', 'Page cited', 'You named', ...(looked ? ['Volume / month', 'Difficulty (0-100)', 'CPC', 'Competition', 'Intent'] : [])]
  out.push(`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`)
  for (const r of rows) {
    const f = r.figures || {}
    out.push(`| ${[r.rank, cell(r.keyword), cell(r.kindLabel), ...(scen ? [cell(list(r.scenarios).join(', '))] : []), r.answers, r.missed, of(r.retrieved, r.answers), of(r.cited, r.answers), of(r.named, r.answers), ...(looked ? [cell(f.volume), cell(f.difficulty), money(f.cpc), cell(f.competition), cell(f.intent)] : [])].join(' | ')} |`)
  }
  out.push('', SEARCH_NOTE, '', '## Every wording', '')
  for (const r of rows) {
    out.push(`**${r.rank}. ${r.keyword}**${r.figuresOf ? ` (Google figures are those of: \`${r.figuresOf}\`)` : ''}`)
    for (const w of r.wordings) out.push(`- \`${w}\``)
    out.push('')
  }
  return `${out.join('\n').trim()}\n`
}

/** The list as plain lines, one keyword a line, for pasting into a keyword tool. */
export const keywordsPlain = (rows) => list(rows).map((r) => r.keyword).join('\n')
