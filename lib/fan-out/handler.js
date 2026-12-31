// HTTP entry for the Fan-Out Engine (api/fan-out.js).
// POST { action: check | personas | prompts | review | start_run | run | finish_run | label | score | analyze | actions | action_status | action_brief | action_modify | modification_send | modification_publish | modification_discard | takeaway | searches | pilot_status | pilot_step | pilot_serp | engine_status | engine_step | engine_summary | engine_label | engine_trend, companyId, situationId, ... }.
//
// The page reads and edits its own rows (fo_situations, fo_prompts, fo_runs, fo_actions)
// through Supabase directly. This endpoint does the work that needs a key: the requests
// to Claude and the captures of real ChatGPT. A run is driven from the browser in small
// steps, because one capture takes 15 to 100 seconds.

import { randomUUID } from 'node:crypto'
import Anthropic from '@anthropic-ai/sdk'
import { GENERATE_ARTICLE_MODEL } from '../generate-article/prompt.js'
import { requireAuth, handleOptions, parseBody, json } from '../seo-advisor/auth.js'
import { dfsCall } from '../audit/providers/dataforseo.js'
import { ENGINES, parseScraperResult, deriveRun } from '../prompt-tests/derive.js'
import { loadSettings, loadBrands, monthSpend } from '../prompt-tests/handler.js'
import { buildLabelPrompt, labelBatches, parseLabels, scoreRuns, unlabeled } from './score.js'
import { NAMED_MIN, READING_VERSION, ownsDomain as ownsDomainOf, ownInventory, buildGapPrompt, buildWorksPrompt, companySearches, howNamed, lessonBank, pagesToRead, parseGap, parseWorks, plainTakeaway, promptResults, reachOf, readingKind, rollup, searchRecord, takeawayFacts, takeawayOk, urlKey } from './results.js'
import { readPageAny, readPublicText, readSitemap } from './pages.js'
import { buildBriefPrompt, parseBrief, briefRows } from './brief.js'
import { OVERVIEW_ESTIMATE, OVERVIEW_PATH, companyKeywords, kwKey, lookupList, lookupMissing, readOverview, topKeywords } from './keywords.js'
import { ModifyError, actionModify, modificationDiscard, modificationPublish, modificationSend } from './modifyServer.js'
import { buildActionsPrompt, finalizeActions, mergeFresh, newRow, parseActions, planActionWrites, prepareCandidates, readingsMissing, removeScenario, ruleKeysOf, sameKey } from './actions.js'
import { aiReasons, appReasons, buildDiagnosePrompt, gapsAi, openReasons, diagnosisRecord, finishRung, parseDiagnose, personaContext, personaSummary, rungFacts, rungQuotes, topAsResult, unclearAi, winningPages } from './diagnosis.js'
import { keptKeys, recommendCandidates } from './recommend.js'
import { PILOT_SETS, SERP_UNIT_COST, pilotSerpStep, pilotStatus, pilotStep } from './pilot.js'
import { RUN_ENGINES, asksChatgpt, cleanEngines, drives } from './core.js'
import { APP_UNIT_COST, CAPTURE_STEP, ENGINE_DEFS, SERP_STEP, SERP_UNIT_COST as ENGINE_SERP_COST, engineOf, engineStatus, engineStep, engineSummary, engineTrend } from './engines.js'
import { aimAt, aimRecord, buildBetweenPrompt, openRange, parseBetween, scalePoints } from './scale.js'
import { RENDER_ESTIMATE, SERP_ENGINES, SERP_ESTIMATE, aiCost, aiEstimate, createBudget, loadChecks, loadSignals, parseRobots, rankCheck, saveChecks, searchKey, staleRank } from './checks.js'
import { freshenAnalytics } from '../analytics/freshness.js'
import { syncCompany } from '../analytics/sync.js'
import {
  INTENTS,
  PERSONA_BY_KEY,
  PERSONA_KEYS,
  RUN_STEP,
  STYLES,
  buildCheckPrompt,
  buildPersonaPrompt,
  buildPromptsPrompt,
  buildReviewPrompt,
  isNewFormat,
  mergeSettings,
  parseCheck,
  parseJsonReply,
  parsePersona,
  parsePrompts,
  parseReview,
  personLine,
  personasComplete,
  personasOf,
  promptIssues,
  promptLabel,
  staleAfter,
} from './core.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_STEP_CALLS = RUN_STEP
/** Labeling stops starting new requests after this long, to end well inside the function's 300 seconds. */
const LABEL_BUDGET_MS = 200_000
/** Runs of one Scenario that are scored at a time: the Baseline and the latest ones. */
const SCORED_RUNS = 6
const UNIT_COST = ENGINES.chatgpt.unitCost

class HttpError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

const uuid = (v, name) => {
  const s = String(v || '').trim()
  if (!UUID_RE.test(s)) throw new HttpError(`${name} must be a UUID`)
  return s
}
const list = (v) => (Array.isArray(v) ? v : [])
const round = (n) => Math.round(Number(n || 0) * 10000) / 10000
const now = () => new Date().toISOString()

function extractText(blocks) {
  return (Array.isArray(blocks) ? blocks : []).filter((b) => b?.type === 'text' && b.text).map((b) => b.text).join('')
}

/**
 * The company's Google and Bing figures, pulled first when they are more than a day old: nothing syncs by itself
 * any more, and the low-risk rule (which pages have real traffic and are not to be modified) must not decide
 * from last week's numbers. Null when they cannot be read: the rule then fails closed.
 */
async function freshSignals(supabase, companyId) {
  await freshenAnalytics(supabase, companyId, { sync: syncCompany })
  return loadSignals(supabase, companyId).catch(() => null)
}

async function askClaude(prompt, maxTokens, options = {}) {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new HttpError('ANTHROPIC_API_KEY not configured', 500)
  const { full: _full, ...client } = options
  const anthropic = new Anthropic({ apiKey, ...client })
  const message = await anthropic.messages.create({ model: GENERATE_ARTICLE_MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] })
  return options.full ? { text: extractText(message.content).trim(), usage: { input_tokens: message.usage?.input_tokens || 0, output_tokens: message.usage?.output_tokens || 0 } } : extractText(message.content).trim()
}

/** The reply with what the call used, for the calls of step 5 whose cost is recorded. */
const askClaudeFull = (prompt, maxTokens, client = {}) => askClaude(prompt, maxTokens, { full: true, timeout: 120_000, maxRetries: 1, ...client })

async function loadSituation(supabase, companyId, situationId) {
  const { data, error } = await supabase.from('fo_situations').select('*').eq('id', situationId).eq('company_id', companyId).maybeSingle()
  if (error) throw error
  if (!data) throw new HttpError('Situation not found', 404)
  return data
}

async function ownNames(supabase, companyId) {
  const brands = await loadBrands(supabase, companyId)
  const own = brands.find((b) => b.is_own)
  const names = own ? [own.name, ...(Array.isArray(own.name_patterns) ? own.name_patterns : [])] : []
  return { brands, own, names: [...new Set(names.map((n) => String(n || '').trim()).filter((n) => n.length >= 2))] }
}

/** Which later steps already hold data, so a redone step can mark them out of date. */
async function laterData(supabase, situationId) {
  const [p, r, t] = await Promise.all([
    supabase.from('fo_prompts').select('id', { count: 'exact', head: true }).eq('situation_id', situationId).is('archived_at', null),
    // Runs of an archived prompt are kept but are no longer part of the Scenario.
    supabase.from('fo_runs').select('id, fo_prompts!inner(archived_at)', { count: 'exact', head: true }).eq('situation_id', situationId).is('fo_prompts.archived_at', null),
    supabase.from('fo_prompt_results').select('id', { count: 'exact', head: true }).eq('situation_id', situationId),
  ])
  return { prompts: (p.count || 0) > 0, run: (r.count || 0) > 0, topics: (t.count || 0) > 0, push: (t.count || 0) > 0 }
}

async function saveSituation(supabase, id, patch) {
  const { data, error } = await supabase.from('fo_situations').update({ ...patch, updated_at: now() }).eq('id', id).select('*').single()
  if (error) throw error
  return data
}

/** Admin settings of the engine: the defaults with the saved overrides on top. */
async function loadFoSettings(supabase) {
  const { data, error } = await supabase.from('fo_settings').select('values').eq('id', 'global').maybeSingle()
  if (error) throw error
  return mergeSettings(data?.values)
}

/** Every tracked brand name and alias, own and competitors: prompts and personas are unbranded. */
function allNames(brands) {
  const names = brands.flatMap((b) => [b.name, ...(Array.isArray(b.name_patterns) ? b.name_patterns : [])])
  return [...new Set(names.map((n) => String(n || '').trim()).filter((n) => n.length >= 2))]
}

/** The three inputs of step 1 from a request: the Situation text, the Intent, the comments. */
function situationFrom(body) {
  const f = body.situation && typeof body.situation === 'object' ? body.situation : {}
  const text = (v, max) => String(v || '').trim().slice(0, max)
  return { description: text(f.description, 4000), intent: INTENTS[f.intent] ? f.intent : '', comments: text(f.comments, 1500) }
}

/** A Run never changes under way: while one is open, the personas and the prompts cannot be rewritten. */
async function noOpenRun(supabase, situationId) {
  const { data, error } = await supabase.from('fo_scenario_runs').select('id').eq('situation_id', situationId).eq('status', 'running').limit(1)
  if (error) throw error
  if ((data || []).length) throw new HttpError('A Run of this Scenario is open. Continue it or end it first.')
}

/**
 * A suggested name, and the saved Situations of this company that are close to this one (three at most, each with
 * one line on why). Nothing is saved. No brand name goes to the AI.
 */
async function check(supabase, companyId, body) {
  const situation = situationFrom(body)
  if (!situation.description) throw new HttpError('Describe the Situation first')
  if (!situation.intent) throw new HttpError('Choose the Intent first')
  const exclude = body.situationId ? uuid(body.situationId, 'situationId') : ''
  const [settings, { brands }, { data: rows, error }] = await Promise.all([
    loadFoSettings(supabase),
    ownNames(supabase, companyId),
    supabase.from('fo_situations').select('id, code, title, description, intent, who, trigger_event, goal, stage').eq('company_id', companyId).order('created_at', { ascending: false }).limit(80),
  ])
  if (error) throw error
  const bank = (rows || []).filter((s) => s.id !== exclude)
  const request = buildCheckPrompt({ situation, bank, settings, names: allNames(brands) })
  const reply = await askClaude(request, 700)
  return { ...parseCheck(reply, bank), details: { request, reply, at: now() } }
}

/**
 * Writes the six personas from the Situation, the Intent and the comments only (no ICP, no company material), or,
 * with `only` (a persona key), that one again. The reply must hold every persona asked for, or nothing changes.
 * Personas are not confirmed until the user confirms them.
 */
async function personas(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  if (!isNewFormat(situation)) throw new HttpError('Confirm the Situation in step 1 first: this Scenario was written in an earlier format.')
  if (!String(situation.description || '').trim()) throw new HttpError('Describe the Situation in step 1 first')
  const only = body.only ? String(body.only) : ''
  if (only && !PERSONA_BY_KEY[only]) throw new HttpError('Unknown persona')
  await noOpenRun(supabase, situation.id)
  const [settings, { brands }] = await Promise.all([loadFoSettings(supabase), ownNames(supabase, companyId)])
  const names = allNames(brands)
  const current = personasOf(situation)
  // One call per persona, each with only its own type: no persona is written with the others in view.
  const keys = only ? [only] : PERSONA_KEYS
  const calls = await Promise.all(keys.map(async (key) => {
    const request = buildPersonaPrompt({ situation, key, settings, names })
    try {
      const reply = await askClaude(request, 700)
      return { key, request, reply, persona: parsePersona(reply, { names, key }) }
    } catch (err) {
      return { key, request, reply: '', error: err?.message || 'failed' }
    }
  }))
  const written = calls.filter((c) => c.persona)
  const failed = calls.filter((c) => !c.persona).map((c) => PERSONA_BY_KEY[c.key].label)
  if (!written.length) throw new HttpError(`The personas could not be written (${calls[0]?.error || 'no reply'}). Nothing was changed. Try again.`, 502)
  const fresh = new Set(written.map((c) => c.key))
  const next = [...current.filter((p) => !fresh.has(p.key)), ...written.map((c) => c.persona)]
  const has = await laterData(supabase, situation.id)
  return {
    failed,
    situation: await saveSituation(supabase, situation.id, {
      personas: personasOf({ personas: next }),
      persona_confirmed_at: null,
      prompts_confirmed_at: null,
      baseline_run_id: null, // the next Run is a new Baseline
      step: 'persona',
      stale_from: staleAfter('persona', has),
      details: { ...(situation.details || {}), personas: { request: joinCalls(calls, 'request'), reply: joinCalls(calls, 'reply'), at: now() } },
    }),
  }
}

/** The requests (or replies) of several calls as one text, each under the name of its persona. */
const joinCalls = (calls, field) => calls.map((c) => `── ${PERSONA_BY_KEY[c.key]?.label || c.key} ──\n${c[field] || `(failed: ${c.error || 'no reply'})`}`).join('\n\n')

/** Takes prompts out of the Scenario. One that already has runs is archived, so its raw runs are kept. */
async function retirePrompts(supabase, ids) {
  if (!ids.length) return
  const { data: used, error } = await supabase.from('fo_runs').select('prompt_id').in('prompt_id', ids)
  if (error) throw error
  const withRuns = new Set((used || []).map((r) => r.prompt_id))
  const archive = ids.filter((id) => withRuns.has(id))
  const remove = ids.filter((id) => !withRuns.has(id))
  if (archive.length) {
    const res = await supabase.from('fo_prompts').update({ archived_at: now(), updated_at: now() }).in('id', archive)
    if (res.error) throw res.error
  }
  if (remove.length) {
    const res = await supabase.from('fo_prompts').delete().in('id', remove)
    if (res.error) throw res.error
  }
}

/**
 * Writes the prompts: for each of the six personas, the same question in three writing styles, 18 in all (the
 * user's own prompts are kept; the AI's and those of an earlier format are retired), or, with promptId, one of
 * them again. The prompts are not frozen until the user confirms them.
 */
