// Analytics → Outreach → Controls, server side. Unlike the view, this writes to
// Instantly: a campaign's inboxes (email_list), an inbox's emails per day and
// warm-up, and lead moves between a campaign and its holding list.
//
// The workspace can be shared with other companies' campaigns, so every action:
//   - only touches a campaign saved in this company's outreach_sources.campaign_ids;
//   - refuses inbox changes that would change another live campaign (locked inboxes);
//   - looks leads up server-side inside the campaign or holding list before moving them.
// Moves use POST /leads/move with explicit ids AND the source campaign/list (the ids
// only filter inside that source); it is never called with an empty id list, which
// would move everything in the source.

import {
  OutreachError,
  instantly,
  loadSource,
  mapLimit,
  qs,
  readKey,
} from './outreachServer.js'
import {
  DAILY_LIMIT_MAX,
  DAILY_LIMIT_MIN,
  chunk,
  filterByFirstName,
  isLiveCampaign,
  leadName,
  matchingExclusions,
  normalizeExclusionInput,
  normalizeFirstName,
  planInboxChanges,
  shapeInboxRows,
  shapeLeadRow,
  splitHolding,
  usesTags,
} from './outreachControls.js'
import { CAMPAIGN_STATUS } from './outreach.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// /api/audit-snapshot has 300 s; each Instantly call may take up to 20 s. Paging and
// lookups stop starting new calls after this long and say what was left.
const BUDGET_MS = 200000
const PAGE_SIZE = 100
const CAMPAIGN_PAGES = 10
const ACCOUNT_PAGES = 10
const LIST_PAGES = 5
const SEARCH_PAGES = 3
const HOLDING_PAGES = 5
// POST /leads/move documents no cap on ids; 100 per call keeps each request small.
const MOVE_BATCH = 100
// POST /accounts/warmup/enable|disable take at most 100 emails.
const WARMUP_BATCH = 100
const MAX_EXCLUDE = 50
const NAMES_SHOWN = 50

function lower(value) {
  return String(value ?? '').trim().toLowerCase()
}

function deadline() {
  const end = Date.now() + BUDGET_MS
  return () => Date.now() > end
}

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

function holdingOf(row, campaignId) {
  const map = row?.holding_lists && typeof row.holding_lists === 'object' ? row.holding_lists : {}
  const id = lower(map[campaignId])
  return UUID_RE.test(id) ? id : ''
}

async function loadExclusions(service, companyId, campaignId) {
  const { data, error } = await service
    .from('outreach_exclusions')
    .select('email, first_name, last_name, company_name, company_domain, created_at')
    .eq('company_id', companyId)
    .eq('campaign_id', campaignId)
    .limit(10000)
  if (error) throw error
  return data || []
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

// --- read ---------------------------------------------------------------------

/** What the Controls dialog shows for one campaign (the first saved one when none is given). */
export async function controlsFor(service, companyId, campaignId) {
  const ctx = await context(service, companyId, campaignId, { optional: true })
  const [campaigns, accounts, lists, exclusions] = await Promise.all([
    workspaceCampaigns(ctx.key),
    getAll(ctx.key, '/accounts', {}, ACCOUNT_PAGES),
    getAll(ctx.key, '/lead-lists', {}, LIST_PAGES).then(
      (r) => ({ ok: true, ...r }),
      (err) => ({ ok: false, error: err?.message || String(err) })
    ),
    loadExclusions(service, companyId, ctx.campaignId),
  ])
  const byId = new Map(campaigns.map((c) => [lower(c?.id), c]))
  const mine = byId.get(ctx.campaignId)
  if (!mine) throw new OutreachError('That campaign is no longer in the Instantly workspace', 404)
  const holdingId = holdingOf(ctx.row, ctx.campaignId)
  const leadLists = lists.ok
    ? lists.items.filter((l) => UUID_RE.test(String(l?.id || ''))).map((l) => ({ id: lower(l.id), name: String(l.name || '') }))
    : []
  leadLists.sort((a, b) => a.name.localeCompare(b.name))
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
    inboxes: shapeInboxRows(accounts.items, campaigns, ctx.campaignId),
    inboxesTruncated: accounts.truncated,
    limits: { min: DAILY_LIMIT_MIN, max: DAILY_LIMIT_MAX },
    holding: holdingId ? { id: holdingId, name: leadLists.find((l) => l.id === holdingId)?.name || '' } : null,
    leadLists,
    leadListsError: lists.ok ? null : lists.error,
    leadListsTruncated: lists.ok ? lists.truncated : false,
    exclusions: exclusions.length,
  }
}

// --- inboxes --------------------------------------------------------------------

