// A second engine beside ChatGPT in a Run (2026-12-26: the Gemini app).
//
// The truth is the app's answer (DataForSEO's capture of the real Gemini app): who is named, what is cited.
// The app capture carries no searches, so a second layer explains it: the same prompt asked once of the Gemini
// API on the app's own model gives the searches that model writes ("likely searches": never shown as what the
// app ran), and each distinct search is checked on Google to see whether it returns the pages the app cited and
// where the company stands. Decided after two pilots (lib/fan-out/pilot.js; STATUS.md, "Gemini pilot").
//
// A third engine since 2026-12-28: Google AI Mode (DataForSEO's SERP API; the prompt is the search). Its capture
// has the answer and the pages it cites, and no searches: it is counted (named, cited), with no likely searches,
// no Google checks and no diagnosis. Each engine has its own rows and its own numbers: they are never blended here.
//
// Rows live apart from fo_runs (migration 114), so nothing that reads a Run's ChatGPT answers changes.
// The functions take what reaches the network as `deps`; the summary is pure.

import { domainHit, isNamed } from '../prompt-tests/derive.js'
import { PILOTS, captureAiMode, captureApi, captureApp, queryKey, serpRows } from './pilot.js'
import { share } from './score.js'
import { RUNG_MIN, orderOf, ownLabel } from './ladder.js'
import { asksChatgpt, drives } from './core.js'
import { urlKey } from './results.js'
import { googleSerp } from '../serp/googleSerp.js'

export const ENGINE = 'gemini'
export const ENGINE_LABEL = 'Gemini'
/**
 * The engines asked beside ChatGPT, in the order they are asked. `searches`: the engine has the layer of likely
 * searches and Google checks, and with it a diagnosis (Gemini only: built on the Gemini API).
 */
export const ENGINE_DEFS = {
  gemini: { label: ENGINE_LABEL, searches: true },
  ai_mode: { label: 'Google AI Mode', searches: false },
}
export const ENGINE_KEYS = Object.keys(ENGINE_DEFS)
/** A known engine, or Gemini. */
export const engineOf = (e) => (Object.hasOwn(ENGINE_DEFS, str(e)) ? str(e) : ENGINE)
/** The API layer: the app's own model, as it comes (it searched in 18 of 18 answers of pilot 2). */
const API = PILOTS['gemini-2']
/** The same model, told to search first: the second try for a prompt the API answered without searching. */
const API_TOLD = PILOTS['gemini-3']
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
  // A Run that did not ask ChatGPT has no such rows: its plan is the prompts it was started with, each as many
  // times as the Run asks a prompt.
  const rows = asksChatgpt(run)
    ? await all(supabase.from('fo_runs').select('prompt_id, run_no').eq('scenario_run_id', run.id))
    : list(run.prompt_ids).flatMap((id) => Array.from({ length: Math.max(1, Math.min(10, Number(run.runs_per_prompt) || 1)) }, (_, i) => ({ prompt_id: id, run_no: i + 1 })))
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

