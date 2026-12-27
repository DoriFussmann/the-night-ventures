import React, { useMemo, useState } from "react";
import { Section } from "@/components/SectionBlocks";
import { DataTable, PageLink, Segmented } from "./parts";
import { fmtNum, fmtPosition, shortUrl } from "./format";

function signed(n) {
  if (!n) return "0";
  return `${n > 0 ? "+" : "−"}${fmtNum(Math.abs(n))}`;
}

const pageColumns = [
  { key: "page", label: "Page", className: "break-all", render: (r) => <PageLink url={r.page}>{shortUrl(r.page)}</PageLink> },
  { key: "clicks", label: "Clicks", align: "right", sortValue: (r) => r.clicks, render: (r) => fmtNum(r.clicks) },
  {
    key: "delta",
    label: "Δ",
    align: "right",
    sortValue: (r) => r.delta,
    render: (r) => (
      <span className={r.delta > 0 ? "text-emerald-700 dark:text-emerald-300" : r.delta < 0 ? "text-destructive" : ""}>
        {signed(r.delta)}
      </span>
    ),
  },
  { key: "impressions", label: "Impr.", align: "right", sortValue: (r) => r.impressions, render: (r) => fmtNum(r.impressions) },
  { key: "position", label: "Pos.", align: "right", render: (r) => fmtPosition(r.position) },
];

const queryColumns = [
  { key: "query", label: "Query", className: "break-words" },
  { key: "clicks", label: "Clicks", align: "right", sortValue: (r) => r.clicks, render: (r) => fmtNum(r.clicks) },
  { key: "impressions", label: "Impr.", align: "right", sortValue: (r) => r.impressions, render: (r) => fmtNum(r.impressions) },
  { key: "position", label: "Pos.", align: "right", render: (r) => fmtPosition(r.position) },
];

/** Top pages, winners and losers as one list: sort by Δ to see either end. */
function allPages(data) {
  const byPage = new Map();
  for (const row of [...(data?.top || []), ...(data?.gainers || []), ...(data?.losers || [])]) {
    if (!byPage.has(row.page)) byPage.set(row.page, row);
  }
  return [...byPage.values()];
}

/** Pages and queries side by side, for one search engine. */
export default function PagesSection({ pages }) {
  const sources = [
    pages?.gsc ? { value: "gsc", label: "Google" } : null,
    pages?.bing ? { value: "bing", label: "Bing" } : null,
  ].filter(Boolean);
  const [source, setSource] = useState(sources[0]?.value || "gsc");
  const data = pages?.[source] || pages?.[sources[0]?.value] || null;
  const pageRows = useMemo(() => allPages(data), [data]);
  const engine = sources.length > 1 ? <Segmented label="Search engine" value={source} onChange={setSource} options={sources} /> : null;
  const none = "Search Console and Bing are not connected.";

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Pages" actions={engine}>
        <DataTable key={source} rowKey={(r) => r.page} rows={pageRows} columns={pageColumns} defaultSort={{ key: "clicks", dir: "desc" }} limit={10} empty={data ? "No data." : none} />
      </Section>
      <Section title="Queries">
        <DataTable key={source} rowKey={(r) => r.query} rows={data?.queries} columns={queryColumns} defaultSort={{ key: "clicks", dir: "desc" }} limit={10} empty={data ? "No data." : none} />
      </Section>
    </div>
  );
}
