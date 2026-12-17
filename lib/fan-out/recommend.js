// Fan-Out Engine: the recommendations (spec section 6). From each reason with verdict "yes" on an active rung of a
// persona's diagnosis, the action of the table, aimed at a page or a search, with the content it must carry. A
// recommendation whose content is empty is dropped. Every "modify" goes through the low-risk rule: a winning page, or
// one with real Google traffic, is never modified; the action becomes a new page on the same subject.
//
// Pure. The candidates it returns have the shape the existing machinery of actions.js takes (`prepareCandidates`,
// `buildActionsPrompt`, `parseActions`, `finalizeActions`, `planActionWrites`): one entry per key across personas
// and Scenarios.

import { DEFAULT_SETTINGS, PERSONA_BY_KEY } from './core.js'
import { brandKey } from './score.js'
import { RUNGS } from './ladder.js'
import { MONITOR_KEY, PROOF_KEY, RULES, altKey, comparesWith, pageAction, pageKey, sameKey, themeKey, untrackedKey } from './actions.js'
import { isArticle, pageKind, readingCurrent, readingKind, searchTokens, urlKey } from './results.js'
import { googleDataConnected, pageSignals } from './checks.js'
import { REASONS, pageFormat } from './diagnosis.js'

export { pageFormat }

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const uniq = (xs) => [...new Set(list(xs).map(str).filter(Boolean))]
const tokenKey = (text) => [...searchTokens(text)].sort().join(' ')
const pathOf = (u) => { try { return new URL(u).pathname } catch { return '' } }

/** A page of proof by others (case studies, testimonials, reviews, clients). */
export const PROOF_PAGE = /(case[-_\s]?stud|testimonial|review|customer|success[-_\s]?stor|client)/i
export const PROOF_CORE_KEY = 'add_core_page:proof'
/** The key of an action for the SEO agency on one page, and of a technical fix of one issue on one page. */
export const agencyKey = (url) => `agency_seo:${urlKey(url).toLowerCase()}`
export const fixKey = (url, issue) => `technical_fix:${urlKey(url).toLowerCase()}:${str(issue)}`
export const decisionKey = (kind, text) => `decision:${kind}:${tokenKey(text) || brandKey(text)}`
/** What each technical issue is, in words. */
export const ISSUES = {
  robots: 'robots.txt blocks OAI-SearchBot',
  not_indexed: 'ranks on Google or Bing, never retrieved by ChatGPT (not in its index)',
  never_crawled: 'no Bing impressions and no Bingbot or OAI-SearchBot visit in 90 days',
  needs_js: 'its text loads only with JavaScript',
  unreadable: 'it could not be read',
}

/**
 * The low-risk rule for one page: winning (cited in a top or recommended answer of the company's latest Runs) or with
 * Google clicks / impressions at or above the thresholds in the last 90 days = not modified ('high'). It fails closed:
 * when the Google data could not be read, or the company has none at all, the verdict is 'unknown' and the page is not
 * modified either.
 * @returns {{ winning: boolean, clicks: number|null, impressions: number|null, verdict: 'low'|'high'|'unknown' }}
 */
export function riskOf(url, { winning = new Set(), traffic = null, clicks = DEFAULT_SETTINGS.lowrisk_clicks, impressions = DEFAULT_SETTINGS.lowrisk_impressions } = {}) {
  const win = winning instanceof Set ? winning.has(urlKey(url)) : list(winning).includes(urlKey(url))
  const known = googleDataConnected(traffic)
  const s = known ? pageSignals(url, traffic, null) : null
  const c = s ? s.clicks : null
  const i = s ? s.impressions : null
  const high = win || (c != null && c >= clicks) || (i != null && i >= impressions)
  return { winning: win, clicks: c, impressions: i, verdict: high ? 'high' : known ? 'low' : 'unknown' }
}
/** Why a page is not modified, in words. */
const riskWhy = (rk) => (rk.winning ? 'it is cited where you are recommended' : rk.verdict === 'unknown' ? 'there is no Google data to show it is safe to change' : `${rk.clicks ?? 0} Google clicks, ${rk.impressions ?? 0} impressions in 90 days`)

/** The pillar of the content map a search belongs to: the one sharing the most words with it (none when no word is shared). */
export function pickPillar(query, pillars = []) {
  const want = searchTokens(query)
  let best = null
  for (const p of list(pillars)) {
    const have = searchTokens(`${str(p.topic_name)} ${str(p.name)}`)
    let both = 0
    for (const w of want) if (have.has(w)) both += 1
    if (both && (!best || both > best.both)) best = { both, pillar: { code: str(p.code), name: str(p.name), topic_name: str(p.topic_name) } }
  }
  return best?.pillar || null
}

