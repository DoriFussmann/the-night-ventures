// Analytics → Outreach → Replies, server side: the replies list and one thread (read
// from Instantly's GET /emails), and the email alert on new replies.
//
// Reading: only received mail of a campaign saved for the company is ever returned
// (keepReplies / shapeThread are strict). Nothing here marks mail read, replies, or
// changes a campaign.
//
// Alerts: saving an address creates one Instantly webhook per saved campaign (event
// reply_received) pointing at /api/audit-snapshot?action=analytics.outreach.hook&company=…
// with a random secret in the x-tnv-hook header; only the secret's SHA-256 is stored.
// A delivery's body is never read: it only triggers checkReplies, which asks Instantly
// itself for replies filed since the last check. The daily analytics cron runs the
// same check as a safety net.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Resend } from 'resend'
import { OutreachError, instantly, loadSource, publicAlerts, qs, readKey } from './outreachServer.js'
import { loadExclusions } from './outreachControlsServer.js'
import { excludedBy } from './outreachControls.js'
import {
  HOOK_SLOT_MS,
  alertSince,
  buildAlertEmail,
  hookDecision,
  hookWaitMs,
  nextCheckedAt,
  keepReplies,
  normalizeAlertEmail,
  normalizeCursor,
  pickAlerts,
  retrySeconds,
  shapeReply,
  shapeThread,
  sortReplies,
} from './outreachReplies.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EMAIL_ID_RE = /^[A-Za-z0-9_-]{1,100}$/
// GET /emails allows 20 requests a minute: one list call touches at most this many
// campaigns, one after another; the rest stay in the cursor for "Load more".
const LIST_CAMPAIGNS_PER_CALL = 5
const LIST_PAGE = 50
const THREAD_PAGE = 100
// A check reads at most this many pages of 100 per campaign (newest first).
const CHECK_PAGES = 3
// A webhook delivery waits for its check; stop starting Instantly calls after this.
const HOOK_BUDGET_MS = 25000
// Each Supabase call of the alert path gives up after this; the Resend send after SEND_TIMEOUT_MS.
const DB_TIMEOUT_MS = 10000
const SEND_TIMEOUT_MS = 10000
const HOOK_NAME = 'TNV reply alert'
const UNPLACED = "Instantly's answer did not say which campaign these emails belong to; nothing is shown"
const UNTYPED = "Instantly's answer did not say which of these emails were received; nothing is shown"

function lower(value) {
  return String(value ?? '').trim().toLowerCase()
}