async function prompts(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  if (!isNewFormat(situation)) throw new HttpError('Confirm the Situation in step 1 first: this Scenario was written in an earlier format.')
  if (!personasComplete(situation)) throw new HttpError('Write the six personas first')
  await noOpenRun(supabase, situation.id)
  const [settings, { data: current, error: curErr }, { brands }] = await Promise.all([
    loadFoSettings(supabase),
    supabase.from('fo_prompts').select('*').eq('situation_id', situation.id).is('archived_at', null),
    ownNames(supabase, companyId),
  ])
  const names = allNames(brands)
  if (curErr) throw curErr
  const active = current || []
  const one = body.promptId ? active.find((p) => p.id === uuid(body.promptId, 'promptId')) : null
  if (body.promptId && !one) throw new HttpError('Prompt not found', 404)
  if (one && !(one.persona && one.style && one.origin !== 'user')) throw new HttpError('Only a prompt the AI wrote for a persona can be written again. Edit this one by hand, or write all the prompts again.')
  const written = personasOf(situation)
  const textOf = (key) => written.find((x) => x.key === key)
  const row = (p) => ({ company_id: companyId, situation_id: situation.id, form: 'medium', persona: p.persona, style: p.style, angle_no: null, angle: '', prompt: p.prompt, sort: p.sort, origin: 'ai' })
  let calls
  let failed = []
  if (one) {
    // One prompt again: the same call as for its persona, asked for that one style.
    const only = { style: one.style, others: active.filter((p) => p.persona === one.persona && p.id !== one.id && p.origin !== 'user').map((p) => p.prompt) }
    const request = buildPromptsPrompt({ situation, persona: textOf(one.persona), settings, names, only })
    const reply = await askClaude(request, 800)
    let parsed = []
    try { parsed = parsePrompts(reply, { names, persona: one.persona }).filter((p) => p.style === one.style).slice(0, 1) } catch { parsed = [] }
    if (!parsed.length) throw new HttpError('The prompt came back empty. Try again.', 502)
    calls = [{ key: one.persona, request, reply }]
    // The new prompt is saved first and the old one retired after, so a failed save loses nothing.
    const { error } = await supabase.from('fo_prompts').insert(parsed.map(row))
    if (error) throw error
    await retirePrompts(supabase, [one.id])
  } else {
    // One call per persona, each with only that persona. A persona whose call fails keeps the prompts it had.
    calls = await Promise.all(PERSONA_KEYS.map(async (key) => {
      const request = buildPromptsPrompt({ situation, persona: textOf(key), settings, names })
      try {
        const reply = await askClaude(request, 1500)
        const parsed = parsePrompts(reply, { names, persona: key })
        const lacking = STYLES.filter((st) => !parsed.some((x) => x.style === st.key)).map((st) => st.label)
        if (lacking.length) throw new Error(`the reply left out ${lacking.join(', ')}`)
        return { key, request, reply, parsed: parsed.slice(0, STYLES.length) }
      } catch (err) {
        return { key, request, reply: '', error: err?.message || 'failed' }
      }
    }))
    const done = calls.filter((c) => c.parsed)
    failed = calls.filter((c) => !c.parsed).map((c) => PERSONA_BY_KEY[c.key].label)
    if (!done.length) throw new HttpError(`The prompts could not be written (${calls[0]?.error || 'no reply'}). Nothing was changed. Try again.`, 502)
    const fresh = new Set(done.map((c) => c.key))
    const { error } = await supabase.from('fo_prompts').insert(done.flatMap((c) => c.parsed.map(row)))
    if (error) throw error
    // The user's own prompts for a persona stay. Replaced: the AI's prompts of every persona written now, and
    // prompts of an earlier format.
    await retirePrompts(supabase, active.filter((p) => (PERSONA_BY_KEY[p.persona] ? p.origin !== 'user' && fresh.has(p.persona) : true)).map((p) => p.id))
  }
  const { data, error: readErr } = await supabase.from('fo_prompts').select('*').eq('situation_id', situation.id).is('archived_at', null)
  if (readErr) throw readErr
  const has = await laterData(supabase, situation.id)
  return {
    prompts: data || [],
    failed,
    situation: await saveSituation(supabase, situation.id, {
      step: 'prompts',
      prompts_confirmed_at: null,
      baseline_run_id: null, // the next Run is a new Baseline
      // One prompt written again does not bring the others up to date: an earlier mark stays.
      // (the same when some personas could not be written: theirs are still the old ones).
      stale_from: (one || failed.length) && ['persona', 'prompts'].includes(situation.stale_from) ? situation.stale_from : staleAfter('prompts', has),
      details: { ...(situation.details || {}), prompts: { request: joinCalls(calls, 'request'), reply: joinCalls(calls, 'reply'), at: now() }, review: null },
    }),
  }
}

/**
 * The check before freezing. A second reader sees the prompts and nothing else (no company, no Situation, no
 * persona text), grouped by persona and style, and flags any that steer toward one kind of provider, list kinds
 * of solution, or ask a different question than the other prompts of their persona. Flags never block.
 */
async function review(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  const [settings, { data: rows, error }] = await Promise.all([
    loadFoSettings(supabase),
    supabase.from('fo_prompts').select('id, form, angle_no, persona, style, origin, prompt, sort, created_at').eq('situation_id', situation.id).is('archived_at', null),
  ])
  if (error) throw error
  if (!(rows || []).length) throw new HttpError('Write the prompts first')
  const request = buildReviewPrompt({ prompts: rows, situation, settings })
  const reply = await askClaude(request, 1200)
  const flags = parseReview(reply, rows)
  const checked = { flags, at: now(), prompts: rows.map((p) => p.id).sort() }
  return { flags, situation: await saveSituation(supabase, situation.id, { details: { ...(situation.details || {}), review: { ...checked, request, reply } } }) }
}

/** One capture of real ChatGPT. The prompt is sent whole or not at all: it is never cut. Never throws. */
async function capture(prompt, settings) {
  const started = Date.now()
  // force_web_search is left out on purpose: the run must show whether the prompt triggers a search on its own.
  const res = await dfsCall(`/v3/ai_optimization/${ENGINES.chatgpt.path}/llm_scraper/live/advanced`, {
    task: { keyword: prompt, location_code: settings.location_code, language_code: settings.language_code },
    timeoutMs: 130_000,
  })
  const parsed = res.ok && res.result?.[0] ? parseScraperResult(res.result[0]) : null
  return { ...res, parsed, seconds: Math.round((Date.now() - started) / 100) / 10 }
}

async function runCall(supabase, ctx, call) {
  const { companyId, situationId, scenarioRunId, settings, brands, promptText, promptForm } = ctx
  let res = await capture(promptText[call.promptId], settings)
  let cost = Number(res.cost) || 0
  let attempts = 1
  if (!res.ok || !res.parsed) {
    // The engine gives up at about 100 seconds on prompts that ask for a lot. One retry; failed captures are not charged.
    const again = await capture(promptText[call.promptId], settings)
    cost += Number(again.cost) || 0
    attempts = 2
    res = again
  }
  const base = { company_id: companyId, situation_id: situationId, scenario_run_id: scenarioRunId, prompt_id: call.promptId, prompt_text: promptText[call.promptId], prompt_form: promptForm[call.promptId], run_no: call.runNo, ran_at: now(), attempts, seconds: res.seconds, cost: round(cost) }
  let row
  if (res.ok && res.parsed) {
    const d = deriveRun(res.parsed, brands)
    row = {
      ...base,
      status: 'ok',
      error: null,
      model: res.parsed.model,
      answer: res.parsed.answer,
      fan_out: res.parsed.fanOut,
      search_results: res.parsed.searchResults,
      cited: res.parsed.cited,
      brand_entities: res.parsed.brandEntities,
      searched: d.searched,
      brands: d.brands,
      own_cited_urls: d.ownCitedUrls,
      raw: res.result?.[0] || null,
    }
  } else {
    // Stored as failed; never shown as "no search".
    row = { ...base, status: 'failed', error: String(res.error || 'No result returned').slice(0, 500), model: null, answer: null, fan_out: [], search_results: [], cited: [], brand_entities: [], searched: null, brands: {}, own_cited_urls: [], raw: null }
  }
  const { error } = await supabase.from('fo_runs').upsert(row, { onConflict: 'scenario_run_id,prompt_id,run_no' })
  if (error) throw error
  return { promptId: call.promptId, runNo: call.runNo, status: row.status, cost: row.cost, seconds: row.seconds, attempts, error: row.error, queries: row.fan_out.length }
}

/** One step of an open Run: up to four captures of real ChatGPT, in parallel. */
async function run(supabase, companyId, body) {
  const scenarioRun = await loadScenarioRun(supabase, companyId, uuid(body.scenarioRunId, 'scenarioRunId'))
  if (scenarioRun.status !== 'running') throw new HttpError('This Run has ended. Start a new one.')
  // Whatever page asks (a tab opened before Runs could pick their engines): nothing is paid that the Run left out.
  if (!asksChatgpt(scenarioRun)) throw new HttpError('This Run does not ask ChatGPT. Reload the page to continue it.')
  const calls = (Array.isArray(body.calls) ? body.calls : []).slice(0, MAX_STEP_CALLS).map((c) => ({
    promptId: uuid(c?.promptId, 'promptId'),
    runNo: Math.max(1, Math.min(scenarioRun.runs_per_prompt, Math.round(Number(c?.runNo) || 1))),
  }))
  if (!calls.length) throw new HttpError('No calls in this step')
  const ids = Array.isArray(scenarioRun.prompt_ids) ? scenarioRun.prompt_ids : []
  if (calls.some((c) => !ids.includes(c.promptId))) throw new HttpError('A call is outside this Run')
  // The Run asks the prompts it was started with, archived or not: a Run never changes under way.
  const { data: rows, error } = await supabase.from('fo_prompts').select('id, prompt, form').in('id', ids)
  if (error) throw error
  const promptText = Object.fromEntries((rows || []).map((p) => [p.id, p.prompt]))
  const promptForm = Object.fromEntries((rows || []).map((p) => [p.id, p.form]))
  if (calls.some((c) => !promptText[c.promptId])) throw new HttpError('A prompt of this Run no longer exists. End the Run and start a new one.')
  const brands = await loadBrands(supabase, companyId)
  const [settings, spent] = await Promise.all([loadSettings(supabase, companyId), monthSpend(supabase, companyId)])
  if (spent + calls.length * UNIT_COST > settings.monthly_cap + 1e-9) {
    return { capReached: true, results: [], monthSpent: spent, cap: settings.monthly_cap }
  }
  // A retried step must not pay twice for a capture that already succeeded.
  const { data: done } = await supabase.from('fo_runs').select('prompt_id, run_no, status').eq('scenario_run_id', scenarioRun.id)
  const doneKey = new Set((done || []).filter((r) => r.status === 'ok').map((r) => `${r.prompt_id}|${r.run_no}`))
  const ctx = { companyId, situationId: scenarioRun.situation_id, scenarioRunId: scenarioRun.id, settings, brands, promptText, promptForm }
  const results = await Promise.all(
    calls.map((c) => {
      if (doneKey.has(`${c.promptId}|${c.runNo}`)) return { ...c, status: 'ok', cost: 0, skipped: true }
      return runCall(supabase, ctx, c).catch((err) => ({ ...c, status: 'failed', cost: 0, error: String(err?.message || err).slice(0, 300) }))
    })
  )
  return { capReached: false, results, monthSpent: await monthSpend(supabase, companyId), cap: settings.monthly_cap }
}

/* ---------- Runs ---------- */

const RUN_COLS = 'id, scenario_run_id, prompt_id, prompt_form, run_no, status, model, cost, searched, answer, fan_out, cited, search_results, brand_entities, raw_entities:raw->brand_entities, mention_labels'

async function loadScenarioRun(supabase, companyId, id) {
  const { data, error } = await supabase.from('fo_scenario_runs').select('*').eq('id', id).eq('company_id', companyId).maybeSingle()
  if (error) throw error
  if (!data) throw new HttpError('Run not found', 404)
  return data
}

/** The prompts of a Scenario that a Run asks: the active ones, checked. */
async function runnablePrompts(supabase, situation, names) {
  const { data: rows, error } = await supabase.from('fo_prompts').select('id, prompt, form, persona, style, origin, angle_no, sort, created_at').eq('situation_id', situation.id).is('archived_at', null)
  if (error) throw error
  if (!(rows || []).length) throw new HttpError('Write the prompts first')
  // A Scenario moved to the new flow runs only prompts written from its personas: the earlier ones are replaced first.
  if (isNewFormat(situation) && rows.some((p) => !p.persona)) throw new HttpError('Write the prompts in step 3 first: the earlier prompts are replaced by prompts written from the personas.')
  if (situation.version >= 2 && !situation.prompts_confirmed_at) throw new HttpError('Confirm the prompts first: a Run uses frozen prompts')
  for (const p of rows) {
    const issues = promptIssues(p.prompt, names)
    if (issues.block.length) throw new HttpError(`The prompt ${promptLabel(p, rows)} cannot run: ${issues.block[0]}`)
  }
  return rows
}

/**
 * Starts a Run: a record of one execution of the Scenario. The first full Run of a Scenario since its prompts
 * were last confirmed is its Baseline. `body.mini`: a mini run, every prompt once. Nothing is asked of ChatGPT yet; the browser drives the captures.
 */
async function startRun(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  const { brands } = await ownNames(supabase, companyId)
  const rows = await runnablePrompts(supabase, situation, allNames(brands))
  const { data: earlier, error } = await supabase.from('fo_scenario_runs').select('id, seq, status').eq('situation_id', situation.id).order('seq', { ascending: false })
  if (error) throw error
  const open = (earlier || []).find((r) => r.status === 'running')
  if (open) throw new HttpError('A Run of this Scenario is still open. Continue it or stop it first.')
  // A mini run asks every prompt once, whatever the Scenario's number of runs: a quick look, marked as one.
  const mini = body.mini === true
  // The engines this Run asks (any of ChatGPT, Gemini, Google AI Mode; all of them when none is named).
  const engines = cleanEngines(body.engines)
  if (Array.isArray(body.engines) && !body.engines.some((k) => RUN_ENGINES.includes(k))) throw new HttpError('Pick at least one engine for the Run.')
  const runsPer = mini ? 1 : Math.max(1, Math.min(10, Math.round(Number(situation.runs) || 5)))
  // An answer costs the same on every engine; Gemini's likely searches and Google checks come on top, under the cap.
  const est = round(rows.length * runsPer * UNIT_COST * (Array.isArray(body.engines) ? engines.length : 1))
  const [settings, spent] = await Promise.all([loadSettings(supabase, companyId), monthSpend(supabase, companyId)])
  if (spent + est > settings.monthly_cap + 1e-9) {
    return { capReached: true, monthSpent: spent, cap: settings.monthly_cap, estCost: est }
  }
  const { data: made, error: insErr } = await supabase
    .from('fo_scenario_runs')
    .insert({ company_id: companyId, situation_id: situation.id, seq: ((earlier || [])[0]?.seq || 0) + 1, runs_per_prompt: runsPer, prompt_ids: rows.map((p) => p.id), est_cost: est, ...(mini ? { mini: true } : {}), ...(engines.length < RUN_ENGINES.length ? { engines } : {}) })
    .select('*')
    .single()
  if (insErr) throw insErr
  // A mini run is never the Baseline, and does not mark the results and actions of the last full Run out of date:
  // they are still what the Scenario's last real measurement says.
  // The same for a Run that does not ask ChatGPT: the Baseline, the reading and the actions are of ChatGPT's answers.
  if (!drives(made)) return { capReached: false, run: made, situation: await saveSituation(supabase, situation.id, { step: 'run' }) }
  const has = await laterData(supabase, situation.id)
  const next = await saveSituation(supabase, situation.id, { step: 'run', stale_from: staleAfter('run', has), ...(situation.baseline_run_id ? {} : { baseline_run_id: made.id }) })
  return { capReached: false, run: made, situation: next }
}

