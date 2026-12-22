import React, { useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import CopyDownload from "./CopyDownload";
import { RANK_NOTE, VOLUME_NOTE, keywordsMarkdown, topKeywords, withFigures } from "../../../../lib/fan-out/keywords.js";
import { SEARCH_NOTE } from "../../../../lib/fan-out/results.js";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const dash = (v) => (v == null || v === "" ? "–" : v);

/**
 * Step 5: the ten searches of a Run where SEO work can help most (ChatGPT ran them and no page of the company came
 * back), with Google's volume and difficulty on request, and the list as Markdown.
 * `onFigures(runId, again)` looks the figures up (one paid call) and answers them.
 */
export default function TopKeywords({ run, company = "", scenario = "", working = false, onFigures }) {
  const [figures, setFigures] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const kept = figures?.runId === run?.id ? figures.data : run?.keywordFigures || null;
  const rows = useMemo(() => withFigures(topKeywords(run?.searchRecord), kept?.items), [run?.searchRecord, kept]);
  if (!run?.searchRecord?.n) return null;
  const rec = run.searchRecord;
  const looked = Boolean(kept?.items);
  const of = (v, r) => (v == null ? "–" : `${v} of ${r.answers}`);
  const get = async (again) => {
    setBusy(true);
    setError("");
    try {
      const out = await onFigures(run.id, again);
      if (out.capReached) throw new Error(`The monthly cap is reached: $${Number(out.monthSpent).toFixed(2)} of $${Number(out.cap).toFixed(2)} spent. Raise it in AEO Playbook › Prompt Tests.`);
      setFigures({ runId: run.id, data: out.figures });
    } catch (err) {
      setError(err?.message || "The figures could not be looked up. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const markdown = () => keywordsMarkdown({ company, scenario, run: `Run ${run.seq}`, answers: rec.n, rows, figures: kept });
  return (
    <section className="space-y-2 rounded-md border border-border p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-foreground">Top {rows.length || 10} keywords for SEO</h3>
          <p className="text-muted-foreground">The searches ChatGPT ran in this Run where your pages did not come back. For SEO work done beside the engine.</p>
        </div>
        {rows.length > 0 && <CopyDownload filename={`fan-out-keywords-${String(scenario).toLowerCase().replace(/[^a-z0-9]+/g, "-") || "run"}-run-${run.seq}.md`} content={markdown} disabled={working || busy} />}
      </div>
      {!rows.length && <p className="text-muted-foreground">{rec.hasOwn ? "A page of yours came back for every search that ran in this Run: no keyword has a gap." : "ChatGPT ran no search to rank in this Run."}</p>}
      {rows.length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left">
              <thead className="text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="py-1.5 pr-2 font-normal">#</th>
                  <th className="py-1.5 pr-2 font-normal">Keyword</th>
                  <th className="py-1.5 pr-2 font-normal">Kind</th>
                  <th className="py-1.5 pr-2 font-normal">Answers</th>
                  <th className="py-1.5 pr-2 font-normal">No page of yours</th>
                  <th className="py-1.5 pr-2 font-normal">Retrieved</th>
                  <th className="py-1.5 pr-2 font-normal">Cited</th>
                  <th className="py-1.5 pr-2 font-normal">You named</th>
                  {looked && <th className="py-1.5 pr-2 font-normal">Volume / mo</th>}
                  {looked && <th className="py-1.5 pr-2 font-normal">Difficulty</th>}
                  {looked && <th className="py-1.5 pr-2 font-normal">CPC</th>}
                  {looked && <th className="py-1.5 pr-2 font-normal">Intent</th>}
                </tr>
              </thead>
              <tbody className="tabular-nums text-foreground">
                {rows.map((r) => (
                  <tr key={`${r.kind}-${r.keyword}`} className="border-b border-border/60 align-top">
                    <td className="py-1.5 pr-2 text-muted-foreground">{r.rank}</td>
                    <td className="py-1.5 pr-2 font-mono text-[11px]" title={r.wordings.length > 1 ? r.wordings.join("\n") : undefined}>
                      {r.keyword}
                      {r.wordings.length > 1 && <span className="font-sans text-muted-foreground"> · {r.wordings.length} wordings</span>}
                      {r.figuresOf && <span className="block font-sans text-muted-foreground">Google figures of: {r.figuresOf}</span>}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pr-2">{r.kindLabel}</td>
                    <td className="py-1.5 pr-2">{r.answers}</td>
                    <td className="py-1.5 pr-2">{r.missed}</td>
                    <td className="py-1.5 pr-2">{of(r.retrieved, r)}</td>
                    <td className="py-1.5 pr-2">{of(r.cited, r)}</td>
                    <td className="py-1.5 pr-2">{of(r.named, r)}</td>
                    {looked && <td className="py-1.5 pr-2">{dash(r.figures?.volume)}</td>}
                    {looked && <td className="py-1.5 pr-2">{dash(r.figures?.difficulty)}</td>}
                    {looked && <td className="py-1.5 pr-2">{r.figures?.cpc == null ? "–" : `$${Number(r.figures.cpc).toFixed(2)}`}</td>}
                    {looked && <td className="py-1.5 pr-2">{dash(r.figures?.intent)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onFigures && (
              <Button type="button" size="sm" variant="outline" disabled={working || busy} onClick={() => get(looked)}>
                {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
                {looked ? "Look the figures up again" : "Get volume and difficulty"}
              </Button>
            )}
            <span className="text-muted-foreground">{looked ? `Google figures looked up ${day(kept.at)}${kept.cost ? ` ($${Number(kept.cost).toFixed(2)})` : ""}. They are in the download.` : "One paid lookup for the whole list (a few cents, counted against the monthly cap). The download then carries them."}</span>
          </div>
          {error && <p className="text-destructive">{error}</p>}
          <p className="text-muted-foreground">{RANK_NOTE} {SEARCH_NOTE}{looked ? ` ${VOLUME_NOTE}` : ""}</p>
        </>
      )}
    </section>
  );
}
