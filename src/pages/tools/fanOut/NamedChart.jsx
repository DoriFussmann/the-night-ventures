import React, { useState } from "react";
import { verdict } from "../../../../lib/fan-out/score.js";
import { runName as baseName } from "./Score";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

/**
 * The one number of a Scenario: % Named, the share of ChatGPT's answers that name the company, for the Baseline and
 * every later Run on the page (the score's "Mentioned"). One bar a Run; the latest is the headline, with its change
 * from the Baseline and whether that change is a real move or within noise. A mini run (every prompt once) is drawn
 * in its place in time as a dashed, hollow bar: seen, and never the headline, the Baseline or part of the move.
 */
export default function NamedChart({ score, baselineId, onResults }) {
  const runName = (run) => (run.id === baselineId ? "Baseline" : baseName(run));
  const [hover, setHover] = useState("");
  const runs = (score?.runs || []).filter((r) => r.score?.runs > 0);
  if (!score) return <p className="text-xs text-muted-foreground">Loading the results…</p>;
  if (!runs.length) return <p className="text-xs text-muted-foreground">No Run yet. The chart starts with the Baseline, the first Run of this Scenario.</p>;
  if (!score.hasOwnBrand) return <p className="text-xs text-muted-foreground">Mark the company&apos;s own brand in AEO Playbook › Prompt Tests to see % Named.</p>;
  const rows = runs.map((r) => ({ run: r, mini: Boolean(r.mini), value: r.score.own?.mentioned || { pct: 0, margin: 0, x: 0, n: r.score.runs }, baseline: r.id === baselineId }));
  // The headline, the Baseline and the move are of full Runs: a mini run (one answer a prompt) is shown, not measured
  // against. With only mini runs so far, the latest of them is the headline, named as one.
  const full = rows.filter((r) => !r.mini);
  const measured = full.length ? full : rows;
  const base = measured.find((r) => r.baseline) || measured[0];
  const latest = measured[measured.length - 1];
  const minis = rows.filter((r) => r.mini);
  const move = latest !== base ? verdict(base.value, latest.value, score.realMove || 15) : null;
  const leader = latest.run.score.leader;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <div>
          <p className="text-xs text-muted-foreground">% Named · {runName(latest.run)}{latest.run.status === "running" ? " (running)" : ""}</p>
          <p className="mt-1 text-4xl font-medium tabular-nums leading-none text-foreground">{latest.value.pct}<span className="text-xl">%</span></p>
          <p className="mt-1 text-xs text-muted-foreground">named in {latest.value.x} of {latest.value.n} answers · ±{latest.value.margin}</p>
        </div>
        {move && (
          <div className="text-xs">
            <p className={`text-base font-medium tabular-nums ${move.real ? (move.change > 0 ? "text-emerald-700" : "text-red-700") : "text-foreground"}`}>{move.change > 0 ? "+" : ""}{move.change} pts</p>
            <p className="text-muted-foreground">vs Baseline ({base.value.pct}%) · {move.real ? "a real move" : `within noise (needs ${move.bar} pts)`}</p>
          </div>
        )}
        {leader && !leader.own && <p className="text-xs text-muted-foreground">Named most in {runName(latest.run)}: {leader.name}, {leader.pct}%</p>}
        {onResults && <button type="button" className="ml-auto text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={onResults}>All the results (step 5)</button>}
      </div>

      <div className="max-w-2xl">
        <div className="relative flex h-40 items-end gap-3 border-b border-border pl-8" role="group" aria-label={`% Named by Run: ${rows.map((r) => `${runName(r.run)} ${r.value.pct}%`).join(", ")}`}>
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
            return (
              <div key={r.run.id} className="relative flex h-full max-w-[5rem] flex-1 flex-col items-center justify-end" onMouseEnter={() => setHover(r.run.id)} onMouseLeave={() => setHover("")} onFocus={() => setHover(r.run.id)} onBlur={() => setHover("")} tabIndex={0}>
                {(label || active) && <span className="mb-1 text-xs font-medium tabular-nums text-foreground">{r.value.pct}%</span>}
                <div
                  className={`w-full max-w-[2.5rem] rounded-t ${r.mini ? "border border-b-0 border-dashed border-emerald-600 bg-emerald-600/10" : r === latest ? "bg-emerald-600" : "bg-emerald-600/45"} ${active ? "ring-2 ring-emerald-600/30" : ""}`}
                  style={{ height: `${Math.max(r.value.pct, 0.75) * 0.8}%` }}
                />
                {active && (
                  <div className="absolute bottom-full z-10 mb-1 w-44 rounded-md border border-border bg-popover px-2.5 py-2 text-xs shadow-md">
                    <p className="font-medium text-foreground">{runName(r.run)} · {day(r.run.started_at)}</p>
                    <p className="text-muted-foreground">{r.value.pct}% named (±{r.value.margin})</p>
                    <p className="text-muted-foreground">{r.value.x} of {r.value.n} answers</p>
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
            </div>
          ))}
        </div>
        {minis.length > 0 && full.length > 0 && (
          <p className="pl-8 pt-2 text-[11px] text-muted-foreground">
            <span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm border border-dashed border-emerald-600 bg-emerald-600/10 align-middle" />
            Dashed: a mini run, each prompt once (±{minis[minis.length - 1].value.margin}). Shown in its place in time; the headline and the change from the Baseline are of full Runs.
          </p>
        )}
      </div>
    </div>
  );
}
