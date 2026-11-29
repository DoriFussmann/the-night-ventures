// Fan-Out Engine: Baseline versus a later Run. Everything here is counted from the two Runs' measurements.
// The prompts of a Scenario are frozen, so the same questions are compared before and after.

import { FORMS } from './core.js'
import { byPersona, kindOfResult } from './results.js'
import { share, verdict } from './score.js'

const list = (v) => (Array.isArray(v) ? v : [])

const line = (label, before, now, points) => (before && now ? { label, before, now, ...verdict(before, now, points) } : null)

/**
 * The comparison between two scored Runs (as the score action returns them):
 * 1. did the score move, 2. did each prompt move (with the actions done in between), 3. what changed around us.
 * `actions` are the company's actions: those marked done between the two Runs are listed under the prompts
 * that led to them. `points` is the Real move threshold.
 */
export function compareRuns(before, now, { actions = [], points = 15 } = {}) {
  const a = before.score
  const b = now.score
  const own = a.own && b.own
  // A split by prompt type says something only when the answers are of more than one type. Prompts written from
  // personas are all of one type, so there is no split for them.
  const types = FORMS.filter((f) => a.own?.byType?.[f] || b.own?.byType?.[f])
  const scores = own
    ? [
        line('Mentioned', a.own.mentioned, b.own.mentioned, points),
        line('First named', a.own.first, b.own.first, points),
        line('Recommended', a.own.recommended, b.own.recommended, points),
        ...(types.length > 1 ? types.map((f) => line(`Mentioned, ${f} prompts`, a.own.byType[f], b.own.byType[f], points)) : []),
      ].filter(Boolean)
    : []
  const brands = list(b.brands)
    .map((nb) => {
      const ob = list(a.brands).find((x) => x.id === nb.id)
      return ob ? { id: nb.id, name: nb.name, own: nb.own, rankBefore: ob.mentioned.x ? ob.rank : null, rankNow: nb.mentioned.x ? nb.rank : null, ...verdict(ob.mentioned, nb.mentioned, points), before: ob.mentioned, now: nb.mentioned } : null
    })
    .filter(Boolean)
  const rivals = brands.filter((x) => !x.own)
  const ownRow = brands.find((x) => x.own) || null
  // If everyone moved the same way, the cause is probably ChatGPT, not us.
  const movedRivals = rivals.filter((x) => x.real)
  const active = rivals.filter((x) => x.before.x || x.now.x)
  const together = Boolean(ownRow?.real) && active.length >= 2 && movedRivals.filter((x) => Math.sign(x.change) === Math.sign(ownRow.change)).length >= Math.ceil(active.length / 2)
  const modelChanged = Boolean(a.model && b.model && a.model !== b.model)

  // Actions done after the earlier Run started and before the later one: what was changed in between.
  const from = new Date(before.started_at).getTime()
  const to = new Date(now.started_at).getTime()
  const done = list(actions).filter((x) => x.status === 'done' && x.done_at && new Date(x.done_at).getTime() >= from && new Date(x.done_at).getTime() < to)
  const old = Object.fromEntries(list(before.prompts).map((p) => [p.promptId, p]))
  const prompts = list(now.prompts)
    .filter((p) => old[p.promptId])
    .map((p) => {
      const was = old[p.promptId]
      const x = share(was.own?.x ?? 0, was.runs)
      const y = share(p.own?.x ?? 0, p.runs)
      return {
        promptId: p.promptId,
        label: p.label,
        text: p.text,
        before: { verdict: was.verdict, kind: kindOfResult(was), named: x, rank: was.own?.rank ?? null, leader: was.above[0]?.name || '' },
        now: { verdict: p.verdict, kind: kindOfResult(p), named: y, rank: p.own?.rank ?? null, leader: p.above[0]?.name || '' },
        ...verdict(x, y, points),
        // A prompt's (or persona's) answers are a small sample: its own move is real only when it clears the same bar.
        done: done.filter((d) => list(d.evidence).some((e) => e.prompt_id === p.promptId)).map((d) => ({ id: d.id, type: d.type, title: d.title, done_at: d.done_at })),
      }
    })

  const around = {
    rose: rivals.filter((x) => x.real && x.change > 0).map((x) => ({ name: x.name, change: x.change, now: x.now.pct })),
    fell: rivals.filter((x) => x.real && x.change < 0).map((x) => ({ name: x.name, change: x.change, now: x.now.pct })),
    // Prompts the company led and no longer leads, and the other way round.
    lost: prompts.filter((p) => p.before.kind === 'first' && p.now.kind === 'gap').map((p) => ({ label: p.label, leader: p.now.leader })),
    won: prompts.filter((p) => p.before.kind === 'gap' && p.now.kind === 'first').map((p) => ({ label: p.label })),
  }
  return {
    scores,
    rank: ownRow ? { before: ownRow.rankBefore, now: ownRow.rankNow, of: list(b.brands).length } : null,
    brands,
    modelChanged,
    models: { before: a.model, now: b.model },
    together,
    prompts,
    // What a row of `prompts` is: a persona (its prompts read together) or one prompt.
    unit: byPersona(now.prompts) ? 'persona' : 'prompt',
    around,
    points,
    runs: { before: a.runs, now: b.runs },
  }
}

/** Is a Scenario due for its re-run? Its latest Run ended more than `days` ago (the reminder shows in the tool only). */
export function dueForRerun(lastRunAt, days = 30, today = new Date()) {
  if (!lastRunAt) return false
  return (today.getTime() - new Date(lastRunAt).getTime()) / 86_400_000 >= days
}
