// Fan-Out Engine: the checks behind the diagnosis (spec section 4). The pure parts (robots.txt, addresses, the
// budget, the rank check's reply, traffic by page) are tested; the async helpers at the end are the server's and
// take their clients as arguments.
//
// Results are cached on the Run (`fo_scenario_runs.checks`, migration 109) keyed by search or address, so a second
// pass costs nothing. Every paid call is weighed against the budget of the pass first.

import { isGoto, organicSite } from '../serp/organicSite.js'
import { googleSerp } from '../serp/googleSerp.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const round = (n) => Math.round(Number(n || 0) * 10000) / 10000

/* ---------- addresses ---------- */

/** An address as the checks compare it: host in lower case without "www.", path without query, fragment or trailing slash. */
export function normUrl(u) {
  const s = str(u)
  if (!s) return ''
  try {
    const x = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
    return `${x.hostname.toLowerCase().replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '')}`
  } catch {
    return s.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '')
  }
}
/** The path of an address as a bot hit records it: "/x/y", no query, no trailing slash ("/" for the home page). */
export function normPath(u) {
  const s = str(u)
  let p = s
  try { p = /^https?:\/\//i.test(s) ? new URL(s).pathname : s } catch { p = s }
  p = p.replace(/[?#].*$/, '').replace(/\/+$/, '')
  return p.startsWith('/') ? p : `/${p}`
}

/* ---------- robots.txt ---------- */

/**
 * The groups of a robots.txt: each with its user agents (lower case) and its Allow / Disallow rules, in order.
 * Consecutive User-agent lines share one group. Comments and unknown lines are skipped. Never throws.
 * @returns {Array<{ agents: string[], rules: Array<{ allow: boolean, path: string }> }>}
 */
export function parseRobots(text) {
  const groups = []
  let cur = null
  let lastWasAgent = false
  for (const raw of str(text).split(/\r?\n/).slice(0, 5000)) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line)
    if (!m) continue
    const field = m[1].toLowerCase()
    const value = m[2].trim()
    if (field === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur) }
      if (value) cur.agents.push(value.toLowerCase())
      lastWasAgent = true
      continue
    }
    lastWasAgent = false
    if (!cur) continue
    if (field === 'allow' || field === 'disallow') cur.rules.push({ allow: field === 'allow', path: value })
  }
  return groups
}

/** A rule's path as a pattern: "*" any run of characters, "$" at the end anchors it. Matched from the start of the path. */
const ruleRe = (path) => {
  const end = path.endsWith('$')
  const body = (end ? path.slice(0, -1) : path).split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  return new RegExp(`^${body}${end ? '$' : ''}`)
}

/**
 * Whether a bot may fetch a path, by the robots.txt groups: the groups naming the bot (any case) or, when none does,
 * the "*" groups; among their rules the longest matching path wins, Allow on a tie; no match = allowed. An empty
 * Disallow allows everything.
 * @returns {{ allowed: boolean, group: string, rule: string }} `group`: the agent the rule came from ('' when no group applies)
 */
export function robotsVerdict(groups, agent, path) {
  const a = str(agent).toLowerCase()
  const named = list(groups).filter((g) => g.agents.includes(a))
  const use = named.length ? named : list(groups).filter((g) => g.agents.includes('*'))
  if (!use.length) return { allowed: true, group: '', rule: '' }
  const p = normPath(path) || '/'
  let best = null
  for (const g of use) {
    for (const r of g.rules) {
      if (!r.path) continue // "Disallow:" with nothing allows all
      let hit = false
      try { hit = ruleRe(r.path).test(p) || (p === '/' ? false : ruleRe(r.path).test(`${p}/`)) } catch { hit = false }
      if (!hit) continue
      const len = r.path.replace(/[*$]/g, '').length
      if (!best || len > best.len || (len === best.len && r.allow && !best.allow)) best = { len, allow: r.allow, rule: `${r.allow ? 'Allow' : 'Disallow'}: ${r.path}` }
    }
  }
  return { allowed: best ? best.allow : true, group: named.length ? a : '*', rule: best?.rule || '' }
}

/** The bots the robots check looks at. */
export const ROBOTS_AGENTS = ['OAI-SearchBot', 'ChatGPT-User']

