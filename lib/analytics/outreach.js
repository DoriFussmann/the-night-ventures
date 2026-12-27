// Analytics → Outreach: email campaign numbers from Instantly (and the site visits
// they bring, from GA4). Pure: shapes raw API answers; no fetches here.
//
// Definitions follow Rupert's Campaign Analytics:
//   Delivered = sent − bounced (Instantly has no delivered event).
//   Opened / Replied are counted once per person per email in the sequence
//   (Instantly's *_unique_by_step), so their rates are "of delivered emails".
//   Replies exclude automatic replies (out-of-office).
// Days are UTC days: Instantly treats a date-only range as UTC midnight.

// The view offers 7, 28, 90 and all; 'today' and '30' stay valid for old links.
export const OUTREACH_RANGES = ['today', '7', '28', '30', '90', 'all']
const RANGE_DAYS = { today: 1, 7: 7, 28: 28, 30: 30, 90: 90 }

export const BOUNCE_WATCH = 0.03
export const BOUNCE_PROBLEM = 0.05
export const BOUNCE_MIN_SENT = 30

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const CAMPAIGN_STATUS = {
  0: 'Draft',
  1: 'Active',
  2: 'Paused',
  3: 'Completed',
  4: 'Running subsequences',
  '-1': 'Accounts unhealthy',
  '-2': 'Bounce protect',
  '-99': 'Account suspended',
}

export function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/** First of the keys that holds a finite number, else 0. */
function pick(obj, keys) {
  for (const key of keys) {
    const n = Number(obj?.[key])
    if (obj?.[key] != null && Number.isFinite(n)) return n
  }
  return 0
}

function isoDay(date) {
  return date.toISOString().slice(0, 10)
}

export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return isoDay(d)
}

/**
 * The window for a range preset, in UTC days (inclusive), and the window before it
 * of the same length. 'all' has open ends and no previous window.
 * @param {string} range
 * @param {Date} [now]
 */
export function rangeWindow(range, now = new Date()) {
  const key = OUTREACH_RANGES.includes(String(range)) ? String(range) : '7'
  const today = isoDay(now)
  if (key === 'all') return { range: key, from: null, to: today, prevFrom: null, prevTo: null }
  const n = RANGE_DAYS[key]
  const from = addDays(today, -(n - 1))
  return { range: key, from, to: today, prevFrom: addDays(from, -n), prevTo: addDays(from, -1) }
}

/** Every day from `from` to `to`, inclusive. */
export function daysBetween(from, to) {
  const out = []
  if (!from || !to || from > to) return out
  for (let d = from; d <= to && out.length < 3700; d = addDays(d, 1)) out.push(d)
  return out
}

// --- inputs -----------------------------------------------------------------

/** Campaign IDs from a list or a comma/space/newline separated string. Throws on a bad one. */
export function normalizeCampaignIds(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\s,]+/)
  const ids = [...new Set(list.map((v) => String(v ?? '').trim().toLowerCase()).filter(Boolean))]
  const bad = ids.find((id) => !UUID_RE.test(id))
  if (bad) {
    const err = new Error(`"${bad.slice(0, 60)}" is not an Instantly campaign ID`)
    err.statusCode = 400
    throw err
  }
  if (ids.length > 20) {
    const err = new Error('At most 20 campaigns')
    err.statusCode = 400
    throw err
  }
  return ids
}

/** utm_source the campaign's links carry. Letters, digits, . _ - only. */
export function normalizeUtmSource(value) {
  const v = String(value ?? '').trim().toLowerCase()
  if (!v) return 'instantly'
  if (!/^[a-z0-9._-]{1,60}$/.test(v)) {
    const err = new Error('utm_source may only use letters, digits, dots, dashes and underscores')
    err.statusCode = 400
    throw err
  }
  return v
}

/** "…a1b2" from an API key, for the settings line. */
export function keyHint(apiKey) {
  const k = String(apiKey || '').trim()
  return k.length >= 8 ? `…${k.slice(-4)}` : ''
}

