// Fan-Out Engine: one Scenario and one of its Runs as a Markdown document, steps 1 to 6.
// Everything in it is what the page shows: the app's counts as counted, the AI's lines marked as estimates.

import { FORM_LABELS, INTENTS, cleanName, PERSONAS, PERSONA_SETS, STAGES, STYLE_BY_KEY, TYPE_ORDER, isNewFormat, legacySituationText, personasOf, promptLabel, sortPrompts } from './core.js'
import { ACTION_KINDS, OTHERS_FACTS_NOTE, actionCodes, evidenceLine, groupActions } from './actions.js'
import { ACTION_TYPES, HOW, RESULTS, RULINGS, SEARCH_KINDS, SEARCH_KIND_KEYS, SEARCH_NOTE, asksIfOurs, byPersona, funnelLines, kindOf, kindOfResult, readingCurrent, readingKind, styleLine, unitTitle } from './results.js'
import { RUNGS, RUNG_KEYS, ladderLine } from './ladder.js'
import { RUNG_NOTE, VERDICT_LABELS, actionsOfRung, summaryOf } from './diagnosis.js'
import { MENTION_LABELS, brandKey } from './score.js'
import { compareRuns } from './compare.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const day = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : '')
const cell = (v) => str(v).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')
const table = (head, rows) => (rows.length ? [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n') : '')
const share = (v) => (v ? `${v.pct}% ±${v.margin} (${v.x} of ${v.n})` : '–')
const signed = (n) => `${n > 0 ? '+' : ''}${n}`
const runName = (run, baselineId) => (run.legacy ? 'Earlier runs' : run.id === baselineId ? 'Baseline' : run.mini ? `Mini run ${run.seq}` : `Run ${run.seq}`)

/** A file name for the report: "fan-out-F001-baseline-2026-11-27.md". */
export function reportFileName(situation, run, baselineId) {
  const name = runName(run, baselineId).toLowerCase().replace(/[^a-z0-9]+/g, '-')
  return `fan-out-${str(situation.code) || 'scenario'}-${name}-${day(run.started_at) || 'run'}.md`
}

const pageLine = (p, of) => `${p.url || p.domain} (${p.runs} of ${of})`

/** What ChatGPT searched, as a table (a `searchRecord`), with the line that says what the counts are over. */
function searchTable(rec, max) {
  const themes = list(rec?.themes)
  if (!themes.length) return 'ChatGPT ran no web search in these answers.'
  const of = (v, t) => (rec.hasOwn ? `${v} of ${t.answers}` : '–')
  const rows = themes.slice(0, max).map((t) => [`\`${str(t.query).replace(/`/g, "'")}\`${t.wordings.length > 1 ? ` (${t.wordings.length} wordings)` : ''}`, SEARCH_KINDS[t.kind]?.label || t.kind, t.answers, of(t.retrieved, t), of(t.cited, t), of(t.named, t)])
  return [
    table(['Search', 'Kind', 'Answers', 'Page retrieved', 'Page cited', 'You named'], rows),
    themes.length > max ? `\nAnd ${themes.length - max} more searches, each in fewer answers.` : '',
    `\n${SEARCH_NOTE}`,
  ].join('\n')
}

/** The answer to "should the company have been named here?" for a persona, as one line. */
function gateLine(r) {
  const who = r.own?.name || 'the company'
  const q = `- **Should ${who} have been named here?**`
  if (r.gate?.verdict === 'not_ours') return `${q} No, this is not something ${who} offers (decided ${day(r.gate.decided_at)}). Reason: ${r.gate.reason}`
  if (r.gate?.verdict === 'ours') return `${q} Yes, it should have been (decided ${day(r.gate.decided_at)}).`
  return `${q} Not answered, so it counts as yes.`
}

const tick = (v) => `\`${str(v).replace(/`/g, "'")}\``

/** The summary table of a persona (CEO, 2026-12-15) and its ladder, as Markdown lines. */
function summaryLines(r, saved) {
  const s = summaryOf(r, saved)
  if (!s) return []
  const pages = (x) => list(x?.pages).slice(0, 6).map((p) => `${p.url} (${p.runs})`).join(', ')
  const out = ['', table(['Persona', 'Mentioned', 'Recommended', 'Listed', 'Qualified', 'First named', 'Retrieved', 'Cited', 'Top rival'], [[
    `${s.label}${s.set ? ` (${PERSONA_SETS[s.set]?.label || s.set})` : ''}`,
    `${s.mentioned.x} of ${s.mentioned.n} (${s.mentioned.pct}%)`,
    s.labels ? s.labels.recommended : '–', s.labels ? s.labels.listed : '–', s.labels ? s.labels.qualified : '–',
    s.first,
    `${s.retrieved.answers} of ${s.n}, ${s.retrieved.pages.length} ${s.retrieved.pages.length === 1 ? 'page' : 'pages'}`,
    `${s.cited.answers} of ${s.n}, ${s.cited.pages.length} ${s.cited.pages.length === 1 ? 'page' : 'pages'}`,
    s.rival ? `${s.rival.name} (${s.rival.answers})` : '–',
  ]]), '']
  if (s.retrieved.pages.length) out.push(`- **Pages retrieved (answers):** ${pages(s.retrieved)}`)
  if (s.cited.pages.length) out.push(`- **Pages cited (answers):** ${pages(s.cited)}`)
  const l = s.ladder || r.ladder
  if (l?.counts) out.push(`- **The ladder** (answers on each rung; a rung with ${Math.ceil(s.n / 3)} or more is active and diagnosed): ${RUNG_KEYS.filter((k) => l.counts[k]).map((k) => `${RUNGS[k].label} ${l.counts[k]}${list(l.active).includes(k) ? ' (active)' : ''}`).join(' · ') || 'no answer'}`)
  return out
}

