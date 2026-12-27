// A second engine beside ChatGPT in a Run (2026-12-26: the Gemini app).
//
// The truth is the app's answer (DataForSEO's capture of the real Gemini app): who is named, what is cited.
// The app capture carries no searches, so a second layer explains it: the same prompt asked once of the Gemini
// API on the app's own model gives the searches that model writes ("likely searches": never shown as what the
// app ran), and each distinct search is checked on Google to see whether it returns the pages the app cited and
// where the company stands. Decided after two pilots (lib/fan-out/pilot.js; STATUS.md, "Gemini pilot").
//
// Rows live apart from fo_runs (migration 114), so nothing that reads a Run's ChatGPT answers changes.
// The functions take what reaches the network as `deps`; the summary is pure.

import { domainHit, isNamed } from '../prompt-tests/derive.js'
import { PILOTS, captureApi, captureApp, queryKey, serpRows } from './pilot.js'
import { orderOf, ownLabel } from './ladder.js'

export const ENGINE = 'gemini'
export const ENGINE_LABEL = 'Gemini'
/** The API layer: the app's own model, as it comes (it searched in 18 of 18 answers of pilot 2). */
const API = PILOTS['gemini-2']
export const APP_UNIT_COST = 0.004
export const SERP_UNIT_COST = 0.006
export const CAPTURE_STEP = 4
export const SEARCH_STEP = 6
export const SERP_STEP = 6
/** Likely searches checked on Google at most, the ones most prompts share first. */
export const SERP_MAX = 40
const SERP_PATH = '/v3/serp/google/organic/live/regular'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v))
const round = (n) => Math.round(Number(n || 0) * 10000) / 10000
const pageOf = (url) => str(url).split('#')[0]

async function all(q) {
  const { data, error } = await q
  if (error) throw error
  return list(data)
}

/** What the Run asked of ChatGPT: its prompts and run numbers. The engine is asked exactly the same. */
async function runPlan(supabase, run) {
  const rows = await all(supabase.from('fo_runs').select('prompt_id, run_no').eq('scenario_run_id', run.id))
  const ids = [...new Set(rows.map((r) => r.prompt_id))]
  const prompts = ids.length ? await all(supabase.from('fo_prompts').select('id, prompt, persona, style, sort').in('id', ids)) : []
  const byId = Object.fromEntries(prompts.map((p) => [p.id, p]))
  const seen = new Set()
  const calls = []
  for (const r of rows) {
    const k = `${r.prompt_id}|${r.run_no}`
    if (seen.has(k) || !byId[r.prompt_id]) continue
    seen.add(k)
    calls.push({ promptId: r.prompt_id, runNo: r.run_no })
  }
  calls.sort((a, b) => a.runNo - b.runNo || (byId[a.promptId].sort ?? 0) - (byId[b.promptId].sort ?? 0))
  return { calls, prompts: prompts.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)), byId }
}

const light = (supabase, table, run, cols) => all(supabase.from(table).select(cols).eq('scenario_run_id', run.id).eq('engine', ENGINE))

/** The distinct likely searches of a Run, the ones most prompts share first. */
export function likelySearches(searchRows) {
  const by = new Map()
  for (const r of list(searchRows)) {
    if (r.status !== 'ok') continue
    for (const q of new Set(list(r.queries).map((x) => str(x).trim()).filter(Boolean))) {
      const key = queryKey(q)
      const row = by.get(key) || { key, query: q, prompts: new Set() }
      row.prompts.add(r.prompt_id)
      by.set(key, row)
    }
  }
  return [...by.values()].map((r) => ({ key: r.key, query: r.query, prompts: r.prompts.size, promptIds: [...r.prompts] })).sort((a, b) => b.prompts - a.prompts || (a.key < b.key ? -1 : 1))
}

/**
 * Where the engine stands in a Run, in three stages each ready when the one before has nothing left untried:
 * the app's answers, the likely searches (one API call a prompt), the Google check of each search.
 */