/**
 * Labels every mention that has none yet (Recommended / Listed / Qualified, with the quoted phrase). Saved once.
 * Each round of requests is saved as it returns, and the work stops before the function's time limit:
 * `left` says how many mentions still have no label, to be picked up by the next call.
 */
async function labelMentions(supabase, companyId, scenarioRunId, table = 'fo_runs') {
  const started = Date.now()
  const [{ data: rows, error }, brands, settings] = await Promise.all([
    // `table`: ChatGPT's answers, or those of the second engine (fo_engine_runs): the same labels, the same prompt.
    // Of the engine rows, Gemini's alone: Google AI Mode's answers are counted, not labeled, and must not take
    // Gemini's places among the 200 read.
    (table === 'fo_engine_runs'
      ? supabase.from(table).select('id, status, answer, mention_labels').eq('scenario_run_id', scenarioRunId).eq('engine', 'gemini').eq('status', 'ok')
      : supabase.from(table).select('id, status, answer, mention_labels').eq('scenario_run_id', scenarioRunId).eq('status', 'ok')
    ).limit(200),
    loadBrands(supabase, companyId),
    loadFoSettings(supabase),
  ])
  if (error) throw error
  const todo = unlabeled(rows || [], brands)
  const total = todo.reduce((a, x) => a + x.brands.length, 0)
  if (!total) return { labeled: 0, left: 0 }
  const batches = labelBatches(todo)
  const current = Object.fromEntries((rows || []).map((r) => [r.id, r.mention_labels || {}]))
  let labeled = 0
  const used = { input_tokens: 0, output_tokens: 0, calls: 0 }
  for (let i = 0; i < batches.length; i += 3) {
    if (Date.now() - started > LABEL_BUDGET_MS) break
    const out = await Promise.all(
      batches.slice(i, i + 3).map(async (batch) => {
        try {
          const out = await askClaude(buildLabelPrompt(batch, settings.prompt_labels), 3000, { full: true, timeout: 70_000, maxRetries: 1 })
          used.input_tokens += out.usage.input_tokens
          used.output_tokens += out.usage.output_tokens
          used.calls += 1
          return parseLabels(out.text, batch, brands)
        } catch {
          return [] // these mentions stay without a label and are asked again by the next call
        }
      })
    )
    const byRun = new Map()
    for (const l of out.flat()) byRun.set(l.runId, { ...(byRun.get(l.runId) || {}), [l.brandId]: { label: l.label, quote: l.quote } })
    for (const [runId, add] of byRun) {
      current[runId] = { ...current[runId], ...add }
      const res = await supabase.from(table).update({ mention_labels: current[runId] }).eq('id', runId)
      if (res.error) throw res.error
    }
    labeled += out.flat().length
  }
  // Labeling is part of what step 5 costs. (addUsage is defined with the other step 5 actions.)
  await addUsage(supabase, scenarioRunId, used)
  return { labeled, left: total - labeled }
}

/**
 * Ends a Run and records its actual cost. A Run in which nothing returned is removed: it measured nothing
 * (failed captures are not charged). The mentions are labeled by a separate call, so a slow labeling never
 * leaves a Run open.
 */
async function finishRun(supabase, companyId, body) {
  const run = await loadScenarioRun(supabase, companyId, uuid(body.scenarioRunId, 'scenarioRunId'))
  if (run.status !== 'running') return { run, removed: false }
  const { data: rows, error } = await supabase.from('fo_runs').select('cost, status').eq('scenario_run_id', run.id).limit(200)
  if (error) throw error
  // A Run that did not ask ChatGPT is closed after its engines were asked: it stands on their answers.
  let came = (rows || []).some((r) => r.status === 'ok')
  if (!came && !asksChatgpt(run)) {
    const other = await supabase.from('fo_engine_runs').select('id').eq('scenario_run_id', run.id).eq('status', 'ok').limit(1)
    if (other.error) throw other.error
    came = (other.data || []).length > 0
  }
  if (!came) {
    const del = await supabase.from('fo_scenario_runs').delete().eq('id', run.id)
    if (del.error) throw del.error
    return { run: null, removed: true }
  }
  const cost = round((rows || []).reduce((a, r) => a + Number(r.cost || 0), 0))
  const res = await supabase.from('fo_scenario_runs').update({ status: body.stopped ? 'stopped' : 'done', cost, finished_at: now() }).eq('id', run.id).select('*').single()
  if (res.error) throw res.error
  return { run: res.data, removed: false }
}

/** Labels mentions that have none: after a brand was added to the tracked list, or when labeling failed earlier. */
async function label(supabase, companyId, body) {
  const run = await loadScenarioRun(supabase, companyId, uuid(body.scenarioRunId, 'scenarioRunId'))
  return { labels: await labelMentions(supabase, companyId, run.id) }
}

/**
 * The score of every Run of a Scenario, calculated now from the stored answers and today's brand list,
 * so old Runs stay comparable when the list, the aliases or the thresholds change.
 */
async function score(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  const [{ data: all, error }, brands, settings, promptRows, ignored, gates] = await Promise.all([
    supabase.from('fo_scenario_runs').select('*').eq('situation_id', situation.id).order('seq'),
    loadBrands(supabase, companyId),
    loadFoSettings(supabase),
    scenarioPrompts(supabase, situation.id),
    ignoredNames(supabase, companyId),
    scenarioGates(supabase, situation.id),
  ])
  if (error) throw error
  // The Baseline and the latest Runs, each read with its own request (one request returns 1,000 rows at most).
  const list = all || []
  // Mini runs do not push full Runs out of view: the latest full Runs, and the two latest mini runs beside them.
  // Nor do full Runs that did not ask ChatGPT: the latest three of those are kept beside them, for the chart and
  // their engines' cards.
  const full = list.filter(drives)
  const minis = list.filter((sr) => sr.mini)
  const others = list.filter((sr) => !sr.mini && !drives(sr))
  const keep = new Set([...full.slice(-SCORED_RUNS), ...minis.slice(-2), ...others.slice(-3)].map((sr) => sr.id))
  const scored = list.filter((sr) => sr.id === situation.baseline_run_id || keep.has(sr.id))
  const out = await Promise.all(
    scored.map(async (sr) => {
      const rows = await runCaptures(supabase, sr.id)
      // Each with its outcome, worked out with the user's answers to "should the company have been named here?".
      const prompts = promptResults(promptRows, rows, brands, { ignored, gates })
      return {
        id: sr.id,
        seq: sr.seq,
        status: sr.status,
        legacy: sr.legacy,
        mini: Boolean(sr.mini),
        // The engines the Run asked when they were picked; null: every engine.
        engines: Array.isArray(sr.engines) ? sr.engines : null,
        started_at: sr.started_at,
        finished_at: sr.finished_at,
        unlabeled: unlabeled(rows, brands).reduce((a, x) => a + x.brands.length, 0),
        score: scoreRuns(rows, brands, settings.signal),
        // How far the company's own pages got over the whole Run.
        reach: reachOf(rows, brands),
        // The results persona by persona (prompt by prompt for earlier formats), measured the same way for every Run.
        prompts,
        rollup: rollup(prompts),
        // What ChatGPT searched over the whole Run, by theme and by kind.
        searchRecord: searchRecord(rows, brands, { ignored }),
        takeaway: sr.takeaway || '',
        // Google's figures for the top keywords, when they were looked up (`keywords` action).
        keywordFigures: sr.checks?.keywords?.items ? sr.checks.keywords : null,
        usage: sr.summary_usage || {},
      }
    })
  )
  return { situationId: situation.id, runs: out, gates, hasOwnBrand: brands.some((b) => b.is_own), intent: situation.intent || '', signal: settings.signal, realMove: settings.real_move_points }
}

/**
 * The user's answers to "should the company have been named here?" for a Scenario, one per persona. Before
 * migration 099 is applied the table does not exist: that reads as no answers, so the score still loads.
 */
async function scenarioGates(supabase, situationId) {
  const { data, error } = await supabase.from('fo_gates').select('persona, verdict, reason, decided_at').eq('situation_id', situationId)
  if (error && (error.code === '42P01' || error.code === 'PGRST205')) return []
  if (error) throw error
  return data || []
}

/* ---------- Step 5: the results, persona by persona ---------- */

async function runCaptures(supabase, scenarioRunId, cols = RUN_COLS) {
  const { data, error } = await supabase.from('fo_runs').select(cols).eq('scenario_run_id', scenarioRunId).limit(1000)
  if (error) throw error
  return data || []
}

/** The discovered brands the user set aside: shown where they are named, never treated as competitors. */
async function ignoredNames(supabase, companyId) {
  const { data, error } = await supabase.from('fo_ignored_brands').select('name').eq('company_id', companyId)
  if (error) throw error
  return (data || []).map((r) => r.name)
}

/** Every prompt a Scenario has had, archived ones too: an earlier Run is shown with the prompts it asked. */
async function scenarioPrompts(supabase, situationId) {
  const { data, error } = await supabase.from('fo_prompts').select('id, form, angle_no, angle, persona, style, prompt, sort, origin, created_at').eq('situation_id', situationId)
  if (error) throw error
  return data || []
}

/** Adds what one AI call used to the Run's record of step 5, so its real cost can be read later. */
async function addUsage(supabase, scenarioRunId, usage) {
  const month = new Date().toISOString().slice(0, 7)
  const { data } = await supabase.from('fo_scenario_runs').select('summary_usage').eq('id', scenarioRunId).maybeSingle()
  const u = data?.summary_usage || {}
  const next = {
    input_tokens: (u.input_tokens || 0) + (usage.input_tokens || 0),
    output_tokens: (u.output_tokens || 0) + (usage.output_tokens || 0),
    calls: (u.calls || 0) + (usage.calls || 0),
    pages_read: (u.pages_read || 0) + (usage.pages_read || 0),
    pages_rendered: (u.pages_rendered || 0) + (usage.pages_rendered || 0),
    pages_cost: round((u.pages_cost || 0) + (usage.pages_cost || 0)),
    serp_calls: (u.serp_calls || 0) + (usage.serp_calls || 0),
    serp_cost: round((u.serp_cost || 0) + (usage.serp_cost || 0)),
    ai_cost: round((u.ai_cost || 0) + (usage.ai_cost ?? aiCost(usage))),
    // What DataForSEO was paid outside the captures (rank checks, pages through a browser), by month: `monthSpend`
    // counts it against the monthly cap shared with Prompt Tests.
    paid_by_month: { ...(u.paid_by_month || {}), [month]: round((u.paid_by_month?.[month] || 0) + (usage.serp_cost || 0) + (usage.pages_cost || 0)) },
  }
  await supabase.from('fo_scenario_runs').update({ summary_usage: next, summary_at: now() }).eq('id', scenarioRunId)
}

/** A page the plain reader could not read is loaded once more through a real browser, by the scraping service. */
const fetchRendered = (url) => dfsCall('/v3/on_page/content_parsing/live', { task: { url, enable_javascript: true, enable_browser_rendering: true }, timeoutMs: 50_000 })

/**
 * Every capture of the company, all Scenarios, with only the pages it retrieved and cited: the record of the
 * company's own pages the app has seen. Read in requests of 1,000 rows (Supabase's cap), at most `maxRows`.
 */