/** The active rungs of a persona: the reasons with their verdicts and evidence, and the recommendations made from them. */
function rungLines(r, saved, actions) {
  const a = saved?.analysis?.kind === 'diagnosis' ? saved.analysis : null
  if (!a) return readingKind(r) ? ['- *Not diagnosed yet.*'] : []
  const out = []
  for (const k of RUNG_KEYS) {
    const x = a.rungs?.[k]
    if (!x?.answers) continue
    if (!x.active) {
      if (RUNG_NOTE[k] && x.answers >= Math.ceil(r.runs / 3)) out.push(`- **${RUNGS[k].label}** (${x.answers} of ${r.runs}): ${RUNG_NOTE[k]}`)
      continue
    }
    out.push('', `##### ${RUNGS[k].label}: ${x.answers} of ${r.runs} answers`, '')
    const searches = list(x.facts?.searches)
    if (searches.length) out.push(`Searches in 3 or more of these answers: ${searches.map((t) => tick(t.query)).join(', ')}`, '')
    out.push(table(['Reason', 'Verdict', 'Why', 'By'], list(x.reasons).map((y) => [`${y.key} · ${y.label}`, VERDICT_LABELS[y.verdict] || y.verdict, `${y.why}${y.page ? ` (${y.page})` : ''}${list(y.items).length ? ` Items: ${y.items.map((i) => i.text).join('; ')}` : ''}${y.quote ? ` "${y.quote}"` : ''}`, y.by === 'ai' ? 'AI estimate' : 'the app'])), '')
    if (list(x.lessons).length) out.push('Why you win (AI estimate):', ...x.lessons.map((l) => `- ${l.lesson}`), '')
    const recs = actionsOfRung(actions, saved.id, k)
    out.push(recs.length ? `Recommendations: ${recs.map((y) => `${y.title} (${ACTION_KINDS[y.type]?.label || y.type}${y.spec?.optional && !y.spec?.accepted ? ', optional' : ''}; ${STATUS(y)})`).join('; ')}` : 'Recommendations: none from this rung.', '')
  }
  if (a.incomplete || a.over_budget) out.push(`- *Some checks or readings were skipped (${a.skipped?.cap ? 'monthly cap reached' : 'the pass reached its budget'}): the next pass diagnoses this persona again.*`)
  return out
}