export async function engineStatus(supabase, companyId, run) {
  const [plan, caps, searches, serps] = await Promise.all([
    runPlan(supabase, run),
    light(supabase, 'fo_engine_runs', run, 'prompt_id, run_no, status, error, cost'),
    light(supabase, 'fo_engine_searches', run, 'prompt_id, status, error, queries'),
    light(supabase, 'fo_engine_serps', run, 'query_key, status, error, cost'),
  ])
  const st = (rows, key) => { const m = new Map(); for (const r of rows) m.set(key(r), r.status); return m }
  const capSt = st(caps, (r) => `${r.prompt_id}|${r.run_no}`)
  const capLeft = plan.calls.filter((c) => capSt.get(`${c.promptId}|${c.runNo}`) !== 'ok')
  // The next stages wait for every answer to have been tried, and for at least one to have come: nothing is
  // searched or checked on Google with no answer to compare it with.
  const capReady = capLeft.length < plan.calls.length && capLeft.every((c) => capSt.has(`${c.promptId}|${c.runNo}`))
  const seaSt = st(searches, (r) => r.prompt_id)
  const seaLeft = capReady ? plan.prompts.filter((p) => seaSt.get(p.id) !== 'ok').map((p) => p.id) : []
  const seaReady = capReady && seaLeft.every((id) => seaSt.has(id))
  const queries = seaReady ? likelySearches(searches).slice(0, SERP_MAX) : []
  const serpSt = st(serps, (r) => r.query_key)
  const serpLeft = queries.filter((q) => serpSt.get(q.key) !== 'ok').map((q) => q.query)
  const failed = (rows) => rows.filter((r) => r.status === 'failed')
  return {
    engine: ENGINE,
    label: ENGINE_LABEL,
    started: caps.length > 0,
    captures: { planned: plan.calls.length, done: plan.calls.length - capLeft.length, failed: failed(caps).length, left: capLeft, error: failed(caps)[0]?.error || '' },
    searches: { ready: capReady, planned: plan.prompts.length, done: capReady ? plan.prompts.length - seaLeft.length : 0, failed: failed(searches).length, left: seaLeft, error: failed(searches)[0]?.error || '' },
    serps: { ready: seaReady, planned: queries.length, done: queries.length - serpLeft.length, failed: failed(serps).length, left: serpLeft, error: failed(serps)[0]?.error || '' },
    cost: round([...caps, ...serps].reduce((s, r) => s + (Number(r.cost) || 0), 0)),
    estCost: round(plan.calls.length * APP_UNIT_COST + Math.min(SERP_MAX, plan.prompts.length * 2) * SERP_UNIT_COST),
    done: capReady && seaReady && serpLeft.every((q) => serpSt.has(queryKey(q))) && capLeft.length < plan.calls.length,
  }
}

/**
 * One step: the answers asked (up to four), or the likely searches of prompts (up to six), or Google checks
 * (up to six). Only what the status lists as left is done, each once a step; nothing already made is paid again.
 * @param {{ captures?: Array<{ promptId: string, runNo: number }>, searches?: string[], serps?: string[] }} work
 * @param {{ dfsCall: Function, fetch: Function, geminiKey: string, settings: object }} deps
 */
