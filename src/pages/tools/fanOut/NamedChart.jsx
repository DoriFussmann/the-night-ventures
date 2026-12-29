import React, { useEffect, useMemo, useState } from "react";
import { verdict } from "../../../../lib/fan-out/score.js";
import { CHART_ENGINES, CHART_VIEWS, sameEngines, viewValue } from "../../../../lib/fan-out/trend.js";
import { engineTrend } from "./api";
import { runName as baseName } from "./Score";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

const ENGINES = CHART_ENGINES;
const VIEWS = CHART_VIEWS;
/**
 * The kinds of Run on the chart, each with its own colour. A standard Run asks every prompt several times and is
 * what the Scenario is measured by; the Baseline is the standard Run every later one is compared with; a mini run
 * asks every prompt once.
 */
const KINDS = {
  baseline: { label: "Baseline", what: "The standard Run every later Run is compared with.", bar: "bg-slate-600", swatch: "bg-slate-600" },
  run: { label: "Standard run", what: "Every prompt asked several times: what the Scenario is measured by.", bar: "bg-emerald-600", swatch: "bg-emerald-600" },
  mini: { label: "Mini run", what: "Every prompt asked once: a quick look, not a measurement.", bar: "border border-b-0 border-dashed border-amber-600 bg-amber-400/50", swatch: "border border-dashed border-amber-600 bg-amber-400/50" },
};
const kindOf = (r) => (r.mini ? "mini" : r.baseline ? "baseline" : "run");
const LABEL = Object.fromEntries(VIEWS.map((v) => [v.key, v.label]));
const STORE = "tnv.fanout.namedChart.view";

const stored = () => {
  try {
    const v = window.localStorage.getItem(STORE);
    return VIEWS.some((x) => x.key === v) ? v : "chatgpt";
  } catch {
    return "chatgpt";
  }
};

/**
 * The one number of a Scenario: % Named, the share of answers that name the company, for the Baseline and every
 * later Run on the page. One bar a Run; the latest is the headline, with its change from the first Run measured
 * the same way and whether that change is a real move or within noise. A switch picks whose answers: ChatGPT's
 * (the score's "Mentioned", and the number the rest of the page works from), Gemini's, Google AI Mode's, or the
 * average of the engines a Run asked. A mini run (every prompt once) is drawn in its place in time as a dashed,
 * hollow bar: seen, and never the headline, the Baseline or part of the move.
 */