const CREATE = ['new_article', 'add_core_page']
const themeOf = (key) => { const at = str(key).indexOf(':theme:'); return at >= 0 ? str(key).slice(at + 7) : '' }
/**
 * The "create a page" candidates made from `out[start..]` (one rung) on the same theme, as one: the kind `prefer`,
 * the rules, evidence, searches, notes and content of all of them together. Optional only if all were.
 */
export function collapseCreates(out, start, prefer) {
  const mine = out.slice(start).filter((c) => CREATE.includes(c.type) && themeOf(c.key))
  const groups = []
  for (const c of mine) {
    const g = groups.find((x) => x.some((y) => sameKey(`t:theme:${themeOf(y.key)}`, `t:theme:${themeOf(c.key)}`)))
    if (g) g.push(c)
    else groups.push([c])
  }
  for (const g of groups.filter((x) => x.length > 1)) {
    const lead = g.find((c) => c.type === prefer) || g[0]
    const theme = themeOf(lead.key)
    const one = {
      ...lead,
      type: prefer,
      key: `${prefer}:theme:${theme}`,
      rules: uniq(g.flatMap((c) => c.rules)),
      ruleTexts: uniq(g.flatMap((c) => c.ruleTexts)),
      evidence: g.flatMap((c) => c.evidence),
      searches: uniq(g.flatMap((c) => c.searches)),
      notes: uniq(g.flatMap((c) => c.notes)),
      answers: Math.max(...g.map((c) => c.answers || 0)),
      spec: g.reduce((acc, c) => { const o = { ...acc }; for (const [k, v] of Object.entries(c.spec || {})) { if (Array.isArray(v)) o[k] = [...new Map([...list(o[k]), ...v].map((x) => [JSON.stringify(x), x])).values()]; else if (o[k] == null || o[k] === '') o[k] = v } return o }, {}),
    }
    if (!g.every((c) => c.spec?.optional)) delete one.spec.optional
    const at = out.indexOf(g[0])
    for (const c of g) out.splice(out.indexOf(c), 1)
    out.splice(at, 0, one)
  }
}

const cand = (c) => ({ allowDecision: false, searches: [], notes: [], spec: {}, answers: 0, ...c, rules: [c.rule], ruleTexts: [c.ruleText] })

/**
 * The recommendations of one Scenario, before they are worded.
 * @param {object} o
 * @param {{ id, code, title }} o.situation
 * @param {string} o.runId the latest Run
 * @param {Array<object>} o.results its persona results (`promptResults`)
 * @param {Array<object>} o.readings its saved readings (`fo_prompt_results` rows); only current diagnoses count
 * @param {Array<object>} o.brands tracked brands (one `is_own`)
 * @param {Array<{ url, title }>} o.inventory the company's pages the app knows (`ownInventory`)
 * @param {{ winning?: Set<string>, traffic?: object, clicks?: number, impressions?: number }} [o.risk] the low-risk rule's inputs
 * @param {Array<object>} [o.pillars] the content map's pillars (`aeo_pillars`)
 * @returns {Array<object>} the candidates (`prepareCandidates` merges, orders and caps them)
 */