/** For one page: is it blocked for OAI-SearchBot (its own group or "*")? With the rule that blocks it. */
export function robotsBlocks(groups, url) {
  const v = robotsVerdict(groups, 'OAI-SearchBot', normPath(url))
  return v.allowed ? null : { agent: 'OAI-SearchBot', group: v.group, rule: v.rule }
}

/* ---------- the budget of a pass ---------- */

/** What one AI token costs, in dollars (the model of the engine's calls, claude-sonnet-4-6). */
export const AI_PRICE = { input: 3 / 1e6, output: 15 / 1e6 }
/** What a rank check costs before its real cost is known (DataForSEO live SERP, depth 20): used to decide whether to call. */
export const SERP_ESTIMATE = 0.004
/** What one page loaded through a browser costs before its real cost is known. */
export const RENDER_ESTIMATE = 0.01
/** The budget of one pass of a Scenario, all costs included (CEO, 2026-12-17). */
export const PASS_BUDGET = 10

/** The dollar cost of one AI call from its usage. */
export const aiCost = (usage) => round((Number(usage?.input_tokens) || 0) * AI_PRICE.input + (Number(usage?.output_tokens) || 0) * AI_PRICE.output)
/** The most one AI call can cost: its request (about 3.5 characters a token) and every output token it may write. */
export const aiEstimate = (promptText, maxTokens) => round((str(promptText).length / 3.5) * AI_PRICE.input + (Number(maxTokens) || 0) * AI_PRICE.output)

/**
 * The running total of a pass. `spent`: what the pass already cost before this request. `can(est)` says whether a
 * call of that estimated cost still fits; `add(cost, kind)` records what it actually cost; `skipped` counts the calls
 * left out for the budget.
 */
export function createBudget({ limit = PASS_BUDGET, spent = 0 } = {}) {
  const lim = Number(limit) > 0 ? Number(limit) : PASS_BUDGET
  const by = { serp: 0, render: 0, ai: 0 }
  let used = 0
  let skipped = 0
  return {
    limit: lim,
    get spent() { return round(Number(spent) || 0) },
    get used() { return round(used) },
    get total() { return round((Number(spent) || 0) + used) },
    get by() { return { ...by } },
    get skipped() { return skipped },
    get over() { return skipped > 0 },
    can(est) {
      const ok = (Number(spent) || 0) + used + (Number(est) || 0) <= lim + 1e-9
      if (!ok) skipped += 1
      return ok
    },
    add(cost, kind = 'ai') {
      const c = Number(cost) || 0
      used += c
      by[kind] = round((by[kind] || 0) + c)
      return c
    },
  }
}

/* ---------- the rank check ---------- */

export const SERP_PATHS = { google: '/v3/serp/google/organic/live/regular', bing: '/v3/serp/bing/organic/live/regular' }
export const SERP_ENGINES = Object.keys(SERP_PATHS)
/** A rank check "ranks" a page when it is in this many first results. */
export const TOP_N = 10

const ownsHost = (domains, hostname) => {
  const d = str(hostname).toLowerCase().replace(/^www\./, '')
  return Boolean(d) && list(domains).some((x) => { const b = str(x).toLowerCase().replace(/^www\./, ''); return b && (d === b || d.endsWith(`.${b}`)) })
}

/**
 * One engine's reply to a rank check, read: the organic results in order; the company's best position and page
 * (null when none of its pages is in the results); the first three results.
 * @param {object} result `result[0]` of the DataForSEO reply
 * @param {string[]} domains the company's domains
 */
export function serpRead(result, domains) {
  const items = list(result?.items).filter((x) => x && (x.type === 'organic' || x.type == null) && str(x.url))
  // Google's results come with a redirect in place of their link. DataForSEO is asked to follow it
  // (`resolve_goto_urls`); on a live request it does not always. A result still behind the redirect has its
  // site read from the breadcrumb (lib/serp/organicSite.js): the page is then not known, the row links to the site.
  const rows = items.map((x, i) => {
    const site = organicSite(x)
    return { position: Number(x.rank_group) || Number(x.rank_absolute) || i + 1, url: site.url || (site.domain ? `https://${site.domain}/` : ''), title: str(x.title).slice(0, 160), domain: site.domain, ...(site.approx ? { approx: true } : {}) }
  })
  const ours = rows.find((r) => ownsHost(domains, r.domain))
  return { ours: ours ? { position: ours.position, url: ours.url, ...(ours.approx ? { approx: true, title: ours.title } : {}) } : null, top3: rows.slice(0, 3), results: rows.length }
}

