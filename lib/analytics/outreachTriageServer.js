// Analytics → Outreach → Replies triage, server side.
//
// syncThreads reads received mail of the saved campaigns from Instantly (the strict
// listing: only mail Instantly files under one of this company's campaigns), keeps one
// row per campaign + lead in outreach_reply_threads with the latest reply that counts,
// sorts new replies with the AI (outreachTriage.js), and excludes a lead automatically
// only when needsAutoExclude says so: the one automatic delete in Outreach.
//
// It runs from the Replies panel (analytics.outreach.triage), from Instantly's webhook
// (on arrival) and before the daily summary (cron, 5pm Pacific). Each run is bounded:
// GET /emails allows 20 requests a minute, so one run makes at most EMAILS_CALLS_PER_RUN
// of them (listing + one body per reply sorted) and leaves the rest for the next run.
//
// Concurrency: two runs may overlap. Rows are inserted with "on conflict do nothing",
// updated only while their last_email_id is still the one read, and a sync never writes
// the resolve or opened fields, so a resolve is never lost. A class is written only for
// the reply it was worked out for, and never over a class the CEO set.

import Anthropic from '@anthropic-ai/sdk'
import { OutreachError, instantly, loadSource, mapLimit, readKey } from './outreachServer.js'
import { applyExclusions } from './outreachControlsServer.js'
import { bodyText, keepReplies, shapeReply } from './outreachReplies.js'
import {
  EMAIL_ID_RE,
  claimSlot,
  getEmails,
  getReply,
  recordError,
  releaseSlot,
  sendEmail,
  sourceFor,
  strictReplies,
  timed,
} from './outreachRepliesServer.js'
import { HOOK_SLOT_MS, hookDecision, hookWaitMs } from './outreachReplies.js'
import {
  CLASSES,
  DIGEST_HOUR,
  REASON_FAILED,
  REASON_MANUAL,
  TRIAGE_MAX_TOKENS,
  TRIAGE_MODEL,
  TRIAGE_SYSTEM,
  buildDigestEmail,
  buildTriagePrompt,
  digestDue,
  groupThreads,
  isNewSinceDigest,
  isPending,
  isResolved,
  needsAutoExclude,
  pacificParts,
  parseTriage,
  pickLatest,
  planThreadUpdate,
  shapeThreadRow,
  stopOnReplySummary,
  triageResult,
} from './outreachTriage.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DAY_MS = 86400000

// First sync of a campaign looks back this far, newest first, at most FIRST_PAGES pages.
export const FIRST_SYNC_DAYS = 90
const FIRST_PAGES = 5
// Later syncs read oldest first from where the last one stopped (minus the overlap), so
// a run cut short carries on next time without a gap.
const NEXT_PAGES = 3
export const SYNC_OVERLAP_MS = 10 * 60 * 1000
const LIST_PAGE = 100
// GET /emails calls (listing pages + reply bodies) one run may make (Instantly: 20 a minute).
export const EMAILS_CALLS_PER_RUN = 15
// Replies the AI sorts per run; the rest are left for the next run (reported as pending).
export const CLASSIFY_PER_RUN = 15
const CLASSIFY_CONCURRENCY = 3
// Automatic exclusions per run (each costs a few Instantly lead calls per campaign).
const EXCLUDE_PER_RUN = 3
const AI_TIMEOUT_MS = 20000
const THREADS_PAGE = 1000

// Time each caller lets a sync run before it stops starting new calls.
export const VIEW_SYNC_MS = 20000
export const HOOK_SYNC_MS = 25000
export const DIGEST_SYNC_MS = 60000
// The panel leaves a few GET /emails calls a minute for opening threads.
const VIEW_CALLS = 10

function lower(value) {
  return String(value ?? '').trim().toLowerCase()
}

function deadline(ms) {
  const end = Date.now() + ms
  const late = () => Date.now() > end
  late.left = () => Math.max(0, end - Date.now())
  return late
}