const light = (supabase, table, run, cols, engine = ENGINE) => all(supabase.from(table).select(cols).eq('scenario_run_id', run.id).eq('engine', engine))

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
export async function engineStatus(supabase, companyId, run, engine = ENGINE) {
  engine = engineOf(engine)
  const layered = ENGINE_DEFS[engine].searches
  const [plan, caps, searches, serps] = await Promise.all([
    runPlan(supabase, run),
    light(supabase, 'fo_engine_runs', run, 'prompt_id, run_no, status, error, cost', engine),
    layered ? light(supabase, 'fo_engine_searches', run, 'prompt_id, status, error, queries', engine) : [],
    layered ? light(supabase, 'fo_engine_serps', run, 'query_key, status, error, cost', engine) : [],
  ])
  const st = (rows, key) => { const m = new Map(); for (const r of rows) m.set(key(r), r.status); return m }
  const capSt = st(caps, (r) => `${r.prompt_id}|${r.run_no}`)
  const capLeft = plan.calls.filter((c) => capSt.get(`${c.promptId}|${c.runNo}`) !== 'ok')
  // The next stages wait for every answer to have been tried, and for at least one to have come: nothing is
  // searched or checked on Google with no answer to compare it with.
  const capReady = capLeft.length < plan.calls.length && capLeft.every((c) => capSt.has(`${c.promptId}|${c.runNo}`))
  // A mini run stops at the answers: the likely searches and their Google checks explain a diagnosis, and a
  // mini run has none. It stays a quick look, in minutes and cents. An engine without that layer stops there too.
  const stages = !run.mini && layered
  const seaSt = st(searches, (r) => r.prompt_id)
  const seaLeft = stages && capReady ? plan.prompts.filter((p) => seaSt.get(p.id) !== 'ok').map((p) => p.id) : []
  const seaReady = stages && capReady && seaLeft.every((id) => seaSt.has(id))
  const queries = seaReady ? likelySearches(searches).slice(0, SERP_MAX) : []
  const serpSt = st(serps, (r) => r.query_key)
  const serpLeft = queries.filter((q) => serpSt.get(q.key) !== 'ok').map((q) => q.query)
  const failed = (rows) => rows.filter((r) => r.status === 'failed')
  return {
    engine,
    label: ENGINE_DEFS[engine].label,
    started: caps.length > 0,
    mini: Boolean(run.mini),
    // Every answer tried and one at least in: how each brand is named can be labeled.
    labelReady: capReady,
    captures: { planned: plan.calls.length, done: plan.calls.length - capLeft.length, failed: failed(caps).length, left: capLeft, error: failed(caps)[0]?.error || '' },
    searches: { ready: stages && capReady, planned: stages ? plan.prompts.length : 0, done: capReady ? plan.prompts.length - seaLeft.length : 0, failed: failed(searches).length, left: seaLeft, error: failed(searches)[0]?.error || '' },
    serps: { ready: seaReady, planned: queries.length, done: queries.length - serpLeft.length, failed: failed(serps).length, left: serpLeft, error: failed(serps)[0]?.error || '' },
    cost: round([...caps, ...serps].reduce((s, r) => s + (Number(r.cost) || 0), 0)),
    estCost: round(plan.calls.length * APP_UNIT_COST + (stages ? Math.min(SERP_MAX, plan.prompts.length * 2) * SERP_UNIT_COST : 0)),
    done: capReady && (!stages || (seaReady && serpLeft.every((q) => serpSt.has(queryKey(q))))) && capLeft.length < plan.calls.length,
  }
}

/**
 * One step: the answers asked (up to four), or the likely searches of prompts (up to six), or Google checks
 * (up to six). Only what the status lists as left is done, each once a step; nothing already made is paid again.
 * @param {{ captures?: Array<{ promptId: string, runNo: number }>, searches?: string[], serps?: string[] }} work
 * @param {{ dfsCall: Function, fetch: Function, geminiKey: string, settings: object }} deps
 */