export default function NamedChart({ score, baselineId, companyId, situationId, tick = 0, onResults }) {
  const runName = (run) => (run.id === baselineId ? "Baseline" : baseName(run));
  const [hover, setHover] = useState("");
  const [view, setView] = useState(stored);
  const [trend, setTrend] = useState(null);
  const pick = (v) => {
    setView(v);
    try { window.localStorage.setItem(STORE, v); } catch { /* the choice is then for this visit only */ }
  };
  // Every Run with answers of ChatGPT, and every Run that asked other engines only (its bars are in their views).
  const runs = useMemo(() => (score?.runs || []).filter((r) => r.score?.runs > 0 || (Array.isArray(r.engines) && !r.engines.includes("chatgpt"))), [score]);
  const ids = runs.map((r) => r.id).join(",");

  // The other engines' shares, Run by Run. ChatGPT's comes with the score.
  useEffect(() => {
    if (!companyId || !situationId || !ids) return undefined;
    let off = false;
    engineTrend(companyId, situationId, ids.split(","))
      .then((d) => { if (!off) setTrend(d?.runs || {}); })
      // A failed read keeps what was read before: the engines do not vanish from the chart.
      .catch(() => { if (!off) setTrend((t) => t || {}); });
    return () => { off = true; };
  }, [companyId, situationId, ids, tick]);

  if (!score) return <p className="text-xs text-muted-foreground">Loading the results…</p>;
  if (!runs.length) return <p className="text-xs text-muted-foreground">No Run yet. The chart starts with the Baseline, the first Run of this Scenario.</p>;
  if (!score.hasOwnBrand) return <p className="text-xs text-muted-foreground">Mark the company&apos;s own brand in AEO Playbook › Prompt Tests to see % Named.</p>;

  const sharesOf = (r) => ({ ...(r.score.runs > 0 ? { chatgpt: r.score.own?.mentioned || { pct: 0, margin: 0, x: 0, n: r.score.runs } } : {}), ...(trend?.[r.id] || {}) });
  const switcher = (
    <div className="inline-flex flex-wrap rounded-md border border-border p-0.5 text-xs" role="group" aria-label="Whose answers the chart shows">
      {VIEWS.map((v) => (
        <button key={v.key} type="button" aria-pressed={view === v.key} onClick={() => pick(v.key)} className={`rounded px-2.5 py-1 ${view === v.key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"}`}>
          {v.label}
        </button>
      ))}
    </div>
  );
  const waiting = view !== "chatgpt" && trend === null;
  const rows = waiting ? [] : runs.map((r) => ({ run: r, mini: Boolean(r.mini), shares: sharesOf(r), value: viewValue(view, sharesOf(r)), baseline: r.id === baselineId })).filter((r) => r.value);
  if (!rows.length) {
    return (
      <div className="space-y-3">
        {switcher}
        <p className="text-xs text-muted-foreground">{waiting ? "Loading the engines…" : `No Run of this Scenario has asked ${LABEL[view]} yet. A Run made from now on asks it; an earlier Run can be asked from its card in step 5.`}</p>
      </div>
    );
  }

  // The headline, the Baseline and the move are of full Runs: a mini run (one answer a prompt) is shown, not measured
  // against. With only mini runs so far, the latest of them is the headline, named as one.
  const full = rows.filter((r) => !r.mini);
  const measured = full.length ? full : rows;
  const base = measured.find((r) => r.baseline) || measured[0];
  const latest = measured[measured.length - 1];
  const minis = rows.filter((r) => r.mini);
  // An average is compared only with an average of the same engines: 91% of ChatGPT alone against the average of
  // three engines is not a move.
  const move = latest !== base && sameEngines(base.value, latest.value) ? verdict(base.value, latest.value, score.realMove || 15) : null;
  const leader = view === "chatgpt" ? latest.run.score.leader : null;
  const most = view === "all" ? Math.max(...rows.map((r) => r.value.engines.length)) : 0;
  const partial = (r) => view === "all" && r.value.engines.length < most;
  const enginesOf = (r) => r.value.engines.map((e) => LABEL[e]).join(", ");
  return (
    <div className="space-y-4">
      {switcher}
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div>
          <p className="text-xs text-muted-foreground">% Named · {LABEL[view]} · {runName(latest.run)}{latest.run.status === "running" ? " (running)" : ""}</p>
          <p className="mt-1 text-4xl font-medium tabular-nums leading-none text-foreground">{latest.value.pct}<span className="text-xl">%</span></p>
          <p className="mt-1 text-xs text-muted-foreground">
            {view === "all" ? `average of ${latest.value.engines.length} engine${latest.value.engines.length === 1 ? "" : "s"} (${enginesOf(latest)}) · ${latest.value.x} of ${latest.value.n} answers` : `named in ${latest.value.x} of ${latest.value.n} answers`} · ±{latest.value.margin}
          </p>
        </div>
        {move && (
          <div className="text-xs">
            <p className={`text-base font-medium tabular-nums ${move.real ? (move.change > 0 ? "text-emerald-700" : "text-red-700") : "text-foreground"}`}>{move.change > 0 ? "+" : ""}{move.change} pts</p>
            <p className="text-muted-foreground">vs {runName(base.run)} ({base.value.pct}%) · {move.real ? "a real move" : `within noise (needs ${move.bar} pts)`}</p>
          </div>
        )}
        {latest !== base && !move && <p className="max-w-xs text-xs text-muted-foreground">Not compared with {runName(base.run)}: the two averages are of different engines ({runName(base.run)}: {enginesOf(base)}; {runName(latest.run)}: {enginesOf(latest)}).</p>}
        {leader && !leader.own && <p className="text-xs text-muted-foreground">Named most in {runName(latest.run)}: {leader.name}, {leader.pct}%</p>}
        {onResults && <button type="button" className="ml-auto text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={onResults}>All the results (step 5)</button>}
      </div>

      <div className="max-w-2xl">
        <div className="relative flex h-40 items-end gap-3 border-b border-border pl-8" role="group" aria-label={`% Named, ${LABEL[view]}, by Run: ${rows.map((r) => `${runName(r.run)} ${r.value.pct}%`).join(", ")}`}>
          {/* Recessive grid: 0, 50 and 100%. */}
          {[0, 50, 100].map((g) => (
            <div key={g} className="pointer-events-none absolute left-0 right-0 flex items-center" style={{ bottom: `${g * 0.8}%`, transform: "translateY(50%)" }}>
              <span className="w-7 pr-1 text-right text-[10px] tabular-nums text-muted-foreground">{g}%</span>
              <span className="h-px flex-1 bg-border/60" />
            </div>
          ))}
          {rows.map((r) => {
            const label = r === base || r === latest;
            const active = hover === r.run.id;
            // One colour a kind of Run (KINDS); among standard Runs the latest is the full tone. A Run that asked
            // fewer engines than the fullest one ("All, average") is fainter, whatever its kind.
            const tone = `${KINDS[kindOf(r)].bar}${kindOf(r) === "run" && r !== latest ? " opacity-60" : ""}${partial(r) ? " opacity-40" : ""}`;
            return (
              <div key={r.run.id} className="relative flex h-full max-w-[5rem] flex-1 flex-col items-center justify-end" onMouseEnter={() => setHover(r.run.id)} onMouseLeave={() => setHover("")} onFocus={() => setHover(r.run.id)} onBlur={() => setHover("")} tabIndex={0}>
                {/* Every bar carries its number; the Baseline and the latest Run in the stronger weight. */}
                <span className={`mb-1 text-xs tabular-nums ${label || active ? "font-medium text-foreground" : "text-muted-foreground"}`}>{r.value.pct}%</span>
                <div className={`w-full max-w-[2.5rem] rounded-t ${tone} ${active ? "ring-2 ring-foreground/20" : ""}`} style={{ height: `${Math.max(r.value.pct, 0.75) * 0.8}%` }} />
                {active && (
                  <div className="absolute bottom-full z-10 mb-1 w-52 rounded-md border border-border bg-popover px-2.5 py-2 text-xs shadow-md">
                    <p className="font-medium text-foreground">{runName(r.run)} · {day(r.run.started_at)}</p>
                    <p className="text-muted-foreground">{LABEL[view]}: {r.value.pct}% named (±{r.value.margin})</p>
                    <p className="text-muted-foreground">{r.value.x} of {r.value.n} answers</p>
                    {view === "all" && ENGINES.filter((e) => r.shares[e.key]).map((e) => <p key={e.key} className="text-muted-foreground">{e.label}: {r.shares[e.key].pct}% ({r.shares[e.key].x} of {r.shares[e.key].n})</p>)}
                    {partial(r) && <p className="mt-1 text-muted-foreground">Asked {r.value.engines.length} of {most} engines: not comparable with the fuller Runs.</p>}
                    {r.mini && <p className="mt-1 text-muted-foreground">Each prompt once: a quick look, not a measurement.</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex gap-3 pl-8 pt-1">
          {rows.map((r) => (
            <div key={r.run.id} className="max-w-[5rem] flex-1 text-center text-[11px] leading-tight text-muted-foreground">
              <span className={r === latest ? "text-foreground" : ""}>{runName(r.run)}</span>
              <span className="block">{day(r.run.started_at)}</span>
              {view === "all" && <span className="block">{r.value.engines.length} of {ENGINES.length}</span>}
            </div>
          ))}
        </div>
        {view === "all" && (
          <p className="pl-8 pt-2 text-[11px] text-muted-foreground">
            The average of the engines each Run asked, every engine weighing the same; under each bar, how many of the {ENGINES.length} it asked. Fainter bars asked fewer engines than the fullest Run. The average is shown here only: results, actions and the scale stay one engine at a time.
          </p>
        )}
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-8 pt-2 text-[11px] text-muted-foreground">
          {Object.entries(KINDS).filter(([k]) => rows.some((r) => kindOf(r) === k)).map(([k, v]) => (
            <span key={k} title={v.what}><span className={`mr-1.5 inline-block h-2.5 w-2.5 rounded-sm align-middle ${v.swatch}`} />{v.label}</span>
          ))}
        </p>
        {minis.length > 0 && full.length > 0 && (
          <p className="pl-8 pt-1 text-[11px] text-muted-foreground">
            A mini run asks each prompt once (±{minis[minis.length - 1].value.margin}). It is shown in its place in time; the headline and the change are of standard Runs.
          </p>
        )}
      </div>
    </div>
  );
}
