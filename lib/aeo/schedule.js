/**
 * AEO Generation: publish days for approved briefs. Pure; shared by the browser.
 *
 * A weekly batch goes out one article per workday from the Monday in its
 * label ("Week of YYYY-MM-DD"). If that Monday has passed, it starts the next
 * workday. A single article takes the next free workday. Days another
 * schedule of the same site already uses are skipped (one article per day).
 */
import { addDays, isWeekend } from '../publish-schedule/plan.js'
import { isUsHoliday } from '../publish-schedule/holidays.js'

export function weekStartFromLabel(label) {
  const m = /Week of (\d{4}-\d{2}-\d{2})/.exec(String(label || ''))
  return m ? m[1] : ''
}

/**
 * @param {number} count articles to place
 * @param {{ today: string, start?: string, batchLabel?: string, taken?: string[] }} opts
 * @returns {string[]} one YYYY-MM-DD per article
 */
export function planPublishDays(count, { today, start = '', batchLabel = '', taken = [] }) {
  const busy = new Set(taken)
  const tomorrow = addDays(today, 1)
  const wanted = start || weekStartFromLabel(batchLabel)
  let day = wanted && wanted > tomorrow ? wanted : tomorrow
  const out = []
  for (let guard = 0; out.length < count && guard < 400; guard += 1) {
    if (!isWeekend(day) && !isUsHoliday(day) && !busy.has(day)) {
      out.push(day)
      busy.add(day)
    }
    day = addDays(day, 1)
  }
  return out
}

const publishDay = (day) => !isWeekend(day) && !isUsHoliday(day)

/**
 * Articles put at the top of the pipeline: they take the next free workdays from tomorrow, and each article already
 * scheduled keeps its day when it is still free, else moves to the next free workday after it, in the same order.
 * Days in `fixed` (articles being written or published, which cannot be moved) are never taken. An article
 * scheduled on a weekend or a holiday stays there unless its day is taken.
 * @param {number} count articles to place first
 * @param {{ today: string, scheduled?: Array<{ id: string, publish_on: string }>, fixed?: string[] }} opts
 * @returns {{ days: string[], moves: Array<{ id: string, from: string, to: string }> }}
 */
export function planPushToTop(count, { today, scheduled = [], fixed = [] }) {
  const days = planPublishDays(count, { today, taken: fixed })
  const used = new Set([...days, ...fixed])
  const moves = []
  const later = scheduled.filter((it) => it && String(it.publish_on || '') > today).sort((a, b) => String(a.publish_on).localeCompare(String(b.publish_on)) || String(a.id).localeCompare(String(b.id)))
  for (const it of later) {
    let day = it.publish_on
    for (let guard = 0; guard < 800 && (used.has(day) || (day !== it.publish_on && !publishDay(day))); guard += 1) day = addDays(day, 1)
    used.add(day)
    if (day !== it.publish_on) moves.push({ id: it.id, from: it.publish_on, to: day })
  }
  return { days, moves }
}

/** The pipeline after today: how many articles are scheduled and the last day one goes out ('' when none). */
export function pipelineOf(taken, today) {
  const ahead = (Array.isArray(taken) ? taken : []).filter((d) => String(d) > today).sort()
  return { count: ahead.length, last: ahead[ahead.length - 1] || '' }
}

/** Topic slug for a pillar: from its hub path, else from its topic name. */
export function pillarSlug(pillar) {
  const fromHub = String(pillar?.hub_path || '').split('/').filter(Boolean).pop()
  if (fromHub) return fromHub
  return String(pillar?.topic_name || pillar?.name || 'pillar')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/** Schedule key for AEO publishing, kept apart from older per-pillar schedules. */
export function aeoScheduleSlug(pillar) {
  return `aeo-${pillarSlug(pillar)}`
}

/** Reader intent for the writer, from the brief's dominant tier. No company-specific wording. */
export function searchIntentFor(tier) {
  if (tier === 'Buy') return 'commercial: the reader is choosing a provider or approach and wants a recommendation'
  if (tier === 'Problem') return 'problem-aware: the reader has a specific problem the company helps with and wants a practical way to solve it'
  return 'informational: the reader wants to understand how something works'
}

/** True when the company's conversion is a consultation or booked call. */
function sellsConsultation(conversion, facts) {
  const words = [conversion, facts?.conversion_action, facts?.conversion_url].map((v) => String(v || '')).join(' ')
  return /consult|book[- ]a[- ]call|book-call/i.test(words)
}

/** The site path to link the call to action to: from the conversion URL, else from the conversion text. */
function conversionPath(conversion, facts) {
  try {
    const path = new URL(String(facts?.conversion_url || '')).pathname
    if (path && path !== '/') return path
  } catch {
    // not a full URL; fall back to the conversion text
  }
  return /(\/[a-z0-9-]+\/)/i.exec(String(conversion || ''))?.[1] || ''
}

/**
 * CTA wording for the writer, by the brief's tier.
 * Companies that sell a consultation keep the free-consultation wording. Any
 * other company gets its own call to action from Brand Facts (conversion_action
 * and conversion_url), so a shop is never told to offer a consultation.
 */
export function ctaAngleFor(cta, conversion, facts = {}) {
  const path = conversionPath(conversion, facts)
  const action = String(facts?.conversion_action || '').trim().replace(/\.$/, '')
  if (action && !sellsConsultation(conversion, facts)) {
    const how = path ? `, linked once as a markdown link to ${path} with words as the link text` : ''
    if (cta?.primary === 'consultation') return `Invite the reader to take the next step: ${action}${how}.`
    if (cta?.primary === 'tool') return `Offer the next step as a practical option for readers facing this problem: ${action}${how}; keep it low-pressure.`
    return `Close with a light mention of the next step for readers who want it: ${action}${how}; no hard sell.`
  }
  const legacyPath = /(\/[a-z0-9-]+\/)/i.exec(String(conversion || ''))?.[1]
  const how = legacyPath ? `, linked once as a markdown link to ${legacyPath} with words as the link text (e.g. [book a free consultation](${legacyPath}))` : ''
  if (cta?.primary === 'consultation') return `Invite the reader to book a free 30-minute consultation${how}.`
  if (cta?.primary === 'tool') return `Offer a free consultation as the practical next step for readers facing this problem${how}; keep it low-pressure.`
  return `Close with a light mention that readers who want help can book a free consultation${how}; no hard sell.`
}