export async function engineStep(supabase, companyId, run, work, deps, engine = ENGINE) {
  engine = engineOf(engine)
  const [status, plan] = await Promise.all([engineStatus(supabase, companyId, run, engine), runPlan(supabase, run)])
  const base = { scenario_run_id: run.id, company_id: companyId, engine }
  // A try that failed may have been charged: its cost stays in the row when the next try is saved over it.
  const [capRows, serpRowsNow] = await Promise.all([light(supabase, 'fo_engine_runs', run, 'prompt_id, run_no, cost', engine), light(supabase, 'fo_engine_serps', run, 'query_key, cost', engine)])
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
      const got = engine === 'ai_mode' ? await captureAiMode(plan.byId[c.promptId].prompt, deps.settings, deps) : await captureApp(plan.byId[c.promptId].prompt, deps.settings, deps)
      const row = { ...base, situation_id: run.situation_id, prompt_id: c.promptId, run_no: c.runNo, cost: round((Number(got.cost) || 0) + (paidCap[`${c.promptId}|${c.runNo}`] || 0)), seconds: Math.round((Date.now() - started) / 100) / 10, ran_at: now(), raw: got.raw || null }
      await save('fo_engine_runs', got.ok ? { ...row, status: 'ok', error: null, model: got.row.model, answer: got.row.answer, cited: got.row.cited } : { ...row, status: 'failed', error: str(got.error).slice(0, 500), model: null, answer: null, cited: [] }, 'scenario_run_id,engine,prompt_id,run_no')
    }),
    ...seas.map(async (id) => {
      let got = await captureApi(plan.byId[id].prompt, API, deps)
      // Left to itself the API answers some prompts from memory (every "how do I start" prompt of Rupert F004,
      // 2026-12-30) where the app shows sources for the same prompt, so it did search. A prompt with no search
      // is asked once more, told to search: a search made on request is still a likely search, and without one
      // the prompt has nothing to check on Google and no diagnosis.
      if (got.ok && !list(got.row?.queries).length) {
        const told = await captureApi(plan.byId[id].prompt, API_TOLD, deps)
        if (told.ok && list(told.row?.queries).length) got = told
      }
      const row = { ...base, prompt_id: id, ran_at: now(), raw: got.raw || null }
      await save('fo_engine_searches', got.ok ? { ...row, status: 'ok', error: null, model: got.row.model, queries: got.row.queries, cited: got.row.cited } : { ...row, status: 'failed', error: str(got.error).slice(0, 500), model: null, queries: [], cited: [] }, 'scenario_run_id,engine,prompt_id')
    }),
    ...serps.map(async (q) => {
      let row
      try {
        const res = await googleSerp(deps.dfsCall, SERP_PATH, { keyword: q.query.slice(0, 700), location_code: 2840, language_code: 'en', depth: 20 })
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
  return { did: { captures: caps.length, searches: seas.length, serps: serps.length }, status: await engineStatus(supabase, companyId, run, engine) }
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
 * The company's pages cited in answers where it is recommended (label "recommended": recommended, first or not),
 * `urlKey` of the page -> answers. The same test as `winningPages` of the ChatGPT diagnosis, on any engine's answers.
 */
export function winsOf(answers, brands) {
  const own = list(brands).find((b) => b.is_own) || null
  const out = {}
  if (!own) return out
  for (const a of list(answers)) {
    if (str(a.mention_labels?.[own.id]?.label).toLowerCase() !== 'recommended') continue
    // Keyed as the ChatGPT diagnosis keys a page (`urlKey`: no www, no trailing slash, no query), so the same page
    // matches whatever form each engine cited it in.
    for (const u of new Set(list(a.cited).filter((c) => list(own.domains).some((x) => domainHit(c.domain, x))).map((c) => urlKey(c.url)).filter(Boolean))) out[u] = (out[u] || 0) + 1
  }
  return out
}

/** What each persona needs to be told to pick a company: the difference to state on the core page. */
const PRIORITY = {
  cost: 'price: what it costs and what that includes',
  speed: 'time: how fast the buyer gets started and gets a result',
  quality: 'proof: results, track record, named cases',
  new: 'plain words: what it does for someone facing this for the first time, and what happens first',
  knows: 'how it differs from the other kinds of option this buyer already knows',
  veteran: 'specifics: the criteria an experienced buyer checks, with numbers',
}

/**
 * The diagnosis of the engine's answers, persona by persona, by fixed rules (no AI), from what was collected:
 * the rung of each answer, the pages the app cited, the labels and their quoted phrases, and the likely searches
 * with Google's results. A rung is diagnosed where it holds a third of the persona's answers (RUNG_MIN, as for
 * ChatGPT); below that it is shown with no recommendation.
 *
 *  memory      -> answered without sources: said, no recommendation.
 *  not_cited   -> are we on Google for the persona's likely searches? Absent: a new page on that wording.
 *                 On the first page and still not cited: the page loses to the ones cited (add what they have).
 *  cited       -> our page was read and another company named: add a block that presents us as an option.
 *  listed      -> named with no reason to pick us: one stated difference on the core page.
 *  qualified   -> the caveats, for the CEO to read.
 *  recommended -> who is named before us: the CEO decides.
 *  top         -> working: the pages behind it are add-only.
 *
 * @param {{ answers: object[], prompts: object[], brands: object[], searches: object[], serps: object[], otherWins?: Record<string, number> }} d
 *   `otherWins`: the company's pages cited where the other engine (ChatGPT) recommends it, page -> answers. A
 *   recommendation that touches such a page carries a guardrail: the two engines never undo each other's wins.
 * @returns {Array<{ persona: string, n: number, rungs: object[] }>} rungs: active first, then by ladder order
 */
export function engineDiagnosis({ answers, prompts, brands, searches, serps, otherWins = {} }) {
  const own = list(brands).find((b) => b.is_own) || null
  if (!own) return []
  const rivals = list(brands).filter((b) => !b.is_own)
  const ownsDomain = (d) => list(own.domains).some((x) => domainHit(d, x))
  const personaOf = Object.fromEntries(list(prompts).map((p) => [p.id, p.persona || '']))
  const queriesOf = Object.fromEntries(list(searches).filter((r) => r.status === 'ok').map((r) => [r.prompt_id, [...new Set(list(r.queries).map((q) => str(q).trim()).filter(Boolean))]]))
  const serpOf = Object.fromEntries(list(serps).map((r) => [r.query_key, r]))
  const topN = (m, n = 3) => Object.entries(m).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, n).map(([name, count]) => ({ name, n: count }))
  const count = (items) => { const m = {}; for (const x of items) m[x] = (m[x] || 0) + 1; return m }
  const names = (rows) => rows.map((r) => r.name).join(', ')
  const ans = (k) => `${k} answer${k === 1 ? '' : 's'}`

  const groups = {}
  for (const a of list(answers)) (groups[personaOf[a.prompt_id] || ''] ||= []).push({ ...a, rung: engineRung(a, brands) })

  return Object.entries(groups).map(([persona, rows]) => {
    const n = rows.length
    const min = RUNG_MIN(n)
    const rungs = ENGINE_RUNG_KEYS.filter((k) => k !== 'unlabeled').map((rung) => {
      const on = rows.filter((r) => r.rung === rung)
      const base = { rung, label: ENGINE_RUNGS[rung].label, count: on.length, active: on.length > 0 && on.length >= min }
      if (!base.active) return base
      // What the answers on this rung share.
      const namedRivals = topN(count(on.flatMap((r) => rivals.filter((b) => isNamed(r.answer || '', b)).map((b) => b.name))))
      const otherPages = topN(count(on.flatMap((r) => [...new Set(list(r.cited).filter((c) => !ownsDomain(c.domain)).map((c) => pageOf(c.url)).filter(Boolean))])))
      const ownPages = topN(count(on.flatMap((r) => [...new Set(list(r.cited).filter((c) => ownsDomain(c.domain)).map((c) => pageOf(c.url)).filter(Boolean))])))
      const quotes = [...new Set(on.map((r) => str(r.mention_labels?.[own.id]?.quote).trim()).filter(Boolean))].slice(0, 3)

      if (rung === 'memory') return { ...base, cause: 'no_sources', why: `Gemini answered from memory in ${ans(on.length)}: it showed no sources and did not name ${own.name}.`, evidence: { namedInstead: namedRivals }, action: null }
      if (rung === 'not_cited') {
        // The likely searches of the prompts behind these answers (a prompt has one set, whatever its five answers did).
        const seen = new Set()
        const qs = on.flatMap((r) => queriesOf[r.prompt_id] || []).filter((q) => { const k = queryKey(q); if (seen.has(k)) return false; seen.add(k); return true }).map((q) => {
          const sr = serpOf[queryKey(q)]
          if (!sr || sr.status !== 'ok') return { query: q, checked: false }
          const ours = list(sr.results).find((x) => ownsDomain(x.domain))
          return { query: q, checked: true, ours: ours ? ours.position : null, depth: list(sr.results).length, top3: list(sr.results).slice(0, 3).map((x) => x.domain || '?') }
        })
        const checked = qs.filter((q) => q.checked)
        const top10 = checked.filter((q) => q.ours && q.ours <= 10)
        const low = checked.filter((q) => q.ours && q.ours > 10)
        const absent = checked.filter((q) => !q.ours)
        // Google sometimes returns one page of ten: "not in the first 20" is said only where twenty were read.
        const reach = absent.every((q) => q.depth >= 15) ? 'the first 20 results' : 'the results Google returned (10 to 20 a search)'
        const evidence = { searches: [...absent, ...low, ...top10, ...qs.filter((q) => !q.checked)].slice(0, 20), checked: checked.length, unchecked: qs.length - checked.length, top10: top10.length, low: low.length, absent: absent.length, citedInstead: otherPages, namedInstead: namedRivals }
        const of = `of the ${checked.length} likely searches checked for the prompts behind these answers`
        if (checked.length < 2) return { ...base, cause: 'unknown', why: `${checked.length ? 'Only one' : 'None'} of the likely searches of these prompts was checked on Google, so whether this is a ranking or a content matter cannot be told.`, evidence, action: null }
        const compare = 'compare your page with the pages Gemini cited and add what they have and yours lacks (add only: never rewrite a page that ranks)'
        const fresh = 'a new page written for the wording of those likely searches, in the format of the pages Gemini cites'
        const wording = absent.slice(0, 5).map((q) => q.query)
        if (top10.length * 2 > checked.length) return { ...base, cause: 'passed_over', why: `${own.name} is on Google's first page for ${top10.length} ${of}, and Gemini cited other pages.`, evidence, action: { kind: 'modify', text: `${compare[0].toUpperCase()}${compare.slice(1)}.` } }
        if (absent.length * 2 > checked.length) return { ...base, cause: 'not_on_google', why: `${own.name} is not in ${reach} for ${absent.length} ${of}.`, evidence, action: { kind: 'new_page', text: `${fresh[0].toUpperCase()}${fresh.slice(1)}.`, searches: wording } }
        // No one cause holds most of the searches: each part is said with its own count, and only where it is not zero.
        const facts = [top10.length && `on Google's first page for ${top10.length}`, low.length && `in places 11 to 20 for ${low.length}`, absent.length && `not in ${reach} for ${absent.length}`].filter(Boolean)
        const parts = [absent.length && `Where you are absent: ${fresh}.`, top10.length && `Where you are on the first page and still not cited: ${compare}.`, low.length && `Where you are in places 11 to 20: a ranking matter, for the SEO agency, with these searches as the brief.`].filter(Boolean)
        return { ...base, cause: 'mixed', why: `${own.name} is ${facts.join(', ')} ${of}.`, evidence, action: { kind: 'mixed', text: parts.join(' '), searches: wording } }
      }
      if (rung === 'cited') {
        const page = ownPages[0]?.name || ''
        return { ...base, cause: 'read_not_named', why: `Gemini used a page of yours as a source in ${ans(on.length)} and ${namedRivals.length ? `named ${names(namedRivals)} without naming ${own.name}` : `did not name ${own.name}`}.`, evidence: { ownPages, namedInstead: namedRivals }, action: { kind: 'modify', page, text: `Add a short block to the cited page that presents ${own.name} as one of the options, in the page's own format: what it offers and to whom. Add only.` } }
      }
      if (rung === 'listed') {
        const recommended = topN(count(on.flatMap((r) => rivals.filter((b) => str(r.mention_labels?.[b.id]?.label).toLowerCase() === 'recommended').map((b) => b.name))))
        const what = PRIORITY[persona] || 'what makes it the right choice for this buyer'
        return { ...base, cause: 'no_reason', why: `Gemini names ${own.name} as one option among others in ${ans(on.length)}, without favouring it${recommended.length ? `; it recommends ${names(recommended)} in some of them` : ''}.`, evidence: { quotes, recommendedInstead: recommended, ownPages }, action: { kind: 'modify_core', text: `State one clear difference for this buyer on the core page (${what}). Add only.` } }
      }
      if (rung === 'qualified') return { ...base, cause: 'caveat', why: `Gemini names ${own.name} with a caveat in ${ans(on.length)}.`, evidence: { quotes, ownPages }, action: { kind: 'decision', text: 'Read the caveats. If one is wrong, state the fact on the page; if it is true, it is a decision about the offer.' } }
      if (rung === 'recommended') {
        const first = topN(count(on.map((r) => orderOf({ answer: r.answer }, brands)[0]?.name).filter(Boolean)))
        return { ...base, cause: 'not_first', why: `${own.name} is recommended in ${ans(on.length)}, with ${names(first) || 'another brand'} named first.`, evidence: { namedFirst: first, quotes }, action: { kind: 'decision', text: 'Recommended already. Whether to go after first place is your call.' } }
      }
      // top
      return { ...base, cause: 'working', why: `${own.name} is recommended and named first in ${ans(on.length)}.`, evidence: { ownPages, quotes }, action: { kind: 'protect', text: ownPages.length ? 'Working. Keep the pages behind it as they are: add only, never rewrite.' : 'Working. None of your pages was among the sources, so there is no page to protect here.', pages: ownPages.map((p) => p.name) } }
    })
    // `unlabeled`: answers that name the company and have no label yet. They are on no rung above: the named
    // rungs are short by that many until the labels are in.
    // The guardrail: a page of the company this result's answers cite, or its recommendation names, that wins in
    // the other engine. It may be added to, never rewritten, whatever this engine's result asks for.
    for (const r of rungs) {
      if (!r.active) continue
      // Every page of the company the answers of this result cite (not only the three shown), and the pages its
      // recommendation names.
      const cited = rows.filter((x) => x.rung === r.rung).flatMap((x) => list(x.cited).filter((c) => ownsDomain(c.domain)).map((c) => pageOf(c.url)))
      const touched = [...new Set([r.action?.page, ...cited, ...list(r.action?.pages)].filter(Boolean))]
      const guards = touched.filter((u) => otherWins[urlKey(u)] > 0).map((u) => ({ page: u, answers: otherWins[urlKey(u)] }))
      if (guards.length) r.guards = guards
    }
    return { persona, n, unlabeled: rows.filter((r) => r.rung === 'unlabeled').length, rungs: [...rungs.filter((r) => r.active), ...rungs.filter((r) => !r.active && r.count > 0)] }
  })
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
export async function engineSummary(supabase, companyId, run, engine = ENGINE) {
  engine = engineOf(engine)
  const layered = ENGINE_DEFS[engine].searches
  const [plan, caps, gpt, brands, searches, serps] = await Promise.all([
    runPlan(supabase, run),
    all(supabase.from('fo_engine_runs').select('prompt_id, run_no, status, model, answer, cited, mention_labels').eq('scenario_run_id', run.id).eq('engine', engine).eq('status', 'ok')),
    all(supabase.from('fo_runs').select('prompt_id, answer, cited, mention_labels').eq('scenario_run_id', run.id).eq('status', 'ok')),
    all(supabase.from('pt_brands').select('id, name, is_own, domains, name_patterns, exclude_patterns').eq('company_id', companyId)),
    layered ? light(supabase, 'fo_engine_searches', run, 'prompt_id, status, queries', engine) : [],
    layered ? light(supabase, 'fo_engine_serps', run, 'query_key, status, results', engine) : [],
  ])
  const counted = countAnswers(caps, plan.prompts, brands)
  // The guardrail reaches as far as the one on ChatGPT's actions: the latest finished Run of every other Scenario of
  // the company (20 at most), where ChatGPT recommends it.
  const others = await all(supabase.from('fo_scenario_runs').select('id, situation_id, seq, mini, engines').eq('company_id', companyId).in('status', ['done', 'stopped']).order('seq', { ascending: false }).limit(500))
  const latestOf = new Map()
  // Full Runs that asked ChatGPT only, as on ChatGPT's side.
  for (const r of others) if (drives(r) && r.situation_id !== run.situation_id && !latestOf.has(r.situation_id)) latestOf.set(r.situation_id, r.id)
  const elsewhere = (await Promise.all([...latestOf.values()].slice(0, 20).map((id) => all(supabase.from('fo_runs').select('cited, mention_labels').eq('scenario_run_id', id).eq('status', 'ok').limit(200))))).flat()
  // The engine's baseline: the earliest Run of the Scenario, from the Scenario's own baseline Run on, that has
  // answers of the engine. Runs are ordered by their number, not by when the engine was asked.
  const [runs, sit, withAnswers] = await Promise.all([
    all(supabase.from('fo_scenario_runs').select('id, seq, started_at, mini').eq('situation_id', run.situation_id)),
    all(supabase.from('fo_situations').select('baseline_run_id').eq('id', run.situation_id)),
    all(supabase.from('fo_engine_runs').select('scenario_run_id').eq('situation_id', run.situation_id).eq('engine', engine).eq('status', 'ok').eq('run_no', 1)),
  ])
  const has = new Set(withAnswers.map((r) => r.scenario_run_id))
  const seqOf = Object.fromEntries(runs.map((r) => [r.id, Number(r.seq) || 0]))
  const from = seqOf[sit[0]?.baseline_run_id] ?? -Infinity
  // A mini run is never a baseline, for this engine either.
  const first = runs.filter((r) => !r.mini && has.has(r.id) && (Number(r.seq) || 0) >= from).sort((x, y) => (Number(x.seq) || 0) - (Number(y.seq) || 0))[0] || null
  let baseline = null
  if (first && first.id !== run.id && seqOf[first.id] < (seqOf[run.id] ?? Infinity)) {
    const rows = await all(supabase.from('fo_engine_runs').select('prompt_id, answer, cited').eq('scenario_run_id', first.id).eq('engine', engine).eq('status', 'ok'))
    const b = countAnswers(rows, plan.prompts, brands)
    baseline = { scenarioRunId: first.id, seq: seqOf[first.id], at: first.started_at || null, answers: b.answers, named: b.named, cited: b.cited }
  }
  const queries = likelySearches(searches)
  const rows = readSearches(queries.slice(0, SERP_MAX), Object.fromEntries(serps.map((s) => [s.query_key, s])), counted.sites, brands)
  const checked = rows.filter((r) => r.checked)
  return {
    engine,
    label: ENGINE_DEFS[engine].label,
    // False for an engine with no likely searches: its card shows the counts and no diagnosis.
    layered,
    models: [...new Set(caps.map((c) => c.model).filter(Boolean))],
    own: list(brands).find((b) => b.is_own)?.name || '',
    // null on the baseline Run itself (`isBaseline`), or before any answer.
    baseline,
    isBaseline: Boolean(first) && first.id === run.id,
    counts: { ...counted, pages: counted.pages.slice(0, 15), sites: counted.sites.slice(0, 15) },
    // Every page of the company among the sources, whatever its place in the list above.
    ownPages: counted.pages.filter((p) => p.own).slice(0, 30),
    // How the company is named, answer by answer (labels come from `engine_label`; `unlabeled` asks for it).
    ladder: engineLadder(caps, plan.prompts, brands),
    // What to fix, persona by persona (rules, no AI). The searches and Google's results are read whole here.
    // A mini run (one answer a prompt, three a persona) is not diagnosed: every result would count as one to act on.
    mini: Boolean(run.mini),
    diagnosis: run.mini || !layered ? [] : engineDiagnosis({ answers: caps, prompts: plan.prompts, brands, searches, serps, otherWins: winsOf([...gpt, ...elsewhere], brands) }),
    rungs: ENGINE_RUNGS,
    chatgpt: (({ pages, sites, rivals, ...rest }) => ({ ...rest, rivals: rivals.slice(0, 3) }))(countAnswers(gpt, plan.prompts, brands)),
    searches: { distinct: queries.length, rows, checked: checked.length, returning: checked.filter((r) => r.citedSites.length > 0).length, oursTop10: checked.filter((r) => r.ours && r.ours <= 10).length, oursAbsent: checked.filter((r) => !r.ours).length },
  }
}

/**
 * % Named by engine for Runs of one Scenario: for each Run, each engine beside ChatGPT that has answers, as a
 * share (`share` of score.js: x, n, pct, margin) by the same "is it named" test as everywhere. Read a Run at a
 * time (a request never relies on more than 1,000 rows). One number an engine: nothing is blended here.
 * @param {string[]} runIds Runs of the Scenario (the ones the chart shows; 12 at most are read)
 * @returns {Promise<Record<string, Record<string, { x: number, n: number, pct: number, margin: number }>>>}
 */
export async function engineTrend(supabase, companyId, situationId, runIds) {
  const ids = [...new Set(list(runIds).map(str).filter(Boolean))].slice(0, 12)
  if (!ids.length) return {}
  const [mine, brands] = await Promise.all([
    all(supabase.from('fo_scenario_runs').select('id').eq('company_id', companyId).eq('situation_id', situationId).in('id', ids)),
    all(supabase.from('pt_brands').select('id, name, is_own, domains, name_patterns, exclude_patterns').eq('company_id', companyId)),
  ])
  const own = brands.find((b) => b.is_own) || null
  const out = {}
  await Promise.all(mine.map(async (r) => {
    const rows = await all(supabase.from('fo_engine_runs').select('engine, answer').eq('scenario_run_id', r.id).eq('status', 'ok').limit(1000))
    out[r.id] = engineShares(rows, own)
  }))
  return out
}

/** The share of answers naming the company, by engine. Pure. Engines with no answer are left out. */
export function engineShares(rows, own) {
  const by = {}
  for (const r of list(rows)) {
    if (!Object.hasOwn(ENGINE_DEFS, str(r.engine))) continue
    const g = (by[r.engine] ||= { x: 0, n: 0 })
    g.n += 1
    if (own && isNamed(r.answer || '', own)) g.x += 1
  }
  return Object.fromEntries(Object.entries(by).map(([e, g]) => [e, share(g.x, g.n)]))
}
