// Analytics → Outreach, server side: the company's Instantly source (key stored
// encrypted), Instantly's own analytics endpoints, and GA4 visits tagged with the
// campaign's utm_source. Read-only towards Instantly: nothing here changes a campaign
// (the Controls, which do, live in outreachControlsServer.js).

import { encrypt, decrypt } from '../company-logins/crypto.js'
import { runGa4Report, normalizeGa4Property } from './ga4.js'
import {
  buildCards,
  companyDomain,
  cumulativeCapped,
  cumulativeFrom,
  withCumulative,
  eventTypesOf,
  mergeEventTypes,
  filterEventTypes,
  normalizeEventTypes,
  shapeBookings,
  keyHint,
  normalizeCampaignIds,
  normalizeUtmSource,
  rangeWindow,
  shapeCampaignList,
  shapeCampaigns,
  shapeDaily,
  shapeInboxes,
  shapeSiteVisits,
  shapeSteps,
  shapeTotals,
  leadRunway,
} from './outreach.js'

const BASE = 'https://api.instantly.ai/api/v2'
const TIMEOUT_MS = 20000
const GA4_ALL_TIME_START = '2023-01-01'

/** The day after a YYYY-MM-DD day (end of an inclusive window, as an exclusive bound). */
function addDaysIso(day) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

export class OutreachError extends Error {
  constructor(message, statusCode = 400) {
    super(message)
    this.statusCode = statusCode
  }
}

/** One Instantly call. Throws OutreachError with a readable message. */
export async function instantly(apiKey, method, path, body) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let res
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
  } catch (err) {
    throw new OutreachError(err?.name === 'AbortError' ? 'Instantly did not answer in time' : `Instantly unreachable: ${err?.message || err}`, 502)
  } finally {
    clearTimeout(timer)
  }
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if ((res.status === 401 || res.status === 403) && path.startsWith('/webhooks')) {
    throw new OutreachError('Instantly refused this: the API key needs access to webhooks (create, list and delete)', 400)
  }
  if (res.status === 401 || res.status === 403) {
    throw new OutreachError(
      method === 'GET' || path.endsWith('/list') || path.includes('analytics')
        ? 'Instantly refused the API key (it needs read access to campaigns and accounts)'
        : 'Instantly refused this change (the API key needs write access to campaigns, accounts and leads)',
      400
    )
  }
  if (res.status === 402) throw new OutreachError('Instantly says the workspace has no active paid plan', 400)
  if (res.status === 429) {
    const err = new OutreachError('Instantly rate limit reached; try again in a minute', 429)
    // Seconds Instantly asks to wait, when it says (the Replies list shows it).
    err.retryAfter = res.headers?.get?.('retry-after') || null
    throw err
  }
  if (!res.ok) {
    const raw = data && typeof data.message === 'string' ? data.message : data && typeof data.error === 'string' ? data.error : ''
    // Only Instantly's own short message reaches the browser, never a raw body; the key is scrubbed just in case.
    const msg = raw.slice(0, 160).split(apiKey).join('[key]') || res.statusText || 'request failed'
    console.error('instantly error:', res.status, path.split('?')[0], msg)
    throw new OutreachError(`Instantly ${res.status}: ${msg}`, 502)
  }
  return data
}

export function qs(params) {
  const out = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '') continue
    if (Array.isArray(v)) v.forEach((x) => out.append(k, x))
    else out.set(k, String(v))
  }
  const s = out.toString()
  return s ? `?${s}` : ''
}

/** Every campaign in the workspace (paged, up to 1,000). */
export async function listInstantlyCampaigns(apiKey) {
  const all = []
  let after = ''
  for (let i = 0; i < 10; i += 1) {
    const data = await instantly(apiKey, 'GET', `/campaigns${qs({ limit: 100, starting_after: after })}`)
    all.push(...(Array.isArray(data?.items) ? data.items : []))
    after = typeof data?.next_starting_after === 'string' ? data.next_starting_after : ''
    if (!after) break
  }
  return shapeCampaignList(all).sort((a, b) => a.name.localeCompare(b.name))
}

// --- Cal.com ------------------------------------------------------------------

