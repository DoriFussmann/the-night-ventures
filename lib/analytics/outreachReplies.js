// Analytics → Outreach → Replies: replies to the company's saved campaigns, read from
// Instantly's unibox (GET /emails), and the email alert sent when new ones come in.
// Pure: shapes Instantly answers and builds the alert; no fetches here.
//
// The Instantly workspace can be shared with other companies' campaigns, so every
// list here is filtered strictly: only received mail (ue_type 2) whose campaign is one
// of the company's saved campaigns. An email without a campaign id is dropped, and an
// answer in which no email carries one at all is reported as "unplaced" so the server
// can stop with a clear error instead of showing nothing (or someone else's mail).
//
// Mail bodies are untrusted. The app only ever shows them as plain text, and the alert
// email escapes everything taken from a reply; no HTML from a reply is ever passed on.

// Instantly ue_type: 1 sent from a campaign, 2 received, 3 sent (manual), 4 scheduled.
export const UE_SENT_CAMPAIGN = 1
export const UE_RECEIVED = 2
export const UE_SENT = 3
export const UE_SCHEDULED = 4

export const PREVIEW_MAX = 400
export const ALERT_LIST_MAX = 20
export const BODY_MAX = 20000
// HTML longer than this is cut before it is turned into text.
const HTML_MAX = 300000
// Replies created this long before the last check are looked at again (clock skew,
// mail Instantly files late). Duplicates are stopped by outreach_reply_alerts.
export const ALERT_OVERLAP_MS = 10 * 60 * 1000

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function fail(message) {
  const err = new Error(message)
  err.statusCode = 400
  return err
}

function lower(value) {
  return String(value ?? '').trim().toLowerCase()
}

function str(value) {
  return value == null ? '' : String(value)
}

/**
 * The campaign an Instantly email belongs to ('' when it does not say).
 * ASSUMED, not verified: the email object carries `campaign_id`.
 */
export function campaignOf(email) {
  return lower(email?.campaign_id)
}

function timeOf(value) {
  const t = Date.parse(str(value))
  return Number.isFinite(t) ? new Date(t).toISOString() : ''
}

/** Instantly sends 0/1 (or booleans) for flags. */
function flag(value) {
  return value === true || Number(value) === 1
}

/** A whole-number ue_type, or null. */
function ueType(email) {
  const n = Number(email?.ue_type)
  return email?.ue_type != null && Number.isInteger(n) ? n : null
}

/** Address part of "Name <a@b.co>" or "a@b.co"; '' when it is none. */
export function addressOf(value) {
  const v = str(value).trim()
  const m = v.match(/<([^<>\s]+@[^<>\s]+)>/)
  const a = lower(m ? m[1] : v)
  return EMAIL_RE.test(a) ? a : ''
}

/** One line, cut to `max` characters with an ellipsis. */
export function clip(value, max = PREVIEW_MAX) {
  const v = str(value).replace(/\s+/g, ' ').trim()
  return v.length > max ? `${v.slice(0, max - 1).trimEnd()}…` : v
}

/**
 * One Instantly email as a row of the Replies list.
 * `at` is when Instantly filed it (timestamp_created; timestamp_email can be off).
 */
export function shapeReply(email) {
  const interest = Number(email?.ai_interest_value)
  const at = timeOf(email?.timestamp_created) || timeOf(email?.timestamp_email)
  return {
    id: str(email?.id),
    threadId: str(email?.thread_id),
    campaignId: campaignOf(email),
    from: addressOf(email?.from_address_email) || lower(email?.from_address_email),
    lead: lower(email?.lead) || addressOf(email?.from_address_email),
    inbox: lower(email?.eaccount),
    subject: clip(email?.subject, 300),
    preview: clip(email?.content_preview ?? email?.body?.text ?? '', PREVIEW_MAX),
    at,
    unread: flag(email?.is_unread),
    auto: flag(email?.is_auto_reply),
    interest: email?.ai_interest_value != null && Number.isFinite(interest) ? Math.max(0, Math.min(1, interest)) : null,
  }
}

/**
 * Received mail of the saved campaigns, strictly. `unplaced`: Instantly returned
 * emails and none says which campaign it belongs to; `untyped`: none says whether it
 * was received or sent. Either way nothing can be shown safely.
 * @param {object[]} items GET /emails items
 * @param {string[]} campaignIds the company's saved campaigns (or the one asked for)
 */
export function keepReplies(items, campaignIds) {
  const all = Array.isArray(items) ? items : []
  const ids = new Set((Array.isArray(campaignIds) ? campaignIds : []).map(lower).filter(Boolean))
  const kept = all.filter((e) => e && ueType(e) === UE_RECEIVED && ids.has(campaignOf(e)) && str(e.id))
  return {
    kept,
    unplaced: all.length > 0 && !all.some((e) => campaignOf(e)),
    untyped: all.length > 0 && !all.some((e) => ueType(e) != null),
  }
}