/** One result (a persona, or one prompt): the app's counts, then the AI's estimate when the pages were read. */
function promptBlock(r, saved, actions) {
  const kind = kindOfResult(r)
  const quoted = r.persona
    ? r.prompts.map((p) => `> **${p.style ? STYLE_BY_KEY[p.style].label : 'Your own'}:** ${p.text.replace(/\s*\n\s*/g, ' ')}`).join('\n>\n')
    : `> ${r.text.replace(/\s*\n\s*/g, ' ')}`
  // A persona is headed by its ladder; a prompt of an earlier format by its kind of result, as before.
  const head = r.persona && r.own && r.ladder ? ladderLine(r.ladder) || `${r.runs} answers` : RESULTS[kind]
  const out = [`#### ${unitTitle(r)}: ${head}`, '', quoted, '']
  if (r.persona && r.own) out.push(...summaryLines(r, saved), '')
  if (r.persona && asksIfOurs(r)) out.push(gateLine(r))
  if (r.persona && styleLine(r)) out.push(`- **You were named, by wording:** ${styleLine(r)}`)
  if (r.persona && list(r.byStyle).length) out.push('', table(['Writing style', 'You named', 'Named most', 'Your page retrieved', 'Your page cited'], [
    ...r.byStyle.map((b) => [STYLE_BY_KEY[b.style]?.label || b.style, b.x == null ? '–' : `${b.x} of ${b.n}`, b.top ? `${b.top.own ? 'You' : b.top.name} (${b.top.runs} of ${b.n})` : 'No company', b.x == null ? '–' : `${b.found} of ${b.n}`, b.x == null ? '–' : `${b.cited} of ${b.n}`]),
    ['All prompts', r.own ? `${r.own.x} of ${r.runs}` : '–', '', r.reach?.hasOwn ? `${r.reach.found.x} of ${r.runs}` : '–', r.reach?.hasOwn ? `${r.reach.cited.x} of ${r.runs}` : '–'],
  ]), '')
  if (r.persona && r.searchRecord) out.push('- **What ChatGPT searched**, over the answers of this persona:', '', searchTable(r.searchRecord, 12), '')
  if (r.angle) out.push(`- **Angle${r.angleNo ? ` ${r.angleNo}` : ''}:** ${r.angle}`)
  if (r.pair) out.push(`- **Same question, ${r.pair.form === 'bare' ? 'bare' : 'with context'} (${r.pair.label}):** you were named in ${r.pair.x} of ${r.pair.n} answers`)
  if (r.verdict === 'none') {
    out.push(r.onlyAside ? `- **Result:** ChatGPT named companies in ${r.namesAny} of ${r.runs} answers, but only ones you set aside: nothing to do.` : `- **Result:** ChatGPT named a company in ${r.namesAny} of ${r.runs} answers. It does not answer this prompt by recommending companies: nothing to do.`)
    return out.join('\n')
  }
  const top = r.ranking.filter((x) => !x.ignored).slice(0, 3)
  const aside = r.ranking.filter((x) => x.ignored)
  out.push(`- **Named most:** ${top.map((x) => `${x.rank}. ${x.name}${x.own ? ' (you)' : ''} (${x.runs} of ${r.runs})`).join(', ')}${r.own && !top.some((x) => x.own) ? `. You: ${r.own.x} of ${r.runs}` : ''}${aside.length ? `. Also named, set aside by you: ${aside.map((x) => `${x.name} (${x.runs})`).join(', ')}` : ''}`)
  if (!r.persona && kind === 'close') out.push(`- **Result:** a close call. The brand named most leads you by ${r.lead} of ${r.runs} answers, no more than chance produces at this number of answers. Nothing is read and no action is proposed.`)
  out.push(`- **Searched the web:** ${r.searched} of ${r.runs} answers`)
  const a = saved?.analysis || {}
  const unread = list(saved?.pages).filter((p) => !p.ok)
  if (r.persona && r.own) out.push(...rungLines(r, saved, actions))
  else if (r.verdict === 'first') {
    out.push(`- **Your pages ChatGPT cited:** ${r.ownCited.length ? r.ownCited.slice(0, 4).map((p) => pageLine(p, r.own.x)).join(', ') : 'none: it named you from what it already knew'}`)
    if (list(r.ownQuotes).length) out.push('- **How ChatGPT described you:**', ...r.ownQuotes.map((q) => `  - "${q}"`))
    if (saved) {
      if (a.fit) out.push(`- **What works (AI estimate):** ${a.fit}`)
      for (const l of list(a.lessons)) out.push(`  - ${l.lesson} ${l.evidence}`)
    } else out.push('- *The pages were not read.*')
  } else {
    const how = Object.fromEntries(list(saved?.how).map((h) => [h.name, h]))
    const why = Object.fromEntries(list(a.rivals).map((x) => [x.name, x.why]))
    out.push('- **Named more than you:**')
    for (const x of r.above) {
      const pages = list(how[x.name]?.pages).length ? how[x.name].pages : x.pages
      out.push(`  - **${x.name}:** ${x.runs} of ${r.runs} answers.${how[x.name] ? ` ${HOW[how[x.name].how]}.` : ''}${pages.length ? ` ${pages.slice(0, 3).map((p) => p.url || p.domain).join(', ')}` : ''}${why[x.name] ? ` Why (AI estimate): ${why[x.name]}` : ''}`, ...list(x.quotes).slice(0, 2).map((q) => `    - ChatGPT: "${q}"`))
    }
    if (kind === 'gap' && list(r.ownVoice?.reservations).length) out.push('- **What ChatGPT says about you**, where it does name you in this Run:', ...r.ownVoice.reservations.map((q) => `  - "${q}"`))
    const lines = funnelLines(r)
    if (lines.length) out.push(`- **How far your pages got**, in the ${r.missed} answers that do not name you:`, ...lines.map((l) => `  - ${l}`))
    const searches = r.searchRecord ? [] : r.searchesMissed.length ? r.searchesMissed : r.searchesNamed
    if (searches.length) out.push('- **What ChatGPT searched:**', ...searches.slice(0, 8).map((q) => `  - \`${str(q.q).replace(/`/g, "'")}\` · in ${q.runs} answers${q.variants > 1 ? `, ${q.variants} wordings` : ''}`))
    if (!r.persona && kind === 'close') return out.join('\n')
    // Personas get no kind of action: their readings propose none (a later step).
    if (r.ruling && !r.persona) out.push(`- **Kind of action (the app's ruling):** ${RULINGS[r.ruling]}`)
    if (saved) {
      if (list(a.need).length) out.push('- **What you need to have (AI estimate):**', ...a.need.map((l) => `  - ${l}`))
      out.push(list(a.fromWins).length ? '- **From what already works (AI estimate):**' : '- **From what already works:** no lesson from the prompts you win fits this one.', ...list(a.fromWins).map((w) => `  - ${w.how} (lesson${w.source ? ` from ${w.source}` : ''}: ${w.lesson}${w.search ? ` It answers the search "${w.search}".` : ''})`))
      if (actions.length) out.push('- **Actions:**', ...actions.map((x) => `  - ${ACTION_TYPES[x.type]?.label || x.type}: ${x.title}${x.status === 'done' ? ' (done)' : x.status === 'dismissed' ? ' (dismissed)' : ''}`))
    } else if (!r.persona) out.push('- *The pages were not read.*')
  }
  if (unread.length) out.push(`- **Pages that could not be read:** ${unread.map((p) => `${p.url || p.domain} (${p.error})`).join('; ')}`)
  return out.join('\n')
}

