// Analytics → Outreach → Replies triage, server side.
//
// syncThreads reads received mail of the saved campaigns from Instantly (the strict
// listing: only mail Instantly files under one of this company's campaigns), keeps one
// row per campaign + lead in outreach_reply_threads with the latest reply that counts,
// sorts new replies with the AI (outreachTriage.js), and excludes an address
// automatically only when needsAutoExclude says so: the one automatic delete in
// Outreach. It is of that address only (email-only exclusion), never "the same person"
// at another address, and only for replies since the company's first triage sync;
// older certain "no"s wait for the CEO's click (excludeThreads).
//
// It runs from the Replies panel (analytics.outreach.triage), from Instantly's webhook
// (on arrival) and before the daily summary (cron, 5pm Pacific). Each run is bounded in
// time (the caller's budget, which the exclusions respect too) and in GET /emails
// calls (Instantly allows 20 a minute): at most EMAILS_CALLS_PER_RUN, of which
// BODY_RESERVE are kept for reading the replies to sort, so sorting always moves on.
//
// Concurrency: two runs may overlap. Rows are inserted with "on conflict do nothing"
// (a row another run inserted meanwhile is read again and updated by the same rules),
// updated only while their last_email_id is still the one read, and a sync never writes
// the resolve or opened fields, so a resolve is never lost (one exception: a reminder of
// the CEO's own mail tool is filed as resolved when it is first sorted). A class is written only for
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
  CLASS_ATTEMPTS_MAX,
  DIGEST_HOUR,
  REASON_CONFLICT,
  REASON_FAILED,
  REASON_MANUAL,
  TRIAGE_MAX_TOKENS,
  TRIAGE_MODEL,
  TRIAGE_SYSTEM,
  buildDigestEmail,
  buildTriagePrompt,
  crossCampaignConflict,
  digestDue,
  excludeDue,
  excludeOrder,
  groupThreads,
  isNewSinceDigest,
  isPending,
  isResolved,
  latestMessageText,
  needsAutoExclude,
  noticeFields,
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
// Of those, kept for reading reply bodies (listing never uses them).
export const BODY_RESERVE = 5
// Replies the AI sorts per run; the rest are left for the next run (reported as pending).
export const CLASSIFY_PER_RUN = 15
const CLASSIFY_CONCURRENCY = 3
// Automatic exclusions per run (each costs a few Instantly lead calls per campaign).
const EXCLUDE_PER_RUN = 3
// An exclusion is not started with less time than this left in the run.
const EXCLUDE_MIN_MS = 8000
// The CEO's "Exclude" (excludeThreads): at most this many addresses a call, within EXCLUDE_ACTION_MS.
const EXCLUDE_ACTION_MAX = 50
const EXCLUDE_ACTION_MS = 200000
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

