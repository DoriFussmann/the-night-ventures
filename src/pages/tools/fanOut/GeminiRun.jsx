import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PERSONA_BY_KEY } from "../../../../lib/fan-out/core.js";
import { engineStatus, engineSummary } from "./api";
import { askGemini } from "./geminiLoop";

const of = (n, total) => `${n} of ${total}`;
const th = "py-1.5 pr-3 font-normal";
const td = "py-1.5 pr-3 align-top";

/**
 * Gemini in a Run: the same prompts and run numbers asked of the real Gemini app (who is named, what is cited),
 * then the likely searches: what Gemini's model searches for these prompts through its API, each checked on
 * Google. The tab drives it a few steps at a time; a closed tab loses nothing.
 */
export default function GeminiRun({ companyId, runId, disabled, tick = 0 }) {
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
    // `tick` moves when the page itself has just asked Gemini for this Run: the card reads the result again.
  }, [load, tick]);

  const run = async () => {
    setRunning(true);
    setNote("");
    try {
      await askGemini(companyId, runId, { onStatus: setStatus, stopped: () => stop.current });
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
  const ladder = summary?.ladder;
  const unlabeled = ladder?.counts?.unlabeled || 0;
  const lad = (persona) => (persona === null ? ladder : ladder?.personas.find((x) => x.persona === persona)) || null;
  const rows = c ? [{ key: "", label: "All answers", ...c, gpt: g, lad: lad(null) }, ...c.personas.map((p) => ({ ...p, key: p.persona || "other", label: PERSONA_BY_KEY[p.persona]?.label || p.persona || "Other prompts", gpt: g.personas.find((x) => x.persona === p.persona), lad: lad(p.persona) }))] : [];
  const RUNG_COLS = ["top", "recommended", "listed", "qualified", "cited", "not_cited"];

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium text-foreground">Gemini</h2>
        <span className="text-xs text-muted-foreground">The same prompts, asked of the real Gemini app{summary?.models?.length ? ` (${summary.models.join(", ")})` : ""}.</span>
        {(left > 0 || !status.started || unlabeled > 0) && captures.planned > 0 && (
          <Button size="sm" className="ml-auto" onClick={run} disabled={running || disabled}>
            {running ? <><Loader2 className="mr-1 h-3 w-3 animate-spin" /> Asking…</> : status.started ? (left > 0 ? "Continue" : "Label the answers") : `Ask Gemini · ${captures.planned} answers, about $${Number(status.estCost).toFixed(2)}`}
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
      {!running && status.started && left > 0 && (
        <p className="text-xs text-muted-foreground" title={captures.error || searches.error || serps.error || undefined}>
          {captures.left.length > 0 && <>{captures.left.length} answer{captures.left.length === 1 ? "" : "s"} could not be fetched. </>}
          {searches.left.length > 0 && <>{searches.left.length} likely search{searches.left.length === 1 ? "" : "es"} could not be fetched. </>}
          {serps.left.length > 0 && <>{serps.left.length} Google check{serps.left.length === 1 ? "" : "s"} could not be fetched; the results below use the {serps.done} that were. </>}
          Continue tries them again.
        </p>
      )}
      {c && c.answers > 0 && (
        <p className="text-sm text-foreground">
          <span className="font-medium">{own} named in {of(c.named, c.answers)} answers</span>
          {g && <span className="text-muted-foreground"> · ChatGPT, same Run: {of(g.named, g.answers)}</span>}
          {summary.baseline && (
            <span className="text-muted-foreground">
              {" "}· Gemini baseline (Run {summary.baseline.seq}{summary.baseline.at ? `, ${new Date(summary.baseline.at).toLocaleDateString()}` : ""}): {of(summary.baseline.named, summary.baseline.answers)}
              {/* A change in count only between Runs of the same size. */}
              {summary.baseline.answers === c.answers && <>, {c.named - summary.baseline.named >= 0 ? "+" : ""}{c.named - summary.baseline.named} since</>}
            </span>
          )}
          {summary.isBaseline && <span className="text-muted-foreground"> · this Run is Gemini's baseline for the Scenario</span>}
        </p>
      )}

      {c && c.answers > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className={th}>Persona</th>
                  <th className={th}>Named</th>
                  {RUNG_COLS.map((k) => <th key={k} className={th} title={summary.rungs?.[k]?.rule}>{summary.rungs?.[k]?.label || k}</th>)}
                  <th className={th}>Most-named rival</th>
                  <th className={th}>Named · ChatGPT</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key || "all"} className={`border-b border-border/60 ${r.key ? "" : "font-medium"}`}>
                    <td className={td}>{r.label}</td>
                    <td className={td}>{of(r.named, r.answers)}</td>
                    {RUNG_COLS.map((k) => <td key={k} className={`${td} ${r.lad?.counts?.[k] ? "" : "text-muted-foreground"}`}>{r.lad?.counts?.[k] || 0}</td>)}
                    <td className={td}>{r.topRival ? `${r.topRival.name} · ${r.topRival.named}` : "None"}</td>
                    <td className={td}>{r.gpt ? of(r.gpt.named, r.gpt.answers) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Named: the name is in the answer, counted the same way for both engines. The columns between split {c.answers} answers by how far {own} got: named (recommended first, recommended, listed, qualified) or not named (a page of yours cited, or none).
            {ladder?.first > 0 && <> Named before every other brand you track in {ladder.first}.</>}
            {c.answers - c.sources > 0 && <> {c.answers - c.sources} answer{c.answers - c.sources === 1 ? "" : "s"} showed no sources.</>}
            {unlabeled > 0 && <> {unlabeled} answer{unlabeled === 1 ? " names" : "s name"} {own} and {unlabeled === 1 ? "has" : "have"} no label yet.</>}
            {" "}Gemini's app shows no searches and no pages it read without citing, and tags no brands: "first" is among the brands you track.
          </p>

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

      {summary?.diagnosis?.some((p) => p.rungs.some((r) => r.active) || p.unlabeled > 0) && (
        <details open>
          <summary className="cursor-pointer text-sm font-medium text-foreground">What to fix in Gemini, by persona</summary>
          <p className="mt-2 text-xs text-muted-foreground">
            Worked out by fixed rules from the answers, the pages Gemini cited and the likely searches on Google. A result is diagnosed where it holds a third of a persona's answers; smaller ones are listed with no recommendation.
          </p>
          <div className="mt-2 space-y-3">
            {summary.diagnosis.map((p) => (
              <div key={p.persona || "other"} className="rounded-md border border-border/70 p-3">
                <p className="text-sm font-medium text-foreground">{PERSONA_BY_KEY[p.persona]?.label || p.persona || "Other prompts"} <span className="font-normal text-muted-foreground">· {p.n} answers</span></p>
                <ul className="mt-1 space-y-2">
                  {p.rungs.filter((r) => r.active).map((r) => <DiagnosedRung key={r.rung} r={r} n={p.n} />)}
                </ul>
                {p.unlabeled > 0 && <p className="mt-2 text-xs text-amber-800">{p.unlabeled} answer{p.unlabeled === 1 ? " names" : "s name"} you and {p.unlabeled === 1 ? "has" : "have"} no label yet, so the named results above are short by that many. Use "Label the answers" at the top of this card.</p>}
                {p.rungs.some((r) => !r.active) && <p className="mt-2 text-xs text-muted-foreground">Too few to act on: {p.rungs.filter((r) => !r.active).map((r) => `${r.label} ${r.count}`).join(" · ")}.</p>}
              </div>
            ))}
          </div>
        </details>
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

const short = (u) => String(u || "").replace(/^https?:\/\/(www\.)?/, "");
const KIND = { new_page: "New page", modify: "Add to a page", modify_core: "Add to the core page", decision: "Your decision", protect: "Protect", mixed: "New page and additions" };

/** One diagnosed result of a persona: what happened, why, what to do, and the evidence behind it. */
function DiagnosedRung({ r, n }) {
  const e = r.evidence || {};
  const namesOf = (rows) => rows.map((x) => `${short(x.name)} (${x.n})`).join(", ");
  return (
    <li className="break-words text-sm">
      <p className="text-foreground"><span className="font-medium">{r.label} · {r.count} of {n}.</span> {r.why}</p>
      {r.action && <p className="text-foreground"><span className="rounded bg-muted px-1.5 py-0.5 text-xs font-medium">{KIND[r.action.kind] || r.action.kind}</span> {r.action.text}{r.action.page && <> Page: <a className="underline" href={r.action.page} target="_blank" rel="noreferrer">{short(r.action.page)}</a></>}</p>}
      <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
        {r.action?.searches?.length > 0 && <p>Wording to write for: {r.action.searches.map((q) => `“${q}”`).join(", ")}</p>}
        {e.searches?.length > 0 && (
          <details>
            <summary className="cursor-pointer">Likely searches and where you stand on Google · {e.checked} checked{e.unchecked > 0 && <>, {e.unchecked} not checked</>}</summary>
            <ul className="mt-1 space-y-0.5">
              {e.searches.map((q) => <li key={q.query}>{q.query}: {!q.checked ? "not checked" : q.ours ? `#${q.ours}` : `not in the first ${q.depth >= 15 ? 20 : q.depth || 10}`}{q.checked && q.top3?.length > 0 && <> (first: {q.top3.join(", ")})</>}</li>)}
            </ul>
          </details>
        )}
        {e.citedInstead?.length > 0 && <p>Pages Gemini cited in these answers: {namesOf(e.citedInstead)}</p>}
        {e.namedInstead?.length > 0 && <p>Named in these answers: {namesOf(e.namedInstead)}</p>}
        {e.recommendedInstead?.length > 0 && <p>Recommended in these answers: {namesOf(e.recommendedInstead)}</p>}
        {e.namedFirst?.length > 0 && <p>Named first: {namesOf(e.namedFirst)}</p>}
        {e.ownPages?.length > 0 && <p>Your pages among the sources: {namesOf(e.ownPages)}</p>}
        {e.quotes?.length > 0 && <p>How Gemini put it: {e.quotes.map((q) => `“${q}”`).join(" · ")}</p>}
      </div>
    </li>
  );
}
