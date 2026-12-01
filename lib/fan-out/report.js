// Fan-Out Engine: one Scenario and one of its Runs as a Markdown document, steps 1 to 6.
// Everything in it is what the page shows: the app's counts as counted, the AI's lines marked as estimates.

import { FORM_LABELS, INTENTS, cleanName, PERSONAS, PERSONA_SETS, STAGES, STYLE_BY_KEY, TYPE_ORDER, isNewFormat, legacySituationText, personasOf, promptLabel, sortPrompts } from './core.js'
import { ACTION_KINDS, OTHERS_FACTS_NOTE, actionCodes, evidenceLine, groupActions } from './actions.js'
import { ACTION_TYPES, APPEARS, HOW, OUTCOMES, RESULTS, RULINGS, routeLines, SEARCH_KINDS, SEARCH_KIND_KEYS, SEARCH_NOTE, SHOULD_HAVE, asksIfOurs, companySearchLine, byPersona, funnelLines, kindOf, kindOfResult, outcomeLine, outcomeRollupLine, readingCurrent, styleLine, unitTitle, whyWeWin } from './results.js'
import { MENTION_LABELS, brandKey } from './score.js'
import { compareRuns } from './compare.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const day = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : '')
const cell = (v) => str(v).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')
const table = (head, rows) => (rows.length ? [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n') : '')
const share = (v) => (v ? `${v.pct}% ±${v.margin} (${v.x} of ${v.n})` : '–')
const signed = (n) => `${n > 0 ? '+' : ''}${n}`
const runName = (run, baselineId) => (run.legacy ? 'Earlier runs' : run.id === baselineId ? 'Baseline' : `Run ${run.seq}`)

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

const ON_PAGE = { yes: 'Your page says this', no: 'Your page does not say this', unclear: 'Not checked' }

/** A persona where the company is named and behind: who is ahead, where it drops, what ChatGPT says about each. No actions. */
function behindLines(r, saved) {
  const a = saved?.analysis || null
  const out = []
  const leaders = list(a?.leaders).length ? a.leaders : r.above.slice(0, 2)
  out.push('- **Who is ahead:**')
  for (const l of leaders) out.push(`  - **${l.name}:** named in ${l.runs} of ${r.runs} answers${l.first ? ` (first in ${l.first})` : ''}.${a && l.how ? ` ${HOW[l.how]}.` : ''}${list(l.pages).length ? ` ${l.pages.slice(0, 3).map((p) => p.url || p.domain).join(', ')}` : ''}`)
  out.push(`  - You: named in ${r.own.x} of ${r.runs} answers${r.own.first ? ` (first in ${r.own.first})` : ''}.`)
  out.push(`- **Your pages ChatGPT cited:** ${r.ownCited.length ? r.ownCited.slice(0, 4).map((p) => pageLine(p, r.own.x)).join(', ') : 'none, in the answers that name you'}`)
  if (!a) return [...out, '- *The pages were not read.*']
  const names = leaders.map((l) => l.name).join(' or ')
  out.push('- **Where you drop**, searches that ran in at least 2 of these answers where you are named in a smaller share of them than of the other answers:')
  out.push(list(a.drops).length ? ['', table(['Search', 'Kind', 'You named where it ran', 'You named elsewhere'], a.drops.map((d) => [`\`${str(d.query).replace(/`/g, "'")}\``, SEARCH_KINDS[d.kind]?.label || d.kind, `${d.here.named} of ${d.here.answers}`, `${d.elsewhere.named} of ${d.elsewhere.answers}`])), '', SEARCH_NOTE, ''].join('\n') : '  - None.')
  out.push(list(a.missing).length ? `- **What ChatGPT says about ${names} and not about you (AI estimate):**` : `- **What ChatGPT says about ${names} and not about you (AI estimate):** nothing stands out.`)
  for (const m of list(a.missing)) out.push(`  - ${m.point} [${ON_PAGE[m.onOurPage] || ON_PAGE.unclear}]`, `    - ChatGPT on ${m.leader}: "${m.quote}"`)
  const about = [...list(a.aboutUs).filter((x) => x.kind === 'strength'), ...list(a.aboutUs).filter((x) => x.kind === 'reservation')]
  out.push(about.length ? '- **What ChatGPT says about you (AI estimate):**' : '- **What ChatGPT says about you (AI estimate):** no point could be drawn.')
  for (const x of about) out.push(`  - ${x.kind === 'reservation' ? 'Reservation' : 'Strength'}: ${x.point} ("${x.quote}")`)
  out.push(`- **Where you lose most (AI estimate):** ${a.drop ? `${a.drop.why} (search \`${str(a.drop.query).replace(/`/g, "'")}\`)` : 'no search above explains it.'}`)
  return out
}

const tick = (v) => `\`${str(v).replace(/`/g, "'")}\``

