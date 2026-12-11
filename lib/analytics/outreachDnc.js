// Analytics → Outreach → Do Not Contact: read-only view of who the holding-list gate keeps
// out of every one of the company's campaigns. Pure helpers (tests/outreachDnc.test.mjs).
//   Excluded: outreach_exclusions, one row per address (an address excluded in several
//     campaigns is shown once, with its earliest date). email_only rows come from Replies
//     (a certain "no interest" or "Exclude this address"); the others from Controls.
//   Already contacted: outreach_contacted (in one of the campaigns, or moved in by the gate).

export const REASON = { reply: 'Asked to be removed (reply)', manual: 'Excluded by you' }
export const CONTACTED_SOURCE = { campaign: 'Already in a campaign', moved: 'Added by Refresh leads' }
export const CONTACTED_PAGE = 100

const lower = (v) => String(v ?? '').trim().toLowerCase()

/** Exclusion rows → one per address, newest first. A manual (person) row wins over a reply row. */
export function shapeExcluded(rows) {
  const byEmail = new Map()
  for (const r of Array.isArray(rows) ? rows : []) {
    const email = lower(r?.email)
    if (!email) continue
    const reason = r.email_only === true ? 'reply' : 'manual'
    const name = `${String(r.first_name || '').trim()} ${String(r.last_name || '').trim()}`.trim()
    const at = String(r.created_at || '')
    const prev = byEmail.get(email)
    if (!prev) {
      byEmail.set(email, { email, name, company: String(r.company_name || '').trim(), reason, at, campaigns: [r.campaign_id].filter(Boolean) })
      continue
    }
    if (reason === 'manual') prev.reason = 'manual'
    if (!prev.name && name) prev.name = name
    if (!prev.company && r.company_name) prev.company = String(r.company_name).trim()
    if (at && (!prev.at || at < prev.at)) prev.at = at
    if (r.campaign_id && !prev.campaigns.includes(r.campaign_id)) prev.campaigns.push(r.campaign_id)
  }
  return [...byEmail.values()].sort((a, b) => b.at.localeCompare(a.at) || a.email.localeCompare(b.email))
}

/** The search box text as a safe ilike pattern fragment (% and _ and \ escaped), or ''. */
export function likeTerm(value) {
  const v = lower(value).slice(0, 100)
  return v ? v.replace(/[\\%_]/g, (c) => `\\${c}`) : ''
}

/** Matches an excluded row against the search box (address, name or company). */
export function matchesExcluded(row, q) {
  const t = lower(q)
  if (!t) return true
  return [row.email, row.name, row.company].some((v) => lower(v).includes(t))
}

const csvCell = (v) => {
  const s = String(v ?? '')
  // Leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** CSV text from a header row and rows (arrays). */
export function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
