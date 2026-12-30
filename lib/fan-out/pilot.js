// Pilot (2026-12-25): the prompts of one Scenario asked once each of Gemini, two ways: the real app
// (DataForSEO's LLM Scraper, what a user gets) and the API with Google Search on (its searches and thought
// summaries). The question of the pilot: do the two name and cite alike, so that the API's searches can
// explain the app's answers? Rows go to `fo_pilot_captures`, apart from Runs: nothing here is scored.
//
// The parsers are pure. `pilotStatus` and `pilotStep` take what reaches the network as `deps`.

import { cleanUrl, normalizeDomain, parseScraperResult, stripImages } from '../prompt-tests/derive.js'
import { isGoto, organicSite } from '../serp/organicSite.js'
import { googleSerp } from '../serp/googleSerp.js'

export const PILOT_ENGINES = ['gemini_app', 'gemini_api', 'ai_mode']
export const PILOT_LABELS = { gemini_app: 'Gemini app', gemini_api: 'Gemini API', ai_mode: 'Google AI Mode' }
/** The engines paid per capture through DataForSEO (the Gemini API is not). */
export const PAID_ENGINES = ['gemini_app', 'ai_mode']
const FLASH_LITE = ['gemini-3.5-flash-lite']
/**
 * The pilots. `models`: the API models asked, the first this key has. `search`: the API is told to search
 * before it answers (the app cited sources in every answer of pilot 1; the API searched in half).
 *  gemini-1 (2026-12-25): the app, and the API on Flash, as it comes.
 *  gemini-2 (2026-12-26): the API on the app's own model (the app capture reports "3.5 Flash-Lite"), as it comes.
 *  gemini-3 (2026-12-26): the same model, told to search.
 *  aimode-1 (2026-12-28): Google AI Mode (DataForSEO's SERP API), the prompt as the search, as a user would type it.
 */
export const PILOTS = {
  'gemini-1': { engines: ['gemini_app', 'gemini_api'], models: ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-2.5-flash'], search: false },
  'gemini-2': { engines: ['gemini_api'], models: FLASH_LITE, search: false },
  'gemini-3': { engines: ['gemini_api'], models: FLASH_LITE, search: true },
  'aimode-1': { engines: ['ai_mode'], models: [], search: false },
}
/** What the page runs at once. `serp`: every search the API ran in the Scenario is then checked on Google. */
export const PILOT_SETS = { gemini: { pilots: ['gemini-1'], serp: false }, gemini2: { pilots: ['gemini-2', 'gemini-3'], serp: true }, aimode: { pilots: ['aimode-1'], serp: false } }
export const PILOT_API_MODELS = PILOTS['gemini-1'].models
export const PILOT_API_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'
export const SEARCH_INSTRUCTION = 'Always search Google before you answer.'
/** Captures of one step: each can take up to two minutes. Google checks of one step. Searches checked at most. */
export const PILOT_STEP = 4
export const SERP_STEP = 6
export const SERP_MAX = 80
const APP_UNIT_COST = 0.004
export const SERP_UNIT_COST = 0.002
const SERP_PATH = '/v3/serp/google/organic/live/regular'
export const AI_MODE_PATH = '/v3/serp/google/ai_mode/live/advanced'
/** DataForSEO's limit on a search. */
export const KEYWORD_MAX = 700

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v))

/** The text of a block that is a string, { text }, or a list of such blocks. */
function textOf(v) {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(textOf).filter(Boolean).join('\n')
  if (v && typeof v === 'object') return textOf(v.text ?? v.content ?? '')
  return ''
}

/**
 * One reply of the Gemini Interactions API with the google_search tool: `steps` of type thought
 * (a summary), google_search_call (`arguments.queries`), google_search_result, model_output (text blocks
 * with `url_citation` annotations). Read loosely: the raw reply is stored whole beside it.
 */