/** A stored rank check read before the redirect was understood: its results are all "google.com". Asked again. */
export const staleRank = (check) => Boolean(check?.ok) && list(check.top3).some((x) => isGoto(x?.url))

/** The key of a search in the cache: its words in lower case, one space between. */
export const searchKey = (q) => str(q).toLowerCase().replace(/\s+/g, ' ')

/** True when a page ranks in the top 10 of at least one engine of a rank check. */
export const ranksTop = (check) => SERP_ENGINES.some((e) => check?.[e]?.ok && check[e].ours && check[e].ours.position <= TOP_N)
/** True when a top-10 place is of a known page: not one read from the breadcrumb, where only the site is known. */
export const ranksTopExact = (check) => SERP_ENGINES.some((e) => check?.[e]?.ok && check[e].ours && check[e].ours.position <= TOP_N && !check[e].ours.approx)
/** True when the rank check ran on both engines and the company is in the top 10 of neither. */
export const ranksLow = (check) => SERP_ENGINES.every((e) => check?.[e]?.ok) && !ranksTop(check)

/* ---------- Google and Bing traffic, bot hits ---------- */

/**
 * The rows of `analytics_pages` summed by page (`normUrl`), per source: clicks and impressions; `rows`: how many
 * rows of each source there were (none = that source is not connected for the company).
 * @returns {{ gsc: Record<string, { clicks: number, impressions: number }>, bing: Record<string, { clicks: number, impressions: number }>, rows: { gsc: number, bing: number } }}
 */
export function trafficByPage(rows) {
  const out = { gsc: {}, bing: {}, rows: { gsc: 0, bing: 0 } }
  for (const r of list(rows)) {
    const src = r?.source === 'bing' ? 'bing' : r?.source === 'gsc' ? 'gsc' : ''
    const k = normUrl(r?.page)
    if (!src || !k) continue
    out.rows[src] += 1
    const row = out[src][k] || { clicks: 0, impressions: 0 }
    row.clicks += Number(r.clicks) || 0
    row.impressions += Number(r.impressions) || 0
    out[src][k] = row
  }
  return out
}
export const BOTS = ['OAI-SearchBot', 'ChatGPT-User', 'Bingbot']
/** The rows of `analytics_bot_hits` summed by path (`normPath`) and bot, the bots of BOTS only. */
export function botHitsByPath(rows) {
  const out = {}
  for (const r of list(rows)) {
    const bot = BOTS.find((b) => b.toLowerCase() === str(r?.bot).toLowerCase())
    if (!bot) continue
    const p = normPath(r?.path)
    const row = out[p] || {}
    row[bot] = (row[bot] || 0) + (Number(r.hits) || 0)
    out[p] = row
  }
  return out
}
/** One page's traffic and crawl, from the two maps above. */
export function pageSignals(url, traffic, hits) {
  const k = normUrl(url)
  const g = traffic?.gsc?.[k] || { clicks: 0, impressions: 0 }
  const b = traffic?.bing?.[k] || { clicks: 0, impressions: 0 }
  const h = hits?.[normPath(url)] || {}
  return { clicks: g.clicks, impressions: g.impressions, bing_impressions: b.impressions, bingbot: h.Bingbot || 0, oai: h['OAI-SearchBot'] || 0, chatgpt_user: h['ChatGPT-User'] || 0 }
}
/** "Never crawled": no Bing impressions, no Bingbot and no OAI-SearchBot hit in the period. */
export const neverSeen = (s) => !s?.bing_impressions && !s?.bingbot && !s?.oai
/**
 * Whether "never crawled" can be told at all: the company has Bing page rows AND bot hits in the period. Without
 * them, every page would look never crawled.
 */
export const crawlDataConnected = (signals) => Boolean(signals?.traffic?.rows?.bing > 0) && Object.values(signals?.hits || {}).some((h) => Object.values(h || {}).some((n) => n > 0))
/** Whether the Google data needed by the low-risk rule is there: some GSC rows for the company. */
export const googleDataConnected = (traffic) => Boolean(traffic?.rows?.gsc > 0)