export async function engineStep(supabase, companyId, run, work, deps) {
  const [status, plan] = await Promise.all([engineStatus(supabase, companyId, run), runPlan(supabase, run)])
  const base = { scenario_run_id: run.id, company_id: companyId, engine: ENGINE }
  // A try that failed may have been charged: its cost stays in the row when the next try is saved over it.
  const [capRows, serpRowsNow] = await Promise.all([light(supabase, 'fo_engine_runs', run, 'prompt_id, run_no, cost'), light(supabase, 'fo_engine_serps', run, 'query_key, cost')])
  const paidCap = Object.fromEntries(capRows.map((r) => [`${r.prompt_id}|${r.run_no}`, Number(r.cost) || 0]))
  const paidSerp = Object.fromEntries(serpRowsNow.map((r) => [r.query_key, Number(r.cost) || 0]))
  const now = () => new Date().toISOString()
  const save = async (table, row, onConflict) => { const { error } = await supabase.from(table).upsert(row, { onConflict }); if (error) throw error }

  const capLeft = new Set(status.captures.left.map((c) => `${c.promptId}|${c.runNo}`))
  const caps = list(work?.captures).map((c) => ({ promptId: str(c?.promptId), runNo: Number(c?.runNo) })).filter((c) => capLeft.delete(`${c.promptId}|${c.runNo}`)).slice(0, CAPTURE_STEP)
  const seaLeft = new Set(status.searches.left)
  const seas = caps.length ? [] : list(work?.searches).map(str).filter((id) => seaLeft.delete(id)).slice(0, SEARCH_STEP)
  const serpLeft = new Map(status.serps.left.map((q) => [queryKey(q), q]))
  const serps = caps.length || seas.length ? [] : list(work?.serps).map((q) => queryKey(q)).filter((k) => serpLeft.has(k) && (serpLeft.get(k) !== null)).filter((k, i, a) => a.indexOf(k) === i).slice(0, SERP_STEP).map((k) => ({ key: k, query: serpLeft.get(k) }))

  await Promise.all([
    ...caps.map(async (c) => {
      const started = Date.now()
      const got = await captureApp(plan.byId[c.promptId].prompt, deps.settings, deps)
      const row = { ...base, situation_id: run.situation_id, prompt_id: c.promptId, run_no: c.runNo, cost: round((Number(got.cost) || 0) + (paidCap[`${c.promptId}|${c.runNo}`] || 0)), seconds: Math.round((Date.now() - started) / 100) / 10, ran_at: now(), raw: got.raw || null }
      await save('fo_engine_runs', got.ok ? { ...row, status: 'ok', error: null, model: got.row.model, answer: got.row.answer, cited: got.row.cited } : { ...row, status: 'failed', error: str(got.error).slice(0, 500), model: null, answer: null, cited: [] }, 'scenario_run_id,engine,prompt_id,run_no')
    }),
    ...seas.map(async (id) => {
      const got = await captureApi(plan.byId[id].prompt, API, deps)
      const row = { ...base, prompt_id: id, ran_at: now(), raw: got.raw || null }
      await save('fo_engine_searches', got.ok ? { ...row, status: 'ok', error: null, model: got.row.model, queries: got.row.queries, cited: got.row.cited } : { ...row, status: 'failed', error: str(got.error).slice(0, 500), model: null, queries: [], cited: [] }, 'scenario_run_id,engine,prompt_id')
    }),
    ...serps.map(async (q) => {
      let row
      try {
        const res = await deps.dfsCall(SERP_PATH, { task: { keyword: q.query.slice(0, 700), location_code: 2840, language_code: 'en', depth: 20 }, timeoutMs: 60_000 })
        const cost = round(res?.cost)
        const items = list(res?.result?.[0]?.items)
        // A reply whose later page failed still has its first page; a search with no results at all is an answer.
        const partial = !res?.ok && /partial results/i.test(str(res?.error)) && items.length > 0
        const none = !res?.ok && /no search results|40102/i.test(str(res?.error))
        row = (res?.ok && res.result?.[0]) || partial ? { status: 'ok', error: null, results: serpRows(res.result[0]), cost } : none ? { status: 'ok', error: null, results: [], cost } : { status: 'failed', error: str(res?.error || 'no result').slice(0, 300), results: [], cost }
      } catch (err) {
        row = { status: 'failed', error: str(err?.message || err).slice(0, 300), results: [], cost: 0 }
      }
      await save('fo_engine_serps', { ...base, query_key: q.key, query: q.query, ran_at: now(), ...row, cost: round((Number(row.cost) || 0) + (paidSerp[q.key] || 0)) }, 'scenario_run_id,engine,query_key')
    }),
  ])
  return { did: { captures: caps.length, searches: seas.length, serps: serps.length }, status: await engineStatus(supabase, companyId, run) }
}

