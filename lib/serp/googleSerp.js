// A live Google search through DataForSEO that asks for Google's redirect links to be followed
// (`resolve_goto_urls`), and asks again without that when following them is what failed.
//
// Why: following the links is done on DataForSEO's side after the search and can add up to 40 seconds to a live
// request (their figure). From 2026-12-28 every Fan-Out Google check sent the parameter and none came back: 84 of
// 84 failed with "DataForSEO request timed out" or "Internal SE Server Error", where 34 of 35 had come back the
// day before without it. A result still behind the redirect is readable by its site (`organicSite`), so a search
// that comes back unresolved is worth far more than no search.

const str = (v) => (v == null ? '' : String(v))

/** Time given to the try that follows the links, and to the one that does not. Two tries fit in one step. */
export const RESOLVED_MS = 45_000
export const PLAIN_MS = 45_000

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
 * once more without. Never throws.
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
  const second = await call({ ...task, resolve_goto_urls: false }, PLAIN_MS)
  const cost = (Number(first.cost) || 0) + (Number(second.cost) || 0)
  // The second try failed too: say both, the first one's reason first (it is the one to look into).
  if (!second.ok && worthPlainRetry(second)) return { ...second, cost, error: str(first.error) === str(second.error) ? str(second.error) : `${str(first.error)}; without following links: ${str(second.error)}`.slice(0, 280) }
  return { ...second, cost, unresolved: true }
}
