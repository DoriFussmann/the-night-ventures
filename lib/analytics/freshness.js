// How old a company's analytics data is, and making it fresh on demand. Since 2026-12-30 nothing syncs by
// itself: the data is pulled when someone clicks Refresh on the Analytics page, or when a tool that decides
// from it (Fan-Out's low-risk rule) is about to read it.

/** Data pulled longer ago than this is out of date (Search Console itself moves once a day). */
export const STALE_AFTER_MS = 20 * 60 * 60 * 1000
/** The paid AI check is offered as due from this age. */
export const AI_OLD_AFTER_MS = 7 * 24 * 60 * 60 * 1000

/**
 * How old a pull is, in words. Pure.
 * @param {string | null | undefined} at ISO time of the last pull
 * @param {number} [now]
 * @param {number} [staleAfter]
 * @returns {{ never: boolean, stale: boolean, ageMs: number | null, age: string }} `age`: "just now", "3 hours ago", "2 days ago"
 */
export function freshness(at, now = Date.now(), staleAfter = STALE_AFTER_MS) {
  const t = at ? new Date(at).getTime() : NaN
  if (!Number.isFinite(t)) return { never: true, stale: true, ageMs: null, age: 'never' }
  const ageMs = Math.max(0, now - t)
  const hours = Math.floor(ageMs / 3_600_000)
  const days = Math.floor(ageMs / 86_400_000)
  const age = ageMs < 60 * 60 * 1000 ? 'just now' : hours < 24 ? `${hours} hour${hours === 1 ? '' : 's'} ago` : `${days} day${days === 1 ? '' : 's'} ago`
  return { never: false, stale: ageMs > staleAfter, ageMs, age }
}

const tried = new Map()

/**
 * Pulls a company's Search Console, GA4 and Bing data when what is stored is out of date. Free; never the paid
 * AI check. Never throws and never takes longer than `capMs`: a caller reads what is there either way. A company
 * whose pull failed or timed out is not tried again for ten minutes by the same server instance.
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {string} companyId
 * @param {{ sync: Function, now?: number, capMs?: number }} deps `sync`: syncCompany of ./sync.js
 * @returns {Promise<'fresh' | 'refreshed' | 'skipped' | 'failed'>}
 */
export async function freshenAnalytics(supabase, companyId, { sync, now = Date.now(), capMs = 25_000 } = {}) {
  try {
    const { data, error } = await supabase.from('analytics_settings').select('synced_at').eq('company_id', companyId).maybeSingle()
    if (error) return 'failed'
    // A company with no analytics set up has nothing to pull: the reader fails closed on its own.
    if (!data) return 'skipped'
    if (!freshness(data.synced_at, now).stale) return 'fresh'
    if (now - (tried.get(companyId) || 0) < 10 * 60 * 1000) return 'skipped'
    tried.set(companyId, now)
    let timer
    const capped = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), capMs) })
    const out = await Promise.race([Promise.resolve(sync(supabase, companyId, { ai: false })).then(() => 'refreshed', () => 'failed'), capped])
    clearTimeout(timer)
    return out === 'timeout' ? 'failed' : out
  } catch {
    return 'failed'
  }
}

/** For tests: forget which companies were tried. */
export const _forgetTried = () => tried.clear()