export function parseGeminiApi(data) {
  const steps = list(data?.steps).length ? list(data.steps) : list(data?.outputs)
  const queries = []
  const thoughts = []
  const texts = []
  const cited = []
  const seen = new Set()
  for (const step of steps) {
    const type = str(step?.type)
    if (type === 'thought') {
      const t = textOf(step.summary).trim()
      if (t) thoughts.push(t)
    } else if (type === 'google_search_call') {
      for (const q of list(step?.arguments?.queries ?? step?.queries)) if (str(q).trim()) queries.push(str(q).trim())
    } else if (type === 'model_output' || type === 'text') {
      const blocks = type === 'text' ? [step] : list(step?.content)
      for (const b of blocks) {
        if (b?.type && b.type !== 'text') continue
        const text = str(b?.text)
        if (text) texts.push(text)
        for (const a of list(b?.annotations)) {
          if (a?.type && a.type !== 'url_citation') continue
          const url = cleanUrl(a?.url)
          if (!url) continue
          // The quoted span, so a citation can be tied to the sentence it supports.
          const start = Number(a?.start_index)
          const end = Number(a?.end_index)
          const span = Number.isFinite(start) && Number.isFinite(end) && end > start ? text.slice(start, end).trim().slice(0, 300) : ''
          const key = `${url}|${span}`
          if (seen.has(key)) continue
          seen.add(key)
          cited.push({ domain: normalizeDomain(url), url, title: str(a?.title).slice(0, 300), span })
        }
      }
    }
  }
  return {
    model: str(data?.model) || null,
    answer: stripImages(texts.join('\n\n')).trim(),
    queries,
    cited,
    thoughts,
    usage: data?.usage && typeof data.usage === 'object' ? data.usage : null,
  }
}

/**
 * One reply of Google AI Mode (DataForSEO's SERP API, `result[0]`): the answer as Markdown and the pages it
 * cites, each once, in order. Since 2026-12-24 DataForSEO follows Google's redirect links to the page; a
 * reference still behind the redirect keeps its site (from `source` or the breadcrumb) and is `approx`:
 * `unresolved` counts them. No searches come back: the capture documents none.
 */
export function parseAiMode(result) {
  const blocks = list(result?.items).filter((i) => i && (i.type === 'ai_overview' || Array.isArray(i.references)))
  const texts = []
  const cited = []
  const seen = new Set()
  let references = 0
  let unresolved = 0
  const ref = (r) => {
    if (!r || typeof r !== 'object') return
    const site = organicSite(r)
    const url = site.url ? cleanUrl(site.url) || site.url : ''
    const domain = site.domain || normalizeDomain(url)
    references += 1
    if (isGoto(r.url)) unresolved += 1
    if (!url && !domain) return
    const key = url || `site:${domain}`
    if (seen.has(key)) return
    seen.add(key)
    cited.push({ domain, url, title: str(r.title).slice(0, 300), snippet: str(r.text).replace(/\s+/g, ' ').trim().slice(0, 300), ...(url ? {} : { approx: true }) })
  }
  const parts = (el) => [el, ...list(el?.components)]
  for (const b of blocks) {
    const own = str(b.markdown).trim()
    if (own) texts.push(own)
    else for (const el of list(b.items)) for (const p of parts(el)) { const t = str(p?.markdown || p?.text).trim(); if (t) texts.push(t) }
    for (const r of list(b.references)) ref(r)
    for (const el of list(b.items)) for (const p of parts(el)) for (const r of list(p?.references)) ref(r)
  }
  return { answer: stripImages(texts.join('\n\n')).trim(), cited, references, unresolved }
}

/** The captures of a set still to make: every prompt on every engine of every pilot without an `ok` row. */
export function pilotPlan(prompts, rows, set = 'gemini') {
  const done = new Set(list(rows).filter((r) => r.status === 'ok').map((r) => `${r.pilot}|${r.prompt_id}|${r.engine}`))
  const out = []
  for (const pilot of PILOT_SETS[set].pilots) for (const p of list(prompts)) for (const engine of PILOTS[pilot].engines) if (!done.has(`${pilot}|${p.id}|${engine}`)) out.push({ pilot, promptId: p.id, engine })
  return out
}

/** The key of a search: its words in lower case, one space between. */
export const queryKey = (q) => str(q).toLowerCase().replace(/\s+/g, ' ').trim()

/** The distinct searches of the API captures (every pilot of the Scenario), most asked first, at most SERP_MAX. */
export function serpQueries(rows) {
  const by = new Map()
  for (const r of list(rows)) {
    if (r.engine !== 'gemini_api' || r.status !== 'ok') continue
    for (const q of list(r.queries)) {
      const key = queryKey(q)
      if (!key) continue
      const row = by.get(key) || { key, query: str(q).trim(), n: 0 }
      row.n += 1
      by.set(key, row)
    }
  }
  return [...by.values()].sort((a, b) => b.n - a.n || (a.key < b.key ? -1 : 1)).slice(0, SERP_MAX)
}