const CAL_BASE = 'https://api.cal.com/v2'
const CAL_VERSION = '2026-05-01'
const CAL_MAX_PAGES = 10
// GET /event-types is served under its own version.
const CAL_EVENT_TYPES_VERSION = '2024-06-14'

async function calGet(apiKey, path, version = CAL_VERSION) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let res
  try {
    res = await fetch(`${CAL_BASE}${path}`, {
      headers: { Authorization: `Bearer ${apiKey}`, 'cal-api-version': version },
      signal: controller.signal,
    })
  } catch (err) {
    throw new OutreachError(err?.name === 'AbortError' ? 'Cal.com did not answer in time' : `Cal.com unreachable: ${err?.message || err}`, 502)
  } finally {
    clearTimeout(timer)
  }
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (res.status === 401 || res.status === 403) throw new OutreachError('Cal.com refused the API key', 400)
  if (res.status === 429) throw new OutreachError('Cal.com rate limit reached; try again in a minute', 429)
  if (!res.ok) {
    const raw = typeof data?.error?.message === 'string' ? data.error.message : typeof data?.message === 'string' ? data.message : ''
    const msg = raw.slice(0, 160).split(apiKey).join('[key]') || res.statusText || 'request failed'
    console.error('cal.com error:', res.status, path.split('?')[0], msg)
    throw new OutreachError(`Cal.com ${res.status}: ${msg}`, 502)
  }
  return data
}

/** Bookings created in [fromIso, toIso) (either end open), all statuses, cursor-paged. */
export async function listCalBookings(apiKey, { fromIso, toIso }) {
  const out = []
  let cursor = ''
  out.truncated = false
  for (let page = 0; page < CAL_MAX_PAGES; page += 1) {
    const data = await calGet(
      apiKey,
      `/bookings${qs({ afterCreatedAt: fromIso, beforeCreatedAt: toIso, sortCreated: 'desc', limit: 100, cursor })}`
    )
    const items = Array.isArray(data?.data) ? data.data : []
    out.push(...items)
    cursor = typeof data?.pagination?.nextCursor === 'string' ? data.pagination.nextCursor : ''
    if (!cursor || !items.length) break
    if (page === CAL_MAX_PAGES - 1) out.truncated = true
  }
  return out
}