/* ---------- the server's helpers ---------- */

const MISSING = new Set(['42703', 'PGRST204', '42P01', 'PGRST205'])
/** True when a database error says the column or table is not there yet (migration 109 not applied). */
export const missingColumn = (error) => Boolean(error) && (MISSING.has(error.code) || /column .*checks.* does not exist|could not find the 'checks' column/i.test(String(error.message || '')))

/** The checks cached on a Run. `{ checks: {}, missing: true }` before migration 109. */
export async function loadChecks(supabase, runId) {
  const { data, error } = await supabase.from('fo_scenario_runs').select('checks').eq('id', runId).maybeSingle()
  if (error && missingColumn(error)) return { checks: {}, missing: true }
  if (error) throw error
  return { checks: data?.checks && typeof data.checks === 'object' ? data.checks : {}, missing: false }
}
/** Merges a patch into the checks of a Run (read again first). Nothing is written before migration 109. */
export async function saveChecks(supabase, runId, patch) {
  const cur = await loadChecks(supabase, runId)
  if (cur.missing) return false
  const next = { ...cur.checks }
  for (const [k, v] of Object.entries(patch || {})) next[k] = v && typeof v === 'object' && !Array.isArray(v) && next[k] && typeof next[k] === 'object' ? { ...next[k], ...v } : v
  const { error } = await supabase.from('fo_scenario_runs').update({ checks: next }).eq('id', runId)
  if (error && missingColumn(error)) return false
  if (error) throw error
  return true
}

/** One rank check on one engine (US, English, depth 20). Never throws. */
export async function rankCheck(dfsCall, engine, query, domains) {
  const path = SERP_PATHS[engine]
  if (!path) return { ok: false, error: 'unknown engine', cost: 0 }
  try {
    const task = { keyword: str(query).slice(0, 700), location_code: 2840, language_code: 'en', depth: 20 }
    const res = engine === 'google' ? await googleSerp(dfsCall, path, task) : await dfsCall(path, { task, timeoutMs: 60_000 })
    const cost = Number(res?.cost) || 0
    // "Partial results": the first page came, a later one did not. The first page is enough to say who is in the top 10.
    const partial = !res?.ok && /partial results/i.test(String(res?.error || '')) && list(res.result?.[0]?.items).length > 0
    if ((!res?.ok && !partial) || !res.result?.[0]) return { ok: false, error: String(res?.error || 'no result').slice(0, 200), cost }
    return { ok: true, ...serpRead(res.result[0], domains), cost, at: new Date().toISOString(), ...(partial ? { partial: true } : {}) }
  } catch (err) {
    return { ok: false, error: String(err?.message || err).slice(0, 200), cost: 0 }
  }
}

/**
 * The rows of a table for a company since a date, the most recent first, read in pages of 1,000 (at most `max`).
 * Newest first: when a company has more rows than the cap, the days left out are the oldest, never the recent ones.
 * (supabase-js cannot sum by page without a database function; the 90 days of one company fit well under the cap.)
 */
async function pagedRows(supabase, table, cols, companyId, since, max = 60_000) {
  const out = []
  let truncated = false
  for (let from = 0; ; from += 1000) {
    if (from >= max) { truncated = true; break }
    const { data, error } = await supabase.from(table).select(cols).eq('company_id', companyId).gte('date', since).order('date', { ascending: false }).range(from, from + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return { rows: out, truncated }
}
/** Google and Bing page stats and AI / Bing bot hits of the last `days` days. A table that is missing reads as empty. */
export async function loadSignals(supabase, companyId, { days = 90, today = new Date() } = {}) {
  const since = new Date(today.getTime() - days * 86_400_000).toISOString().slice(0, 10)
  const safe = (p) => p.catch((err) => { if (missingColumn(err)) return { rows: [], truncated: false }; throw err })
  const [pages, hits] = await Promise.all([
    safe(pagedRows(supabase, 'analytics_pages', 'source, page, clicks, impressions, date', companyId, since)),
    safe(pagedRows(supabase, 'analytics_bot_hits', 'bot, path, hits, date', companyId, since)),
  ])
  return { traffic: trafficByPage(pages.rows), hits: botHitsByPath(hits.rows), since, rows: { pages: pages.rows.length, hits: hits.rows.length }, truncated: pages.truncated || hits.truncated }
}
