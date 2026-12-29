import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PERSONA_BY_KEY } from "../../../../lib/fan-out/core.js";
import { engineStatus, engineSummary } from "./api";
import { askEngine } from "./geminiLoop";

const ENGINE = "ai_mode";
const of = (n, total) => `${n} of ${total}`;
const th = "py-1.5 pr-3 font-normal";
const td = "py-1.5 pr-3 align-top";

/**
 * Google AI Mode in a Run: the same prompts and run numbers typed into AI Mode (the AI answer tab of Google
 * Search): who is named, what is cited. Its capture has no searches, so there are no likely searches, no Google
 * checks and no diagnosis: counts only, its own number beside the other engines'. The tab drives it.
 */
export default function AiModeRun({ companyId, runId, disabled, tick = 0, onAsked }) {
  const [status, setStatus] = useState(null);
  const [summary, setSummary] = useState(null);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState("");
  const stop = useRef(false);

  const load = useCallback(async () => {
    const s = await engineStatus(companyId, runId, ENGINE);
    setStatus(s);
    if (s.started) setSummary(await engineSummary(companyId, runId, ENGINE));
    return s;
  }, [companyId, runId]);

  useEffect(() => {
    stop.current = false;
    load().catch((err) => setNote(err?.message || "Could not load Google AI Mode"));
    return () => { stop.current = true; };
    // `tick` moves when the page itself has just asked the engines for this Run: the card reads the result again.
  }, [load, tick]);

  const run = async () => {
    setRunning(true);
    setNote("");
    try {
      await askEngine(companyId, runId, ENGINE, { onStatus: setStatus, stopped: () => stop.current });
    } catch (err) {
      setNote(err?.message || "Google AI Mode stopped. Continue to pick it up.");
    } finally {
      // What was already asked and paid for is shown, whatever stopped the rest.
      await load().catch(() => {});
      setRunning(false);
      onAsked?.();
    }
  };

  if (!status) return note ? <p className="text-xs text-destructive">{note}</p> : null;
  const { captures } = status;
  const left = captures.left.length;
  const c = summary?.counts;
  const g = summary?.chatgpt;
  const own = summary?.own || "You";
  const rows = c ? [{ key: "", label: "All answers", ...c, gpt: g }, ...c.personas.map((p) => ({ ...p, key: p.persona || "other", label: PERSONA_BY_KEY[p.persona]?.label || p.persona || "Other prompts", gpt: g.personas.find((x) => x.persona === p.persona) }))] : [];
  const ownPages = summary?.ownPages || [];
  const otherPages = c ? c.pages.filter((p) => !p.own).slice(0, 8) : [];

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium text-foreground">Google AI Mode</h2>
        <span className="text-xs text-muted-foreground">The same prompts, typed into AI Mode, the AI answer tab of Google Search (US, English, not signed in).</span>
        {(left > 0 || !status.started) && captures.planned > 0 && (
          <Button size="sm" className="ml-auto" onClick={run} disabled={running || disabled}>
            {running ? <><Loader2 className="mr-1 h-3 w-3 animate-spin" /> Asking…</> : status.started ? "Continue" : `Ask Google AI Mode · ${captures.planned} answers, about $${Number(status.estCost).toFixed(2)}`}
          </Button>
        )}
      </div>
      {(running || (status.started && left > 0)) && (
        <p className="text-xs text-muted-foreground">
          Answers {of(captures.done, captures.planned)}
          {status.cost > 0 && <> · ${Number(status.cost).toFixed(2)} spent</>}
          {running && <> · keep this tab open</>}
        </p>
      )}
      {note && <p className="text-xs text-destructive">{note}</p>}
      {!running && status.started && left > 0 && (
        <p className="text-xs text-muted-foreground" title={captures.error || undefined}>
          {left} answer{left === 1 ? "" : "s"} could not be fetched. Continue tries {left === 1 ? "it" : "them"} again.
        </p>
      )}
      {!status.started && <p className="text-xs text-muted-foreground">Not asked for this Run. A Run made from now on asks it by itself.</p>}

      {c && c.answers > 0 && (
        <>
          <p className="text-sm text-foreground">
            <span className="font-medium">{own} named in {of(c.named, c.answers)} answers</span>
            <span className="text-muted-foreground"> · cited in {of(c.cited, c.answers)}</span>
            {g && g.answers > 0 && <span className="text-muted-foreground"> · ChatGPT, same Run: named in {of(g.named, g.answers)}</span>}
            {summary.baseline && (
              <span className="text-muted-foreground">
                {" "}· AI Mode baseline (Run {summary.baseline.seq}): {of(summary.baseline.named, summary.baseline.answers)}
                {summary.baseline.answers === c.answers && <>, {c.named - summary.baseline.named >= 0 ? "+" : ""}{c.named - summary.baseline.named} since</>}
              </span>
            )}
            {summary.isBaseline && <span className="text-muted-foreground"> · this Run is AI Mode's baseline for the Scenario</span>}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className={th}>Persona</th>
                  <th className={th}>Named</th>
                  <th className={th}>A page of yours cited</th>
                  <th className={th}>Most-named rival</th>
                  <th className={th}>Named · ChatGPT</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key || "all"} className={`border-b border-border/60 ${r.key ? "" : "font-medium"}`}>
                    <td className={td}>{r.label}</td>
                    <td className={td}>{of(r.named, r.answers)}</td>
                    <td className={td}>{of(r.cited, r.answers)}</td>
                    <td className={td}>{r.topRival ? `${r.topRival.name} · ${r.topRival.named}` : "None"}</td>
                    <td className={td}>{r.gpt?.answers ? of(r.gpt.named, r.gpt.answers) : "Not asked"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-4 text-xs sm:grid-cols-2">
            <div>
              <p className="mb-1 text-muted-foreground">Your pages it cited</p>
              {ownPages.length === 0 ? <p className="text-foreground">None.</p> : (
                <ul className="space-y-0.5">
                  {ownPages.map((p) => <li key={p.url} className="flex gap-2"><span className="w-6 shrink-0 tabular-nums text-muted-foreground">{p.answers}</span><a className="truncate text-foreground underline underline-offset-2" href={p.url} target="_blank" rel="noreferrer">{p.url.replace(/^https?:\/\/(www\.)?/, "")}</a></li>)}
                </ul>
              )}
            </div>
            <div>
              <p className="mb-1 text-muted-foreground">Other pages it cited most (answers)</p>
              {otherPages.length === 0 ? <p className="text-foreground">None.</p> : (
                <ul className="space-y-0.5">
                  {otherPages.map((p) => <li key={p.url} className="flex gap-2"><span className="w-6 shrink-0 tabular-nums text-muted-foreground">{p.answers}</span><a className="truncate text-foreground underline underline-offset-2" href={p.url} target="_blank" rel="noreferrer" title={p.title || undefined}>{p.url.replace(/^https?:\/\/(www\.)?/, "")}</a></li>)}
                </ul>
              )}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Named: the name is in the answer, counted the same way for every engine.
            {c.answers - c.sources > 0 && <> {c.answers - c.sources} answer{c.answers - c.sources === 1 ? "" : "s"} showed no sources.</>}
            {" "}AI Mode shows no searches, so there are no likely searches and no diagnosis here: counts only.
            {summary.mini && <> A mini run: one answer a prompt, a quick look.</>}
          </p>
        </>
      )}
    </section>
  );
}
