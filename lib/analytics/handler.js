// HTTP entry for Analytics. Mounted on api/audit-snapshot.js (300s budget):
//   GET  ?action=analytics.summary&companyId=&days=     signed-in user
//   POST { action: 'analytics.refresh', companyId, ai }  signed-in user
//   POST { action: 'analytics.settings', companyId, gsc, ga4, bing }  signed-in user
//   GET  ?action=analytics.events&companyId=&metric=    signed-in user
//   POST { action: 'analytics.events.analyze', companyId, metric, annotationId? }
//   POST { action: 'analytics.events.save', companyId, event: { id?, date, type, title, detail } }
//   POST { action: 'analytics.events.delete', companyId, id }
//   POST { action: 'analytics.events.annotate', companyId, annotation: { id, verdict, summary, eventIds } }
//   POST ?action=analytics.ingest { token, ua, path }    destination-site middleware (token)
//   GET  ?action=analytics.outreach&companyId=&range=today|7|30|all   signed-in user
//   POST { action: 'analytics.outreach.campaigns', companyId, apiKey? }  list Instantly campaigns
//   POST { action: 'analytics.outreach.save', companyId, apiKey?, campaignIds, utmSource, calApiKey?, calEventTypes, calRemove? }
//   POST { action: 'analytics.outreach.calEventTypes', companyId, calApiKey? }  event types in recent Cal.com bookings
//   POST { action: 'analytics.outreach.remove', companyId }
//   Controls (write to Instantly; only campaigns saved for the company):
//   POST { action: 'analytics.outreach.controls', companyId, campaignId? }  inboxes, holding list
//   POST { action: 'analytics.outreach.controls.saveInboxes', companyId, campaignId, changes: [{ email, field, from, to }] }
//   POST { action: 'analytics.outreach.controls.setHolding', companyId, campaignId }  creates the holding list
//   POST { action: 'analytics.outreach.leads.search', companyId, campaignId, firstName }
//   POST { action: 'analytics.outreach.dnc', companyId }  excluded addresses + contacted count (read only)
//   POST { action: 'analytics.outreach.dnc.contacted', companyId, q?, page? }  already contacted, 100 a page
//   POST { action: 'analytics.outreach.dnc.contactedAll', companyId }  every contacted address (CSV)
//   POST { action: 'analytics.outreach.exclusions.apply', companyId, campaignId, exclude: [{ email, firstName, lastName, companyName }], restore: [{ email, firstName, lastName }], recheck: [email] }
//   POST { action: 'analytics.outreach.leads.refresh', companyId, campaignId }  holding list → campaign, minus exclusions
//   Replies triage (only mail of campaigns saved for the company; sorted by AI):
//   POST { action: 'analytics.outreach.triage', companyId }  bounded sync, then the groups
//   POST { action: 'analytics.outreach.triage.open', companyId, campaignId, leadEmail }  thread, newest first; marks opened
//   POST { action: 'analytics.outreach.triage.resolve', companyId, campaignId, leadEmail, resolved }
//   POST { action: 'analytics.outreach.triage.move', companyId, campaignId, leadEmail, class }
//   POST { action: 'analytics.outreach.triage.exclude', companyId, items: [{ campaignId, leadEmail }] }  exclude those addresses (address only)
//   POST { action: 'analytics.outreach.alerts.save', companyId, email }  daily summary address; '' turns it off
//   POST ?action=analytics.outreach.hook&company=<uuid>  Instantly webhook; header x-tnv-hook (no user; body ignored)
//   GET  ?action=analytics.outreach.digest  Vercel cron (00:00 and 01:00 UTC); Authorization: Bearer CRON_SECRET
//   GET  (Vercel cron, x-vercel-cron-schedule header)    Authorization: Bearer CRON_SECRET

import { timingSafeEqual } from 'node:crypto'
import { requireAuth, createServiceClient, handleOptions, parseBody, json } from '../seo-advisor/auth.js'
import { buildSummary } from './summary.js'
import { AnalyticsError, ensureSettings, runAnalyticsCron, syncCompany } from './sync.js'
import { normalizeGa4Property } from './ga4.js'
import { classifyBot } from './aiSources.js'
import { RANGE_DAYS } from './dates.js'
import { OutreachError, buildOutreach, calEventTypesFor, campaignsFor, removeSource, saveSource } from './outreachServer.js'
import { applyExclusions, controlsFor, refreshLeads, saveInboxes, searchLeads, setHolding } from './outreachControlsServer.js'
import { dropAlertHooks, hookAllowed, saveAlerts, withTimeout } from './outreachRepliesServer.js'
import { excludeThreads, moveThread, openThread, resolveThread, runDigests, syncForHook, triageView } from './outreachTriageServer.js'
import { dncContacted, dncContactedAll, dncView } from './outreachDncServer.js'
import { analyzeMetric, buildEventsView, deleteEvent, saveAnnotation, saveEvent } from './events.js'

