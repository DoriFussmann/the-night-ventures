/**
 * Fan-Out › an action "write a new article" as a brief of AEO Generation. Pure: what the AI is asked, how its
 * reply is read, and the rows that are written. The brief carries what the analysis found: the searches ChatGPT
 * ran (the title and the headings carry their words), the prompts of the buyers for whom the company was not
 * named (the reader questions), and what the pages ChatGPT cited contain (the outline).
 */
import { DEFAULT_SETTINGS, fill, parseJsonReply } from './core.js'
import { defaultCta } from '../aeo/nextUp.js'

const str = (x) => (x == null ? '' : String(x))
const list = (x) => (Array.isArray(x) ? x : [])
const uniq = (xs) => [...new Set(xs)]
const short = (s, n) => (str(s).length > n ? `${str(s).slice(0, n - 1).trimEnd()}…` : str(s))

export const BRIEF_TYPES = ['comparison', 'howto', 'faq', 'comprehensive']
/** The batch a brief from Fan-Out is listed under in AEO Generation. */
export const BRIEF_BATCH = 'Fan-Out'
/** The same, for a brief marked to go to the top of the pipeline when its article is scheduled. Pure; shared by the browser. */
export const BRIEF_BATCH_TOP = 'Fan-Out · top of the pipeline'
export const isTopBrief = (brief) => String(brief?.batch_label || '') === BRIEF_BATCH_TOP
/** The reader intent of the article, from the Intent of the Scenario. */
export const TIER_FOR_INTENT = { discovery: 'Problem', comparison: 'Buy', decision: 'Buy' }
export const BRIEF_PAGE_CHARS = 3000

/** Next free code with a prefix ("A" → "A12"), as the playbook numbers its rows. */
export function nextCode(rows, prefix, width = 3) {
  const max = list(rows).reduce((m, r) => {
    const code = str(r?.code)
    const n = Number(code.slice(prefix.length))
    return code.startsWith(prefix) && Number.isFinite(n) ? Math.max(m, n) : m
  }, 0)
  return `${prefix}${String(max + 1).padStart(width, '0')}`
}

/** The searches an action is aimed at, word for word, each once. */
export const actionSearches = (action) => uniq([...list(action?.spec?.searches), ...list(action?.searches)].map((q) => str(q).trim()).filter(Boolean)).slice(0, 8)

const pageBlock = (p) => `--- ${p.url}${p.runs ? ` (cited in ${p.runs} answers)` : ''}\n${p.ok && str(p.text).trim() ? short(str(p.text).replace(/\s+/g, ' ').trim(), BRIEF_PAGE_CHARS) : '(could not be read)'}`

/**
 * @param {object} o
 * @param {string} o.company
 * @param {object} o.action the row of `fo_actions` (type new_article)
 * @param {Array<{ code, name, topic_name, articles: string[] }>} o.pillars
 * @param {string[]} o.questions the prompts of the buyers, word for word
 * @param {Array<{ url, runs, ok, text }>} o.citedPages the pages ChatGPT cited where the searches ran, as read
 * @param {{ url, ok, text }} o.home the company's home page, as read
 */
export function buildBriefPrompt({ company = 'The company', action = {}, pillars = [], questions = [], citedPages = [], home = null, template = DEFAULT_SETTINGS.prompt_brief }) {
  const spec = action.spec || {}
  return fill(template, {
    company,
    action: [`${str(action.title)}`, str(action.what), ...list(spec.points).map((p) => `- ${p}`), `Found: ${str(action.why)}`].filter(Boolean).join('\n'),
    searches: actionSearches(action).map((q) => `- ${q}`).join('\n') || '(none)',
    questions: list(questions).map((q, i) => `${i + 1}. ${str(q).replace(/\s+/g, ' ').trim()}`).join('\n') || '(none)',
    cited_pages: list(citedPages).map(pageBlock).join('\n\n') || '(none was read)',
    own_page: home?.ok && str(home.text).trim() ? short(str(home.text).replace(/\s+/g, ' ').trim(), BRIEF_PAGE_CHARS) : `(the home page of ${company} could not be read)`,
    pillars: list(pillars).map((p) => `- ${p.code}: ${p.name}${p.topic_name ? ` (topic: ${p.topic_name})` : ''}${list(p.articles).length ? `. Articles it has: ${list(p.articles).slice(0, 12).join('; ')}` : ''}`).join('\n') || '(none)',
    types: BRIEF_TYPES.join(', '),
  })
}

