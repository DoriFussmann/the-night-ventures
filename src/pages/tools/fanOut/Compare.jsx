import React, { useState } from "react";
import { compareRuns } from "../../../../lib/fan-out/compare.js";
import { SummaryCard, runName } from "./Score";
import { RESULTS } from "../../../../lib/fan-out/results.js";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const signed = (n) => `${n > 0 ? "+" : ""}${n}`;

function Verdict({ real, good }) {
  if (!real) return <span className="rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">Within noise</span>;
  return <span className={`rounded border px-1.5 py-0.5 text-[11px] ${good ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-rose-300 bg-rose-50 text-rose-800"}`}>Real move</span>;
}

/**
 * Baseline versus the latest Run, in three parts: did the score move, did each prompt move (with what was
 * done in between), and what changed around us. Shown once a Scenario has a Baseline and a later Run.
 */
export default function CompareBlock({ data, baselineId, actions = [] }) {
  const [against, setAgainst] = useState("baseline");
  // Full Runs only: a mini run (one answer a prompt) is neither "now" nor "the Run before".
  const runs = (data?.runs || []).filter((r) => !r.legacy && !r.mini && r.status !== "running" && r.score.runs > 0).map((r) => ({ ...r, baseline: r.id === baselineId }));
  const now = runs[runs.length - 1];
  const baseline = runs.find((r) => r.baseline);
  const previous = runs[runs.length - 2];
  if (!now || !baseline || baseline.id === now.id) return null;
  const before = against === "previous" && previous ? previous : baseline;
  const c = compareRuns(before, now, { actions, points: data.realMove });
  const head = c.scores.slice(0, 3);
  // A row is a persona (its prompts read together) or, for earlier Scenarios, one prompt.
  const unit = c.unit === "persona" ? "persona" : "prompt";
  const Units = unit === "persona" ? "Personas" : "Prompts";
  return (
    <SummaryCard title="Did it move?">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">{runName(now)} ({day(now.started_at)}) versus</span>
        {previous && previous.id !== baseline.id ? (
          <select className="h-8 rounded-md border border-input bg-background px-2 text-xs" value={against} onChange={(e) => setAgainst(e.target.value)} aria-label="Compare with">
            <option value="baseline">the Baseline ({day(baseline.started_at)})</option>
            <option value="previous">the previous Run ({day(previous.started_at)})</option>
          </select>
        ) : (
          <span className="text-muted-foreground">the Baseline ({day(baseline.started_at)})</span>
        )}
      </div>

      {c.modelChanged && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">ChatGPT itself changed between these Runs ({c.models.before} then, {c.models.now} now). A score can move for that reason alone.</p>}
      {c.together && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">Most competitors moved the same way as you. When everyone moves together, the cause is probably ChatGPT, not your content.</p>}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[440px] text-left text-xs">
          <thead className="text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-1.5 pr-2 font-normal">1. Did the score move?</th>
              <th className="py-1.5 pr-2 font-normal">{against === "previous" && previous ? "Previous" : "Baseline"}</th>
              <th className="py-1.5 pr-2 font-normal">Now</th>
              <th className="py-1.5 pr-2 font-normal">Change</th>
              <th className="py-1.5 pr-2 font-normal">Verdict</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {c.scores.map((s, i) => (
              <tr key={s.label} className={`border-b border-border/60 ${i < head.length ? "text-foreground" : "text-muted-foreground"}`}>
                <td className="py-1.5 pr-2">{s.label}</td>
                <td className="py-1.5 pr-2">{s.before.pct}% <span className="text-muted-foreground">±{s.before.margin}</span></td>
                <td className="py-1.5 pr-2">{s.now.pct}% <span className="text-muted-foreground">±{s.now.margin}</span></td>
                <td className="py-1.5 pr-2">{signed(s.change)} points</td>
                <td className="py-1.5 pr-2"><Verdict real={s.real} good={s.change > 0} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {c.rank && <p className="text-xs text-foreground">Rank among tracked brands: {c.rank.before ? `number ${c.rank.before}` : "not named"} then, {c.rank.now ? `number ${c.rank.now}` : "not named"} now, of {c.rank.of}. <span className="text-muted-foreground">A change is a real move when it is at least {c.points} points and larger than the noise of the two Runs.{c.scores.length > 3 ? " Scores by prompt type come from fewer answers, so they need a bigger change." : ""}</span></p>}

      <div className="text-xs">
        <p className="font-medium text-foreground">2. Did each {unit} move?</p>
        {c.prompts.length === 0 ? (
          <p className="text-muted-foreground">The two Runs asked different prompts, so there is nothing to compare {unit} by {unit}.</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {c.prompts.map((p) => (
              <li key={p.promptId} className="rounded-md border border-border px-3 py-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-foreground">{p.label}</span>
                  <span className="min-w-0 flex-1 basis-60 truncate text-muted-foreground">{p.text}</span>
                  <span className="tabular-nums text-foreground">named in {p.before.named.x} of {p.before.named.n} then, {p.now.named.x} of {p.now.named.n} now</span>
                  <Verdict real={p.real} good={p.change > 0} />
                </div>
                {(p.before.kind !== p.now.kind || p.done.length > 0) && (
                  <p className="mt-0.5 text-muted-foreground">
                    {p.before.kind !== p.now.kind && <>{RESULTS[p.before.kind]} then, {RESULTS[p.now.kind].toLowerCase()} now{p.now.leader ? ` (${p.now.leader})` : ""}. </>}
                    {p.done.length > 0 && <>Done in between: {p.done.map((d) => `${d.title} (${day(d.done_at)})`).join(" · ")}.</>}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1 text-muted-foreground">One {unit} is a small sample, so only a large change counts as a real move. “Done in between” lists the manual changes marked done between the two Runs that came from that {unit}: a link between the two, not a proven cause.</p>
      </div>

      <div className="text-xs">
        <p className="font-medium text-foreground">3. What changed around us?</p>
        <ul className="mt-1 space-y-0.5 text-foreground">
          <li>{Units} where you are now named most: {c.around.won.length ? c.around.won.map((x) => x.label).join(" · ") : <span className="text-muted-foreground">none new</span>}</li>
          <li>{Units} where you no longer are: {c.around.lost.length ? c.around.lost.map((x) => `${x.label}${x.leader ? ` (now ${x.leader})` : ""}`).join(" · ") : <span className="text-muted-foreground">none</span>}</li>
          <li>Competitors that rose: {c.around.rose.length ? c.around.rose.map((x) => `${x.name} ${signed(x.change)} to ${x.now}%`).join(" · ") : <span className="text-muted-foreground">none by a real move</span>}</li>
          <li>Competitors that fell: {c.around.fell.length ? c.around.fell.map((x) => `${x.name} ${signed(x.change)} to ${x.now}%`).join(" · ") : <span className="text-muted-foreground">none by a real move</span>}</li>
        </ul>
      </div>
    </SummaryCard>
  );
}
