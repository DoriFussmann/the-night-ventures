import React, { useEffect, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { loadCompanySearches } from "./api";
import { SEARCH_KINDS, SEARCH_NOTE, searchViews } from "../../../../lib/fan-out/results.js";

const VIEWS = [
  ["back", "Where your pages come back", "Searches in which a page of yours was retrieved in at least one answer, the highest share of answers first."],
  ["never", "Where they never do", "Searches that ran in at least 3 answers and in which no page of yours was retrieved, the most answers first."],
];

/** The table of one view. `rec` is the company-wide record of searches. */
function Table({ rows, hasOwn }) {
  const [all, setAll] = useState(false);
  const max = 15;
  if (!rows.length) return <p className="text-muted-foreground">No search fits this view.</p>;
  const shown = all ? rows : rows.slice(0, max);
  const of = (v, t) => (hasOwn ? `${v} of ${t.answers}` : "–");
  return (
    <div className="space-y-1.5">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-xs">
          <thead className="text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-1.5 pr-2 font-normal">Search</th>
              <th className="py-1.5 pr-2 font-normal">Kind</th>
              <th className="py-1.5 pr-2 font-normal">Scenarios</th>
              <th className="py-1.5 pr-2 font-normal">Answers</th>
              <th className="py-1.5 pr-2 font-normal">Page retrieved</th>
              <th className="py-1.5 pr-2 font-normal">Page cited</th>
              <th className="py-1.5 pr-2 font-normal">You named</th>
            </tr>
          </thead>
          <tbody className="tabular-nums text-foreground">
            {shown.map((t) => (
              <tr key={`${t.kind}-${t.query}`} className="border-b border-border/60 align-top">
                <td className="py-1.5 pr-2 font-mono text-[11px]" title={t.wordings.length > 1 ? t.wordings.join("\n") : undefined}>{t.query}{t.wordings.length > 1 && <span className="font-sans text-muted-foreground"> · {t.wordings.length} wordings</span>}</td>
                <td className="whitespace-nowrap py-1.5 pr-2">{SEARCH_KINDS[t.kind]?.label}</td>
                <td className="py-1.5 pr-2">{t.scenarios.join(", ")}</td>
                <td className="py-1.5 pr-2">{t.answers}</td>
                <td className="py-1.5 pr-2">{of(t.retrieved, t)}</td>
                <td className="py-1.5 pr-2">{of(t.cited, t)}</td>
                <td className="py-1.5 pr-2">{of(t.named, t)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > max && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${rows.length}`}</button>}
    </div>
  );
}

/** The content of the block, loaded when it is first opened. */
export function Body({ companyId, data, onData }) {
  const [view, setView] = useState("back");
  const [error, setError] = useState("");
  useEffect(() => {
    if (data) return;
    let live = true;
    loadCompanySearches(companyId).then((d) => live && onData(d)).catch((err) => live && setError(err?.message || "Could not load the searches"));
    return () => { live = false; };
  }, [companyId, data, onData]);
  if (error) return <p className="text-destructive">{error}</p>;
  if (!data) return <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Counting the searches of every Scenario…</p>;
  if (!data.n) return <p className="text-muted-foreground">No Scenario has a finished Run yet.</p>;
  const views = searchViews(data);
  const about = VIEWS.find(([k]) => k === view);
  return (
    <>
      <p className="text-muted-foreground">The latest finished Run of each Scenario ({data.runs.map((r) => `${r.code}: ${r.answers} answers`).join(" · ")}), read together. ChatGPT searched the web in {data.searched} of {data.n} answers; {data.themes.length} searches, worded nearly the same counted as one.</p>
      {!data.hasOwn && <p className="text-amber-900">No brand of this company is on the tracked list, so its pages and its name are not counted.</p>}
      <div className="flex flex-wrap gap-1" role="group" aria-label="View">
        {VIEWS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={view === k} className={`rounded-md border px-2 py-1 ${view === k ? "border-foreground text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`} onClick={() => setView(k)}>{label} ({views[k].length})</button>
        ))}
      </div>
      <p className="text-muted-foreground">{about[2]}</p>
      <Table rows={views[view]} hasOwn={data.hasOwn} />
      <p className="text-muted-foreground">{SEARCH_NOTE}</p>
    </>
  );
}

/** "What ChatGPT searched, across all Scenarios": a button that opens it in a modal; it loads only when opened. */
export default function CompanySearches({ companyId, disabled }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setOpen(true)}><Search className="mr-1.5 h-3.5 w-3.5" />What ChatGPT searched</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base">What ChatGPT searched, across all Scenarios</DialogTitle>
            <DialogDescription className="text-xs">{data?.n ? `${data.themes.length} searches in ${data.n} answers` : "The latest finished Run of each Scenario"}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-xs">{open && <Body companyId={companyId} data={data} onData={setData} />}</div>
        </DialogContent>
      </Dialog>
    </>
  );
}
