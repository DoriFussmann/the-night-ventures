// The scale of a company's Scenarios: each one placed by the share of ChatGPT's answers that name the company in
// its latest finished Run (% Named), from the lowest to the highest, and a new Scenario written for a chosen spot
// between two of them. Pure: no database, no network.
import { DEFAULT_SETTINGS, INTENTS, cleanName, fill, parseJsonReply, scrubNames, situationInputs } from './core.js'

const list = (v) => (Array.isArray(v) ? v : [])
const str = (v) => (v == null ? '' : String(v)).trim()
const one = (v, max) => str(v).replace(/\s+/g, ' ').slice(0, max)

/** The Intents from the earliest moment to the latest. */
export const INTENT_ORDER = ['discovery', 'comparison', 'decision']

/** A spot is chosen in broad strokes: the scale moves in steps of this many points. */
export const SCALE_STEP = 5

/** Two neighbors closer than this leave no room for a Scenario between them. */
export const MIN_GAP = 10

/** A whole percentage between 0 and 100, on the steps of the scale; null when it is not a number. */
export function snapTarget(v) {
  const n = typeof v === 'string' && !v.trim() ? NaN : Number(v)
  if (v == null || !Number.isFinite(n)) return null
  return Math.max(0, Math.min(100, Math.round(n / SCALE_STEP) * SCALE_STEP))
}

/** Where a new Scenario was aimed, as kept with it (`details.scale`); null when it was not written for a spot. */
export function aimOfScenario(s) {
  const a = s?.scale || s?.details?.scale
  const target = snapTarget(a?.target)
  if (!a || target == null) return null
  const side = (x) => (x && str(x.code) ? { code: str(x.code), pct: Number(x.pct) || 0 } : null)
  return { target, lower: side(a.lower), upper: side(a.upper) }
}

/**
 * Every Scenario of a company on the scale.
 * @param scenarios rows of `fo_situations`
 * @param scores    situation id -> { x, n, pct, margin, seq, at }: the company's "Mentioned" share in the latest finished Run
 * @returns points (measured, lowest first; ties by code) and unplaced (no finished Run with enough answers yet)
 */
export function scalePoints(scenarios, scores = {}) {
  const points = []
  const unplaced = []
  for (const s of list(scenarios)) {
    const base = { id: s.id, code: str(s.code), title: cleanName(s.title), intent: INTENTS[s.intent] ? s.intent : '', aim: aimOfScenario(s) }
    const m = scores[s.id]
    if (m && Number(m.n) > 0) points.push({ ...base, x: Number(m.x) || 0, n: Number(m.n), pct: Number(m.pct) || 0, margin: Number(m.margin) || 0, seq: m.seq || 0, at: m.at || '' })
    else unplaced.push(base)
  }
  const byCode = (a, b) => a.code.localeCompare(b.code)
  return { points: points.sort((a, b) => a.pct - b.pct || byCode(a, b)), unplaced: unplaced.sort(byCode) }
}

/** The part of the scale a new Scenario can be aimed at: between the lowest and the highest measured one. */
export function openRange(points) {
  const p = list(points)
  if (p.length < 2) return null
  const lo = p[0].pct
  const hi = p[p.length - 1].pct
  return hi - lo >= MIN_GAP ? { lo, hi } : null
}

/**
 * A spot on the scale: its two neighbors and how close it is to each.
 * `spot` is 'low' (in the third nearest the lower neighbor), 'mid' or 'high'.
 * Null when the target is not strictly between two measured Scenarios that are far enough apart.
 */
export function aimAt(points, target) {
  const t = snapTarget(target)
  const p = list(points)
  if (t == null || p.length < 2) return null
  // The nearest measured Scenario on each side. One exactly on the target is the lower neighbor.
  const below = p.filter((x) => x.pct <= t)
  const above = p.filter((x) => x.pct > t)
  const lower = below[below.length - 1]
  const upper = above[0]
  if (!lower || !upper || upper.pct - lower.pct < MIN_GAP || t <= lower.pct) return null
  const share = (t - lower.pct) / (upper.pct - lower.pct)
  return { target: t, lower, upper, spot: share < 1 / 3 ? 'low' : share > 2 / 3 ? 'high' : 'mid' }
}

/** The target a click on the scale means: snapped to the steps, kept strictly inside the gap it fell in. */
export function targetIn(points, pct) {
  const p = list(points)
  const range = openRange(p)
  const n = Number(pct)
  if (!range || !Number.isFinite(n)) return null
  const raw = Math.max(range.lo, Math.min(range.hi, n))
  // The gap the click fell in: the last measured Scenario at or below it and the first one above.
  let i = 0
  while (i < p.length - 2 && p[i + 1].pct <= raw) i += 1
  const lo = p[i].pct
  const hi = p[i + 1].pct
  if (hi - lo < MIN_GAP) return null
  const first = Math.floor(lo / SCALE_STEP) * SCALE_STEP + SCALE_STEP
  const last = Math.ceil(hi / SCALE_STEP) * SCALE_STEP - SCALE_STEP
  if (first > last) return null
  return Math.max(first, Math.min(last, snapTarget(raw)))
}