/** A real reply: not an out-of-office or other automatic answer. */
export function isRealReply(row) {
  return Boolean(row) && !row.auto
}

/** Newest first; ties by id so the order is stable. */
export function sortReplies(rows) {
  return [...(Array.isArray(rows) ? rows : [])].sort((a, b) => str(b.at).localeCompare(str(a.at)) || str(a.id).localeCompare(str(b.id)))
}

/** One row per email id (the first kept). */
export function uniqueReplies(rows) {
  const seen = new Set()
  const out = []
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r?.id || seen.has(r.id)) continue
    seen.add(r.id)
    out.push(r)
  }
  return out
}

/**
 * Which replies to alert on: real replies filed at or after `sinceIso`, newest first.
 * A reply without a time is left out (it cannot be placed in the window).
 */
export function pickAlerts(rows, sinceIso) {
  const since = Date.parse(str(sinceIso))
  if (!Number.isFinite(since)) return []
  return sortReplies(uniqueReplies(rows).filter((r) => isRealReply(r) && r.at && Date.parse(r.at) >= since))
}

/** Start of the window a check looks at: the last check minus the overlap (or now minus it). */
export function alertWindowStart(checkedAt, now = new Date()) {
  const t = Date.parse(str(checkedAt))
  const base = Number.isFinite(t) ? t : now.getTime()
  return new Date(base - ALERT_OVERLAP_MS).toISOString()
}