// The daily summary cron gives up after this (the function has 300 s); runDigests stops
// starting companies after DIGEST_BUDGET_MS.
const DIGEST_LIMIT_MS = 270000
const DIGEST_BUDGET_MS = 200000

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TOKEN_RE = /^[0-9a-f]{64}$/

/** The analytics action from ?action= or the JSON body ('' when not an analytics call). */
export function analyticsAction(req) {
  let action = ''
  try {
    action = new URL(req.url || '/', 'http://localhost').searchParams.get('action') || ''
  } catch {
    action = ''
  }
  if (!action) action = String(parseBody(req)?.action || '')
  return action.startsWith('analytics.') ? action : ''
}

/** True for a Vercel cron invocation (it always sends this header). */
export function isCronRequest(req) {
  return Boolean(req.headers?.['x-vercel-cron-schedule'])
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}

function requireCompanyId(value) {
  const id = String(value || '').trim()
  if (!UUID_RE.test(id)) throw new AnalyticsError('companyId must be a UUID')
  return id
}

async function assertCompany(supabase, companyId) {
  const { data, error } = await supabase.from('companies').select('id').eq('id', companyId).maybeSingle()
  if (error) throw error
  if (!data) throw new AnalyticsError('Company not found', 404)
}

/** Validate override inputs. Empty string clears an override. */
export function normalizeOverrides(body) {
  const gsc = String(body.gsc ?? '').trim()
  const ga4 = String(body.ga4 ?? '').trim()
  const bing = String(body.bing ?? '').trim()
  if (gsc && !/^sc-domain:[a-z0-9.-]+$/i.test(gsc) && !/^https?:\/\/[^\s/]+\/$/i.test(gsc)) {
    throw new AnalyticsError('Search Console property must look like sc-domain:example.com or https://www.example.com/')
  }
  const ga4Property = ga4 ? normalizeGa4Property(ga4) : ''
  if (ga4 && !ga4Property) throw new AnalyticsError('GA4 property must be a numeric property ID')
  if (bing && !/^https?:\/\/[^\s/]+\/?$/i.test(bing)) {
    throw new AnalyticsError('Bing site must look like https://www.example.com/')
  }
  return {
    gsc_property_override: gsc || null,
    ga4_property_override: ga4Property || null,
    bing_site_override: bing || null,
  }
}

async function handleIngest(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' })
  const body = parseBody(req)
  const token = String(body.token || '').trim().toLowerCase()
  if (!TOKEN_RE.test(token)) return json(res, 401, { error: 'Invalid token' })
  const match = classifyBot(String(body.ua || '').slice(0, 500))
  if (!match) {
    res.statusCode = 204
    return res.end()
  }
  let path = String(body.path || '/').split('?')[0].split('#')[0].trim()
  if (!path.startsWith('/')) path = `/${path}`
  path = path.slice(0, 300)

  const supabase = createServiceClient()
  const { data, error } = await supabase.rpc('analytics_record_bot_hit', {
    p_token: token,
    p_bot: match.bot,
    p_kind: match.kind,
    p_path: path,
  })
  if (error) throw error
  if (data !== true) return json(res, 401, { error: 'Invalid token' })
  res.statusCode = 204
  return res.end()
}

/**
 * Instantly's reply_received webhook. A path here without a signed-in user: it needs
 * the company's secret in x-tnv-hook, ignores the body, and only triggers a triage sync
 * that asks Instantly for new replies itself and sorts them (at most one per ~30 s per
 * company; see syncForHook). It sends no email. Unknown company, wrong secret and the
 * summary off all get the same 404. A failed sync still answers 200 (no details), so
 * Instantly does not disable the webhook; the next sync picks up what this one missed.
 */