export function sha256(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

function sameHex(a, b) {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}

function hookMap(row) {
  const v = row?.alert_hooks
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
}

function alertsOn(row) {
  return Boolean(row?.alert_email && row?.alert_secret_hash)
}

/** A 429 from Instantly, said plainly. Other errors pass through. */
function rateLimited(err) {
  if (err?.statusCode !== 429) return err
  return new OutreachError(`Instantly is limiting requests; try again in ${retrySeconds(err.retryAfter)} seconds`, 429)
}

async function getEmails(key, params) {
  try {
    return await instantly(key, 'GET', `/emails${qs(params)}`)
  } catch (err) {
    throw rateLimited(err)
  }
}

function strictReplies(data, campaignIds) {
  const items = Array.isArray(data?.items) ? data.items : []
  const { kept, unplaced, untyped } = keepReplies(items, campaignIds)
  if (unplaced) throw new OutreachError(UNPLACED, 502)
  if (untyped) throw new OutreachError(UNTYPED, 502)
  return { rows: kept.map(shapeReply), next: typeof data?.next_starting_after === 'string' ? data.next_starting_after : '' }
}

async function sourceFor(service, companyId) {
  const row = await loadSource(service, companyId)
  const ids = row?.campaign_ids || []
  if (!row?.api_key_enc || !ids.length) throw new OutreachError('Connect Instantly and choose campaigns in Setup first')
  return { row, ids, key: readKey(row) }
}

// --- the list -------------------------------------------------------------------

/**
 * One page of replies: up to 50 per campaign, for the chosen campaign or every saved
 * one (at most five campaigns a call, one after another). Auto-replies are hidden
 * unless asked for. A 429 part-way keeps what was read and that campaign's cursor.
 */
export async function listReplies(service, companyId, body = {}) {
  const { ids, key } = await sourceFor(service, companyId)
  const asked = lower(body.campaignId)
  if (asked && (!UUID_RE.test(asked) || !ids.includes(asked))) throw new OutreachError("That campaign is not one of this company's campaigns", 403)
  const chosen = asked ? [asked] : ids
  const cursor = normalizeCursor(body.cursor || null, chosen)
  const includeAuto = body.includeAuto === true
  const next = { ...cursor }
  const rows = []
  let error = ''
  for (const campaignId of Object.keys(cursor).slice(0, LIST_CAMPAIGNS_PER_CALL)) {
    let data
    try {
      data = await getEmails(key, {
        campaign_id: campaignId,
        email_type: 'received',
        preview_only: 'true',
        sort_order: 'desc',
        limit: LIST_PAGE,
        starting_after: cursor[campaignId],
      })
    } catch (err) {
      // Nothing read yet: say so as an error. Otherwise keep what was read.
      if (!rows.length) throw err
      error = err?.message || String(err)
      break
    }
    const page = strictReplies(data, [campaignId])
    rows.push(...page.rows)
    if (page.next) next[campaignId] = page.next
    else delete next[campaignId]
  }
  const shown = sortReplies(includeAuto ? rows : rows.filter((r) => !r.auto))
  return {
    rows: shown,
    cursor: Object.keys(next).length ? next : null,
    unread: shown.filter((r) => r.unread).length,
    autoHidden: includeAuto ? 0 : rows.length - shown.length,
    error,
  }
}

// --- one reply and its thread -------------------------------------------------------

/**
 * One reply with its thread as plain text. Refused unless it is received mail of a
 * saved campaign. The thread (search thread:<id>) is filtered to that campaign too.
 * Also says whether the lead is already excluded from that campaign.
 */
export async function getReply(service, companyId, body = {}) {
  const emailId = String(body.emailId || '').trim()
  if (!EMAIL_ID_RE.test(emailId)) throw new OutreachError('Bad email id')
  const { ids, key } = await sourceFor(service, companyId)
  let email
  try {
    email = await instantly(key, 'GET', `/emails/${encodeURIComponent(emailId)}`)
  } catch (err) {
    // Same answer whether Instantly has no such email or it is someone else's.
    if (err?.statusCode === 429) throw rateLimited(err)
    if (err?.statusCode === 502 && /Instantly 404/.test(err?.message || '')) throw new OutreachError('That reply was not found', 404)
    throw err
  }
  const { kept } = keepReplies([email], ids)
  if (!kept.length) throw new OutreachError('That reply was not found', 404)
  const reply = shapeReply(email)
  const campaignId = reply.campaignId

  let items = [email]
  let threadError = ''
  if (reply.threadId) {
    try {
      const data = await getEmails(key, { search: `thread:${reply.threadId}`, campaign_id: campaignId, limit: THREAD_PAGE })
      const found = Array.isArray(data?.items) ? data.items : []
      items = [email, ...found.filter((e) => String(e?.thread_id || '') === reply.threadId)]
    } catch (err) {
      threadError = `Only this email is shown: the rest of the thread could not be read (${err?.message || err}).`
    }
  }
  // The opened email comes first in `items`; shapeThread drops its duplicate from the search.
  const thread = shapeThread(items, campaignId)

  const exclusions = await loadExclusions(service, companyId, campaignId)
  const by = reply.lead ? excludedBy({ email: reply.lead }, exclusions) : null
  return {
    reply,
    campaignId,
    thread,
    threadError,
    lead: reply.lead,
    excluded: Boolean(by),
    excludedBy: by ? lower(by.email) : '',
  }
}

// --- alerts: settings ------------------------------------------------------------------

/** A private, loopback or link-local host (IPv4 or IPv6 literal): Instantly cannot reach it. */
export function privateHost(host) {
  const h = lower(host).replace(/:\d{1,5}$/, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h.startsWith('[') || h.includes(':')) {
    // Any IPv6 literal ([::1], fe80::, fc00::/fd00:: …) is refused; a public app has a name.
    return true
  }
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

/**
 * The app's public base URL for the webhook target and the alert's link: Vercel's
 * production domain when Vercel exposes it (so a save from a preview deployment still
 * points at production), else the host the request came in on.
 */
export function publicBase(req) {
  const fromEnv = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || '').trim()
  const forwarded = String(req?.headers?.['x-forwarded-host'] || '').split(',')[0].trim()
  const raw = lower(fromEnv || forwarded || req?.headers?.host || '').replace(/^https?:\/\//, '')
  const host = raw.startsWith('[') ? raw.replace(/\].*$/, ']') : raw.replace(/\/.*$/, '')
  if (privateHost(host)) {
    throw new OutreachError('Alerts need the app at a public address; save them from the deployed app, not a local or private one')
  }
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(host) || !host.includes('.')) {
    throw new OutreachError('Alerts need the app at a public address; this one cannot be reached by Instantly')
  }
  return `https://${host}`
}