// --- Instantly answers ------------------------------------------------------

/** Overview may come as one object or an array of per-campaign objects: sum them. */
function asRows(raw) {
  if (Array.isArray(raw)) return raw.filter((r) => r && typeof r === 'object')
  if (raw && typeof raw === 'object') return [raw]
  return []
}

/**
 * Totals for one window from /campaigns/analytics/overview (or /campaigns/analytics).
 * @returns {{ sent:number, bounced:number, delivered:number, opened:number, replied:number,
 *   clicks:number, unsubscribed:number, newLeads:number, interested:number, meetings:number, opportunities:number }}
 */
export function shapeTotals(raw) {
  const t = { sent: 0, bounced: 0, opened: 0, replied: 0, clicks: 0, unsubscribed: 0, newLeads: 0, interested: 0, meetings: 0, opportunities: 0 }
  for (const r of asRows(raw)) {
    t.sent += pick(r, ['emails_sent_count'])
    t.bounced += pick(r, ['bounced_count'])
    t.opened += pick(r, ['open_count_unique_by_step', 'open_count_unique', 'open_count'])
    t.replied += pick(r, ['reply_count_unique_by_step', 'reply_count_unique', 'reply_count'])
    t.clicks += pick(r, ['link_click_count_unique_by_step', 'link_click_count_unique', 'link_click_count'])
    t.unsubscribed += pick(r, ['unsubscribed_count'])
    t.newLeads += pick(r, ['new_leads_contacted_count'])
    t.interested += pick(r, ['total_interested'])
    t.meetings += pick(r, ['total_meeting_booked'])
    t.opportunities += pick(r, ['total_opportunities'])
  }
  return { ...t, delivered: Math.max(0, t.sent - t.bounced) }
}

const ratio = (a, b) => (b > 0 ? a / b : null)
const change = (now, before) => (before > 0 ? (now - before) / before : null)

/** 'bad' | 'warn' | 'ok' | null (too few sent to judge). Rupert's War Room lines. */
export function bounceTone(bounced, sent) {
  if (sent < BOUNCE_MIN_SENT) return null
  const rate = bounced / sent
  if (rate >= BOUNCE_PROBLEM) return 'bad'
  if (rate >= BOUNCE_WATCH) return 'warn'
  return 'ok'
}

/** The cards: a count, the rate it is judged by, and the change vs the window before. */
export function buildCards(current, previous, options = {}) {
  // No change for a window that is still running against a finished one (Today vs yesterday).
  const prev = options.partial ? null : previous || null
  const rates = {
    delivered: ratio(current.delivered, current.sent),
    opened: ratio(current.opened, current.delivered),
    replied: ratio(current.replied, current.delivered),
    bounced: ratio(current.bounced, current.sent),
  }
  return {
    totals: current,
    rates,
    change: prev
      ? {
          sent: change(current.sent, prev.sent),
          delivered: change(current.delivered, prev.delivered),
          opened: change(current.opened, prev.opened),
          replied: change(current.replied, prev.replied),
          meetings: change(current.meetings, prev.meetings),
          newLeads: change(current.newLeads, prev.newLeads),
        }
      : null,
    bounceTone: bounceTone(current.bounced, current.sent),
  }
}

/**
 * Daily rows from /campaigns/analytics/daily, one array per campaign, summed by day.
 * With a window, every day in it is listed (zeros included); for all time, from the
 * first day with any sending.
 */
export function shapeDaily(perCampaign, { from, to }) {
  const byDay = new Map()
  for (const list of perCampaign) {
    for (const r of Array.isArray(list) ? list : []) {
      const day = String(r?.date || '').slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
      const row = byDay.get(day) || { day, sent: 0, opened: 0, replied: 0, newLeads: 0 }
      row.sent += num(r.sent)
      row.opened += num(r.unique_opened)
      row.replied += num(r.unique_replies)
      row.newLeads += num(r.new_leads_contacted)
      byDay.set(day, row)
    }
  }
  const active = [...byDay.values()].filter((r) => r.sent || r.opened || r.replied).map((r) => r.day).sort()
  const start = from || active[0]
  const end = to || active[active.length - 1]
  if (!start || !end) return []
  return daysBetween(start, end).map((day) => byDay.get(day) || { day, sent: 0, opened: 0, replied: 0, newLeads: 0 })
}

