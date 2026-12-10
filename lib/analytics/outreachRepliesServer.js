// Analytics → Outreach → Replies, server side: one reply and its thread (read from
// Instantly's GET /emails), the shared strict listing, the webhook settings and the
// daily-summary sender. The triage itself (sync, classes, resolve) is in
// outreachTriageServer.js.
//
// Reading: only received mail of a campaign saved for the company is ever returned
// (keepReplies / shapeThread are strict). Nothing here marks mail read, replies, or
// changes a campaign.
//
// Webhooks: saving the summary address creates one Instantly webhook per saved campaign
// (event reply_received) pointing at /api/audit-snapshot?action=analytics.outreach.hook&company=…
// with a random secret in the x-tnv-hook header; only the secret's SHA-256 is stored.
// A delivery's body is never read: it only triggers a triage sync, which asks Instantly
// itself for replies and sorts them. No email is sent per reply.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Resend } from 'resend'
import { OutreachError, instantly, loadSource, publicAlerts, qs, readKey } from './outreachServer.js'
import { loadExclusions } from './outreachControlsServer.js'
import { excludedBy } from './outreachControls.js'
import { HOOK_SLOT_MS, keepReplies, normalizeAlertEmail, retrySeconds, shapeReply, shapeThread } from './outreachReplies.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const EMAIL_ID_RE = /^[A-Za-z0-9_-]{1,100}$/
const THREAD_PAGE = 100
// Each Supabase call of the hook path gives up after this; the Resend send after SEND_TIMEOUT_MS.
const DB_TIMEOUT_MS = 10000
const SEND_TIMEOUT_MS = 10000
const HOOK_NAME = 'TNV reply triage'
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
export function rateLimited(err) {
  if (err?.statusCode !== 429) return err
  return new OutreachError(`Instantly is limiting requests; try again in ${retrySeconds(err.retryAfter)} seconds`, 429)
}

export async function getEmails(key, params) {
  try {
    return await instantly(key, 'GET', `/emails${qs(params)}`)
  } catch (err) {
    throw rateLimited(err)
  }
}

export function strictReplies(data, campaignIds) {
  const items = Array.isArray(data?.items) ? data.items : []
  const { kept, unplaced, untyped } = keepReplies(items, campaignIds)
  if (unplaced) throw new OutreachError(UNPLACED, 502)
  if (untyped) throw new OutreachError(UNTYPED, 502)
  return { rows: kept.map(shapeReply), next: typeof data?.next_starting_after === 'string' ? data.next_starting_after : '' }
}

export async function sourceFor(service, companyId) {
  const row = await loadSource(service, companyId)
  const ids = row?.campaign_ids || []
  if (!row?.api_key_enc || !ids.length) throw new OutreachError('Connect Instantly and choose campaigns in Setup first')
  return { row, ids, key: readKey(row) }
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

// --- daily summary: settings and webhooks ------------------------------------------------------------------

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

// --- the webhook ----------------------------------------------------

/** A Supabase query that gives up after DB_TIMEOUT_MS instead of hanging. */
export function timed(query) {
  return typeof query?.abortSignal === 'function' ? query.abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS)) : query
}

/** A promise that rejects with `message` after `ms`. */
export function withTimeout(promise, ms, message) {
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
export async function claimSlot(service, companyId, now = new Date()) {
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

export async function releaseSlot(service, companyId) {
  await timed(service.from('outreach_sources').update({ alerts_pending_until: null }).eq('company_id', companyId)).then(
    () => {},
    (err) => console.error('outreach hook: slot not released:', err?.message || err)
  )
}

/** One email through Resend (RESEND_API_KEY, RESEND_FROM_EMAIL), with a time limit. */
export async function sendEmail({ to, subject, text, html }) {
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
    'Resend did not answer in time; the email may not have been sent'
  )
  if (error) throw new OutreachError(`Resend: ${String(error.message || error.name || 'send failed').slice(0, 200)}`, 502)
}

export async function recordError(service, companyId, message) {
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