export async function mapLimit(items, limit, fn) {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next
      next += 1
      await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

/**
 * Which bookers are leads in the campaigns: their address, or their company domain
 * (not free mail). POST /leads/list searches names and emails; matches are checked exactly.
 */
async function leadMatches(key, campaignIds, emails) {
  const found = { emails: new Set(), domains: new Set() }
  const unique = [...new Set(emails.filter(Boolean))].slice(0, 100)
  found.failed = 0
  // A failed lookup leaves that booker unmatched (counted in `failed`) instead of failing the section.
  const search = async (campaign, term) => {
    try {
      const data = await instantly(key, 'POST', '/leads/list', { campaign, search: term, limit: 50 })
      return (Array.isArray(data?.items) ? data.items : []).map((l) => String(l?.email || '').trim().toLowerCase())
    } catch {
      found.failed += 1
      return []
    }
  }
  // Five bookers at a time, so a long list stays under Instantly's rate limit.
  await mapLimit(unique, 5, async (email) => {
    const domain = companyDomain(email)
    for (const campaign of campaignIds) {
      const hits = await search(campaign, email)
      if (hits.includes(email)) {
        found.emails.add(email)
        return
      }
    }
    if (!domain) return
    for (const campaign of campaignIds) {
      const hits = await search(campaign, `@${domain}`)
      if (hits.some((e) => e.endsWith(`@${domain}`))) {
        found.domains.add(domain)
        return
      }
    }
  })
  found.checked = unique.length
  found.skipped = Math.max(0, new Set(emails.filter(Boolean)).size - unique.length)
  return found
}

// --- the stored source ------------------------------------------------------

export async function loadSource(service, companyId) {
  const { data, error } = await service.from('outreach_sources').select('*').eq('company_id', companyId).maybeSingle()
  if (error) throw error
  return data || null
}

/** The daily replies summary and its webhooks as the Setup shows them (never the secret or its hash). */
export function publicAlerts(row) {
  const hooks = row?.alert_hooks && typeof row.alert_hooks === 'object' && !Array.isArray(row.alert_hooks) ? row.alert_hooks : {}
  const campaignIds = row?.campaign_ids || []
  // alert_hooks has every campaign alerts were saved for: its webhook id, or '' when creating it failed.
  const hooked = campaignIds.filter((id) => typeof hooks[id] === 'string' && hooks[id])
  const on = Boolean(row?.alert_email && row?.alert_secret_hash)
  return {
    email: row?.alert_email || '',
    on,
    hookedCampaigns: hooked,
    // Campaigns were added or removed since the summary was saved: saving again fixes the webhooks.
    campaignsChanged: on && (campaignIds.some((id) => !(id in hooks)) || Object.keys(hooks).some((id) => !campaignIds.includes(id))),
    // Saved for these campaigns, but Instantly did not create their webhook.
    hooksFailed: on ? campaignIds.filter((id) => id in hooks && !hooks[id]) : [],
    // When the last sync from a webhook delivery started.
    checkedAt: row?.alerts_checked_at || null,
    // Pacific date of the last daily summary sent.
    digestSentOn: row?.digest_sent_on || null,
    onAt: row?.alerts_on_at || null,
    // Last delivery from Instantly that passed the secret check.
    hookAt: row?.alerts_hook_at || null,
    error: row?.alerts_error || '',
    emailConfigured: Boolean(String(process.env.RESEND_API_KEY || '').trim()),
  }
}

function publicSource(row) {
  if (!row) {
    return {
      configured: false,
      hasKey: false,
      keyHint: '',
      campaignIds: [],
      utmSource: 'instantly',
      provider: 'instantly',
      hasCalKey: false,
      calKeyHint: '',
      calEventTypes: [],
      alerts: publicAlerts(null),
    }
  }
  return {
    alerts: publicAlerts(row),
    configured: Boolean(row.api_key_enc) && (row.campaign_ids || []).length > 0,
    hasKey: Boolean(row.api_key_enc),
    keyHint: row.api_key_hint || '',
    campaignIds: row.campaign_ids || [],
    utmSource: row.utm_source || 'instantly',
    provider: row.provider,
    hasCalKey: Boolean(row.cal_key_enc),
    calKeyHint: row.cal_key_hint || '',
    calEventTypes: row.cal_event_types || [],
    updatedAt: row.updated_at,
  }
}

export function readKey(row) {
  if (!row?.api_key_enc) throw new OutreachError('No Instantly API key saved for this company')
  try {
    return decrypt(row.api_key_enc)
  } catch {
    throw new OutreachError('The saved API key cannot be read (the encryption key in Vercel changed?). Paste the key again.', 500)
  }
}

function readCalKey(row) {
  if (!row?.cal_key_enc) return ''
  try {
    return decrypt(row.cal_key_enc)
  } catch {
    throw new OutreachError('The saved Cal.com key cannot be read (the encryption key in Vercel changed?). Paste it again.', 500)
  }
}

function checkCalKey(value) {
  const k = String(value || '').trim()
  if (k.length < 20 || k.length > 500 || /\s/.test(k)) throw new OutreachError('That does not look like a Cal.com API key')
  return k
}

/**
 * The account's event types by their real title, with how many bookings each had in the
 * last 180 days. One with no booking yet is listed too. If Cal.com's event type list
 * cannot be read, the ones seen in bookings are returned (named by slug) with a note.
 */
export async function calEventTypesFor(service, companyId, apiKey) {
  const key = String(apiKey || '').trim() ? checkCalKey(apiKey) : readCalKey(await loadSource(service, companyId))
  if (!key) throw new OutreachError('No Cal.com API key saved for this company')
  const from = new Date(Date.now() - 180 * 86400000).toISOString()
  const [bookings, defined] = await Promise.all([
    listCalBookings(key, { fromIso: from, toIso: null }),
    calGet(key, '/event-types', CAL_EVENT_TYPES_VERSION).then(
      (data) => (Array.isArray(data?.data) ? data.data : []),
      () => null
    ),
  ])
  return {
    eventTypes: mergeEventTypes(defined || [], eventTypesOf(bookings)),
    note: defined ? '' : 'Cal.com did not return its list of event types; only those with a booking in the last 180 days are shown.',
  }
}

/** Key from the request (new) or the saved one. */
async function keyFor(service, companyId, given) {
  const fresh = String(given || '').trim()
  if (fresh) {
    if (fresh.length < 20 || fresh.length > 500 || /\s/.test(fresh)) throw new OutreachError('That does not look like an Instantly API key')
    return fresh
  }
  return readKey(await loadSource(service, companyId))
}

/** Campaigns for the picker, with a new key (not saved) or the saved one. */
export async function campaignsFor(service, companyId, apiKey) {
  const key = await keyFor(service, companyId, apiKey)
  return { campaigns: await listInstantlyCampaigns(key) }
}

/** Save key (if given), campaigns and utm_source. The key is checked against Instantly first. */
export async function saveSource(service, companyId, body) {
  if (body.calRemove === true) {
    // Only the Cal.com part; works even if the Instantly key no longer does.
    const { data, error } = await service
      .from('outreach_sources')
      .update({ cal_key_enc: '', cal_key_hint: '', cal_event_types: [], updated_at: new Date().toISOString() })
      .eq('company_id', companyId)
      .select('*')
      .maybeSingle()
    if (error) throw error
    return { setup: publicSource(data) }
  }
  const campaignIds = normalizeCampaignIds(body.campaignIds)
  if (!campaignIds.length) throw new OutreachError('Choose at least one campaign')
  const utmSource = normalizeUtmSource(body.utmSource)
  const key = await keyFor(service, companyId, body.apiKey)
  const known = new Set((await listInstantlyCampaigns(key)).map((c) => c.id))
  const missing = campaignIds.filter((id) => !known.has(id))
  if (missing.length) throw new OutreachError(`Not in this Instantly workspace: ${missing.join(', ')}`)
  const row = {
    company_id: companyId,
    provider: 'instantly',
    campaign_ids: campaignIds,
    utm_source: utmSource,
    updated_at: new Date().toISOString(),
  }
  if (String(body.apiKey || '').trim()) {
    row.api_key_enc = encrypt(key)
    row.api_key_hint = keyHint(key)
  }
  if (body.calEventTypes !== undefined) row.cal_event_types = normalizeEventTypes(body.calEventTypes)
  if (String(body.calApiKey || '').trim()) {
    const calKey = checkCalKey(body.calApiKey)
    await calGet(calKey, `/bookings${qs({ limit: 1 })}`) // refused key → error before saving
    row.cal_key_enc = encrypt(calKey)
    row.cal_key_hint = keyHint(calKey)
  }
  const { data, error } = await service.from('outreach_sources').upsert(row, { onConflict: 'company_id' }).select('*').single()
  if (error) throw error
  return { setup: publicSource(data) }
}

export async function removeSource(service, companyId) {
  const { error } = await service.from('outreach_sources').delete().eq('company_id', companyId)
  if (error) throw error
  return { setup: publicSource(null) }
}

// --- the view ---------------------------------------------------------------

async function settled(fn) {
  try {
    return { ok: true, value: await fn() }
  } catch (err) {
    return { ok: false, error: err?.message || String(err) }
  }
}

async function ga4Property(service, companyId) {
  const { data, error } = await service
    .from('analytics_settings')
    .select('ga4_property, ga4_property_override')
    .eq('company_id', companyId)
    .maybeSingle()
  if (error) throw error
  return normalizeGa4Property(data?.ga4_property_override || data?.ga4_property || '')
}

async function siteVisits(service, companyId, utmSource, win) {
  const property = await ga4Property(service, companyId)
  if (!property) return { connected: false }
  const { rows } = await runGa4Report(property, {
    dateRanges: [{ startDate: win.from || GA4_ALL_TIME_START, endDate: win.to }],
    dimensions: [{ name: 'sessionCampaignName' }, { name: 'landingPage' }],
    metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'keyEvents' }],
    dimensionFilter: {
      filter: { fieldName: 'sessionSource', stringFilter: { matchType: 'EXACT', value: utmSource, caseSensitive: false } },
    },
  })
  return { connected: true, utmSource, ...shapeSiteVisits(rows) }
}

