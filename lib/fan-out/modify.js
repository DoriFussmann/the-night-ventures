/**
 * Fan-Out › an action "upgrade an existing article" as a set of additions, reviewed in AEO Generation and sent to
 * the site as a pull request. Pure: what the AI is asked, how its reply is read, where each addition goes, and the
 * article as it would be.
 *
 * The rule (agreed 2026-12-17): a modification only ADDS. It is held here by construction, not by the prompt: the
 * AI never returns the article. It returns new blocks, each with the place it goes; the app inserts them between
 * the article's own lines. Nothing of the article passes through the AI on its way back, so no existing sentence,
 * heading, title or frontmatter field can change (`addOnly` checks it once more before anything is written).
 */
import { DEFAULT_SETTINGS, fill, parseJsonReply } from './core.js'

const str = (x) => (x == null ? '' : String(x))
const list = (x) => (Array.isArray(x) ? x : [])
const uniq = (xs) => [...new Set(xs)]
const short = (s, n) => (str(s).length > n ? `${str(s).slice(0, n - 1).trimEnd()}…` : str(s))
const norm = (s) => str(s).replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

/** What an addition is. */
export const ADD_KINDS = {
  section: 'A new section',
  table: 'A table',
  faq: 'Questions and answers',
  line: 'A line or short paragraph',
}
export const ADD_KIND_KEYS = Object.keys(ADD_KINDS)
/** Where an addition goes. */
export const ADD_PLACES = ['intro', 'section', 'new_section']
/** The most additions one modification holds. */
export const MAX_ADDITIONS = 5
/** The longest one addition may be, and a line. */
export const MAX_ADD_CHARS = 3000
export const MAX_LINE_CHARS = 600
/** How much of the article and of each cited page the AI is given. */
export const ARTICLE_CHARS = 40000
export const CITED_CHARS = 3000
/** Sections nothing is added to: their content is maintained by other tools (Where Things Stand) or sums the article up. */
export const PROTECTED_HEADINGS = ['where things stand', 'key takeaways']
/** A slug as it is written into a branch name. */
export const branchSlug = (slug) => str(slug).replace(/[^a-z0-9-]/gi, '').slice(0, 60)
/** The branch a modification is committed to on the site's repository. */
export const additionsBranchName = (slug, now = new Date()) => {
  const p = (n) => String(n).padStart(2, '0')
  return `additions/${now.getUTCFullYear()}-${p(now.getUTCMonth() + 1)}-${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}-${branchSlug(slug)}`
}

/** The slug of an article from its address: the last part of the path. */
export function slugOfUrl(url) {
  try {
    const parts = new URL(str(url)).pathname.split('/').filter(Boolean)
    return decodeURIComponent(parts[parts.length - 1] || '').toLowerCase().replace(/\.(html?|md)$/, '')
  } catch {
    return ''
  }
}

/** An action that can be sent: an open upgrade of an article whose page passed the low-risk rule. A string says why not. */
export function modifiable(action) {
  if (!action) return 'This action no longer exists. Reload the page.'
  if (action.type !== 'upgrade_article') return 'Only an action to upgrade an existing article can be sent as additions.'
  if (action.status !== 'open') return 'Reopen this action first.'
  if (!str(action.spec?.target_url || action.page)) return 'This action names no page.'
  if (action.spec?.risk?.verdict !== 'low') return 'This action has no low-risk check on its page. Work out the actions again first.'
  return ''
}

