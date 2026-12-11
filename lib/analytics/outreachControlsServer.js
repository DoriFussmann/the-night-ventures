// Analytics → Outreach → Controls, server side. Unlike the view, this writes to
// Instantly: a campaign's inboxes (email_list), an inbox's emails per day and
// warm-up, lead deletes (excluded people) and lead moves from a holding list into
// the campaign.
//
// The workspace can be shared with other companies' campaigns, so every action:
//   - only touches a campaign saved in this company's outreach_sources.campaign_ids;
//   - refuses inbox changes that would change another live campaign (locked inboxes),
//     and changes whose starting value is no longer what Instantly has;
//   - only acts on leads Instantly says are in that campaign (lead.campaign) or that
//     holding list (lead.list_id), looked up here; a lead without the field is skipped;
//   - only uses a holding list that Controls itself created for the campaign.
// Moves use POST /leads/move with explicit ids AND the source list (the ids only
// filter inside that source); it is never called with an empty id list, which would
// move everything in the list.

import { OutreachError, instantly, loadSource, mapLimit, qs, readKey } from './outreachServer.js'
import {
  DAILY_LIMIT_MAX,
  DAILY_LIMIT_MIN,
  chunk,
  excludedBy,
  exclusionRow,
  holdingListName,
  isExcluded,
  isLiveCampaign,
  jobState,
  keepFromSource,
  leadName,
  mergeExclusionRow,
  nameKey,
  normalizeExclusionInput,
  normalizeFirstName,
  planInboxChanges,
  sameEmailSet,
  shapeInboxRows,
  shapeLeadRow,
  splitContacted,
  SEARCH_FIELDS,
  filterLeads,
  leadEmails,
  splitHolding,
  usesTags,
} from './outreachControls.js'
import { CAMPAIGN_STATUS } from './outreach.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// /api/audit-snapshot has 300 s; each Instantly call may take up to 20 s. Paging and
// lookups stop starting new calls after BUDGET_MS and say what was left.
const BUDGET_MS = 200000
// Refresh: listing the holding list stops after this, leaving time to move and poll.
const LIST_BUDGET_MS = 100000
const JOB_POLL_MS = 60000
const JOB_POLL_EVERY_MS = 3000
const PAGE_SIZE = 100
const CAMPAIGN_PAGES = 10
const ACCOUNT_PAGES = 10
const SEARCH_PAGES = 3
const HOLDING_PAGES = 50
// POST /leads/move documents no cap on ids. Instantly runs one move job per list at a
// time (409 otherwise), so batches go one after another, each waiting for the last.
const MOVE_BATCH = 500
// POST /accounts/warmup/enable|disable take at most 100 emails.
const WARMUP_BATCH = 100
// Each person costs up to ~10 Instantly calls (find, delete, confirm).
const MAX_EXCLUDE = 20
const NAMES_SHOWN = 50
const EXCLUSIONS_PAGE = 1000
// Refresh: the first read of a saved campaign's leads (who was already contacted) stops
// starting new pages after this and goes on from where it stopped on the next Refresh.
const CONTACTED_BUDGET_MS = 45000
// A campaign's leads are read again in full when its last full read is older than this
// (catches leads added to a campaign outside the gate).
const CONTACTED_REREAD_MS = 7 * 24 * 3600 * 1000
// Time kept back for deletes, moves and polling after the holding list is listed.
const AFTER_LISTING_MS = 90000
const PENDING_MAX_MS = 24 * 3600 * 1000
const PENDING_CHECK_MS = 20000
const CONTACTED_WRITE = 500
// Leads already contacted are deleted from the holding list until this; the rest stay
// there and are skipped again next time (they are never moved).
const CONTACTED_DELETE_MS = 40000

const UNPLACED = "Instantly's answer did not say which campaign or list these leads belong to; nothing was changed"

function lower(value) {
  return String(value ?? '').trim().toLowerCase()
}