/**
 * A persona where the company should have been named: what ChatGPT searched in the answers that do not name it, who
 * was named instead and how, the pages of others used, and the company's own pages for its outcome. No actions.
 */
function absentLines(r, saved) {
  const a = saved?.analysis || null
  const f = a?.facts || r.absent || null
  const who = r.own?.name || 'the company'
  if (!f) return []
  const n = f.n
  const out = []
  const checks = a?.checks || { pages: [], cited: null }
  const sk = f.searchKinds || { n, byKind: {}, themes: [] }
  out.push(`- **What ChatGPT searched here**, over the ${n} answers that do not name you. By kind, answers that ran at least one: ${SEARCH_KIND_KEYS.map((k) => `${SEARCH_KINDS[k].label.toLowerCase()} ${sk.byKind?.[k] || 0}`).join(' · ')}.${companySearchLine(f) ? ` ${companySearchLine(f)}` : ''}`)
  if (list(sk.themes).length) out.push('', table(['Search', 'Kind', 'Answers', 'Page retrieved', 'Page cited'], sk.themes.map((t) => [`${tick(t.query)}${list(t.wordings).length > 1 ? ` (${t.wordings.length} wordings)` : ''}`, SEARCH_KINDS[t.kind]?.label || t.kind, t.answers, `${t.retrieved} of ${t.answers}`, `${t.cited} of ${t.answers}`])), '', SEARCH_NOTE, '')
  out.push(list(f.winners).length ? '- **Who was named, and how** (every way, with its count over the answers that name it):' : '- **Who was named, and how:** no other company is named in these answers.')
  for (const w of list(f.winners)) {
    const routes = routeLines(w)
    out.push(`  - **${w.name}:** named in ${w.answers} of these ${n} answers${w.first ? ` (first in ${w.first})` : ''}.${routes.length ? '' : ' How it came to be named is shown once the pages are read.'}`)
    for (const l of routes) out.push(`    - ${l}`)
    for (const q of list(w.quotes).slice(0, 2)) out.push(`    - ChatGPT: "${q}"`)
  }
  const listAi = Object.fromEntries(list(a?.lists).map((l) => [l.url, l.what]))
  out.push(list(f.lists).length ? '- **Pages of others that were used** (cited in these answers; neither yours nor a page of a brand named in them):' : '- **Pages of others that were used:** none; every page cited is yours or belongs to a brand named.')
  for (const p of list(f.lists)) {
    const c = list(checks.pages).find((x) => x.url === p.url)
    out.push(`  - ${p.url || p.domain} (cited in ${p.runs} of ${n})${c ? `. Read by the app: ${c.names.length ? `names ${c.names.join(', ')}` : 'names none of the brands above'}; ${c.listsUs ? `names ${who}` : `does not name ${who}`}` : ''}${listAi[p.url] ? `. AI estimate: ${listAi[p.url]}` : ''}`)
  }
  const pageOk = (role) => list(saved?.pages).some((p) => p.role === role && p.ok)
  if (r.outcome === 'not_retrieved') {
    const subject = list(f.onSubject).filter((x) => x.page)
    const known = `The app checked ${f.ownPagesKnown?.count ?? 0} pages of yours${f.ownPagesKnown?.sitemapRead ? ', from your Runs and your sitemap' : ', from your Runs (your sitemap could not be read)'}.`
    if (!a) out.push('- **Your pages on this subject:** shown once the pages are read.')
    else if (!subject.length) out.push(`- **Your pages on this subject:** no page of yours looks on this subject. ${known}`)
    else out.push(`- **Your pages on this subject** (a page looks on the subject when its address and title share most of the words of the search). ${known}`, ...subject.map((x) => `  - ${tick(x.query)}: ${x.page.url}, ${x.page.retrieved ? `in the search results of ${x.page.retrieved} of these answers` : 'not in the search results of any of these answers'}`))
  }
  if (r.outcome === 'retrieved') {
    out.push(`- **Your page that was in the results:** ${list(f.ownRetrieved).length ? f.ownRetrieved.map((p) => `${p.url || p.domain} (in the search results, not a source, in ${p.runs} of ${n})`).join(', ') : 'none'}`)
    out.push(`- **The pages used instead**, in the ${f.chosenOf} answers where your page was in the results, not a source: ${list(f.chosenInstead).length ? f.chosenInstead.map((p) => `${p.url || p.domain} (${p.runs} of ${f.chosenOf})`).join(', ') : 'none'}`)
    if (a) out.push(list(a.ourPage?.lacks).length ? '- **What those pages have on this that yours does not (AI estimate):**' : `- **What those pages have on this that yours does not (AI estimate):** ${pageOk('own_retrieved') ? 'nothing specific that can be checked on the pages.' : 'your page could not be read.'}`, ...list(a.ourPage?.lacks).map((l) => `  - ${l}`))
  }
  if (r.outcome === 'cited') {
    out.push(`- **Your page that was used as a source:** ${list(f.ownCited).length ? f.ownCited.map((p) => `${p.url || p.domain} (cited in ${p.runs} of ${n}, with you not named)`).join(', ') : 'none'}`)
    if (a) {
      const c = checks.cited
      out.push(`- **How ${who} appears on it (AI estimate):** ${a.ourCited ? `${APPEARS[a.ourCited.appears]}${a.ourCited.note ? `. ${a.ourCited.note}` : '.'}${c?.confirmed === false ? ' Not confirmed by the page text.' : ''}` : pageOk('own_cited') ? 'no estimate came out of the reading.' : 'your page could not be read.'}${c ? ` Read by the app: the page text ${c.listsUs ? 'names' : 'does not name'} ${who}.` : ''}`)
      out.push(`- **Which of the brands named instead it names:** ${c ? `${c.names.length} of ${c.of}${c.names.length ? `: ${c.names.join(', ')}` : ''} (read off the page text by the app)` : 'your page could not be read.'}`)
    }
  }
  if (!a) out.push('- *The pages were not read.*')
  return out
}