/**
 * Apply the requested inbox state. The current state is read again here; only the
 * differences are sent, in order: the campaign's inboxes, each inbox's emails per day,
 * warm-up on, warm-up off. The first failed step stops the rest; every step is reported.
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
  const plan = planInboxChanges(rows, body.inboxes, mine.email_list)

  const todo = []
  if (plan.listChanged) {
    const parts = [plan.added.length ? `add ${plan.added.join(', ')}` : '', plan.removed.length ? `remove ${plan.removed.join(', ')}` : ''].filter(Boolean)
    todo.push({
      label: `Campaign inboxes: ${parts.join('; ')}`,
      run: () => instantly(ctx.key, 'PATCH', `/campaigns/${encodeURIComponent(ctx.campaignId)}`, { email_list: plan.emailList }),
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
        run: () => instantly(ctx.key, 'POST', `/accounts/warmup/${on ? 'enable' : 'disable'}`, { emails: batch }),
        job: true,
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
      steps.push({
        label: step.label,
        outcome: 'done',
        detail: step.job ? `Started in Instantly${res?.id ? ` (job ${res.id})` : ''}; it can take a minute to show` : '',
      })
    } catch (err) {
      failed = true
      steps.push({ label: step.label, outcome: 'failed', detail: err?.message || String(err) })
    }
  }
  return { ok: !failed, nothing: false, steps }
}

// --- holding list -----------------------------------------------------------------

/** Pick (listId) or create (createName) the campaign's holding list in Instantly, and save it. */
export async function setHolding(service, companyId, body) {
  const ctx = await context(service, companyId, body.campaignId)
  const createName = String(body.createName ?? '').trim()
  let list
  if (createName) {
    if (createName.length > 100) throw new OutreachError('List name is too long')
    list = await instantly(ctx.key, 'POST', '/lead-lists', { name: createName })
  } else {
    const listId = lower(body.listId)
    if (!UUID_RE.test(listId)) throw new OutreachError('Choose a lead list')
    list = await instantly(ctx.key, 'GET', `/lead-lists/${encodeURIComponent(listId)}`)
  }
  const id = lower(list?.id)
  if (!UUID_RE.test(id)) throw new OutreachError('Instantly did not return the lead list', 502)
  const current = ctx.row.holding_lists && typeof ctx.row.holding_lists === 'object' ? ctx.row.holding_lists : {}
  const other = Object.entries(current).find(([cid, lid]) => cid !== ctx.campaignId && lower(lid) === id)
  if (other) throw new OutreachError('That list is already the holding list of another campaign; each campaign needs its own')
  const { error } = await service
    .from('outreach_sources')
    .update({ holding_lists: { ...current, [ctx.campaignId]: id }, updated_at: new Date().toISOString() })
    .eq('company_id', companyId)
  if (error) throw error
  return { holding: { id, name: String(list?.name || createName) } }
}

// --- leads and exclusions ------------------------------------------------------------

/**
 * People in the campaign and its holding list whose first name starts with the typed
 * text, plus saved exclusions that match (people already removed still show, ticked).
 */
export async function searchLeads(service, companyId, body) {
  const ctx = await context(service, companyId, body.campaignId)
  const typed = normalizeFirstName(body.firstName)
  const holdingId = holdingOf(ctx.row, ctx.campaignId)
  const late = deadline()
  const [inCampaign, inHolding, exclusions] = await Promise.all([
    listLeads(ctx.key, { campaign: ctx.campaignId, search: typed }, SEARCH_PAGES, late),
    holdingId ? listLeads(ctx.key, { list_id: holdingId, search: typed }, SEARCH_PAGES, late) : Promise.resolve({ items: [], truncated: false }),
    loadExclusions(service, companyId, ctx.campaignId),
  ])
  // Only leads that say they belong where they were asked for (when Instantly says).
  const campaignLeads = inCampaign.items.filter((l) => l?.campaign == null || lower(l.campaign) === ctx.campaignId)
  const holdingLeads = inHolding.items.filter((l) => l?.list_id == null || lower(l.list_id) === holdingId)
  const seen = new Set()
  const results = []
  for (const [where, list] of [
    ['campaign', campaignLeads],
    ['holding', holdingLeads],
  ]) {
    for (const lead of filterByFirstName(list, typed)) {
      const id = String(lead?.id || '')
      if (!id || seen.has(id)) continue
      seen.add(id)
      results.push(shapeLeadRow(lead, where, exclusions))
    }
  }
  const emails = new Set(results.map((r) => r.email))
  for (const x of matchingExclusions(exclusions, typed)) {
    if (emails.has(x.email)) continue
    results.push({
      id: '',
      email: x.email,
      firstName: x.first_name,
      lastName: x.last_name,
      companyName: x.company_name,
      where: 'removed',
      status: '',
      excluded: true,
    })
  }
  return { results, truncated: inCampaign.truncated || inHolding.truncated, hasHolding: Boolean(holdingId) }
}