export function recommendCandidates({ situation, runId = '', results = [], readings = [], brands = [], inventory = [], risk = {}, pillars = [], at = '' }) {
  const own = list(brands).find((b) => b.is_own) || null
  if (!own) return []
  const company = str(own.name) || 'The company'
  const domain = str(list(own.domains)[0]).toLowerCase().replace(/^www\./, '')
  const home = domain ? `https://${domain}/` : ''
  const titleOf = (url) => list(inventory).find((p) => urlKey(p.url) === urlKey(url))?.title || ''
  const out = []
  const untracked = new Map()
  const tops = []
  const riskFor = (url) => riskOf(url, risk)

  for (const r of list(results).filter((x) => x.persona && readingKind(x) === 'diagnosis')) {
    const row = list(readings).find((x) => x.prompt_id === r.promptId && readingCurrent(x, r, { incomplete: true })) || null
    const a = row?.analysis
    if (!a || a.kind !== 'diagnosis') continue
    const prompts = list(r.prompts).map((p) => p.text).filter(Boolean)
    const priority = PERSONA_BY_KEY[r.persona]?.set === 'priority' ? r.persona : ''

    for (const rung of list(a.active)) {
      const saved = a.rungs?.[rung]
      if (!saved?.active) continue
      const f = saved.facts || {}
      const searches = list(f.searches)
      const topSearch = searches.find((t) => ['options', 'topic', 'compare'].includes(t.kind)) || searches[0] || null
      const wordings = (t) => uniq([t?.query, ...list(t?.wordings)]).slice(0, 6)
      const allSearches = uniq(searches.flatMap((t) => [t.query, ...list(t.wordings).slice(0, 1)])).slice(0, 8)
      const ev = (reason, line, quotes = []) => ({
        result_id: str(row.id), situation_id: situation.id, scenario_run_id: runId, prompt_id: r.promptId,
        code: str(situation.code), scenario: str(situation.title), persona: r.persona, prompt: r.label,
        rung, reason, named: `${r.own?.x ?? 0} of ${r.runs}`, line, quotes: uniq(quotes).slice(0, 3), at,
      })
      const lineOf = (x) => `${RUNGS[rung].label} in ${saved.answers} of ${r.runs} answers. ${REASONS[rung]?.[x.key]?.label || x.key}: ${x.why}`
      const base = (x, c) => cand({ rule: `${rung}.${x.key}`, answers: saved.answers, evidence: [ev(x.key, lineOf(x), [x.quote, ...list(x.items).map((i) => i.quote)])], ...c, spec: { rung, reason: x.key, ...(c.spec || {}) } })
      /** Modify a page if low-risk, else a new article on the subject of `search`; null when neither is possible. */
      // The pages of the company the AI said are on the subject of this rung's searches (reason S), with their searches.
      const sPages = list(saved.reasons).filter((y) => y.key === 'S' && y.verdict === 'yes' && y.page && pageKind(y.page) !== 'home').map((y) => ({ url: y.page, searches: list(y.items).map((i) => i.text).filter(Boolean) }))
      /** A page on the subject other than `url`, that may be modified: the place to add what `url` cannot take. */
      const altSubject = (url) => sPages.find((pg) => (!url || urlKey(pg.url) !== urlKey(url)) && riskFor(pg.url).verdict === 'low') || null
      const modifyAt = (url, rk, x, c, note = '') => {
        const type = c.coreOnly && isArticle(url) ? 'upgrade_article' : c.coreOnly ? 'change_core_page' : pageAction(url)
        return base(x, { ...c, type, key: pageKey(type, url), target: { url, title: titleOf(url) }, ruleText: `${c.ruleText}${note}`, spec: { ...(c.spec || {}), risk: rk, modify: true } })
      }
      /**
       * Modify a page if low-risk; else add it to another page of the company on the same subject (reason S) that is;
       * else a new article on the subject of `search`. Null when none is possible.
       */
      const modifyOrNew = (url, search, x, c) => {
        if (!url) return null
        const rk = riskFor(url)
        if (rk.verdict === 'low') return modifyAt(url, rk, x, c)
        const alt = altSubject(url)
        if (alt) return modifyAt(alt.url, riskFor(alt.url), x, c, ` The page ${url} is not modified (${riskWhy(rk)}); ${alt.url} is on the same subject: add it there.`)
        if (!search) return { dropped: `the page ${url} is not modified (${riskWhy(rk)}) and there is no search to write a new page for` }
        return base(x, { ...c, type: 'new_article', key: themeKey('new_article', search.query), target: { url: '', title: search.query }, searches: wordings(search), ruleText: `${c.ruleText} The page ${url} is not modified (${riskWhy(rk)}): write a new page on the same subject instead.`, spec: { ...(c.spec || {}), risk: rk, modify: false, instead_of: url } })
      }
      /** Create a page, unless a page of the company is already on the subject (S) and may be modified: then add to it. */
      const createOrModify = (x, c) => {
        const alt = altSubject(f.page?.url && list(saved.reasons).some((y) => y.key === 'B' && y.verdict === 'yes') ? f.page.url : '')
        if (alt) return modifyAt(alt.url, riskFor(alt.url), x, { ...c, coreOnly: false }, ` A page of ${company} is already on this subject (${alt.url}): add to it rather than create a new page.`)
        return base(x, c)
      }
      const push = (c) => { if (c && !c.dropped) out.push(c) }
      const formatsOf = (pages) => list(pages).filter((p) => list(p.format).length).map((p) => `${p.url}: ${p.format.join(', ')}`)
      const providersOnly = (cited) => { const c = list(cited); return c.length > 0 && c.filter((p) => p.brand && !p.article).length * 2 > c.length }

      const rungStart = out.length
      // Nothing to do on this rung: nobody is recommended (listed C), or we are recommended for another case (recommended C).
      const settled = ['listed', 'recommended'].includes(rung) && list(saved.reasons).some((y) => y.key === 'C' && y.verdict === 'yes')
      for (const x of list(saved.reasons).filter((y) => y.verdict === 'yes' && !settled)) {
        const items = list(x.items).map((i) => i.text).filter(Boolean)
        const k = `${rung}.${x.key}`

        /* ---------- not retrieved ---------- */
        if (k === 'not_retrieved.A') {
          for (const t of list(x.targets)) {
            const type = providersOnly(t.cited) ? 'add_core_page' : 'new_article'
            const formats = formatsOf(t.cited)
            push(base(x, {
              type, key: themeKey(type, t.search), target: { url: '', title: t.search }, searches: uniq([t.search, ...list(t.wordings)]).slice(0, 6),
              ruleText: `ChatGPT ran this search in ${t.answers} of these answers and no page of ${company} is on its subject. ${type === 'add_core_page' ? 'The pages cited are providers\' own pages: add a core page that presents the offer for it.' : 'Write a page that answers it.'}`,
              notes: [prompts.length ? `The persona's questions: ${prompts.map((p) => `"${p}"`).join(' ')}` : '', list(t.cited).length ? `Cited where it ran: ${t.cited.map((p) => `${p.url} (${p.runs})`).join(', ')}.` : '', formats.length ? `What the cited pages are: ${formats.join('; ')}.` : ''].filter(Boolean),
              spec: { theme: t.search, prompts, winning_pages: list(t.cited).map((p) => ({ url: p.url, runs: p.runs })), formats, pillar: pickPillar(t.search, pillars) },
            }))
          }
        }
        if (k === 'not_retrieved.B') {
          if (!items.length) continue
          const sp = sPages.find((pg) => urlKey(pg.url) === urlKey(x.page))
          const subj = list(f.subject).find((t) => list(sp?.searches).includes(t.query)) || null
          push(modifyOrNew(x.page, subj ? { query: subj.query, wordings: subj.wordings } : topSearch, x, {
            ruleText: `This page of ${company} is on the subject of "${subj?.query || topSearch?.query || ''}" and answers it less fully than the pages retrieved for it. Add what they have (below), as new sections.`,
            searches: subj ? uniq([subj.query, ...list(subj.wordings)]).slice(0, 6) : allSearches,
            notes: [`What the pages retrieved for it have that this page does not (AI estimate): ${items.map((t) => `"${t}"`).join('; ')}.`],
            spec: { lacks: items, theme: subj?.query || '' },
          }))
        }
        if (k === 'not_retrieved.C') {
          const t = list(x.targets)[0]
          if (!t?.page) continue
          const rank = t.rank || {}
          const pos = (e) => (rank[e] ? `#${rank[e].position}` : 'not in the first 20')
          push(base(x, {
            type: 'agency_seo', key: agencyKey(t.page), target: { url: t.page, title: titleOf(t.page) }, searches: uniq([t.search, ...list(t.wordings)]).slice(0, 6),
            ruleText: `This page of ${company} answers the search "${t.search}", and it is not in the top 10 on Google (${pos('google')}) or Bing (${pos('bing')}). Ranking is work for the SEO agency.`,
            notes: [`Above it on Google: ${list(rank.top3?.google).map((p) => `#${p.position} ${p.url}`).join(', ') || '–'}.`, `Above it on Bing: ${list(rank.top3?.bing).map((p) => `#${p.position} ${p.url}`).join(', ') || '–'}.`],
            spec: { rank: { google: rank.google || null, bing: rank.bing || null }, top3: rank.top3 || {}, theme: t.search },
          }))
        }
        if (k === 'not_retrieved.E') {
          for (const t of list(x.targets)) {
            const tracked = list(brands).find((b) => b.id === t.brandId)
            const alt = list(inventory).find((p) => comparesWith(p, [t.name, ...list(tracked?.name_patterns)]))
            const notes = [`ChatGPT's searches for ${t.name}: ${list(t.searches).map((q) => `"${q}"`).join(', ')}.`, list(t.cited).length ? `Cited in those answers: ${t.cited.map((p) => `${p.url} (${p.runs})`).join(', ')}.` : ''].filter(Boolean)
            if (alt) {
              const rk = riskFor(alt.url)
              if (rk.verdict !== 'low') continue // a winning comparison page is left as it is; a second one would compete with it
              push(base(x, { type: pageAction(alt.url), key: pageKey(pageAction(alt.url), alt.url), target: { url: alt.url, title: alt.title || titleOf(alt.url) }, searches: list(t.searches).slice(0, 6), ruleText: `ChatGPT searched for ${t.name} by name in ${t.answers} of these answers. ${company} already has a page that compares itself with ${t.name} (this one): add what answers those searches, in their own words.`, notes, spec: { brand: t.name, risk: rk, modify: true } }))
            } else {
              push(base(x, { type: 'new_article', key: altKey(t.name), target: { url: '', title: `${t.name} alternatives` }, searches: list(t.searches).slice(0, 6), ruleText: `ChatGPT searched for ${t.name} by name in ${t.answers} of these answers, and ${company} has no page that compares itself with ${t.name}. Write an article on alternatives to ${t.name} that lists ${company} among them, stating only what the pages of ${company} state.`, notes, spec: { brand: t.name, prompts, pillar: pickPillar(`${t.name} alternatives`, pillars) } }))
            }
          }
        }
        if (k === 'not_retrieved.F' || k === 'retrieved.F') {
          if (!x.page || !x.issue) continue
          push(base(x, {
            type: 'technical_fix', key: fixKey(x.page, x.issue), target: { url: x.page, title: titleOf(x.page) }, searches: allSearches,
            ruleText: `This page of ${company}: ${ISSUES[x.issue] || x.issue}. ${x.why}`,
            notes: [x.targets?.[0]?.evidence ? `Evidence: ${JSON.stringify(x.targets[0].evidence)}` : ''].filter(Boolean),
            spec: { issue: x.issue, issue_text: ISSUES[x.issue] || x.issue, evidence: x.targets?.[0]?.evidence || x.evidence || null },
          }))
        }

        /* ---------- retrieved, not cited ---------- */
        if (k === 'retrieved.A' || k === 'retrieved.D') {
          if (!items.length || !f.page?.url) continue
          push(modifyOrNew(f.page.url, topSearch, x, {
            ruleText: k === 'retrieved.A' ? `This page of ${company} was in the search results of these answers and not cited; the cited pages have more on the subject. Add what they have (below).` : `The cited pages give the answer first, or as a list, a table or prices; this page of ${company} does not. Add an answer-first block or a table at the top, keeping everything that is there.`,
            searches: allSearches,
            notes: [`${k === 'retrieved.A' ? 'What the cited pages have that this page does not' : 'What to put first'} (AI estimate): ${items.map((t) => `"${t}"`).join('; ')}.`, list(f.cited).length ? `Cited instead: ${f.cited.slice(0, 4).map((p) => `${p.url} (${p.runs})`).join(', ')}.` : ''].filter(Boolean),
            spec: { lacks: items, winning_pages: list(f.cited).slice(0, 5).map((p) => ({ url: p.url, runs: p.runs })) },
          }))
        }
        if (k === 'retrieved.B' || k === 'retrieved.C') {
          if (!topSearch) continue
          const type = k === 'retrieved.C' && providersOnly(f.cited) ? 'add_core_page' : 'new_article'
          const formats = formatsOf(f.cited)
          push(createOrModify(x, {
            type, key: themeKey(type, topSearch.query), target: { url: '', title: topSearch.query }, searches: allSearches,
            ruleText: k === 'retrieved.B' ? `The page of ${company} that was retrieved (${f.page?.url || '–'}) is off the subject of these searches. Write a page on their subject; leave the old page as it is.` : `The page retrieved is ${f.page?.kind === 'home' ? 'the home page' : 'not on the subject'}, and no page of ${company} is on the subject. Create the right page, modeled on what the cited pages do.`,
            notes: [prompts.length ? `The persona's questions: ${prompts.map((p) => `"${p}"`).join(' ')}` : '', list(f.cited).length ? `Cited: ${f.cited.slice(0, 4).map((p) => `${p.url} (${p.runs})`).join(', ')}.` : '', formats.length ? `What the cited pages are: ${formats.join('; ')}.` : ''].filter(Boolean),
            spec: { theme: topSearch.query, prompts, winning_pages: list(f.cited).slice(0, 5).map((p) => ({ url: p.url, runs: p.runs })), formats, pillar: pickPillar(topSearch.query, pillars) },
          }))
        }
        if (k === 'retrieved.E') {
          for (const t of list(x.targets).slice(0, 3)) {
            push(base(x, { type: 'off_site', key: pageKey('off_site', t.url), target: { url: t.url, title: t.title || '' }, searches: allSearches, ruleText: `Every page cited in these answers is a third party's. This one was cited in ${t.runs} of them${list(t.names).length ? ` and names ${t.names.join(', ')}` : ''}${t.listsUs === false ? `, not ${company}` : ''}. Ask to have ${company} listed on it.`, spec: { names: list(t.names) } }))
          }
          if (topSearch) push(base(x, { type: 'new_article', key: themeKey('new_article', topSearch.query), target: { url: '', title: topSearch.query }, searches: allSearches, ruleText: `ChatGPT cites only neutral pages here. Optional: a neutral comparison page of ${company} that lists the options in the same form, ${company} among them.`, spec: { optional: true, theme: topSearch.query, prompts, pillar: pickPillar(topSearch.query, pillars) } }))
        }

        /* ---------- cited, not named ---------- */
        if (k === 'cited.A') {
          if (!items.length) continue
          const subject = topSearch?.query || items[0]
          push(base(x, { type: 'decision', key: decisionKey('offer', subject), target: { url: '', title: '' }, searches: allSearches, fixedTitle: `Offer or not: ${items.slice(0, 2).join('; ')}`.slice(0, 90), ruleText: `The brands named here offer what the pages of ${company} do not: ${items.join('; ')}. Whether to offer it, or to mark this persona "Not ours", is a decision for ${company}.`, spec: { offer: items } }))
        }
        if (k === 'cited.B') {
          if (!items.length) continue
          const url = f.page?.url && !isArticle(f.page.url) ? f.page.url : home
          push(modifyOrNew(url, topSearch, x, { coreOnly: true, searches: allSearches, ruleText: `${company} offers what the brands named offer, and its page states it less clearly or with less. Add a clearer statement of the offer, true claims only, from ${company}'s own pages.`, notes: [`Ours against theirs (AI estimate): ${items.map((t) => `"${t}"`).join('; ')}.`], spec: { points_ours: items } }))
        }
        if (k === 'cited.C') {
          if (!f.page?.url) continue
          push(modifyOrNew(f.page.url, topSearch, x, { searches: allSearches, ruleText: `This page of ${company} lists options (${list(x.names).join(', ')}) and ${company} is ${x.appears === 'author_only' ? 'only its author' : 'not named on it'}. Add ${company} as one option, in the same format as the others.`, notes: [`The options it lists: ${list(x.names).join(', ')}.`], spec: { names: list(x.names), appears: x.appears } }))
        }
        if (k === 'cited.D') {
          if (!items.length || !f.page?.url) continue
          push(modifyOrNew(f.page.url, topSearch, x, { searches: allSearches, ruleText: `This page of ${company} was cited and never says in one line what ${company} offers and to whom. Add that line near the top.`, notes: [`The line (AI estimate, from ${company}'s pages): "${items[0]}".`], spec: { line: items[0] } }))
        }
        if (k === 'cited.E') {
          const word = items[0]
          if (!word) continue
          if (x.page) push(modifyOrNew(x.page, topSearch, x, { coreOnly: true, searches: allSearches, ruleText: `ChatGPT calls the brands it named "${word}", and ${company}'s pages do not use the word for ${company}; this page supports it. Add the word where the page says what ${company} is.`, spec: { word } }))
          else push(base(x, { type: 'decision', key: decisionKey('category', word), target: { url: '', title: '' }, searches: allSearches, fixedTitle: `Position as "${word}"?`, ruleText: `ChatGPT calls the brands it named "${word}", and no page of ${company} supports that word for ${company}. Whether to position ${company} that way is a decision.`, spec: { word } }))
        }

        /* ---------- named, qualified ---------- */
        const caveatQuotes = (kind) => list(f.caveats).filter((c) => c.kind === kind).map((c) => c.quote)
        if (k === 'qualified.A') {
          for (const q of caveatQuotes('A')) push(base(x, { type: 'decision', key: decisionKey('limit', q), target: { url: '', title: '' }, searches: allSearches, fixedTitle: 'Can the offer match this need, and should it?', ruleText: `ChatGPT states a limit of ${company}'s offer: "${q}". Can the offer match this need, and should it? A decision for ${company}.`, spec: { caveat: q } }))
        }
        if (k === 'qualified.B') {
          const url = f.page?.url || home
          const qs = caveatQuotes('B')
          if (!qs.length) continue
          push(modifyOrNew(url, topSearch, x, { searches: allSearches, ruleText: `ChatGPT states a caveat about ${company} that its pages contradict: ${qs.map((q) => `"${q}"`).join('; ')}. Make the offer clear on this page.`, notes: items.length ? [`What the page says (AI estimate): ${items.map((t) => `"${t}"`).join('; ')}.`] : [], spec: { caveats: qs } }))
        }
        if (k === 'qualified.C') {
          const qs = caveatQuotes('C')
          if (!qs.length) continue
          const proof = list(inventory).filter((p) => PROOF_PAGE.test(`${pathOf(p.url)} ${p.title}`)).slice(0, 3)
          const target = f.page?.url || home
          if (proof.length && target) push(modifyOrNew(target, topSearch, x, { searches: allSearches, ruleText: `ChatGPT doubts ${company}'s proof: ${qs.map((q) => `"${q}"`).join('; ')}. ${company} has proof pages (${proof.map((p) => p.url).join(', ')}): bring a proof section onto this page.`, spec: { caveats: qs, proof_pages: proof.map((p) => p.url) } }))
          else push(base(x, { type: 'add_core_page', key: PROOF_CORE_KEY, target: { url: '', title: 'Proof: case studies and results' }, searches: allSearches, ruleText: `ChatGPT doubts ${company}'s proof: ${qs.map((q) => `"${q}"`).join('; ')}. ${company} has no page of proof: add one.`, spec: { caveats: qs } }))
          push(base(x, { type: 'off_site', key: PROOF_KEY, target: { url: '', title: 'Sites other than your own' }, searches: allSearches, ruleText: `ChatGPT doubts ${company}'s proof: ${qs.map((q) => `"${q}"`).join('; ')}. Get reviews and independent write-ups on other sites.`, spec: { caveats: qs } }))
        }
        if (k === 'qualified.D') {
          const qs = caveatQuotes('D')
          if (!qs.length) continue
          if (x.page) push(modifyOrNew(x.page, topSearch, x, { searches: allSearches, ruleText: `ChatGPT states ${company}'s price (${qs.map((q) => `"${q}"`).join('; ')}), and the pricing page leaves it out or says otherwise. State the price on it.`, notes: items.length ? [`Price and pricing page (AI estimate): ${items.map((t) => `"${t}"`).join('; ')}.`] : [], spec: { caveats: qs } }))
          else push(base(x, { type: 'decision', key: decisionKey('price', qs[0]), target: { url: '', title: '' }, searches: allSearches, fixedTitle: 'Price: change it, or say why it is worth it?', ruleText: `ChatGPT states a caveat about ${company}'s price: ${qs.map((q) => `"${q}"`).join('; ')}, and the pricing page states the price as ChatGPT said. Whether to change the price or explain it is a decision.`, spec: { caveats: qs } }))
        }
        if (k === 'qualified.E') {
          for (const t of list(x.targets).slice(0, 3)) {
            push(base(x, { type: 'off_site', key: pageKey('off_site', t.page), target: { url: t.page, title: '' }, searches: allSearches, ruleText: `This page of another site was cited and carries the words of ChatGPT's caveat about ${company} ("${t.quote}"). Ask that site to correct it, if it is not true.`, spec: { caveat: t.quote } }))
            const mine = f.page?.url || home
            if (mine) push(modifyOrNew(mine, topSearch, x, { searches: allSearches, ruleText: `A caveat about ${company} comes from another site ("${t.quote}"). State the fact on ${company}'s own page.`, spec: { caveat: t.quote } }))
          }
        }

        /* ---------- named, listed ---------- */
        if (k === 'listed.AB') {
          if (!items.length) continue
          const url = f.page?.url || home
          const lead = list(f.recommended)[0]
          push(modifyOrNew(url, topSearch, x, { coreOnly: true, searches: allSearches, ruleText: `ChatGPT lists ${company} without saying what sets it apart${lead ? `, while it recommends ${lead.name}` : ''}. Add one line of difference${priority ? ` by ${f.priority || 'the persona\'s priority'}` : ''}.`, notes: [`ChatGPT on ${company}: ${list(f.quotes).slice(0, 2).map((q) => `"${q}"`).join('; ') || '–'}.`, lead ? `ChatGPT on ${lead.name}: ${list(lead.quotes).slice(0, 2).map((q) => `"${q}"`).join('; ')}.` : '', `The line (AI estimate): ${items.map((t) => `"${t}"`).join('; ')}.`].filter(Boolean), spec: { priority: f.priority || '', line: items[0], position: f.position ?? null } }))
        }

        /* ---------- recommended, not #1 (shown to the CEO: optional) ---------- */
        if (k === 'recommended.AB') {
          if (!items.length) continue
          const url = f.page?.url || home
          push(modifyOrNew(url, topSearch, x, { searches: allSearches, ruleText: `ChatGPT says about ${f.leader?.name || 'the #1'} what it does not say about ${company}. Optional: add these points to this page where ${company}'s pages show they are true.`, notes: [`The points (AI estimate): ${list(x.items).map((i) => `"${i.text}"${i.quote ? ` (ChatGPT on ${f.leader?.name || 'the #1'}: "${i.quote}")` : ''}`).join('; ')}.`], spec: { optional: true, leader: f.leader?.name || '', points_missing: items } }))
        }
        if (k === 'recommended.D') {
          push(base(x, { type: 'off_site', key: PROOF_KEY, target: { url: '', title: 'Sites other than your own' }, searches: allSearches, ruleText: `More of the pages cited here name ${f.leader?.name || 'the #1'} than ${company} (${x.counts ? `${x.counts.them} against ${x.counts.us}` : ''}). Optional: get ${company} written about on such pages.`, notes: list(x.targets).length ? [`Pages naming ${f.leader?.name || 'the #1'}: ${x.targets.map((t) => t.url).join(', ')}.`] : [], spec: { optional: true } }))
        }
      }

      // One rung, one theme: at most one "create a page". Several reasons of the rung leading to a new page on the same
      // subject make one, of the kind the cited pages call for (a core page where they are mostly providers' own pages).
      collapseCreates(out, rungStart, providersOnly(f.cited) ? 'add_core_page' : 'new_article')

      // Names ChatGPT searched alone that are not tracked: one decision per Scenario, whatever the verdict of E.
      if (rung === 'not_retrieved') {
        for (const u of list(list(saved.reasons).find((y) => y.key === 'E')?.untracked)) {
          const was = untracked.get(u.key) || { name: u.name, answers: 0, personas: [], evidence: [] }
          was.answers += u.answers
          was.personas.push(`${r.label}: ${u.answers}`)
          was.evidence.push(ev('E', `ChatGPT searched for ${u.name} by name in ${u.answers} answers of ${r.label}; ${u.name} is not a tracked competitor.`))
          untracked.set(u.key, was)
        }
      }
      if (rung === 'top') tops.push({ r, row, saved })
    }
  }

  if (untracked.size) {
    const rows = [...untracked.values()].sort((a, b) => b.answers - a.answers || a.name.localeCompare(b.name)).slice(0, 6)
    const names = rows.map((u) => u.name)
    out.push(cand({ rule: 'not_retrieved.E', type: 'decision', key: untrackedKey(situation?.id, names), target: { url: '', title: '' }, answers: rows[0].answers, uncapped: true, fixedTitle: `Competitor or not: ${names.join(', ')}`, ruleText: `ChatGPT searched for these companies by name, and none is on the list of tracked competitors of ${company}: ${rows.map((u) => `${u.name} (${u.personas.join('; ')})`).join(', ')}. The app proposes a comparison page only against a tracked competitor. For each: add it to the tracked brands (AEO Playbook › Prompt Tests) if founders weigh it against ${company}, or leave it.`, evidence: rows.flatMap((u) => u.evidence), spec: { names } }))
  }

  // The top rung: one monitor for the Scenario, with the winning pages, the searches and the lessons.
  if (tops.length) {
    const pages = new Map()
    for (const { saved } of tops) for (const p of list(saved.facts?.ownCited)) { const k2 = urlKey(p.url); const row = pages.get(k2) || { url: p.url, title: p.title, answers: 0 }; row.answers += p.runs || 0; pages.set(k2, row) }
    const answers = tops.reduce((s, t) => s + (t.saved.answers || 0), 0)
    const win = {
      situation_id: situation.id, code: str(situation.code),
      personas: tops.map(({ r, saved }) => ({ label: r.label, x: saved.answers, runs: r.runs })),
      answers,
      pages: [...pages.values()].sort((a, b) => b.answers - a.answers).slice(0, 6),
      // Each search once (the first persona's counts), with what the report and the page show: kind, answers, named.
      searches: [...new Map(tops.flatMap(({ saved }) => list(saved.facts?.winSearches)).filter((t) => t?.query).map((t) => [t.query, { query: t.query, kind: t.kind || '', answers: Number(t.answers) || 0, named: Number(t.named ?? t.answers) || 0 }])).values()].slice(0, 6),
      reasons: tops.flatMap(({ r, saved }) => list(saved.lessons).map((l) => ({ lesson: l.lesson, personas: 1, from: r.label }))).slice(0, 6),
      reservations: [],
    }
    out.push(cand({ rule: 'top', type: 'monitor', key: MONITOR_KEY, target: { url: win.pages[0]?.url || '', title: win.pages[0]?.title || '' }, answers, ruleText: `${company} is recommended and named first in ${answers} answers of this Scenario.`, evidence: tops.map(({ r, row, saved }) => ({ result_id: str(row.id), situation_id: situation.id, scenario_run_id: runId, prompt_id: r.promptId, code: str(situation.code), scenario: str(situation.title), persona: r.persona, prompt: r.label, rung: 'top', reason: '', named: `${r.own?.x ?? 0} of ${r.runs}`, line: `${RUNGS.top.label} in ${saved.answers} of ${r.runs} answers.`, quotes: [], at })), spec: { wins: [win] } }))
  }
  return out
}

/**
 * The keys of the open entries this Scenario's pass must keep even though it does not make them now: an entry whose
 * evidence comes from a persona whose diagnosis is incomplete (something skipped for the budget or the monthly cap),
 * or from a rung of it with any reason left "unclear". What was not settled this time does not take an action away.
 * @param {Array<object>} existing the company's `fo_actions` rows
 * @param {Array<object>} readings the `fo_prompt_results` rows of the Run
 */
export function keptKeys(existing, readings, situationId) {
  const byId = new Map(list(readings).map((x) => [str(x.id), x.analysis || {}]))
  const unsettled = (e) => {
    const a = byId.get(str(e.result_id))
    if (!a || a.kind !== 'diagnosis') return false
    if (a.incomplete) return true
    // Only the reason that made this entry: an entry whose own reason is now settled is not kept by another unclear one.
    return list(a.rungs?.[e.rung]?.reasons).some((y) => y.key === e.reason && y.verdict === 'unclear')
  }
  return uniq(list(existing).filter((r) => r.status === 'open' && str(r.key) && list(r.evidence).some((e) => e.situation_id === situationId && e.rung && unsettled(e))).map((r) => r.key))
}

/** The order of work of the recommendations (`RULES` of actions.js), for a check. */
export const ORDER = Object.keys(RULES)
