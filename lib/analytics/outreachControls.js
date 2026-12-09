// Analytics → Outreach → Controls: which inboxes send a campaign, and who is kept out
// of it. Pure: shapes Instantly answers and plans changes; no fetches here.
//
// The Instantly workspace can be shared with other companies' campaigns, so an inbox
// that another live campaign sends from is "locked": it cannot be added here, and its
// daily limit and warm-up (settings of the inbox, not of the campaign) cannot be
// changed here either, since that would change the other campaign too.

import { CAMPAIGN_STATUS, companyDomain } from './outreach.js'

export const DAILY_LIMIT_MIN = 1
// Per inbox, per day. Cold email guidance is 30–50 per inbox; 100 leaves room
// without letting a typo send thousands.
export const DAILY_LIMIT_MAX = 100
export const FIRST_NAME_MIN = 2

// Instantly campaign status 3 = Completed: it sends nothing more, so it locks nothing.
const DONE_STATUSES = new Set([3])

function fail(message) {
  const err = new Error(message)
  err.statusCode = 400
  return err
}

function lower(value) {
  return String(value ?? '').trim().toLowerCase()
}

/** Whitespace-insensitive, case-insensitive form of a name. */
export function nameKey(value) {
  return lower(value).replace(/\s+/g, ' ')
}

function emailsOf(list) {
  return (Array.isArray(list) ? list : []).map(lower).filter(Boolean)
}

/** A campaign that still sends (or may: drafts and paused ones count). */
export function isLiveCampaign(campaign) {
  return !DONE_STATUSES.has(Number(campaign?.status))
}

/** Does the campaign pick inboxes by tag (Instantly's email_tag_list)? */
export function usesTags(campaign) {
  return Array.isArray(campaign?.email_tag_list) && campaign.email_tag_list.length > 0
}

function statusLabel(status) {
  return CAMPAIGN_STATUS[Number(status)] ?? `Status ${status}`
}

/**
 * One row per workspace inbox for the chosen campaign.
 * @param {object[]} accounts items of GET /accounts
 * @param {object[]} campaigns every campaign in the workspace, each with email_list
 * @param {string} campaignId the chosen campaign
 * @returns {{ email: string, status: number|null, dailyLimit: number|null, warmupOn: boolean,
 *   inCampaign: boolean, otherCampaigns: { id: string, name: string, status: string }[], locked: boolean }[]}
 */
export function shapeInboxRows(accounts, campaigns, campaignId) {
  const id = lower(campaignId)
  const mine = (Array.isArray(campaigns) ? campaigns : []).find((c) => lower(c?.id) === id)
  const inCampaign = new Set(emailsOf(mine?.email_list))
  const others = (Array.isArray(campaigns) ? campaigns : []).filter((c) => c && lower(c.id) !== id)
  const usedBy = new Map()
  for (const c of others) {
    for (const email of emailsOf(c.email_list)) {
      const list = usedBy.get(email) || []
      list.push({ id: lower(c.id), name: String(c.name || ''), status: statusLabel(c.status), live: isLiveCampaign(c) })
      usedBy.set(email, list)
    }
  }
  const seen = new Set()
  const rows = []
  const add = (email, a) => {
    if (!email || seen.has(email)) return
    seen.add(email)
    const other = usedBy.get(email) || []
    const limit = Number(a?.daily_limit)
    rows.push({
      email,
      status: a && a.status != null && Number.isFinite(Number(a.status)) ? Number(a.status) : null,
      dailyLimit: a && a.daily_limit != null && Number.isFinite(limit) ? limit : null,
      // Instantly warmup_status 1 = warm-up running.
      warmupOn: Number(a?.warmup_status) === 1,
      inCampaign: inCampaign.has(email),
      otherCampaigns: other.map(({ id: oid, name, status }) => ({ id: oid, name, status })),
      locked: other.some((o) => o.live),
      known: Boolean(a),
    })
  }
  for (const a of Array.isArray(accounts) ? accounts : []) add(lower(a?.email), a)
  // An inbox on the campaign that the account list did not return still shows (and can be removed).
  for (const email of inCampaign) add(email, null)
  return rows.sort(
    (a, b) => Number(b.inCampaign) - Number(a.inCampaign) || Number(a.locked) - Number(b.locked) || a.email.localeCompare(b.email)
  )
}