/**
 * Exclude people for good (and restore others). Exclusions are saved first, so the gate
 * keeps them out even if Instantly then fails. Each excluded address is looked up again
 * inside the campaign and moved from it to the holding list, where the gate leaves it.
 * Restore only deletes the exclusion: a restored person in the holding list goes into
 * the campaign on the next refresh.
 */
export async function applyExclusions(service, companyId, body, userId) {
  const ctx = await context(service, companyId, body.campaignId)
  const { exclude, restore } = normalizeExclusionInput(body, MAX_EXCLUDE)
  if (!exclude.length && !restore.length) throw new OutreachError('Nothing to change')

  if (exclude.length) {
    const rows = exclude.map((x) => ({ ...x, company_id: companyId, campaign_id: ctx.campaignId, created_by: userId || null }))
    const { error } = await service.from('outreach_exclusions').upsert(rows, { onConflict: 'company_id,campaign_id,email' })
    if (error) throw error
  }
  let restored = 0
  if (restore.length) {
    const { data, error } = await service
      .from('outreach_exclusions')
      .delete()
      .eq('company_id', companyId)
      .eq('campaign_id', ctx.campaignId)
      .in('email', restore)
      .select('email')
    if (error) throw error
    restored = (data || []).length
  }

  const removal = { inCampaign: 0, notInCampaign: 0, lookupFailed: 0, notChecked: 0, moveRequested: 0, moveFailed: 0, jobIds: [], error: '' }
  if (exclude.length) {
    const holdingId = holdingOf(ctx.row, ctx.campaignId)
    if (!holdingId) {
      removal.error = 'Choose a holding list first: people are taken out of the campaign by moving them there.'
    } else {
      const late = deadline()
      const ids = []
      await mapLimit(exclude, 5, async (x) => {
        if (late()) {
          removal.notChecked += 1
          return
        }
        try {
          const data = await instantly(ctx.key, 'POST', '/leads/list', { campaign: ctx.campaignId, search: x.email, limit: 50 })
          const hits = itemsOf(data).filter(
            (l) => lower(l?.email) === x.email && UUID_RE.test(String(l?.id || '')) && (l?.campaign == null || lower(l.campaign) === ctx.campaignId)
          )
          if (hits.length) {
            removal.inCampaign += 1
            ids.push(...hits.map((l) => lower(l.id)))
          } else {
            removal.notInCampaign += 1
          }
        } catch {
          removal.lookupFailed += 1
        }
      })
      for (const batch of chunk([...new Set(ids)], MOVE_BATCH)) {
        if (!batch.length) continue
        try {
          const job = await instantly(ctx.key, 'POST', '/leads/move', {
            campaign: ctx.campaignId,
            ids: batch,
            to_list_id: holdingId,
            copy_leads: false,
            limit: batch.length,
          })
          removal.moveRequested += batch.length
          if (job?.id) removal.jobIds.push(String(job.id))
        } catch (err) {
          removal.moveFailed += batch.length
          removal.error = err?.message || String(err)
        }
      }
    }
  }
  return { saved: exclude.length, restored, removal }
}

/**
 * The gate: the holding list's leads, minus excluded people, are moved into the
 * campaign. Excluded people stay in the holding list. Safe to run twice: moved leads
 * leave the list, and Instantly skips leads already in the campaign.
 */
export async function refreshLeads(service, companyId, body) {
  const ctx = await context(service, companyId, body.campaignId)
  const holdingId = holdingOf(ctx.row, ctx.campaignId)
  if (!holdingId) throw new OutreachError('Choose a holding list first')
  const late = deadline()
  const [listed, exclusions] = await Promise.all([
    listLeads(ctx.key, { list_id: holdingId }, HOLDING_PAGES, late),
    loadExclusions(service, companyId, ctx.campaignId),
  ])
  const leads = listed.items.filter((l) => UUID_RE.test(String(l?.id || '')) && (l?.list_id == null || lower(l.list_id) === holdingId))
  const { allowed, heldBack } = splitHolding(leads, exclusions)
  const ids = [...new Set(allowed.map((l) => lower(l.id)))]
  const result = {
    moved: 0,
    heldBack: heldBack.slice(0, NAMES_SHOWN).map(leadName),
    heldBackCount: heldBack.length,
    remaining: listed.truncated,
    jobIds: [],
    notMoved: 0,
    error: '',
  }
  for (const batch of chunk(ids, MOVE_BATCH)) {
    if (!batch.length) continue
    if (result.error || late()) {
      result.notMoved += batch.length
      if (!result.error) result.remaining = true
      continue
    }
    try {
      const job = await instantly(ctx.key, 'POST', '/leads/move', {
        list_id: holdingId,
        ids: batch,
        to_campaign_id: ctx.campaignId,
        copy_leads: false,
        limit: batch.length,
      })
      result.moved += batch.length
      if (job?.id) result.jobIds.push(String(job.id))
    } catch (err) {
      result.notMoved += batch.length
      result.error = err?.message || String(err)
    }
  }
  return result
}
