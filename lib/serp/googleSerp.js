// A live Google search through DataForSEO that asks for Google's redirect links to be followed
// (`resolve_goto_urls`), and asks again without that when following them is what failed.
//
// Why: following the links is done on DataForSEO's side after the search and can add up to 40 seconds to a live
// request (their figure). From 2026-12-28 every Fan-Out Google check sent the parameter and none came back: 84 of
// 84 failed with "DataForSEO request timed out" or "Internal SE Server Error", where 34 of 35 had come back the
// day before without it. A result still behind the redirect is readable by its site (`organicSite`), so a search
// that comes back unresolved is worth far more than no search.

const str = (v) => (v == null ? '' : String(v))

/** Time given to the try that follows the links, and to each one that does not. All fit in one step (300 s). */
export const RESOLVED_MS = 45_000
export const PLAIN_MS = 40_000
/** How many times the request without followed links is tried, and the pause between two tries. */
export const PLAIN_TRIES = 3
export const PLAIN_PAUSE_MS = 1_500
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * True when a failed reply is the kind the second try can mend: the request ran out of time, or the search
 * engine side failed. Not a search with no results, a partial reply (it has its first page), a bad request or
 * an account problem: those would fail the same way again.
 */
export function worthPlainRetry(res) {
  if (!res || res.ok) return false
  const e = str(res.error)
  if (/partial results|no search results|40102/i.test(e)) return false
  return /timed out|internal se server error|internal error|task in queue|HTTP 5\d\d|request failed|fetch failed/i.test(e)
}

/**
 * One live Google search. Tries with the redirect links followed; on a timeout or a search-engine error tries
 * up to PLAIN_TRIES times without. Never throws.
 * @param {(path: string, opts: object) => Promise<object>} dfsCall
 * @param {string} path a `/v3/serp/google/…/live/…` path
 * @param {object} task the task without `resolve_goto_urls`
 * @returns {Promise<object>} the reply of the try that is kept, with `cost` = both tries and `unresolved: true`
 *   when it is the second try's (its links may still be Google's redirects).
 */
export async function googleSerp(dfsCall, path, task) {
  const call = async (t, timeoutMs) => {
    try {
      return (await dfsCall(path, { task: t, timeoutMs })) || { ok: false, cost: 0, result: [], error: 'no result' }
    } catch (err) {
      return { ok: false, cost: 0, result: [], error: err?.name === 'AbortError' ? 'DataForSEO request timed out' : str(err?.message || err) || 'DataForSEO request failed' }
    }
  }
  const first = await call({ ...task, resolve_goto_urls: true }, RESOLVED_MS)
  if (!worthPlainRetry(first)) return first
  // Without following the links the search-engine error still comes back for about half the searches, and a
  // search asked again right away usually goes through (live, 2026-12-30: 0 of 34, then 18, then 26 over two
  // passes). So the plain request is tried up to PLAIN_TRIES times; a failed request costs nothing.
  let cost = Number(first.cost) || 0
  let last = first
  for (let i = 0; i < PLAIN_TRIES; i += 1) {
    if (i) await wait(PLAIN_PAUSE_MS)
    last = await call({ ...task, resolve_goto_urls: false }, PLAIN_MS)
    cost += Number(last.cost) || 0
    if (!worthPlainRetry(last)) return { ...last, cost, unresolved: true }
  }
  // Every try failed: say both reasons when they differ, the first one's first (it is the one to look into).
  return { ...last, cost, error: str(first.error) === str(last.error) ? str(last.error) : `${str(first.error)}; without following links: ${str(last.error)}`.slice(0, 280) }
}

/**
 * The same order of tries for a caller with its own request function: once with the redirect links followed,
 * then up to `tries` times without, only when the failure is one a plain request can mend (`worthPlainRetry`).
 * @param {(resolve: boolean) => Promise<object>} send must not throw; `resolve` is the value of `resolve_goto_urls`
 * @param {{ errorOf: (res: object) => string, tries?: number, pauseMs?: number }} options `errorOf`: '' for a reply that came
 * @returns {Promise<{ result: object, unresolved: boolean }>} `unresolved`: the reply is of a plain request
 */
export async function resolveThenPlain(send, { errorOf, tries = 1, pauseMs = PLAIN_PAUSE_MS } = {}) {
  const mendable = (res) => { const e = str(errorOf(res)); return worthPlainRetry({ ok: !e, error: e }) }
  const first = await send(true)
  if (!mendable(first)) return { result: first, unresolved: false }
  let last = first
  for (let i = 0; i < tries; i += 1) {
    if (i) await wait(pauseMs)
    last = await send(false)
    if (!mendable(last)) break
  }
  return { result: last, unresolved: true }
}
