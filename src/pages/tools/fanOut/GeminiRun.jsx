import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PERSONA_BY_KEY } from "../../../../lib/fan-out/core.js";
import { engineStatus, engineStep, engineSummary } from "./api";

const of = (n, total) => `${n} of ${total}`;
const th = "py-1.5 pr-3 font-normal";
const td = "py-1.5 pr-3 align-top";

/**
 * Gemini in a Run: the same prompts and run numbers asked of the real Gemini app (who is named, what is cited),
 * then the likely searches: what Gemini's model searches for these prompts through its API, each checked on
 * Google. The tab drives it a few steps at a time; a closed tab loses nothing.
 */
export default function GeminiRun({ companyId, runId, disabled }) {
  const [status, setStatus] = useState(null);
  const [summary, setSummary] = useState(null);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState("");
  const stop = useRef(false);

  const load = useCallback(async () => {
    const s = await engineStatus(companyId, runId);
    setStatus(s);
    if (s.started) setSummary(await engineSummary(companyId, runId));
    return s;
  }, [companyId, runId]);

  useEffect(() => {
    stop.current = false;
    load().catch((err) => setNote(err?.message || "Could not load Gemini"));
    return () => { stop.current = true; };
  }, [load]);

  const run = async () => {
    setRunning(true);
    setNote("");
    try {
      let s = await engineStatus(companyId, runId);
      // Each answer, search and check gets two tries in all: one that fails twice is left for a later click.
      const tries = {};
      const pick = (items, key, n) => {
        const out = items.filter((x) => (tries[key(x)] || 0) < 2).slice(0, n);
        for (const x of out) tries[key(x)] = (tries[key(x)] || 0) + 1;
        return out;
      };
      for (let i = 0; i < 400 && !stop.current; i += 1) {
        const captures = pick(s.captures.left, (c) => `c|${c.promptId}|${c.runNo}`, 4);
        const searches = captures.length || !s.searches.ready ? [] : pick(s.searches.left, (id) => `s|${id}`, 6);
        const serps = captures.length || searches.length || !s.serps.ready ? [] : pick(s.serps.left, (q) => `q|${q}`, 6);
        if (!captures.length && !searches.length && !serps.length) break;
        s = (await engineStep(companyId, runId, { captures, searches, serps })).status;
        setStatus(s);
      }
      const left = s.captures.left.length + s.searches.left.length + s.serps.left.length;
      if (left) setNote(`${left} step${left === 1 ? "" : "s"} did not go through. Continue to try them again.`);
    } catch (err) {
      setNote(err?.message || "Gemini stopped. Continue to pick it up.");
    } finally {
      // What was already asked and paid for is shown, whatever stopped the rest.
      await load().catch(() => {});
      setRunning(false);
    }
  };

  if (!status) return note ? <p className="text-xs text-destructive">{note}</p> : null;
  const { captures, searches, serps } = status;
  const left = captures.left.length + searches.left.length + serps.left.length;
  const c = summary?.counts;
  const g = summary?.chatgpt;
  const own = summary?.own || "You";
  const rows = c ? [{ persona: "", label: "All answers", ...c, gpt: g }, ...c.personas.map((p) => ({ ...p, key: p.persona || "other", label: PERSONA_BY_KEY[p.persona]?.label || p.persona || "Other prompts", gpt: g.personas.find((x) => x.persona === p.persona) }))] : [];

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium text-foreground">Gemini</h2>
        <span className="text-xs text-muted-foreground">The same prompts, asked of the real Gemini app{summary?.models?.length ? ` (${summary.models.join(", ")})` : ""}.</span>
        {(left > 0 || !status.started) && captures.planned > 0 && (
          <Button size="sm" className="ml-auto" onClick={run} disabled={running || disabled}>
            {running ? <><Loader2 className="mr-1 h-3 w-3 animate-spin" /> Asking…</> : status.started ? "Continue" : `Ask Gemini · ${captures.planned} answers, about $${Number(status.estCost).toFixed(2)}`}
          </Button>
        )}
      </div>
      {(running || (status.started && left > 0)) && (
        <p className="text-xs text-muted-foreground">
          Answers {of(captures.done, captures.planned)}
          {searches.ready && <> · Likely searches {of(searches.done, searches.planned)}</>}
          {serps.ready && <> · Google checks {of(serps.done, serps.planned)}</>}
          {status.cost > 0 && <> · ${Number(status.cost).toFixed(2)} spent</>}
          {running && <> · keep this tab open</>}
        </p>
      )}
      {note && <p className="text-xs text-destructive">{note}</p>}
      {!running && (captures.error || searches.error || serps.error) && left > 0 && <p className="text-xs text-destructive">{captures.error || searches.error || serps.error}</p>}

      {c && c.answers > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className={th}>Persona</th>
                  <th className={th}>{own} named · Gemini</th>
                  <th className={th}>{own} cited · Gemini</th>
                  <th className={th}>Most-named rival · Gemini</th>
                  <th className={th}>{own} named · ChatGPT</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key || "all"} className={`border-b border-border/60 ${r.key ? "" : "font-medium"}`}>
                    <td className={td}>{r.label}</td>
                    <td className={td}>{of(r.named, r.answers)}</td>
                    <td className={td}>{of(r.cited, r.answers)}</td>
                    <td className={td}>{r.topRival ? `${r.topRival.name} · ${r.topRival.named}` : "None"}</td>
                    <td className={td}>{r.gpt ? of(r.gpt.named, r.gpt.answers) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">Named: the name is in the answer, counted the same way for both. Cited: one of your pages is among the answer's sources. Gemini's app shows no searches and no pages it read without citing.</p>

          {c.pages.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm text-foreground">Pages Gemini cited most <span className="text-muted-foreground">· {c.pages.length}</span></summary>
              <ul className="mt-2 space-y-1 text-sm">
                {c.pages.map((p) => (
                  <li key={p.url} className="flex gap-2">
                    <span className="w-16 shrink-0 text-muted-foreground">{of(p.answers, c.answers)}</span>
                    <a href={p.url} target="_blank" rel="noreferrer" className={`break-all hover:underline ${p.own ? "font-medium text-emerald-800" : "text-foreground"}`}>{p.url.replace(/^https?:\/\/(www\.)?/, "")}</a>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {summary?.searches?.rows?.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-foreground">
            Likely searches <span className="text-muted-foreground">· {summary.searches.distinct}{summary.searches.checked > 0 && <> · {own} in Google's top 10 on {of(summary.searches.oursTop10, summary.searches.checked)}, absent from the first 20 on {summary.searches.oursAbsent}</>}</span>
          </summary>
          <p className="mt-2 text-xs text-muted-foreground">
            What Gemini's model searches for these prompts when asked through its API. Likely, not a record of what the app ran.
            {summary.searches.checked > 0 && <> {of(summary.searches.returning, summary.searches.checked)} return another site the app cited in two or more answers.</>}
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className={th}>Search</th>
                  <th className={th}>Prompts</th>
                  <th className={th}>{own} on Google</th>
                  <th className={th}>First three sites</th>
                  <th className={th}>Other cited sites it returns</th>
                </tr>
              </thead>
              <tbody>
                {summary.searches.rows.map((r) => (
                  <tr key={r.query} className="border-b border-border/60">
                    <td className={td}>{r.query}</td>
                    <td className={td}>{r.prompts}</td>
                    <td className={td}>{!r.checked ? "Not checked" : r.ours ? `#${r.ours}` : "Not in the first 20"}</td>
                    <td className={`${td} text-muted-foreground`}>{r.checked ? r.top3.join(", ") : ""}</td>
                    <td className={`${td} text-muted-foreground`}>{r.checked ? (r.citedSites.length ? r.citedSites.join(", ") : "None") : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
