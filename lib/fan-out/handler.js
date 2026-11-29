// HTTP entry for the Fan-Out Engine (api/fan-out.js).
// POST { action: structure | check | profile | persona | review | prompts | start_run | run | finish_run | label | score | analyze | takeaway, companyId, situationId, ... }.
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
import { READING_VERSION, buildGapPrompt, buildWorksPrompt, howNamed, lessonBank, pagesToRead, parseGap, parseWorks, plainTakeaway, promptResults, rollup, takeawayFacts, takeawayOk } from './results.js'
import { readPageAny } from './pages.js'
import {
  NEW_FORMS,
  RUN_STEP,
  anglesOf,
  buildProfilePrompt,
  parseProfile,
  hasProfile,
  buildReviewPrompt,
  parseReview,
  missingPairs,
  buildStructurePrompt,
  parseStructure,
  parseJsonReply,
  buildCheckPrompt,
  parseCheck,
  buildPersonaPrompt,
  parsePersona,
  isPersona,
  buildPromptsPrompt,
  parsePrompts,
  mergeSettings,
  missingFields,
  promptLabel,
  promptIssues,
  personLine,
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
const round = (n) => Math.round(Number(n || 0) * 10000) / 10000
const now = () => new Date().toISOString()

function extractText(blocks) {
  return (Array.isArray(blocks) ? blocks : []).filter((b) => b?.type === 'text' && b.text).map((b) => b.text).join('')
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
const askClaudeFull = (prompt, maxTokens) => askClaude(prompt, maxTokens, { full: true, timeout: 120_000, maxRetries: 1 })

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

function fieldsFrom(body) {
  const f = body.fields && typeof body.fields === 'object' ? body.fields : {}
  const text = (v, max) => String(v || '').trim().slice(0, max)
  return { who: text(f.who, 600), trigger_event: text(f.trigger_event, 600), goal: text(f.goal, 600), stage: text(f.stage, 20), comments: text(f.comments, 1500) }
}

/** A Run never changes under way: while one is open, the persona and the prompts cannot be rewritten. */
async function noOpenRun(supabase, situationId) {
  const { data, error } = await supabase.from('fo_scenario_runs').select('id').eq('situation_id', situationId).eq('status', 'running').limit(1)
  if (error) throw error
  if ((data || []).length) throw new HttpError('A Run of this Scenario is open. Continue it or end it first.')
}

/** Free text -> the Situation fields. Nothing is saved: the user reviews the fields first. */
async function structure(supabase, companyId, body) {
  const text = String(body.text || '').trim().slice(0, 4000)
  if (text.length < 20) throw new HttpError('Describe the situation in a sentence or two first')
  const settings = await loadFoSettings(supabase)
  const request = buildStructurePrompt({ text, settings })
  const reply = await askClaude(request, 700)
  return { ...parseStructure(reply), details: { request, reply, at: now() } }
}

/** A suggested name, and the saved Situations this one overlaps with. Nothing is saved. */
async function check(supabase, companyId, body) {
  const fields = fieldsFrom(body)
  const missing = missingFields(fields)
  if (missing.length) throw new HttpError(`Fill in ${missing.join(', ')} first`)
  const exclude = body.situationId ? uuid(body.situationId, 'situationId') : ''
  const [settings, { data: rows, error }] = await Promise.all([
    loadFoSettings(supabase),
    supabase.from('fo_situations').select('id, code, title, description, who, trigger_event, goal, stage').eq('company_id', companyId).order('created_at', { ascending: false }).limit(80),
  ])
  if (error) throw error
  const bank = (rows || []).filter((s) => s.id !== exclude)
  const request = buildCheckPrompt({ fields, bank, settings })
  const reply = await askClaude(request, 700)
  return { ...parseCheck(reply, bank), details: { request, reply, at: now() } }
}

async function loadProfile(supabase, companyId) {
  const { data, error } = await supabase.from('fo_buyer_profiles').select('*').eq('company_id', companyId).maybeSingle()
  if (error) throw error
  return data
}

/**
 * Writes the company's buyer profile from its ICP and saves it, not yet approved. One per company: every persona
 * is built from it, so the ICP itself (which argues for the company) never reaches a persona or a prompt.
 * Returns null when the company has no ICP on file.
 */
async function writeProfile(supabase, companyId, names) {
  const { data: playbook, error } = await supabase.from('aeo_playbook').select('icp, icp_strategic_md').eq('company_id', companyId).maybeSingle()
  if (error) throw error
  if (!String(playbook?.icp_strategic_md || playbook?.icp || '').trim()) return null
  const settings = await loadFoSettings(supabase)
  const request = buildProfilePrompt({ icpMd: playbook?.icp_strategic_md || '', icpShort: playbook?.icp || '', settings, names })
  const reply = await askClaude(request, 700)
  const row = { company_id: companyId, profile: parseProfile(reply, names), confirmed_at: null, details: { request, reply, at: now() }, updated_at: now() }
  const res = await supabase.from('fo_buyer_profiles').upsert(row, { onConflict: 'company_id' }).select('*').single()
  if (res.error) throw res.error
  return res.data
}

/** Extracts the buyer profile again from the ICP (for example after the ICP changed). Personas already written keep theirs. */
async function profile(supabase, companyId) {
  const { brands } = await ownNames(supabase, companyId)
  const row = await writeProfile(supabase, companyId, allNames(brands))
  if (!row) throw new HttpError('This company has no ICP on file. Write it in AEO Playbook first, or write the persona from the Situation alone.')
  return { profile: row }
}

async function persona(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  const missing = missingFields(situation)
  if (missing.length) throw new HttpError(`Fill in the Situation first: ${missing.join(', ')}`)
  await noOpenRun(supabase, situation.id)
  const [settings, { brands }] = await Promise.all([loadFoSettings(supabase), ownNames(supabase, companyId)])
  const names = allNames(brands)
  // The buyer profile is written the first time a persona needs it; the user reviews it next to the persona.
  let buyer = await loadProfile(supabase, companyId)
  // A profile that cannot be written does not stop the persona: it is then inferred from the Situation alone.
  if (!hasProfile(buyer?.profile)) buyer = await writeProfile(supabase, companyId, names).catch(() => null)
  const request = buildPersonaPrompt({ situation, profile: buyer?.profile || null, settings, names })
  const reply = await askClaude(request, 600)
  const parsed = parsePersona(reply, names)
  const has = await laterData(supabase, situation.id)
  return {
    profile: buyer,
    situation: await saveSituation(supabase, situation.id, {
      persona: { ...parsed, has_icp: hasProfile(buyer?.profile) },
      persona_confirmed_at: null,
      prompts_confirmed_at: null,
      baseline_run_id: null, // the next Run is a new Baseline
      step: 'persona',
      stale_from: staleAfter('persona', has),
      details: { ...(situation.details || {}), persona: { request, reply, at: now() } },
    }),
  }
}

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
 * Writes the prompts: one pair (Bare ask, Ask with context) per angle, six in all (the user's own prompts are
 * kept), or, with promptId, one of them again. The prompts are not frozen until the user confirms them.
 */
async function prompts(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  const missing = missingFields(situation)
  if (missing.length) throw new HttpError(`Fill in the Situation first: ${missing.join(', ')}`)
  if (!isPersona(situation.persona)) throw new HttpError('Write the persona first')
  const angles = anglesOf(situation.persona)
  if (angles.length < 3) throw new HttpError('The persona needs three things under What matters: each one is the angle of a pair of prompts. Add them in step 2, or write the persona again.')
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
  if (one && !(NEW_FORMS.includes(one.form) && one.angle_no)) throw new HttpError('This prompt is from the earlier format. Write all the prompts again to get the three pairs.')
  const only = one ? { form: one.form, angleNo: one.angle_no, other: active.find((p) => p.angle_no === one.angle_no && p.form !== one.form && NEW_FORMS.includes(p.form))?.prompt || '' } : null
  const request = buildPromptsPrompt({ situation, persona: situation.persona, settings, only, names })
  const reply = await askClaude(request, 3000)
  let parsed = parsePrompts(reply, { angles, names })
  // The new prompts are saved first and the old ones retired after, so a failed save loses nothing.
  let retire
  if (one) {
    parsed = parsed.filter((p) => p.form === one.form && p.angle_no === one.angle_no).slice(0, 1)
    if (!parsed.length) throw new HttpError('The prompt came back empty. Try again.', 502)
    retire = [one.id]
  } else {
    const lacking = missingPairs(parsed)
    if (lacking.length) throw new HttpError(`The reply left out ${lacking.join('; ')}. Nothing was changed. Try again.`, 502)
    retire = active.filter((p) => p.origin !== 'user').map((p) => p.id)
  }
  const rows = parsed.map((p) => ({ company_id: companyId, situation_id: situation.id, form: p.form, angle_no: p.angle_no, angle: p.angle, prompt: p.prompt, sort: p.sort, origin: 'ai' }))
  const { error } = await supabase.from('fo_prompts').insert(rows)
  if (error) throw error
  await retirePrompts(supabase, retire)
  const { data, error: readErr } = await supabase.from('fo_prompts').select('*').eq('situation_id', situation.id).is('archived_at', null)
  if (readErr) throw readErr
  const has = await laterData(supabase, situation.id)
  return {
    prompts: data || [],
    situation: await saveSituation(supabase, situation.id, {
      step: 'prompts',
      prompts_confirmed_at: null,
      baseline_run_id: null, // the next Run is a new Baseline
      stale_from: staleAfter('prompts', has),
      details: { ...(situation.details || {}), prompts: { request, reply, at: now() }, review: null },
    }),
  }
}

/**
 * The check before freezing. A second reader sees the prompts and nothing else (no company, no Situation, no
 * persona) and flags any that steer toward one kind of provider, list kinds of solution, or repeat another
 * angle's question. Flags are shown to the user; they never block.
 */
async function review(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  const [settings, { data: rows, error }] = await Promise.all([
    loadFoSettings(supabase),
    supabase.from('fo_prompts').select('id, form, angle_no, prompt, sort, created_at').eq('situation_id', situation.id).is('archived_at', null),
  ])
  if (error) throw error
  if (!(rows || []).length) throw new HttpError('Write the prompts first')
  const request = buildReviewPrompt({ prompts: rows, settings })
  const reply = await askClaude(request, 900)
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
  const { data: rows, error } = await supabase.from('fo_prompts').select('id, prompt, form, sort, created_at').eq('situation_id', situation.id).is('archived_at', null)
  if (error) throw error
  if (!(rows || []).length) throw new HttpError('Write the prompts first')
  if (situation.version >= 2 && !situation.prompts_confirmed_at) throw new HttpError('Confirm the prompts first: a Run uses frozen prompts')
  for (const p of rows) {
    const issues = promptIssues(p.prompt, names)
    if (issues.block.length) throw new HttpError(`The prompt ${promptLabel(p, rows)} cannot run: ${issues.block[0]}`)
  }
  return rows
}

/**
 * Starts a Run: a record of one execution of the Scenario. The first Run of a Scenario since its prompts
 * were last confirmed is its Baseline. Nothing is asked of ChatGPT yet; the browser drives the captures.
 */
async function startRun(supabase, companyId, body) {
  const situation = await loadSituation(supabase, companyId, uuid(body.situationId, 'situationId'))
  const { brands } = await ownNames(supabase, companyId)
  const rows = await runnablePrompts(supabase, situation, allNames(brands))
  const { data: earlier, error } = await supabase.from('fo_scenario_runs').select('id, seq, status').eq('situation_id', situation.id).order('seq', { ascending: false })
  if (error) throw error
  const open = (earlier || []).find((r) => r.status === 'running')
  if (open) throw new HttpError('A Run of this Scenario is still open. Continue it or stop it first.')
  const runsPer = Math.max(1, Math.min(10, Math.round(Number(situation.runs) || 10)))
  const est = round(rows.length * runsPer * UNIT_COST)
  const [settings, spent] = await Promise.all([loadSettings(supabase, companyId), monthSpend(supabase, companyId)])
  if (spent + est > settings.monthly_cap + 1e-9) {
    return { capReached: true, monthSpent: spent, cap: settings.monthly_cap, estCost: est }
  }
  const { data: made, error: insErr } = await supabase
    .from('fo_scenario_runs')
    .insert({ company_id: companyId, situation_id: situation.id, seq: ((earlier || [])[0]?.seq || 0) + 1, runs_per_prompt: runsPer, prompt_ids: rows.map((p) => p.id), est_cost: est })
    .select('*')
    .single()
  if (insErr) throw insErr
  const has = await laterData(supabase, situation.id)
  const next = await saveSituation(supabase, situation.id, { step: 'run', stale_from: staleAfter('run', has), ...(situation.baseline_run_id ? {} : { baseline_run_id: made.id }) })
  return { capReached: false, run: made, situation: next }
}

/**
 * Labels every mention that has none yet (Recommended / Listed / Qualified, with the quoted phrase). Saved once.
 * Each round of requests is saved as it returns, and the work stops before the function's time limit:
 * `left` says how many mentions still have no label, to be picked up by the next call.
 */
async function labelMentions(supabase, companyId, scenarioRunId) {
  const started = Date.now()
  const [{ data: rows, error }, brands, settings] = await Promise.all([
    supabase.from('fo_runs').select('id, status, answer, mention_labels').eq('scenario_run_id', scenarioRunId).eq('status', 'ok').limit(200),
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
      const res = await supabase.from('fo_runs').update({ mention_labels: current[runId] }).eq('id', runId)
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
  if (!(rows || []).some((r) => r.status === 'ok')) {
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
  const [{ data: all, error }, brands, settings, promptRows, ignored] = await Promise.all([
    supabase.from('fo_scenario_runs').select('*').eq('situation_id', situation.id).order('seq'),
    loadBrands(supabase, companyId),
    loadFoSettings(supabase),
    scenarioPrompts(supabase, situation.id),
    ignoredNames(supabase, companyId),
  ])
  if (error) throw error
  // The Baseline and the latest Runs, each read with its own request (one request returns 1,000 rows at most).
  const list = all || []
  const scored = list.filter((sr, i) => sr.id === situation.baseline_run_id || i >= list.length - SCORED_RUNS)
  const out = await Promise.all(
    scored.map(async (sr) => {
      const rows = await runCaptures(supabase, sr.id)
      const prompts = promptResults(promptRows, rows, brands, { ignored })
      return {
        id: sr.id,
        seq: sr.seq,
        status: sr.status,
        legacy: sr.legacy,
        started_at: sr.started_at,
        finished_at: sr.finished_at,
        unlabeled: unlabeled(rows, brands).reduce((a, x) => a + x.brands.length, 0),
        score: scoreRuns(rows, brands, settings.signal),
        // The results prompt by prompt, measured the same way for every Run.
        prompts,
        rollup: rollup(prompts),
        takeaway: sr.takeaway || '',
        usage: sr.summary_usage || {},
      }
    })
  )
  return { situationId: situation.id, runs: out, hasOwnBrand: brands.some((b) => b.is_own), direction: situation.direction, signal: settings.signal, realMove: settings.real_move_points }
}

/* ---------- Step 5: the results, prompt by prompt ---------- */

async function runCaptures(supabase, scenarioRunId, cols = RUN_COLS) {
  const { data, error } = await supabase.from('fo_runs').select(cols).eq('scenario_run_id', scenarioRunId).limit(200)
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
  const { data, error } = await supabase.from('fo_prompts').select('id, form, angle_no, angle, prompt, sort, origin, created_at').eq('situation_id', situationId)
  if (error) throw error
  return data || []
}

/** Adds what one AI call used to the Run's record of step 5, so its real cost can be read later. */
async function addUsage(supabase, scenarioRunId, usage) {
  const { data } = await supabase.from('fo_scenario_runs').select('summary_usage').eq('id', scenarioRunId).maybeSingle()
  const u = data?.summary_usage || {}
  const next = {
    input_tokens: (u.input_tokens || 0) + (usage.input_tokens || 0),
    output_tokens: (u.output_tokens || 0) + (usage.output_tokens || 0),
    calls: (u.calls || 0) + (usage.calls || 0),
    pages_read: (u.pages_read || 0) + (usage.pages_read || 0),
    pages_rendered: (u.pages_rendered || 0) + (usage.pages_rendered || 0),
    pages_cost: round((u.pages_cost || 0) + (usage.pages_cost || 0)),
  }
  await supabase.from('fo_scenario_runs').update({ summary_usage: next, summary_at: now() }).eq('id', scenarioRunId)
}

/** A page the plain reader could not read is loaded once more through a real browser, by the scraping service. */
const fetchRendered = (url) => dfsCall('/v3/on_page/content_parsing/live', { task: { url, enable_javascript: true, enable_browser_rendering: true }, timeoutMs: 50_000 })

/**
 * Takes one result's evidence off the company's open actions, before that result is written again. An open
 * action nothing else points to is removed; one that other prompts also led to keeps theirs. An action that is
 * done or dismissed is never touched: it keeps the prompt that led to it.
 */
async function clearActions(supabase, companyId, resultId) {
  // The filter is passed as JSON text: given an array, the client would write a Postgres array, which jsonb refuses.
  const { data, error } = await supabase.from('fo_actions').select('id, status, evidence').eq('company_id', companyId).eq('status', 'open').contains('evidence', JSON.stringify([{ result_id: resultId }]))
  if (error) throw error
  for (const a of data || []) {
    const rest = (a.evidence || []).filter((e) => e.result_id !== resultId)
    const res = !rest.length ? await supabase.from('fo_actions').delete().eq('id', a.id) : await supabase.from('fo_actions').update({ evidence: rest, updated_at: now() }).eq('id', a.id)
    if (res.error) throw res.error
  }
}

/**
 * Reads one prompt's result. The app has counted who is named and which pages were cited; here the cited pages
 * are read and the AI writes the estimate:
 * - where the company is named most: what on its pages fits the prompt (lessons, kept for the other prompts);
 * - where others are named more: why each of them fits, what the company needs to have, which lessons from its
 *   own wins apply (often none), and the actions. Actions go to the company's list: articles and manual changes.
 * Where ChatGPT names no companies there is nothing to read and nothing to do.
 */
async function analyze(supabase, companyId, body) {
  const run = await loadScenarioRun(supabase, companyId, uuid(body.scenarioRunId, 'scenarioRunId'))
  const promptId = uuid(body.promptId, 'promptId')
  const situation = await loadSituation(supabase, companyId, run.situation_id)
  const [captures, brands, settings, promptRows, ignored] = await Promise.all([runCaptures(supabase, run.id), loadBrands(supabase, companyId), loadFoSettings(supabase), scenarioPrompts(supabase, situation.id), ignoredNames(supabase, companyId)])
  const result = promptResults(promptRows, captures, brands, { ignored }).find((r) => r.promptId === promptId)
  if (!result) throw new HttpError('This prompt has no answers in this Run')
  if (!brands.some((b) => b.is_own)) throw new HttpError('No brand of this company is on the tracked list, so there is nothing to compare. Add it in AEO Playbook › Prompt Tests first.')
  // The result keeps its id when it is read again; a new one gets its id here, so its actions can point to it.
  const { data: before, error: beforeErr } = await supabase.from('fo_prompt_results').select('id').eq('scenario_run_id', run.id).eq('prompt_id', promptId).maybeSingle()
  if (beforeErr) throw beforeErr
  const resultId = before?.id || randomUUID()
  const base = { id: resultId, company_id: companyId, situation_id: situation.id, scenario_run_id: run.id, prompt_id: promptId, verdict: result.verdict, stats: result, updated_at: now() }
  // Nothing is written until the reading is complete: a reading that fails leaves the earlier one, and its actions, as they were.
  const save = async (row) => {
    await clearActions(supabase, companyId, resultId)
    const res = await supabase.from('fo_prompt_results').upsert({ ...base, ...row }, { onConflict: 'scenario_run_id,prompt_id' }).select('*').single()
    if (res.error) throw res.error
    return res.data
  }
  // Nothing to read where ChatGPT names no companies, or where others lead by no more than chance produces.
  if (result.verdict === 'none' || result.close) return { result: await save({ how: [], pages: [], analysis: {}, details: {} }), actions: 0 }
  // The company's lessons so far: offered to a prompt it loses, and reused by wording on a prompt it wins.
  const winsRes = await supabase.from('fo_prompt_results').select('id, analysis, stats, fo_situations(code)').eq('company_id', companyId).eq('verdict', 'first').neq('id', resultId).order('updated_at', { ascending: false }).limit(60)
  if (winsRes.error) throw winsRes.error
  const wins = lessonBank(winsRes.data)

  const wanted = pagesToRead(result, settings.pages_per_prompt)
  const read = await Promise.all(wanted.map(async (p) => ({ ...p, ...(await readPageAny(p.url, fetchRendered)), url: p.url, domain: p.domain, title: p.title })))
  const pages = read.map(({ text: _text, cost: _cost, ...p }) => p)
  const pageUse = { pages_read: read.filter((p) => p.ok).length, pages_rendered: read.filter((p) => p.rendered).length, pages_cost: read.reduce((a, p) => a + (Number(p.cost) || 0), 0) }
  const person = personLine(situation)
  // The text of the pages that were read is not kept: only which pages, and the reply.
  const hidden = (rows) => rows.map((p) => ({ ...p, text: p.ok ? '(the page text, as read)' : '' }))

  if (result.verdict === 'first') {
    const request = buildWorksPrompt({ result, person, pagesRead: read, known: wins, template: settings.prompt_works })
    const { text, usage } = await askClaudeFull(request, 1100)
    const analysis = parseWorks(text, { anyPageRead: read.some((p) => p.ok), known: wins })
    const saved = await save({ how: [], pages, analysis: { ...analysis, v: READING_VERSION }, details: { request: buildWorksPrompt({ result, person, pagesRead: hidden(read), known: wins, template: settings.prompt_works }), reply: text, at: now() } })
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
  const saved = await save({ how, pages, analysis: { rivals: analysis.rivals, need: analysis.need, fromWins: analysis.fromWins, ruledOut: analysis.ruledOut, v: READING_VERSION }, details: { request: buildGapPrompt({ ...input, pagesRead: hidden(read) }), reply: text, at: now() } })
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

/** The three-sentence takeaway. The AI writes it; it may only point to numbers the app calculated, and that is checked. */
async function takeaway(supabase, companyId, body) {
  const run = await loadScenarioRun(supabase, companyId, uuid(body.scenarioRunId, 'scenarioRunId'))
  const [captures, brands, settings, promptRows, ignored] = await Promise.all([runCaptures(supabase, run.id), loadBrands(supabase, companyId), loadFoSettings(supabase), scenarioPrompts(supabase, run.situation_id), ignoredNames(supabase, companyId)])
  const s = scoreRuns(captures, brands, settings.signal)
  if (!s.runs) throw new HttpError('No run has returned yet')
  const results = promptResults(promptRows, captures, brands, { ignored })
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
    if (action === 'structure') return json(res, 200, await structure(supabase, companyId, body))
    if (action === 'check') return json(res, 200, await check(supabase, companyId, body))
    if (action === 'profile') return json(res, 200, await profile(supabase, companyId))
    if (action === 'review') return json(res, 200, await review(supabase, companyId, body))
    if (action === 'persona') return json(res, 200, await persona(supabase, companyId, body))
    if (action === 'prompts') return json(res, 200, await prompts(supabase, companyId, body))
    if (action === 'start_run') return json(res, 200, await startRun(supabase, companyId, body))
    if (action === 'run') return json(res, 200, await run(supabase, companyId, body))
    if (action === 'finish_run') return json(res, 200, await finishRun(supabase, companyId, body))
    if (action === 'label') return json(res, 200, await label(supabase, companyId, body))
    if (action === 'analyze') return json(res, 200, await analyze(supabase, companyId, body))
    if (action === 'takeaway') return json(res, 200, await takeaway(supabase, companyId, body))
    if (action === 'score') return json(res, 200, await score(supabase, companyId, body))
    throw new HttpError('Unknown action', 404)
  } catch (err) {
    const status = err?.status || err?.statusCode || 500
    return json(res, status, { error: err?.message || 'Fan-Out request failed' })
  }
}