export function hookUrl(base, companyId) {
  return `${base}/api/audit-snapshot?action=analytics.outreach.hook&company=${companyId}`
}

/** Delete webhooks; each failure is reported with its id (delete it in Instantly). */
async function deleteHooks(key, hooks) {
  const deleted = []
  const failed = []
  for (const [campaignId, hookId] of Object.entries(hooks)) {
    if (typeof hookId !== 'string' || !hookId) continue
    try {
      // ASSUMED, not verified: DELETE /webhooks/{id}.
      await instantly(key, 'DELETE', `/webhooks/${encodeURIComponent(hookId)}`)
      deleted.push(campaignId)
    } catch (err) {
      failed.push({ campaignId, hookId, error: err?.message || String(err) })
    }
  }
  return { deleted, failed }
}

/**
 * Turn alerts on (a valid address) or off (''). Old webhooks are deleted first (a
 * failed delete is reported, not fatal). On: a new secret, then one webhook per saved
 * campaign. When alerts were off, alerts_on_at and alerts_checked_at become now, so
 * replies filed before alerts were turned on never alert. The webhook map is written
 * once, at the end: a run killed half-way leaves the earlier map tracked.
 * alert_hooks keeps every saved campaign: its webhook id, or '' when creating it failed.
 */
export async function saveAlerts(service, companyId, body, req) {
  const email = normalizeAlertEmail(body.email)
  const report = { deleted: 0, deleteFailed: [], created: [], createFailed: [], untracked: [] }
  let src
  try {
    src = await sourceFor(service, companyId)
  } catch (err) {
    // Turning alerts off must work even when the saved key no longer does.
    const row = email ? null : await loadSource(service, companyId)
    if (!row) throw err
    src = { row, ids: row.campaign_ids || [], key: '' }
    report.deleteFailed = Object.entries(hookMap(row))
      .filter(([, hookId]) => typeof hookId === 'string' && hookId)
      .map(([campaignId, hookId]) => ({ campaignId, hookId, error: err?.message || String(err) }))
  }
  const { row, ids, key } = src
  const base = email ? publicBase(req) : ''
  const nowIso = new Date().toISOString()

  if (key) {
    const old = await deleteHooks(key, hookMap(row))
    report.deleted = old.deleted.length
    report.deleteFailed = old.failed
  }
  // Old webhooks that could not be deleted stay in the map (deleted again next time)
  // unless the campaign gets a new entry.
  const leftovers = Object.fromEntries(report.deleteFailed.map((f) => [f.campaignId, f.hookId]))

  if (!email) {
    const { data, error } = await service
      .from('outreach_sources')
      .update({ alert_email: '', alert_hooks: leftovers, alert_secret_hash: '', alerts_error: '', alerts_pending_until: null, updated_at: nowIso })
      .eq('company_id', companyId)
      .select('*')
      .single()
    if (error) throw error
    return { alerts: publicAlerts(data), report }
  }

  const wasOn = alertsOn(row)
  const secret = randomBytes(32).toString('hex')
  // Stored before the webhooks exist, so their first delivery already matches.
  const { error: saveError } = await service
    .from('outreach_sources')
    .update({
      alert_email: email,
      alert_secret_hash: sha256(secret),
      ...(wasOn ? {} : { alerts_on_at: nowIso, alerts_checked_at: nowIso, alerts_hook_at: null }),
      alert_base_url: base,
      alerts_error: '',
      updated_at: nowIso,
    })
    .eq('company_id', companyId)
  if (saveError) throw saveError

  const hooks = {}
  for (const campaignId of ids) {
    try {
      const hook = await instantly(key, 'POST', '/webhooks', {
        target_hook_url: hookUrl(base, companyId),
        campaign: campaignId,
        name: HOOK_NAME,
        event_type: 'reply_received',
        headers: { 'x-tnv-hook': secret },
      })
      const id = String(hook?.id || '')
      if (!id) throw new OutreachError('Instantly did not return the webhook id', 502)
      hooks[campaignId] = id
      report.created.push({ campaignId, active: hook?.status == null ? null : Number(hook.status) === 1 })
    } catch (err) {
      hooks[campaignId] = ''
      report.createFailed.push({ campaignId, error: err?.message || String(err) })
    }
  }
  // A leftover old webhook stays tracked only for a campaign no longer saved (so the
  // next save deletes it again); one for a saved campaign is replaced and reported.
  for (const [campaignId, hookId] of Object.entries(leftovers)) {
    if (campaignId in hooks) report.untracked.push({ campaignId, hookId })
    else hooks[campaignId] = hookId
  }
  const { data, error } = await service
    .from('outreach_sources')
    .update({ alert_hooks: hooks, updated_at: new Date().toISOString() })
    .eq('company_id', companyId)
    .select('*')
    .single()
  if (error) {
    throw new OutreachError(
      `Webhooks were created in Instantly (${Object.values(hooks).filter(Boolean).join(', ') || 'none'}) but not saved here: ${error.message}. Delete them in Instantly and save again.`,
      500
    )
  }
  return { alerts: publicAlerts(data), report }
}