// --- cumulative reply rate ---------------------------------------------------------

// The cumulative reply rate counts from the campaign's start, but at most this many days back.
export const CUMULATIVE_MAX_DAYS = 365

/** First day the cumulative series is read from: CUMULATIVE_MAX_DAYS back from `to`, inclusive. */
export function cumulativeFrom(to) {
  return addDays(to, -(CUMULATIVE_MAX_DAYS - 1))
}

/**
 * Was the 365-day cap reached? When the earliest campaign creation date is known: it is
 * before the cap. Otherwise: the first day with any sending is the cap day itself.
 * @param {string[]} createdDays YYYY-MM-DD creation days of the saved campaigns ('' unknown)
 * @param {{ day: string, sent: number }[]} rows daily rows read from `from`
 * @param {string} from first day read
 */
export function cumulativeCapped(createdDays, rows, from) {
  const known = (Array.isArray(createdDays) ? createdDays : []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))).sort()
  if (known.length) return known[0] < from
  const first = (Array.isArray(rows) ? rows : []).filter((r) => r.sent > 0).map((r) => r.day).sort()[0]
  return first === from
}

/**
 * Each day of the range with the totals from the campaign's start through that day:
 * cumSent, cumReplied (the daily "unique_replies" summed) and cumRate = cumReplied ÷ cumSent
 * (null before anything was sent). `all` holds every day read since the start (any order).
 * @param {{ day: string }[]} range rows shown in the chart (shapeDaily for the range)
 * @param {{ day: string, sent: number, replied: number }[]} all daily rows since the start
 */
export function withCumulative(range, all) {
  const days = [...(Array.isArray(all) ? all : [])].sort((a, b) => a.day.localeCompare(b.day))
  let i = 0
  let sent = 0
  let replied = 0
  return (Array.isArray(range) ? range : []).map((r) => {
    while (i < days.length && days[i].day <= r.day) {
      sent += num(days[i].sent)
      replied += num(days[i].replied)
      i += 1
    }
    return { ...r, cumSent: sent, cumReplied: replied, cumRate: sent > 0 ? replied / sent : null }
  })
}

/**
 * Which points carry a number label: every point up to `max` points, else every Nth,
 * counted back from the last one (the latest day is always labelled).
 * @returns {(index: number) => boolean}
 */
export function labelEvery(count, max = 14) {
  const n = Math.max(0, Number(count) || 0)
  const step = n <= max ? 1 : Math.ceil(n / max)
  return (index) => index >= 0 && index < n && (n - 1 - index) % step === 0
}

/** "First email", "Follow-up 1", … from a step number. */
export function stepLabel(step) {
  if (step == null) return 'Unknown step'
  return step <= 1 ? 'First email' : `Follow-up ${step - 1}`
}

/**
 * Rows from /campaigns/analytics/steps (one array per campaign), summed by step and
 * variant. Steps are read as 1-based unless a 0 appears (then shifted). Variants are
 * 0-based (0 = A). `variants` is true when any step has more than one.
 */