/**
 * The reply as a brief: a pillar that exists (else the first), a type that exists (else by the title), 4 to 9
 * sections each with a heading. A reply with no title or fewer than 3 sections is refused.
 */
export function parseBrief(text, { pillars = [] } = {}) {
  const p = parseJsonReply(text)
  const title = short(str(p?.title).replace(/\s+/g, ' ').trim(), 160)
  const outline = list(p?.outline)
    .map((s) => ({ heading: short(str(s?.heading).replace(/\s+/g, ' ').trim(), 140), points: list(s?.points).map((x) => short(str(x).replace(/\s+/g, ' ').trim(), 400)).filter(Boolean).slice(0, 6) }))
    .filter((s) => s.heading)
    .slice(0, 9)
  if (!title || outline.length < 3) throw new Error('The brief came back incomplete. Try again.')
  const code = str(p?.pillar).trim().toUpperCase()
  const pillar = list(pillars).find((x) => str(x.code).toUpperCase() === code) || list(pillars)[0] || null
  const type = BRIEF_TYPES.includes(str(p?.article_type)) ? str(p.article_type) : /\b(best|vs|versus|alternatives?|compar\w*)\b/i.test(title) ? 'comparison' : 'howto'
  return {
    pillarCode: pillar ? pillar.code : '',
    title,
    primaryKeyword: short(str(p?.primary_keyword).replace(/\s+/g, ' ').trim().toLowerCase(), 80),
    type,
    angle: short(str(p?.angle).replace(/\s+/g, ' ').trim(), 500),
    outline,
  }
}

/** Pillar article and up to four live articles of the same pillar: the links the writer must include. */
export function briefLinks(pillar, groups) {
  const out = []
  if (pillar?.pillar_article_slug) out.push({ slug: pillar.pillar_article_slug, title: `${pillar.name} (pillar article)`, kind: 'pillar' })
  for (const g of list(groups).filter((x) => x.pillar_id === pillar?.id && x.status === 'live' && x.live_slug && x.live_slug !== pillar?.pillar_article_slug).slice(0, 4)) out.push({ slug: g.live_slug, title: g.name, kind: 'sibling' })
  return out
}

/**
 * The rows a brief is made of: the group of the content map, its prompts (the buyers' prompts as reader questions,
 * each carrying one of the searches as its keyword, so the writer covers every search) and the brief itself, a
 * draft the user reads, completes and marks ready in AEO Generation.
 */
export function briefRows({ companyId, action, brief, pillar, groups = [], prompts = [], questions = [], intent = 'discovery', codes = [], top = false }) {
  const tier = TIER_FOR_INTENT[intent] || 'Problem'
  const searches = actionSearches(action)
  const keyword = brief.primaryKeyword || str(searches[0]).toLowerCase()
  const others = searches.filter((q) => q.toLowerCase() !== keyword)
  const group = {
    company_id: companyId,
    pillar_id: pillar.id,
    code: nextCode(groups, str(pillar.code).slice(0, 1), 2),
    name: brief.title,
    page_type: 'supporting',
    status: 'new',
    primary_keyword: keyword,
    notes: short(`From Fan-Out ${list(codes).join(', ')}: ${str(action.title)}`, 300),
    sort: list(groups).length,
  }
  const first = Number(nextCode(prompts, 'R').slice(1))
  const asked = list(questions).map((q) => str(q).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 6)
  const n = Math.max(asked.length, Math.min(others.length, 6), 1)
  const promptRows = Array.from({ length: n }, (_, i) => ({
    company_id: companyId,
    code: `R${String(first + i).padStart(3, '0')}`,
    intent_tier: tier,
    prompt: asked[i] || others[i] || searches[0] || brief.title,
    keyword: str(others[i] || ''),
  }))
  const briefRow = {
    company_id: companyId,
    status: 'draft',
    title: brief.title,
    primary_keyword: keyword,
    article_type: brief.type,
    angle: brief.angle,
    outline: brief.outline,
    key_points: '',
    cta: defaultCta(tier),
    link_targets: briefLinks(pillar, groups),
    batch_label: top ? BRIEF_BATCH_TOP : BRIEF_BATCH,
  }
  return { group, prompts: promptRows, brief: briefRow }
}