async function pagesSeen(supabase, companyId, maxRows = 5000) {
  const rows = []
  for (let from = 0; from < maxRows; from += 1000) {
    const { data, error } = await supabase.from('fo_runs').select('search_results, cited').eq('company_id', companyId).eq('status', 'ok').order('ran_at', { ascending: false }).order('id').range(from, from + 999)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return rows
}

/** What the company has said it does not offer: the reasons of its "not ours" answers, every Scenario, each once. Before migration 099 there are none. */
async function notOffered(supabase, companyId) {
  const { data, error } = await supabase.from('fo_gates').select('reason, decided_at').eq('company_id', companyId).eq('verdict', 'not_ours').order('decided_at', { ascending: false }).limit(50)
  if (error && (error.code === '42P01' || error.code === 'PGRST205')) return []
  if (error) throw error
  return [...new Map((data || []).map((g) => String(g.reason || '').trim()).filter(Boolean).map((r) => [r.toLowerCase(), r])).values()].slice(0, 12)
}

/**
 * Takes one result's evidence off the company's open actions, before that result is written again. An open
 * action nothing else points to is removed; one that other prompts also led to keeps theirs. An action that is
 * done or dismissed is never touched: it keeps the prompt that led to it.
 */
async function clearActions(supabase, companyId, resultId) {
  // The filter is passed as JSON text: given an array, the client would write a Postgres array, which jsonb refuses.
  const { data, error } = await supabase.from('fo_actions').select('id, status, evidence, wip_at').eq('company_id', companyId).eq('status', 'open').contains('evidence', JSON.stringify([{ result_id: resultId }]))
  if (error) throw error
  for (const a of data || []) {
    const rest = (a.evidence || []).filter((e) => e.result_id !== resultId)
    // An action the user has started (WIP) is never removed by the engine: it keeps its evidence as it is.
    if (!rest.length && a.wip_at) continue
    const res = !rest.length ? await supabase.from('fo_actions').delete().eq('id', a.id) : await supabase.from('fo_actions').update({ evidence: rest, updated_at: now() }).eq('id', a.id)
    if (res.error) throw res.error
  }
}

/** The text of a page as the request showed it, kept out of what is stored. */
const hiddenPages = (rows) => rows.map((p) => ({ ...p, text: p.ok ? '(the page text, as read)' : '' }))

/**
 * The budget of one pass of a Scenario, kept on the Run (`fo_scenario_runs.checks.pass = { id, spent, started_at }`):
 * the page sends the pass id with every call of the pass; a call with another id starts a new pass. Every paid call
 * is reserved (its estimated cost added and written) before it is sent, and settled to its real cost after, so the
 * limit holds even when a request dies half way. Before migration 109 nothing can be kept on the Run: the page's
 * `passCost` stands in.
 */
async function openPass(supabase, run, settings, body) {
  const { checks, missing } = await loadChecks(supabase, run.id)
  const id = String(body.passId || '').trim().slice(0, 64) || randomUUID()
  const same = !missing && checks.pass?.id === id
  const spent = same ? Number(checks.pass.spent) || 0 : missing ? Math.max(0, Number(body.passCost) || 0) : 0
  const startedAt = same ? checks.pass.started_at : now()
  const budget = createBudget({ limit: settings.pass_budget, spent })
  let chain = Promise.resolve()
  const flush = () => {
    chain = chain.then(() => (missing ? null : saveChecks(supabase, run.id, { pass: { id, spent: budget.total, started_at: startedAt, updated_at: now() } }))).catch((err) => console.error('fan-out pass: not saved', err?.message || err))
    return chain
  }
  return {
    id, budget, checks, missing, flush,
    /** Reserves `est` for one paid call; false (and counted as skipped) when it does not fit. */
    async reserve(est, kind) {
      if (!budget.can(est)) return false
      budget.add(est, kind)
      await flush()
      return true
    },
    /** Replaces a reservation by the real cost (0 when the call failed: failed calls are not charged). */
    async settle(actual, est, kind) {
      budget.add((Number(actual) || 0) - est, kind)
      await flush()
    },
  }
}

/** A plain error for the page: nothing was saved for this persona. */
const readingFailed = (label) => new HttpError(`The AI reading of ${label || 'this persona'} failed this time. Nothing was saved for it: its earlier diagnosis is kept. Try again.`, 502)

/**
 * The diagnosis of one persona (spec sections 2 to 5): its ladder, and for each active rung the app's reasons (with the
 * checks they need: robots.txt, the rank check, Google and Bing data) and one AI reading for the reasons that compare
 * texts. Paid calls (rank checks, pages loaded through a browser, the AI) are reserved against the budget of the pass
 * (`openPass`) and, for DataForSEO, the monthly cap shared with Prompt Tests. Saved as `analysis.kind = 'diagnosis'`:
 * - when any AI call fails, nothing is saved (the earlier row stays) and a plain error is returned;
 * - when anything was skipped for the budget or the cap, it is saved with `incomplete: true` (not current: the next
 *   pass does it again; step 6 uses what it settled and keeps the entries it left unclear).
 */
async function diagnose(supabase, companyId, { run, situation, result, captures, brands, settings, ignored, body, save }) {
  const own = brands.find((b) => b.is_own)
  const domain = String((own.domains || [])[0] || '').toLowerCase().replace(/^www\./, '')
  const pass = await openPass(supabase, run, settings, body)
  const { budget, checks } = pass
  const [seenRows, sitemap, pt, monthSpent] = await Promise.all([pagesSeen(supabase, companyId), readSitemap(domain), loadSettings(supabase, companyId), monthSpend(supabase, companyId)])
  const inventory = ownInventory(seenRows, own, sitemap.urls)
  const ctx = personaContext(result, captures, brands, { ignored, inventory })
  const summary = personaSummary(result, captures, brands, { ignored })
  const active = ctx.ladder.active
  const factsBy = Object.fromEntries(active.map((k) => [k, rungFacts(ctx, k)]))
  const patch = {}
  const usage = { input_tokens: 0, output_tokens: 0, calls: 0, serp_calls: 0, serp_cost: 0, ai_cost: 0, pages_read: 0, pages_rendered: 0, pages_cost: 0 }
  // DataForSEO calls are also held to the monthly cap; what was skipped, and why, makes the diagnosis incomplete.
  let month = monthSpent
  const cap = Number(pt.monthly_cap || 0)
  const skips = { budget: 0, cap: 0 }
  const paidOk = async (est, kind) => {
    if (month + est > cap + 1e-9) { skips.cap += 1; return 'cap' }
    if (!(await pass.reserve(est, kind))) { skips.budget += 1; return 'budget' }
    month += est
    return ''
  }

  // The checks of "not retrieved" (robots.txt, the rank check of each search with a page of ours on its subject, the
  // Google / Bing data) run side by side with the page reads. Cached on the Run: a search checked before is not paid again.
  // Every search asking for options or about a topic is rank-checked: which page of ours is on its subject is the AI's
  // to say (reason S), after the check.
  const needs = list(factsBy.not_retrieved?.subject).filter((x) => list(factsBy.not_retrieved?.candidates).length)
  const checksTask = async () => {
    if (!needs.length) return { serp: {}, robots: checks.robots || null, signals: null }
    const robotsTask = (async () => {
      if (checks.robots && checks.robots.domain === domain) return checks.robots
      const got = await readPublicText(`https://${domain}/robots.txt`)
      const absent = !got.ok && /answered 40[34]|answered 410/.test(got.error || '')
      const robots = { domain, ok: got.ok || absent, groups: got.ok ? parseRobots(got.text) : absent ? [] : null, error: got.ok ? '' : got.error, at: now() }
      // A robots.txt that could not be read (not a 404) is used for this request only: the next one tries again.
      if (robots.ok) patch.robots = robots
      return robots
    })()
    const serp = {}
    const calls = []
    for (const x of needs) {
      const k = searchKey(x.query)
      const row = { query: x.query, ...(checks.serp?.[k] || {}) }
      for (const e of SERP_ENGINES) {
        if (row[e]?.ok && !staleRank(row[e])) continue
        // A stale check is never used, even when the new one cannot be paid for: it would say "not ranking".
        if (staleRank(row[e])) delete row[e]
        const no = await paidOk(SERP_ESTIMATE, 'serp')
        if (no) { row.over = no; continue }
        calls.push({ k, e, query: x.query })
      }
      serp[k] = row
    }
    const [robots, signals, got] = await Promise.all([
      robotsTask,
      freshSignals(supabase, companyId),
      Promise.all(calls.map(async (c) => ({ ...c, out: await rankCheck(dfsCall, c.e, c.query, own.domains || []) }))),
    ])
    for (const c of got) {
      await pass.settle(c.out.cost, SERP_ESTIMATE, 'serp')
      month += (Number(c.out.cost) || 0) - SERP_ESTIMATE
      usage.serp_calls += 1
      usage.serp_cost += Number(c.out.cost) || 0
      serp[c.k] = { ...serp[c.k], [c.e]: c.out, ...(c.out.ok ? {} : { error: c.out.error }) }
      if (SERP_ENGINES.every((e) => serp[c.k][e]?.ok)) delete serp[c.k].over
    }
    patch.serp = serp
    return { serp, robots, signals }
  }

  // The pages every active rung needs, each read once. A page that needs a browser costs money: reserved first, and
  // its text cached on the Run so a second pass does not pay again.
  const wanted = new Map()
  for (const k of active) for (const p of factsBy[k].pages) if (!wanted.has(urlKey(p.url))) wanted.set(urlKey(p.url), p.url)
  const cached = checks.pages || {}
  const pagesPatch = {}
  const rendered = async (url) => {
    const no = await paidOk(RENDER_ESTIMATE, 'render')
    if (no) return { ok: false, cost: 0, error: no === 'cap' ? 'monthly cap reached' : 'over budget' }
    const out = await fetchRendered(url)
    await pass.settle(out?.cost, RENDER_ESTIMATE, 'render')
    month += (Number(out?.cost) || 0) - RENDER_ESTIMATE
    return out
  }
  const readOne = async (key, url) => {
    const c = cached[key]
    if (c?.rendered && c.ok && c.text) return { url, ok: true, rendered: true, text: c.text, title: c.title || '', cost: 0, error: '' }
    const r = await readPageAny(url, rendered)
    if (r.rendered && r.ok) pagesPatch[key] = { ok: true, rendered: true, text: r.text, title: r.title || '', at: now() }
    return { ...r, url }
  }
  const [checked, readList] = await Promise.all([checksTask(), Promise.all([...wanted].map(async ([key, url]) => [key, await readOne(key, url)]))])
  const readBy = new Map(readList)
  const signals = checked.signals
  usage.pages_read = [...readBy.values()].filter((p) => p.ok).length
  usage.pages_rendered = [...readBy.values()].filter((p) => p.rendered).length
  usage.pages_cost = [...readBy.values()].reduce((a, p) => a + (Number(p.cost) || 0), 0)
  if (Object.keys(pagesPatch).length) patch.pages = pagesPatch
  if (Object.keys(patch).length) await saveChecks(supabase, run.id, patch).catch((err) => console.error('fan-out checks: not saved', err?.message || err))
  // What DataForSEO was paid is recorded now, so a later failure or a killed request still counts it.
  await addUsage(supabase, run.id, { serp_calls: usage.serp_calls, serp_cost: usage.serp_cost, pages_read: usage.pages_read, pages_rendered: usage.pages_rendered, pages_cost: usage.pages_cost, ai_cost: 0 })
  const allChecks = { ...checks, ...patch, robots: checked.robots || checks.robots, serp: { ...(checks.serp || {}), ...(patch.serp || {}) } }

  // The company's lessons so far (for the "why you win" reading of the top rung).
  let wins = []
  if (active.includes('top')) {
    const w = await supabase.from('fo_prompt_results').select('id, analysis, stats, fo_situations(code)').eq('company_id', companyId).eq('verdict', 'first').neq('scenario_run_id', run.id).order('updated_at', { ascending: false }).limit(60)
    wins = w.error ? [] : lessonBank(w.data)
  }

  // One AI reading per active rung, side by side; each reserved against the budget before it is sent. One that fails
  // fails the whole persona (below): nothing half-read is saved.
  const requests = []
  const aiCall = async (request, maxTokens) => {
    const est = aiEstimate(request, maxTokens)
    if (!(await pass.reserve(est, 'ai'))) return null
    try {
      const out = await askClaudeFull(request, maxTokens, { timeout: 90_000, maxRetries: 0 })
      await pass.settle(aiCost(out.usage), est, 'ai')
      Object.assign(usage, { input_tokens: usage.input_tokens + out.usage.input_tokens, output_tokens: usage.output_tokens + out.usage.output_tokens, calls: usage.calls + 1, ai_cost: usage.ai_cost + aiCost(out.usage) })
      return out
    } catch (err) {
      await pass.settle(0, est, 'ai')
      throw err
    }
  }
  const settled = await Promise.allSettled(active.map(async (k) => {
    const facts = factsBy[k]
    const read = facts.pages.map((p) => ({ ...p, ...(readBy.get(urlKey(p.url)) || { ok: false, text: '', error: 'not read' }), url: p.url, role: p.role }))
    let ai = null
    let lessons = []
    if (k === 'top') {
      const ownRead = read.filter((p) => p.role === 'own_works')
      const request = buildWorksPrompt({ result: topAsResult(result, ctx, facts), person: personLine(situation), pagesRead: ownRead, known: wins, template: settings.prompt_works })
      if (ownRead.some((p) => p.ok)) {
        const out = await aiCall(request, 1100)
        if (out) {
          lessons = parseWorks(out.text, { anyPageRead: true, known: wins }).lessons
          requests.push({ rung: k, request: buildWorksPrompt({ result: topAsResult(result, ctx, facts), person: personLine(situation), pagesRead: hiddenPages(ownRead), known: wins, template: settings.prompt_works }), reply: out.text })
        }
      }
    } else if (aiReasons(k).length && !openReasons(facts).length) {
      // Nothing left to ask: the reasons with no evidence are "unclear" by the app, and no call is made.
      ai = gapsAi(facts)
    } else if (aiReasons(k).length) {
      const request = buildDiagnosePrompt({ company: own.name, result, facts, pagesRead: read, template: settings.prompt_diagnose })
      const out = await aiCall(request, 3000)
      if (out) {
        ai = parseDiagnose(out.text, { rung: k, quotes: rungQuotes(facts), pagesRead: read, facts })
        requests.push({ rung: k, request: buildDiagnosePrompt({ company: own.name, result, facts, pagesRead: hiddenPages(read), template: settings.prompt_diagnose }), reply: out.text })
      } else ai = gapsAi(facts, 'Not read: over budget.')
    }
    const why = skips.cap && !skips.budget ? 'monthly cap reached' : skips.budget || budget.over ? 'over budget' : ''
    const app = appReasons(ctx, facts, { checks: allChecks, pagesRead: read, signals, ai, skipped: why })
    return [k, finishRung(facts, app, ai, { lessons, pagesRead: read })]
  }))
  const failed = settled.find((x) => x.status === 'rejected')
  if (failed) {
    await addUsage(supabase, run.id, { ...usage, serp_calls: 0, serp_cost: 0, pages_read: 0, pages_rendered: 0, pages_cost: 0 })
    console.error('fan-out diagnose: an AI reading failed', failed.reason?.message || failed.reason)
    throw readingFailed(result.label)
  }
  const rungs = Object.fromEntries(settled.map((x) => x.value))
  const incomplete = skips.budget + skips.cap > 0 || budget.over
  const analysis = { ...diagnosisRecord({ result, summary, rungs, outcome: result.outcome, gate: result.gate, cost: budget.used }), lessons: rungs.top?.lessons || [], checks_saved: !pass.missing, over_budget: budget.over, incomplete, skipped: { ...skips }, pass_id: pass.id }
  const pages = [...readBy.values()].map((p) => ({ url: p.url, ok: Boolean(p.ok), rendered: Boolean(p.rendered), error: p.error || '' }))
  const saved = await save({ how: [], pages, analysis, details: { request: requests.map((x) => `── ${x.rung} ──\n${x.request}`).join('\n\n'), reply: requests.map((x) => `── ${x.rung} ──\n${x.reply}`).join('\n\n'), at: now() } })
  await addUsage(supabase, run.id, { ...usage, serp_calls: 0, serp_cost: 0, pages_read: 0, pages_rendered: 0, pages_cost: 0 })
  await pass.flush()
  return { result: saved, actions: 0, cost: budget.used, passCost: budget.total, passId: pass.id, over: budget.over, incomplete, skipped: skips }
}

/**
 * Reads one result: a persona (its prompts together; `promptId` is the id the result is kept under), or one
 * prompt of an earlier format. The app has counted who is named and which pages were cited; here the cited pages
 * are read and the AI writes the estimate. Which reading a result gets is `readingKind`:
 * - diagnosis (a persona of a tracked company, unless no companies are named or the user said "not ours"): its
 *   ladder and, for each active rung, the reasons with their verdicts (`diagnose`). No action is written here: the
 *   recommendations are worked out in step 6, and a diagnosis never takes evidence off the company's list;
 * - works (an earlier prompt where the company is named most): what on its pages fits the prompt (lessons);
 * - gap (an earlier prompt with a clear gap): why each of them fits, what the company needs to have, which lessons from its
 *   own wins apply (often none), and the actions. Actions go to the company's list: articles and manual changes.
 * Where ChatGPT names no companies (or, for an earlier prompt, on a close call) there is nothing to read.
 */
export async function analyze(supabase, companyId, body) {
  const run = await loadScenarioRun(supabase, companyId, uuid(body.scenarioRunId, 'scenarioRunId'))
  // A mini run is not read: one answer a prompt puts every result on a rung of its own, and a paid reading of it
  // would say nothing.
  if (run.mini) throw new HttpError('A mini run is a quick look and is not read: with one answer a prompt there is nothing to diagnose. Run a full Run to read the pages.')
  if (!asksChatgpt(run)) throw new HttpError('This Run did not ask ChatGPT, and the reading is of ChatGPT\'s answers. Run a full Run that asks ChatGPT to read the pages.')
  const promptId = uuid(body.promptId, 'promptId')
  const situation = await loadSituation(supabase, companyId, run.situation_id)
  const [captures, brands, settings, promptRows, ignored, gates] = await Promise.all([runCaptures(supabase, run.id), loadBrands(supabase, companyId), loadFoSettings(supabase), scenarioPrompts(supabase, situation.id), ignoredNames(supabase, companyId), scenarioGates(supabase, situation.id)])
  // With the user's answers to "should the company have been named here?": a persona's reading is made for its outcome.
  const result = promptResults(promptRows, captures, brands, { ignored, gates }).find((r) => r.promptId === promptId)
  if (!result) throw new HttpError('This persona or prompt has no answers in this Run')
  if (!brands.some((b) => b.is_own)) throw new HttpError('No brand of this company is on the tracked list, so there is nothing to compare. Add it in AEO Playbook › Prompt Tests first.')
  // The result keeps its id when it is read again; a new one gets its id here, so its actions can point to it.
  const { data: before, error: beforeErr } = await supabase.from('fo_prompt_results').select('id').eq('scenario_run_id', run.id).eq('prompt_id', promptId).maybeSingle()
  if (beforeErr) throw beforeErr
  const resultId = before?.id || randomUUID()
  const base = { id: resultId, company_id: companyId, situation_id: situation.id, scenario_run_id: run.id, prompt_id: promptId, verdict: result.verdict, stats: result, updated_at: now() }
  // A persona's reading records the outcome it was made for; it counts only while the persona keeps that outcome.
  const made = result.persona && result.outcome ? { outcome: result.outcome } : {}
  // Nothing is written until the reading is complete: a reading that fails leaves the earlier one, and its actions, as they were.
  // An earlier-format reading first takes this result's earlier evidence off the company's open actions. A persona's
  // diagnosis does not: the recommendations of step 6 own the list, and take off what they no longer make.
  const save = async (row) => {
    if (!result.persona) await clearActions(supabase, companyId, resultId)
    const res = await supabase.from('fo_prompt_results').upsert({ ...base, ...row }, { onConflict: 'scenario_run_id,prompt_id' }).select('*').single()
    if (res.error) throw res.error
    // A new Run marks the results and the actions out of date, because they were read on the Run before. Reading
    // the new Run is what brings them up to date, so the mark comes off here.
    if (['topics', 'push'].includes(situation.stale_from)) {
      // The latest full Run: a mini run made since does not make this reading an old one.
      const latest = await supabase.from('fo_scenario_runs').select('id, mini, engines').eq('situation_id', situation.id).order('seq', { ascending: false }).limit(30)
      if (!latest.error && (latest.data || []).find(drives)?.id === run.id) {
        const cleared = await supabase.from('fo_situations').update({ stale_from: '' }).eq('id', situation.id).in('stale_from', ['topics', 'push'])
        if (!cleared.error) situation.stale_from = ''
      }
    }
    return res.data
  }
  const kind = readingKind(result)
  // Nothing to read where ChatGPT names no companies, or (an earlier prompt) where others lead by no more than chance produces.
  if (result.verdict === 'none' || (!result.persona && result.close)) return { result: await save({ how: [], pages: [], analysis: { ...made }, details: {} }), actions: 0 }
  // A persona the user marked "not ours": nothing to read; the row records the outcome it was saved for.
  if (!kind && result.persona) return { result: await save({ how: [], pages: [], analysis: { ...made, gate: result.gate?.verdict || '' }, details: {} }), actions: 0 }
  if (!kind) {
    if (result.verdict === 'first' && result.own && result.own.x < NAMED_MIN(result.runs)) throw new HttpError('The company is named in too few answers here to read as a win.')
    throw new HttpError('There is nothing to read for this result.')
  }

  // A persona: the diagnosis by rung (its own function; it reads the pages each rung needs and runs the checks).
  if (kind === 'diagnosis') return diagnose(supabase, companyId, { run, situation, result, captures, brands, settings, ignored, body, save })

  const wanted = pagesToRead(result, settings.pages_per_prompt)
  const read = await Promise.all(wanted.map(async (p) => ({ ...p, ...(await readPageAny(p.url, fetchRendered)), url: p.url, domain: p.domain, title: p.title })))
  const pages = read.map(({ text: _text, cost: _cost, ...p }) => p)
  const pageUse = { pages_read: read.filter((p) => p.ok).length, pages_rendered: read.filter((p) => p.rendered).length, pages_cost: read.reduce((a, p) => a + (Number(p.cost) || 0), 0) }
  const person = personLine(situation)
  // The text of the pages that were read is not kept: only which pages, and the reply.
  const hidden = (rows) => rows.map((p) => ({ ...p, text: p.ok ? '(the page text, as read)' : '' }))

  // The company's lessons so far: offered to a prompt it loses, and reused by wording on a prompt it wins.
  const winsRes = await supabase.from('fo_prompt_results').select('id, analysis, stats, fo_situations(code)').eq('company_id', companyId).eq('verdict', 'first').neq('id', resultId).order('updated_at', { ascending: false }).limit(60)
  if (winsRes.error) throw winsRes.error
  const wins = lessonBank(winsRes.data)

  if (kind === 'works') {
    const request = buildWorksPrompt({ result, person, pagesRead: read, known: wins, template: settings.prompt_works })
    const { text, usage } = await askClaudeFull(request, 1100)
    const analysis = parseWorks(text, { anyPageRead: read.some((p) => p.ok), known: wins })
    const saved = await save({ how: [], pages, analysis: { ...analysis, ...made, v: READING_VERSION }, details: { request: buildWorksPrompt({ result, person, pagesRead: hidden(read), known: wins, template: settings.prompt_works }), reply: text, at: now() } })
    await addUsage(supabase, run.id, { ...usage, calls: 1, ...pageUse })
    return { result: saved, actions: 0 }
  }

  const how = howNamed(result, brands, read)
  const actionsRes = await supabase.from('fo_actions').select('id, type, title, page, evidence').eq('company_id', companyId).eq('status', 'open').order('created_at', { ascending: false }).limit(60)
  if (actionsRes.error) throw actionsRes.error
  // The actions the AI may point to: what will be on the list once this result's earlier evidence is taken off.
  const openActions = (actionsRes.data || [])
    .map((a) => ({ actionId: a.id, type: a.type, title: a.title, page: a.page || '', evidence: (a.evidence || []).filter((e) => e.result_id !== resultId) }))
    .filter((a) => a.evidence.length)
    .map((a, i) => ({ id: `a${i + 1}`, ...a }))
  const input = { result, person, how, wins, openActions, template: settings.prompt_gap }
  const request = buildGapPrompt({ ...input, pagesRead: read })
  const { text, usage } = await askClaudeFull(request, 2600)
  const analysis = parseGap(text, { result, how, wins, openActions, brandNames: allNames(brands) })
  const saved = await save({ how, pages, analysis: { rivals: analysis.rivals, need: analysis.need, fromWins: analysis.fromWins, ruledOut: analysis.ruledOut, ...made, v: READING_VERSION }, details: { request: buildGapPrompt({ ...input, pagesRead: hidden(read) }), reply: text, at: now() } })
  const evidence = { result_id: saved.id, situation_id: situation.id, scenario_run_id: run.id, prompt_id: promptId, code: situation.code, scenario: situation.title || '', prompt: result.label, named: `${result.own?.x ?? 0} of ${result.runs}`, at: now() }
  for (const a of analysis.actions) {
    const same = a.sameAs ? openActions.find((o) => o.actionId === a.sameAs) : null
    const res = same
      // The same action reached from another prompt: one entry on the list, with both as its evidence.
      ? await supabase.from('fo_actions').update({ evidence: [...same.evidence.filter((e) => e.result_id !== saved.id), evidence], updated_at: now() }).eq('id', same.actionId)
      : await supabase.from('fo_actions').insert({ company_id: companyId, type: a.type, title: a.title, what: a.what, why: a.why, searches: a.searches, cover: a.cover, angle: a.angle, page: a.page, evidence: [evidence] })
    if (res.error) throw res.error
    // Two actions of one reading that are both "the same as" one entry add this prompt to it once.
    if (same) same.evidence = [...same.evidence.filter((e) => e.result_id !== saved.id), evidence]
  }
  await addUsage(supabase, run.id, { ...usage, calls: 1, ...pageUse })
  return { result: saved, actions: analysis.actions.length }
}

/** Every row of the company's list, in a fixed order, read in pages of 1,000 (Supabase's cap): none is missed. */
async function companyActions(supabase, companyId) {
  const out = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('fo_actions').select('*').eq('company_id', companyId).order('created_at').order('id').range(from, from + 999)
    if (error) throw error
    out.push(...(data || []))
    if (!data || data.length < 1000) return out
  }
}