/** "Why you win here", for the report: every persona where the company leads, together. */
function whyBlock(w) {
  if (!w) return ''
  const n = w.personas.length
  const out = ['#### Why you win here', '', `${n === 1 ? 'The persona' : `The ${n} personas`} where you lead: ${w.personas.map((p) => `${p.label} (${p.x} of ${p.runs})`).join(', ')}. ${w.answers} answers. Counted by the app, except the reasons.`, '']
  out.push(`- **Your pages ChatGPT cited:** ${w.pages.length ? w.pages.slice(0, 6).map((p) => `${p.url || p.domain} (${p.answers} of ${w.answers} answers${n > 1 ? `, ${p.personas} of ${n} personas` : ''})`).join(', ') : 'none: ChatGPT named you from what it already knew'}`)
  if (w.searches.length) out.push('- **Searches where you are named most:**', ...w.searches.map((t) => `  - \`${str(t.query).replace(/`/g, "'")}\` · ${SEARCH_KINDS[t.kind]?.label.toLowerCase()} · you named in ${t.named} of the ${t.answers} answers where it ran`), `  - ${SEARCH_NOTE}`)
  if (w.quotes.length) out.push('- **How ChatGPT describes you:**', ...w.quotes.map((q) => `  - "${q}"`))
  if (w.reservations.length) out.push('- **Reservations ChatGPT states:**', ...w.reservations.map((q) => `  - "${q}"`))
  out.push(w.reasons.length ? '- **Why these pages fit (AI estimate):**' : `- **Why these pages fit (AI estimate):** ${w.read ? 'no lesson could be drawn.' : 'not read yet.'}`, ...w.reasons.map((l) => `  - ${l.lesson} In ${l.personas} of ${n} ${n === 1 ? 'persona' : 'personas'}${l.labels.length ? ` (${l.labels.join(', ')})` : ''}.`))
  return out.join('\n')
}