/**
 * The counts of one engine's answers, pure. `answers`: [{ prompt_id, answer, cited: [{ domain, url, title }] }].
 * Named: the brand's name is in the answer (the same test for every engine). Cited: a page of the company is
 * among the answer's sources.
 */
export function countAnswers(answers, prompts, brands) {
  const own = list(brands).find((b) => b.is_own) || null
  const rivals = list(brands).filter((b) => !b.is_own)
  const ownsDomain = (d) => Boolean(own) && list(own.domains).some((x) => domainHit(d, x))
  const personaOf = Object.fromEntries(list(prompts).map((p) => [p.id, p.persona || '']))
  const blank = () => ({ answers: 0, named: 0, cited: 0, sources: 0, rivals: {} })
  const total = blank()
  const personas = {}
  const pages = new Map()
  const sites = new Map()
  for (const a of list(answers)) {
    const key = personaOf[a.prompt_id] || ''
    const groups = [total, (personas[key] ||= blank())]
    const named = Boolean(own) && isNamed(a.answer || '', own)
    const cited = list(a.cited).some((c) => ownsDomain(c.domain))
    const named_rivals = rivals.filter((b) => isNamed(a.answer || '', b)).map((b) => b.name)
    for (const g of groups) {
      g.answers += 1
      if (named) g.named += 1
      if (cited) g.cited += 1
      if (list(a.cited).length) g.sources += 1
      for (const n of named_rivals) g.rivals[n] = (g.rivals[n] || 0) + 1
    }
    for (const d of new Set(list(a.cited).map((c) => str(c.domain).toLowerCase().replace(/^www\./, '')).filter(Boolean))) {
      const row = sites.get(d) || { domain: d, answers: 0, own: ownsDomain(d) }
      row.answers += 1
      sites.set(d, row)
    }
    for (const u of new Set(list(a.cited).map((c) => pageOf(c.url)).filter(Boolean))) {
      const c = list(a.cited).find((x) => pageOf(x.url) === u)
      const row = pages.get(u) || { url: u, domain: str(c.domain).replace(/^www\./, ''), title: str(c.title).slice(0, 160), answers: 0, own: ownsDomain(c.domain) }
      row.answers += 1
      pages.set(u, row)
    }
  }
  const top = (g) => { const [name, n] = Object.entries(g.rivals).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0] || []; return name ? { name, named: n } : null }
  const shape = (g) => ({ answers: g.answers, named: g.named, cited: g.cited, sources: g.sources, topRival: top(g) })
  return {
    ...shape(total),
    rivals: Object.entries(total.rivals).map(([name, named]) => ({ name, named })).sort((x, y) => y.named - x.named || (x.name < y.name ? -1 : 1)),
    personas: Object.entries(personas).map(([persona, g]) => ({ persona, ...shape(g) })),
    pages: [...pages.values()].sort((x, y) => y.answers - x.answers || (x.url < y.url ? -1 : 1)),
    sites: [...sites.values()].sort((x, y) => y.answers - x.answers || (x.domain < y.domain ? -1 : 1)),
  }
}

/**
 * The ladder of an engine whose app shows its sources and nothing of its searches. Lowest first. Shorter than
 * ChatGPT's (lib/fan-out/ladder.js): there is no list of pages read and not cited, so "not retrieved" and
 * "retrieved, not cited" are one rung, "not cited".
 */