/** Best effort, before the source is removed: delete its webhooks in Instantly. */
export async function dropAlertHooks(service, companyId) {
  const row = await loadSource(service, companyId)
  const hooks = hookMap(row)
  if (!Object.values(hooks).some((v) => typeof v === 'string' && v)) return { deleted: 0, failed: [] }
  const res = await deleteHooks(readKey(row), hooks)
  return { deleted: res.deleted.length, failed: res.failed }
}

// --- alerts: the webhook and the check ----------------------------------------------------

/** A Supabase query that gives up after DB_TIMEOUT_MS instead of hanging. */
function timed(query) {
  return typeof query?.abortSignal === 'function' ? query.abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS)) : query
}

/** A promise that rejects with `message` after `ms`. */
function withTimeout(promise, ms, message) {
  let timer
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new OutreachError(message, 504)), ms)
  })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

/**
 * Is this a delivery of the company's own webhook? The row when alerts are on and the
 * x-tnv-hook header hashes to the stored hash, else null. Callers answer every null
 * the same way. A match records the ping (alerts_hook_at).
 */
export async function hookAllowed(service, companyId, secret) {
  if (!UUID_RE.test(String(companyId || '')) || typeof secret !== 'string' || secret.length < 16 || secret.length > 200) return null
  const { data, error } = await timed(
    service.from('outreach_sources').select('alert_email, alert_secret_hash, alerts_checked_at').eq('company_id', companyId).maybeSingle()
  )
  if (error) throw error
  if (!alertsOn(data) || !sameHex(sha256(secret), data.alert_secret_hash)) return null
  await timed(service.from('outreach_sources').update({ alerts_hook_at: new Date().toISOString() }).eq('company_id', companyId)).then(
    () => {},
    () => {}
  )
  return data
}

/**
 * Claim the company's single waiting slot (atomic: only one delivery gets it while it
 * is held). True when this delivery got it.
 */
async function claimSlot(service, companyId, now = new Date()) {
  const nowIso = now.toISOString()
  const { data, error } = await timed(
    service
      .from('outreach_sources')
      .update({ alerts_pending_until: new Date(now.getTime() + HOOK_SLOT_MS).toISOString() })
      .eq('company_id', companyId)
      .or(`alerts_pending_until.is.null,alerts_pending_until.lt."${nowIso}"`)
      .select('company_id')
  )
  if (error) throw error
  return (data || []).length > 0
}

