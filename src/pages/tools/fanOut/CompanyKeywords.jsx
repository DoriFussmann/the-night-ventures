import React, { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import CopyDownload from "./CopyDownload";
import { companyKeywords } from "./api";
import { IMPACT_NOTE, IMPACT_PARTS, VOLUME_NOTE, keywordsMarkdown } from "../../../../lib/fan-out/keywords.js";
import { SEARCH_NOTE } from "../../../../lib/fan-out/results.js";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const dash = (v) => (v == null || v === "" ? "–" : v);
const SHOWN = 10;
const PARTS = [["gap", "Gap", "bg-emerald-600"], ["breadth", "Scenarios", "bg-emerald-600/60"], ["volume", "Volume", "bg-sky-600"], ["ease", "Ease", "bg-sky-600/50"]];

/** The impact of a keyword: its score and, as one bar out of 100, what each part gave. */
function Impact({ impact }) {
  const title = PARTS.map(([k, label]) => `${label} ${impact[k]} of ${IMPACT_PARTS[k]}`).join(" · ");
  return (
    <div className="flex items-center gap-2" title={title}>
      <span className="w-6 text-right font-medium text-foreground">{impact.score}</span>
      <span className="flex h-1.5 w-24 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Impact ${impact.score} of 100. ${title}`}>
        {PARTS.map(([k, , color]) => (impact[k] > 0 ? <span key={k} className={color} style={{ width: `${impact[k]}%` }} /> : null))}
      </span>
    </div>
  );
}

/**
 * Keywords to promote: the searches ChatGPT ran across the latest Run of every Scenario where the company's pages
 * did not come back, as one list ranked by impact, with Google's volume and difficulty on request (one paid lookup
 * for the keywords not yet on file).
 */
export default function CompanyKeywords({ companyId, company = "", disabled = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [all, setAll] = useState(false);

  useEffect(() => {
    let live = true;
    setData(null);
    setError("");
    setNote("");
    companyKeywords(companyId).then((d) => live && setData(d)).catch((err) => live && setError(err?.message || "Try again."));
    return () => { live = false; };
  }, [companyId]);

  const get = async (again) => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const out = await companyKeywords(companyId, { lookup: true, again });
      setData(out);
      if (out.capReached) setError(`The monthly cap is reached: $${Number(out.monthSpent).toFixed(2)} of $${Number(out.cap).toFixed(2)} spent. Raise it in AEO Playbook › Prompt Tests.`);
      else if (out.asked) setNote(`${out.asked} wording${out.asked === 1 ? "" : "s"} looked up${out.paid ? ` ($${Number(out.paid).toFixed(2)})` : ""}.${out.saved === false ? " They could not be kept: the next visit will ask again." : ""}`);
    } catch (err) {
      setError(err?.message || "The figures could not be looked up. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (error && !data) return <p className="text-xs text-muted-foreground">The keywords could not be loaded. {error}</p>;
  if (!data) return <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading the searches of every Scenario…</p>;
  const rows = data.rows || [];
  if (!data.scenarios?.length) return <p className="text-xs text-muted-foreground">No Scenario has a finished Run yet. The keywords come from the searches ChatGPT runs.</p>;
  if (!rows.length) return <p className="text-xs text-muted-foreground">{data.hasOwn ? "A page of yours came back for every search ChatGPT ran: no keyword has a gap." : "ChatGPT ran no search to rank in these Runs."}</p>;
  const looked = rows.some((r) => r.figures !== undefined);
  const shown = all ? rows : rows.slice(0, SHOWN);
  const from = `${data.scenarios.length} Scenario${data.scenarios.length === 1 ? "" : "s"} (${data.scenarios.join(", ")})`;
  const markdown = () => keywordsMarkdown({ company, scenario: `${from}, the latest Run of each`, answers: data.answers, rows, figures: data.lookedAt ? { at: data.lookedAt } : null, where: 'the Fan-Out page, "Get volume and difficulty"' }).replace(/^# Top (\d+) keywords for SEO/, "# Keywords to promote: top $1");

  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">Searches ChatGPT ran where your pages did not come back, from the latest Run of {from}, {data.answers} answers. Ranked by impact.</p>
        <CopyDownload filename="fan-out-keywords-to-promote.md" content={markdown} disabled={disabled || busy} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left">
          <thead className="text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-1.5 pr-2 font-normal">#</th>
              <th className="py-1.5 pr-2 font-normal">Keyword</th>
              <th className="py-1.5 pr-2 font-normal">Impact</th>
              <th className="py-1.5 pr-2 font-normal">Scenarios</th>
              <th className="py-1.5 pr-2 font-normal" title="Answers in which ChatGPT ran this search and no page of yours came back, of the answers it ran in">No page of yours</th>
              <th className="py-1.5 pr-2 font-normal">You named</th>
              <th className="py-1.5 pr-2 font-normal">Volume / mo</th>
              <th className="py-1.5 pr-2 font-normal">Difficulty</th>
              <th className="py-1.5 pr-2 font-normal">Intent</th>
            </tr>
          </thead>
          <tbody className="tabular-nums text-foreground">
            {shown.map((r) => (
              <tr key={`${r.kind}-${r.keyword}`} className="border-b border-border/60 align-top">
                <td className="py-1.5 pr-2 text-muted-foreground">{r.rank}</td>
                <td className="py-1.5 pr-2 font-mono text-[11px]" title={r.wordings.length > 1 ? r.wordings.join("\n") : undefined}>
                  {r.keyword}
                  {r.wordings.length > 1 && <span className="font-sans text-muted-foreground"> · {r.wordings.length} wordings</span>}
                  {r.figuresOf && <span className="block font-sans text-muted-foreground">Google figures of: {r.figuresOf}</span>}
                </td>
                <td className="py-1.5 pr-2"><Impact impact={r.impact} /></td>
                <td className="whitespace-nowrap py-1.5 pr-2">{(r.scenarios || []).join(", ") || "–"}</td>
                <td className="whitespace-nowrap py-1.5 pr-2">{r.missed} of {r.answers}</td>
                <td className="whitespace-nowrap py-1.5 pr-2">{r.named == null ? "–" : `${r.named} of ${r.answers}`}</td>
                <td className="py-1.5 pr-2">{r.figures === undefined ? <span className="text-muted-foreground">not looked up</span> : dash(r.figures?.volume)}</td>
                <td className="py-1.5 pr-2">{dash(r.figures?.difficulty)}</td>
                <td className="py-1.5 pr-2">{dash(r.figures?.intent)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {rows.length > SHOWN && <Button type="button" size="sm" variant="outline" onClick={() => setAll((v) => !v)}>{all ? `Show the top ${SHOWN}` : `Show all ${rows.length}`}</Button>}
        {data.toLookUp > 0 ? (
          <Button type="button" size="sm" variant={looked ? "outline" : "default"} disabled={disabled || busy} onClick={() => get(false)}>
            {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
            {looked ? `Get the figures of ${data.toLookUp} more wording${data.toLookUp === 1 ? "" : "s"}` : "Get volume and difficulty"}
          </Button>
        ) : (
          <Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={() => get(true)}>
            {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}Look the figures up again
          </Button>
        )}
        <span className="text-muted-foreground">
          {note || (data.toLookUp > 0 ? "One paid lookup (a few cents, counted against the monthly cap). Figures already on file are not paid for again; the ranking then counts volume and difficulty." : `Google figures on file${data.lookedAt ? `, the latest from ${day(data.lookedAt)}` : ""}.`)}
        </span>
      </div>
      {error && <p className="text-destructive">{error}</p>}
      <p className="text-muted-foreground">{IMPACT_NOTE} {SEARCH_NOTE}{looked ? ` ${VOLUME_NOTE}` : ""}</p>
    </div>
  );
}