export const ENGINE_RUNGS = {
  memory: { label: 'Not named, no sources', short: 'No sources', rule: 'You are not named, and the answer shows no sources.' },
  not_cited: { label: 'Not cited', short: 'Not cited', rule: 'You are not named; none of your pages is among the sources.' },
  cited: { label: 'Cited, not named', short: 'Cited', rule: 'You are not named; a page of yours is among the sources.' },
  qualified: { label: 'Named, qualified', short: 'Qualified', rule: 'You are named with a caveat.' },
  listed: { label: 'Named, listed', short: 'Listed', rule: 'You are named as one option among others.' },
  recommended: { label: 'Recommended, not first', short: 'Recommended', rule: 'You are recommended, and another brand you track is named before you.' },
  top: { label: 'Recommended, first', short: 'First', rule: 'You are recommended and named before every other brand you track.' },
  unlabeled: { label: 'Named, not labeled yet', short: 'Not labeled', rule: 'You are named, and the answer has no label yet.' },
}
export const ENGINE_RUNG_KEYS = Object.keys(ENGINE_RUNGS)

/** The rung of one answer of the engine. '' when there is no own brand. */
export function engineRung(row, brands) {
  const own = list(brands).find((b) => b.is_own) || null
  if (!own) return ''
  // The app tags no brands: the order is of the brands tracked, by where their names stand in the answer.
  const order = orderOf({ answer: row?.answer }, brands)
  if (!order.some((o) => o.own)) {
    if (!list(row?.cited).length) return 'memory'
    return list(row.cited).some((c) => list(own.domains).some((x) => domainHit(c.domain, x))) ? 'cited' : 'not_cited'
  }
  const label = ownLabel(row, own)
  if (label === 'qualified') return 'qualified'
  if (label === 'listed') return 'listed'
  if (label === 'recommended') return order[0]?.own ? 'top' : 'recommended'
  return 'unlabeled'
}

/** The ladder of a set of answers: how many sit on each rung, overall and by persona, and how often the company is named first. */
export function engineLadder(answers, prompts, brands) {
  const personaOf = Object.fromEntries(list(prompts).map((p) => [p.id, p.persona || '']))
  const blank = () => ({ n: 0, first: 0, counts: Object.fromEntries(ENGINE_RUNG_KEYS.map((k) => [k, 0])) })
  const total = blank()
  const personas = {}
  for (const a of list(answers)) {
    const k = engineRung(a, brands)
    if (!k) continue
    const first = Boolean(orderOf({ answer: a.answer }, brands)[0]?.own)
    for (const g of [total, (personas[personaOf[a.prompt_id] || ''] ||= blank())]) {
      g.n += 1
      g.counts[k] += 1
      if (first) g.first += 1
    }
  }
  return { ...total, personas: Object.entries(personas).map(([persona, g]) => ({ persona, ...g })) }
}

/**
 * Each likely search against Google's results: where the company stands, the first three sites, and which of
 * the other sites the app cited (in two or more answers, whatever the page) it returns. Pure.
 * @param {Array<{ domain: string, answers: number, own: boolean }>} sites `countAnswers().sites`
 */
export function readSearches(queries, serpRowsByKey, sites, brands) {
  const own = list(brands).find((b) => b.is_own) || null
  const ownsDomain = (d) => Boolean(own) && list(own.domains).some((x) => domainHit(d, x))
  const citedSites = list(sites).filter((x) => x.answers >= 2 && !x.own).map((x) => x.domain)
  return list(queries).map((q) => {
    const s = serpRowsByKey[q.key]
    if (!s || s.status !== 'ok') return { query: q.query, prompts: q.prompts, checked: false }
    const rows = list(s.results)
    const ours = rows.find((r) => ownsDomain(r.domain)) || null
    const found = citedSites.filter((d) => rows.some((r) => domainHit(r.domain, d)))
    return { query: q.query, prompts: q.prompts, checked: true, results: rows.length, ours: ours ? ours.position : null, top3: rows.slice(0, 3).map((r) => r.domain || '?'), citedSites: found }
  })
}