/** Sending inboxes of the campaigns (GET /campaigns/{id} → email_list) with warm-up health. */
async function inboxes(key, detailsPromise) {
  const details = await detailsPromise
  const emails = details.flatMap((d) => (d.ok && Array.isArray(d.value?.email_list) ? d.value.email_list : []))
  if (!emails.length) return []
  const warm = await settled(() => instantly(key, 'POST', '/accounts/warmup-analytics', { emails: [...new Set(emails)] }))
  return shapeInboxes(emails, warm.ok ? warm.value : null)
}

/** Every inbox in the workspace with its emails per day (GET /accounts, paged; up to 1,000). */
async function accountLimits(key) {
  const all = []
  let after = ''
  for (let page = 0; page < 10; page += 1) {
    const data = await instantly(key, 'GET', `/accounts${qs({ limit: 100, starting_after: after })}`)
    all.push(...(Array.isArray(data?.items) ? data.items : []))
    after = typeof data?.next_starting_after === 'string' ? data.next_starting_after : ''
    if (!after) return all
  }
  // More inboxes than were read: a sum would be too low, so none is given.
  throw new OutreachError('Too many inboxes to read', 502)
}

/**
 * Everything the Outreach view shows for one range. Each section loads on its own:
 * a failed one carries `error` and the rest still show.
 */