/** The organic results of a Google check, in order. */
export function serpRows(result) {
  return list(result?.items).filter((x) => x && (x.type === 'organic' || x.type == null) && str(x.url)).map((x, i) => ({
    position: Number(x.rank_group) || Number(x.rank_absolute) || i + 1,
    url: organicSite(x).url ? cleanUrl(x.url) || str(x.url) : '',
    domain: organicSite(x).domain,
    title: str(x.title).slice(0, 160),
  }))
}

const round = (n) => Math.round(Number(n || 0) * 10000) / 10000
const setOf = (set) => (Object.hasOwn(PILOT_SETS, set) ? set : 'gemini')

async function activePrompts(supabase, situationId) {
  const { data, error } = await supabase.from('fo_prompts').select('id, prompt, persona, style, sort').eq('situation_id', situationId).is('archived_at', null)
  if (error) throw error
  return list(data).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
}

/** Every pilot capture of a Scenario, without its answer or raw reply. */
async function pilotRows(supabase, situationId) {
  const { data, error } = await supabase.from('fo_pilot_captures').select('pilot, prompt_id, engine, status, error, cost, seconds, model, queries').eq('situation_id', situationId)
  if (error) throw error
  return list(data)
}

async function serpDone(supabase, situationId, set) {
  const { data, error } = await supabase.from('fo_pilot_serps').select('query_key, status, cost').eq('pilot', set).eq('situation_id', situationId)
  if (error) throw error
  return list(data)
}

/** Where a set stands: its prompts, the captures made and left, and (pilot 2) the Google checks made and left. */
export async function pilotStatus(supabase, companyId, situation, set = 'gemini') {
  set = setOf(set)
  const [prompts, all] = await Promise.all([activePrompts(supabase, situation.id), pilotRows(supabase, situation.id)])
  const active = new Set(prompts.map((p) => p.id))
  const mine = new Set(PILOT_SETS[set].pilots)
  const rows = all.filter((r) => active.has(r.prompt_id) && mine.has(r.pilot))
  const left = pilotPlan(prompts, rows, set)
  const planned = PILOT_SETS[set].pilots.reduce((n, p) => n + prompts.length * PILOTS[p].engines.length, 0)
  const out = {
    set,
    prompts: prompts.length,
    planned,
    done: rows.filter((r) => r.status === 'ok').length,
    failed: rows.filter((r) => r.status === 'failed').map((r) => ({ pilot: r.pilot, promptId: r.prompt_id, engine: r.engine, error: r.error })),
    left,
    cost: round(rows.reduce((s, r) => s + (Number(r.cost) || 0), 0)),
    estCost: round(PILOT_SETS[set].pilots.reduce((n, p) => n + PILOTS[p].engines.filter((e) => PAID_ENGINES.includes(e)).length * prompts.length * APP_UNIT_COST, 0)),
    serp: null,
  }
  if (PILOT_SETS[set].serp) {
    const checks = await serpDone(supabase, situation.id, set)
    const ok = new Set(checks.filter((c) => c.status === 'ok').map((c) => c.query_key))
    // The searches are known only once the captures are made: nothing is checked before. A capture that was
    // tried and failed does not hold the checks back.
    const tried = new Set(rows.filter((r) => r.status === 'failed').map((r) => `${r.pilot}|${r.prompt_id}|${r.engine}`))
    const ready = left.every((c) => tried.has(`${c.pilot}|${c.promptId}|${c.engine}`))
    const queries = ready ? serpQueries(all.filter((r) => active.has(r.prompt_id))) : []
    out.serp = { ready, planned: queries.length, done: queries.filter((q) => ok.has(q.key)).length, left: queries.filter((q) => !ok.has(q.key)).map((q) => q.query), failed: checks.filter((c) => c.status === 'failed').length }
    out.cost = round(out.cost + checks.reduce((s, c) => s + (Number(c.cost) || 0), 0))
  }
  return out
}

/** The real Gemini app, once. Never throws. */
export async function captureApp(prompt, settings, deps) {
  const res = await deps.dfsCall('/v3/ai_optimization/gemini/llm_scraper/live/advanced', {
    task: { keyword: prompt, location_code: settings.location_code, language_code: settings.language_code },
    timeoutMs: 130_000,
  })
  const result = res.ok ? res.result?.[0] : null
  const parsed = result ? parseScraperResult(result) : null
  if (!parsed || !parsed.answer) return { ok: false, cost: Number(res.cost) || 0, error: res.error || 'No answer returned', raw: result || null }
  return { ok: true, cost: Number(res.cost) || 0, raw: result, row: { model: parsed.model, answer: parsed.answer, queries: parsed.fanOut, cited: parsed.cited, search_results: parsed.searchResults, thoughts: [], usage: null } }
}