const POINTS = { new_article: 'What to cover', upgrade_article: 'Changes', change_core_page: 'Changes', add_core_page: 'Sections', off_site: 'What to ask for', decision: 'Options' }
const STATUS = (x) => (x.status === 'done' ? `${x.type === 'decision' ? 'decided' : 'done'} ${day(x.done_at)}` : x.status === 'dismissed' ? 'dismissed' : 'open')

/** Every field of one action of the new kinds, as the lines of a Markdown list. Shared by the report and the action's own download. */
export function actionLines(x) {
  const out = []
  const sp = x.spec || {}
  const ai = sp.worded_by === 'ai' ? ' (AI estimate)' : ''
  out.push(`- **Kind:** ${ACTION_KINDS[x.type]?.label || x.type} (key \`${str(x.key)}\`)`)
  out.push(`- **What to do${ai}:** ${x.what}`)
  if (list(sp.points).length) out.push(`- **${POINTS[x.type] || 'Points'}${ai}:**`, ...sp.points.map((l) => `  - ${l}`))
  out.push(`- **Why${ai}:** ${x.why || '–'}`)
  if (sp.target_url || x.page) out.push(`- **The page:** ${sp.target_url || x.page}${sp.target_title ? ` ("${sp.target_title}")` : ''}`)
  else if (sp.target_title) out.push(`- **Aimed at:** ${sp.target_title}`)
  const searches = list(sp.searches).length ? sp.searches : list(x.searches)
  if (searches.length) out.push('- **Searches it is aimed at (word for word):**', ...searches.map((q) => `  - ${tick(q)}`))
  if (list(sp.rule).length) out.push('- **The rule that made it (the app):**', ...sp.rule.map((t) => `  - ${t}`))
  if (list(sp.notes).length) out.push('- **Found on the pages:**', ...sp.notes.map((t) => `  - ${t}`))
  if (list(sp.lacks).length) out.push('- **What the pages used instead have (AI estimate, from the reading):**', ...sp.lacks.map((t) => `  - ${t}`))
  if (list(sp.winning_pages).length) out.push(`- **Pages used instead:** ${sp.winning_pages.map((p) => `${p.url} (cited in ${p.runs})`).join(', ')}`)
  if (list(sp.names).length) out.push(`- **Brands the page names:** ${sp.names.join(', ')}`)
  if (sp.issue) out.push(`- **Issue:** ${sp.issue_text || sp.issue}`)
  if (sp.rank) out.push(`- **Rank check:** Google ${sp.rank.google ? `#${sp.rank.google.position}` : 'not in the first 20'} · Bing ${sp.rank.bing ? `#${sp.rank.bing.position}` : 'not in the first 20'}`)
  if (sp.risk) out.push(`- **Low-risk check:** ${sp.risk.verdict === 'low' ? 'the page may be added to' : sp.risk.verdict === 'unknown' ? 'the page is not modified: no Google data to show it is safe' : 'the page is not modified'} (${sp.risk.winning ? 'a winning page' : 'not a winning page'}; Google clicks ${sp.risk.clicks ?? '–'}, impressions ${sp.risk.impressions ?? '–'}, 90 days)`)
  if (sp.optional && !sp.accepted) out.push('- **Optional:** you decide whether to do it.')
  for (const w of list(sp.wins)) {
    out.push(`- **What works in ${w.code}:** ${list(w.personas).map((p) => `${p.label} (${p.x} of ${p.runs})`).join(', ')}; ${w.answers} answers.`)
    if (list(w.pages).length) out.push(`  - Pages cited: ${w.pages.map((p) => `${p.url || p.domain} (${p.answers} of ${w.answers})`).join(', ')}`)
    if (list(w.searches).length) out.push(`  - Searches where you are named most: ${w.searches.slice(0, 6).map((t) => `${tick(t.query)}${Number.isFinite(Number(t.named)) && Number(t.answers) > 0 ? ` (named in ${t.named} of ${t.answers})` : ''}`).join(', ')}`)
    for (const l of list(w.reasons)) out.push(`  - Why these pages fit (AI estimate): ${l.lesson} (${l.personas} ${l.personas === 1 ? 'persona' : 'personas'})`)
  }
  out.push('- **From:**', ...list(x.evidence).map((e) => `  - ${evidenceLine(e)}`))
  if (list(sp.quotes).length) out.push('- **ChatGPT\'s words:**', ...sp.quotes.map((q) => `  - "${q}"`))
  if (x.type === 'new_article') out.push(sp.brief?.id ? `- **Brief in AEO Generation:** ${sp.brief.title}` : '- **Brief:** not made yet (step 6, "Make the brief in AEO Generation").')
  if (x.type === 'upgrade_article') out.push(sp.modification?.id ? `- **Additions in AEO Generation:** ${sp.modification.additions || ''} ${sp.modification.status === 'sent' ? `${sp.modification.published ? 'published to the site' : 'on GitHub, not live yet'}${sp.modification.pr_url ? ` (${sp.modification.pr_url})` : ''}` : 'in draft'}`.replace(/\s+/g, ' ') : '- **Additions:** not written yet (step 6, "Make the additions in AEO Generation").')
  if (sp.worded_by === 'ai') out.push(`- *${OTHERS_FACTS_NOTE}*`)
  return out
}

/** One action on its own, as Markdown: what the open action shows on the page, for the download and the copy. */
export function actionMarkdown(x) {
  const sp = x?.spec || {}
  if (!ACTION_KINDS[x?.type] || !str(x?.key)) {
    // An action of the earlier reading.
    const out = [`# ${str(x?.title)}`, '', `- **Kind:** ${ACTION_TYPES[x?.type]?.label || str(x?.type)}`, `- **What to do:** ${str(x?.what)}${x?.page ? ` Page: ${x.page}` : ''}`, `- **Why (AI estimate):** ${x?.why || '–'}`]
    if (list(x?.cover).length) out.push('- **What to cover:**', ...x.cover.map((l) => `  - ${l}`))
    if (list(x?.searches).length) out.push('- **Searches it answers:**', ...x.searches.map((q) => `  - ${tick(q)}`))
    if (x?.angle) out.push(`- **Where you fit (AI estimate):** ${x.angle}`)
    out.push(`- **From:** ${list(x?.evidence).map((e) => `${e.code} · ${e.prompt} (named in ${e.named})`).join('; ')}`)
    return `${out.join('\n')}\n`
  }
  return `${[`# ${str(x.title)}`, '', `- **Status:** ${STATUS(x)}${sp.optional && !sp.accepted ? ' · optional' : ''}`, `- **Scenarios:** ${actionCodes(x).join(', ') || '–'}`, `- **Who:** ${ACTION_KINDS[x.type].who}`, ...actionLines(x)].join('\n')}\n`
}

/** A file name for one action. */
export const actionFileName = (x) => `fan-out-action-${str(x?.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'action'}.md`

/**
 * Section 6: the company's actions that come from this Scenario (and every other Scenario that shares them), grouped
 * by kind in the order of work, with every field; then the actions of the earlier reading of this Scenario, as they were.
 */
export function actionsSection(actions, situation) {
  const { groups, earlier } = groupActions(actions, { situationId: situation.id, all: false })
  const out = []
  if (groups.length) out.push('Worked out by the app from the readings of the latest Run, by fixed rules; the wording marked "AI estimate" is the AI\'s. One list per company: an action that other Scenarios also lead to lists them under From.', '')
  for (const g of groups) {
    out.push(`### ${g.label} (${g.who})`, '')
    for (const x of g.rows) {
      const sp = x.spec || {}
      out.push(`**${x.title}**${sp.optional && !sp.accepted ? ' · optional' : ''} · ${STATUS(x)} · ${actionCodes(x).join(', ')}`, '', ...actionLines(x))
      out.push('')
    }
  }
  // The actions of the earlier reading, as the report always listed them (dismissed ones left out); under "Earlier"
  // when this Scenario also has actions of the new kinds.
  const before = earlier.filter((x) => x.status !== 'dismissed')
  for (const [title, kind] of [['Articles to write', 'article'], ['Changes to make by hand', 'manual']]) {
    const rows = before.filter((x) => kindOf(x.type) === kind)
    if (!rows.length) continue
    out.push(`### ${groups.length ? `Earlier: ${title.toLowerCase()}` : title}`, '')
    for (const x of rows) {
      out.push(`**${x.title}**${kind === 'manual' ? ` · ${ACTION_TYPES[x.type]?.label || x.type}` : ''}${x.status === 'done' ? ` · done ${day(x.done_at)}` : ''}`, '')
      out.push(`- **${kind === 'article' ? 'What to write' : 'What to do'}:** ${x.what}${x.page ? ` Page: ${x.page}` : ''}`, `- **Why (AI estimate):** ${x.why || '–'}`)
      if (list(x.cover).length) out.push('- **What to cover:**', ...x.cover.map((l) => `  - ${l}`))
      if (list(x.searches).length) out.push('- **Searches it answers:**', ...x.searches.map((q) => `  - ${tick(q)}`))
      if (x.angle) out.push(`- **Where you fit (AI estimate):** ${x.angle}`)
      out.push(`- **From:** ${list(x.evidence).map((e) => `${e.code} · ${e.prompt} (named in ${e.named})`).join('; ')}`, '')
    }
  }
  if (!out.length) return 'No action has come out of this Scenario yet.'
  return out.join('\n').trim()
}

/**
 * The report of one Run. `run` is a scored Run as the score action returns it (score, groups, takeaway);
 * `allRuns` are every scored Run of the Scenario, for the Baseline comparison.
 * @returns {string} Markdown
 */
export function buildReport({ company = '', situation, prompts = [], run, allRuns = [], scenarioRuns = [], results = [], actions = [], ignored = [], points = 15, generatedAt = new Date().toISOString() }) {
  const s = run.score
  const own = s.own
  const rs = list(run.prompts)
  const baselineId = situation.baseline_run_id
  const record = list(scenarioRuns).find((r) => r.id === run.id) || {}
  const name = runName(run, baselineId)
  const newFormat = isNewFormat(situation)
  const perPersona = byPersona(rs)
  const savedOf = (id) => { const row = list(results).find((x) => x.prompt_id === id && x.scenario_run_id === run.id); const r = rs.find((x) => x.promptId === id); return readingCurrent(row, r) ? row : null }
  const actionsOf = (saved) => (saved ? list(actions).filter((x) => x.status !== 'dismissed' && list(x.evidence).some((e) => e.result_id === saved.id)) : [])
  const out = []
  const add = (...lines) => out.push(...lines)

  add(`# Fan-Out report: ${situation.code} · ${cleanName(situation.title) || 'Untitled'}`, '')
  add(`${company ? `**${company}** · ` : ''}Scenario ${situation.code} · ${name} of ${day(run.started_at)} · ${s.runs} runs on ChatGPT${s.model ? ` (${s.model})` : ''} · report made ${day(generatedAt)}`, '')
  if (run.takeaway) add(`> ${run.takeaway}`, '')
  if (run.status === 'running') add('> This Run is not finished. The numbers cover the runs that have returned so far.', '')

  add('## 1. Situation', '')
  if (newFormat) {
    const intent = INTENTS[situation.intent]
    add(table(['', ''], [['Situation', situation.description], ['Intent', `${intent.label}: "${intent.ask}"`], ['Additional comments', situation.comments || '–']]), '')
  } else {
    add('Written in an earlier format, before the Situation was one text with an Intent.', '')
    add(table(['Field', 'Content'], [['Situation', legacySituationText(situation) || '–'], ['Stage', STAGES[situation.stage] || '–'], ['Additional comments', situation.comments || '–']]), '')
  }

  add('## 2. Personas', '')
  const personas = Object.fromEntries(personasOf(situation).map((x) => [x.key, x.text]))
  if (newFormat && Object.keys(personas).length) {
    for (const [set, about] of Object.entries(PERSONA_SETS)) {
      add(`### ${about.label}`, '', `${about.note}`, '')
      for (const x of PERSONAS.filter((y) => y.set === set)) add(`- **${x.label}** (${x.definition}) ${personas[x.key] || '*Not written.*'}`)
      add('')
    }
    add(`${situation.persona_confirmed_at ? `Confirmed ${day(situation.persona_confirmed_at)}` : 'Not confirmed'}. Brand-blind: no persona knows the company exists.`, '')
  } else add(newFormat ? 'The personas are not written yet.' : 'This Scenario was written in an earlier format: it has no personas.', '')

  add('## 3. Prompts', '')
  const ordered = sortPrompts(prompts)
  add(`${ordered.length} prompts${situation.prompts_confirmed_at ? `, frozen ${day(situation.prompts_confirmed_at)}` : ', not confirmed'}. Unbranded: no company is named in any of them.`, '')
  for (const x of PERSONAS) {
    const mine = ordered.filter((y) => y.persona === x.key)
    if (!mine.length) continue
    add(`### ${x.label}`, '')
    for (const y of mine) add(`**${y.origin === 'user' || !STYLE_BY_KEY[y.style] ? 'Your own' : STYLE_BY_KEY[y.style].label}**`, '', `> ${str(y.prompt).replace(/\s*\n\s*/g, ' ')}`, '')
  }
  const earlier = ordered.filter((y) => !PERSONAS.some((x) => x.key === y.persona))
  for (const form of TYPE_ORDER) {
    const mine = earlier.filter((x) => x.form === form)
    if (!mine.length) continue
    add(`### ${FORM_LABELS[form]}${newFormat ? ' (earlier prompts)' : ''}`, '')
    for (const x of mine) add(`**${promptLabel(x, earlier)}**${x.origin === 'user' ? ' (your own)' : x.angle ? ` · ${x.angle}` : ''}`, '', `> ${str(x.prompt).replace(/\s*\n\s*/g, ' ')}`, '')
  }

  add('## 4. Run', '')
  const planned = list(record.prompt_ids).length * (record.runs_per_prompt || 0)
  add(table(['', ''], [
    ['Run', `${name}${record.seq ? ` (Run ${record.seq} of this Scenario)` : ''}`],
    ['Date', day(run.started_at)],
    ['Captures', `${s.runs} returned${planned ? ` of ${planned}` : ''}${s.failed ? `, ${s.failed} failed (not counted, not charged)` : ''}`],
    ['Runs per prompt', record.runs_per_prompt || '–'],
    ['ChatGPT model', s.model || '–'],
    ['Searched the web', `${s.searched.x} of ${s.searched.n} runs (search is not forced)`],
    ['Cost of the captures', record.cost != null ? `$${Number(record.cost).toFixed(2)}${Number(record.est_cost) ? ` (estimated $${Number(record.est_cost).toFixed(2)})` : ''}` : '–'],
  ]), '')

  add('## 5. Results', '')
  add('### Where you stand', '')
  if (!own) add('No own brand is on the tracked list, so there is no score for the company.', '')
  else {
    add(table(['Score', 'Result', 'What it counts'], [
      ['Mentioned', share(own.mentioned), 'runs where the brand is named in the answer'],
      ['First named', share(own.first), 'runs where it is named before every other brand, tracked or not'],
      ['Recommended', share(own.recommended), 'runs where the answer explicitly favours it (AI label, with a quote)'],
    ]), '')
    if (run.reach) {
      const pagesLine = (pages) => pages.map((p) => `${p.url || p.domain} (${p.runs})`).join(', ')
      add('### Did ChatGPT reach your pages', '')
      add(table(['Measure', 'Result', 'What it counts'], [
        ['Searched the web', `${run.reach.searched.pct}% (${run.reach.searched.x} of ${run.reach.n})`, 'answers where ChatGPT searched (search is not forced)'],
        ['Your page retrieved', `${run.reach.found.pct}% (${run.reach.found.x} of ${run.reach.n})`, 'answers where a page of the company was in the search results, cited or not'],
        ['Your page cited', `${run.reach.cited.pct}% (${run.reach.cited.x} of ${run.reach.n})`, 'answers where ChatGPT used a page of the company as a source'],
      ]), '')
      add(`Pages retrieved (answers): ${run.reach.found.pages.length ? pagesLine(run.reach.found.pages) : 'none'}`, '')
      add(`Pages cited (answers): ${run.reach.cited.pages.length ? pagesLine(run.reach.cited.pages) : 'none'}`, '')
    }
    add(`${own.mentioned.x === 0 ? `${own.name} is not named in this Run.` : `${own.name} is number ${own.rank} of ${s.brands.length} tracked brands.`}${s.leader && !s.leader.own && s.gap > 0 ? ` ${s.leader.name} leads at ${s.leader.pct}%, ${s.gap} points ahead.` : s.leader?.own ? ' No tracked brand is named more often.' : ''}`, '')
    if (situation.intent === 'discovery') add('Intent is Discovery: ChatGPT often answers these questions without naming companies, and that shows as "no companies recommended". A low Mentioned score is expected here.', '')
    // A split by prompt type says something only when the answers are of more than one type.
    const ownTypes = TYPE_ORDER.filter((f) => own.byType[f])
    if (ownTypes.length > 1) add(`By prompt type (directional only): ${ownTypes.map((f) => `${FORM_LABELS[f]} ${share(own.byType[f])}`).join(' · ')}`, '')
  }
  add('### Tracked brands', '')
  const typesFound = TYPE_ORDER.filter((f) => s.brands.some((b) => b.byType[f]))
  const types = typesFound.length > 1 ? typesFound : []
  add(table(['Rank', 'Brand', 'Mentioned', 'First named', 'Recommended', ...types.map((f) => FORM_LABELS[f])], s.brands.map((b) => [b.mentioned.x ? b.rank : '–', `${b.name}${b.own ? ' (you)' : ''}`, `${b.mentioned.pct}% (${b.mentioned.x} of ${b.mentioned.n})`, `${b.first.pct}%`, `${b.recommended.pct}%`, ...types.map((f) => (b.byType[f] ? `${b.byType[f].pct}%` : '–'))])), '')
  if (own && own.mentioned.x > 0) {
    add(`### How ${own.name} is named`, '')
    add(`Recommended ${own.labels.recommended} · Listed ${own.labels.listed} · Qualified ${own.labels.qualified}${own.labels.unlabeled ? ` · not labeled ${own.labels.unlabeled}` : ''}. One label per run where it is named; each counts only with a phrase that is in the answer and about ${own.name}.`, '')
    for (const q of list(own.quotes)) add(`- **${MENTION_LABELS[q.label]}:** "${str(q.quote).replace(/\\/g, '').replace(/\*\*/g, '')}"`)
    if (list(own.quotes).length) add('')
  }

  add('### Discovered competition', '')
  const hidden = new Set(list(ignored).map((i) => brandKey(i.name)))
  const found = list(s.discovered).filter((d) => !hidden.has(brandKey(d.name)))
  if (!found.length) add('ChatGPT named no brand outside the tracked list (or all were ignored).', '')
  else add('Brands ChatGPT named that are not on the tracked list.', '', table(['Brand', 'Named in', 'Signal', 'Website'], found.map((d) => [d.name, `${d.runs} of ${s.runs} runs`, d.signal, d.site || '–'])), '')
  const shelved = list(s.discovered).filter((d) => hidden.has(brandKey(d.name)))
  if (shelved.length) add(`Ignored: ${shelved.map((d) => `${d.name} (${d.runs})`).join(', ')}.`, '')

  const rec = run.searchRecord
  if (rec?.n) {
    add('### What ChatGPT searched', '')
    add(`ChatGPT searched the web in ${rec.searched} of ${rec.n} answers. By kind of search: how many answers ran at least one${rec.hasOwn ? ', and in how many of those a page of the company was retrieved' : ''}.`, '')
    add(table(['Kind', 'What it means', 'Answers', ...(rec.hasOwn ? ['Page retrieved'] : [])], SEARCH_KIND_KEYS.map((k) => [SEARCH_KINDS[k].label, SEARCH_KINDS[k].meaning, `${rec.byKind[k].answers} of ${rec.n}`, ...(rec.hasOwn ? [`${rec.byKind[k].retrieved} of ${rec.byKind[k].answers}`] : [])])), '')
    add(searchTable(rec, 30), '')
  }

  add(`### Results by ${perPersona ? 'persona' : 'prompt'}`, '')
  const roll = run.rollup || { prompts: rs.length, none: 0, first: 0, behind: 0, close: 0 }
  if (perPersona) add(`Each persona is read on its three prompts together: three wordings of one question, ${record.runs_per_prompt || 'several'} answers each.`, '')
  // Personas are counted by outcome; earlier-format prompts by kind of result, as before.
  if (!perPersona) add(`${roll.prompts} prompts. You are the brand named most on ${roll.first}; others are clearly named more on ${roll.behind}; ${roll.close || 0} are close calls; ChatGPT recommends no companies on ${roll.none}.`, '')
  // Personas are listed in the order the page shows them, each with its summary, its ladder and its active rungs.
  const byLadder = perPersona && rs.some((x) => x.ladder && x.own)
  if (perPersona) add(`${roll.prompts} personas. Each answer sits on one rung of the ladder; a rung that holds a third of a persona's answers is diagnosed: each of its reasons gets a verdict (yes, no, unclear), and each "yes" a recommendation.`, '')
  if (byLadder) for (const r of rs) add(promptBlock(r, savedOf(r.promptId), actionsOf(savedOf(r.promptId))), '')
  else for (const v of ['gap', 'close', 'first', 'none']) for (const r of rs.filter((x) => kindOfResult(x) === v)) add(promptBlock(r, savedOf(r.promptId), actionsOf(savedOf(r.promptId))), '')

  // Full Runs only: a mini run is not what a Run is compared with.
  const scored = list(allRuns).filter((r) => !r.legacy && !r.mini && r.status !== 'running' && r.score.runs > 0)
  const baseline = scored.find((r) => r.id === baselineId)
  // A Run with no answer of ChatGPT (it asked other engines) has nothing to compare: no "0%" drop is told.
  if (baseline && baseline.id !== run.id && !run.legacy && !run.mini && run.score?.runs > 0) {
    const c = compareRuns(baseline, run, { actions, points })
    add(`### Did it move? ${name} versus the Baseline of ${day(baseline.started_at)}`, '')
    if (c.modelChanged) add(`ChatGPT itself changed between these Runs (${c.models.before} then, ${c.models.now} now). A score can move for that reason alone.`, '')
    if (c.together) add('Most competitors moved the same way as you. When everyone moves together, the cause is probably ChatGPT.', '')
    add(table(['Score', 'Baseline', 'Now', 'Change', 'Verdict'], c.scores.map((x) => [x.label, `${x.before.pct}% ±${x.before.margin}`, `${x.now.pct}% ±${x.now.margin}`, `${signed(x.change)} points`, x.real ? 'Real move' : 'Within noise'])), '')
    if (c.rank) add(`Rank among tracked brands: ${c.rank.before ? `number ${c.rank.before}` : 'not named'} then, ${c.rank.now ? `number ${c.rank.now}` : 'not named'} now, of ${c.rank.of}.`, '')
    if (c.prompts.length) add(table([c.unit === 'persona' ? 'Persona' : 'Prompt', 'Baseline', 'Now', 'Verdict', 'Done in between'], c.prompts.map((p) => [p.label, `${p.before.named.x} of ${p.before.named.n}`, `${p.now.named.x} of ${p.now.named.n}`, p.real ? 'Real move' : 'Within noise', p.done.map((d) => d.title).join('; ') || '–'])), '')
    const around = [
      c.around.won.length ? `${c.unit === 'persona' ? 'Personas' : 'Prompts'} where you are now named most: ${c.around.won.map((x) => x.label).join('; ')}` : '',
      c.around.lost.length ? `${c.unit === 'persona' ? 'Personas' : 'Prompts'} where you no longer are: ${c.around.lost.map((x) => `${x.label}${x.leader ? ` (now ${x.leader})` : ''}`).join('; ')}` : '',
      c.around.rose.length ? `Competitors that rose: ${c.around.rose.map((x) => `${x.name} ${signed(x.change)} to ${x.now}%`).join(', ')}` : '',
      c.around.fell.length ? `Competitors that fell: ${c.around.fell.map((x) => `${x.name} ${signed(x.change)} to ${x.now}%`).join(', ')}` : '',
    ].filter(Boolean)
    if (around.length) add('What changed around us:', '', ...around.map((x) => `- ${x}`), '')
  }

  add('## 6. Actions', '')
  add(actionsSection(actions, situation), '')

  add('---', '')
  add('**How to read this.** The counts are the app\'s, taken from the stored answers with fixed rules. ± is the margin at this number of answers. A later change counts as a real move when it is at least the set number of points and larger than the noise of the two Runs. Lines marked "AI estimate" are the AI\'s reading of the pages ChatGPT cited; we can see what ChatGPT searched and cited, not why it chose those pages.')
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n')}\n`
}