async function handleHook(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' })
  let companyId = ''
  try {
    companyId = String(new URL(req.url || '/', 'http://localhost').searchParams.get('company') || '').trim().toLowerCase()
  } catch {
    companyId = ''
  }
  const raw = req.headers?.['x-tnv-hook']
  const secret = typeof raw === 'string' ? raw.trim() : ''
  if (!UUID_RE.test(companyId) || !secret) return json(res, 404, { error: 'Not found' })
  try {
    const service = createServiceClient()
    const row = await hookAllowed(service, companyId, secret)
    if (!row) return json(res, 404, { error: 'Not found' })
    const result = await syncForHook(service, companyId, row)
    if (result.error) console.error('outreach reply sync failed:', companyId, result.error)
    return json(res, 200, { ok: !result.error })
  } catch (err) {
    console.error('outreach hook error:', err?.message || err)
    return json(res, 500, { ok: false })
  }
}

/** Vercel sends Authorization: Bearer <CRON_SECRET> on cron invocations; nothing else has it. */
export function cronAuthorized(req) {
  const secret = String(process.env.CRON_SECRET || '').trim()
  const header = String(req.headers?.authorization || '')
  return Boolean(secret) && safeEqual(header, `Bearer ${secret}`)
}

async function handleCron(req, res) {
  if (!cronAuthorized(req)) {
    return json(res, 401, { error: 'Unauthorized' })
  }
  const result = await runAnalyticsCron(createServiceClient())
  console.log('analytics cron:', JSON.stringify({ processed: result.processed, ms: result.ms }))
  return json(res, 200, result)
}

/**
 * The daily replies summary (vercel.json cron, ?action=analytics.outreach.digest).
 * Same authorisation as the analytics cron: Bearer CRON_SECRET, or 401. Sends only in
 * the 5pm hour in America/Los_Angeles, once per Pacific date per company.
 */
async function handleDigest(req, res) {
  if (!cronAuthorized(req)) return json(res, 401, { error: 'Unauthorized' })
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' })
  try {
    const result = await withTimeout(
      runDigests(createServiceClient(), { budgetMs: DIGEST_BUDGET_MS }),
      DIGEST_LIMIT_MS,
      'The daily summary run took too long and was stopped'
    )
    console.log('outreach digest:', JSON.stringify({ due: result.due, pacific: result.pacific, results: result.results }))
    return json(res, 200, { ok: true, due: result.due, sent: result.results.filter((r) => r.sent).length })
  } catch (err) {
    console.error('outreach digest error:', err?.message || err)
    return json(res, 500, { ok: false })
  }
}

