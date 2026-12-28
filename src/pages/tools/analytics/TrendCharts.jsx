import React, { useMemo } from "react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Section } from "@/components/SectionBlocks";
import { fmtDay, fmtNum } from "./format";
import { Key } from "./parts";

// The trend card of the Search, AI and Traffic views: the tile that is selected, over time.
// Each view has a table of metrics keyed by the tile's id (the same ids Scorecard.jsx uses).
// A metric is { label, source, lines | value, unit, decimals, reversed, points, weekly }:
//   source   the summary block it needs ("gsc", "bing", "traffic", "bots", "answers")
//   value    (point) => number, for one line; or
//   lines    [{ key, label, color, value }] for several
//   points   (summary) => the points, when they are not `summary[source].series`

const C1 = "hsl(var(--chart-1))";
const C2 = "hsl(var(--chart-2))";
const C5 = "hsl(var(--chart-5))";

const NOT_CONNECTED = {
  gsc: "Search Console is not connected.",
  bing: "Bing is not connected.",
  traffic: "GA4 is not connected.",
  bots: "Crawler tracking is not installed.",
  answers: "No prompts tested yet.",
};

function Empty({ children }) {
  return (
    <p className="flex h-56 items-center justify-center rounded-md border border-dashed border-border px-4 text-center text-xs text-muted-foreground">
      {children}
    </p>
  );
}

const pct = (part, whole) => (whole > 0 ? (part / whole) * 100 : null);

function connected(summary, source) {
  if (source === "bots") return Boolean(summary.bots?.installed);
  if (source === "answers") return Boolean(summary.ai?.answers);
  return Boolean(summary[source]);
}

function Trend({ summary, metric }) {
  const lines = useMemo(() => metric.lines || [{ key: "value", label: metric.label, color: C1, value: metric.value }], [metric]);
  const data = useMemo(() => {
    const points = metric.points ? metric.points(summary) : summary[metric.source]?.series || [];
    return points.map((p) => ({ date: p.date, ...Object.fromEntries(lines.map((l) => [l.key, l.value(p)])) }));
  }, [summary, metric, lines]);
  const config = Object.fromEntries(lines.map((l) => [l.key, { label: l.label, color: l.color }]));
  const fmt = (v) => (v == null ? "—" : metric.unit === "%" ? `${Number(v).toFixed(1)}%` : metric.decimals ? Number(v).toFixed(1) : fmtNum(v));
  const label = (date) => (metric.weekly === false || summary.granularity !== "week" ? fmtDay(date) : `Week of ${fmtDay(date)}`);
  const has = data.some((p) => lines.some((l) => p[l.key] != null));
  return (
    <Section
      title={metric.label}
      actions={
        lines.length > 1
          ? lines.map((l) => (
              <Key key={l.key} color={l.color}>
                {l.label}
              </Key>
            ))
          : null
      }
    >
      {!connected(summary, metric.source) ? (
        <Empty>{NOT_CONNECTED[metric.source]}</Empty>
      ) : has ? (
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          <LineChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="date" tickFormatter={fmtDay} tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={44}
              allowDecimals={Boolean(metric.unit || metric.decimals)}
              reversed={Boolean(metric.reversed)}
              domain={metric.reversed ? [1, "auto"] : [0, "auto"]}
              tickFormatter={(v) => (metric.unit === "%" ? `${v}%` : v)}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_, payload) => label(payload?.[0]?.payload?.date)}
                  formatter={(value, name, item) => (
                    <div className="flex w-full items-center gap-2">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: item?.color }} aria-hidden="true" />
                      <span className="flex-1 text-muted-foreground">{config[name]?.label || name}</span>
                      <span className="font-mono font-medium tabular-nums text-foreground">{fmt(value)}</span>
                    </div>
                  )}
                />
              }
            />
            {lines.map((l) => (
              <Line key={l.key} dataKey={l.key} type="monotone" stroke={`var(--color-${l.key})`} strokeWidth={2} dot={data.length <= 14 ? { r: 2 } : false} connectNulls />
            ))}
          </LineChart>
        </ChartContainer>
      ) : (
        <Empty>No data.</Empty>
      )}
    </Section>
  );
}

const SEARCH_METRICS = {
  google_clicks: { label: "Google clicks", source: "gsc", value: (p) => p.clicks },
  google_impressions: { label: "Google impressions", source: "gsc", value: (p) => p.impressions },
  google_ctr: { label: "Google CTR", source: "gsc", value: (p) => pct(p.clicks, p.impressions), unit: "%" },
  google_position: { label: "Google position", source: "gsc", value: (p) => p.position ?? null, reversed: true, decimals: true },
  bing_clicks: { label: "Bing clicks", source: "bing", value: (p) => p.clicks },
  organic_visits: { label: "Organic visits", source: "traffic", value: (p) => p.organic },
};

// One point per test cycle (oldest first): Prompt Tests run when someone runs them, not daily.
const cyclePoints = (summary) => [...(summary.ai?.answers?.cycles || [])].reverse().map((c) => ({ ...c, date: String(c.at).slice(0, 10) }));

const AI_METRICS = {
  named: { label: "Named in answers, per test cycle", source: "answers", points: cyclePoints, value: (c) => pct(c.named, c.prompts), unit: "%", weekly: false },
  cited: { label: "Cited as a source, per test cycle", source: "answers", points: cyclePoints, value: (c) => pct(c.cited, c.prompts), unit: "%", weekly: false },
  overviews: { label: "AI Overviews citing you", source: "bots", points: (s) => s.bots?.series || [], value: (p) => p.cited ?? null },
  ai_visits: { label: "AI visits", source: "traffic", value: (p) => p.ai_sessions },
  live_reads: { label: "Live reads", source: "bots", value: (p) => p.ai_user },
  crawler_hits: {
    label: "Crawler hits",
    source: "bots",
    lines: [
      { key: "ai_search", label: "Search", color: C1, value: (p) => p.ai_search },
      { key: "ai_user", label: "Live reads", color: C2, value: (p) => p.ai_user },
      { key: "ai_training", label: "Training", color: C5, value: (p) => p.ai_training },
    ],
  },
};

const TRAFFIC_METRICS = {
  visits: { label: "Visits", source: "traffic", value: (p) => p.sessions },
  engaged: { label: "Engaged", source: "traffic", value: (p) => (p.engaged_rate == null ? null : p.engaged_rate * 100), unit: "%" },
  organic: { label: "Organic search", source: "traffic", value: (p) => p.organic },
  ai: { label: "AI assistants", source: "traffic", value: (p) => p.ai },
  direct: { label: "Direct", source: "traffic", value: (p) => p.direct },
  other: { label: "Other sources", source: "traffic", value: (p) => (p.referral || 0) + (p.social || 0) + (p.other || 0) },
};

export const DEFAULT_METRIC = { search: "google_clicks", ai: "ai_visits", traffic: "visits" };

export function SearchTrend({ summary, metric }) {
  return <Trend summary={summary} metric={SEARCH_METRICS[metric] || SEARCH_METRICS[DEFAULT_METRIC.search]} />;
}

export function AiTrend({ summary, metric }) {
  return <Trend summary={summary} metric={AI_METRICS[metric] || AI_METRICS[DEFAULT_METRIC.ai]} />;
}

export function TrafficTrend({ summary, metric }) {
  return <Trend summary={summary} metric={TRAFFIC_METRICS[metric] || TRAFFIC_METRICS[DEFAULT_METRIC.traffic]} />;
}
