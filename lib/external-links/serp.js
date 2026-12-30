import { isGoto, organicSite } from '../serp/organicSite.js'
import { resolveThenPlain } from '../serp/googleSerp.js'

// Following Google's redirect links (`resolve_goto_urls`) adds some seconds to a live request.
const TIMEOUT_MS = 45000
const LOCATION_CODE = 2840
const LANGUAGE_CODE = 'en'

function unavailable(reason) {
  return {
    available: false,
    provider: 'dataforseo',
    reason: String(reason || 'unavailable'),
  }
}

function authHeader() {
  const login = process.env.DATAFORSEO_LOGIN
  const password = process.env.DATAFORSEO_PASSWORD
  if (!login || !password) {
    throw new Error('DATAFORSEO_LOGIN/PASSWORD not configured')
  }
  return `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isTransientSeError(reason) {
  const text = String(reason || '')
  return /internal se server error/i.test(text) || /\b40101\b/.test(text)
}

async function dfsPostWithRetry(path, task) {
  // A Google request that asks for followed redirect links (`resolve_goto_urls`) and fails on DataForSEO's side
  // is asked again without them, twice at most (see lib/serp/googleSerp.js). Results still behind the redirect
  // are dropped by the callers, so the list may be shorter; it is no longer an error.
  if (task?.resolve_goto_urls) {
    const { resolve_goto_urls: _r, ...plain } = task
    const { result } = await resolveThenPlain((resolve) => dfsPost(path, { ...plain, resolve_goto_urls: resolve }), { errorOf: (r) => (r?.available ? '' : String(r?.reason || 'failed')), tries: 2 })
    return result
  }
  let last = await dfsPost(path, task)
  if (last.available || !isTransientSeError(last.reason)) return last
  await sleep(2000)
  last = await dfsPost(path, task)
  return last
}

async function dfsPost(path, task) {
  let auth
  try {
    auth = authHeader()
  } catch (err) {
    return unavailable(err.message)
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(`https://api.dataforseo.com${path}`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify([task]),
      signal: controller.signal,
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      return unavailable(`DataForSEO HTTP ${res.status}`)
    }
    if (!data || data.status_code !== 20000) {
      return unavailable(
        data?.status_message || `status_code ${data?.status_code}`
      )
    }
    const taskResult = Array.isArray(data.tasks) ? data.tasks[0] : null
    if (!taskResult || taskResult.status_code !== 20000) {
      return unavailable(
        taskResult?.status_message || `task status ${taskResult?.status_code}`
      )
    }
    return { available: true, provider: 'dataforseo', taskResult }
  } catch (err) {
    const msg =
      err?.name === 'AbortError' ? 'DataForSEO request timed out' : err?.message
    return unavailable(msg)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Live Google organic SERP via DataForSEO.
 * Same endpoint as the template CMS: /v3/serp/google/organic/live/regular.
 * Uses DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD — not the Advisor keyword-metrics path.
 */
export async function serpResults({ keyword, depth = 10 } = {}) {
  const phrase = String(keyword || '').trim()
  if (!phrase) return unavailable('keyword is required')

  const result = await dfsPostWithRetry('/v3/serp/google/organic/live/regular', {
    keyword: phrase,
    location_code: LOCATION_CODE,
    language_code: LANGUAGE_CODE,
    depth: Math.min(Number(depth) || 10, 50),
    resolve_goto_urls: true,
  })
  if (!result.available) return result

  const result0 = Array.isArray(result.taskResult.result)
    ? result.taskResult.result[0]
    : null
  const items = Array.isArray(result0?.items) ? result0.items : []

  return {
    available: true,
    provider: 'dataforseo',
    report: 'serp_results',
    keyword: phrase,
    // A result still behind Google's redirect has no page to link to (the redirect is Google's address for
    // one session): it is left out, so it can never be suggested as a link.
    items: items
      .filter((item) => (item?.type === 'organic' || item?.url) && !isGoto(item?.url))
      .slice(0, 20)
      .map((item) => ({
        type: item.type || 'organic',
        rank: item.rank_absolute ?? item.rank_group ?? null,
        title: item.title ?? null,
        url: item.url ?? null,
        // The site as read from the result itself: a followed redirect may still carry Google's domain.
        domain: organicSite(item).domain || item.domain || null,
        description: item.description ?? null,
      })),
  }
}

/**
 * Like serpResults but returns the full organic list up to `depth` (no 20-item
 * cap) and only the fields rank-matching needs. Added for rank-awareness so we
 * can see positions past 20 (e.g. a top-30 threshold). serpResults is left as-is
 * for the external-links flow that depends on its ≤20 shape.
 */
export async function serpOrganic({ keyword, depth = 30 } = {}) {
  const phrase = String(keyword || '').trim()
  if (!phrase) return unavailable('keyword is required')

  const result = await dfsPostWithRetry('/v3/serp/google/organic/live/regular', {
    keyword: phrase,
    location_code: LOCATION_CODE,
    language_code: LANGUAGE_CODE,
    depth: Math.min(Math.max(Number(depth) || 30, 10), 100),
    resolve_goto_urls: true,
  })
  if (!result.available) return result

  const result0 = Array.isArray(result.taskResult.result)
    ? result.taskResult.result[0]
    : null
  const items = Array.isArray(result0?.items) ? result0.items : []
  // This list answers "where does this page rank". A result still behind Google's redirect matches no page, so
  // a list that has any says nothing about a page that is not found in it: it is "not known", never "not
  // ranking" (which would be kept for a week and take a ranking article out of the guard that protects it).
  if (items.some((item) => item?.type === 'organic' && isGoto(item?.url))) {
    return unavailable('Google returned results without their links; the rank is not known')
  }

  return {
    available: true,
    provider: 'dataforseo',
    report: 'serp_organic',
    keyword: phrase,
    items: items
      .filter((item) => item?.type === 'organic' && item?.url)
      // Behind Google's redirect the page is not known: the place is kept with its site, and matches no page.
      .map((item) => {
        const site = organicSite(item)
        return {
          rank: item.rank_absolute ?? item.rank_group ?? null,
          url: site.url || null,
          domain: site.domain || null,
        }
      }),
  }
}