/* ---------- the article as sections ---------- */

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/
const HEAD = /^ {0,3}(#{2,3})\s+(.*?)\s*#*\s*$/
const MARK_START = /<!--\s*[A-Z][A-Z0-9-]*:START\s*-->/
const MARK_END = /<!--\s*[A-Z][A-Z0-9-]*:END\s*-->/

/**
 * Which lines are code: for each line, true when it is a fence line or inside a fenced block. A fence opens on
 * three or more backticks or tildes and closes only on a line of the same character, at least as long, with
 * nothing after it (so "~~~" does not close "```", and "```js" closes nothing). `closes` marks the closing
 * fence lines; `open` says a fence is left open at the end.
 */
export function fenceScan(lines) {
  const code = []
  const closes = []
  let cur = null
  lines.forEach((l, i) => {
    closes[i] = false
    if (cur) {
      code[i] = true
      const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(l)
      if (m && m[1][0] === cur.ch && m[1].length >= cur.len) { cur = null; closes[i] = true }
      return
    }
    const m = FENCE_OPEN.exec(l)
    // A backtick fence's info string cannot hold a backtick (that is inline code, not a fence).
    if (m && !(m[1][0] === '`' && m[2].includes('`'))) { cur = { ch: m[1][0], len: m[1].length }; code[i] = true; return }
    code[i] = false
  })
  return { code, closes, open: Boolean(cur) }
}

/** The heading of a protected section, whatever its article and closing punctuation ("The Key Takeaways:"). */
const protectedKey = (key) => PROTECTED_HEADINGS.includes(str(key).replace(/^the\s+/, '').replace(/[\s:.!?-]+$/, ''))

/**
 * The article's body as its introduction and its sections: every `##` heading, and every `###` under one. Line
 * numbers are those of `body.split('\n')`. A section runs to the next heading of its own level or above (a `##`
 * holds its `###` parts). `end` is its last line that holds text (trailing blank lines are not part of it), so an
 * addition placed "at the end" lands right under its last line. `ranges` are the blocks other tools maintain
 * (from a `<!-- …:START -->` line to its `<!-- …:END -->`): nothing is ever inserted inside one.
 * @returns {{ lines: string[], intro: { start: number, end: number, open: boolean }, ranges: Array<{ start: number, end: number }>, sections: Array<{ heading: string, key: string, level: number, line: number, end: number, last: number, protected: boolean, open: boolean }> }}
 */
export function outlineOf(body) {
  const lines = str(body).split('\n')
  const sections = []
  const { code, closes } = fenceScan(lines)
  for (let i = 0; i < lines.length; i += 1) {
    if (code[i]) continue
    const m = HEAD.exec(lines[i])
    if (m) sections.push({ heading: m[2].trim(), key: norm(m[2]), level: m[1].length, line: i })
  }
  const ranges = []
  for (let i = 0, start = -1; i < lines.length; i += 1) {
    if (start < 0 && MARK_START.test(lines[i])) start = i
    if (start >= 0 && MARK_END.test(lines[i])) { ranges.push({ start, end: i }); start = -1 }
    // A START with no END: everything from it on is left alone.
    if (start >= 0 && i === lines.length - 1) ranges.push({ start, end: i })
  }
  const lastText = (from, to) => { let e = to; while (e > from && !lines[e].trim()) e -= 1; return e }
  // The last line with text is code and not the fence that closes it: an addition under it would land in the code.
  const endsInCode = (e) => Boolean(code[e]) && !closes[e]
  sections.forEach((s, i) => {
    const next = sections.slice(i + 1).find((x) => x.level <= s.level)
    s.last = (next?.line ?? lines.length) - 1
    // A maintained block that opens in this section and runs on into the next belongs to the next: the section stops above it.
    const crossing = ranges.find((r) => r.start > s.line && r.start <= s.last && r.end > s.last)
    if (crossing) s.last = crossing.start - 1
    s.end = lastText(s.line, s.last)
    const text = lines.slice(s.line, s.last + 1).join('\n')
    s.protected = protectedKey(s.key) || /<!--/.test(text) || ranges.some((r) => r.start <= s.last && r.end >= s.line)
    s.open = endsInCode(s.end)
  })
  // A part of a protected section is protected with it.
  for (const s of sections) if (s.level === 3) { const parent = [...sections].reverse().find((x) => x.level === 2 && x.line < s.line); if (parent?.protected) s.protected = true }
  // The introduction stops at the first heading, or at a maintained block that opens above it.
  const introLast = Math.min(sections[0]?.line ?? lines.length, ...ranges.map((r) => r.start)) - 1
  const introEnd = introLast < 0 ? -1 : lastText(0, introLast)
  return { lines, intro: { start: 0, end: introEnd, open: introEnd >= 0 && endsInCode(introEnd) }, ranges, sections }
}

/** The headings the AI may name as a place, in order: every section that is not protected; a `###` part is shown under its `##`. */
export const anchorsOf = (body) => outlineOf(body).sections.filter((s) => !s.protected && !s.open).map((s) => (s.level === 3 ? `  - ${s.heading} (a part of the section above)` : `- ${s.heading}`))

/* ---------- one addition ---------- */

/** Why a text may not go into an article as it is: HTML, a comment, or a link that is not a web address. '' when fine. */
function proseIssue(text) {
  const t = str(text)
  if (/<!--|-->/.test(t)) return 'Its text carries an HTML comment.'
  if (/<[a-zA-Z/!?]/.test(t)) return 'Its text carries HTML: plain Markdown only.'
  for (const m of t.matchAll(/\]\(\s*<?([^)\s>]*)/g)) {
    const target = m[1]
    if (/&#|&[a-z]+;/i.test(target)) return 'A link in it is written with character codes.'
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^(https?|mailto):/i.test(target)) return 'A link in it is not a web address.'
  }
  if (/javascript\s*:/i.test(t.replace(/&[#\w]+;/g, ''))) return 'A link in it is not a web address.'
  return ''
}

const clean = (md) => str(md).replace(/\r\n?/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, '')

/**
 * One addition as it will be used, or why it is refused. Checks only what does not depend on the article: its kind,
 * its place, its text. `fit` (below) checks it against an article.
 * @returns {{ ok: true, add: object } | { ok: false, reason: string }}
 */
export function checkAddition(raw) {
  const kind = ADD_KIND_KEYS.includes(str(raw?.kind)) ? str(raw.kind) : ''
  const place = ADD_PLACES.includes(str(raw?.place)) ? str(raw.place) : ''
  const markdown = clean(raw?.markdown)
  const heading = str(raw?.heading).replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim()
  const anchor = str(raw?.anchor).replace(/^\s*-\s+/, '').replace(/^#+\s*/, '').replace(/\s*\(a part of the section above\)\s*$/, '').replace(/\s+/g, ' ').trim()
  if (!kind) return { ok: false, reason: 'It has no kind (section, table, faq or line).' }
  if (!place) return { ok: false, reason: 'It has no place.' }
  if (!markdown) return { ok: false, reason: 'It is empty.' }
  if (markdown.length > MAX_ADD_CHARS) return { ok: false, reason: `It is longer than ${MAX_ADD_CHARS} characters.` }
  if (kind === 'line' && markdown.length > MAX_LINE_CHARS) return { ok: false, reason: `A line is at most ${MAX_LINE_CHARS} characters.` }
  // A block brings no heading of the article's own levels and nothing the site, a tool or the page reads as
  // structure: no HTML at all, no comment, no rule or setext underline, no link definition, no open code fence.
  const mdLines = markdown.split('\n')
  if (/^[ \t]/.test(mdLines[0])) return { ok: false, reason: 'Its first line is indented.' }
  const scan = fenceScan(mdLines)
  if (scan.open) return { ok: false, reason: 'A code fence in it is left open.' }
  const prose = mdLines.filter((_, i) => !scan.code[i])
  for (const l of prose) {
    if (/^ {0,3}#{1,2}(\s|$)/.test(l)) return { ok: false, reason: 'Its text carries a # or ## heading: a new section gives its heading apart; inside, use ### at most.' }
    if (/^ {0,3}(-[ \t-]*|=+|_[ \t_]*|\*[ \t*]*)$/.test(l) && l.trim().length > 1 && !/^ {0,3}[-*_]\s+\S/.test(l)) return { ok: false, reason: 'Its text carries a "---" or "===" line.' }
    if (/^ {0,3}\[[^\]]+\]:/.test(l)) return { ok: false, reason: 'Its text carries a link definition.' }
    if (/^(import|export)\s/.test(l)) return { ok: false, reason: 'Its text carries a line the site would read as code.' }
  }
  const text = prose.join('\n')
  const htmlIssue = proseIssue(text)
  if (htmlIssue) return { ok: false, reason: htmlIssue }
  if (kind === 'table' && !/^\s*\|.*\|\s*$/m.test(markdown)) return { ok: false, reason: 'A table has no table in it.' }
  if (place === 'new_section' && !heading) return { ok: false, reason: 'A new section has no heading.' }
  if (place === 'new_section' && (/[\n\r#<>`\[\]]/.test(str(raw?.heading).replace(/^#+\s*/, '').trim()) || proseIssue(heading))) return { ok: false, reason: 'Its heading carries characters a heading cannot have.' }
  if (place === 'new_section' && heading.length > 140) return { ok: false, reason: 'Its heading is longer than 140 characters.' }
  if (place === 'section' && !anchor) return { ok: false, reason: 'It does not say which section it goes in.' }
  if (place === 'intro' && kind !== 'line') return { ok: false, reason: 'Only a line goes in the introduction.' }
  return {
    ok: true,
    add: {
      id: str(raw?.id) || '',
      kind,
      place,
      anchor: place === 'intro' ? '' : anchor,
      heading: place === 'new_section' ? heading : '',
      markdown,
      why: short(str(raw?.why).replace(/\s+/g, ' ').trim(), 300),
      serves: uniq(list(raw?.serves).map((q) => str(q).replace(/\s+/g, ' ').trim()).filter(Boolean)).slice(0, 4),
      on: raw?.on !== false,
    },
  }
}

/**
 * Where one checked addition goes in an article: the line it is inserted before, and its lines. Refused when its
 * section is gone or protected, when a new section's heading is already a heading of the article, or when its
 * text is already in the article.
 */
export function fit(add, outline) {
  const { lines, intro, sections } = outline
  const whole = norm(lines.join('\n'))
  if (norm(add.markdown).length >= 20 && whole.includes(norm(add.markdown))) return { ok: false, reason: 'The article already says this.' }
  // A heading named as a place: the `##` with that name, else the `###`. A name the article uses twice is no place.
  const find = (h, level = 0) => {
    const hits = sections.filter((s) => s.key === norm(h))
    const top = hits.filter((s) => s.level === 2)
    const pool = level ? hits.filter((s) => s.level === level) : top.length ? top : hits
    return pool.length === 1 ? pool[0] : pool.length ? { twice: true, heading: pool[0].heading } : null
  }
  const LIST = /^\s*([-*+]|\d+[.)])\s/
  /** The place as an answer: never inside a block another tool maintains, never a list joined onto a list. */
  const place = (at, block, { movable = false } = {}) => {
    const r = outline.ranges.find((x) => at > x.start && at <= x.end)
    if (r && !movable) return { ok: false, reason: 'That place is inside a block another tool maintains.' }
    const to = r ? r.start : at
    let prev = to - 1
    while (prev >= 0 && !lines[prev].trim()) prev -= 1
    if (prev >= 0 && (LIST.test(lines[prev]) || /^(\s{2,}|\t)\S/.test(lines[prev])) && LIST.test(block[0])) return { ok: false, reason: 'It starts with a list right under a list of the article: the two would become one. Open it with a sentence.' }
    let next = to
    while (next < lines.length && !lines[next].trim()) next += 1
    if (next < lines.length && LIST.test(lines[next]) && LIST.test(block[block.length - 1])) return { ok: false, reason: 'It ends with a list right above a list of the article: the two would become one.' }
    return { ok: true, at: to, block }
  }
  const usable = (s, what) => (s.twice ? `The article has more than one section "${s.heading}".` : s.protected ? `Nothing is ${what} "${s.heading}".` : s.open ? `The section "${s.heading}" ends inside a code block.` : '')
  if (add.place === 'intro') {
    if (intro.end < 0 || !lines.slice(0, intro.end + 1).some((l) => l.trim())) return { ok: false, reason: 'The article has no introduction to add a line to.' }
    if (intro.open) return { ok: false, reason: 'The introduction ends inside a code block.' }
    return place(intro.end + 1, add.markdown.split('\n'))
  }
  if (add.place === 'section') {
    const s = find(add.anchor)
    if (!s) return { ok: false, reason: `The article has no section "${add.anchor}".` }
    const no = usable(s, 'added to')
    if (no) return { ok: false, reason: no }
    return place(s.end + 1, add.markdown.split('\n'))
  }
  if (sections.some((s) => s.key === norm(add.heading))) return { ok: false, reason: `The article already has a section "${add.heading}".` }
  const block = [`## ${add.heading}`, '', ...add.markdown.split('\n')]
  if (add.anchor) {
    const s = find(add.anchor, 2)
    if (!s) return { ok: false, reason: `The article has no ## section "${add.anchor}" to place it after.` }
    const no = usable(s, 'placed after')
    if (no) return { ok: false, reason: no }
    return place(s.end + 1, block)
  }
  // No place named: before the first protected section (Where Things Stand, Key Takeaways), else at the end.
  const firstProtected = sections.find((s) => s.level === 2 && s.protected)
  if (firstProtected) return place(firstProtected.line, block, { movable: true })
  const tops = sections.filter((s) => s.level === 2)
  const lastTop = tops[tops.length - 1]
  if (lastTop ? lastTop.open : intro.open) return { ok: false, reason: 'The article ends inside a code block.' }
  return place((lastTop ? lastTop.end : intro.end) + 1, block)
}

/**
 * The article's body with the additions that are on, each in its place. Additions never touch a line of the
 * article: each is inserted between two of its lines, with a blank line on each side.
 * @returns {{ body: string, applied: Array<{ id, at, lines }>, refused: Array<{ id, reason }>, marks: Array<{ from, to, id }> }}
 *   `marks`: the line ranges of the new body that are additions (for the preview).
 */
export function applyAdditions(body, additions) {
  const outline = outlineOf(body)
  const refused = []
  const placed = []
  const headings = new Set()
  list(additions).filter((a) => a && a.on !== false).forEach((raw, i) => {
    const c = checkAddition(raw)
    const id = str(raw?.id) || `a${i + 1}`
    if (placed.length >= MAX_ADDITIONS) { refused.push({ id, reason: `At most ${MAX_ADDITIONS} additions go into one article at a time.` }); return }
    if (!c.ok) { refused.push({ id, reason: c.reason }); return }
    const f = fit(c.add, outline)
    if (!f.ok) { refused.push({ id, reason: f.reason }); return }
    // Two new sections of one pass never carry the same heading.
    if (c.add.place === 'new_section') {
      if (headings.has(norm(c.add.heading))) { refused.push({ id, reason: `Another addition already makes a section "${c.add.heading}".` }); return }
      headings.add(norm(c.add.heading))
    }
    placed.push({ id, at: f.at, block: f.block, order: i })
  })
  placed.sort((a, b) => a.at - b.at || a.order - b.order)
  const src = outline.lines
  const out = []
  const marks = []
  const applied = []
  let p = 0
  const blank = () => out.length > 0 && out[out.length - 1].trim() === ''
  for (let i = 0; i <= src.length; i += 1) {
    while (p < placed.length && placed[p].at === i) {
      const a = placed[p]
      if (out.length && !blank()) out.push('')
      const from = out.length
      out.push(...a.block)
      marks.push({ from, to: out.length - 1, id: a.id })
      applied.push({ id: a.id, at: a.at, lines: a.block.length })
      // A blank line after it, unless the article's next line is already one (or the article ends here).
      if (i < src.length && src[i].trim() !== '') out.push('')
      p += 1
    }
    if (i < src.length) out.push(src[i])
  }
  return { body: out.join('\n'), applied, refused, marks }
}

/**
 * True when `next` is `original` with lines added and nothing else: every line of the original is in `next`, whole,
 * in the same order. The last check before a file is written.
 */
export function addOnly(original, next) {
  const a = str(original).split('\n')
  const b = str(next).split('\n')
  let i = 0
  for (const line of b) if (i < a.length && line === a[i]) i += 1
  return i === a.length
}

/**
 * The article file with the additions: the frontmatter as it is (only `updatedDate` is set to `isoDate`), the body
 * with the additions. `raw` is the file as it is on the site; `body` its body as parsed from it.
 * @returns {{ ok: boolean, content: string, body: string, applied: object[], refused: object[], error?: string }}
 */
export function modifiedFile(raw, body, additions, { isoDate = '', bumpDate = (x) => x } = {}) {
  const source = str(raw)
  const was = str(body)
  if (!was.trim()) return { ok: false, content: source, body: was, applied: [], refused: [], error: 'The article has no text.' }
  if (/\r/.test(source)) return { ok: false, content: source, body: was, applied: [], refused: [], error: 'The article uses Windows line endings. Save it with plain line endings first.' }
  if (!source.endsWith(was)) return { ok: false, content: source, body: was, applied: [], refused: [], error: 'The article could not be read as frontmatter and text.' }
  const head = source.slice(0, source.length - was.length)
  const made = applyAdditions(was, additions)
  if (!made.applied.length) return { ok: false, content: source, body: was, applied: [], refused: made.refused, error: made.refused[0]?.reason || 'There is nothing to add.' }
  if (!addOnly(was, made.body)) return { ok: false, content: source, body: was, applied: [], refused: made.refused, error: 'The additions would change the existing text. Nothing was written.' }
  const content = `${bumpDate(head, isoDate)}${made.body}`
  return { ok: true, content, body: made.body, applied: made.applied, refused: made.refused }
}

/* ---------- the request and its reply ---------- */

const pageBlock = (p) => `--- ${p.url}${p.runs ? ` (cited in ${p.runs} answers)` : ''}\n${p.ok && str(p.text).trim() ? short(str(p.text).replace(/\s+/g, ' ').trim(), CITED_CHARS) : '(could not be read)'}`
/** The searches an action is aimed at, word for word, each once. */
export const modifySearches = (action) => uniq([...list(action?.spec?.searches), ...list(action?.searches)].map((q) => str(q).trim()).filter(Boolean)).slice(0, 8)

/**
 * @param {object} o
 * @param {string} o.company
 * @param {object} o.action the row of `fo_actions` (type upgrade_article)
 * @param {{ title: string, url: string, body: string }} o.article the article as it is on the site
 * @param {Array<{ url, runs, ok, text }>} o.citedPages the pages ChatGPT cited instead, as read
 */
export function buildModifyPrompt({ company = 'The company', action = {}, article = {}, citedPages = [], template = DEFAULT_SETTINGS.prompt_modify }) {
  const spec = action.spec || {}
  const found = [
    str(action.title),
    str(action.what),
    ...list(spec.points).map((p) => `- ${p}`),
    `Found: ${str(action.why)}`,
    ...list(spec.rule).map((t) => `Rule: ${t}`),
    ...list(spec.lacks).map((t) => `The cited pages have, and this article lacks: ${t}`),
    ...list(spec.notes).map((t) => `Note: ${t}`),
    ...list(spec.quotes).map((t) => `Quoted from the pages read: "${t}"`),
  ].filter((x) => str(x).trim() && x !== 'Found: ')
  return fill(template, {
    company,
    action: found.join('\n'),
    searches: modifySearches(action).map((q) => `- ${q}`).join('\n') || '(none)',
    title: str(article.title) || '(no title)',
    url: str(article.url) || '(no address)',
    sections: anchorsOf(article.body).join('\n') || '(the article has no sections)',
    article: str(article.body).length > ARTICLE_CHARS ? `${str(article.body).slice(0, ARTICLE_CHARS)}\n(the article goes on: only its first part is shown; add nothing its later sections, listed above, may already cover)` : str(article.body),
    cited_pages: list(citedPages).map(pageBlock).join('\n\n') || '(none was read)',
    max: String(MAX_ADDITIONS),
  })
}

/**
 * The reply as additions, each checked and fitted to the article; those that do not fit are returned apart with
 * the reason. A reply with no usable addition is refused.
 * @returns {{ additions: object[], refused: Array<{ kind, heading, reason }> }}
 */
export function parseModify(text, { body = '' } = {}) {
  const p = parseJsonReply(text)
  const outline = outlineOf(body)
  const additions = []
  const refused = []
  const seen = new Set()
  for (const raw of list(p?.additions).slice(0, MAX_ADDITIONS * 2)) {
    const no = (reason) => refused.push({ kind: str(raw?.kind), heading: str(raw?.heading || raw?.anchor), reason })
    const c = checkAddition({ ...raw, id: '' })
    if (!c.ok) { no(c.reason); continue }
    const f = fit(c.add, outline)
    if (!f.ok) { no(f.reason); continue }
    const key = `${c.add.place}:${norm(c.add.heading || c.add.anchor)}:${norm(c.add.markdown).slice(0, 80)}`
    if (seen.has(key) || (c.add.place === 'new_section' && additions.some((a) => a.place === 'new_section' && norm(a.heading) === norm(c.add.heading)))) { no('The same addition twice.'); continue }
    seen.add(key)
    if (additions.length >= MAX_ADDITIONS) { no(`More than ${MAX_ADDITIONS} additions.`); continue }
    additions.push({ ...c.add, id: `a${additions.length + 1}`, on: true })
  }
  if (!additions.length) throw new Error(refused.length ? `No addition could be placed: ${refused[0].reason}` : 'The reply held no addition. Try again.')
  return { additions, refused }
}

/* ---------- as shown ---------- */

/** Where an addition goes, in words. */
export function placeLine(add) {
  if (add.place === 'intro') return 'At the end of the introduction'
  if (add.place === 'section') return `At the end of the section "${add.anchor}"`
  return add.anchor ? `A new section "${add.heading}", after "${add.anchor}"` : `A new section "${add.heading}", before the closing sections`
}

/** A modification as Markdown: what it is, where each addition goes and its text. For the download and for a person who makes the change by hand. */
export function modificationMarkdown(mod) {
  const src = mod?.source || {}
  const out = [`# Additions to: ${str(mod?.title) || str(mod?.slug)}`, '']
  if (mod?.url) out.push(`- **Article:** ${mod.url}`)
  out.push(`- **Status:** ${mod?.status === 'sent' ? `${mod.source?.published_at ? 'published to the site' : 'on GitHub, not live yet'}${mod.pr_url ? ` (${mod.pr_url})` : ''}` : mod?.status === 'discarded' ? 'discarded' : 'draft'}`)
  if (src.action_title) out.push(`- **From Fan-Out:** ${src.action_title}${list(src.codes).length ? ` (${src.codes.join(', ')})` : ''}`)
  if (src.why) out.push(`- **Why:** ${src.why}`)
  if (list(src.searches).length) out.push('- **Searches it is aimed at (word for word):**', ...src.searches.map((q) => `  - \`${q}\``))
  out.push('', 'Only additions: nothing of the article is rewritten, removed, retitled or moved.', '')
  list(mod?.additions).forEach((a, i) => {
    out.push(`## ${i + 1}. ${ADD_KINDS[a.kind] || a.kind}${a.on === false ? ' (left out)' : ''}`, '')
    out.push(`- **Where:** ${placeLine(a)}`)
    if (a.why) out.push(`- **Why:** ${a.why}`)
    if (list(a.serves).length) out.push(`- **Answers:** ${a.serves.map((q) => `\`${q}\``).join(', ')}`)
    out.push('', '```markdown', ...(a.place === 'new_section' ? [`## ${a.heading}`, ''] : []), a.markdown, '```', '')
  })
  return out.join('\n').trim() + '\n'
}

/** The row saved for a modification, and what the action keeps of it. */
export function modificationRow({ companyId, action, article, additions, codes = [] }) {
  return {
    company_id: companyId,
    action_id: action.id,
    slug: str(article.slug),
    path: str(article.path),
    url: str(article.url),
    title: short(str(article.title) || str(article.slug), 200),
    status: 'draft',
    additions,
    base_body: str(article.body),
    base_sha: str(article.sha),
    source: {
      action_title: short(str(action.title), 200),
      what: short(str(action.what), 600),
      why: short(str(action.why), 600),
      searches: modifySearches(action),
      codes: uniq(list(codes).map(str).filter(Boolean)).sort(),
    },
  }
}
