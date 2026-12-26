// Pilot (2026-12-25): the prompts of one Scenario asked once each of Gemini, two ways: the real app
// (DataForSEO's LLM Scraper, what a user gets) and the API with Google Search on (its searches and thought
// summaries). The question of the pilot: do the two name and cite alike, so that the API's searches can
// explain the app's answers? Rows go to `fo_pilot_captures`, apart from Runs: nothing here is scored.
//
// The parsers are pure. `pilotStatus` and `pilotStep` take what reaches the network as `deps`.

import { cleanUrl, normalizeDomain, parseScraperResult, stripImages } from '../prompt-tests/derive.js'

export const PILOT_ID = 'gemini-1'
export const PILOT_ENGINES = ['gemini_app', 'gemini_api']
export const PILOT_LABELS = { gemini_app: 'Gemini app', gemini_api: 'Gemini API' }
/** The API models asked, the first this key has: Flash, as the app answers with its fast model when not signed in. */
export const PILOT_API_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-2.5-flash']
export const PILOT_API_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'
/** Captures of one step: each can take up to two minutes. */
export const PILOT_STEP = 4
const APP_UNIT_COST = 0.004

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

/** The captures of a pilot still to make: every prompt on every engine without an `ok` row, prompt by prompt. */
export function pilotPlan(prompts, rows) {
  const done = new Set(list(rows).filter((r) => r.status === 'ok').map((r) => `${r.prompt_id}|${r.engine}`))
  const out = []
  for (const p of list(prompts)) for (const engine of PILOT_ENGINES) if (!done.has(`${p.id}|${engine}`)) out.push({ promptId: p.id, engine })
  return out
}

const round = (n) => Math.round(Number(n || 0) * 10000) / 10000

async function activePrompts(supabase, situationId) {
  const { data, error } = await supabase.from('fo_prompts').select('id, prompt, persona, style, sort').eq('situation_id', situationId).is('archived_at', null)
  if (error) throw error
  return list(data).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
}

async function pilotRows(supabase, situationId) {
  const { data, error } = await supabase.from('fo_pilot_captures').select('prompt_id, engine, status, error, cost, seconds, model').eq('pilot', PILOT_ID).eq('situation_id', situationId)
  if (error) throw error
  return list(data)
}

/** Where a pilot stands: its prompts, the captures made, the captures left. */
export async function pilotStatus(supabase, companyId, situation) {
  let [prompts, rows] = await Promise.all([activePrompts(supabase, situation.id), pilotRows(supabase, situation.id)])
  const active = new Set(prompts.map((p) => p.id))
  rows = rows.filter((r) => active.has(r.prompt_id))
  const ok = rows.filter((r) => r.status === 'ok')
  return {
    pilot: PILOT_ID,
    prompts: prompts.length,
    planned: prompts.length * PILOT_ENGINES.length,
    done: ok.length,
    failed: rows.filter((r) => r.status === 'failed').map((r) => ({ promptId: r.prompt_id, engine: r.engine, error: r.error })),
    left: pilotPlan(prompts, rows),
    cost: round(rows.reduce((s, r) => s + (Number(r.cost) || 0), 0)),
    estCost: round(prompts.length * APP_UNIT_COST),
  }
}

/** The real Gemini app, once. Never throws. */
async function captureApp(prompt, settings, deps) {
  const res = await deps.dfsCall('/v3/ai_optimization/gemini/llm_scraper/live/advanced', {
    task: { keyword: prompt, location_code: settings.location_code, language_code: settings.language_code },
    timeoutMs: 130_000,
  })
  const result = res.ok ? res.result?.[0] : null
  const parsed = result ? parseScraperResult(result) : null
  if (!parsed || !parsed.answer) return { ok: false, cost: Number(res.cost) || 0, error: res.error || 'No answer returned', raw: result || null }
  return { ok: true, cost: Number(res.cost) || 0, raw: result, row: { model: parsed.model, answer: parsed.answer, queries: parsed.fanOut, cited: parsed.cited, search_results: parsed.searchResults, thoughts: [], usage: null } }
}