function deadline(ms = BUDGET_MS) {
  const end = Date.now() + ms
  const late = () => Date.now() > end
  late.left = () => end - Date.now()
  return late
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function itemsOf(data) {
  return Array.isArray(data?.items) ? data.items : []
}

function nextOf(data) {
  return typeof data?.next_starting_after === 'string' ? data.next_starting_after : ''
}

/** GET a paged list (?limit=&starting_after=). `truncated` when pages or time ran out. */
async function getAll(key, path, params, maxPages, late) {
  const all = []
  let after = ''
  let truncated = false
  for (let page = 0; page < maxPages; page += 1) {
    if (late?.()) {
      truncated = true
      break
    }
    const data = await instantly(key, 'GET', `${path}${qs({ ...params, limit: PAGE_SIZE, starting_after: after })}`)
    all.push(...itemsOf(data))
    after = nextOf(data)
    if (!after) break
    if (page === maxPages - 1) truncated = true
  }
  return { items: all, truncated }
}

/** POST /leads/list, paged. `truncated` when pages or time ran out. */
async function listLeads(key, body, maxPages, late) {
  const all = []
  let after = ''
  let truncated = false
  for (let page = 0; page < maxPages; page += 1) {
    if (late?.()) {
      truncated = true
      break
    }
    const data = await instantly(key, 'POST', '/leads/list', { ...body, limit: PAGE_SIZE, ...(after ? { starting_after: after } : {}) })
    all.push(...itemsOf(data))
    after = nextOf(data)
    if (!after) break
    if (page === maxPages - 1) truncated = true
  }
  return { items: all, truncated }
}

/** The company's source, key and the campaign, which must be one of its saved campaigns. */
async function context(service, companyId, campaignId, { optional = false } = {}) {
  const row = await loadSource(service, companyId)
  const ids = row?.campaign_ids || []
  if (!row?.api_key_enc || !ids.length) throw new OutreachError('Connect Instantly and choose campaigns in Setup first')
  const key = readKey(row)
  const id = lower(campaignId)
  if (!id && optional) return { row, key, campaignId: ids[0], ids }
  if (!UUID_RE.test(id) || !ids.includes(id)) throw new OutreachError("That campaign is not one of this company's campaigns", 403)
  return { row, key, campaignId: id, ids }
}

function holdingMap(row) {
  return row?.holding_lists && typeof row.holding_lists === 'object' && !Array.isArray(row.holding_lists) ? row.holding_lists : {}
}

/** The campaign's holding list { id, name } (stored by setHolding), or null. */
function holdingOf(row, campaignId) {
  const v = holdingMap(row)[campaignId]
  const id = lower(typeof v === 'string' ? v : v?.id)
  if (!UUID_RE.test(id)) return null
  return { id, name: typeof v === 'object' && v ? String(v.name || '') : '' }
}

/** Every saved exclusion of the campaign, paged until exhausted. */
export async function loadExclusions(service, companyId, campaignId) {
  const out = []
  for (let from = 0; ; from += EXCLUSIONS_PAGE) {
    const { data, error } = await service
      .from('outreach_exclusions')
      .select('email, first_name, last_name, company_name, company_domain, email_only, created_by, created_at')
      .eq('company_id', companyId)
      .eq('campaign_id', campaignId)
      .order('email', { ascending: true })
      .range(from, from + EXCLUSIONS_PAGE - 1)
    if (error) throw error
    // Until an empty page: a project row cap below the page size must not cut the list short.
    if (!data || !data.length) break
    out.push(...data)
  }
  return out
}

/**
 * Every exclusion of the company, whichever of its campaigns it was made in (the gate
 * keeps a person out of all of the company's campaigns, old and new). Rows exist only
 * for this company's own campaigns, so no other company's campaign is involved.
 */
export async function loadCompanyExclusions(service, companyId) {
  const out = []
  for (let from = 0; ; from += EXCLUSIONS_PAGE) {
    const { data, error } = await service
      .from('outreach_exclusions')
      .select('email, first_name, last_name, company_name, company_domain, email_only, created_by, created_at')
      .eq('company_id', companyId)
      .order('email', { ascending: true })
      .order('campaign_id', { ascending: true })
      .range(from, from + EXCLUSIONS_PAGE - 1)
    if (error) throw error
    if (!data || !data.length) break
    out.push(...data)
  }
  return out
}

/** Every address already contacted by the company (outreach_contacted), as a Set. */
export async function loadContacted(service, companyId) {
  const out = new Set()
  for (let from = 0; ; from += EXCLUSIONS_PAGE) {
    const { data, error } = await service
      .from('outreach_contacted')
      .select('email')
      .eq('company_id', companyId)
      .order('email', { ascending: true })
      .range(from, from + EXCLUSIONS_PAGE - 1)
    if (error) throw error
    if (!data || !data.length) break
    for (const r of data) out.add(lower(r.email))
  }
  return out
}

/** Save addresses as contacted (existing rows are kept as they are). */
async function recordContacted(service, companyId, emails, campaignId, source) {
  for (const batch of chunk(emails, CONTACTED_WRITE)) {
    if (!batch.length) continue
    const rows = batch.map((email) => ({ company_id: companyId, email, campaign_id: campaignId, source }))
    const { error } = await service.from('outreach_contacted').upsert(rows, { onConflict: 'company_id,email', ignoreDuplicates: true })
    if (error) throw error
  }
}

function syncedMap(row) {
  return row?.contacted_synced && typeof row.contacted_synced === 'object' && !Array.isArray(row.contacted_synced) ? row.contacted_synced : {}
}

/** A campaign whose last full read is recent enough: { done_at } within CONTACTED_REREAD_MS. */
function readRecently(entry, now) {
  const at = Date.parse(entry?.done_at || '')
  return Number.isFinite(at) && now - at < CONTACTED_REREAD_MS
}

/**
 * Reads each saved campaign's leads into outreach_contacted: a full read, then again when
 * that read is older than CONTACTED_REREAD_MS. In between, the gate records what it moves
 * in. Progress (the cursor) is saved after every page, so a read cut short goes on next
 * time; a cursor Instantly refuses restarts that campaign once from the beginning.
 * Only the company's saved campaigns are read. `complete` is false while any is unfinished.
 */
async function syncContacted(service, companyId, ctx, late, now = Date.now()) {
  const synced = { ...syncedMap(ctx.row) }
  let read = 0
  const save = async () => {
    const { error } = await service
      .from('outreach_sources')
      .update({ contacted_synced: synced, updated_at: new Date().toISOString() })
      .eq('company_id', companyId)
    if (error) throw error
  }
  for (const campaignId of ctx.ids) {
    const entry = synced[campaignId]
    if (readRecently(entry, now)) continue
    let after = typeof entry?.after === 'string' ? entry.after : ''
    let restarted = false
    for (;;) {
      if (late()) return { complete: false, read }
      let data
      try {
        data = await instantly(ctx.key, 'POST', '/leads/list', {
          campaign: campaignId,
          limit: PAGE_SIZE,
          ...(after ? { starting_after: after } : {}),
        })
      } catch (err) {
        // Only a cursor Instantly refuses (4xx) restarts the read; a timeout or 5xx keeps the progress.
        if (after && !restarted && /^Instantly (400|404|422):/.test(String(err?.message || ''))) {
          restarted = true
          after = ''
          continue
        }
        throw new OutreachError(
          `Could not read the leads of a saved campaign (${campaignId}) to check who was already contacted: ${err?.message || err}. If it was deleted in Instantly, remove it in Setup.`,
          502
        )
      }
      const items = itemsOf(data)
      const { kept, unverified } = keepFromSource(items, 'campaign', campaignId)
      if (unverified) throw new OutreachError(UNPLACED, 502)
      await recordContacted(service, companyId, leadEmails(kept), campaignId, 'campaign')
      read += kept.length
      after = nextOf(data)
      const once = Boolean(entry?.done_at) || entry?.read_once === true
      synced[campaignId] = after ? { after, ...(once ? { read_once: true } : {}) } : { done_at: new Date(now).toISOString() }
      await save()
      if (!after) break
    }
  }
  return { complete: true, read }
}

/** True when every saved campaign has had at least one full read (a weekly re-read may still be under way). */
function everRead(row, ids) {
  const synced = syncedMap(row)
  return ids.every((id) => Boolean(synced[id]?.done_at) || synced[id]?.read_once === true)
}

function pendingOf(row) {
  return Array.isArray(row?.pending_moves) ? row.pending_moves.filter((m) => m && typeof m.job === 'string' && m.job) : []
}

async function savePending(service, companyId, pending) {
  const { error } = await service
    .from('outreach_sources')
    .update({ pending_moves: pending, updated_at: new Date().toISOString() })
    .eq('company_id', companyId)
  if (error) throw error
}

/**
 * Moves an earlier Refresh left running: each job is asked once. Done → its addresses
 * are recorded as contacted; failed → dropped (its leads are still in the holding list);
 * otherwise kept. Returns the jobs still pending.
 */
async function settlePending(service, companyId, key, pending) {
  const late = deadline(PENDING_CHECK_MS)
  const states = new Map()
  await mapLimit(pending, 5, async (m) => {
    if (late()) return
    try {
      states.set(m.job, jobState(await instantly(key, 'GET', `/background-jobs/${encodeURIComponent(m.job)}`)))
    } catch {
      // Unknown: keep it.
    }
  })
  const left = []
  for (const m of pending) {
    const state = states.get(m.job) || 'running'
    if (state === 'done') await recordContacted(service, companyId, leadEmails((m.emails || []).map((email) => ({ email }))), m.campaign || '', 'moved')
    // Unresolved after a day: dropped (a lead it did move is found by the weekly re-read).
    else if (state !== 'failed' && Date.now() - (Date.parse(m.at || '') || 0) < PENDING_MAX_MS) left.push(m)
  }
  if (left.length !== pending.length) await savePending(service, companyId, left)
  return left
}

/**
 * Every campaign in the workspace with its email_list. A list item without
 * email_list is read on its own (GET /campaigns/{id}). Fails rather than guess:
 * a campaign whose inboxes cannot be read could hide a lock.
 */
async function workspaceCampaigns(key) {
  const { items, truncated } = await getAll(key, '/campaigns', {}, CAMPAIGN_PAGES)
  if (truncated) throw new OutreachError('This workspace has more than 1,000 campaigns; Controls cannot check which inboxes they use')
  const missing = items.filter((c) => c && UUID_RE.test(String(c.id || '')) && !Array.isArray(c.email_list))
  if (missing.length) {
    const byId = new Map()
    let failed = 0
    await mapLimit(missing, 5, async (c) => {
      try {
        byId.set(lower(c.id), await instantly(key, 'GET', `/campaigns/${encodeURIComponent(c.id)}`))
      } catch {
        failed += 1
      }
    })
    if (failed) throw new OutreachError(`Could not read the inboxes of ${failed} campaign${failed === 1 ? '' : 's'} in the workspace; try again`, 502)
    return items.map((c) => byId.get(lower(c?.id)) || c)
  }
  return items
}

function campaignSummary(c) {
  return { id: lower(c?.id), name: String(c?.name || ''), status: CAMPAIGN_STATUS[Number(c?.status)] ?? `Status ${c?.status}` }
}

/** Other live campaigns that pick inboxes by tag: which inboxes they use cannot be told. */
function otherTagCampaigns(campaigns, campaignId) {
  return campaigns.filter((c) => lower(c?.id) !== campaignId && isLiveCampaign(c) && usesTags(c)).map((c) => String(c.name || c.id))
}

/** Where leads are looked for: the campaign, and its holding list when it has one. */
function placesOf(ctx) {
  const holding = holdingOf(ctx.row, ctx.campaignId)
  return [
    { where: 'campaign', field: 'campaign', id: ctx.campaignId },
    ...(holding ? [{ where: 'holding', field: 'list_id', id: holding.id }] : []),
  ]
}

/** Search one place; only leads Instantly places there are kept. */
async function searchIn(key, place, term, late) {
  const { items, truncated } = await listLeads(key, { [place.field]: place.id, search: term }, SEARCH_PAGES, late)
  const { kept, unverified } = keepFromSource(items, place.field, place.id)
  if (unverified) throw new OutreachError(UNPLACED, 502)
  return { items: kept, truncated }
}

/**
 * Leads of one excluded person in the campaign and holding list: searched by address
 * and by last name, kept when they match the exclusion (same address, or same full
 * name at the same company). An email-only exclusion (person.email_only) is searched
 * and matched by its address alone. `exact` is the lead with the very address, if any.
 */
async function findPerson(key, places, person, late, terms = null) {
  const byName = person.email_only !== true && nameKey(person.last_name).length >= 2
  const words = terms || [person.email, ...(byName ? [person.last_name] : [])]
  const byId = new Map()
  let truncated = false
  for (const place of places) {
    for (const term of words) {
      const res = await searchIn(key, place, term, late)
      truncated = truncated || res.truncated
      for (const lead of res.items) {
        const id = lower(lead?.id)
        if (UUID_RE.test(id) && !byId.has(id)) byId.set(id, { lead, where: place.where })
      }
    }
  }
  const all = [...byId.values()]
  return {
    matches: all.filter((x) => isExcluded(x.lead, [person])),
    exact: all.find((x) => lower(x.lead?.email) === person.email)?.lead || null,
    truncated,
  }
}

// --- read ---------------------------------------------------------------------

/** What the Controls dialog shows for one campaign (the first saved one when none is given). */
export async function controlsFor(service, companyId, campaignId) {
  const ctx = await context(service, companyId, campaignId, { optional: true })
  const [campaigns, accounts, exclusions] = await Promise.all([
    workspaceCampaigns(ctx.key),
    getAll(ctx.key, '/accounts', {}, ACCOUNT_PAGES),
    loadExclusions(service, companyId, ctx.campaignId),
  ])
  const byId = new Map(campaigns.map((c) => [lower(c?.id), c]))
  const mine = byId.get(ctx.campaignId)
  if (!mine) throw new OutreachError('That campaign is no longer in the Instantly workspace', 404)
  const holding = holdingOf(ctx.row, ctx.campaignId)
  const limit = Number(mine.daily_limit)
  return {
    campaigns: ctx.ids.map((id) => (byId.get(id) ? campaignSummary(byId.get(id)) : { id, name: '', status: 'Not found' })),
    campaignId: ctx.campaignId,
    campaign: {
      ...campaignSummary(mine),
      dailyLimit: mine.daily_limit != null && Number.isFinite(limit) ? limit : null,
      usesTags: usesTags(mine),
    },
    otherTagCampaigns: otherTagCampaigns(campaigns, ctx.campaignId),
    inboxes: shapeInboxRows(accounts.items, campaigns, ctx.campaignId).map(({ rawEmail, ...r }) => r),
    inboxesTruncated: accounts.truncated,
    limits: { min: DAILY_LIMIT_MIN, max: DAILY_LIMIT_MAX },
    holding: holding ? { id: holding.id, name: holding.name || holdingListName(mine.name) } : null,
    holdingName: holdingListName(mine.name),
    exclusions: exclusions.length,
  }
}

// --- inboxes --------------------------------------------------------------------

/**
 * Apply the fields the user changed ({ email, field, from, to }). The current state is
 * read again here and a change whose `from` no longer matches is refused. Only the
 * differences are sent, in order: the campaign's inboxes (read back to check), each
 * inbox's emails per day, warm-up on, warm-up off. The first failed step stops the
 * rest; every step is reported.
 */
export async function saveInboxes(service, companyId, body) {
  const ctx = await context(service, companyId, body.campaignId)
  const [campaigns, accounts] = await Promise.all([workspaceCampaigns(ctx.key), getAll(ctx.key, '/accounts', {}, ACCOUNT_PAGES)])
  const mine = campaigns.find((c) => lower(c?.id) === ctx.campaignId)
  if (!mine) throw new OutreachError('That campaign is no longer in the Instantly workspace', 404)
  if (usesTags(mine)) throw new OutreachError('This campaign picks its inboxes by tag in Instantly; change them there')
  const tagged = otherTagCampaigns(campaigns, ctx.campaignId)
  if (tagged.length) {
    throw new OutreachError(`Other campaigns pick inboxes by tag (${tagged.join(', ')}), so it can't be told which inboxes they use. Change inboxes in Instantly.`)
  }
  const rows = shapeInboxRows(accounts.items, campaigns, ctx.campaignId)
  const plan = planInboxChanges(rows, body.changes, mine.email_list)

  const todo = []
  if (plan.listChanged) {
    const parts = [plan.added.length ? `add ${plan.added.join(', ')}` : '', plan.removed.length ? `remove ${plan.removed.join(', ')}` : ''].filter(Boolean)
    const path = `/campaigns/${encodeURIComponent(ctx.campaignId)}`
    todo.push({
      label: `Campaign inboxes: ${parts.join('; ')}`,
      run: async () => {
        await instantly(ctx.key, 'PATCH', path, { email_list: plan.emailList })
        // email_list replace-vs-merge is not documented: read it back.
        const after = await instantly(ctx.key, 'GET', path)
        if (!sameEmailSet(after?.email_list, plan.emailList)) {
          const now = (Array.isArray(after?.email_list) ? after.email_list : []).join(', ') || 'none'
          throw new OutreachError(`Instantly accepted the change but the campaign now sends from: ${now}`, 502)
        }
        return { detail: 'Checked in Instantly' }
      },
    })
  }
  for (const c of plan.limitChanges) {
    todo.push({
      label: `${c.email}: ${c.from == null ? '' : `${c.from} → `}${c.to} emails per day`,
      run: () => instantly(ctx.key, 'PATCH', `/accounts/${encodeURIComponent(c.email)}`, { daily_limit: c.to }),
    })
  }
  for (const [on, list] of [
    [true, plan.warmupOn],
    [false, plan.warmupOff],
  ]) {
    for (const batch of chunk(list, WARMUP_BATCH)) {
      todo.push({
        label: `Warm-up ${on ? 'on' : 'off'}: ${batch.join(', ')}`,
        run: async () => {
          const res = await instantly(ctx.key, 'POST', `/accounts/warmup/${on ? 'enable' : 'disable'}`, { emails: batch })
          return { detail: `Started in Instantly${res?.id ? ` (job ${res.id})` : ''}; it can take a minute to show` }
        },
      })
    }
  }
  if (!todo.length) return { ok: true, nothing: true, steps: [] }

  const steps = []
  let failed = false
  for (const step of todo) {
    if (failed) {
      steps.push({ label: step.label, outcome: 'skipped', detail: 'Not tried: an earlier step failed' })
      continue
    }
    try {
      const res = await step.run()
      steps.push({ label: step.label, outcome: 'done', detail: res?.detail || '' })
    } catch (err) {
      failed = true
      steps.push({ label: step.label, outcome: 'failed', detail: err?.message || String(err) })
    }
  }
  return { ok: !failed, nothing: false, steps }
}

// --- holding list -----------------------------------------------------------------

/**
 * Create the campaign's holding list in Instantly ("<campaign> — holding (TNV)") and
 * save it. Only lists made here are ever used: no existing list can be picked.
 */
export async function setHolding(service, companyId, body) {
  const ctx = await context(service, companyId, body.campaignId)
  const existing = holdingOf(ctx.row, ctx.campaignId)
  if (existing) throw new OutreachError(`This campaign already has a holding list${existing.name ? ` (${existing.name})` : ''}`)
  const campaign = await instantly(ctx.key, 'GET', `/campaigns/${encodeURIComponent(ctx.campaignId)}`)
  const name = holdingListName(campaign?.name)
  const list = await instantly(ctx.key, 'POST', '/lead-lists', { name })
  const id = lower(list?.id)
  if (!UUID_RE.test(id)) throw new OutreachError(`Instantly did not return the new list's ID; check Instantly for a list named "${name}" and delete it`, 502)
  const lost = (why) => new OutreachError(`The list "${name}" was created in Instantly but not saved here: ${why}. Delete it in Instantly, then try again.`, 409)

  // Re-read before writing and write only if nobody saved in between (updated_at
  // unchanged); one retry on a race.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const fresh = await loadSource(service, companyId)
    if (!fresh) throw lost('the Instantly source was removed')
    if (holdingOf(fresh, ctx.campaignId)) throw lost('another holding list was saved for this campaign meanwhile')
    const { data: others, error: othersError } = await service.from('outreach_sources').select('company_id, holding_lists').neq('company_id', companyId)
    if (othersError) throw lost(othersError.message)
    const usedElsewhere = (others || []).some((o) => Object.values(holdingMap(o)).some((v) => lower(typeof v === 'string' ? v : v?.id) === id))
    if (usedElsewhere) throw lost("another company's campaign already uses that list")
    const next = { ...holdingMap(fresh), [ctx.campaignId]: { id, name } }
    const { data, error } = await service
      .from('outreach_sources')
      .update({ holding_lists: next, updated_at: new Date().toISOString() })
      .eq('company_id', companyId)
      .eq('updated_at', fresh.updated_at)
      .select('company_id')
    if (error) throw lost(error.message)
    if ((data || []).length) return { holding: { id, name } }
  }
  throw lost('the settings kept changing while saving')
}

