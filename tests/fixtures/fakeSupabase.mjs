// A minimal in-memory stand-in for the Supabase query builder, for server tests.
// Supports select / update / upsert (onConflict, ignoreDuplicates) / delete with
// eq, neq, in, is(null), or(is.null / neq / lt), order (ignored), range, maybeSingle,
// single and abortSignal. `beforeUpsert` lets a test act like another run.

export function fakeSupabase(tables = {}, { defaults = {}, beforeUpsert = null } = {}) {
  const db = tables
  function from(table) {
    const st = { op: 'select', filters: [], patch: null, rows: null, opts: {}, one: false, range: null }
    const match = (r) => st.filters.every((f) => f(r))
    const run = async () => {
      const t = (db[table] ||= [])
      let out = []
      if (st.op === 'select') {
        out = t.filter(match).map((r) => ({ ...r }))
        if (st.range) out = out.slice(st.range[0], st.range[1] + 1)
      } else if (st.op === 'update') {
        for (const r of t) if (match(r)) out.push({ ...Object.assign(r, st.patch) })
      } else if (st.op === 'upsert') {
        if (beforeUpsert) await beforeUpsert(table, st.rows, db)
        const keys = String(st.opts.onConflict || '').split(',')
        for (const row of st.rows) {
          const ex = t.find((r) => keys.every((k) => r[k] === row[k]))
          if (ex) {
            if (!st.opts.ignoreDuplicates) out.push({ ...Object.assign(ex, row) })
          } else {
            const n = { ...(defaults[table] || {}), ...row }
            t.push(n)
            out.push({ ...n })
          }
        }
      } else if (st.op === 'delete') {
        out = t.filter(match)
        db[table] = t.filter((r) => !match(r))
      }
      return { data: st.one ? out[0] || null : out, error: null }
    }
    const api = {
      select: () => api,
      eq: (c, v) => (st.filters.push((r) => r[c] === v), api),
      neq: (c, v) => (st.filters.push((r) => r[c] !== v), api),
      in: (c, vs) => (st.filters.push((r) => vs.includes(r[c])), api),
      is: (c, v) => (st.filters.push((r) => (v === null ? r[c] == null : r[c] === v)), api),
      or: (expr) => {
        const parts = expr.split(',').map((p) => {
          const [c, op, ...rest] = p.split('.')
          const v = rest.join('.').replace(/^"|"$/g, '')
          if (op === 'is' && v === 'null') return (r) => r[c] == null
          if (op === 'neq') return (r) => r[c] !== v
          if (op === 'lt') return (r) => r[c] != null && r[c] < v
          throw new Error(`fake or: ${op}`)
        })
        st.filters.push((r) => parts.some((f) => f(r)))
        return api
      },
      order: () => api,
      range: (a, b) => ((st.range = [a, b]), api),
      abortSignal: () => api,
      update: (p) => ((st.op = 'update'), (st.patch = p), api),
      upsert: (rows, opts) => ((st.op = 'upsert'), (st.rows = rows), (st.opts = opts || {}), api),
      delete: () => ((st.op = 'delete'), api),
      maybeSingle: () => ((st.one = true), api),
      single: () => ((st.one = true), api),
      then: (res, rej) => run().then(res, rej),
    }
    return api
  }
  return { from, db }
}

/** Column defaults of outreach_reply_threads, as migration 106 sets them. */
export const THREAD_DEFAULTS = {
  thread_id: '',
  from_name: '',
  subject: '',
  preview: '',
  inbox: '',
  is_auto: false,
  class: null,
  class_reason: '',
  class_manual: false,
  class_attempts: 0,
  ai_class: null,
  ai_confident: false,
  instantly_score: null,
  classified_email_id: '',
  classified_at: null,
  opened_email_id: '',
  resolved_at: null,
  resolved_email_id: null,
  excluded_at: null,
  exclude_error: '',
  exclude_attempts: 0,
  exclude_tried_at: null,
  excluded_earlier_at: null,
  digest_sent_at: null,
}