export async function buildOutreach(service, companyId, range, now = new Date()) {
  const row = await loadSource(service, companyId)
  const setup = publicSource(row)
  const win = rangeWindow(range, now)
  if (!setup.configured) return { setup, window: win, data: null }
  let key
  try {
    key = readKey(row)
  } catch (err) {
    // Shown above Setup, so the key can be pasted again.
    return { setup, window: win, data: null, error: err.message }
  }
  const ids = setup.campaignIds
  const dates = { start_date: win.from, end_date: win.from ? win.to : null }

  // Cal.com starts with the Instantly calls; matching waits for both.
  const calFetch = setup.hasCalKey
    ? (async () =>
        listCalBookings(readCalKey(row), {
          fromIso: win.from ? `${win.from}T00:00:00.000Z` : null,
          toIso: `${addDaysIso(win.to)}T00:00:00.000Z`,
        }))()
    : null
  calFetch?.catch(() => {}) // handled where it is awaited
  // Each saved campaign once (inboxes, and creation dates for the cumulative reply rate).
  const details = Promise.all(ids.map((id) => settled(() => instantly(key, 'GET', `/campaigns/${encodeURIComponent(id)}`))))
  // Daily rows from up to 365 days back, for the reply rate since the campaign's start.
  const allTime = !win.from
  const cumFrom = cumulativeFrom(win.to)
  const [overview, previous, campaigns, daily, steps, inbox, visits, sinceStart, everLeads, limits] = await Promise.all([
    settled(() => instantly(key, 'GET', `/campaigns/analytics/overview${qs({ ids, ...dates })}`)),
    win.prevFrom
      ? settled(() => instantly(key, 'GET', `/campaigns/analytics/overview${qs({ ids, start_date: win.prevFrom, end_date: win.prevTo })}`))
      : Promise.resolve({ ok: true, value: null }),
    settled(() => instantly(key, 'GET', `/campaigns/analytics${qs({ ids, ...dates, exclude_total_leads_count: 'false' })}`)),
    settled(async () =>
      Promise.all(ids.map((id) => instantly(key, 'GET', `/campaigns/analytics/daily${qs({ campaign_id: id, ...dates })}`)))
    ),
    settled(async () =>
      Promise.all(
        ids.map((id) =>
          instantly(key, 'GET', `/campaigns/analytics/steps${qs({ campaign_id: id, ...dates, include_opportunities_count: 'true' })}`)
        )
      )
    ),
    settled(() => inboxes(key, details)),
    settled(() => siteVisits(service, companyId, setup.utmSource, win)),
    // "All time" already reads every day since the start: no second call, and no cap.
    allTime
      ? Promise.resolve({ ok: true, value: null })
      : settled(async () =>
          shapeDaily(
            await Promise.all(ids.map((id) => instantly(key, 'GET', `/campaigns/analytics/daily${qs({ campaign_id: id, start_date: cumFrom, end_date: win.to })}`))),
            { from: cumFrom, to: win.to }
          )
        ),
    // Leads left counts from the campaigns' start, whatever range is shown ("All time" already has it).
    allTime
      ? Promise.resolve({ ok: true, value: null })
      : settled(() => instantly(key, 'GET', `/campaigns/analytics${qs({ ids, exclude_total_leads_count: 'false' })}`)),
    settled(() => accountLimits(key)),
  ])
  const everRows = allTime ? campaigns : everLeads
  // ASSUMED, not verified: GET /campaigns/{id} carries timestamp_created.
  const createdDays = (await details).map((d) => (d.ok ? String(d.value?.timestamp_created || '').slice(0, 10) : ''))
  const dailyRows = daily.ok ? shapeDaily(daily.value, win) : null
  // The rows the reply rate line adds up: for "All time" the range itself (from the first send).
  const since = allTime ? (dailyRows ? { ok: true, value: dailyRows } : daily) : sinceStart
  const bookings = setup.hasCalKey
    ? await settled(async () => {
        const fetched = await calFetch
        const list = filterEventTypes(fetched, setup.calEventTypes)
        // Only bookings that count need a lookup.
        const live = list.filter((b) => !b?.rescheduledToUid && !['cancelled', 'rejected'].includes(String(b?.status || '').toLowerCase()))
        const leads = await leadMatches(key, ids, live.map((b) => String(b?.attendees?.[0]?.email || '').trim().toLowerCase()))
        return {
          ...shapeBookings(list, leads, setup.utmSource, now),
          unchecked: leads.skipped,
          lookupFailures: leads.failed,
          truncated: Boolean(fetched.truncated),
        }
      })
    : { ok: true, value: null }

  // A refused key fails every call the same way: say it once.
  if (!overview.ok && !campaigns.ok && !daily.ok) {
    return { setup, window: win, data: null, error: overview.error }
  }

  const current = overview.ok ? shapeTotals(overview.value) : null
  const before = previous.ok && previous.value ? shapeTotals(previous.value) : null
  return {
    setup,
    window: win,
    fetchedAt: new Date().toISOString(),
    data: {
      cards: current ? buildCards(current, before, { partial: win.range === 'today' }) : null,
      previousError: previous.ok ? null : previous.error,
      cardsError: overview.ok ? null : overview.error,
      campaigns: campaigns.ok ? shapeCampaigns(campaigns.value, ids) : null,
      campaignsError: campaigns.ok ? null : campaigns.error,
      daily: dailyRows ? (since.ok ? withCumulative(dailyRows, since.value) : dailyRows) : null,
      dailyError: daily.ok ? null : daily.error,
      // The reply rate line counts from the campaigns' start, at most 365 days back.
      cumulative: since.ok
        ? allTime
          ? { from: dailyRows?.[0]?.day || null, capped: false }
          : { from: cumFrom, capped: cumulativeCapped(createdDays, since.value, cumFrom) }
        : null,
      cumulativeError: since.ok ? null : since.error,
      steps: steps.ok ? shapeSteps(steps.value) : null,
      stepsError: steps.ok ? null : steps.error,
      inboxes: inbox.ok ? inbox.value : null,
      inboxesError: inbox.ok ? null : inbox.error,
      runway: everRows.ok
        ? leadRunway({ rows: everRows.value, ids, details: (await details).map((d) => (d.ok ? d.value : null)), accounts: limits.ok ? limits.value : null, now })
        : null,
      runwayError: everRows.ok ? null : everRows.error,
      bookings: bookings.ok ? bookings.value : null,
      bookingsError: bookings.ok ? null : bookings.error,
      visits: visits.ok ? visits.value : null,
      visitsError: visits.ok ? null : visits.error,
    },
  }
}

export { publicSource }