/** Emails/day for one inbox: a whole number in the allowed range. Throws otherwise. */
export function normalizeDailyLimit(value, email = '') {
  const n = Number(value)
  if (!Number.isInteger(n) || n < DAILY_LIMIT_MIN || n > DAILY_LIMIT_MAX) {
    throw fail(`Emails per day${email ? ` for ${email}` : ''} must be a whole number from ${DAILY_LIMIT_MIN} to ${DAILY_LIMIT_MAX}`)
  }
  return n
}

/**
 * What to change so the campaign's inboxes match the request. Only inboxes in the
 * request are considered; the rest keep their state. Throws on any change to a locked
 * inbox (adding it, its limit, its warm-up), an unknown inbox or a bad limit.
 * Limit and warm-up are only changed for inboxes that send this campaign after the save.
 * @param {ReturnType<typeof shapeInboxRows>} rows current state
 * @param {{ email: string, selected: boolean, dailyLimit?: number|null, warmup?: boolean }[]} requested
 * @param {string[]} currentList the campaign's email_list as Instantly has it (order kept)
 */
export function planInboxChanges(rows, requested, currentList) {
  if (!Array.isArray(requested)) throw fail('inboxes must be a list')
  if (requested.length > 500) throw fail('Too many inboxes in one save')
  const byEmail = new Map(rows.map((r) => [r.email, r]))
  const list = emailsOf(currentList)
  const keep = new Set(list)
  const add = []
  const limitChanges = []
  const warmupOn = []
  const warmupOff = []
  const seen = new Set()
  for (const want of requested) {
    const email = lower(want?.email)
    if (!email || seen.has(email)) continue
    seen.add(email)
    const row = byEmail.get(email)
    if (!row) throw fail(`${email} is not an inbox in this Instantly workspace`)
    const selected = want.selected === true
    if (selected && !row.inCampaign) {
      if (row.locked) throw fail(`${email} sends for another campaign (${row.otherCampaigns.map((c) => c.name || c.id).join(', ')}), so it can't be added here`)
      if (!row.known) throw fail(`${email} was not found in the workspace's inboxes`)
      add.push(email)
    }
    if (!selected && row.inCampaign) keep.delete(email)
    if (!selected) continue
    if (want.dailyLimit != null && want.dailyLimit !== '') {
      const to = normalizeDailyLimit(want.dailyLimit, email)
      if (to !== row.dailyLimit) {
        if (row.locked) throw fail(`${email} also sends for another campaign; change its emails per day in Instantly`)
        limitChanges.push({ email, from: row.dailyLimit, to })
      }
    }
    if (typeof want.warmup === 'boolean' && want.warmup !== row.warmupOn) {
      if (row.locked) throw fail(`${email} also sends for another campaign; change its warm-up in Instantly`)
      if (!row.known) throw fail(`${email} was not found in the workspace's inboxes`)
      ;(want.warmup ? warmupOn : warmupOff).push(email)
    }
  }
  const emailList = [...list.filter((e) => keep.has(e)), ...add]
  if (!emailList.length) throw fail('Keep at least one inbox on the campaign')
  const listChanged = emailList.length !== list.length || emailList.some((e, i) => e !== list[i])
  return { emailList, listChanged, added: add, removed: list.filter((e) => !keep.has(e)), limitChanges, warmupOn, warmupOff }
}

// --- leads and exclusions ----------------------------------------------------

/** The typed first name, trimmed; throws when shorter than FIRST_NAME_MIN. */
export function normalizeFirstName(value) {
  const v = String(value ?? '').trim().replace(/\s+/g, ' ')
  if (v.length < FIRST_NAME_MIN) throw fail(`Type at least ${FIRST_NAME_MIN} letters of the first name`)
  if (v.length > 60) throw fail('That first name is too long')
  return v
}

function firstNameOf(x) {
  return x?.first_name ?? x?.firstName ?? ''
}

function lastNameOf(x) {
  return x?.last_name ?? x?.lastName ?? ''
}

/**
 * Leads whose first name starts with the typed text (case-insensitive), by last name.
 * Instantly's search also matches emails, companies and titles; this keeps first names only.
 */
export function filterByFirstName(leads, typed) {
  const want = nameKey(typed)
  if (want.length < FIRST_NAME_MIN) return []
  return (Array.isArray(leads) ? leads : [])
    .filter((l) => nameKey(firstNameOf(l)).startsWith(want))
    .sort(
      (a, b) =>
        nameKey(lastNameOf(a)).localeCompare(nameKey(lastNameOf(b))) ||
        nameKey(firstNameOf(a)).localeCompare(nameKey(firstNameOf(b))) ||
        lower(a?.email).localeCompare(lower(b?.email))
    )
}