/** One result (a persona, or one prompt): the app's counts, then the AI's estimate when the pages were read. */
function promptBlock(r, saved, actions) {
  const kind = kindOfResult(r)
  const quoted = r.persona
    ? r.prompts.map((p) => `> **${p.style ? STYLE_BY_KEY[p.style].label : 'Your own'}:** ${p.text.replace(/\s*\n\s*/g, ' ')}`).join('\n>\n')
    : `> ${r.text.replace(/\s*\n\s*/g, ' ')}`
  // A persona is headed by its outcome; a prompt of an earlier format by its kind of result, as before.
  const out = [`#### ${unitTitle(r)}: ${r.persona && r.outcome ? OUTCOMES[r.outcome] : RESULTS[kind]}`, '', quoted, '']
  if (r.persona && r.outcome) out.push(`- **Outcome:** ${outcomeLine(r)}`)
  if (r.persona && asksIfOurs(r)) out.push(gateLine(r))
  const fit = saved?.analysis?.kind === 'absent' ? saved.analysis.fit : null
  if (r.persona && asksIfOurs(r) && r.gate?.verdict !== 'not_ours' && fit?.verdict === 'not_ours') out.push(`  - The engine's suggestion (AI estimate): this may not be something ${r.own?.name || 'the company'} offers. ${fit.why}`)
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
  if (r.persona && r.outcome === 'behind') out.push(...behindLines(r, saved))
  else if (r.persona && SHOULD_HAVE.includes(r.outcome)) out.push(...absentLines(r, saved))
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
  if (unread.length) out.push(`- **Pages that could not be read:** ${unread.map((p) => `${p.domain} (${p.error})`).join('; ')}`)
  return out.join('\n')
}

const POINTS = { new_article: 'What to cover', upgrade_article: 'Changes', change_core_page: 'Changes', add_core_page: 'Sections', off_site: 'What to ask for', decision: 'Options' }
const STATUS = (x) => (x.status === 'done' ? `${x.type === 'decision' ? 'decided' : 'done'} ${day(x.done_at)}` : x.status === 'dismissed' ? 'dismissed' : 'open')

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
      const ai = sp.worded_by === 'ai' ? ' (AI estimate)' : ''
      out.push(`**${x.title}** · ${STATUS(x)} · ${actionCodes(x).join(', ')}`, '')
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
      for (const w of list(sp.wins)) {
        out.push(`- **What works in ${w.code}:** ${list(w.personas).map((p) => `${p.label} (${p.x} of ${p.runs})`).join(', ')}; ${w.answers} answers.`)
        if (list(w.pages).length) out.push(`  - Pages cited: ${w.pages.map((p) => `${p.url || p.domain} (${p.answers} of ${w.answers})`).join(', ')}`)
        if (list(w.searches).length) out.push(`  - Searches where you are named most: ${w.searches.slice(0, 6).map((t) => `${tick(t.query)} (named in ${t.named} of ${t.answers})`).join(', ')}`)
        for (const l of list(w.reasons)) out.push(`  - Why these pages fit (AI estimate): ${l.lesson} (${l.personas} ${l.personas === 1 ? 'persona' : 'personas'})`)
      }
      out.push('- **From:**', ...list(x.evidence).map((e) => `  - ${evidenceLine(e)}`))
      if (list(sp.quotes).length) out.push('- **ChatGPT\'s words:**', ...sp.quotes.map((q) => `  - "${q}"`))
      if (x.type === 'new_article') out.push('- **Send to AEO Generation:** coming next; not connected yet.')
      if (sp.worded_by === 'ai') out.push(`- *${OTHERS_FACTS_NOTE}*`)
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
  // Personas are listed in the order the page shows them, each headed by its outcome.
  const byOutcome = perPersona && rs.some((x) => x.outcome)
  if (perPersona) add(`${roll.prompts} personas.${byOutcome ? ` By outcome: ${outcomeRollupLine(roll)}.` : ''}`, '')
  if (byOutcome) {
    const w = whyWeWin(rs, rs.filter((r) => r.outcome === 'leads').map((r) => savedOf(r.promptId)).filter(Boolean), { searches: run.leadSearches })
    if (w) add(whyBlock(w), '')
  }
  if (byOutcome) for (const r of rs) add(promptBlock(r, savedOf(r.promptId), actionsOf(savedOf(r.promptId))), '')
  else for (const v of ['gap', 'close', 'first', 'none']) for (const r of rs.filter((x) => kindOfResult(x) === v)) add(promptBlock(r, savedOf(r.promptId), actionsOf(savedOf(r.promptId))), '')

  const scored = list(allRuns).filter((r) => !r.legacy && r.status !== 'running' && r.score.runs > 0)
  const baseline = scored.find((r) => r.id === baselineId)
  if (baseline && baseline.id !== run.id && !run.legacy) {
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