/**
 * Google AI Mode, once: the prompt is the search. Never throws. In a DataForSEO keyword `%##` is decoded and
 * `+` is a space, so both are escaped; a prompt over the limit is cut (`usage.cut`).
 */
export async function captureAiMode(prompt, settings, deps) {
  const escaped = str(prompt).replace(/%/g, '%25').replace(/\+/g, '%2B')
  const keyword = escaped.slice(0, KEYWORD_MAX).replace(/%[0-9A-F]?$/i, '')
  const res = await deps.dfsCall(AI_MODE_PATH, {
    task: { keyword, location_code: settings.location_code, language_code: settings.language_code, device: 'desktop', resolve_goto_urls: true },
    timeoutMs: 130_000,
  })
  const result = res.ok ? res.result?.[0] : null
  const parsed = result ? parseAiMode(result) : null
  if (!parsed || !parsed.answer) return { ok: false, cost: Number(res.cost) || 0, error: res.error || 'No AI Mode answer returned', raw: result || null }
  return { ok: true, cost: Number(res.cost) || 0, raw: result, row: { model: 'ai_mode', answer: parsed.answer, queries: [], cited: parsed.cited, search_results: [], thoughts: [], usage: { references: parsed.references, unresolved: parsed.unresolved, cut: keyword.length < escaped.length } } }
}

/**
 * The Gemini API with Google Search on and thought summaries, once. Never throws.
 * A model this key does not have: the next of `models`. A request refused (400): asked again without thought
 * summaries, then (when told to search) with the instruction as the first line of the prompt in place of a
 * system instruction. `usage.pilot` says how the reply was got.
 */
export async function captureApi(prompt, pilot, deps) {
  const key = String(deps.geminiKey || '').trim()
  if (!key) return { ok: false, cost: 0, error: 'GEMINI_API_KEY not configured', raw: null }
  const deadline = Date.now() + 130_000
  const ask = async (model, v) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(1000, deadline - Date.now()))
    try {
      const res = await deps.fetch(PILOT_API_URL, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        // Pilots that are not told to search send the prompt alone: the model decides by itself.
        body: JSON.stringify({
          model,
          input: v.instruction === 'input' ? `${SEARCH_INSTRUCTION}\n\n${prompt}` : prompt,
          tools: [{ type: 'google_search' }],
          ...(v.instruction === 'system' ? { system_instruction: SEARCH_INSTRUCTION } : {}),
          ...(v.summaries ? { generation_config: { thinking_summaries: 'auto' } } : {}),
        }),
        signal: controller.signal,
      })
      return { status: res.status, ok: res.ok, data: await res.json().catch(() => null) }
    } finally {
      clearTimeout(timer)
    }
  }
  const first = pilot.search ? 'system' : 'none'
  const variants = [{ instruction: first, summaries: true }, { instruction: first, summaries: false }, ...(pilot.search ? [{ instruction: 'input', summaries: true }, { instruction: 'input', summaries: false }] : [])]
  try {
    let m = 0
    let v = 0
    let res = await ask(pilot.models[m], variants[v])
    while (res.status === 404 && m + 1 < pilot.models.length) { m += 1; res = await ask(pilot.models[m], variants[v]) }
    while (res.status === 400 && v + 1 < variants.length) { v += 1; res = await ask(pilot.models[m], variants[v]) }
    const data = res.data
    if (!res.ok || !data) return { ok: false, cost: 0, error: `Gemini API HTTP ${res.status}: ${str(data?.error?.message).slice(0, 300)}`, raw: data }
    const parsed = parseGeminiApi(data)
    if (!parsed.answer) return { ok: false, cost: 0, error: 'No answer text in the reply', raw: data }
    return { ok: true, cost: 0, raw: data, row: { model: parsed.model || pilot.models[m], answer: parsed.answer, queries: parsed.queries, cited: parsed.cited, search_results: [], thoughts: parsed.thoughts, usage: { ...(parsed.usage || {}), pilot: variants[v] } } }
  } catch (err) {
    // The key never reaches a stored or returned message (an invalid header value is quoted in Node's error).
    return { ok: false, cost: 0, error: err?.name === 'AbortError' ? 'Gemini API timed out' : String(err?.message || err).split(key).join('[key]').slice(0, 300), raw: null }
  }
}