const SPOT_TEXT = {
  low: 'That is close to the LOWER neighbor: start from the lower neighbor and move ONE lever toward the upper one.',
  mid: 'That is about halfway: start from either neighbor and move about half of the levers.',
  high: 'That is close to the UPPER neighbor: start from the upper neighbor and move ONE lever toward the lower one.',
}

const neighborText = (s, names) => {
  const inp = situationInputs(s)
  const intent = INTENTS[inp.intent]?.label || 'not set'
  return [`${s.code} · named in ${s.x} of ${s.n} answers (${s.pct}%)`, `Intent: ${intent}`, `Situation: ${scrubNames(inp.description, names).replace(/\s+/g, ' ').slice(0, 2000) || '(empty)'}`].join('\n')
}

/**
 * The request that writes a Situation for a spot between two measured Scenarios. The neighbors are the rows of
 * `fo_situations` with their share (`x`, `n`, `pct`). No brand name goes in: it is written from the two Situations
 * only, like the personas and the prompts.
 */
export function buildBetweenPrompt({ aim, bank = [], settings = DEFAULT_SETTINGS, names = [] }) {
  const rows = list(bank).map((s) => {
    const inp = situationInputs(s)
    return `${s.code} · ${scrubNames(cleanName(s.title), names) || '(no name)'} · ${INTENTS[inp.intent]?.label || 'earlier format'} · ${scrubNames(inp.description, names).replace(/\s+/g, ' ').slice(0, 500) || '(empty)'}`
  })
  return fill(settings.prompt_between, {
    lower: neighborText(aim.lower, names),
    upper: neighborText(aim.upper, names),
    target: String(aim.target),
    spot: SPOT_TEXT[aim.spot] || SPOT_TEXT.mid,
    intents: INTENT_ORDER.map((k, i) => `${i + 1}. ${k} (${INTENTS[k].label}): ${INTENTS[k].rule}`).join('\n'),
    bank: rows.length ? rows.join('\n') : '(nothing else)',
  })
}

/**
 * The reply, checked: a Situation text, an Intent that is one of the neighbors' or between theirs (else the nearer
 * neighbor's), the levers found and the ones moved. Brand names are taken out of every text. Throws when there is
 * no usable Situation.
 * @param {string} text
 * @param {{ aim?: any, names?: string[] }} [opts]
 */
export function parseBetween(text, { aim, names = [] } = {}) {
  const p = parseJsonReply(text)
  const clean = (v, max) => scrubNames(one(v, max), names)
  const description = scrubNames(str(p.description).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n'), names).slice(0, 4000)
  if (description.split(/\s+/).filter(Boolean).length < 12) throw new Error('The reply carried no Situation.')
  const near = aim?.spot === 'high' ? aim?.upper : aim?.lower
  const bounds = [aim?.lower, aim?.upper].map((s) => INTENT_ORDER.indexOf(situationInputs(s).intent)).filter((i) => i >= 0)
  let at = INTENT_ORDER.indexOf(str(p.intent).toLowerCase())
  let intentFixed = false
  if (bounds.length) {
    const lo = Math.min(...bounds)
    const hi = Math.max(...bounds)
    if (at < lo || at > hi) {
      const nearAt = INTENT_ORDER.indexOf(situationInputs(near).intent)
      at = nearAt >= 0 ? nearAt : at < lo ? lo : hi
      intentFixed = true
    }
  }
  if (at < 0) throw new Error('The reply carried no Intent.')
  const levers = list(p.levers)
    .map((l) => ({ lever: clean(l?.lever, 80), lower: clean(l?.lower, 200), upper: clean(l?.upper, 200) }))
    .filter((l, i, all) => l.lever && all.findIndex((o) => o.lever === l.lever) === i)
    .slice(0, 8)
  const moved = [...new Set(list(p.moved).map((m) => clean(m, 200)).filter(Boolean))].slice(0, 8)
  return { description, intent: INTENT_ORDER[at], intentFixed, levers, moved, why: clean(p.why, 300) }
}

/** What is kept with a Scenario written for a spot (`fo_situations.details.scale`). */
export function aimRecord(aim, written, at) {
  const side = (s) => ({ code: s.code, pct: s.pct })
  return { target: aim.target, lower: side(aim.lower), upper: side(aim.upper), moved: list(written?.moved), why: str(written?.why), at }
}

/**
 * Labels on a strip must not sit on top of each other: each point gets a row (0 = nearest the line), a point
 * closer than `near` points to the last one on a row moving to the next row.
 */
export function labelRows(points, near = 9, maxRows = 3) {
  const last = []
  return list(points).map((p) => {
    let row = 0
    while (row < maxRows - 1 && last[row] != null && p.pct - last[row] < near) row += 1
    last[row] = p.pct
    return row
  })
}