export function shapeSteps(perCampaign) {
  const raw = perCampaign.flatMap((list) => (Array.isArray(list) ? list : []))
  const steps = raw.map((r) => (r?.step == null || r.step === '' ? null : Number(r.step))).filter((s) => Number.isFinite(s))
  const shift = steps.some((s) => s === 0) ? 1 : 0
  const map = new Map()
  for (const r of raw) {
    const s = r?.step == null || r.step === '' ? null : Number(r.step)
    const step = Number.isFinite(s) ? s + shift : null
    const v = r?.variant == null || r.variant === '' ? null : Number(r.variant)
    const variant = Number.isFinite(v) ? v : null
    const key = `${step}|${variant}`
    const row = map.get(key) || { step, variant, sent: 0, opened: 0, replied: 0, clicks: 0, meetings: 0 }
    row.sent += num(r.sent)
    row.opened += num(r.unique_opened)
    row.replied += num(r.unique_replies)
    row.clicks += num(r.unique_clicks)
    row.meetings += num(r.meetings_booked)
    map.set(key, row)
  }
  const rows = [...map.values()]
    .filter((r) => r.sent || r.opened || r.replied)
    .sort((a, b) => (a.step ?? 999) - (b.step ?? 999) || (a.variant ?? 999) - (b.variant ?? 999))
  const perStep = new Map()
  for (const r of rows) perStep.set(r.step, (perStep.get(r.step) || 0) + 1)
  const variants = [...perStep.values()].some((n) => n > 1)
  const finish = (r) => ({
    ...r,
    label: stepLabel(r.step),
    variantLabel: r.variant == null ? '' : String.fromCharCode(65 + Math.min(25, Math.max(0, r.variant))),
    openRate: ratio(r.opened, r.sent),
    replyRate: ratio(r.replied, r.sent),
  })
  const byStep = new Map()
  for (const r of rows) {
    const s = byStep.get(r.step) || { step: r.step, variant: null, sent: 0, opened: 0, replied: 0, clicks: 0, meetings: 0 }
    s.sent += r.sent
    s.opened += r.opened
    s.replied += r.replied
    s.clicks += r.clicks
    s.meetings += r.meetings
    byStep.set(r.step, s)
  }
  return {
    steps: [...byStep.values()].map(finish),
    variants: variants ? rows.map(finish) : [],
  }
}

/** One row per campaign from /campaigns/analytics for the window. */
export function shapeCampaigns(raw, ids) {
  const rows = asRows(raw)
  const byId = new Map(rows.map((r) => [String(r.campaign_id || '').toLowerCase(), r]))
  return ids.map((id) => {
    const r = byId.get(id)
    if (!r) return { id, name: '', status: 'Not found', statusTone: 'bad', ...shapeTotals([]), bounceRate: null, replyRate: null }
    const t = shapeTotals([r])
    const code = Number(r.campaign_status)
    return {
      id,
      name: String(r.campaign_name || ''),
      status: CAMPAIGN_STATUS[code] ?? `Status ${r.campaign_status}`,
      statusTone: code === 1 ? 'good' : code < 0 ? 'bad' : 'muted',
      leads: num(r.leads_count),
      contacted: num(r.contacted_count),
      completed: num(r.completed_count),
      ...t,
      bounceRate: ratio(t.bounced, t.sent),
      replyRate: ratio(t.replied, t.delivered),
    }
  })
}

/** Sending inboxes with Instantly's warm-up results (POST /accounts/warmup-analytics). */
export function shapeInboxes(emails, warmup) {
  const agg = warmup?.aggregate_data && typeof warmup.aggregate_data === 'object' ? warmup.aggregate_data : {}
  return [...new Set(emails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))].sort().map((email) => {
    const a = agg[email] || Object.entries(agg).find(([k]) => k.toLowerCase() === email)?.[1] || null
    const score = a && Number.isFinite(Number(a.health_score)) ? Number(a.health_score) : null
    const landed = num(a?.landed_inbox) + num(a?.landed_spam)
    const inboxRate = landed > 0 ? num(a?.landed_inbox) / landed : null
    let tone = 'muted'
    if (score != null) tone = score < 70 || (inboxRate != null && inboxRate < 0.9) ? 'warn' : 'good'
    return { email, score, inboxRate, warmupSent: num(a?.sent), tone }
  })
}

