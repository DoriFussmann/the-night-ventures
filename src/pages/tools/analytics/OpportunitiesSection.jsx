import React, { useState } from "react";
import { Link } from "react-router-dom";
import { buttonVariants } from "@/components/ui/button";
import { Section } from "@/components/SectionBlocks";
import { cn } from "@/lib/utils";
import { DataTable, PageLink, Pill, Segmented } from "./parts";
import { fmtNum, fmtPct, fmtPosition, shortUrl } from "./format";

// `means` is the rule in lib/analytics/opportunities.js, in plain words; shown on hover.
const TYPES = [
  { value: "striking", label: "Almost there", means: "A query where you rank 4 to 20 with real impressions: close to the top. Refresh the page that ranks." },
  { value: "low_ctr", label: "Low CTR", means: "A page in the top 10 that gets under half the clicks its position usually earns. Rewrite its title and description." },
  { value: "decaying", label: "Decaying", means: "A page that lost 30% or more of its clicks against the period before. Refresh it." },
  { value: "gap", label: "Gap", means: "A query that brings impressions but where you rank below 20: no page really answers it. Write one." },
];
const TYPE_MEANS = Object.fromEntries(TYPES.map((t) => [t.value, t.means]));
const TYPE_LABEL = Object.fromEntries(TYPES.map((t) => [t.value, t.label]));

function composeHref(companyId, mode, { query, page }) {
  const qs = new URLSearchParams();
  if (query) qs.set("target", query);
  if (mode === "modify" && page) qs.set("page", page);
  const path = mode === "modify" ? "article-modify" : "article-idea";
  return `/company/${companyId}/${path}${qs.toString() ? `?${qs}` : ""}`;
}

/** The buttons that open the right tool for one opportunity. */
export function ActionButtons({ companyId, item }) {
  const small = buttonVariants({ size: "sm", variant: "outline" });
  const primary = buttonVariants({ size: "sm" });
  const articles = item.library ? (
    <Link
      to={`/company/${companyId}/articles?slug=${encodeURIComponent(item.library.slug)}`}
      className={cn(item.action === "meta" ? primary : small, "h-7 px-2 text-xs")}
    >
      Open in Articles
    </Link>
  ) : null;

  if (item.action === "idea") {
    return (
      <Link to={composeHref(companyId, "idea", item)} className={cn(primary, "h-7 px-2 text-xs")}>
        Write article
      </Link>
    );
  }
  return (
    <span className="inline-flex flex-wrap justify-end gap-2">
      {item.action === "meta" ? articles : null}
      <Link
        to={composeHref(companyId, "modify", item)}
        className={cn(item.action === "meta" && articles ? small : primary, "h-7 px-2 text-xs")}
      >
        Refresh article
      </Link>
      {item.action !== "meta" ? articles : null}
    </span>
  );
}

const num = (v) => (v == null ? "—" : fmtNum(v));

/** The Search view's actions: every search opportunity in one list, filtered by type. */
export default function OpportunitiesSection({ companyId, opportunities }) {
  const [type, setType] = useState("all");
  const all = TYPES.flatMap((t) => opportunities?.[t.value] || []);
  const count = (t) => opportunities?.[t]?.length || 0;
  const options = [
    { value: "all", label: `All ${all.length}` },
    ...TYPES.filter((t) => count(t.value) > 0).map((t) => ({ value: t.value, label: `${t.label} ${count(t.value)}` })),
  ];
  const rows = type === "all" ? all : opportunities?.[type] || [];
  const columns = [
    {
      key: "type",
      label: "Type",
      className: "whitespace-nowrap",
      hint: (
        <span className="block space-y-1">
          {TYPES.map((t) => (
            <span key={t.value} className="block">
              <span className="font-semibold">{t.label}:</span> {t.means}
            </span>
          ))}
        </span>
      ),
      render: (r) => (
        <span title={TYPE_MEANS[r.type]} className="cursor-help">
          <Pill>{TYPE_LABEL[r.type] || r.type}</Pill>
        </span>
      ),
    },
    { key: "query", label: "Query", className: "break-words", render: (r) => r.query || <span className="text-muted-foreground">—</span> },
    {
      key: "page",
      label: "Page",
      className: "break-all",
      render: (r) => (r.page ? <PageLink url={r.page}>{shortUrl(r.page)}</PageLink> : <span className="text-muted-foreground">No page</span>),
    },
    { key: "impressions", label: "Impr.", align: "right", render: (r) => num(r.metrics?.impressions) },
    {
      key: "clicks",
      label: "Clicks",
      align: "right",
      className: "whitespace-nowrap",
      render: (r) => (r.metrics?.prevClicks != null ? `${fmtNum(r.metrics.prevClicks)} → ${num(r.metrics.clicks)}` : num(r.metrics?.clicks)),
    },
    {
      key: "ctr",
      label: "CTR",
      align: "right",
      className: "whitespace-nowrap",
      render: (r) =>
        r.metrics?.ctr == null ? "—" : r.metrics.expectedCtr != null ? `${fmtPct(r.metrics.ctr)} of ${fmtPct(r.metrics.expectedCtr, 0)}` : fmtPct(r.metrics.ctr),
    },
    { key: "position", label: "Pos.", align: "right", render: (r) => fmtPosition(r.metrics?.position) },
    { key: "action", label: "", align: "right", className: "whitespace-nowrap", render: (r) => <ActionButtons companyId={companyId} item={r} /> },
  ];
  return (
    <Section
      title="Actions"
      actions={options.length > 2 ? <Segmented label="Action type" value={type} onChange={setType} options={options} /> : null}
    >
      <DataTable
        key={type}
        rowKey={(r) => `${r.type}|${r.query || ""}|${r.page || ""}`}
        rows={rows}
        columns={columns}
        limit={10}
        empty="Nothing to do."
      />
    </Section>
  );
}
