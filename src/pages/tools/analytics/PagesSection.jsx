import React, { useMemo, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Section } from "@/components/SectionBlocks";
import { DataTable, Segmented } from "./parts";
import { fmtNum, fmtPct, fmtPosition, shortUrl } from "./format";

function signed(n) {
  if (!n) return "0";
  return `${n > 0 ? "+" : "−"}${fmtNum(Math.abs(n))}`;
}

/** A link that opens in a new tab, and looks like one. */
function NewTab({ href, title, children }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={title}
      className="inline-flex items-baseline gap-1 text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span>{children}</span>
      <ExternalLink className="h-3 w-3 shrink-0 self-center opacity-60" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

const SEARCH_URL = {
  gsc: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  bing: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
};

function pageColumns(total) {
  const share = (r) => (total > 0 ? r.impressions / total : null);
  return [
    { key: "page", label: "Page", className: "break-all", render: (r) => <NewTab href={r.page} title={r.page}>{shortUrl(r.page)}</NewTab> },
    { key: "impressions", label: "Impr.", align: "right", sortValue: (r) => r.impressions, render: (r) => fmtNum(r.impressions) },
    { key: "share", label: "Share", align: "right", render: (r) => (share(r) == null ? "—" : fmtPct(share(r))) },
    // Sorted best position first; a page with no position goes last.
    { key: "position", label: "Pos.", align: "right", sortValue: (r) => (r.position == null ? -Infinity : -r.position), render: (r) => fmtPosition(r.position) },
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
  ];
}

function queryColumns(source) {
  const url = SEARCH_URL[source] || SEARCH_URL.gsc;
  return [
    {
      key: "query",
      label: "Query",
      className: "break-words",
      render: (r) => <NewTab href={url(r.query)} title={`Search ${source === "bing" ? "Bing" : "Google"} for this`}>{r.query}</NewTab>,
    },
    { key: "impressions", label: "Impr.", align: "right", sortValue: (r) => r.impressions, render: (r) => fmtNum(r.impressions) },
    { key: "position", label: "Pos.", align: "right", sortValue: (r) => (r.position == null ? -Infinity : -r.position), render: (r) => fmtPosition(r.position) },
    { key: "clicks", label: "Clicks", align: "right", sortValue: (r) => r.clicks, render: (r) => fmtNum(r.clicks) },
  ];
}

/** The most-seen pages, the most-clicked, winners and losers as one list; any column header re-sorts it. */
function allPages(data) {
  const byPage = new Map();
  for (const row of [...(data?.mostSeen || []), ...(data?.top || []), ...(data?.gainers || []), ...(data?.losers || [])]) {
    if (!byPage.has(row.page)) byPage.set(row.page, row);
  }
  return [...byPage.values()];
}

/**
 * Pages and queries side by side, for one search engine. Pages rank by impressions, with each
 * page's share of all page impressions; a page opens in a new tab, a query opens its search.
 */
export default function PagesSection({ pages }) {
  const sources = [
    pages?.gsc ? { value: "gsc", label: "Google" } : null,
    pages?.bing ? { value: "bing", label: "Bing" } : null,
  ].filter(Boolean);
  const [source, setSource] = useState(sources[0]?.value || "gsc");
  const active = pages?.[source] ? source : sources[0]?.value;
  const data = pages?.[active] || null;
  const pageRows = useMemo(() => allPages(data), [data]);
  const engine = sources.length > 1 ? <Segmented label="Search engine" value={source} onChange={setSource} options={sources} /> : null;
  const none = "Search Console and Bing are not connected.";

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="Pages" actions={engine}>
        <DataTable
          key={active}
          rowKey={(r) => r.page}
          rows={pageRows}
          columns={pageColumns(data?.totalImpressions || 0)}
          defaultSort={{ key: "impressions", dir: "desc" }}
          limit={10}
          empty={data ? "No data." : none}
        />
      </Section>
      <Section title="Queries">
        <DataTable
          key={active}
          rowKey={(r) => r.query}
          rows={data?.queries}
          columns={queryColumns(active)}
          defaultSort={{ key: "impressions", dir: "desc" }}
          limit={10}
          empty={data ? "No data." : none}
        />
      </Section>
    </div>
  );
}