/** GA4 rows [campaign, landingPage] × [sessions, engagedSessions, keyEvents] → totals and tables. */
export function shapeSiteVisits(rows) {
  const totals = { sessions: 0, engaged: 0, keyEvents: 0 }
  const campaigns = new Map()
  const pages = new Map()
  for (const r of Array.isArray(rows) ? rows : []) {
    const [campaign = '', page = ''] = r.dims || []
    const [sessions = 0, engaged = 0, keyEvents = 0] = r.metrics || []
    totals.sessions += sessions
    totals.engaged += engaged
    totals.keyEvents += keyEvents
    for (const [map, key] of [
      [campaigns, campaign || '(not set)'],
      [pages, page || '(not set)'],
    ]) {
      const row = map.get(key) || { name: key, sessions: 0, engaged: 0, keyEvents: 0 }
      row.sessions += sessions
      row.engaged += engaged
      row.keyEvents += keyEvents
      map.set(key, row)
    }
  }
  const sorted = (map) => [...map.values()].sort((a, b) => b.sessions - a.sessions).slice(0, 20)
  return { ...totals, engagedRate: ratio(totals.engaged, totals.sessions), campaigns: sorted(campaigns), pages: sorted(pages) }
}

/** Campaign list (GET /campaigns) → [{ id, name, status }]. */
export function shapeCampaignList(items) {
  return (Array.isArray(items) ? items : [])
    .filter((c) => c && UUID_RE.test(String(c.id || '')))
    .map((c) => ({
      id: String(c.id).toLowerCase(),
      name: String(c.name || ''),
      status: CAMPAIGN_STATUS[Number(c.status)] ?? `Status ${c.status}`,
    }))
}

// --- Cal.com bookings ---------------------------------------------------------

const FREE_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'me.com',
  'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'yandex.com', 'zoho.com', 'fastmail.com',
])

/** Event type slugs to count (empty = every event type). */
export function normalizeEventTypes(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\s,]+/)
  const slugs = [...new Set(list.map((v) => String(v ?? '').trim().toLowerCase()).filter(Boolean))]
  const bad = slugs.find((s) => !/^[a-z0-9._-]{1,120}$/.test(s))
  if (bad) {
    const err = new Error(`"${bad.slice(0, 60)}" is not a Cal.com event type`)
    err.statusCode = 400
    throw err
  }
  return slugs.slice(0, 30)
}

// Consumer and ISP mail brands by the first label of the domain, so regional forms
// (yahoo.co.uk, hotmail.fr, gmx.de, mail.ru, web.de) count as free mail too. A real
// company caught here only loses "same company" matching, the safe side.
const FREE_MAIL_BRANDS = new Set([
  'gmail', 'googlemail', 'yahoo', 'ymail', 'rocketmail', 'outlook', 'hotmail', 'live', 'msn', 'passport', 'icloud', 'me', 'mac',
  'aol', 'aim', 'proton', 'protonmail', 'pm', 'gmx', 'mail', 'email', 'yandex', 'zoho', 'fastmail', 'hey', 'tutanota', 'tuta',
  'tutamail', 'hushmail', 'duck', 'web', 'qq', '163', '126', 'sina', 'naver', 'daum', 'hanmail', 'rediffmail', 'seznam',
  'libero', 'virgilio', 'laposte', 'orange', 'wanadoo', 'free', 'sfr', 'bluewin', 't-online', 'freenet', 'arcor', 'comcast',
  'xfinity', 'att', 'sbcglobal', 'bellsouth', 'verizon', 'cox', 'charter', 'spectrum', 'earthlink', 'optonline', 'rr',
  'roadrunner', 'frontier', 'centurylink', 'windstream', 'juno', 'netzero', 'btinternet', 'btopenworld', 'sky', 'talktalk',
  'virginmedia', 'ntlworld', 'blueyonder', 'shaw', 'rogers', 'telus', 'sympatico', 'bell', 'bigpond', 'optusnet', 'inbox',
  'ukr', 'rambler', 'bk', 'list', 'uol', 'bol', 'terra', 'walla',
])

