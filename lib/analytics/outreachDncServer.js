// Analytics → Outreach → Do Not Contact, server side. Reads only (Supabase, service role);
// never calls Instantly. Scoped to the company: only its own rows are read.

import { CONTACTED_PAGE, likeTerm, shapeExcluded } from './outreachDnc.js'

const PAGE = 1000

async function allExclusions(service, companyId) {
  const out = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await service
      .from('outreach_exclusions')
      .select('email, first_name, last_name, company_name, email_only, campaign_id, created_at')
      .eq('company_id', companyId)
      .order('email', { ascending: true })
      .order('campaign_id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) throw error
    if (!data || !data.length) break
    out.push(...data)
  }
  return out
}

/** Every excluded address, plus how many addresses are already contacted. */
export async function dncView(service, companyId) {
  const [rows, count] = await Promise.all([
    allExclusions(service, companyId),
    service.from('outreach_contacted').select('email', { count: 'exact', head: true }).eq('company_id', companyId),
  ])
  if (count.error) throw count.error
  return { excluded: shapeExcluded(rows), contactedCount: count.count || 0 }
}

/** One page of already-contacted addresses, newest first, filtered by address. */
export async function dncContacted(service, companyId, body = {}) {
  const page = Math.max(0, Math.min(10000, Math.floor(Number(body.page) || 0)))
  const term = likeTerm(body.q)
  let q = service
    .from('outreach_contacted')
    .select('email, campaign_id, source, created_at', { count: 'exact' })
    .eq('company_id', companyId)
  if (term) q = q.ilike('email', `%${term}%`)
  const { data, error, count } = await q
    .order('created_at', { ascending: false })
    .order('email', { ascending: true })
    .range(page * CONTACTED_PAGE, page * CONTACTED_PAGE + CONTACTED_PAGE - 1)
  if (error) throw error
  return {
    rows: (data || []).map((r) => ({ email: r.email, campaignId: r.campaign_id, source: r.source, at: r.created_at })),
    total: count || 0,
    page,
    pageSize: CONTACTED_PAGE,
  }
}

/** Every already-contacted address, for the CSV download. */
export async function dncContactedAll(service, companyId) {
  const out = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await service
      .from('outreach_contacted')
      .select('email, campaign_id, source, created_at')
      .eq('company_id', companyId)
      .order('email', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) throw error
    if (!data || !data.length) break
    out.push(...data.map((r) => ({ email: r.email, campaignId: r.campaign_id, source: r.source, at: r.created_at })))
  }
  return { rows: out }
}