// --- leads and exclusions ------------------------------------------------------------

/**
 * People in the campaign and its holding list whose first name starts with the typed
 * text, plus saved exclusions that match (people already removed still show, ticked).
 * A row that is excluded but still in Instantly carries `excludedBy`, so Apply can look again.
 */
export async function searchLeads(service, companyId, body) {
  const ctx = await context(service, companyId, body.campaignId)
  const by = SEARCH_FIELDS.includes(body.by) ? body.by : 'first'
  // body.firstName: the field's name before search by other fields was added.
  const typed = normalizeFirstName(body.q ?? body.firstName)
  const places = placesOf(ctx)
  const late = deadline()
  const [found, exclusions] = await Promise.all([
    Promise.all(places.map((p) => searchIn(ctx.key, p, typed, late).then((r) => ({ ...r, where: p.where })))),
    loadExclusions(service, companyId, ctx.campaignId),
  ])
  const seen = new Set()
  const results = []
  for (const f of found) {
    for (const lead of filterLeads(f.items, by, typed)) {
      const id = String(lead?.id || '')
      if (!id || seen.has(id)) continue
      seen.add(id)
      results.push(shapeLeadRow(lead, f.where, exclusions))
    }
  }
  const emails = new Set(results.map((r) => r.email))
  for (const x of filterLeads(exclusions, by, typed)) {
    if (emails.has(x.email)) continue
    results.push({
      id: '',
      email: x.email,
      firstName: x.first_name,
      lastName: x.last_name,
      companyName: x.company_name,
      where: 'saved',
      status: '',
      excluded: true,
      excludedBy: x.email,
      emailOnly: x.email_only === true,
    })
  }
  return { results, truncated: found.some((f) => f.truncated), hasHolding: places.length > 1 }
}