/** The alert address: '' turns alerts off; anything else must be one plain address. */
export function normalizeAlertEmail(value) {
  const v = lower(value)
  if (!v) return ''
  if (v.length > 320 || !EMAIL_RE.test(v) || /[<>,;"'()\\]/.test(v)) throw fail('That is not an email address')
  return v
}

export function escapeHtml(value) {
  return str(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

function fmtTime(iso) {
  if (!iso) return ''
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`
}

/**
 * The alert email for new replies: subject, plain text and simple HTML. Everything
 * taken from a reply is escaped in the HTML and cut to PREVIEW_MAX characters; at most
 * ALERT_LIST_MAX replies are listed, then "and N more".
 * @param {{ companyName?: string, replies: ReturnType<typeof shapeReply>[], link: string, campaignNames?: Record<string,string> }} input
 */
export function buildAlertEmail({ companyName = '', replies, link, campaignNames = {} }) {
  const list = Array.isArray(replies) ? replies : []
  const shown = list.slice(0, ALERT_LIST_MAX)
  const more = list.length - shown.length
  const company = clip(companyName, 80) || 'your company'
  const first = shown[0]
  const who = (r) => r.lead || r.from || 'someone'
  const subject =
    list.length === 1 && first
      ? clip(`New reply from ${who(first)}${first.subject ? `: ${first.subject}` : ''}`, 150)
      : `${list.length} new replies to ${company}'s outreach`

  const lines = (r) => {
    const campaign = campaignNames[r.campaignId] ? clip(campaignNames[r.campaignId], 80) : ''
    return {
      who: who(r),
      subject: clip(r.subject, 200) || '(no subject)',
      preview: clip(r.preview, PREVIEW_MAX),
      meta: [r.inbox ? `to ${r.inbox}` : '', campaign ? `campaign ${campaign}` : '', fmtTime(r.at)].filter(Boolean).join(' · '),
    }
  }

  const text = [
    `${list.length === 1 ? 'A new reply' : `${list.length} new replies`} to ${company}'s outreach.`,
    '',
    ...shown.flatMap((r) => {
      const l = lines(r)
      return [`${l.who} — ${l.subject}`, l.meta, l.preview ? `"${l.preview}"` : '', '']
    }),
    ...(more > 0 ? [`And ${more} more.`, ''] : []),
    `See them in TNV: ${link}`,
    'Answer in Instantly: https://app.instantly.ai/app/unibox',
  ].join('\n')

  const item = (r) => {
    const l = lines(r)
    return [
      '<li style="margin:0 0 14px">',
      `<strong>${escapeHtml(l.who)}</strong> — ${escapeHtml(l.subject)}<br>`,
      `<span style="color:#666;font-size:12px">${escapeHtml(l.meta)}</span>`,
      l.preview ? `<br><span style="color:#333">${escapeHtml(l.preview)}</span>` : '',
      '</li>',
    ].join('')
  }
  const html = [
    '<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.45;color:#111">',
    `<p>${escapeHtml(list.length === 1 ? 'A new reply' : `${list.length} new replies`)} to ${escapeHtml(company)}&#39;s outreach.</p>`,
    `<ul style="padding-left:18px">${shown.map(item).join('')}</ul>`,
    more > 0 ? `<p>And ${more} more.</p>` : '',
    `<p><a href="${escapeHtml(link)}">See them in TNV</a> · <a href="https://app.instantly.ai/app/unibox">Answer in Instantly</a></p>`,
    '</div>',
  ].join('')
  return { subject, text, html }
}

// --- threads --------------------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const BLOCK_TAGS = new Set(['br', 'p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'hr', 'table', 'ul', 'ol'])

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (m, e) => {
    const name = e.toLowerCase()
    if (name.startsWith('#x') || name.startsWith('#')) {
      const n = name.startsWith('#x') ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ''
    }
    return ENTITIES[name] ?? m
  })
}

/**
 * HTML → plain text in one pass (linear time): tags dropped, script/style/head content
 * dropped, block tags become line breaks, entities decoded. The result is only ever
 * shown as text.
 */
export function htmlToText(html) {
  const s = str(html).slice(0, HTML_MAX)
  const low = s.toLowerCase()
  let out = ''
  let i = 0
  while (i < s.length) {
    const lt = s.indexOf('<', i)
    if (lt === -1) {
      out += s.slice(i)
      break
    }
    out += s.slice(i, lt)
    // "a < b" is text, not a tag.
    if (!/[a-z/!?]/i.test(s[lt + 1] || '')) {
      out += '<'
      i = lt + 1
      continue
    }
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4)
      i = end === -1 ? s.length : end + 3
      continue
    }
    const gt = s.indexOf('>', lt + 1)
    if (gt === -1) break
    const name = (s.slice(lt + 1, Math.min(gt, lt + 40)).match(/^\/?\s*([a-z0-9]+)/i)?.[1] || '').toLowerCase()
    const closing = /^<\s*\//.test(s.slice(lt, gt))
    if (!closing && (name === 'script' || name === 'style' || name === 'head' || name === 'title')) {
      const end = low.indexOf(`</${name}`, gt + 1)
      if (end === -1) break
      const close = s.indexOf('>', end)
      i = close === -1 ? s.length : close + 1
      continue
    }
    if (BLOCK_TAGS.has(name)) out += '\n'
    i = gt + 1
  }
  return decodeEntities(out)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** The body of an email as plain text: body.text when there is one, else its HTML as text. */
export function bodyText(email) {
  const text = str(email?.body?.text).replace(/\r\n?/g, '\n').trim()
  const out = text || htmlToText(email?.body?.html)
  return out.length > BODY_MAX ? `${out.slice(0, BODY_MAX)}\n…` : out
}

/**
 * A thread as the dialog shows it: only emails of `campaignId` (strict), scheduled ones
 * left out, oldest first, bodies as plain text.
 */
export function shapeThread(items, campaignId) {
  const want = lower(campaignId)
  const seen = new Set()
  const rows = []
  for (const e of Array.isArray(items) ? items : []) {
    const id = str(e?.id)
    if (!id || seen.has(id) || !want || campaignOf(e) !== want) continue
    const type = ueType(e)
    if (type == null || type === UE_SCHEDULED) continue
    seen.add(id)
    rows.push({
      id,
      direction: type === UE_RECEIVED ? 'received' : 'sent',
      from: addressOf(e?.from_address_email) || lower(e?.from_address_email),
      to: str(e?.to_address_email_list)
        .split(',')
        .map((x) => addressOf(x) || lower(x))
        .filter(Boolean),
      subject: clip(e?.subject, 300),
      at: timeOf(e?.timestamp_created) || timeOf(e?.timestamp_email),
      body: bodyText(e),
    })
  }
  return rows.sort((a, b) => str(a.at).localeCompare(str(b.at)) || a.id.localeCompare(b.id))
}

// --- cursors --------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The Replies paging cursor: { campaignId: next_starting_after | '' }. '' = not
 * started; a campaign missing from it is done. Only the given campaigns are kept.
 * No cursor = start every campaign.
 */
export function normalizeCursor(cursor, campaignIds) {
  const ids = (Array.isArray(campaignIds) ? campaignIds : []).map(lower).filter((id) => UUID_RE.test(id))
  if (cursor == null || cursor === '') return Object.fromEntries(ids.map((id) => [id, '']))
  if (typeof cursor !== 'object' || Array.isArray(cursor)) throw fail('Bad paging cursor')
  const out = {}
  for (const id of ids) {
    if (!Object.prototype.hasOwnProperty.call(cursor, id)) continue
    const v = cursor[id]
    if (typeof v !== 'string' || v.length > 300) throw fail('Bad paging cursor')
    out[id] = v
  }
  return out
}

/** Instantly's Retry-After as whole seconds (default 60). */
export function retrySeconds(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.min(3600, Math.ceil(n)) : 60
}
