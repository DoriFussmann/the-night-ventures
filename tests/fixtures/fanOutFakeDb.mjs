// An in-memory stand-in for the Supabase client: enough of the query builder for the Fan-Out handler's tests.
// `refuse(table, op, row)` may return an error ({ code, message }) to simulate a database constraint.
export function fakeDb(tables, { missingChecks = false, refuse = null, newId = null } = {}) {
  const log = []
  const from = (name) => {
    const st = { name, filters: [], op: 'select', payload: null, single: false, maybe: false, range: null, limit: null, order: [] }
    const rows = () => (tables[name] ||= [])
    const match = (r) => st.filters.every((f) => f(r))
    const run = () => {
      log.push(`${st.op} ${name}`)
      if (missingChecks && name === 'fo_scenario_runs' && ((st.op === 'select' && st.cols === 'checks') || (st.op === 'update' && st.payload && 'checks' in st.payload))) return { data: null, error: { code: '42703', message: 'column fo_scenario_runs.checks does not exist' } }
      if (st.op === 'select') {
        let out = rows().filter(match)
        for (const [col, asc] of st.order) out = [...out].sort((a, b) => (String(a[col] ?? '') < String(b[col] ?? '') ? (asc ? -1 : 1) : String(a[col] ?? '') > String(b[col] ?? '') ? (asc ? 1 : -1) : 0))
        if (st.range) out = out.slice(st.range[0], st.range[1] + 1)
        if (st.limit != null) out = out.slice(0, st.limit)
        if (st.head) return { data: null, count: out.length, error: null }
        if (st.single || st.maybe) return { data: out[0] ? structuredClone(out[0]) : null, error: st.single && !out[0] ? { code: 'PGRST116', message: 'no row' } : null }
        return { data: structuredClone(out), error: null }
      }
      if (refuse && ['insert', 'upsert', 'update'].includes(st.op)) {
        for (const r of Array.isArray(st.payload) ? st.payload : [st.payload]) {
          const err = refuse(name, st.op, r)
          if (err) return { data: null, error: err }
        }
      }
      if (st.op === 'insert' || st.op === 'upsert') {
        const list = (Array.isArray(st.payload) ? st.payload : [st.payload]).map((r) => ({ id: r.id || (newId ? newId(name) : `${name}-${rows().length + 1}`), created_at: new Date().toISOString(), ...r }))
        for (const r of list) {
          const at = st.op === 'upsert' ? rows().findIndex((x) => (st.conflict || ['id']).every((c) => x[c] === r[c])) : -1
          if (at >= 0) rows()[at] = { ...rows()[at], ...r }
          else rows().push(r)
        }
        const out = list.map((r) => rows().find((x) => x.id === r.id) || r)
        return { data: st.single ? structuredClone(out[0]) : structuredClone(out), error: null }
      }
      if (st.op === 'update') {
        const hit = rows().filter(match)
        for (const r of hit) Object.assign(r, structuredClone(st.payload))
        return { data: st.single || st.maybe ? structuredClone(hit[0] || null) : structuredClone(hit), error: null }
      }
      if (st.op === 'delete') {
        tables[name] = rows().filter((r) => !match(r))
        return { data: null, error: null }
      }
      return { data: null, error: null }
    }
    const q = {
      select(cols, opts) { if (st.op === 'select') { st.cols = cols; if (opts?.head) st.head = true } return q },
      insert(p) { st.op = 'insert'; st.payload = p; return q },
      upsert(p, o) { st.op = 'upsert'; st.payload = p; st.conflict = o?.onConflict?.split(','); return q },
      update(p) { st.op = 'update'; st.payload = p; return q },
      delete() { st.op = 'delete'; return q },
      eq(c, v) { st.filters.push((r) => r[c] === v); return q },
      neq(c, v) { st.filters.push((r) => r[c] !== v); return q },
      in(c, v) { st.filters.push((r) => v.includes(r[c])); return q },
      gte(c, v) { st.filters.push((r) => String(r[c]) >= String(v)); return q },
      is(c, v) { st.filters.push((r) => (r[c] ?? null) === v); return q },
      not(c, op, v) { st.filters.push((r) => (r[c] ?? null) !== v); return q },
      contains(c, v) { const want = JSON.parse(v); st.filters.push((r) => (r[c] || []).some((e) => want.every((w) => Object.entries(w).every(([k, x]) => e[k] === x)))); return q },
      order(c, o) { st.order.push([c, o?.ascending !== false]); return q },
      range(a, b) { st.range = [a, b]; return q },
      limit(n) { st.limit = n; return q },
      single() { st.single = true; return q },
      maybeSingle() { st.maybe = true; return q },
      then(res, rej) { try { return Promise.resolve(run()).then(res, rej) } catch (e) { return Promise.reject(e).then(res, rej) } },
    }
    return q
  }
  return { from, log, tables }
}