/**
 * Exclude people for good, let others back in, and look again for excluded people
 * still in Instantly (recheck). With options.emailOnly (the replies triage), each is
 * excluded as that address only: saved with email_only (unless a person row is already
 * saved for it, which is never downgraded) and only leads with that very address are
 * deleted. A manual exclusion saves email_only false (upgrading an email-only row).
 * options.budgetMs bounds the Instantly lookups (default BUDGET_MS); people not reached
 * in time are saved and reported as notChecked. For each excluded person:
 *   1. find them by address in the campaign and holding list (to store their real name
 *      and company; the browser's values only when not found);
 *   2. save the exclusion (the permanent record; the gate holds even if Instantly fails);
 *   3. find every lead of theirs (address, or same name at the same company) there;
 *   4. DELETE /leads/{id} each;
 *   5. look again and report what is really gone.
 * Letting back in only deletes the saved exclusion.
 */
export async function applyExclusions(service, companyId, body, userId, options = {}) {
  const emailOnly = options.emailOnly === true
  const ctx = await context(service, companyId, body.campaignId)
  const input = normalizeExclusionInput(body, MAX_EXCLUDE)
  if (!input.exclude.length && !input.restore.length && !input.recheck.length) throw new OutreachError('Nothing to change')
  const saved = await loadExclusions(service, companyId, ctx.campaignId)
  const savedByEmail = new Map(saved.map((x) => [lower(x.email), x]))
  const places = placesOf(ctx)
  const late = deadline(Number.isFinite(options.budgetMs) ? Math.max(0, options.budgetMs) : BUDGET_MS)

  const report = {
    excluded: 0,
    restored: 0,
    notRestored: [],
    rechecked: 0,
    ignored: 0,
    found: 0,
    deleted: 0,
    deleteFailed: 0,
    stillPresent: 0,
    unconfirmed: 0,
    lookupFailed: 0,
    notChecked: 0,
    truncated: false,
    errors: [],
  }
  const noteError = (err) => {
    const msg = err?.message || String(err)
    if (!report.errors.includes(msg) && report.errors.length < 3) report.errors.push(msg)
  }

  // 1. New people: their own lead, by address.
  const people = []
  await mapLimit(input.exclude, 3, async (x) => {
    let lead = null
    let state = 'late'
    if (!late()) {
      try {
        lead = (await findPerson(ctx.key, places, { email: x.email, last_name: '' }, late, [x.email])).exact
        state = 'ok'
      } catch (err) {
        noteError(err)
        state = 'failed'
      }
    }
    // Never blanks or downgrades a row already saved for the address.
    people.push({ person: mergeExclusionRow(savedByEmail.get(x.email), exclusionRow(x.email, lead, x), { emailOnly, userId }), state })
  })

  // 2. Save them first.
  if (people.length) {
    const rows = people.map(({ person }) => ({ ...person, company_id: companyId, campaign_id: ctx.campaignId }))
    const { error } = await service.from('outreach_exclusions').upsert(rows, { onConflict: 'company_id,campaign_id,email' })
    if (error) throw error
    report.excluded = rows.length
  }

  // Restore: delete the saved rows; say why any could not be.
  if (input.restore.length) {
    const { data, error } = await service
      .from('outreach_exclusions')
      .delete()
      .eq('company_id', companyId)
      .eq('campaign_id', ctx.campaignId)
      .in(
        'email',
        input.restore.map((r) => r.email)
      )
      .select('email')
    if (error) throw error
    const gone = new Set((data || []).map((r) => lower(r.email)))
    report.restored = gone.size
    for (const r of input.restore) {
      if (gone.has(r.email)) continue
      const via = excludedBy({ ...r }, saved.filter((x) => lower(x.email) !== r.email && !gone.has(lower(x.email))))
      report.notRestored.push({ email: r.email, via: via ? lower(via.email) : '' })
    }
  }

  // Recheck: only saved exclusions.
  for (const email of input.recheck) {
    const row = savedByEmail.get(email)
    if (!row) {
      report.ignored += 1
      continue
    }
    people.push({ person: { ...exclusionRow(email, row), email_only: row.email_only === true }, state: 'ok' })
    report.rechecked += 1
  }

  // 3–5. Find, delete, confirm.
  await mapLimit(people, 3, async ({ person, state }) => {
    if (state === 'failed') {
      report.lookupFailed += 1
      return
    }
    if (state === 'late' || late()) {
      report.notChecked += 1
      return
    }
    let matches
    try {
      const res = await findPerson(ctx.key, places, emailOnly ? { ...person, email_only: true } : person, late)
      matches = res.matches
      report.truncated = report.truncated || res.truncated
    } catch (err) {
      noteError(err)
      report.lookupFailed += 1
      return
    }
    report.found += matches.length
    const deletedIds = new Set()
    for (const m of matches) {
      try {
        await instantly(ctx.key, 'DELETE', `/leads/${encodeURIComponent(lower(m.lead.id))}`)
        deletedIds.add(lower(m.lead.id))
        report.deleted += 1
      } catch (err) {
        noteError(err)
        report.deleteFailed += 1
      }
    }
    if (!deletedIds.size) return
    try {
      const again = await findPerson(ctx.key, places, emailOnly ? { ...person, email_only: true } : person, late)
      const still = again.matches.filter((m) => deletedIds.has(lower(m.lead.id))).length
      report.stillPresent += still
      // A check that was cut short (time or page cap) confirms nothing.
      if (again.truncated) report.unconfirmed += deletedIds.size - still
    } catch (err) {
      noteError(err)
      report.unconfirmed += deletedIds.size
    }
  })
  report.confirmedGone = Math.max(0, report.deleted - report.stillPresent - report.unconfirmed)
  return report
}

