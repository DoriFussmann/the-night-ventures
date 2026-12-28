import React, { useState } from "react";
import { Info as InfoIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { deltaInfo } from "./format";

const TONE = {
  good: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  bad: "bg-red-500/10 text-red-700 dark:text-red-300",
  flat: "bg-muted text-muted-foreground",
};

/** Change vs previous period. */
export function Delta({ value, invert = false, absolute = false, className }) {
  const info = deltaInfo(value, { invert, absolute });
  if (!info) return null;
  return (
    <span
      className={cn(
        "inline-flex items-center rounded px-1 py-px text-[10px] font-medium tabular-nums",
        TONE[info.tone],
        className
      )}
      title="vs previous period"
    >
      {info.label}
    </span>
  );
}

/** The small "i" beside a tile's label: how the number is calculated, on hover, focus or tap. */
function Info({ label, children }) {
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`How ${label} is calculated`}
            className="shrink-0 rounded-full text-muted-foreground/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <InfoIcon className="h-3 w-3" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" align="start" className="max-w-xs whitespace-normal text-left font-normal leading-relaxed">
          {children}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Scorecard tile: a label, a number, its change. `info` says how the number is calculated
 * (shown from the "i"); `alert` outlines the tile in red; `children` sit beside the number.
 * With `onSelect` the whole tile is a button (it picks what the chart below shows) and
 * `selected` marks the one in use.
 */
export function Tile({ label, value, delta, invert, absolute, info = "", alert = false, onSelect = null, selected = false, children = null }) {
  return (
    <div
      className={cn(
        "relative min-w-0 rounded-md border px-3 py-2.5",
        alert ? "border-destructive" : selected ? "border-primary ring-1 ring-primary" : "border-border",
        onSelect && !selected ? "hover:border-foreground/40" : ""
      )}
    >
      {onSelect ? (
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          aria-label={`Show ${label} over time`}
          className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      ) : null}
      <div className="flex items-center gap-1">
        <p className="truncate text-xs text-muted-foreground">{label}</p>
        {info ? (
          <span className="relative z-10 inline-flex">
            <Info label={label}>{info}</Info>
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-baseline gap-1.5">
        <p className="text-xl font-semibold tabular-nums">{value ?? "—"}</p>
        <Delta value={delta} invert={invert} absolute={absolute} />
        {children}
      </div>
    </div>
  );
}

/** The row of tiles on top of every view. */
export function Tiles({ children }) {
  return <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">{children}</div>;
}

/** Legend-free chart key: a colored square and a name. */
export function Key({ color, children }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: color }} aria-hidden="true" />
      {children}
    </span>
  );
}

/** Column header; with a hint it shows an explanation on hover or keyboard focus. */
function HeaderLabel({ label, hint }) {
  if (!hint) return label;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="cursor-help rounded-sm underline decoration-dotted underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" className="max-w-xs whitespace-normal text-left font-normal leading-relaxed">
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Compact data table. columns: [{ key, label, hint, align, render, className, sortValue }].
 * A column with sortValue sorts on a click of its header; `defaultSort` is { key, dir: "desc" | "asc" }.
 * `limit` shows that many rows, with a button for the rest.
 */
export function DataTable({ columns, rows, empty = "No data.", rowKey, defaultSort = null, limit = 0 }) {
  const [sort, setSort] = useState(defaultSort);
  const [all, setAll] = useState(false);
  if (!rows?.length) return <p className="text-xs text-muted-foreground">{empty}</p>;
  const sortCol = sort ? columns.find((c) => c.key === sort.key && c.sortValue) : null;
  const sorted = sortCol
    ? [...rows].sort((a, b) => {
        const x = sortCol.sortValue(a);
        const y = sortCol.sortValue(b);
        const cmp = typeof x === "string" || typeof y === "string" ? String(x ?? "").localeCompare(String(y ?? "")) : (Number(x) || 0) - (Number(y) || 0);
        return sort.dir === "asc" ? cmp : -cmp;
      })
    : rows;
  const shown = limit && !all ? sorted.slice(0, limit) : sorted;
  const onSort = (c) => setSort((cur) => (cur?.key === c.key ? { key: c.key, dir: cur.dir === "desc" ? "asc" : "desc" } : { key: c.key, dir: "desc" }));
  return (
    <TooltipProvider delayDuration={150}>
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-border text-muted-foreground">
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                aria-sort={sortCol?.key === c.key ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                className={cn("px-2 py-1.5 font-medium", c.align === "right" ? "text-right" : "text-left")}
              >
                {c.sortValue ? (
                  <button
                    type="button"
                    onClick={() => onSort(c)}
                    className="rounded-sm font-medium hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {c.label}
                    {sortCol?.key === c.key ? <span aria-hidden="true">{sort.dir === "asc" ? " ↑" : " ↓"}</span> : null}
                  </button>
                ) : (
                  <HeaderLabel label={c.label} hint={c.hint} />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, i) => (
            <tr key={rowKey ? rowKey(row) : i} className="border-b border-border/60 last:border-0">
              {columns.map((c) => (
                <td
                  key={c.key}
                  className={cn(
                    "px-2 py-1.5 align-middle",
                    c.align === "right" ? "text-right tabular-nums" : "text-left",
                    c.className
                  )}
                >
                  {c.render ? c.render(row) : row[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {limit && sorted.length > limit ? (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className="mt-1 rounded-sm px-2 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {all ? "Show fewer" : `Show all ${sorted.length}`}
        </button>
      ) : null}
    </div>
    </TooltipProvider>
  );
}

/** Small segmented control. */
export function Segmented({ value, onChange, options, label, size = "sm" }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-md border border-border p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            size === "lg" ? "px-4 py-1.5 text-sm font-medium" : "px-2.5 py-1 text-xs",
            value === o.value
              ? size === "lg"
                ? "bg-primary text-primary-foreground"
                : "bg-accent text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** External link to a page URL, shown as its path. */
export function PageLink({ url, children }) {
  if (!url) return <span className="text-muted-foreground">—</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="break-all text-foreground underline-offset-2 hover:underline"
      title={url}
    >
      {children}
    </a>
  );
}

export function Pill({ children, tone = "muted" }) {
  const tones = {
    muted: "bg-muted text-muted-foreground",
    good: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    bad: "bg-red-500/10 text-red-700 dark:text-red-300",
    warn: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
    info: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
    // Solid: white on the info blue, readable in light and dark.
    strong: "bg-sky-700 text-white",
  };
  return (
    <span className={cn("inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium", tones[tone])}>
      {children}
    </span>
  );
}