/** True for free-mail and ISP domains: a shared domain says nothing about the company. */
export function isFreeMailDomain(domain) {
  const d = String(domain || '').trim().toLowerCase()
  if (!d) return false
  return FREE_MAIL.has(d) || FREE_MAIL_BRANDS.has(d.split('.')[0])
}

/** The company part of an address, or '' for free-mail providers (a shared domain says nothing). */
export function companyDomain(email) {
  const domain = String(email || '').trim().toLowerCase().split('@')[1] || ''
  return domain && !isFreeMailDomain(domain) ? domain : ''
}

function lower(value) {
  return String(value ?? '').trim().toLowerCase()
}

/** A booking-form answer as text ({ value } objects, lists and strings). */
function answerText(value) {
  if (value == null) return ''
  if (Array.isArray(value)) return value.map(answerText).filter(Boolean).join(', ')
  if (typeof value === 'object') return answerText(value.value ?? value.label ?? '')
  return String(value)
}

/**
 * Where the booking says it came from: Cal.com metadata (what a site's booking page
 * passes, e.g. Rupert's src / utm_source), else hidden booking questions named utm_source.
 */
export function bookingSource(booking) {
  const meta = booking?.metadata && typeof booking.metadata === 'object' ? booking.metadata : {}
  const fields = booking?.bookingFieldsResponses && typeof booking.bookingFieldsResponses === 'object' ? booking.bookingFieldsResponses : {}
  const source = lower(meta.src || meta.utm_source || answerText(fields.utm_source))
  const campaign = String(meta.utm_campaign || answerText(fields.utm_campaign) || '').trim()
  return { source, campaign }
}

/** Upcoming | Held | No-show | Cancelled | Unconfirmed | Rescheduled. */
export function bookingStatus(booking, now = new Date()) {
  const status = lower(booking?.status)
  if (booking?.rescheduledToUid) return 'Rescheduled'
  if (status === 'cancelled' || status === 'rejected') return 'Cancelled'
  if (status === 'pending' || status === 'awaiting_host' || status === 'unconfirmed') return 'Unconfirmed'
  const end = Date.parse(booking?.end || booking?.start || '')
  if (Number.isFinite(end) && end > now.getTime()) return 'Upcoming'
  const attendees = Array.isArray(booking?.attendees) ? booking.attendees : []
  if (booking?.absentHost || (attendees.length && attendees.every((a) => a?.absent === true))) return 'No-show'
  return 'Held'
}

/** The booker: the first attendee. */
export function bookingPerson(booking) {
  const a = (Array.isArray(booking?.attendees) ? booking.attendees : [])[0] || {}
  const fields = booking?.bookingFieldsResponses && typeof booking.bookingFieldsResponses === 'object' ? booking.bookingFieldsResponses : {}
  return {
    name: String(a.name || answerText(fields.name) || '').trim(),
    email: lower(a.email || answerText(fields.email)),
  }
}

/** Keep only the chosen event types (by slug); no choice keeps all. */
export function filterEventTypes(bookings, slugs) {
  if (!slugs?.length) return bookings
  const set = new Set(slugs)
  return bookings.filter((b) => set.has(lower(b?.eventType?.slug)))
}

/** Event types seen in bookings, for the Setup picker. */
export function eventTypesOf(bookings) {
  const map = new Map()
  for (const b of bookings) {
    const slug = lower(b?.eventType?.slug)
    if (!slug) continue
    // A booking's title names the attendee, so the slug is the label.
    const row = map.get(slug) || { slug, title: slug.replace(/[-_]+/g, ' '), count: 0 }
    row.count += 1
    map.set(slug, row)
  }
  return [...map.values()].sort((a, b) => b.count - a.count)
}

/**
 * Cal.com's own event types (real titles) joined with those seen in bookings (counts).
 * An event type with no booking is kept with count 0; one seen only in bookings keeps its slug as title.
 * @param {object[]} defined items of GET /event-types
 * @param {{ slug: string, title: string, count: number }[]} seen from eventTypesOf
 */
