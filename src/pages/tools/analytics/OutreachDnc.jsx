import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorLine, Loading } from "@/components/SectionBlocks";
import { getOutreachContacted, getOutreachContactedAll, getOutreachDnc } from "./api";
import { fmtDate, fmtNum } from "./format";
import { Pill, Segmented } from "./parts";
import { CONTACTED_SOURCE, REASON, matchesExcluded, toCsv } from "../../../../lib/analytics/outreachDnc.js";

// Analytics → Outreach → Do Not Contact: who Refresh leads keeps out of every one of this
// company's campaigns. Read only; excluding and letting back in stay in Controls and Replies.

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const today = () => new Date().toISOString().slice(0, 10);

function Table({ head, children }) {
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-left text-xs">
        <thead className="bg-muted/40 text-muted-foreground">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-2 py-1.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Excluded({ rows, campaignNames }) {
  const [q, setQ] = useState("");
  const [reason, setReason] = useState("all");
  const shown = useMemo(() => rows.filter((r) => (reason === "all" || r.reason === reason) && matchesExcluded(r, q)), [rows, q, reason]);
  const counts = useMemo(() => ({ reply: rows.filter((r) => r.reason === "reply").length, manual: rows.filter((r) => r.reason === "manual").length }), [rows]);
  const csv = () =>
    download(
      `do-not-contact-excluded-${today()}.csv`,
      toCsv(
        ["email", "name", "company", "reason", "added", "campaigns"],
        shown.map((r) => [r.email, r.name, r.company, REASON[r.reason], r.at, r.campaigns.map((id) => campaignNames[id] || id).join("; ")])
      )
    );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search email, name or company" className="h-8 w-64 text-xs" />
        <Segmented
          label="Reason"
          value={reason}
          onChange={setReason}
          options={[
            { value: "all", label: `All ${fmtNum(rows.length)}` },
            { value: "reply", label: `Asked to be removed ${fmtNum(counts.reply)}` },
            { value: "manual", label: `Excluded by you ${fmtNum(counts.manual)}` },
          ]}
        />
        <Button type="button" size="sm" variant="outline" onClick={csv} disabled={!shown.length}>
          <Download className="mr-1.5 h-3.5 w-3.5" />
          CSV
        </Button>
      </div>
      {shown.length ? (
        <Table head={["Email", "Name", "Company", "Reason", "Added", "Campaigns"]}>
          {shown.map((r) => (
            <tr key={r.email} className="border-t border-border">
              <td className="px-2 py-1.5 font-mono">{r.email}</td>
              <td className="px-2 py-1.5">{r.name || "—"}</td>
              <td className="px-2 py-1.5">{r.company || "—"}</td>
              <td className="px-2 py-1.5">
                <Pill tone={r.reason === "reply" ? "bad" : "info"}>{REASON[r.reason]}</Pill>
              </td>
              <td className="whitespace-nowrap px-2 py-1.5">{r.at ? fmtDate(r.at) : "—"}</td>
              <td className="px-2 py-1.5 text-muted-foreground">{r.campaigns.map((id) => campaignNames[id] || id).join(", ")}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <p className="text-xs text-muted-foreground">{rows.length ? "No one matches." : "No one is excluded yet."}</p>
      )}
    </div>
  );
}

function Contacted({ companyId, total, campaignNames }) {
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(0);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");

  // Search waits for typing to pause.
  useEffect(() => {
    const t = setTimeout(() => {
      setTerm(q.trim());
      setPage(0);
    }, 350);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let live = true;
    setBusy(true);
    setError("");
    getOutreachContacted(companyId, term, page)
      .then((r) => live && setRes(r))
      .catch((e) => live && setError(e?.message || String(e)))
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [companyId, term, page]);

  const csv = async () => {
    setExporting(true);
    setError("");
    try {
      const { rows } = await getOutreachContactedAll(companyId);
      download(
        `do-not-contact-already-contacted-${today()}.csv`,
        toCsv(
          ["email", "how", "campaign", "added"],
          rows.map((r) => [r.email, CONTACTED_SOURCE[r.source] || r.source, campaignNames[r.campaignId] || r.campaignId, r.at])
        )
      );
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setExporting(false);
    }
  };

  const pages = res ? Math.max(1, Math.ceil(res.total / res.pageSize)) : 1;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search email" className="h-8 w-64 text-xs" />
        <span className="text-xs text-muted-foreground">
          {res ? `${fmtNum(res.total)}${term ? ` of ${fmtNum(total)}` : ""} addresses` : ""}
          {busy ? <Loader2 className="ml-1.5 inline h-3 w-3 animate-spin" /> : null}
        </span>
        <Button type="button" size="sm" variant="outline" onClick={csv} disabled={exporting || !total}>
          {exporting ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}
          CSV (all)
        </Button>
      </div>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {res && res.rows.length ? (
        <>
          <Table head={["Email", "How", "Campaign", "Added"]}>
            {res.rows.map((r) => (
              <tr key={r.email} className="border-t border-border">
                <td className="px-2 py-1.5 font-mono">{r.email}</td>
                <td className="px-2 py-1.5">{CONTACTED_SOURCE[r.source] || r.source}</td>
                <td className="px-2 py-1.5 text-muted-foreground">{campaignNames[r.campaignId] || r.campaignId || "—"}</td>
                <td className="whitespace-nowrap px-2 py-1.5">{r.at ? fmtDate(r.at) : "—"}</td>
              </tr>
            ))}
          </Table>
          {pages > 1 ? (
            <div className="flex items-center gap-2 text-xs">
              <Button type="button" size="sm" variant="outline" disabled={page === 0 || busy} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <span className="text-muted-foreground">
                Page {fmtNum(page + 1)} of {fmtNum(pages)}
              </span>
              <Button type="button" size="sm" variant="outline" disabled={page + 1 >= pages || busy} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          ) : null}
        </>
      ) : res ? (
        <p className="text-xs text-muted-foreground">{term ? "No address matches." : "No one yet."}</p>
      ) : null}
    </div>
  );
}

export default function OutreachDnc({ companyId, campaignNames = {}, version = 0 }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState("excluded");

  const load = useCallback(() => {
    setLoading(true);
    setError("");
    getOutreachDnc(companyId)
      .then(setData)
      .catch((e) => setError(e?.message || String(e)))
      .finally(() => setLoading(false));
  }, [companyId]);

  useEffect(() => {
    load();
  }, [load, version]);

  if (!data && loading) return <Loading />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="Do Not Contact list"
          value={tab}
          onChange={setTab}
          options={[
            { value: "excluded", label: `Excluded ${data ? fmtNum(data.excluded.length) : ""}` },
            { value: "contacted", label: `Already contacted ${data ? fmtNum(data.contactedCount) : ""}` },
          ]}
        />
        <Button type="button" size="sm" variant="outline" onClick={load} disabled={loading}>
          {loading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
          Reload
        </Button>
      </div>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {data ? (
        tab === "excluded" ? (
          <>
            <p className="text-xs text-muted-foreground">
              Never sent any of this company&apos;s campaigns again. Asked to be removed comes from Replies; Excluded by you from Controls, where
              people can also be let back in.
            </p>
            <Excluded rows={data.excluded} campaignNames={campaignNames} />
          </>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              Already in one of this company&apos;s campaigns, so Refresh leads never moves them in again (by email address).
            </p>
            <Contacted key={version} companyId={companyId} total={data.contactedCount} campaignNames={campaignNames} />
          </>
        )
      ) : null}
    </div>
  );
}