function objectOf(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/** Every thread row of the company (paged until an empty page). */
export async function loadThreads(service, companyId) {
  const out = []
  for (let from = 0; ; from += THREADS_PAGE) {
    const { data, error } = await timed(
      service
        .from('outreach_reply_threads')
        .select('*')
        .eq('company_id', companyId)
        .order('campaign_id', { ascending: true })
        .order('lead_email', { ascending: true })
        .range(from, from + THREADS_PAGE - 1)
    )
    if (error) throw error
    if (!data || !data.length) break
    out.push(...data)
  }
  return out
}

const keyOf = (campaignId, lead) => `${campaignId}|${lead}`

/** One page of received mail of one campaign (strict). Counts against the run's GET /emails calls. */
async function listPage(key, budget, params) {
  budget.calls -= 1
  const data = await getEmails(key, { email_type: 'received', preview_only: 'true', limit: LIST_PAGE, ...params })
  return strictReplies(data, [params.campaign_id])
}

/**
 * Read one campaign's replies since its sync point. First sync: newest first, back
 * FIRST_SYNC_DAYS, at most FIRST_PAGES pages (older ones beyond that are not loaded).
 * Later: oldest first from the sync point minus the overlap.
 * @returns {{ rows: object[], next: string | null, truncated: boolean, error: string, limited: boolean }}
 *   next: the new sync point (null = leave it where it was)
 */
async function readCampaign(key, campaignId, syncedAt, budget, late, startedAt) {
  const first = !Number.isFinite(Date.parse(String(syncedAt || '')))
  const since = first
    ? new Date(startedAt.getTime() - FIRST_SYNC_DAYS * DAY_MS).toISOString()
    : new Date(Date.parse(syncedAt) - SYNC_OVERLAP_MS).toISOString()
  const rows = []
  let after = ''
  let complete = false
  let error = ''
  let limited = false
  const maxPages = first ? FIRST_PAGES : NEXT_PAGES
  for (let page = 0; page < maxPages; page += 1) {
    if (late() || budget.calls <= 0) break
    let res
    try {
      res = await listPage(key, budget, {
        campaign_id: campaignId,
        sort_order: first ? 'desc' : 'asc',
        min_timestamp_created: since,
        starting_after: after,
      })
    } catch (err) {
      error = err?.message || String(err)
      limited = err?.statusCode === 429
      break
    }
    rows.push(...res.rows)
    after = res.next
    if (!after) {
      complete = true
      break
    }
  }
  const newest = rows.map((r) => r.at).filter(Boolean).sort().pop() || ''
  let next = null
  if (first) {
    // Newest first: whatever was read, the next sync starts from now (a first sync cut
    // short leaves its oldest replies unloaded; reported as truncated).
    if (rows.length || complete) next = startedAt.toISOString()
  } else if (complete) {
    next = startedAt.toISOString()
  } else if (newest) {
    next = newest
  }
  return { rows, next, truncated: !complete, error, limited }
}

/** The AI's class of one reply; null when the call or its reading failed. */
async function askAi({ subject, text }) {
  const apiKey = String(process.env.ANTHROPIC_API_KEY || '').trim()
  if (!apiKey) return null
  try {
    const anthropic = new Anthropic({ apiKey, timeout: AI_TIMEOUT_MS, maxRetries: 1 })
    const msg = await anthropic.messages.create({
      model: TRIAGE_MODEL,
      max_tokens: TRIAGE_MAX_TOKENS,
      temperature: 0,
      system: TRIAGE_SYSTEM,
      messages: [{ role: 'user', content: buildTriagePrompt({ subject, text }) }],
    })
    const out = (msg.content || [])
      .filter((b) => b?.type === 'text')
      .map((b) => b.text)
      .join('')
    return parseTriage(out)
  } catch (err) {
    console.error('outreach triage: model call failed:', err?.message || err)
    return null
  }
}

const pk = (q, companyId, campaignId, lead) => q.eq('company_id', companyId).eq('campaign_id', campaignId).eq('lead_email', lead)

/** Write a class for the reply it was worked out for, never over the CEO's own class. */
async function writeClass(service, companyId, t, fields) {
  const nowIso = new Date().toISOString()
  const { data, error } = await timed(
    pk(service.from('outreach_reply_threads').update({ ...fields, classified_email_id: t.last_email_id, classified_at: nowIso, updated_at: nowIso }), companyId, t.campaign_id, t.lead_email)
      .eq('last_email_id', t.last_email_id)
      .eq('class_manual', false)
      .select('*')
  )
  if (error) throw error
  return (data || [])[0] || null
}

/**
 * Exclude one lead from every campaign saved for the company, through the Controls'
 * exclusions (the row is saved first, then their leads are deleted from the campaign
 * and holding list). Only ever called for a row that passes needsAutoExclude.
 */
async function autoExclude(service, companyId, ids, t) {
  if (!needsAutoExclude(t)) throw new Error('autoExclude called for a row that does not need it')
  const errors = []
  for (const campaignId of ids) {
    try {
      const r = await applyExclusions(service, companyId, { campaignId, exclude: [{ email: t.lead_email }] }, null)
      const bad = []
      if (r.lookupFailed) bad.push(`${r.lookupFailed} lookup failed`)
      if (r.deleteFailed) bad.push(`${r.deleteFailed} delete failed`)
      if (r.stillPresent) bad.push(`${r.stillPresent} still in Instantly`)
      if (r.notChecked) bad.push('not checked in time')
      if (bad.length) errors.push(`${campaignId.slice(0, 8)}: ${bad.join(', ')}${r.errors?.[0] ? ` (${r.errors[0]})` : ''}`)
    } catch (err) {
      errors.push(`${campaignId.slice(0, 8)}: ${err?.message || err}`)
    }
  }
  const nowIso = new Date().toISOString()
  const patch = errors.length ? { exclude_error: errors.join('; ').slice(0, 500), updated_at: nowIso } : { excluded_at: nowIso, exclude_error: '', updated_at: nowIso }
  const { error } = await timed(pk(service.from('outreach_reply_threads').update(patch), companyId, t.campaign_id, t.lead_email))
  if (error) throw error
  return !errors.length
}

/**
 * One bounded triage sync for a company. Never throws for an Instantly or AI failure
 * part-way (they are reported); throws when the source is not set up or the database fails.
 * @param {{ budgetMs?: number, classifyMax?: number, callsMax?: number, now?: Date }} [options]
 */
export async function syncThreads(
  service,
  companyId,
  { budgetMs = VIEW_SYNC_MS, classifyMax = CLASSIFY_PER_RUN, callsMax = EMAILS_CALLS_PER_RUN, now = new Date() } = {}
) {
  const { row, ids, key } = await sourceFor(service, companyId)
  const late = deadline(budgetMs)
  const budget = { calls: Math.min(EMAILS_CALLS_PER_RUN, Math.max(0, callsMax)) }
  const report = { read: 0, inserted: 0, updated: 0, classified: 0, pending: 0, excluded: 0, excludeFailed: 0, truncated: false, errors: [] }
  const note = (msg) => {
    if (msg && !report.errors.includes(msg) && report.errors.length < 5) report.errors.push(String(msg).slice(0, 300))
  }

  // 1. Read new replies and keep one row per campaign + lead.
  const synced = objectOf(row.triage_synced)
  const nextSynced = Object.fromEntries(ids.filter((id) => typeof synced[id] === 'string').map((id) => [id, synced[id]]))
  const existing = await loadThreads(service, companyId)
  const byKey = new Map(existing.map((r) => [keyOf(r.campaign_id, r.lead_email), r]))
  let limited = false
  for (const campaignId of ids) {
    if (limited || late() || budget.calls <= 0) {
      report.truncated = true
      break
    }
    const res = await readCampaign(key, campaignId, synced[campaignId], budget, late, now)
    report.read += res.rows.length
    if (res.error) note(res.error)
    if (res.truncated) report.truncated = true
    limited = res.limited

    const byLead = new Map()
    for (const r of res.rows) {
      const lead = lower(r.lead)
      if (!lead || lead.length > 320 || !EMAIL_RE.test(lead) || r.campaignId !== campaignId) continue
      byLead.set(lead, [...(byLead.get(lead) || []), r])
    }
    const inserts = []
    for (const [lead, list] of byLead) {
      const latest = pickLatest(list)
      const old = byKey.get(keyOf(campaignId, lead)) || null
      const plan = planThreadUpdate(old, latest)
      if (plan.op === 'insert') inserts.push({ company_id: companyId, campaign_id: campaignId, lead_email: lead, ...plan.fields })
      if (plan.op === 'update') {
        const { data, error } = await timed(
          pk(service.from('outreach_reply_threads').update({ ...plan.fields, updated_at: new Date().toISOString() }), companyId, campaignId, lead)
            .eq('last_email_id', old.last_email_id)
            .select('company_id')
        )
        if (error) throw error
        report.updated += (data || []).length
      }
    }
    if (inserts.length) {
      const { data, error } = await timed(
        service
          .from('outreach_reply_threads')
          .upsert(inserts, { onConflict: 'company_id,campaign_id,lead_email', ignoreDuplicates: true })
          .select('company_id')
      )
      if (error) throw error
      report.inserted += (data || []).length
    }
    // The sync point moves only after this campaign's rows are written.
    if (res.next) nextSynced[campaignId] = res.next
  }
  if (JSON.stringify(nextSynced) !== JSON.stringify(objectOf(row.triage_synced))) {
    const { error } = await timed(service.from('outreach_sources').update({ triage_synced: nextSynced }).eq('company_id', companyId))
    if (error) throw error
  }

  // 2. Sort what is new. Automatic replies need no AI call.
  let threads = await loadThreads(service, companyId)
  const todo = threads.filter((t) => ids.includes(t.campaign_id) && t.last_email_id && isPending(t))
  todo.sort((a, b) => String(b.last_reply_at || '').localeCompare(String(a.last_reply_at || '')))
  for (const t of todo.filter((x) => x.is_auto)) {
    if (await writeClass(service, companyId, t, triageResult({ auto: true }))) report.classified += 1
  }
  let stop = false
  await mapLimit(
    todo.filter((x) => !x.is_auto).slice(0, Math.max(0, classifyMax)),
    CLASSIFY_CONCURRENCY,
    async (t) => {
      if (stop || late() || budget.calls <= 0 || !EMAIL_ID_RE.test(t.last_email_id)) return
      budget.calls -= 1
      let email
      try {
        email = await instantly(key, 'GET', `/emails/${encodeURIComponent(t.last_email_id)}`)
      } catch (err) {
        // Left to be sorted on the next run.
        if (err?.statusCode === 429) stop = true
        note(err?.message || String(err))
        return
      }
      const { kept } = keepReplies([email], [t.campaign_id])
      if (!kept.length) {
        // Instantly no longer files it under this campaign: never sent to the AI.
        if (await writeClass(service, companyId, t, { class: 'not_sure', class_reason: REASON_FAILED, ai_class: null, ai_confident: false })) report.classified += 1
        return
      }
      const reply = shapeReply(email)
      const score = reply.interest ?? (t.instantly_score == null ? null : Number(t.instantly_score))
      const auto = reply.auto || t.is_auto
      const parsed = auto ? null : await askAi({ subject: reply.subject, text: bodyText(email) })
      const fields = { ...triageResult({ auto, score, parsed }), instantly_score: score }
      if (await writeClass(service, companyId, t, fields)) report.classified += 1
    }
  )

  // 3. The one automatic delete: certain "no interest", guarded by needsAutoExclude.
  threads = await loadThreads(service, companyId)
  report.pending = threads.filter((t) => ids.includes(t.campaign_id) && !isResolved(t) && isPending(t)).length
  for (const t of threads.filter((x) => ids.includes(x.campaign_id) && needsAutoExclude(x)).slice(0, EXCLUDE_PER_RUN)) {
    if (late()) break
    try {
      if (await autoExclude(service, companyId, ids, t)) report.excluded += 1
      else report.excludeFailed += 1
    } catch (err) {
      report.excludeFailed += 1
      note(err?.message || String(err))
    }
  }
  if (report.excluded || report.excludeFailed) threads = await loadThreads(service, companyId)
  return { ...report, threads: threads.filter((t) => ids.includes(t.campaign_id)) }
}

// --- actions -------------------------------------------------------------------------

/** Name and stop-on-reply settings of each saved campaign (GET /campaigns/{id}). */
async function campaignInfo(key, ids) {
  const out = []
  await mapLimit(ids, 5, async (id) => {
    try {
      const c = await instantly(key, 'GET', `/campaigns/${encodeURIComponent(id)}`)
      // ASSUMED, not verified: stop_on_reply / stop_on_auto_reply booleans on the campaign.
      out.push({
        id,
        name: String(c?.name || ''),
        stopOnReply: typeof c?.stop_on_reply === 'boolean' ? c.stop_on_reply : null,
        stopOnAutoReply: typeof c?.stop_on_auto_reply === 'boolean' ? c.stop_on_auto_reply : null,
      })
    } catch {
      out.push({ id, name: '', stopOnReply: null, stopOnAutoReply: null })
    }
  })
  return ids.map((id) => out.find((c) => c.id === id))
}

/** The Replies panel: a bounded sync, then the groups. */
export async function triageView(service, companyId) {
  const { ids, key } = await sourceFor(service, companyId)
  let sync
  try {
    sync = await syncThreads(service, companyId, { budgetMs: VIEW_SYNC_MS, callsMax: VIEW_CALLS })
  } catch (err) {
    if (err instanceof OutreachError && err.statusCode === 400) throw err
    // The database or Instantly failed before anything was sorted: show what is stored.
    sync = { errors: [err?.message || String(err)], truncated: true, pending: 0, threads: null }
  }
  const threads = sync.threads || (await loadThreads(service, companyId)).filter((t) => ids.includes(t.campaign_id))
  const grouped = groupThreads(threads)
  const campaigns = await campaignInfo(key, ids)
  return {
    ...grouped,
    campaigns,
    stop: stopOnReplySummary(campaigns),
    syncError: (sync.errors || []).join(' · '),
    truncated: Boolean(sync.truncated),
    syncedAt: new Date().toISOString(),
  }
}

/** The thread row the request names (campaign must be a saved one). */
async function threadFor(service, companyId, body) {
  const { ids } = await sourceFor(service, companyId)
  const campaignId = lower(body.campaignId)
  const lead = lower(body.leadEmail)
  if (!UUID_RE.test(campaignId) || !ids.includes(campaignId)) throw new OutreachError("That campaign is not one of this company's campaigns", 403)
  if (!EMAIL_RE.test(lead) || lead.length > 320) throw new OutreachError('Bad lead address')
  const { data, error } = await pk(service.from('outreach_reply_threads').select('*'), companyId, campaignId, lead).maybeSingle()
  if (error) throw error
  if (!data) throw new OutreachError('That reply was not found', 404)
  return data
}

/** Open a thread: its messages newest first, and mark its latest reply opened. */
export async function openThread(service, companyId, body = {}) {
  const t = await threadFor(service, companyId, body)
  const reply = await getReply(service, companyId, { emailId: t.last_email_id })
  if (reply.campaignId !== t.campaign_id) throw new OutreachError('That reply was not found', 404)
  const { error } = await pk(service.from('outreach_reply_threads').update({ opened_email_id: t.last_email_id }), companyId, t.campaign_id, t.lead_email).eq(
    'last_email_id',
    t.last_email_id
  )
  if (error) throw error
  return {
    ...reply,
    thread: [...reply.thread].reverse(),
    row: shapeThreadRow({ ...t, opened_email_id: t.last_email_id }),
  }
}

/** Resolve (of the latest reply) or reopen. */
export async function resolveThread(service, companyId, body = {}) {
  const t = await threadFor(service, companyId, body)
  const on = body.resolved === true
  const nowIso = new Date().toISOString()
  const patch = on ? { resolved_email_id: t.last_email_id, resolved_at: nowIso, updated_at: nowIso } : { resolved_email_id: null, resolved_at: null, updated_at: nowIso }
  const { data, error } = await pk(service.from('outreach_reply_threads').update(patch), companyId, t.campaign_id, t.lead_email)
    .eq('last_email_id', t.last_email_id)
    .select('*')
  if (error) throw error
  if (!data?.length) throw new OutreachError('A new reply just came in; refresh the list', 409)
  return { row: shapeThreadRow(data[0]) }
}

/** The CEO's own class: kept by later syncs until a new reply arrives. Never excludes anyone. */
export async function moveThread(service, companyId, body = {}) {
  const cls = String(body.class || '')
  if (!CLASSES.includes(cls)) throw new OutreachError('Unknown group')
  const t = await threadFor(service, companyId, body)
  const nowIso = new Date().toISOString()
  const { data, error } = await pk(
    service.from('outreach_reply_threads').update({
      class: cls,
      class_manual: true,
      class_reason: REASON_MANUAL,
      classified_email_id: t.last_email_id,
      classified_at: nowIso,
      updated_at: nowIso,
    }),
    companyId,
    t.campaign_id,
    t.lead_email
  )
    .eq('last_email_id', t.last_email_id)
    .select('*')
  if (error) throw error
  if (!data?.length) throw new OutreachError('A new reply just came in; refresh the list', 409)
  return { row: shapeThreadRow(data[0]) }
}

// --- the webhook ------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * A webhook delivery's sync. At most one per company per ~30 s: with no recent sync it
 * runs now; otherwise one delivery claims the waiting slot, waits until 30 s after the
 * last one and runs it (covering every reply of the burst so far), and the others
 * answer at once. Sends no email. alerts_checked_at = when the last hook sync started.
 */
export async function syncForHook(service, companyId, row) {
  const waitMs = hookWaitMs(row?.alerts_checked_at)
  const claimed = waitMs > 0 ? await claimSlot(service, companyId) : false
  const decision = hookDecision({ waitMs, claimed })
  if (decision.run === 'skip') return { skipped: 'another delivery is waiting' }
  if (decision.run === 'wait') {
    try {
      await sleep(Math.min(decision.ms, HOOK_SLOT_MS))
    } finally {
      await releaseSlot(service, companyId)
    }
  }
  const startedAt = new Date().toISOString()
  await timed(service.from('outreach_sources').update({ alerts_checked_at: startedAt }).eq('company_id', companyId)).then(
    () => {},
    () => {}
  )
  try {
    const res = await syncThreads(service, companyId, { budgetMs: HOOK_SYNC_MS })
    const error = res.errors.join(' · ')
    await timed(service.from('outreach_sources').update({ alerts_error: error.slice(0, 500) }).eq('company_id', companyId)).then(
      () => {},
      () => {}
    )
    const { threads, ...report } = res
    return { ...report, kept: threads.length }
  } catch (err) {
    const message = err?.message || String(err)
    await recordError(service, companyId, message)
    return { error: message }
  }
}

// --- the daily summary -------------------------------------------------------------------

function appBase(row) {
  const saved = String(row?.alert_base_url || '').trim()
  if (saved) return saved
  const env = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  return env ? `https://${env}` : ''
}

/** Mark the threads the summary showed, so the next one can say what is new. */
async function markDigested(service, companyId, rows, nowIso) {
  const byCampaign = new Map()
  for (const r of rows) byCampaign.set(r.campaign_id, [...(byCampaign.get(r.campaign_id) || []), r.lead_email])
  for (const [campaignId, leads] of byCampaign) {
    for (let i = 0; i < leads.length; i += 200) {
      const { error } = await timed(
        service
          .from('outreach_reply_threads')
          .update({ digest_sent_at: nowIso })
          .eq('company_id', companyId)
          .eq('campaign_id', campaignId)
          .in('lead_email', leads.slice(i, i + 200))
      )
      if (error) throw error
    }
  }
}

/**
 * One company's summary, when due. Sync first (bounded), then claim the Pacific date
 * (UPDATE … WHERE digest_sent_on IS DISTINCT FROM today RETURNING: only one run gets it),
 * then send. A failed send gives the date back, so a later run that hour can retry.
 */
async function digestFor(service, src, now, late) {
  const companyId = src.company_id
  const today = pacificParts(now).date
  try {
    await syncThreads(service, companyId, { budgetMs: Math.min(DIGEST_SYNC_MS, late.left()), now })
  } catch (err) {
    // Not fatal: the summary goes out from what is stored.
    console.error('outreach digest: sync failed:', companyId, err?.message || err)
  }
  const row = await loadSource(service, companyId)
  if (!row?.alert_email) return { companyId, skipped: 'off' }
  if (!digestDue(now, row.digest_sent_on)) return { companyId, skipped: 'already sent today' }
  const ids = row.campaign_ids || []
  const threads = (await loadThreads(service, companyId)).filter((t) => ids.includes(t.campaign_id))

  let names = {}
  if (ids.length > 1 && row.api_key_enc) {
    try {
      names = Object.fromEntries((await campaignInfo(readKey(row), ids)).filter((c) => c.name).map((c) => [c.id, c.name]))
    } catch {
      names = {}
    }
  }
  const { data: company } = await timed(service.from('companies').select('name').eq('id', companyId).maybeSingle())
  const base = appBase(row)
  const mail = buildDigestEmail({
    companyName: company?.name || '',
    rows: threads,
    campaignNames: names,
    link: base ? `${base}/company/${companyId}/analytics?view=outreach` : 'https://app.instantly.ai/app/unibox',
  })
  if (!mail) return { companyId, skipped: 'nothing open' }

  const previous = row.digest_sent_on || null
  const { data: claimed, error: claimError } = await timed(
    service
      .from('outreach_sources')
      .update({ digest_sent_on: today })
      .eq('company_id', companyId)
      .or(`digest_sent_on.is.null,digest_sent_on.neq.${today}`)
      .select('company_id')
  )
  if (claimError) throw claimError
  if (!claimed?.length) return { companyId, skipped: 'claimed by another run' }

  try {
    await sendEmail({ to: row.alert_email, subject: mail.subject, text: mail.text, html: mail.html })
  } catch (err) {
    const { error: undoError } = await timed(
      service.from('outreach_sources').update({ digest_sent_on: previous }).eq('company_id', companyId).eq('digest_sent_on', today)
    ).then(
      (r) => r,
      (e) => ({ error: e })
    )
    const message = `Daily summary not sent: ${err?.message || err}${undoError ? ' (and it will not be retried today)' : ''}`
    await recordError(service, companyId, message)
    return { companyId, error: message }
  }
  const nowIso = new Date().toISOString()
  const shown = threads.filter((t) => !isResolved(t) && ((isPending(t) ? 'not_sure' : t.class) !== 'no_interest' || isNewSinceDigest(t)))
  await markDigested(service, companyId, shown, nowIso).catch((err) => console.error('outreach digest: not marked:', companyId, err?.message || err))
  await recordError(service, companyId, '')
  return { companyId, sent: true, counts: mail.counts }
}

/**
 * The cron's run: only in the 5pm Pacific hour; every company with a summary address,
 * one after another, within the budget.
 */
export async function runDigests(service, { now = new Date(), budgetMs = 200000 } = {}) {
  const pacific = pacificParts(now)
  if (pacific.hour !== DIGEST_HOUR) return { due: false, pacific, results: [] }
  const late = deadline(budgetMs)
  const { data, error } = await timed(service.from('outreach_sources').select('company_id, digest_sent_on').neq('alert_email', ''))
  if (error) throw error
  const results = []
  for (const src of data || []) {
    if (!digestDue(now, src.digest_sent_on)) {
      results.push({ companyId: src.company_id, skipped: 'already sent today' })
      continue
    }
    if (late()) {
      results.push({ companyId: src.company_id, skipped: 'time budget' })
      continue
    }
    try {
      results.push(await digestFor(service, src, now, late))
    } catch (err) {
      results.push({ companyId: src.company_id, error: err?.message || 'summary failed' })
    }
  }
  return { due: true, pacific, results }
}
