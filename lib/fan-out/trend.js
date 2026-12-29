// The % Named chart's views (2026-12-28): whose answers a bar is of. Pure; used by the page and tested.

import { margin } from './score.js'

/** The engines of the chart, in the order they are asked. */
export const CHART_ENGINES = [
  { key: 'chatgpt', label: 'ChatGPT' },
  { key: 'gemini', label: 'Gemini' },
  { key: 'ai_mode', label: 'Google AI Mode' },
]
/** The views the switch offers. */
export const CHART_VIEWS = [{ key: 'all', label: 'All, average' }, ...CHART_ENGINES]

/**
 * What a Run shows in a view. One engine: its own share of answers naming the company, or null when the Run did
 * not ask it. "all": the plain average of the shares of the engines the Run asked (each engine weighs the same,
 * however many answers it gave), with the engines it is of; `x` and `n` are the answers of all of them and the
 * margin is of those. The average exists only on the chart: every other number is one engine's.
 * @param {string} view a key of CHART_VIEWS
 * @param {Record<string, { x: number, n: number, pct: number, margin: number }>} shares by engine
 */
export function viewValue(view, shares) {
  if (view !== 'all') return shares?.[view] || null
  const of = CHART_ENGINES.filter((e) => shares?.[e.key]?.n > 0)
  if (!of.length) return null
  const x = of.reduce((s, e) => s + shares[e.key].x, 0)
  const n = of.reduce((s, e) => s + shares[e.key].n, 0)
  return { pct: Math.round(of.reduce((s, e) => s + shares[e.key].pct, 0) / of.length), x, n, margin: margin(x, n), engines: of.map((e) => e.key) }
}

/** True when two values of the "all" view are of the same engines: only then is one a move from the other. */
export const sameEngines = (a, b) => !a?.engines || !b?.engines || a.engines.join() === b.engines.join()