/** Poll background jobs until each is finished or failed, or time runs out. */
async function waitForJobs(key, jobs, ms) {
  const end = Date.now() + ms
  const open = () => jobs.filter((j) => j.state === 'running')
  while (open().length && Date.now() < end) {
    await sleep(Math.min(JOB_POLL_EVERY_MS, Math.max(0, end - Date.now())))
    for (const j of open()) {
      if (Date.now() >= end) break
      try {
        const job = await instantly(key, 'GET', `/background-jobs/${encodeURIComponent(j.id)}`)
        j.state = jobState(job)
        if (Array.isArray(job?.data?.skipped_duplicate_emails)) j.skipped = job.data.skipped_duplicate_emails.length
      } catch {
        // Keep polling; the job may still finish.
      }
    }
  }
}

/**
 * The gate: the holding list's leads, minus excluded people (any exclusion of the
 * company, from any of its campaigns) and minus addresses already contacted in any of
 * its saved campaigns (outreach_contacted), are moved into the campaign. Excluded people found in the holding list are deleted from it. Safe to
 * run twice: moved leads leave the list, and Instantly skips leads already in the campaign.
 * "moved" counts only jobs Instantly reports finished; the rest are "still running".
 */
export async function refreshLeads(service, companyId, body) {
  const ctx = await context(service, companyId, body.campaignId)
  const holding = holdingOf(ctx.row, ctx.campaignId)
  if (!holding) throw new OutreachError('Create a holding list first')
  const late = deadline()
  // Moves an earlier Refresh left running: settled first; their leads are left alone
  // (neither deleted nor moved) while they are still pending.
  const pending = await settlePending(service, companyId, ctx.key, pendingOf(ctx.row))
  const pendingIds = new Set(pending.flatMap((m) => (Array.isArray(m.ids) ? m.ids : []).map(lower)))
  // Who was already in one of the company's campaigns. Until that read is complete,
  // nothing is moved (a lead could otherwise go to someone already emailed).
  const sync = await syncContacted(service, companyId, ctx, deadline(CONTACTED_BUDGET_MS))
  // A weekly re-read cut short does not stop the gate (outreach_contacted only grows);
  // only a campaign that has never been read in full does.
  const { data: fresh, error: freshError } = await service.from('outreach_sources').select('contacted_synced').eq('company_id', companyId).maybeSingle()
  if (freshError) throw freshError
  if (!sync.complete && !everRead(fresh, ctx.ids)) {
    return {
      syncing: true,
      syncRead: sync.read,
      found: 0, moved: 0, running: 0, notMoved: 0, skippedDuplicates: 0,
      heldBack: [], heldBackCount: 0, heldBackDeleted: 0, heldBackDeleteFailed: 0,
      contactedCount: 0, contactedDeleted: 0, pendingCount: pendingIds.size,
      remaining: false, jobIds: [], error: '',
    }
  }
  const listing = deadline(Math.max(10000, Math.min(LIST_BUDGET_MS, late.left() - AFTER_LISTING_MS)))
  const [listed, exclusions, contacted] = await Promise.all([
    listLeads(ctx.key, { list_id: holding.id }, HOLDING_PAGES, listing),
    loadCompanyExclusions(service, companyId),
    loadContacted(service, companyId),
  ])
  const { kept, unverified } = keepFromSource(listed.items, 'list_id', holding.id)
  if (unverified) throw new OutreachError(UNPLACED, 502)
  const all = kept.filter((l) => UUID_RE.test(String(l?.id || '')))
  // Leads of a move still running are not touched.
  const leads = all.filter((l) => !pendingIds.has(lower(l.id)))
  const split = splitHolding(leads, exclusions)
  const heldBack = split.heldBack
  const { fresh: allowed, already } = splitContacted(split.allowed, contacted)

  const result = {
    found: all.length,
    pendingCount: all.length - leads.length,
    moved: 0,
    running: 0,
    notMoved: 0,
    skippedDuplicates: 0,
    heldBack: heldBack.slice(0, NAMES_SHOWN).map(leadName),
    heldBackCount: heldBack.length,
    heldBackDeleted: 0,
    heldBackDeleteFailed: 0,
    contactedCount: already.length,
    contactedDeleted: 0,
    remaining: listed.truncated,
    jobIds: [],
    error: '',
  }

  // Excluded people should not sit in the holding list: delete them there.
  await mapLimit(heldBack, 3, async (lead) => {
    if (late()) {
      result.heldBackDeleteFailed += 1
      return
    }
    try {
      await instantly(ctx.key, 'DELETE', `/leads/${encodeURIComponent(lower(lead.id))}`)
      result.heldBackDeleted += 1
    } catch {
      result.heldBackDeleteFailed += 1
    }
  })

  // An excluded person still sitting in the list: move nothing, so no move can carry them along.
  if (result.heldBackDeleteFailed) {
    result.notMoved = allowed.length
    result.error = 'Some excluded people could not be removed from the holding list, so no leads were moved. Try again.'
    return result
  }

  // Already contacted: never moved. Deleted from the holding list while time allows;
  // any left there are skipped again next time.
  const deleting = deadline(CONTACTED_DELETE_MS)
  await mapLimit(already, 5, async (lead) => {
    if (deleting() || late()) return
    try {
      await instantly(ctx.key, 'DELETE', `/leads/${encodeURIComponent(lower(lead.id))}`)
      result.contactedDeleted += 1
    } catch {
      // Stays in the holding list; skipped again next time.
    }
  })

  const emailById = new Map(allowed.map((l) => [lower(l.id), lower(l.email)]))
  const jobs = []
  for (const batch of chunk([...new Set(allowed.map((l) => lower(l.id)))], MOVE_BATCH)) {
    if (!batch.length) continue
    if (result.error || late()) {
      result.notMoved += batch.length
      if (!result.error) result.remaining = true
      continue
    }
    try {
      const job = await instantly(ctx.key, 'POST', '/leads/move', {
        list_id: holding.id,
        ids: batch,
        to_campaign_id: ctx.campaignId,
        copy_leads: false,
        limit: batch.length,
      })
      const id = String(job?.id || '')
      if (id) result.jobIds.push(id)
      const entry = { id, size: batch.length, ids: batch, state: id ? jobState(job) : 'running', skipped: 0 }
      jobs.push(entry)
      // The list takes no new move until this one ends: wait for it (within the budget).
      if (id) await waitForJobs(ctx.key, [entry], Math.max(0, Math.min(JOB_POLL_MS, late.left())))
      if (entry.state !== 'done') {
        // Still running (or failed): starting another move now would be refused.
        if (entry.state === 'running') result.remaining = true
        result.error = result.error || (entry.state === 'failed' ? 'Instantly reported a move as failed' : '')
        if (entry.state === 'running') break
      }
    } catch (err) {
      result.notMoved += batch.length
      result.error = err?.message || String(err)
    }
  }
  await waitForJobs(
    ctx.key,
    jobs.filter((j) => j.id),
    Math.max(0, Math.min(JOB_POLL_MS, late.left()))
  )
  for (const j of jobs) {
    if (j.state === 'done') result.moved += j.size
    else if (j.state === 'failed') result.notMoved += j.size
    else result.running += j.size
    result.skippedDuplicates += j.skipped || 0
  }
  if (jobs.some((j) => j.state === 'failed') && !result.error) result.error = 'Instantly reported a move as failed'
  // Moved: contacted from now on, in every campaign. Moves still running are kept as
  // pending and recorded by the next Refresh once Instantly reports them done.
  const emailsFor = (j) => j.ids.map((id) => emailById.get(id)).filter(Boolean)
  try {
    const done = jobs.filter((j) => j.state === 'done').flatMap(emailsFor)
    await recordContacted(service, companyId, [...new Set(done)], ctx.campaignId, 'moved')
    const stillRunning = jobs.filter((j) => j.id && j.state === 'running')
    if (stillRunning.length) {
      await savePending(service, companyId, [
        ...pending,
        ...stillRunning.map((j) => ({ job: j.id, campaign: ctx.campaignId, ids: j.ids, emails: emailsFor(j), at: new Date().toISOString() })),
      ])
    }
  } catch (err) {
    result.error = result.error || `Moved, but could not record them as contacted: ${err?.message || err}`
  }
  return result
}
