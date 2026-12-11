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
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const INBOX_FIELDS = ['selected', 'dailyLimit', 'warmup']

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

/** Case-, accent- and whitespace-insensitive form of a name ("José " → "jose"). */
export function nameKey(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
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
 * One row per workspace inbox for the chosen campaign. `rawEmail` keeps the casing
 * Instantly returned, for writing back.
 * @param {object[]} accounts items of GET /accounts
 * @param {object[]} campaigns every campaign in the workspace, each with email_list
 * @param {string} campaignId the chosen campaign
 */
export function shapeInboxRows(accounts, campaigns, campaignId) {
  const id = lower(campaignId)
  const mine = (Array.isArray(campaigns) ? campaigns : []).find((c) => lower(c?.id) === id)
  const mineRaw = new Map((Array.isArray(mine?.email_list) ? mine.email_list : []).map((e) => [lower(e), String(e).trim()]))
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
  const add = (email, rawEmail, a) => {
    if (!email || seen.has(email)) return
    seen.add(email)
    const other = usedBy.get(email) || []
    const limit = Number(a?.daily_limit)
    rows.push({
      email,
      rawEmail,
      status: a && a.status != null && Number.isFinite(Number(a.status)) ? Number(a.status) : null,
      dailyLimit: a && a.daily_limit != null && Number.isFinite(limit) ? limit : null,
      // Instantly warmup_status 1 = warm-up active.
      warmupOn: Number(a?.warmup_status) === 1,
      inCampaign: mineRaw.has(email),
      otherCampaigns: other.map(({ id: oid, name, status }) => ({ id: oid, name, status })),
      locked: other.some((o) => o.live),
      known: Boolean(a),
    })
  }
  for (const a of Array.isArray(accounts) ? accounts : []) add(lower(a?.email), String(a?.email || '').trim(), a)
  // An inbox on the campaign that the account list did not return still shows (and can be removed).
  for (const [email, raw] of mineRaw) add(email, raw, null)
  return rows.sort(
    (a, b) => Number(b.inCampaign) - Number(a.inCampaign) || Number(a.locked) - Number(b.locked) || a.email.localeCompare(b.email)
  )
}

/** Emails/day for one inbox: a number or numeric string, whole, in range. Throws otherwise. */
export function normalizeDailyLimit(value, email = '') {
  const ok = typeof value === 'number' || (typeof value === 'string' && /^\s*\d+\s*$/.test(value))
  const n = ok ? Number(value) : NaN
  if (!Number.isInteger(n) || n < DAILY_LIMIT_MIN || n > DAILY_LIMIT_MAX) {
    throw fail(`Emails per day${email ? ` for ${email}` : ''} must be a whole number from ${DAILY_LIMIT_MIN} to ${DAILY_LIMIT_MAX}`)
  }
  return n
}

function stale(email) {
  return fail(`${email}: changed in Instantly since you opened this — reload and try again`)
}

/**
 * What to change, from the fields the user touched: [{ email, field, from, to }].
 * `from` is what the browser saw; a change whose `from` no longer matches Instantly is
 * refused. Throws on any change to a locked inbox (adding it, its limit, its warm-up),
 * an unknown inbox, a bad limit, or a campaign left with no inbox. Limit and warm-up
 * are only changed for inboxes that send this campaign after the save.
 * @param {ReturnType<typeof shapeInboxRows>} rows current state
 * @param {{ email: string, field: 'selected'|'dailyLimit'|'warmup', from: any, to: any }[]} changes
 * @param {string[]} currentList the campaign's email_list as Instantly has it (order and casing kept)
 */
export function planInboxChanges(rows, changes, currentList) {
  if (!Array.isArray(changes)) throw fail('changes must be a list')
  if (changes.length > 1500) throw fail('Too many changes in one save')
  const byEmail = new Map(rows.map((r) => [r.email, r]))
  const list = (Array.isArray(currentList) ? currentList : []).map((e) => String(e).trim()).filter(Boolean)
  const remove = new Set()
  const add = []
  const limits = []
  const warmups = []
  const seen = new Set()
  for (const c of changes) {
    const email = lower(c?.email)
    const field = String(c?.field || '')
    if (!INBOX_FIELDS.includes(field)) throw fail(`Unknown inbox setting "${field.slice(0, 30)}"`)
    if (seen.has(`${email}|${field}`)) throw fail(`${email} ${field} changed twice in one save`)
    seen.add(`${email}|${field}`)
    const row = byEmail.get(email)
    if (!row) throw fail(`${email || 'An inbox'} is not an inbox in this Instantly workspace`)
    if (field === 'selected') {
      if (typeof c.from !== 'boolean' || typeof c.to !== 'boolean') throw fail('selected must be true or false')
      if (c.from !== row.inCampaign) throw stale(email)
      if (c.to === row.inCampaign) continue
      if (c.to) {
        if (row.locked) throw fail(`${email} sends for another campaign (${row.otherCampaigns.map((o) => o.name || o.id).join(', ')}), so it can't be added here`)
        if (!row.known) throw fail(`${email} was not found in the workspace's inboxes`)
        add.push(row)
      } else {
        remove.add(email)
      }
    } else if (field === 'dailyLimit') {
      const from = c.from == null || c.from === '' ? null : Number(c.from)
      if (from !== row.dailyLimit) throw stale(email)
      const to = normalizeDailyLimit(c.to, email)
      if (to === row.dailyLimit) continue
      if (!row.known) throw fail(`${email} was not found in the workspace's inboxes`)
      if (row.locked) throw fail(`${email} also sends for another campaign; change its emails per day in Instantly`)
      limits.push({ email, from: row.dailyLimit, to })
    } else {
      if (typeof c.from !== 'boolean' || typeof c.to !== 'boolean') throw fail('warmup must be true or false')
      if (c.from !== row.warmupOn) throw stale(email)
      if (c.to === row.warmupOn) continue
      if (!row.known) throw fail(`${email} was not found in the workspace's inboxes`)
      if (row.locked) throw fail(`${email} also sends for another campaign; change its warm-up in Instantly`)
      warmups.push({ email, on: c.to })
    }
  }
  const emailList = [...list.filter((e) => !remove.has(lower(e))), ...add.map((r) => r.rawEmail || r.email)]
  if (!emailList.length) throw fail('Keep at least one inbox on the campaign')
  const after = new Set(emailList.map(lower))
  const notSending = [...limits, ...warmups].find((x) => !after.has(x.email))
  if (notSending) throw fail(`${notSending.email} does not send this campaign; tick it to change its settings here`)
  const listChanged = emailList.length !== list.length || emailList.some((e, i) => e !== list[i])
  return {
    emailList,
    listChanged,
    added: add.map((r) => r.email),
    removed: list.filter((e) => remove.has(lower(e))).map(lower),
    limitChanges: limits,
    warmupOn: warmups.filter((w) => w.on).map((w) => w.email),
    warmupOff: warmups.filter((w) => !w.on).map((w) => w.email),
  }
}

/** Same inboxes, ignoring case and order? */
export function sameEmailSet(a, b) {
  const x = [...new Set(emailsOf(a))].sort()
  const y = [...new Set(emailsOf(b))].sort()
  return x.length === y.length && x.every((e, i) => e === y[i])
}

// --- leads and exclusions ----------------------------------------------------

/**
 * Leads that say they belong to the source asked for: `field` ('campaign' or 'list_id')
 * equal to `id`. A lead without the field is not counted. `unverified` is true when
 * Instantly returned leads and none of them could be placed.
 */
export function keepFromSource(items, field, id) {
  const all = Array.isArray(items) ? items : []
  const want = lower(id)
  const kept = all.filter((l) => want && lower(l?.[field]) === want)
  return { kept, unverified: all.length > 0 && kept.length === 0 }
}

/** The typed first name, trimmed; throws when shorter than FIRST_NAME_MIN. */
export function normalizeFirstName(value) {
  const v = String(value ?? '').trim().replace(/\s+/g, ' ')
  if (v.length < FIRST_NAME_MIN) throw fail(`Type at least ${FIRST_NAME_MIN} letters`)
  if (v.length > 200) throw fail('That search is too long')
  return v
}

function firstNameOf(x) {
  return x?.first_name ?? x?.firstName ?? ''
}

function lastNameOf(x) {
  return x?.last_name ?? x?.lastName ?? ''
}

/**
 * Leads whose first name starts with the typed text (case- and accent-insensitive), by
 * last name. Instantly's search also matches emails, companies and titles; this keeps first names only.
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

export const SEARCH_FIELDS = ['first', 'last', 'email', 'company']

/**
 * Leads (or saved exclusions) matching the typed text in one field: first or last name
 * (starts with; case- and accent-insensitive), email or company (contains). Sorted by name.
 */
export function filterLeads(leads, by, typed) {
  const field = SEARCH_FIELDS.includes(by) ? by : 'first'
  if (field === 'first') return filterByFirstName(leads, typed)
  const t = field === 'last' ? nameKey(typed) : lower(typed)
  if (t.length < FIRST_NAME_MIN) return []
  const ok = (l) => {
    if (field === 'last') return nameKey(lastNameOf(l)).startsWith(t)
    if (field === 'email') return lower(l?.email).includes(t)
    return lower(l?.company_name ?? l?.companyName).includes(t)
  }
  return (Array.isArray(leads) ? leads : [])
    .filter(ok)
    .sort(
      (a, b) =>
        nameKey(lastNameOf(a)).localeCompare(nameKey(lastNameOf(b))) ||
        nameKey(firstNameOf(a)).localeCompare(nameKey(firstNameOf(b))) ||
        lower(a?.email).localeCompare(lower(b?.email))
    )
}

/** Addresses pasted as free text (commas, semicolons, spaces or lines): valid ones, deduped, and the rest. */
export function parseEmailList(text, max = 500) {
  const valid = []
  const invalid = []
  const seen = new Set()
  for (const raw of String(text ?? '').split(/[\s,;<>]+/)) {
    const v = lower(raw).replace(/^mailto:/, '').replace(/^["'(]+|["').]+$/g, '')
    if (!v) continue
    if (!EMAIL_RE.test(v) || v.length > 320) {
      if (invalid.length < 20) invalid.push(raw.slice(0, 60))
      continue
    }
    if (seen.has(v)) continue
    seen.add(v)
    valid.push(v)
  }
  return { valid: valid.slice(0, max), invalid, over: Math.max(0, valid.length - max) }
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
 * The saved exclusion that keeps this lead out, or null. Same address, or same first
 * and last name (both given; case, accents and spaces ignored) at the same company
 * domain (not free mail). An email-only row (email_only, made by the replies triage's
 * exclusion of an address) matches only its own address, never by name.
 * @param {object} lead an Instantly lead (email, first_name, last_name, company_domain)
 * @param {object[]} exclusions rows of outreach_exclusions
 */
export function excludedBy(lead, exclusions) {
  const email = lower(lead?.email)
  const first = nameKey(firstNameOf(lead))
  const last = nameKey(lastNameOf(lead))
  const domain = domainOf(lead)
  const list = Array.isArray(exclusions) ? exclusions : []
  const direct = email && list.find((x) => lower(x?.email) === email)
  if (direct) return direct
  // A placeholder name ("." or "-") is no name: both parts need a letter.
  if (!/\p{L}/u.test(first) || !/\p{L}/u.test(last) || !domain) return null
  return (
    list.find(
      (x) => x?.email_only !== true && nameKey(firstNameOf(x)) === first && nameKey(lastNameOf(x)) === last && domainOf(x) === domain
    ) || null
  )
}

export function isExcluded(lead, exclusions) {
  return Boolean(excludedBy(lead, exclusions))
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

/**
 * Leads already sent to one of the company's campaigns (address in `contacted`, a Set of
 * lower-case addresses) and the rest. A lead with no address is dropped, as in splitHolding.
 */
export function splitContacted(leads, contacted) {
  const fresh = []
  const already = []
  const seen = contacted instanceof Set ? contacted : new Set()
  for (const lead of Array.isArray(leads) ? leads : []) {
    const email = lower(lead?.email)
    if (!lead?.id || !email) continue
    ;(seen.has(email) ? already : fresh).push(lead)
  }
  return { fresh, already }
}

/** Lower-case addresses of leads, without repeats and without blanks. */
export function leadEmails(leads) {
  return [...new Set((Array.isArray(leads) ? leads : []).map((l) => lower(l?.email)).filter((e) => e.includes('@')))]
}

/** "Ada Lovelace", else the address. */
export function leadName(x) {
  const name = `${String(firstNameOf(x) || '').trim()} ${String(lastNameOf(x) || '').trim()}`.trim()
  return name || lower(x?.email)
}

// Instantly lead status (lead.status): 1 active, 2 paused, 3 completed, -1 bounced, -2 unsubscribed, -3 skipped.
const LEAD_STATUS = { 1: 'Active', 2: 'Paused', 3: 'Completed', '-1': 'Bounced', '-2': 'Unsubscribed', '-3': 'Skipped' }

/** One search result row for the UI. `excludedBy` is the saved address that keeps this person out. */
export function shapeLeadRow(lead, where, exclusions) {
  const by = excludedBy(lead, exclusions)
  return {
    id: String(lead?.id || ''),
    email: lower(lead?.email),
    firstName: String(firstNameOf(lead) || '').trim(),
    lastName: String(lastNameOf(lead) || '').trim(),
    companyName: String(lead?.company_name ?? lead?.companyName ?? '').trim(),
    where,
    status: lead?.status == null ? '' : LEAD_STATUS[Number(lead.status)] ?? `Status ${lead.status}`,
    excluded: Boolean(by),
    excludedBy: by ? lower(by.email) : '',
    // Excluded as this address only (not the person at other addresses).
    emailOnly: Boolean(by && by.email_only === true),
  }
}

/**
 * email_only for a row about to be saved: a manual (person) exclusion is always false
 * (and so upgrades an email-only row); an email-only exclusion is true unless a person
 * row is already saved for the address (it never downgrades one).
 * @param {boolean} emailOnly this exclusion is of the address only
 * @param {{ email_only?: boolean } | null | undefined} saved the row already saved, if any
 */
export function emailOnlyFor(emailOnly, saved) {
  if (!emailOnly) return false
  return saved ? saved.email_only === true : true
}

/**
 * The row to save when an exclusion row may already exist for the address. A saved
 * row is never blanked or downgraded: its name, company and domain stay unless the new
 * value is non-empty, its created_by stays unless a real user id is given, and
 * email_only stays false once false. An email-only exclusion of an address that already
 * has a row changes nothing but leaves it saved (its name fields are not touched).
 * @param {object | null | undefined} saved the row already saved for (company, campaign, email)
 * @param {{ email: string, first_name?: string, last_name?: string, company_name?: string, company_domain?: string }} fresh
 * @param {{ emailOnly?: boolean, userId?: string | null }} [options]
 */
export function mergeExclusionRow(saved, fresh, { emailOnly = false, userId = null } = {}) {
  const pick = (k) => String(fresh?.[k] ?? '').trim() || String(saved?.[k] ?? '').trim()
  if (!saved) {
    return {
      email: fresh.email,
      first_name: String(fresh.first_name ?? '').trim(),
      last_name: String(fresh.last_name ?? '').trim(),
      company_name: String(fresh.company_name ?? '').trim(),
      company_domain: String(fresh.company_domain ?? '').trim(),
      email_only: emailOnly === true,
      created_by: userId || null,
    }
  }
  const keep = (k) => String(saved?.[k] ?? '')
  if (emailOnly) {
    return {
      email: fresh.email,
      first_name: keep('first_name'),
      last_name: keep('last_name'),
      company_name: keep('company_name'),
      company_domain: keep('company_domain'),
      email_only: emailOnlyFor(true, saved),
      created_by: saved.created_by ?? null,
    }
  }
  return {
    email: fresh.email,
    first_name: pick('first_name'),
    last_name: pick('last_name'),
    company_name: pick('company_name'),
    company_domain: pick('company_domain'),
    email_only: false,
    created_by: userId || saved.created_by || null,
  }
}

/** The row stored for an excluded person: from the lead Instantly has when found, else from the browser. */
export function exclusionRow(email, lead, given = {}) {
  const src = lead || given
  return {
    email,
    first_name: String(firstNameOf(src) || '').trim().slice(0, 200),
    last_name: String(lastNameOf(src) || '').trim().slice(0, 200),
    company_name: String(src?.company_name ?? src?.companyName ?? '').trim().slice(0, 200),
    company_domain: companyDomain(email) || cleanDomain(src?.company_domain ?? src?.companyDomain),
  }
}


/**
 * Exclude / restore / recheck input from the browser, cleaned. Every excluded person
 * needs an address. Restore items may be an address or { email, firstName, lastName }.
 * Recheck: addresses of saved exclusions to look for (and delete) again.
 */
export function normalizeExclusionInput(body, max = 20) {
  const clip = (v, n = 200) => String(v ?? '').trim().slice(0, n)
  const exclude = []
  const seen = new Set()
  for (const x of Array.isArray(body?.exclude) ? body.exclude : []) {
    const email = lower(x?.email)
    if (!EMAIL_RE.test(email) || email.length > 320) throw fail(`"${clip(x?.email, 60)}" is not an email address`)
    if (seen.has(email)) continue
    seen.add(email)
    exclude.push({
      email,
      firstName: clip(x.firstName ?? x.first_name),
      lastName: clip(x.lastName ?? x.last_name),
      companyName: clip(x.companyName ?? x.company_name),
      companyDomain: clip(x.companyDomain ?? x.company_domain),
    })
  }
  const restore = []
  const restoreSeen = new Set()
  for (const r of Array.isArray(body?.restore) ? body.restore : []) {
    const email = lower(typeof r === 'string' ? r : r?.email)
    if (!email || seen.has(email) || restoreSeen.has(email)) continue
    restoreSeen.add(email)
    restore.push({
      email,
      first_name: typeof r === 'string' ? '' : clip(r.firstName ?? r.first_name),
      last_name: typeof r === 'string' ? '' : clip(r.lastName ?? r.last_name),
    })
  }
  const recheck = [...new Set((Array.isArray(body?.recheck) ? body.recheck : []).map(lower).filter((e) => EMAIL_RE.test(e)))].filter(
    (e) => !seen.has(e) && !restoreSeen.has(e)
  )
  if (exclude.length + recheck.length > max) throw fail(`At most ${max} people at a time`)
  if (restore.length > 200) throw fail('At most 200 people let back in at a time')
  return { exclude, restore, recheck }
}

/** Saved exclusions whose first name starts with the typed text (already removed people still show). */
export function matchingExclusions(exclusions, typed) {
  return filterByFirstName(exclusions, typed)
}

/** Name of the list Controls creates as a campaign's holding list. */
export function holdingListName(campaignName) {
  const base = String(campaignName || '').trim().slice(0, 80) || 'Campaign'
  return `${base} — holding (TNV)`
}

/** Instantly background job (GET /background-jobs/{id}) → 'done' | 'failed' | 'running'. */
export function jobState(job) {
  const s = lower(job?.status)
  if (s === 'success') return 'done'
  if (s === 'failed' || s === 'cancelled') return 'failed'
  return 'running'
}

/** Split a list into batches of `size`. */
export function chunk(list, size) {
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}