const UNIQUE = '23505'
/** A check constraint refused the row (`fo_actions_type_check` before migration 109). */
const CHECK = '23514'
/** The open entry with this key, as it is now. */
async function openByKey(supabase, companyId, key) {
  const { data, error } = await supabase.from('fo_actions').select('*').eq('company_id', companyId).eq('key', key).eq('status', 'open').limit(1).maybeSingle()
  if (error) throw error
  return data
}

/**
 * Applies the operations of one pass: merges and inserts first, removals last. Every merge and removal reads its row
 * again by id and is computed against what is there now (another pass may have written to it since). An insert that
 * meets an open entry with the same key (another pass wrote it meanwhile) merges into that entry instead. Stops at
 * the first error; the caller turns it into a plain message.
 */
export async function applyActionWrites(supabase, companyId, situationId, personaPromptIds, ops, at) {
  // A kind the database does not accept yet (its type check, before a migration is applied) is skipped and reported:
  // the other actions of the pass are still written.
  const refused = []
  const skip = (err, fresh) => {
    if (err?.code !== CHECK || !/fo_actions_type_check/.test(String(err?.message || '') + String(err?.details || ''))) return false
    refused.push({ key: fresh?.key || '', type: fresh?.type || '', title: fresh?.title || '' })
    return true
  }
  const mergeInto = async (row, fresh) => {
    // Only while it is still open: an entry the user closed between the read and this write is left as it is.
    const res = await supabase.from('fo_actions').update(mergeFresh(row, fresh, situationId, at)).eq('id', row.id).eq('company_id', companyId).eq('status', 'open')
    if (res.error && !skip(res.error, fresh)) throw res.error
  }
  for (const o of ops.filter((x) => x.op !== 'remove')) {
    if (o.op === 'merge') {
      const { data: row, error } = await supabase.from('fo_actions').select('*').eq('id', o.id).maybeSingle()
      if (error) throw error
      if (row?.status === 'open') await mergeInto(row, o.fresh)
      else if (!row && o.fresh.worded) await insertOne({ row: newRow(o.fresh, { companyId, situationId }), fresh: o.fresh })
      continue
    }
    await insertOne(o)
  }
  async function insertOne(o) {
    const res = await supabase.from('fo_actions').insert(o.row)
    if (!res.error) return
    if (skip(res.error, o.fresh)) return
    if (res.error.code !== UNIQUE) throw res.error
    const now = await openByKey(supabase, companyId, o.row.key)
    if (!now) throw res.error
    await mergeInto(now, o.fresh)
  }
  for (const o of ops.filter((x) => x.op === 'remove')) {
    const { data: row, error } = await supabase.from('fo_actions').select('*').eq('id', o.id).maybeSingle()
    if (error) throw error
    if (!row || row.status !== 'open') continue
    const patch = removeScenario(row, situationId, personaPromptIds, at)
    // An action the user has started (WIP) is never deleted by the engine.
    if (!patch && row.wip_at) continue
    const res = patch ? await supabase.from('fo_actions').update(patch).eq('id', row.id).eq('company_id', companyId).eq('status', 'open') : await supabase.from('fo_actions').delete().eq('id', row.id).eq('company_id', companyId).eq('status', 'open')
    if (res.error) throw res.error
  }
  return { refused }
}

/**
 * An action "write a new article" as a brief of AEO Generation: a group on the content map, the buyers' prompts as
 * its reader questions, and a draft brief (title, keyword, type, angle, outline) written from the searches, the
 * prompts and the pages ChatGPT cited. The user reads it, completes it and writes the article there: nothing is
 * written or scheduled here. Asked twice, it answers the brief it made the first time.
 */