export async function handleAnalytics(req, res) {
  if (handleOptions(req, res, 'GET, POST, OPTIONS')) return
  const action = analyticsAction(req)

  try {
    if (action === 'analytics.ingest') return await handleIngest(req, res)
    if (action === 'analytics.outreach.hook') return await handleHook(req, res)
    if (action === 'analytics.outreach.digest') return await handleDigest(req, res)
    if (!action && isCronRequest(req)) return await handleCron(req, res)

    let auth
    try {
      auth = await requireAuth(req)
    } catch (err) {
      return json(res, err.statusCode || 401, { error: err.message || 'Unauthorized' })
    }
    const { supabase } = auth
    const body = parseBody(req)
    const url = new URL(req.url || '/', 'http://localhost')

    if (action === 'analytics.summary') {
      if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' })
      const companyId = requireCompanyId(url.searchParams.get('companyId'))
      const days = Number(url.searchParams.get('days')) || 28
      if (!RANGE_DAYS.includes(days)) throw new AnalyticsError(`days must be one of ${RANGE_DAYS.join(', ')}`)
      await assertCompany(supabase, companyId)
      return json(res, 200, await buildSummary(supabase, companyId, days))
    }

    if (action === 'analytics.events') {
      if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' })
      const companyId = requireCompanyId(url.searchParams.get('companyId'))
      await assertCompany(supabase, companyId)
      return json(res, 200, await buildEventsView(supabase, companyId, url.searchParams.get('metric') || ''))
    }

    if (action === 'analytics.outreach') {
      if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' })
      const companyId = requireCompanyId(url.searchParams.get('companyId'))
      await assertCompany(supabase, companyId)
      return json(res, 200, await buildOutreach(createServiceClient(), companyId, url.searchParams.get('range') || '7'))
    }

    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' })
    const companyId = requireCompanyId(body.companyId)
    await assertCompany(supabase, companyId)

    if (action === 'analytics.outreach.campaigns') {
      return json(res, 200, await campaignsFor(createServiceClient(), companyId, body.apiKey))
    }
    if (action === 'analytics.outreach.calEventTypes') {
      return json(res, 200, await calEventTypesFor(createServiceClient(), companyId, body.calApiKey))
    }
    if (action === 'analytics.outreach.save') {
      return json(res, 200, await saveSource(createServiceClient(), companyId, body))
    }
    if (action === 'analytics.outreach.remove') {
      const service = createServiceClient()
      // Best effort: the reply webhooks go with the source (a failure is only logged).
      await dropAlertHooks(service, companyId).then(
        (r) => r.failed.length && console.error('outreach remove: webhooks not deleted:', JSON.stringify(r.failed.map((f) => f.hookId))),
        (err) => console.error('outreach remove: webhooks not deleted:', err?.message || err)
      )
      return json(res, 200, await removeSource(service, companyId))
    }
    if (action === 'analytics.outreach.triage') {
      return json(res, 200, await triageView(createServiceClient(), companyId))
    }
    if (action === 'analytics.outreach.triage.open') {
      return json(res, 200, await openThread(createServiceClient(), companyId, body))
    }
    if (action === 'analytics.outreach.triage.resolve') {
      return json(res, 200, await resolveThread(createServiceClient(), companyId, body))
    }
    if (action === 'analytics.outreach.triage.move') {
      return json(res, 200, await moveThread(createServiceClient(), companyId, body))
    }
    if (action === 'analytics.outreach.triage.exclude') {
      return json(res, 200, await excludeThreads(createServiceClient(), companyId, body))
    }
    if (action === 'analytics.outreach.alerts.save') {
      return json(res, 200, await saveAlerts(createServiceClient(), companyId, body, req))
    }
    if (action === 'analytics.outreach.controls') {
      return json(res, 200, await controlsFor(createServiceClient(), companyId, body.campaignId))
    }
    if (action === 'analytics.outreach.controls.saveInboxes') {
      return json(res, 200, await saveInboxes(createServiceClient(), companyId, body))
    }
    if (action === 'analytics.outreach.controls.setHolding') {
      return json(res, 200, await setHolding(createServiceClient(), companyId, body))
    }
    if (action === 'analytics.outreach.leads.search') {
      return json(res, 200, await searchLeads(createServiceClient(), companyId, body))
    }
    if (action === 'analytics.outreach.exclusions.apply') {
      return json(res, 200, await applyExclusions(createServiceClient(), companyId, body, auth.user?.id))
    }
    if (action === 'analytics.outreach.dnc') {
      return json(res, 200, await dncView(createServiceClient(), companyId))
    }
    if (action === 'analytics.outreach.dnc.contacted') {
      return json(res, 200, await dncContacted(createServiceClient(), companyId, body))
    }
    if (action === 'analytics.outreach.dnc.contactedAll') {
      return json(res, 200, await dncContactedAll(createServiceClient(), companyId))
    }
    if (action === 'analytics.outreach.leads.refresh') {
      return json(res, 200, await refreshLeads(createServiceClient(), companyId, body))
    }

    if (action === 'analytics.events.analyze') {
      const result = await analyzeMetric(supabase, companyId, String(body.metric || ''), {
        annotationId: String(body.annotationId || ''),
      })
      return json(res, 200, result)
    }
    if (action === 'analytics.events.save') {
      return json(res, 200, await saveEvent(supabase, companyId, body.event))
    }
    if (action === 'analytics.events.delete') {
      return json(res, 200, await deleteEvent(supabase, companyId, body.id))
    }
    if (action === 'analytics.events.annotate') {
      return json(res, 200, await saveAnnotation(supabase, companyId, auth.user?.id, body.annotation))
    }

    if (action === 'analytics.refresh') {
      const result = await syncCompany(supabase, companyId, { ai: body.ai === true })
      return json(res, 200, result)
    }

    if (action === 'analytics.settings') {
      const patch = normalizeOverrides(body)
      await ensureSettings(supabase, companyId)
      const { error } = await supabase
        .from('analytics_settings')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('company_id', companyId)
      if (error) throw error
      return json(res, 200, { ok: true, overrides: patch })
    }

    return json(res, 400, { error: 'Unknown analytics action' })
  } catch (err) {
    const status = err instanceof AnalyticsError || err instanceof OutreachError ? err.statusCode : err?.statusCode || 500
    if (status >= 500) console.error('analytics error:', err)
    return json(res, status, { error: err?.message || 'Analytics request failed' })
  }
}