export function mergeEventTypes(defined, seen) {
  const map = new Map()
  for (const t of Array.isArray(defined) ? defined : []) {
    const slug = lower(t?.slug)
    if (!slug || map.has(slug)) continue
    const title = typeof t?.title === 'string' && t.title.trim() ? t.title.trim().slice(0, 120) : slug.replace(/[-_]+/g, ' ')
    map.set(slug, { slug, title, count: 0 })
  }
  for (const s of Array.isArray(seen) ? seen : []) {
    const row = map.get(s.slug)
    if (row) row.count = s.count
    else map.set(s.slug, { ...s })
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
}

/**
 * Bookings made in the window, each marked "from email" when the booker is a lead in
 * the campaigns (by address, else by company domain) or the booking carries the
 * campaign's utm_source. Rescheduled originals are listed but not counted (their new
 * booking is); cancelled ones are listed and not counted.
 * @param {object[]} bookings Cal.com bookings
 * @param {{ emails: Set<string>, domains: Set<string> }} leads matches found in Instantly
 * @param {string} utmSource
 */
export function shapeBookings(bookings, leads, utmSource, now = new Date()) {
  const utm = lower(utmSource)
  const rows = bookings.map((b) => {
    const person = bookingPerson(b)
    const src = bookingSource(b)
    const status = bookingStatus(b, now)
    let match = ''
    if (person.email && leads.emails.has(person.email)) match = 'Lead in campaign'
    else if (companyDomain(person.email) && leads.domains.has(companyDomain(person.email))) match = 'Same company as a lead'
    else if (utm && src.source === utm) match = 'Link from email'
    return {
      uid: String(b.uid || b.id || ''),
      name: person.name,
      email: person.email,
      title: String(b.title || ''),
      eventType: lower(b?.eventType?.slug),
      bookedAt: b.createdAt || null,
      start: b.start || null,
      status,
      source: src.source,
      utmCampaign: src.campaign,
      match,
      fromEmail: Boolean(match),
      counts: status !== 'Cancelled' && status !== 'Rescheduled',
    }
  })
  rows.sort((a, b) => String(b.bookedAt).localeCompare(String(a.bookedAt)))
  const counted = rows.filter((r) => r.counts)
  const fromEmail = counted.filter((r) => r.fromEmail)
  const tally = (list) => ({
    total: list.length,
    upcoming: list.filter((r) => r.status === 'Upcoming').length,
    held: list.filter((r) => r.status === 'Held').length,
    noShow: list.filter((r) => r.status === 'No-show').length,
  })
  return {
    all: tally(counted),
    fromEmail: tally(fromEmail),
    cancelled: rows.filter((r) => r.status === 'Cancelled' && r.fromEmail).length,
    rows,
  }
}

// --- leads left ------------------------------------------------------------------

/** Warn when the leads not yet contacted cover this many sending days or fewer. */
export const RUNWAY_ALERT_DAYS = 3

const WEEKDAYS = [1, 2, 3, 4, 5]

/**
 * The days of the week a campaign sends on (0 = Sunday), from its schedules
 * (campaign_schedule.schedules[].days). Monday to Friday when it has none.
 * ASSUMED, not verified live: the keys are "0".."6" with 0 = Sunday.
 */
export function sendingWeekdays(detail) {
  const schedules = Array.isArray(detail?.campaign_schedule?.schedules) ? detail.campaign_schedule.schedules : []
  const on = new Set()
  for (const s of schedules) {
    const days = s?.days && typeof s.days === 'object' ? s.days : {}
    for (const [k, v] of Object.entries(days)) {
      const d = Number(k)
      if (v === true && Number.isInteger(d) && d >= 0 && d <= 6) on.add(d)
    }
  }
  return on.size ? [...on].sort((a, b) => a - b) : WEEKDAYS
}

function positive(value) {
  const n = Number(value)
  return value != null && Number.isFinite(n) && n > 0 ? n : null
}

/** The day the leads run out, sending `perDay` on each sending day from `today` on. Null past a year. */
function lastSendingDay(today, left, perDay, weekdays) {
  let remaining = left
  for (let i = 0; i < 400; i += 1) {
    const day = addDays(today, i)
    if (!weekdays.includes(new Date(`${day}T00:00:00Z`).getUTCDay())) continue
    remaining -= perDay
    if (remaining <= 0) return day
  }
  return null
}

/**
 * Leads not yet contacted against the emails planned per day, per saved campaign.
 * - `rows`: /campaigns/analytics for ALL TIME (leads_count, contacted_count).
 * - `details`: GET /campaigns/{id} per id, same order as `ids` (null where it failed).
 * - `accounts`: the workspace's inboxes ({ email, daily_limit }), or null when not read.
 * Planned per day = the lowest of the campaign's daily limit, its daily cap on new
 * leads and the sum of its inboxes' limits (whichever are known). Days are sending
 * days. Only an Active or Completed campaign can alert: a paused one is not sending.
 * A sequence with follow-ups shares the daily limit, so it lasts longer than shown.
 */
export function leadRunway({ rows, ids, details = [], accounts = null, now = new Date() }) {
  const byId = new Map(asRows(rows).map((r) => [String(r.campaign_id || '').toLowerCase(), r]))
  const limits = Array.isArray(accounts)
    ? new Map(accounts.map((a) => [String(a?.email || '').trim().toLowerCase(), positive(a?.daily_limit)]))
    : null
  const today = isoDay(now)
  const campaigns = ids.map((id, i) => {
    const r = byId.get(id)
    const d = details[i] || null
    if (!r) return { id, name: String(d?.name || ''), found: false }
    const code = Number(r.campaign_status)
    const left = Math.max(0, num(r.leads_count) - num(r.contacted_count))
    const emails = Array.isArray(d?.email_list) ? d.email_list.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean) : []
    const known = limits ? emails.map((e) => limits.get(e)).filter((n) => n != null) : []
    // Every inbox's limit must be known, or the sum would be too low.
    const inboxLimit = emails.length && known.length === emails.length ? known.reduce((a, b) => a + b, 0) : null
    const campaignLimit = positive(d?.daily_limit)
    const candidates = [campaignLimit, positive(d?.daily_max_leads), inboxLimit].filter((n) => n != null)
    const perDay = candidates.length ? Math.min(...candidates) : null
    const sending = code === 1 || code === 3 || code === 4
    const days = perDay ? left / perDay : null
    const steps = Array.isArray(d?.sequences?.[0]?.steps) ? d.sequences[0].steps.length : null
    return {
      id,
      name: String(r.campaign_name || d?.name || ''),
      found: true,
      status: CAMPAIGN_STATUS[code] ?? `Status ${r.campaign_status}`,
      sending,
      leads: num(r.leads_count),
      left,
      perDay,
      campaignLimit,
      inboxLimit,
      inboxes: emails.length,
      days,
      lastDay: sending && perDay && left > 0 ? lastSendingDay(today, left, perDay, sendingWeekdays(d)) : null,
      followUps: steps != null ? steps > 1 : null,
      alert: sending && days != null && days <= RUNWAY_ALERT_DAYS,
    }
  })
  const found = campaigns.filter((c) => c.found)
  const judged = found.filter((c) => c.sending && c.days != null)
  // The campaign that runs dry first speaks for the view.
  const first = judged.length ? judged.reduce((a, b) => (b.days < a.days ? b : a)) : null
  return {
    campaigns,
    left: found.reduce((a, c) => a + c.left, 0),
    perDay: judged.length ? judged.reduce((a, c) => a + c.perDay, 0) : null,
    days: first ? first.days : null,
    lastDay: first ? first.lastDay : null,
    alert: found.some((c) => c.alert),
    alertDays: RUNWAY_ALERT_DAYS,
  }
}