/** One page of received mail of one campaign (strict). Counts against the run's listing and total calls. */
async function listPage(key, budget, params) {
  budget.calls -= 1
  budget.list -= 1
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
    if (late() || budget.list <= 0 || budget.calls <= 0) break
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

/** Campaigns in the order a sync reads them: never synced first, then the stalest sync point. */
export function syncOrder(ids, synced) {
  const point = (id) => {
    const t = Date.parse(String(objectOf(synced)[id] || ''))
    return Number.isFinite(t) ? t : -Infinity
  }
  return [...ids].sort((a, b) => point(a) - point(b))
}

/**
 * The AI's class of one reply.
 * @returns {Promise<{ status: 'ok', parsed: object } | { status: 'nokey' } | { status: 'failed', error: string }>}
 */
async function askAi({ subject, text }) {
  const apiKey = String(process.env.ANTHROPIC_API_KEY || '').trim()
  if (!apiKey) return { status: 'nokey' }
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
    const parsed = parseTriage(out)
    return parsed ? { status: 'ok', parsed } : { status: 'failed', error: 'The AI answer could not be read' }
  } catch (err) {
    console.error('outreach triage: model call failed:', err?.message || err)
    return { status: 'failed', error: `AI call failed: ${String(err?.message || err).slice(0, 120)}` }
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

/** A failed AI attempt: stays to be sorted, or after CLASS_ATTEMPTS_MAX is filed as not sure. */
async function failedAttempt(service, companyId, t) {
  const attempts = Number(t.class_attempts || 0) + 1
  if (attempts >= CLASS_ATTEMPTS_MAX) {
    return writeClass(service, companyId, t, { ...triageResult({ auto: false, parsed: null }), class_attempts: attempts })
  }
  const { error } = await timed(
    pk(service.from('outreach_reply_threads').update({ class_attempts: attempts }), companyId, t.campaign_id, t.lead_email).eq('last_email_id', t.last_email_id)
  )
  if (error) throw error
  return null
}

/**
 * Exclude one address from every campaign saved for the company, as that address only
 * (applyExclusions with emailOnly: the row is saved first, then only leads with that
 * very address are deleted from the campaign and holding list). Bounded by `late`:
 * started only when the time left covers every campaign; running out of time is never
 * a failed attempt (nothing is recorded; it is tried again later).
 * The thread is tagged excluded only when every campaign confirmed it: anything
 * unconfirmed (still present, unconfirmed, failed lookups or deletes, a search cut
 * short) leaves excluded_at empty and records exclude_error with one more attempt
 * (retried under the back-off). The saved exclusion row keeps future leads out either way.
 * Callers decide whether it may run: the automatic path only for needsAutoExclude rows.
 * @returns {Promise<{ ok: boolean, skipped?: boolean, error: string }>}
 */
async function excludeAddress(service, companyId, ids, t, late) {
  if (late.left() < ids.length * EXCLUDE_MIN_MS) return { ok: false, skipped: true, error: '' }
  const errors = []
  let outOfTime = false
  for (const [n, campaignId] of ids.entries()) {
    // Split what is left between the campaigns still to do.
    const budgetMs = Math.floor(late.left() / (ids.length - n)) - 1000
    if (budgetMs < EXCLUDE_MIN_MS / 2) {
      outOfTime = true
      continue
    }
    try {
      const r = await applyExclusions(service, companyId, { campaignId, exclude: [{ email: t.lead_email }] }, null, { emailOnly: true, budgetMs })
      const bad = []
      if (r.lookupFailed) bad.push(`${r.lookupFailed} lookup failed`)
      if (r.deleteFailed) bad.push(`${r.deleteFailed} delete failed`)
      if (r.stillPresent) bad.push(`${r.stillPresent} still in Instantly`)
      if (r.unconfirmed) bad.push(`${r.unconfirmed} deleted but not confirmed`)
      if (r.truncated) bad.push('search cut short')
      if (r.notChecked) outOfTime = true
      if (bad.length) errors.push(`${campaignId.slice(0, 8)}: ${bad.join(', ')}${r.errors?.[0] ? ` (${r.errors[0]})` : ''}`)
    } catch (err) {
      errors.push(`${campaignId.slice(0, 8)}: not saved (${err?.message || err})`)
    }
  }
  if (!errors.length && outOfTime) return { ok: false, skipped: true, error: '' }
  const nowIso = new Date().toISOString()
  const error = errors.length ? `On the excluded list, but not confirmed gone from Instantly: ${errors.join('; ')}`.slice(0, 500) : ''
  const patch = error
    ? { exclude_error: error, exclude_attempts: Number(t.exclude_attempts || 0) + 1, exclude_tried_at: nowIso, updated_at: nowIso }
    : { excluded_at: nowIso, exclude_error: '', exclude_attempts: 0, exclude_tried_at: nowIso, updated_at: nowIso }
  // Only while the reply is still the one judged: a newer one resets the exclusion state.
  const { error: dbError } = await timed(
    pk(service.from('outreach_reply_threads').update(patch), companyId, t.campaign_id, t.lead_email).eq('last_email_id', t.last_email_id)
  )
  if (dbError) throw dbError
  return { ok: !error, error }
}

/** The start times of automatic exclusion: the company's and each campaign's first sync. */
export function startsOf(row) {
  return { company: row?.triage_started_at || null, campaigns: objectOf(objectOf(row?.triage_synced).started) }
}

/** The company's first triage sync time, set once (the start of automatic exclusion). */
async function startedAtFor(service, companyId, row, now) {
  if (row.triage_started_at) return row.triage_started_at
  const { error } = await timed(
    service.from('outreach_sources').update({ triage_started_at: now.toISOString() }).eq('company_id', companyId).is('triage_started_at', null)
  )
  if (error) throw error
  const { data, error: readError } = await timed(service.from('outreach_sources').select('triage_started_at').eq('company_id', companyId).maybeSingle())
  if (readError) throw readError
  return data?.triage_started_at || now.toISOString()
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
  const calls = Math.min(EMAILS_CALLS_PER_RUN, Math.max(0, callsMax))
  const budget = { calls, list: Math.max(1, calls - BODY_RESERVE) }
  const report = {
    read: 0,
    inserted: 0,
    updated: 0,
    classified: 0,
    pending: 0,
    excluded: 0,
    excludeFailed: 0,
    conflicts: 0,
    noAiKey: false,
    truncated: false,
    errors: [],
  }
  const note = (msg) => {
    if (msg && !report.errors.includes(msg) && report.errors.length < 5) report.errors.push(String(msg).slice(0, 300))
  }
  const startedAt = await startedAtFor(service, companyId, row, now)

  // 1. Read new replies and keep one row per campaign + lead; the stalest campaign first.
  // triage_synced: { <campaign id>: sync point, started: { <campaign id>: first sync } }.
  const synced = objectOf(row.triage_synced)
  const nextSynced = Object.fromEntries(ids.filter((id) => typeof synced[id] === 'string').map((id) => [id, synced[id]]))
  const started = objectOf(synced.started)
  const nextStarted = Object.fromEntries(ids.map((id) => [id, typeof started[id] === 'string' ? started[id] : now.toISOString()]))
  nextSynced.started = nextStarted
  const starts = { company: startedAt, campaigns: nextStarted }
  const existing = await loadThreads(service, companyId)
  const byKey = new Map(existing.map((r) => [keyOf(r.campaign_id, r.lead_email), r]))
  const applyPlan = async (campaignId, lead, old, latest) => {
    const plan = planThreadUpdate(old, latest)
    if (plan.op !== 'update') return 0
    const { data, error } = await timed(
      pk(service.from('outreach_reply_threads').update({ ...plan.fields, updated_at: new Date().toISOString() }), companyId, campaignId, lead)
        .eq('last_email_id', old.last_email_id)
        .select('company_id')
    )
    if (error) throw error
    return (data || []).length
  }
  let limited = false
  for (const campaignId of syncOrder(ids, synced)) {
    if (limited || late() || budget.list <= 0 || budget.calls <= 0) {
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
    const latestOf = new Map()
    for (const [lead, list] of byLead) {
      const latest = pickLatest(list)
      if (!latest) continue
      latestOf.set(lead, latest)
      const old = byKey.get(keyOf(campaignId, lead)) || null
      if (!old) inserts.push({ company_id: companyId, campaign_id: campaignId, lead_email: lead, ...planThreadUpdate(null, latest).fields })
      else report.updated += await applyPlan(campaignId, lead, old, latest)
    }
    // Reminders carry more fields (labelled and resolved at once), so they are inserted
    // apart: one bulk insert needs the same columns in every row.
    const notices = inserts
      .filter((x) => latestOf.get(x.lead_email).notice)
      .map((x) => ({ ...x, ...noticeFields(x.last_email_id) }))
    const replies = inserts.filter((x) => !latestOf.get(x.lead_email).notice)
    for (const batch of [replies, notices].filter((b) => b.length)) {
      const { data, error } = await timed(
        service
          .from('outreach_reply_threads')
          .upsert(batch, { onConflict: 'company_id,campaign_id,lead_email', ignoreDuplicates: true })
          .select('lead_email')
      )
      if (error) throw error
      const mine = new Set((data || []).map((r) => r.lead_email))
      report.inserted += mine.size
      // Another run inserted these first: read them and update by the same rules, so a
      // newer reply read here is never dropped.
      for (const ins of batch.filter((x) => !mine.has(x.lead_email))) {
        const { data: other, error: readError } = await timed(
          pk(service.from('outreach_reply_threads').select('*'), companyId, campaignId, ins.lead_email).maybeSingle()
        )
        if (readError) throw readError
        if (other) report.updated += await applyPlan(campaignId, ins.lead_email, other, latestOf.get(ins.lead_email))
      }
    }
    // The sync point moves only after this campaign's rows are written.
    if (res.next) nextSynced[campaignId] = res.next
  }
  if (JSON.stringify(nextSynced) !== JSON.stringify(objectOf(row.triage_synced))) {
    const { error } = await timed(service.from('outreach_sources').update({ triage_synced: nextSynced }).eq('company_id', companyId))
    if (error) throw error
  }

  // 2. Sort what is new. Automatic replies need no AI call. A failed AI call leaves the
  // reply to be sorted (CLASS_ATTEMPTS_MAX tries); no AI key leaves it untouched.
  let threads = await loadThreads(service, companyId)
  const todo = threads.filter((t) => ids.includes(t.campaign_id) && t.last_email_id && isPending(t))
  todo.sort((a, b) => String(b.last_reply_at || '').localeCompare(String(a.last_reply_at || '')))
  for (const t of todo.filter((x) => x.is_auto)) {
    if (await writeClass(service, companyId, t, triageResult({ auto: true }))) report.classified += 1
  }
  const noKey = !String(process.env.ANTHROPIC_API_KEY || '').trim()
  report.noAiKey = noKey
  let stop = false
  await mapLimit(
    noKey ? [] : todo.filter((x) => !x.is_auto).slice(0, Math.max(0, classifyMax)),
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
      if (reply.notice) {
        // The listing did not say who sent it; the email itself does.
        if (await writeClass(service, companyId, t, noticeFields(t.last_email_id))) report.classified += 1
        return
      }
      const auto = reply.auto || t.is_auto
      if (auto) {
        if (await writeClass(service, companyId, t, { ...triageResult({ auto: true }), instantly_score: score })) report.classified += 1
        return
      }
      const text = bodyText(email)
      const ai = await askAi({ subject: reply.subject, text })
      if (ai.status === 'nokey') return
      if (ai.status === 'failed') {
        note(ai.error)
        if (await failedAttempt(service, companyId, t)) report.classified += 1
        return
      }
      const empty = !latestMessageText(text)
      const fields = { ...triageResult({ auto: false, score, parsed: ai.parsed, empty }), instantly_score: score }
      if (await writeClass(service, companyId, t, fields)) report.classified += 1
    }
  )

  // 3. The one automatic delete, guarded by needsAutoExclude (certain "no" since the
  // triage started), never over a newer different answer in another campaign, failed
  // ones backed off, never started with too little time left.
  threads = await loadThreads(service, companyId)
  const mine = threads.filter((t) => ids.includes(t.campaign_id))
  const candidates = excludeOrder(mine.filter((x) => needsAutoExclude(x, starts) && excludeDue(x, now)))
  let done = 0
  for (const c of candidates) {
    if (done >= EXCLUDE_PER_RUN || late.left() < ids.length * EXCLUDE_MIN_MS) break
    // Read again right before deleting: the row and the address's other threads may
    // have changed (a new reply, a move, another run).
    const { data: t, error: readError } = await timed(pk(service.from('outreach_reply_threads').select('*'), companyId, c.campaign_id, c.lead_email).maybeSingle())
    if (readError) throw readError
    if (!t || !needsAutoExclude(t, starts) || !excludeDue(t, now)) continue
    const { data: sameLead, error: leadError } = await timed(
      service.from('outreach_reply_threads').select('*').eq('company_id', companyId).eq('lead_email', t.lead_email)
    )
    if (leadError) throw leadError
    const conflict = crossCampaignConflict(
      t,
      (sameLead || []).filter((x) => ids.includes(x.campaign_id))
    )
    if (conflict === 'wait') continue
    if (conflict === 'conflict') {
      if (await writeClass(service, companyId, t, { class: 'not_sure', class_reason: REASON_CONFLICT })) report.conflicts += 1
      continue
    }
    done += 1
    try {
      const res = await excludeAddress(service, companyId, ids, t, late)
      if (res.skipped) break
      if (res.ok) report.excluded += 1
      else report.excludeFailed += 1
    } catch (err) {
      report.excludeFailed += 1
      note(err?.message || String(err))
    }
  }
  if (done || report.conflicts) threads = await loadThreads(service, companyId)
  const kept = threads.filter((t) => ids.includes(t.campaign_id))
  report.pending = kept.filter((t) => !isResolved(t) && isPending(t)).length
  return { ...report, startedAt, starts, threads: kept }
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
  const { row, ids, key } = await sourceFor(service, companyId)
  let sync
  try {
    sync = await syncThreads(service, companyId, { budgetMs: VIEW_SYNC_MS, callsMax: VIEW_CALLS })
  } catch (err) {
    if (err instanceof OutreachError && err.statusCode === 400) throw err
    // The database or Instantly failed before anything was sorted: show what is stored.
    sync = { errors: [err?.message || String(err)], truncated: true, pending: 0, threads: null, startedAt: row.triage_started_at || null, starts: startsOf(row) }
  }
  const threads = sync.threads || (await loadThreads(service, companyId)).filter((t) => ids.includes(t.campaign_id))
  const grouped = groupThreads(threads, { starts: sync.starts })
  const campaigns = await campaignInfo(key, ids)
  return {
    ...grouped,
    campaigns,
    stop: stopOnReplySummary(campaigns),
    syncError: (sync.errors || []).join(' · '),
    truncated: Boolean(sync.truncated),
    // Sorting needs ANTHROPIC_API_KEY; without it replies stay "still being sorted".
    noAiKey: !String(process.env.ANTHROPIC_API_KEY || '').trim(),
    autoExcludeSince: sync.startedAt || null,
    syncedAt: new Date().toISOString(),
  }
}

/** The thread row the request names (campaign must be a saved one), with the source's triage start. */
async function threadFor(service, companyId, body) {
  const { row: src, ids } = await sourceFor(service, companyId)
  const campaignId = lower(body.campaignId)
  const lead = lower(body.leadEmail)
  if (!UUID_RE.test(campaignId) || !ids.includes(campaignId)) throw new OutreachError("That campaign is not one of this company's campaigns", 403)
  if (!EMAIL_RE.test(lead) || lead.length > 320) throw new OutreachError('Bad lead address')
  const { data, error } = await pk(service.from('outreach_reply_threads').select('*'), companyId, campaignId, lead).maybeSingle()
  if (error) throw error
  if (!data) throw new OutreachError('That reply was not found', 404)
  return Object.assign(data, { _starts: startsOf(src), _ids: ids })
}

/** A row as the list shows it (shapeThreadRow reads only the stored fields). */
const shown = (row, t) => shapeThreadRow(row, { starts: t._starts })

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
    row: shown({ ...t, opened_email_id: t.last_email_id }, t),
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
  return { row: shown(data[0], t) }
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
  return { row: shown(data[0], t) }
}

/**
 * The CEO's "Exclude this address" / "Exclude all": each named thread's address is
 * excluded as that address only from every saved campaign (the same exclusion the
 * automatic path uses), within EXCLUDE_ACTION_MS. Honest result per address; those not
 * reached in time are listed as left.
 */
export async function excludeThreads(service, companyId, body = {}) {
  const items = Array.isArray(body.items) ? body.items : []
  if (!items.length) throw new OutreachError('Nothing to exclude')
  if (items.length > EXCLUDE_ACTION_MAX) throw new OutreachError(`At most ${EXCLUDE_ACTION_MAX} at a time`)
  const late = deadline(EXCLUDE_ACTION_MS)
  const results = []
  for (const item of items) {
    const named = { campaignId: lower(item?.campaignId), lead: lower(item?.leadEmail) }
    try {
      const t = await threadFor(service, companyId, item || {})
      if (t.excluded_at) {
        results.push({ ...named, outcome: 'already' })
        continue
      }
      const res = await excludeAddress(service, companyId, t._ids, t, late)
      if (res.skipped) {
        results.push({ ...named, outcome: 'left' })
        continue
      }
      const { data } = await timed(pk(service.from('outreach_reply_threads').select('*'), companyId, t.campaign_id, t.lead_email).maybeSingle())
      results.push({ ...named, outcome: res.ok ? 'excluded' : 'failed', error: res.error, row: data ? shown(data, t) : null })
    } catch (err) {
      // A bad or missing item does not stop the others.
      results.push({ ...named, outcome: 'failed', error: String(err?.message || err).slice(0, 300) })
    }
  }
  return {
    results,
    excluded: results.filter((r) => r.outcome === 'excluded').length,
    failed: results.filter((r) => r.outcome === 'failed').length,
    left: results.filter((r) => r.outcome === 'left').length,
  }
}

// --- the webhook ------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// A failed summary send is tried once more after this.
const SEND_RETRY_MS = 5000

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
 * One company's summary, when due; sent every day, also when nothing is open. Sync first (bounded), then claim the Pacific date
 * (UPDATE … WHERE digest_sent_on IS DISTINCT FROM today RETURNING: only one run gets it),
 * then send, and if the send fails, once more after SEND_RETRY_MS (time allowing).
 * Only one cron run a day falls in the 17:00 Pacific hour (00:00 UTC in summer, 01:00
 * UTC in winter), so a send that still fails is not retried that day: the date is
 * given back (a manual or duplicate run that same hour could send it) and the error is
 * shown in Setup.
 */
async function digestFor(service, src, now, late, retryMs = SEND_RETRY_MS) {
  const companyId = src.company_id
  const today = pacificParts(now).date
  let syncError = ''
  try {
    await syncThreads(service, companyId, { budgetMs: Math.min(DIGEST_SYNC_MS, late.left()), now })
  } catch (err) {
    // Not fatal: the summary goes out from what is stored, and says it could not check.
    syncError = String(err?.message || 'the check failed').slice(0, 200)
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
    syncError,
  })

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
    try {
      await sendEmail({ to: row.alert_email, subject: mail.subject, text: mail.text, html: mail.html })
    } catch (first) {
      if (late.left() < retryMs + 15000) throw first
      await sleep(retryMs)
      await sendEmail({ to: row.alert_email, subject: mail.subject, text: mail.text, html: mail.html })
    }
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
export async function runDigests(service, { now = new Date(), budgetMs = 200000, retryMs = SEND_RETRY_MS } = {}) {
  const pacific = pacificParts(now)
  if (pacific.hour !== DIGEST_HOUR) return { due: false, pacific, results: [] }
  const late = deadline(budgetMs)
  const { data, error } = await timed(service.from('outreach_sources').select('company_id, digest_sent_on').neq('alert_email', ''))
  if (error) throw error
  // The longest without a summary first, so a run cut short by the budget is fair.
  const queue = [...(data || [])].sort((a, b) => String(a.digest_sent_on || '').localeCompare(String(b.digest_sent_on || '')))
  const results = []
  for (const src of queue) {
    if (!digestDue(now, src.digest_sent_on)) {
      results.push({ companyId: src.company_id, skipped: 'already sent today' })
      continue
    }
    if (late()) {
      results.push({ companyId: src.company_id, skipped: 'time budget' })
      continue
    }
    try {
      results.push(await digestFor(service, src, now, late, retryMs))
    } catch (err) {
      results.push({ companyId: src.company_id, error: err?.message || 'summary failed' })
    }
  }
  return { due: true, pacific, results }
}