/** What the page shows of the engine in a Run: its counts beside ChatGPT's by the same test, and the likely searches. */
export async function engineSummary(supabase, companyId, run) {
  const [plan, caps, gpt, brands, searches, serps] = await Promise.all([
    runPlan(supabase, run),
    all(supabase.from('fo_engine_runs').select('prompt_id, run_no, status, model, answer, cited, mention_labels').eq('scenario_run_id', run.id).eq('engine', ENGINE).eq('status', 'ok')),
    all(supabase.from('fo_runs').select('prompt_id, answer, cited').eq('scenario_run_id', run.id).eq('status', 'ok')),
    all(supabase.from('pt_brands').select('id, name, is_own, domains, name_patterns, exclude_patterns').eq('company_id', companyId)),
    light(supabase, 'fo_engine_searches', run, 'prompt_id, status, queries'),
    light(supabase, 'fo_engine_serps', run, 'query_key, status, results'),
  ])
  const engine = countAnswers(caps, plan.prompts, brands)
  // The engine's baseline: the earliest Run of the Scenario, from the Scenario's own baseline Run on, that has
  // answers of the engine. Runs are ordered by their number, not by when the engine was asked.
  const [runs, sit, withAnswers] = await Promise.all([
    all(supabase.from('fo_scenario_runs').select('id, seq, started_at').eq('situation_id', run.situation_id)),
    all(supabase.from('fo_situations').select('baseline_run_id').eq('id', run.situation_id)),
    all(supabase.from('fo_engine_runs').select('scenario_run_id').eq('situation_id', run.situation_id).eq('engine', ENGINE).eq('status', 'ok').eq('run_no', 1)),
  ])
  const has = new Set(withAnswers.map((r) => r.scenario_run_id))
  const seqOf = Object.fromEntries(runs.map((r) => [r.id, Number(r.seq) || 0]))
  const from = seqOf[sit[0]?.baseline_run_id] ?? -Infinity
  const first = runs.filter((r) => has.has(r.id) && (Number(r.seq) || 0) >= from).sort((x, y) => (Number(x.seq) || 0) - (Number(y.seq) || 0))[0] || null
  let baseline = null
  if (first && first.id !== run.id && seqOf[first.id] < (seqOf[run.id] ?? Infinity)) {
    const rows = await all(supabase.from('fo_engine_runs').select('prompt_id, answer, cited').eq('scenario_run_id', first.id).eq('engine', ENGINE).eq('status', 'ok'))
    const b = countAnswers(rows, plan.prompts, brands)
    baseline = { scenarioRunId: first.id, seq: seqOf[first.id], at: first.started_at || null, answers: b.answers, named: b.named, cited: b.cited }
  }
  const queries = likelySearches(searches)
  const rows = readSearches(queries.slice(0, SERP_MAX), Object.fromEntries(serps.map((s) => [s.query_key, s])), engine.sites, brands)
  const checked = rows.filter((r) => r.checked)
  return {
    engine: ENGINE,
    label: ENGINE_LABEL,
    models: [...new Set(caps.map((c) => c.model).filter(Boolean))],
    own: list(brands).find((b) => b.is_own)?.name || '',
    // null on the baseline Run itself (`isBaseline`), or before any answer.
    baseline,
    isBaseline: Boolean(first) && first.id === run.id,
    counts: { ...engine, pages: engine.pages.slice(0, 15), sites: engine.sites.slice(0, 15) },
    // How the company is named, answer by answer (labels come from `engine_label`; `unlabeled` asks for it).
    ladder: engineLadder(caps, plan.prompts, brands),
    rungs: ENGINE_RUNGS,
    chatgpt: (({ pages, sites, rivals, ...rest }) => ({ ...rest, rivals: rivals.slice(0, 3) }))(countAnswers(gpt, plan.prompts, brands)),
    searches: { distinct: queries.length, rows, checked: checked.length, returning: checked.filter((r) => r.citedSites.length > 0).length, oursTop10: checked.filter((r) => r.ours && r.ours <= 10).length, oursAbsent: checked.filter((r) => !r.ours).length },
  }
}