/** "acme.com" from "https://www.Acme.com/about" or "acme.com"; '' for free mail or junk. */
export function cleanDomain(value) {
  const v = lower(value).replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0]
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) return ''
  return companyDomain(`x@${v}`)
}

/** The company a lead or exclusion belongs to: its address's domain, else its company_domain (free mail never counts). */
export function domainOf(x) {
  return companyDomain(x?.email) || cleanDomain(x?.company_domain ?? x?.companyDomain)
}

/**
 * Is this lead excluded? Same address, or same first and last name (both given) at the
 * same company domain (not free mail).
 * @param {object} lead an Instantly lead (email, first_name, last_name, company_domain)
 * @param {object[]} exclusions rows of outreach_exclusions
 */
export function isExcluded(lead, exclusions) {
  const email = lower(lead?.email)
  const first = nameKey(firstNameOf(lead))
  const last = nameKey(lastNameOf(lead))
  const domain = domainOf(lead)
  for (const x of Array.isArray(exclusions) ? exclusions : []) {
    if (email && lower(x?.email) === email) return true
    if (!first || !last || !domain) continue
    if (nameKey(firstNameOf(x)) === first && nameKey(lastNameOf(x)) === last && domainOf(x) === domain) return true
  }
  return false
}

/** Holding-list leads → those the gate lets into the campaign and those it keeps back. */
export function splitHolding(leads, exclusions) {
  const allowed = []
  const heldBack = []
  for (const lead of Array.isArray(leads) ? leads : []) {
    if (!lead?.id || !lower(lead.email)) continue
    ;(isExcluded(lead, exclusions) ? heldBack : allowed).push(lead)
  }
  return { allowed, heldBack }
}

/** "Ada Lovelace", else the address. */
export function leadName(x) {
  const name = `${String(firstNameOf(x) || '').trim()} ${String(lastNameOf(x) || '').trim()}`.trim()
  return name || lower(x?.email)
}

// Instantly lead status (lead.status): 1 active, 2 paused, 3 completed, -1 bounced, -2 unsubscribed, -3 skipped.
const LEAD_STATUS = { 1: 'Active', 2: 'Paused', 3: 'Completed', '-1': 'Bounced', '-2': 'Unsubscribed', '-3': 'Skipped' }

/** One search result row for the UI. */
export function shapeLeadRow(lead, where, exclusions) {
  return {
    id: String(lead?.id || ''),
    email: lower(lead?.email),
    firstName: String(firstNameOf(lead) || '').trim(),
    lastName: String(lastNameOf(lead) || '').trim(),
    companyName: String(lead?.company_name ?? lead?.companyName ?? '').trim(),
    where,
    status: lead?.status == null ? '' : LEAD_STATUS[Number(lead.status)] ?? `Status ${lead.status}`,
    excluded: isExcluded(lead, exclusions),
  }
}

/**
 * Exclude / restore input from the browser, cleaned. Every excluded person needs an address.
 * @returns {{ exclude: { email: string, first_name: string, last_name: string, company_name: string, company_domain: string }[], restore: string[] }}
 */
export function normalizeExclusionInput(body, max = 50) {
  const clip = (v, n = 200) => String(v ?? '').trim().slice(0, n)
  const exclude = []
  const seen = new Set()
  for (const x of Array.isArray(body?.exclude) ? body.exclude : []) {
    const email = lower(x?.email)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) throw fail(`"${clip(x?.email, 60)}" is not an email address`)
    if (seen.has(email)) continue
    seen.add(email)
    exclude.push({
      email,
      first_name: clip(x.firstName ?? x.first_name),
      last_name: clip(x.lastName ?? x.last_name),
      company_name: clip(x.companyName ?? x.company_name),
      company_domain: companyDomain(email) || cleanDomain(x.companyDomain ?? x.company_domain),
    })
  }
  const restore = [...new Set((Array.isArray(body?.restore) ? body.restore : []).map(lower).filter(Boolean))].filter((e) => !seen.has(e))
  if (exclude.length > max) throw fail(`At most ${max} people at a time`)
  if (restore.length > 200) throw fail('At most 200 people restored at a time')
  return { exclude, restore }
}

/** Saved exclusions whose first name starts with the typed text (already removed people still show). */
export function matchingExclusions(exclusions, typed) {
  return filterByFirstName(exclusions, typed)
}

/** Split a list into batches of `size`. */
export function chunk(list, size) {
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}