async function releaseSlot(service, companyId) {
  await timed(service.from('outreach_sources').update({ alerts_pending_until: null }).eq('company_id', companyId)).then(
    () => {},
    (err) => console.error('outreach hook: slot not released:', err?.message || err)
  )
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * A webhook delivery's check. At most one check per company per ~30 s: with no recent
 * check it runs now; otherwise one delivery claims the waiting slot, waits until 30 s
 * after the last check and runs it (covering every reply of the burst so far), and the
 * others answer at once. The slot is released before the check starts, so a reply that
 * arrives during the check gets a waiter of its own.
 */
export async function checkRepliesForHook(service, companyId, row) {
  const waitMs = hookWaitMs(row?.alerts_checked_at)
  const claimed = waitMs > 0 ? await claimSlot(service, companyId) : false
  const decision = hookDecision({ waitMs, claimed })
  if (decision.run === 'skip') return { skipped: 'another delivery is waiting' }
  if (decision.run === 'wait') {
    try {
      await sleep(decision.ms)
    } finally {
      await releaseSlot(service, companyId)
    }
  }
  const end = Date.now() + HOOK_BUDGET_MS
  return checkReplies(service, companyId, { late: () => Date.now() > end })
}

async function sendAlert({ to, subject, text, html }) {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim()
  if (!apiKey) throw new OutreachError('Email sending is not configured (RESEND_API_KEY)', 500)
  const resend = new Resend(apiKey)
  const { error } = await withTimeout(
    resend.emails.send({
      from: process.env.RESEND_FROM_EMAIL || 'The Night Ventures <onboarding@resend.dev>',
      to: [to],
      subject,
      text,
      html,
    }),
    SEND_TIMEOUT_MS,
    'Resend did not answer in time; the alert may not have been sent'
  )
  if (error) throw new OutreachError(`Resend: ${String(error.message || error.name || 'send failed').slice(0, 200)}`, 502)
}

async function recordError(service, companyId, message) {
  await timed(
    service
      .from('outreach_sources')
      .update({ alerts_error: String(message || '').slice(0, 500) })
      .eq('company_id', companyId)
  ).then(
    () => {},
    () => {}
  )
}

/** Campaign names for the alert (only asked for when there is more than one campaign). */
async function campaignNames(key, ids) {
  const out = {}
  for (const id of ids) {
    try {
      const c = await instantly(key, 'GET', `/campaigns/${encodeURIComponent(id)}`)
      if (c?.name) out[id] = String(c.name)
    } catch {
      // The alert goes out without this campaign's name.
    }
  }
  return out
}

/**
 * Look for real replies filed since the last check (minus the overlap, never before
 * alerts were turned on) in every saved campaign and email the new ones. Listings are
 * read oldest first. Each reply is claimed in outreach_reply_alerts (insert, on
 * conflict do nothing) before the email and alerted only if this run inserted it. If
 * the email cannot be sent the claims are deleted, so the next run retries.
 * alerts_checked_at moves on only after a successful run that read every campaign; a
 * campaign whose listing was cut short holds it at the newest reply read there.
 * @param {{ late?: () => boolean, now?: Date }} [options]
 */
export async function checkReplies(service, companyId, { late = () => false, now = new Date() } = {}) {
  const { data: row, error: loadError } = await timed(service.from('outreach_sources').select('*').eq('company_id', companyId).maybeSingle())
  if (loadError) throw loadError
  if (!alertsOn(row)) return { skipped: 'alerts off' }
  const ids = row.campaign_ids || []
  if (!row.api_key_enc || !ids.length) return { skipped: 'not configured' }
  const startedAt = now.toISOString()
  const since = alertSince(row.alerts_checked_at, row.alerts_on_at, now)

  try {
    if (!String(process.env.RESEND_API_KEY || '').trim()) throw new OutreachError('Email sending is not configured (RESEND_API_KEY)', 500)
    const key = readKey(row)
    const found = []
    const truncatedNewest = []
    let complete = true
    for (const campaignId of ids) {
      let after = ''
      const seen = []
      for (let page = 0; page < CHECK_PAGES; page += 1) {
        if (late()) {
          complete = false
          break
        }
        const data = await getEmails(key, {
          campaign_id: campaignId,
          email_type: 'received',
          preview_only: 'true',
          sort_order: 'asc',
          limit: 100,
          min_timestamp_created: since,
          starting_after: after,
        })
        const res = strictReplies(data, [campaignId])
        seen.push(...res.rows)
        after = res.next
        if (!after) break
        if (page === CHECK_PAGES - 1) {
          const newest = seen.map((r) => r.at).filter(Boolean).sort().pop()
          // Nothing datable read: hold the check point where it was.
          truncatedNewest.push(newest || since)
        }
      }
      found.push(...seen)
      if (!complete) break
    }

    const fresh = pickAlerts(found, since)
    let alerted = 0
    if (fresh.length) {
      const claims = fresh.map((r) => ({ company_id: companyId, email_id: r.id, campaign_id: r.campaignId, lead_email: r.lead }))
      // ON CONFLICT DO NOTHING ... RETURNING: only rows this run inserted come back.
      const { data: inserted, error } = await timed(
        service.from('outreach_reply_alerts').upsert(claims, { onConflict: 'company_id,email_id', ignoreDuplicates: true }).select('email_id')
      )
      if (error) throw error
      const mine = new Set((inserted || []).map((r) => r.email_id))
      const toSend = fresh.filter((r) => mine.has(r.id))
      if (toSend.length) {
        try {
          const { data: company } = await timed(service.from('companies').select('name').eq('id', companyId).maybeSingle())
          const base = row.alert_base_url || ''
          const mail = buildAlertEmail({
            companyName: company?.name || '',
            replies: toSend,
            link: base ? `${base}/company/${companyId}/analytics?view=outreach` : 'https://app.instantly.ai/app/unibox',
            campaignNames: ids.length > 1 ? await campaignNames(key, [...new Set(toSend.map((r) => r.campaignId))]) : {},
          })
          await sendAlert({ to: row.alert_email, ...mail })
          alerted = toSend.length
        } catch (err) {
          const { error: undoError } = await timed(
            service
              .from('outreach_reply_alerts')
              .delete()
              .eq('company_id', companyId)
              .in(
                'email_id',
                toSend.map((r) => r.id)
              )
          ).then(
            (r) => r,
            (e) => ({ error: e })
          )
          if (undoError) {
            const n = toSend.length
            throw new OutreachError(
              `${err?.message || err}. ${n} repl${n === 1 ? 'y was' : 'ies were'} not alerted and will not be retried (the record of them could not be undone: ${undoError.message || undoError})`,
              500
            )
          }
          throw err
        }
      }
    }

    const patch = { alerts_error: '' }
    if (complete) patch.alerts_checked_at = nextCheckedAt(startedAt, truncatedNewest)
    const { error: updateError } = await timed(service.from('outreach_sources').update(patch).eq('company_id', companyId))
    if (updateError) throw updateError
    return { alerted, found: fresh.length, complete, truncated: truncatedNewest.length > 0 }
  } catch (err) {
    const message = err?.message || String(err)
    await recordError(service, companyId, message)
    return { alerted: 0, error: message }
  }
}

/** The daily cron's safety net: every company with alerts on, one after another, within the budget. */
export async function checkAllReplies(service, { budgetMs = 60000 } = {}) {
  const end = Date.now() + budgetMs
  const late = () => Date.now() > end
  const { data, error } = await timed(service.from('outreach_sources').select('company_id').neq('alert_email', '').neq('alert_secret_hash', ''))
  if (error) throw error
  const results = []
  for (const { company_id: companyId } of data || []) {
    if (late()) {
      results.push({ companyId, skipped: 'time budget' })
      continue
    }
    try {
      const out = await checkReplies(service, companyId, { late })
      results.push({ companyId, alerted: out.alerted || 0, ...(out.error ? { error: out.error } : {}) })
    } catch (err) {
      results.push({ companyId, error: err?.message || 'check failed' })
    }
  }
  return { checked: results.length, results }
}