/** The Gemini API with Google Search on and thought summaries, once. Never throws. */
async function captureApi(prompt, deps) {
  const key = String(deps.geminiKey || '').trim()
  if (!key) return { ok: false, cost: 0, error: 'GEMINI_API_KEY not configured', raw: null }
  const deadline = Date.now() + 130_000
  const ask = async (model, summaries) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(1000, deadline - Date.now()))
    try {
      const res = await deps.fetch(PILOT_API_URL, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        // No instruction beside the prompt: like the app capture, the model decides by itself whether to search.
        body: JSON.stringify({ model, input: prompt, tools: [{ type: 'google_search' }], ...(summaries ? { generation_config: { thinking_summaries: 'auto' } } : {}) }),
        signal: controller.signal,
      })
      return { status: res.status, ok: res.ok, data: await res.json().catch(() => null) }
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    let model = PILOT_API_MODELS[0]
    let summaries = true
    let res = await ask(model, summaries)
    // A model this key does not have: the next one of the list. Thought summaries refused: asked without them.
    for (let i = 1; res.status === 404 && i < PILOT_API_MODELS.length; i += 1) { model = PILOT_API_MODELS[i]; res = await ask(model, summaries) }
    if (res.status === 400) { summaries = false; res = await ask(model, summaries) }
    const data = res.data
    if (!res.ok || !data) return { ok: false, cost: 0, error: `Gemini API HTTP ${res.status}: ${str(data?.error?.message).slice(0, 300)}`, raw: data }
    const parsed = parseGeminiApi(data)
    if (!parsed.answer) return { ok: false, cost: 0, error: 'No answer text in the reply', raw: data }
    return { ok: true, cost: 0, raw: data, row: { model: parsed.model || model, answer: parsed.answer, queries: parsed.queries, cited: parsed.cited, search_results: [], thoughts: parsed.thoughts, usage: parsed.usage } }
  } catch (err) {
    // The key never reaches a stored or returned message (an invalid header value is quoted in Node's error).
    return { ok: false, cost: 0, error: err?.name === 'AbortError' ? 'Gemini API timed out' : String(err?.message || err).split(key).join('[key]').slice(0, 300), raw: null }
  }
}

/**
 * One step of the pilot: up to four captures, in parallel. A capture already made is not made (or paid) again;
 * a failed one is stored as failed and can be asked again.
 * @param {{ dfsCall: Function, fetch: Function, geminiKey: string, settings: { location_code: number, language_code: string } }} deps
 */
export async function pilotStep(supabase, companyId, situation, calls, deps) {
  const [prompts, rows] = await Promise.all([activePrompts(supabase, situation.id), pilotRows(supabase, situation.id)])
  const text = Object.fromEntries(prompts.map((p) => [p.id, p.prompt]))
  const left = new Set(pilotPlan(prompts, rows).map((c) => `${c.promptId}|${c.engine}`))
  // Each capture once a step, however often it is asked.
  const todo = list(calls).filter((c) => PILOT_ENGINES.includes(c?.engine) && left.delete(`${c.promptId}|${c.engine}`)).slice(0, PILOT_STEP)
  const results = await Promise.all(todo.map(async (c) => {
    const started = Date.now()
    const got = c.engine === 'gemini_app' ? await captureApp(text[c.promptId], deps.settings, deps) : await captureApi(text[c.promptId], deps)
    const base = { pilot: PILOT_ID, company_id: companyId, situation_id: situation.id, prompt_id: c.promptId, prompt_text: text[c.promptId], engine: c.engine, cost: round(got.cost), seconds: Math.round((Date.now() - started) / 100) / 10, ran_at: new Date().toISOString(), raw: got.raw || null }
    const row = got.ok
      ? { ...base, status: 'ok', error: null, ...got.row }
      : { ...base, status: 'failed', error: str(got.error).slice(0, 500), model: null, answer: null, queries: [], cited: [], search_results: [], thoughts: [], usage: null }
    const { error } = await supabase.from('fo_pilot_captures').upsert(row, { onConflict: 'pilot,prompt_id,engine' })
    if (error) throw error
    return { promptId: c.promptId, engine: c.engine, status: row.status, error: row.error, seconds: row.seconds, queries: row.queries.length, cited: row.cited.length }
  }))
  return { results, status: await pilotStatus(supabase, companyId, situation) }
}