async function actionBrief(supabase, companyId, body) {
  const id = uuid(body.actionId, 'actionId')
  const { data: action, error } = await supabase.from('fo_actions').select('*').eq('id', id).eq('company_id', companyId).maybeSingle()
  if (error) throw error
  if (!action) throw new HttpError('This action no longer exists. Reload the page.', 404)
  if (action.type !== 'new_article') throw new HttpError('Only an action to write a new article can be sent to AEO Generation.')
  if (action.status !== 'open') throw new HttpError('Reopen this action first.')
  const done = action.spec?.brief?.id
  if (done) {
    const { data: was } = await supabase.from('aeo_briefs').select('id, title, status').eq('id', done).eq('company_id', companyId).maybeSingle()
    if (was) return { brief: { ...action.spec.brief, title: was.title, status: was.status }, existed: true, actions: await companyActions(supabase, companyId) }
  }
  // Its brief was deleted in AEO Generation and its group is still on the content map: the new brief goes on that group.
  let keptGroup = null
  if (UUID_RE.test(String(action.spec?.brief?.group_id || ''))) {
    const { data: g0 } = await supabase.from('aeo_prompt_groups').select('id, code, pillar_id').eq('id', action.spec.brief.group_id).eq('company_id', companyId).maybeSingle()
    keptGroup = g0 || null
  }
  const [brands, settings, pillarsRes, groupsRes, promptsRes] = await Promise.all([
    loadBrands(supabase, companyId),
    loadFoSettings(supabase),
    supabase.from('aeo_pillars').select('*').eq('company_id', companyId).order('sort'),
    supabase.from('aeo_prompt_groups').select('id, code, name, pillar_id, status, live_slug, page_type').eq('company_id', companyId).limit(2000),
    supabase.from('aeo_prompts').select('code').eq('company_id', companyId).order('code', { ascending: false }).limit(1000),
  ])
  for (const r of [pillarsRes, groupsRes, promptsRes]) if (r.error) throw r.error
  const pillars = (pillarsRes.data || []).filter((p) => String(p.topic_name || '').trim())
  if (!pillars.length) throw new HttpError('This company has no pillar with a site topic name. Add one in AEO Playbook › Content Map first.')
  const own = brands.find((b) => b.is_own)
  if (!own) throw new HttpError('No brand of this company is on the tracked list. Add it in AEO Playbook › Prompt Tests first.')
  const groups = groupsRes.data || []

  // The buyers' prompts behind the action, word for word, and the Intent of its Scenarios.
  const evidence = Array.isArray(action.evidence) ? action.evidence : []
  const promptIds = [...new Set(evidence.map((e) => e.prompt_id).filter((x) => UUID_RE.test(String(x || ''))))].slice(0, 12)
  const situationIds = [...new Set(evidence.map((e) => e.situation_id).filter((x) => UUID_RE.test(String(x || ''))))].slice(0, 6)
  const [askedRes, sitRes] = await Promise.all([
    promptIds.length ? supabase.from('fo_prompts').select('id, prompt, persona').in('id', promptIds) : { data: [] },
    situationIds.length ? supabase.from('fo_situations').select('id, code, intent').in('id', situationIds).eq('company_id', companyId) : { data: [] },
  ])
  const questions = [...new Set((askedRes.data || []).map((p) => String(p.prompt || '').trim()).filter(Boolean))].slice(0, 6)
  const situations = sitRes.data || []
  const intent = situations.find((x) => x.intent === 'decision')?.intent || situations.find((x) => x.intent === 'comparison')?.intent || situations[0]?.intent || 'discovery'

  // The pages ChatGPT cited where the searches ran (the three cited most), and the company's home page, as read.
  const domain = String((own.domains || [])[0] || '').replace(/^www\./, '')
  const cited = (Array.isArray(action.spec?.winning_pages) ? action.spec.winning_pages : []).filter((p) => /^https?:\/\//.test(String(p?.url || ''))).slice(0, 3)
  const [home, ...citedRead] = await Promise.all([
    domain ? readPageAny(`https://${domain}/`, fetchRendered) : Promise.resolve({ ok: false, text: '' }),
    ...cited.map(async (p) => ({ url: p.url, runs: p.runs, ...(await readPageAny(p.url, fetchRendered)) })),
  ])
  const pillarFacts = pillars.map((p) => ({ code: p.code, name: p.name, topic_name: p.topic_name, articles: groups.filter((g) => g.pillar_id === p.id && g.status === 'live').map((g) => g.name) }))
  const request = buildBriefPrompt({ company: own.name, action, pillars: pillarFacts, questions, citedPages: citedRead.map((p) => ({ url: p.url, runs: p.runs, ok: p.ok, text: p.text })), home, template: settings.prompt_brief })
  const { text } = await askClaudeFull(request, 2500, { timeout: 150_000, maxRetries: 1 })
  const brief = parseBrief(text, { pillars })
  const pillar = (keptGroup && pillars.find((p) => p.id === keptGroup.pillar_id)) || pillars.find((p) => p.code === brief.pillarCode) || pillars[0]
  // Asked twice at once (two tabs, two people): the one that finished first stands.
  const { data: again } = await supabase.from('fo_actions').select('spec').eq('id', id).eq('company_id', companyId).maybeSingle()
  if (!again) throw new HttpError('This action was removed while its brief was being written. Reload the page.', 409)
  if (again.spec?.brief?.id && again.spec.brief.id !== done) return { brief: again.spec.brief, existed: true, actions: await companyActions(supabase, companyId) }

  // The group, its prompts, the brief. A code taken in the meantime is tried again; a brief that cannot be saved takes its group back.
  let made = null
  for (let attempt = 0; attempt < 3 && !made; attempt += 1) {
    const [g2, p2] = attempt ? await Promise.all([
      supabase.from('aeo_prompt_groups').select('id, code, name, pillar_id, status, live_slug, page_type').eq('company_id', companyId).limit(2000),
      supabase.from('aeo_prompts').select('code').eq('company_id', companyId).order('code', { ascending: false }).limit(1000),
    ]) : [groupsRes, promptsRes]
    const rows = briefRows({ companyId, action, brief, pillar, groups: g2.data || [], prompts: p2.data || [], questions, intent, codes: situations.map((x) => x.code).sort(), top: body.top === true })
    if (keptGroup) {
      const b0 = await supabase.from('aeo_briefs').insert({ ...rows.brief, group_id: keptGroup.id }).select('id, title, status').single()
      if (b0.error) throw b0.error
      made = { id: b0.data.id, group_id: keptGroup.id, group_code: keptGroup.code, pillar: pillar.name, title: b0.data.title, status: b0.data.status, at: now() }
      break
    }
    const g = await supabase.from('aeo_prompt_groups').insert(rows.group).select('id, code').single()
    if (g.error) { if (g.error.code === '23505') continue; throw g.error }
    const pr = await supabase.from('aeo_prompts').insert(rows.prompts.map((r) => ({ ...r, group_id: g.data.id })))
    const b = pr.error ? { error: pr.error } : await supabase.from('aeo_briefs').insert({ ...rows.brief, group_id: g.data.id }).select('id, title, status').single()
    if (b.error) {
      await supabase.from('aeo_prompts').delete().eq('group_id', g.data.id).eq('company_id', companyId)
      await supabase.from('aeo_prompt_groups').delete().eq('id', g.data.id).eq('company_id', companyId)
      if (b.error.code === '23505') continue
      throw b.error
    }
    made = { id: b.data.id, group_id: g.data.id, group_code: g.data.code, pillar: pillar.name, title: b.data.title, status: b.data.status, at: now() }
  }
  if (!made) throw new HttpError('The brief could not be saved: another one was being saved at the same moment. Try again.', 409)
  const { data: fresh } = await supabase.from('fo_actions').select('spec').eq('id', id).eq('company_id', companyId).maybeSingle()
  const upd = await supabase.from('fo_actions').update({ spec: { ...(fresh?.spec || action.spec || {}), brief: made }, updated_at: now() }).eq('id', id).eq('company_id', companyId).select('id')
  if (upd.error) throw upd.error
  if (!(upd.data || []).length) return { brief: made, existed: false, unlinked: true, actions: await companyActions(supabase, companyId) }
  return { brief: made, existed: false, actions: await companyActions(supabase, companyId) }
}

/**
 * Moves one action on the board: To Do ('open'), WIP ('wip'), Done ('done') or Dismissed ('dismissed'). WIP is an
 * open action with `wip_at` set, so the engine still merges into it. Reopening (to To Do or WIP) an entry whose key
 * already has an open entry does not make a second one: its evidence is merged into the open one, and it is left as
 * it was. "Keep watching" is never done.
 */
async function setActionStatus(supabase, companyId, body) {
  const id = uuid(body.actionId, 'actionId')
  const target = String(body.status || '')
  if (!['optional', 'open', 'wip', 'done', 'dismissed'].includes(target)) throw new HttpError('Unknown status')
  const status = target === 'wip' || target === 'optional' ? 'open' : target
  const { data: row, error } = await supabase.from('fo_actions').select('*').eq('id', id).eq('company_id', companyId).maybeSingle()
  if (error) throw new HttpError('This change could not be saved. Try again.', 500)
  if (!row) throw new HttpError('This action no longer exists. Reload the page.', 404)
  const wipNow = row.status === 'open' && Boolean(row.wip_at)
  // An optional recommendation waits under "Optional" until it is moved to To Do or WIP (accepted) or dismissed.
  const optional = Boolean(row.spec?.optional)
  if (target === 'optional' && !optional) throw new HttpError('Only an optional recommendation goes under Optional.')
  if (optional && row.status === 'open' && ['optional', 'open', 'wip'].includes(target) && ((target === 'optional') !== !row.spec?.accepted || (target === 'wip') !== wipNow)) {
    const at0 = now()
    const spec = { ...row.spec }
    if (target === 'optional') delete spec.accepted
    else spec.accepted = spec.accepted || at0
    const res = await supabase.from('fo_actions').update({ spec, wip_at: target === 'wip' ? row.wip_at || at0 : null, updated_at: at0 }).eq('id', id).eq('company_id', companyId).eq('status', 'open')
    if (res.error) throw new HttpError('This change could not be saved. Try again.', 500)
    return { merged: false, message: '', actions: await companyActions(supabase, companyId) }
  }
  if (row.status === status && wipNow === (target === 'wip')) return { merged: false, message: '', actions: await companyActions(supabase, companyId) }
  if (row.type === 'monitor' && status === 'done') throw new HttpError('This entry stays while you lead; dismiss it if you do not want it.')
  const at = now()
  const wip_at = target === 'wip' ? row.wip_at || at : null
  try {
    if (status === 'open' && row.key && row.status !== 'open') {
      // The same action can be worded a little differently (a search theme): look for an open entry that counts as
      // the same, not only one with this exact key.
      const { data: opens, error: openErr } = await supabase.from('fo_actions').select('*').eq('company_id', companyId).eq('status', 'open').not('key', 'is', null).limit(1000)
      if (openErr) throw openErr
      const other = (opens || []).find((o) => o.id !== row.id && sameKey(o.key, row.key)) || null
      if (other && other.id !== row.id) {
        const res = await supabase.from('fo_actions').update({ evidence: mergeEvidenceRows(other.evidence, row.evidence), updated_at: at }).eq('id', other.id).eq('company_id', companyId).eq('status', 'open')
        if (res.error) throw res.error
        return { merged: true, message: 'An open action for this already exists; it now carries this one\'s evidence.', actions: await companyActions(supabase, companyId) }
      }
    }
    const patch = { status, wip_at, done_at: status === 'done' ? (row.status === 'done' ? row.done_at : at) : null, updated_at: at }
    const res = await supabase.from('fo_actions').update(patch).eq('id', id).eq('company_id', companyId).eq('status', row.status)
    if (res.error?.code === UNIQUE) {
      // Another open entry with this key appeared meanwhile: merge into it the same way.
      const other = await openByKey(supabase, companyId, row.key)
      if (!other) throw res.error
      const again = await supabase.from('fo_actions').update({ evidence: mergeEvidenceRows(other.evidence, row.evidence), updated_at: at }).eq('id', other.id).eq('company_id', companyId).eq('status', 'open')
      if (again.error) throw again.error
      return { merged: true, message: 'An open action for this already exists; it now carries this one\'s evidence.', actions: await companyActions(supabase, companyId) }
    }
    if (res.error) throw res.error
    return { merged: false, message: '', actions: await companyActions(supabase, companyId) }
  } catch (err) {
    console.error('fan-out action status: failed', err?.message || err)
    throw new HttpError('This change could not be saved. Try again.', 500)
  }
}
/** Two lists of evidence as one, each piece once. */
const mergeEvidenceRows = (a, b) => [...new Map([...(a || []), ...(b || [])].map((e) => [`${e.situation_id}|${e.result_id}|${e.prompt_id}|${e.line || ''}`, e])).values()]

/**
 * The answers of the latest finished Run of every Scenario of the company (this Scenario's latest Run included), for
 * the low-risk rule's "winning pages". One request per Run, as the score does.
 */
async function latestRunsOfCompany(supabase, companyId, current) {
  // Full Runs only: a mini run (18 answers) in place of a Scenario's 90 would drop pages that are winning.
  const { data, error } = await supabase.from('fo_scenario_runs').select('id, situation_id, seq, mini, engines').eq('company_id', companyId).in('status', ['done', 'stopped']).order('seq', { ascending: false }).limit(2000)
  if (error) throw error
  const latest = new Map()
  for (const r of data || []) if (drives(r) && !latest.has(r.situation_id)) latest.set(r.situation_id, r)
  if (current && drives(current)) latest.set(current.situation_id, current)
  // Only what the winning pages need: no answer text.
  const runs = [...latest.values()].slice(0, 60)
  const groups = await Promise.all(runs.map(async (r) => ({ runs: await runCaptures(supabase, r.id, 'id, status, cited, mention_labels') })))
  // The guardrail between the engines (CEO, 2026-12-26): a page cited where Gemini recommends the company is winning
  // too, so an action worked out from ChatGPT's answers never rewrites it. Gemini's answers of the same Runs are read
  // the same way (the same columns, the same labels).
  const engine = await Promise.all(runs.map(async (r) => {
    const { data, error: e } = await supabase.from('fo_engine_runs').select('id, status, cited, mention_labels').eq('scenario_run_id', r.id).eq('status', 'ok').limit(400)
    // Only a missing table (the migration not applied) is passed over. Any other failure stops the pass: without
    // Gemini's wins a page could be rewritten that should not be.
    if (e && !/42P01|PGRST205|does not exist|schema cache/i.test(`${e.code || ''} ${e.message || ''}`)) throw e
    return { runs: e ? [] : data || [] }
  }))
  return [...groups, ...engine]
}

/**
 * Works out the actions of one Scenario from the current diagnoses of its latest Run: the app decides which
 * recommendations there are by fixed rules (`recommendCandidates`: one per reason with verdict yes on an active rung,
 * through the low-risk rule), one AI call per 4 words them (`prompt_actions`), within the budget of the pass
 * (`body.passCost`), and they are written to the company's list by key: the same action from another persona or
 * Scenario is one entry; an entry done or dismissed is never reopened or rewritten; this Scenario's evidence comes off
 * the open entries it no longer supports, and open actions of the earlier gap reading of its personas are removed.
 * Every persona that needs a reading must have a current one first: otherwise nothing is written and the answer says
 * which are missing.
 */
export async function writeActions(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  // The latest full Run: a mini run made since is a quick look and changes nothing here.
  const { data: lastRuns, error: runErr } = await supabase.from('fo_scenario_runs').select('*').eq('situation_id', situation.id).order('seq', { ascending: false }).limit(30)
  if (runErr) throw runErr
  const latest = (lastRuns || []).find(drives) || null
  if (!latest) throw new HttpError('Run the Scenario first (a full Run that asks ChatGPT: a mini run is too few answers to work out actions from).')
  if (latest.status === 'running') throw new HttpError('The latest Run of this Scenario is still running. Let it finish, or end it, and read the pages before working out the actions.')
  const [captures, brands, settings, promptRows, ignored, gates, readRes] = await Promise.all([
    runCaptures(supabase, latest.id),
    loadBrands(supabase, companyId),
    loadFoSettings(supabase),
    scenarioPrompts(supabase, situation.id),
    ignoredNames(supabase, companyId),
    scenarioGates(supabase, situation.id),
    supabase.from('fo_prompt_results').select('id, prompt_id, scenario_run_id, verdict, analysis, stats').eq('scenario_run_id', latest.id),
  ])
  if (readRes.error) throw readRes.error
  const own = brands.find((b) => b.is_own)
  if (!own) throw new HttpError('No brand of this company is on the tracked list, so there is nothing to compare. Add it in AEO Playbook › Prompt Tests first.')
  const results = promptResults(promptRows, captures, brands, { ignored, gates }).filter((r) => r.persona)
  if (!results.length) throw new HttpError('This Scenario has no persona results: actions are worked out for personas only. Earlier-format results keep their actions.')
  const readings = readRes.data || []
  const missing = readingsMissing(results, readings)
  if (missing.length) return { missing, actions: null }

  const pass = await openPass(supabase, latest, settings, body)
  const { budget } = pass
  const [seenRows, sitemap, offered, groups, signals, pillarsRes] = await Promise.all([
    pagesSeen(supabase, companyId),
    readSitemap((own.domains || [])[0]),
    notOffered(supabase, companyId),
    latestRunsOfCompany(supabase, companyId, latest),
    freshSignals(supabase, companyId),
    supabase.from('aeo_pillars').select('code, name, topic_name').eq('company_id', companyId).limit(200),
  ])
  const inventory = ownInventory(seenRows, own, sitemap.urls)
  const at = now()
  const existing = await companyActions(supabase, companyId)
  // The low-risk rule: pages cited where the company is recommended in the latest Run of any Scenario are winning;
  // pages with Google traffic over the thresholds are not modified either.
  // Without Google data (not connected, or not readable now), no page is modified: `riskOf` says 'unknown'.
  const risk = { winning: winningPages(groups, brands), traffic: signals?.traffic || null, clicks: settings.lowrisk_clicks, impressions: settings.lowrisk_impressions }
  const raw = recommendCandidates({ situation, runId: latest.id, results, readings, brands, inventory, risk, pillars: pillarsRes.error ? [] : pillarsRes.data || [], at })
  const candidates = prepareCandidates(raw)
  const worded = candidates.filter((c) => c.id)
  // What the company's own pages say it offers: its home page and each of its pages an action is aimed at, as read.
  const domain = String((own.domains || [])[0] || '').replace(/^www\./, '')
  const ownUrls = [...new Set([domain ? `https://${domain}/` : '', ...worded.map((c) => c.target?.url || ''), ...worded.flatMap((c) => list(c.spec?.proof_pages).slice(0, 1))].filter((u) => u && /^https?:\/\//.test(u)))]
    .filter((u) => { try { return ownsDomainOf(own, new URL(u).hostname) } catch { return false } })
    .slice(0, 6)
  let parsed = []
  let failedParts = 0
  let errorParts = 0
  let details = { request: '', reply: '', at }
  // What the pass left out, to say it exactly: own pages not loaded (budget / monthly cap), recommendations not worded.
  const leftOut = { budget: [], cap: [], unworded: 0 }
  if (worded.length) {
    const [pt, monthSpent] = await Promise.all([loadSettings(supabase, companyId), monthSpend(supabase, companyId)])
    let month = monthSpent
    const gated = async (url) => {
      if (month + RENDER_ESTIMATE > Number(pt.monthly_cap || 0) + 1e-9) { leftOut.cap.push(url); return { ok: false, cost: 0 } }
      if (!(await pass.reserve(RENDER_ESTIMATE, 'render'))) { leftOut.budget.push(url); return { ok: false, cost: 0 } }
      month += RENDER_ESTIMATE
      const out = await fetchRendered(url)
      await pass.settle(out?.cost, RENDER_ESTIMATE, 'render')
      return out
    }
    const read = await Promise.all(ownUrls.map(async (url, i) => ({ url, role: i === 0 && domain ? 'own_home' : 'own_target', ...(await readPageAny(url, gated)) })))
    const input = { company: own.name, situation, candidates, notOffered: offered, template: settings.prompt_actions }
    // The actions are worded a few at a time, the calls side by side: one long reply for ten or more actions was
    // cut off at its length limit or ran past its time limit, and then nothing at all was saved. A part that
    // fails leaves its actions unworded (an entry already on the list stays as it is); the others are saved.
    const pagesFull = read.map((p) => ({ url: p.url, role: p.role, ok: p.ok, text: p.text }))
    const parts = []
    for (let i = 0; i < worded.length; i += 4) parts.push(worded.slice(i, i + 4))
    const replies = await Promise.all(parts.map(async (part) => {
      const request = buildActionsPrompt({ ...input, candidates: part, ownPages: pagesFull })
      const est = aiEstimate(request, 3000)
      // Over the budget of the pass: this part is left unworded (an entry already on the list stays as it is).
      if (!(await pass.reserve(est, 'ai'))) { leftOut.unworded += part.length; return { text: '', usage: { input_tokens: 0, output_tokens: 0 }, parsed: [], error: 'over budget' } }
      try {
        const out = await askClaudeFull(request, 3000, { timeout: 150_000, maxRetries: 0 })
        await pass.settle(aiCost(out.usage), est, 'ai')
        return { text: out.text, usage: out.usage, parsed: parseActions(out.text, part), error: '' }
      } catch (err) {
        await pass.settle(0, est, 'ai')
        console.error('fan-out actions: one part could not be worded', err?.message || err)
        return { text: '', usage: { input_tokens: 0, output_tokens: 0 }, parsed: [], error: String(err?.message || err).slice(0, 300) }
      }
    }))
    failedParts = replies.filter((x) => x.error).length
    errorParts = replies.filter((x) => x.error && x.error !== 'over budget').length
    if (failedParts === replies.length) throw Object.assign(new Error(`no part could be worded: ${replies[0]?.error || ''}`), { plain: replies.every((x) => x.error === 'over budget') ? `The pass reached its budget ($${budget.limit}) before the actions could be worded. Nothing was changed.` : 'The actions could not be worded this time. Nothing was changed. Work them out again.' })
    parsed = replies.flatMap((x) => x.parsed)
    const text = replies.map((x, i) => `── part ${i + 1} of ${replies.length} ──\n${x.error ? `(failed: ${x.error})` : x.text}`).join('\n\n')
    const usage = replies.reduce((a, x) => ({ input_tokens: a.input_tokens + (x.usage?.input_tokens || 0), output_tokens: a.output_tokens + (x.usage?.output_tokens || 0) }), { input_tokens: 0, output_tokens: 0 })
    details = { request: buildActionsPrompt({ ...input, ownPages: read.map((p) => ({ url: p.url, role: p.role, ok: p.ok, text: p.ok ? '(the page text, as read)' : '' })) }), reply: text, at }
    await addUsage(supabase, latest.id, { ...usage, calls: replies.length, pages_read: read.filter((p) => p.ok).length, pages_rendered: read.filter((p) => p.rendered).length, pages_cost: read.reduce((a, p) => a + (Number(p.cost) || 0), 0) })
  }
  const finals = finalizeActions(candidates, parsed, { company: own.name })
  // Entries made before from a persona or rung this pass did not settle (incomplete, or a reason left unclear) are
  // kept: they count as still made, so they are not taken off.
  const kept = keptKeys(existing, readings, situation.id)
  const { ops } = planActionWrites({ companyId, finals, ruleKeys: [...ruleKeysOf(candidates), ...kept], existing, situationId: situation.id, personaPromptIds: promptRows.filter((p) => p.persona).map((p) => p.id) })
  let refused = []
  try {
    refused = (await applyActionWrites(supabase, companyId, situation.id, promptRows.filter((p) => p.persona).map((p) => p.id), ops, at)).refused
  } catch (err) {
    console.error('fan-out actions: write failed', err?.message || err)
    throw new HttpError('The actions could not be saved completely. Work them out again.', 500)
  }
  await saveSituation(supabase, situation.id, { details: { ...(situation.details || {}), actions: { ...details, kept: finals.length, failed_parts: failedParts, dropped: parsed.filter((p) => !p.keep).map((p) => ({ id: p.id, why: p.why })) } } })
  // A stopped Run is allowed; the page says how many of its answers the actions are from.
  const answers = captures.filter((r) => r.status === 'ok').length
  const planned = (Array.isArray(latest.prompt_ids) ? latest.prompt_ids.length : 0) * (latest.runs_per_prompt || 0)
  const partial = latest.status === 'stopped' ? { answers, of: planned } : null
  await pass.flush()
  const incomplete = results.filter((r) => readings.some((x) => x.prompt_id === r.promptId && x.analysis?.kind === 'diagnosis' && x.analysis.incomplete)).map((r) => r.label)
  const notes = [
    errorParts ? 'Some actions could not be worded this time and were left as they were. Work them out again to finish.' : '',
    refused.length ? `${refused.length === 1 ? 'One action was' : `${refused.length} actions were`} not saved: the database does not accept ${[...new Set(refused.map((x) => x.type))].join(' and ')} yet (${refused.map((x) => x.title || x.key).join('; ')}).` : '',
  ].filter(Boolean).join(' ')
  const overText = [
    leftOut.unworded ? `${leftOut.unworded} ${leftOut.unworded === 1 ? 'recommendation was' : 'recommendations were'} left unworded (an entry already on the list keeps its wording).` : '',
    leftOut.budget.length ? `Not loaded through a browser for the wording: ${leftOut.budget.join(', ')}.` : '',
    leftOut.cap.length ? `Monthly cap reached: not loaded through a browser: ${leftOut.cap.join(', ')}.` : '',
    incomplete.length ? `Diagnosed with something skipped for the budget or the monthly cap: ${incomplete.join(', ')} (done again on the next pass).` : '',
  ].filter(Boolean).join(' ')
  return { missing: [], actions: await companyActions(supabase, companyId), written: finals.filter((f) => f.worded).length, dropped: parsed.filter((p) => !p.keep).length, scenarioRunId: latest.id, partial, unworded: notes, refused, cost: budget.used, passCost: budget.total, passId: pass.id, over: budget.over || leftOut.cap.length > 0 || incomplete.length > 0, overText, budget: budget.limit }
}

/**
 * What ChatGPT searched across every Scenario of the company: the answers of the latest finished Run of each
 * Scenario, read together (one request a Run, as the score does), with the Scenarios each search ran in.
 */
/** The searches of the latest finished Run of every Scenario of the company, as one record, with those Runs. */
async function companyRecord(supabase, companyId) {
  const [{ data: sits, error: sitErr }, brands, ignored] = await Promise.all([
    supabase.from('fo_situations').select('id, code').eq('company_id', companyId).limit(500),
    loadBrands(supabase, companyId),
    ignoredNames(supabase, companyId),
  ])
  if (sitErr) throw sitErr
  const { data: finished, error: runErr } = await supabase.from('fo_scenario_runs').select('id, situation_id, seq, finished_at, mini, engines').eq('company_id', companyId).in('status', ['done', 'stopped']).order('seq', { ascending: false }).limit(2000)
  if (runErr) throw runErr
  const latest = new Map()
  // The latest full Run of each Scenario: a mini run is a quick look, not a measurement to rank keywords by.
  for (const r of finished || []) if (drives(r) && !latest.has(r.situation_id)) latest.set(r.situation_id, r)
  const scenarios = (sits || []).filter((x) => latest.has(x.id))
  const groups = await Promise.all(scenarios.map(async (x) => ({ code: x.code, runId: latest.get(x.id).id, finishedAt: latest.get(x.id).finished_at || '', runs: await runCaptures(supabase, latest.get(x.id).id) })))
  groups.sort((a, b) => String(a.code).localeCompare(String(b.code)))
  return { rec: companySearches(groups, brands, { ignored }), groups }
}

async function searches(supabase, companyId) {
  const { rec, groups } = await companyRecord(supabase, companyId)
  return { ...rec, runs: groups.map((g) => ({ code: g.code, runId: g.runId, answers: g.runs.filter((r) => r.status === 'ok').length })) }
}

const noTable = (error) => Boolean(error) && (error.code === '42P01' || error.code === 'PGRST205')

/**
 * Google's figures on file for a company: those kept per keyword (`fo_keyword_figures`, migration 112) over those
 * looked up in step 5 for the Runs on the list (`checks.keywords`); of two, the newer. Without the table
 * (before the migration) nothing can be kept, so no lookup is made.
 */
async function figuresOnFile(supabase, companyId, runIds) {
  const items = {}
  const when = {}
  let at = ''
  // The newer figures of a keyword win, wherever they were looked up.
  const put = (key, figures, date) => {
    const d = String(date || '')
    if (key in items && d < when[key]) return
    items[key] = figures || {}
    when[key] = d
    if (d > at) at = d
  }
  if (runIds.length) {
    const { data } = await supabase.from('fo_scenario_runs').select('id, checks').in('id', runIds)
    for (const r of data || []) for (const [k, f] of Object.entries(r.checks?.keywords?.items || {})) put(k, f, r.checks.keywords.at)
  }
  const { data, error } = await supabase.from('fo_keyword_figures').select('keyword, figures, looked_at').eq('company_id', companyId).limit(1000)
  if (error && !noTable(error)) throw error
  for (const r of data || []) put(r.keyword, r.figures, r.looked_at)
  return { items, at, missingTable: noTable(error) }
}

/**
 * "Keywords to promote": the keywords of every Scenario's latest finished Run together, ranked by impact (the gap
 * in ChatGPT's searches, the Scenarios it runs in, Google's volume and difficulty). With `lookup`, the wordings
 * with no figures on file are looked up in one paid call (all of them again with `again`), kept per keyword and
 * counted against the monthly cap on the newest of those Runs.
 */
export async function companyKeywordList(supabase, companyId, body = {}, lookup = (task) => dfsCall(OVERVIEW_PATH, { task, timeoutMs: 60_000 })) {
  const { rec, groups } = await companyRecord(supabase, companyId)
  const file = await figuresOnFile(supabase, companyId, groups.map((g) => g.runId))
  const answer = (extra = {}) => {
    const rows = companyKeywords(rec, file.items)
    return { rows, scenarios: rec.scenarios, answers: rec.n, hasOwn: rec.hasOwn, lookedAt: file.at, toLookUp: lookupMissing(rows, file.items).length, ...extra }
  }
  if (body.lookup !== true) return answer()
  const listed = companyKeywords(rec, file.items)
  const words = body.again === true ? lookupList(listed) : lookupMissing(listed, file.items)
  if (!words.length) return answer({ paid: 0 })
  // Nowhere to keep the figures: every click would pay again.
  if (file.missingTable) throw new HttpError('The figures cannot be kept yet (migration 112 is not applied), so nothing was looked up.', 500)
  const [pt, spent] = await Promise.all([loadSettings(supabase, companyId), monthSpend(supabase, companyId)])
  if (spent + OVERVIEW_ESTIMATE > Number(pt.monthly_cap)) return answer({ capReached: true, monthSpent: spent, cap: pt.monthly_cap })
  const res = await lookup({ keywords: words, location_code: 2840, language_code: 'en' })
  const cost = Number(res?.cost) || 0
  // The cost is recorded on the newest Run of the list: `monthSpend` reads paid lookups from the Runs.
  const newest = [...groups].sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))[0]
  if (cost && newest) await addUsage(supabase, newest.runId, { serp_calls: 1, serp_cost: cost, ai_cost: 0 })
  if (!res?.ok) throw new HttpError(`The figures could not be looked up: ${String(res?.error || 'no reply').slice(0, 200)}`, 502)
  const found = readOverview(res.result)
  const at = now()
  // A wording Google has nothing for is kept too (as {}), so it is not asked, and paid for, on every visit.
  const fresh = Object.fromEntries(words.map((w) => [w, found[kwKey(w)] || {}]))
  const save = await supabase.from('fo_keyword_figures').upsert(words.map((w) => ({ company_id: companyId, keyword: w, figures: fresh[w], looked_at: at })), { onConflict: 'company_id,keyword' })
  if (save.error && !noTable(save.error)) throw save.error
  Object.assign(file.items, fresh)
  file.at = at
  return answer({ paid: round(cost), asked: words.length, saved: !save.error })
}

/* ---------- The scale: every Scenario by % Named, and a new one written for a spot between two ---------- */

/** Only what "Mentioned" needs: no searches, no pages. */
/** A Run places its Scenario on the scale from this many answers. */
const SCALE_MIN_ANSWERS = 30
const SCALE_COLS = 'id, status, prompt_form, answer, brand_entities, raw_entities:raw->brand_entities, mention_labels'

/**
 * Every Scenario of the company with the share of answers that name the company in its latest finished Run,
 * measured now from the stored answers and today's brand list (the same "Mentioned" as the % Named chart).
 */
async function scaleOf(supabase, companyId) {
  const [{ data: sits, error: sitErr }, { data: finished, error: runErr }, brands, settings] = await Promise.all([
    supabase.from('fo_situations').select('id, code, title, description, intent, comments, who, trigger_event, goal, stage, scale:details->scale').eq('company_id', companyId).order('created_at', { ascending: false }).limit(80),
    // Full Runs only: a mini run (one answer a prompt) does not place a Scenario on the scale.
    supabase.from('fo_scenario_runs').select('id, situation_id, seq, started_at, finished_at, mini, engines').eq('company_id', companyId).in('status', ['done', 'stopped']).order('seq', { ascending: false }).limit(2000).then((r) => ({ ...r, data: (r.data || []).filter(drives) })),
    loadBrands(supabase, companyId),
    loadFoSettings(supabase),
  ])
  if (sitErr) throw sitErr
  if (runErr) throw runErr
  // Newest first, three at most per Scenario: a Run stopped before enough answers returned does not place (or
  // displace) its Scenario; the Run before it does.
  const recent = new Map()
  for (const r of finished || []) {
    const of = recent.get(r.situation_id) || []
    if (of.length < 3) recent.set(r.situation_id, [...of, r])
  }
  const hasOwnBrand = brands.some((b) => b.is_own)
  const scores = {}
  if (hasOwnBrand) {
    await Promise.all((sits || []).filter((x) => recent.has(x.id)).map(async (x) => {
      for (const r of recent.get(x.id)) {
        const sc = scoreRuns(await runCaptures(supabase, r.id, SCALE_COLS), brands, settings.signal)
        if (sc.runs >= SCALE_MIN_ANSWERS && sc.own?.mentioned) { scores[x.id] = { ...sc.own.mentioned, seq: r.seq, at: r.finished_at || r.started_at }; break }
      }
    }))
  }
  return { rows: sits || [], ...scalePoints(sits || [], scores), hasOwnBrand, brands, settings }
}

async function scale(supabase, companyId) {
  const { points, unplaced, hasOwnBrand } = await scaleOf(supabase, companyId)
  return { points, unplaced, hasOwnBrand, range: openRange(points) }
}

/**
 * A Situation and an Intent for a spot on the scale, written from its two neighbors (the nearest measured
 * Scenario on each side). Nothing is saved: it fills the form of a new Scenario. No brand name goes to the AI.
 */
async function between(supabase, companyId, body) {
  const { rows, points, brands, settings } = await scaleOf(supabase, companyId)
  const spot = aimAt(points, body.target)
  if (!spot) throw new HttpError('Pick a spot between two Scenarios that have been run and are at least 10 points apart.')
  const row = (p) => ({ ...rows.find((r) => r.id === p.id), ...p })
  const aim = { ...spot, lower: row(spot.lower), upper: row(spot.upper) }
  const names = allNames(brands)
  const request = buildBetweenPrompt({ aim, bank: rows.filter((r) => r.id !== aim.lower.id && r.id !== aim.upper.id), settings, names })
  let reply = ''
  let written
  try {
    reply = await askClaude(request, 1500, { timeout: 90_000, maxRetries: 1 })
    written = parseBetween(reply, { aim, names })
  } catch (err) {
    if (err instanceof HttpError) throw err
    console.error('fan-out between', err?.message || err)
    throw new HttpError('The Situation could not be written for this spot. Try again.', 502)
  }
  const side = (p) => ({ id: p.id, code: p.code, title: p.title, intent: p.intent, pct: p.pct, x: p.x, n: p.n })
  return { ...written, aim: { target: aim.target, spot: aim.spot, lower: side(spot.lower), upper: side(spot.upper) }, record: aimRecord(aim, written, now()), details: { request, reply, at: now() } }
}

/**
 * Google's figures (volume, difficulty, cost per click, intent) for the top keywords of a Run: one paid lookup for
 * the whole list, kept on the Run (`checks.keywords`) and counted against the monthly cap. Asked again without
 * `again`, it answers what is kept and pays nothing.
 */
export async function keywordFigures(supabase, companyId, body, lookup = (task) => dfsCall(OVERVIEW_PATH, { task, timeoutMs: 60_000 })) {
  const run = await loadScenarioRun(supabase, companyId, uuid(body.scenarioRunId, 'scenarioRunId'))
  const kept = (await loadChecks(supabase, run.id)).checks?.keywords
  if (kept?.items && body.again !== true) return { figures: kept, existed: true }
  const [captures, brands, ignored, pt, spent] = await Promise.all([runCaptures(supabase, run.id), loadBrands(supabase, companyId), ignoredNames(supabase, companyId), loadSettings(supabase, companyId), monthSpend(supabase, companyId)])
  const words = lookupList(topKeywords(searchRecord(captures, brands, { ignored })))
  if (!words.length) throw new HttpError('This Run has no keyword to look up.')
  if (spent + OVERVIEW_ESTIMATE > Number(pt.monthly_cap)) return { capReached: true, monthSpent: spent, cap: pt.monthly_cap }
  const res = await lookup({ keywords: words, location_code: 2840, language_code: 'en' })
  const cost = Number(res?.cost) || 0
  if (cost) await addUsage(supabase, run.id, { serp_calls: 1, serp_cost: cost, ai_cost: 0 })
  if (!res?.ok) throw new HttpError(`The figures could not be looked up: ${String(res?.error || 'no reply').slice(0, 200)}`, 502)
  const figures = { at: now(), cost: round(cost), asked: words.length, items: readOverview(res.result) }
  // Replaced whole (`saveChecks` would merge the old items into the new).
  const cur = await loadChecks(supabase, run.id)
  const saved = cur.missing ? false : !(await supabase.from('fo_scenario_runs').update({ checks: { ...cur.checks, keywords: figures } }).eq('id', run.id)).error
  return { figures, existed: false, saved }
}

/** The three-sentence takeaway. The AI writes it; it may only point to numbers the app calculated, and that is checked. */
async function takeaway(supabase, companyId, body) {
  const run = await loadScenarioRun(supabase, companyId, uuid(body.scenarioRunId, 'scenarioRunId'))
  const [captures, brands, settings, promptRows, ignored, gates] = await Promise.all([runCaptures(supabase, run.id), loadBrands(supabase, companyId), loadFoSettings(supabase), scenarioPrompts(supabase, run.situation_id), ignoredNames(supabase, companyId), scenarioGates(supabase, run.situation_id)])
  const s = scoreRuns(captures, brands, settings.signal)
  if (!s.runs) throw new HttpError('No run has returned yet')
  // Personas are counted by outcome, with the user's answers to "should the company have been named here?".
  const results = promptResults(promptRows, captures, brands, { ignored, gates })
  const facts = takeawayFacts(s, results)
  let text = ''
  let written = 'app'
  try {
    const out = await askClaudeFull(settings.prompt_takeaway.replace('{facts}', facts.map((f) => `- ${f}`).join('\n')), 400)
    const candidate = String(parseJsonReply(out.text).takeaway || '').trim().slice(0, 700)
    await addUsage(supabase, run.id, { ...out.usage, calls: 1 })
    if (candidate && takeawayOk(candidate, facts, [...allNames(brands), ...results.flatMap((r) => r.ranking.map((x) => x.name))])) {
      text = candidate
      written = 'ai'
    }
  } catch {
    // falls back to the app's own sentence below
  }
  if (!text) text = plainTakeaway(s, results)
  const res = await supabase.from('fo_scenario_runs').update({ takeaway: text, summary_at: now() }).eq('id', run.id)
  if (res.error) throw res.error
  return { takeaway: text, written }
}

export async function handleFanOut(req, res) {
  if (handleOptions(req, res, 'POST, OPTIONS')) return
  try {
    const { supabase } = await requireAuth(req)
    if (req.method !== 'POST') throw new HttpError('Unknown action', 404)
    const url = new URL(req.url || '/', 'http://localhost')
    const body = parseBody(req)
    const action = String(url.searchParams.get('action') || body.action || '')
    const companyId = uuid(body.companyId, 'companyId')
    if (action === 'check') return json(res, 200, await check(supabase, companyId, body))
    if (action === 'review') return json(res, 200, await review(supabase, companyId, body))
    if (action === 'personas') return json(res, 200, await personas(supabase, companyId, body))
    if (action === 'prompts') return json(res, 200, await prompts(supabase, companyId, body))
    if (action === 'start_run') return json(res, 200, await startRun(supabase, companyId, body))
    if (action === 'run') return json(res, 200, await run(supabase, companyId, body))
    if (action === 'finish_run') return json(res, 200, await finishRun(supabase, companyId, body))
    if (action === 'label') return json(res, 200, await label(supabase, companyId, body))
    if (action === 'analyze') return json(res, 200, await analyze(supabase, companyId, body))
    // The list of actions: a database or AI error is never shown as it is, only in plain words.
    const plain = (msg) => async (err) => {
      // What went wrong is kept with the Scenario, so that a failure can be looked into afterwards.
      if (action === 'actions' && UUID_RE.test(String(body.situationId || ''))) {
        try {
          const { data } = await supabase.from('fo_situations').select('details').eq('id', body.situationId).eq('company_id', companyId).maybeSingle()
          if (data) await supabase.from('fo_situations').update({ details: { ...(data.details || {}), actions_error: { at: new Date().toISOString(), message: String(err?.message || err).slice(0, 500), where: String(err?.stack || '').split('\n').slice(1, 4).join(' | ').slice(0, 600) } } }).eq('id', body.situationId).eq('company_id', companyId)
        } catch { /* recording the failure must never hide it */ }
      }
      if (err?.plain) throw new HttpError(err.plain, 500)
      if (err instanceof HttpError) throw err; console.error('fan-out', action, err?.message || err); throw new HttpError(msg, 500) }
    if (action === 'actions') return json(res, 200, await writeActions(supabase, companyId, body).catch(plain('The actions could not be worked out. Try again.')))
    if (action === 'action_brief') return json(res, 200, await actionBrief(supabase, companyId, body).catch(plain('The brief could not be made. Try again.')))
    // An action "upgrade an existing article" as additions reviewed in AEO Generation, then a pull request on the site.
    // A refusal said in plain words is logged too: it is the only trace of why a click made nothing.
    const said = (err) => { if (err instanceof ModifyError) { console.warn('fan-out', action, err.status, String(body.actionId || body.modificationId || ''), err.message); throw new HttpError(err.message, err.status) } throw err }
    const modifyDeps = { ask: askClaudeFull, readPage: (u) => readPageAny(u, fetchRendered), companyActions, loadBrands, loadSettings: loadFoSettings }
    if (action === 'action_modify') return json(res, 200, await actionModify(supabase, companyId, body, modifyDeps).catch(said).catch(plain('The additions could not be written. Try again.')))
    if (action === 'modification_send') return json(res, 200, await modificationSend(supabase, companyId, body).catch(said).catch(plain('The additions could not be sent. Try again.')))
    if (action === 'modification_publish') return json(res, 200, await modificationPublish(supabase, companyId, body).catch(said).catch(plain('The additions could not be published. Try again.')))
    if (action === 'modification_discard') return json(res, 200, await modificationDiscard(supabase, companyId, body).catch(said).catch(plain('This change could not be saved. Try again.')))
    if (action === 'action_status') return json(res, 200, await setActionStatus(supabase, companyId, body).catch(plain('This change could not be saved. Try again.')))
    if (action === 'takeaway') return json(res, 200, await takeaway(supabase, companyId, body))
    if (action === 'score') return json(res, 200, await score(supabase, companyId, body))
    if (action === 'keywords') return json(res, 200, await keywordFigures(supabase, companyId, body))
    if (action === 'searches') return json(res, 200, await searches(supabase, companyId))
    if (action === 'company_keywords') return json(res, 200, await companyKeywordList(supabase, companyId, body))
    if (action === 'scale') return json(res, 200, await scale(supabase, companyId))
    if (action === 'between') return json(res, 200, await between(supabase, companyId, body))
    // The Gemini pilot (lib/fan-out/pilot.js): the prompts of one Scenario, once each, on the app and on the API.
    // A second engine in a Run (lib/fan-out/engines.js): the Gemini app's answers, then the likely searches.
    // % Named by engine for the Runs the chart shows (ChatGPT's own share comes with the score).
    if (action === 'engine_trend') {
      const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
      return json(res, 200, { runs: await engineTrend(supabase, companyId, situation.id, list(body.runIds).slice(0, 12).map((id) => uuid(id, 'runIds'))) })
    }
    if (action === 'engine_status' || action === 'engine_step' || action === 'engine_summary' || action === 'engine_label') {
      const run = await loadScenarioRun(supabase, companyId, uuid(body.scenarioRunId, 'scenarioRunId'))
      // `engine`: gemini (the default) or ai_mode. Each has its own rows; the labels are of the Run's engine rows.
      const engine = engineOf(body.engine)
      if (action === 'engine_status') return json(res, 200, await engineStatus(supabase, companyId, run, engine))
      if (action === 'engine_summary') return json(res, 200, await engineSummary(supabase, companyId, run, engine))
      // How each brand is named in Gemini's answers: the labeling of ChatGPT's answers, on the engine's table.
      if (action === 'engine_label') return json(res, 200, { labels: await labelMentions(supabase, companyId, run.id, 'fo_engine_runs') })
      // A Run that does not ask ChatGPT is open while its engines are asked.
      if (run.status === 'running' && asksChatgpt(run)) throw new HttpError(`The Run is still asking ChatGPT. Ask ${ENGINE_DEFS[engine].label} when it has finished.`)
      const work = { captures: list(body.captures).slice(0, 8), searches: list(body.searches).slice(0, 12), serps: list(body.serps).slice(0, 12) }
      // Paid like every other capture: held to the company's monthly cap (the spend of this engine is counted in it).
      const [engineSettings, spent] = await Promise.all([loadSettings(supabase, companyId), monthSpend(supabase, companyId)])
      if (spent + Math.min(work.captures.length, CAPTURE_STEP) * APP_UNIT_COST + (work.captures.length ? 0 : Math.min(work.serps.length, SERP_STEP) * ENGINE_SERP_COST) > engineSettings.monthly_cap + 1e-9) throw new HttpError(`The monthly cap is reached: ${ENGINE_DEFS[engine].label} cannot be asked this month.`)
      return json(res, 200, await engineStep(supabase, companyId, run, work, { dfsCall, fetch, geminiKey: process.env.GEMINI_API_KEY, settings: engineSettings }, engine))
    }
    if (action === 'pilot_status' || action === 'pilot_step' || action === 'pilot_serp') {
      const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
      const set = Object.hasOwn(PILOT_SETS, String(body.set)) ? String(body.set) : 'gemini'
      if (action === 'pilot_status') return json(res, 200, await pilotStatus(supabase, companyId, situation, set))
      // The app captures and the Google checks are paid: held to the company's monthly cap like every other capture.
      const [pilotSettings, spent] = await Promise.all([loadSettings(supabase, companyId), monthSpend(supabase, companyId)])
      const capped = (est) => { if (spent + est > pilotSettings.monthly_cap + 1e-9) throw new HttpError('The monthly cap is reached: the pilot cannot run this month.') }
      if (action === 'pilot_serp') {
        const queries = list(body.queries).map((q) => String(q || '')).filter(Boolean).slice(0, 20)
        capped(queries.length * SERP_UNIT_COST)
        return json(res, 200, await pilotSerpStep(supabase, companyId, situation, queries, { dfsCall }, set))
      }
      const calls = list(body.calls).map((c) => ({ pilot: c?.pilot ? String(c.pilot) : undefined, promptId: uuid(c?.promptId, 'promptId'), engine: String(c?.engine || '') }))
      capped(calls.length * UNIT_COST)
      return json(res, 200, await pilotStep(supabase, companyId, situation, calls, { dfsCall, fetch, geminiKey: process.env.GEMINI_API_KEY, settings: pilotSettings }, set))
    }
    throw new HttpError('Unknown action', 404)
  } catch (err) {
    const status = err?.status || err?.statusCode || 500
    return json(res, status, { error: err?.message || 'Fan-Out request failed' })
  }
}