/**
 * One step of a set: up to four captures, in parallel. A capture already made is not made (or paid) again;
 * a failed one is stored as failed and can be asked again.
 * @param {{ dfsCall: Function, fetch: Function, geminiKey: string, settings: { location_code: number, language_code: string } }} deps
 */
export async function pilotStep(supabase, companyId, situation, calls, deps, set = 'gemini') {
  set = setOf(set)
  const [prompts, all] = await Promise.all([activePrompts(supabase, situation.id), pilotRows(supabase, situation.id)])
  const text = Object.fromEntries(prompts.map((p) => [p.id, p.prompt]))
  const id = (c) => `${c.pilot}|${c.promptId}|${c.engine}`
  const left = new Set(pilotPlan(prompts, all, set).map(id))
  // Each capture once a step, however often it is asked. A call without a pilot is of the set's first.
  const todo = list(calls).map((c) => ({ ...c, pilot: c?.pilot || PILOT_SETS[set].pilots[0] })).filter((c) => left.delete(id(c))).slice(0, PILOT_STEP)
  const results = await Promise.all(todo.map(async (c) => {
    const started = Date.now()
    const got = c.engine === 'gemini_app' ? await captureApp(text[c.promptId], deps.settings, deps) : c.engine === 'ai_mode' ? await captureAiMode(text[c.promptId], deps.settings, deps) : await captureApi(text[c.promptId], PILOTS[c.pilot], deps)
    const base = { pilot: c.pilot, company_id: companyId, situation_id: situation.id, prompt_id: c.promptId, prompt_text: text[c.promptId], engine: c.engine, cost: round(got.cost), seconds: Math.round((Date.now() - started) / 100) / 10, ran_at: new Date().toISOString(), raw: got.raw || null }
    const row = got.ok
      ? { ...base, status: 'ok', error: null, ...got.row }
      : { ...base, status: 'failed', error: str(got.error).slice(0, 500), model: null, answer: null, queries: [], cited: [], search_results: [], thoughts: [], usage: null }
    const { error } = await supabase.from('fo_pilot_captures').upsert(row, { onConflict: 'pilot,prompt_id,engine' })
    if (error) throw error
    return { pilot: c.pilot, promptId: c.promptId, engine: c.engine, status: row.status, error: row.error, seconds: row.seconds, queries: row.queries.length, cited: row.cited.length }
  }))
  return { results, status: await pilotStatus(supabase, companyId, situation, set) }
}

/**
 * One step of the Google checks of a set: up to six of its searches still unchecked, in parallel (US, English,
 * the first 20 results). Only a search the API ran in this Scenario is checked, and each once.
 */
export async function pilotSerpStep(supabase, companyId, situation, queries, deps, set = 'gemini2') {
  set = setOf(set)
  if (!PILOT_SETS[set].serp) return { results: [], status: await pilotStatus(supabase, companyId, situation, set) }
  const before = await pilotStatus(supabase, companyId, situation, set)
  const left = new Map(list(before.serp?.left).map((q) => [queryKey(q), q]))
  const todo = []
  for (const q of list(queries)) { const k = queryKey(q); if (left.has(k) && todo.length < SERP_STEP) { todo.push({ key: k, query: left.get(k) }); left.delete(k) } }
  const results = await Promise.all(todo.map(async (q) => {
    let row
    try {
      const res = await googleSerp(deps.dfsCall, SERP_PATH, { keyword: q.query.slice(0, 700), location_code: 2840, language_code: 'en', depth: 20 })
      const cost = round(res?.cost)
      // A search with no results at all is an answer, not a failure: kept as checked, with nothing in it.
      const none = !res?.ok && /no search results|40102/i.test(str(res?.error))
      row = res?.ok && res.result?.[0] ? { status: 'ok', error: null, results: serpRows(res.result[0]), cost } : none ? { status: 'ok', error: null, results: [], cost } : { status: 'failed', error: str(res?.error || 'no result').slice(0, 300), results: [], cost }
    } catch (err) {
      row = { status: 'failed', error: str(err?.message || err).slice(0, 300), results: [], cost: 0 }
    }
    const { error } = await supabase.from('fo_pilot_serps').upsert({ pilot: set, company_id: companyId, situation_id: situation.id, query_key: q.key, query: q.query, ran_at: new Date().toISOString(), ...row }, { onConflict: 'pilot,situation_id,query_key' })
    if (error) throw error
    return { query: q.query, status: row.status, results: row.results.length }
  }))
  return { results, status: await pilotStatus(supabase, companyId, situation, set) }
}
