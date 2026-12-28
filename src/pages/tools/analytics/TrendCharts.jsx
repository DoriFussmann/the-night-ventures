import React, { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Section } from "@/components/SectionBlocks";
import { fmtDay, fmtNum } from "./format";
import { Key } from "./parts";

// The trend block of the Search, AI and Traffic views: one card per chart, the key in its header.

const C1 = "hsl(var(--chart-1))";
const C2 = "hsl(var(--chart-2))";
const C3 = "hsl(var(--chart-3))";
const C4 = "hsl(var(--chart-4))";
const C5 = "hsl(var(--chart-5))";

function bucketLabel(granularity) {
  return (value) => (granularity === "week" ? `Week of ${fmtDay(value)}` : fmtDay(value));
}

/** Tooltip row that also shows zero values (the default hides them). */
function rowFormatter(config) {
  return function formatRow(value, name, item) {
    const color = item?.color || item?.payload?.fill;
    return (
      <div className="flex w-full items-center gap-2">
        <span className="h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: color }} aria-hidden="true" />
        <span className="flex-1 text-muted-foreground">{config[name]?.label || name}</span>
        <span className="font-mono font-medium tabular-nums text-foreground">{value == null ? "—" : fmtNum(value)}</span>
      </div>
    );
  };
}

function Empty({ children }) {
  return (
    <p className="flex h-56 items-center justify-center rounded-md border border-dashed border-border px-4 text-center text-xs text-muted-foreground">
      {children}
    </p>
  );
}

function Keys({ config }) {
  return (
    <>
      {Object.entries(config).map(([key, c]) => (
        <Key key={key} color={c.color}>
          {c.label}
        </Key>
      ))}
    </>
  );
}

function hasValues(data, keys) {
  return (data || []).some((p) => keys.some((k) => Number(p[k]) > 0));
}

function tooltip(config, granularity) {
  return (
    <ChartTooltip
      content={
        <ChartTooltipContent
          labelFormatter={(_, payload) => bucketLabel(granularity)(payload?.[0]?.payload?.date)}
          formatter={rowFormatter(config)}
        />
      }
    />
  );
}

/** Bars, stacked when there are several series. */
function Bars({ data, config, granularity }) {
  const keys = Object.keys(config);
  return (
    <ChartContainer config={config} className="aspect-auto h-56 w-full">
      <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="date" tickFormatter={fmtDay} tickLine={false} axisLine={false} minTickGap={24} />
        <YAxis tickLine={false} axisLine={false} width={40} allowDecimals={false} />
        {tooltip(config, granularity)}
        {keys.map((key, i) => (
          <Bar key={key} dataKey={key} stackId="a" fill={`var(--color-${key})`} maxBarSize={56} radius={i === keys.length - 1 ? [2, 2, 0, 0] : 0} />
        ))}
      </BarChart>
    </ChartContainer>
  );
}

// What each Search tile puts on the chart: where its points come from and how they read.
const SEARCH_METRICS = {
  google_clicks: { label: "Google clicks", source: "gsc", value: (p) => p.clicks },
  google_impressions: { label: "Google impressions", source: "gsc", value: (p) => p.impressions },
  google_ctr: { label: "Google CTR", source: "gsc", value: (p) => (p.impressions > 0 ? (p.clicks / p.impressions) * 100 : null), unit: "%" },
  google_position: { label: "Google position", source: "gsc", value: (p) => p.position ?? null, reversed: true, decimals: true },
  bing_clicks: { label: "Bing clicks", source: "bing", value: (p) => p.clicks },
  organic_visits: { label: "Organic visits", source: "traffic", value: (p) => p.organic },
};
const NOT_CONNECTED = { gsc: "Search Console is not connected.", bing: "Bing is not connected.", traffic: "GA4 is not connected." };

/** The Search tile that is selected, over time. */
export function SearchTrend({ summary, metric = "google_clicks" }) {
  const m = SEARCH_METRICS[metric] || SEARCH_METRICS.google_clicks;
  const block = summary[m.source];
  const data = useMemo(() => (block?.series || []).map((p) => ({ date: p.date, value: m.value(p) })), [block, m]);
  const config = { value: { label: m.label, color: C1 } };
  const fmt = (v) => (v == null ? "—" : m.unit === "%" ? `${Number(v).toFixed(1)}%` : m.decimals ? Number(v).toFixed(1) : fmtNum(v));
  return (
    <Section title={m.label}>
      {!block ? (
        <Empty>{NOT_CONNECTED[m.source]}</Empty>
      ) : data.some((p) => p.value != null) ? (
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          <LineChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="date" tickFormatter={fmtDay} tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={44}
              allowDecimals={Boolean(m.unit || m.decimals)}
              reversed={Boolean(m.reversed)}
              domain={m.reversed ? [1, "auto"] : [0, "auto"]}
              tickFormatter={(v) => (m.unit === "%" ? `${v}%` : v)}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_, payload) => bucketLabel(summary.granularity)(payload?.[0]?.payload?.date)}
                  formatter={(value) => (
                    <div className="flex w-full items-center justify-between gap-3">
                      <span className="text-muted-foreground">{m.label}</span>
                      <span className="font-mono font-medium tabular-nums text-foreground">{fmt(value)}</span>
                    </div>
                  )}
                />
              }
            />
            <Line dataKey="value" type="monotone" stroke="var(--color-value)" strokeWidth={2} dot={data.length <= 14 ? { r: 2 } : false} connectNulls />
          </LineChart>
        </ChartContainer>
      ) : (
        <Empty>No data.</Empty>
      )}
    </Section>
  );
}

const AI_VISITS_CONFIG = { ai_sessions: { label: "AI visits", color: C1 } };

const CRAWLER_CONFIG = {
  ai_search: { label: "Search", color: C1 },
  ai_user: { label: "Live reads", color: C2 },
  ai_training: { label: "Training", color: C5 },
};

/** Visits from AI assistants, and AI crawler hits by type. */
export function AiTrends({ summary }) {
  const { traffic, bots, granularity } = summary;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="AI visits">
        {!traffic ? (
          <Empty>GA4 is not connected.</Empty>
        ) : hasValues(traffic.series, ["ai_sessions"]) ? (
          <Bars data={traffic.series} config={AI_VISITS_CONFIG} granularity={granularity} />
        ) : (
          <Empty>No AI visits.</Empty>
        )}
      </Section>
      <Section title="Crawler hits" actions={<Keys config={CRAWLER_CONFIG} />}>
        {!bots?.installed ? (
          <Empty>Crawler tracking is not installed.</Empty>
        ) : hasValues(bots.series, Object.keys(CRAWLER_CONFIG)) ? (
          <Bars data={bots.series} config={CRAWLER_CONFIG} granularity={granularity} />
        ) : (
          <Empty>No crawler hits.</Empty>
        )}
        {bots?.seriesPartial ? <p className="mt-1 text-[11px] text-muted-foreground">Partial: very high crawler volume.</p> : null}
      </Section>
    </div>
  );
}

const CHANNEL_CONFIG = {
  organic: { label: "Organic search", color: C2 },
  ai: { label: "AI assistants", color: C1 },
  direct: { label: "Direct", color: C3 },
  referral: { label: "Referral", color: C4 },
  social: { label: "Social", color: C5 },
  other: { label: "Other", color: "hsl(var(--border))" },
};

/** Visits per day or week, stacked by channel. */
export function TrafficTrend({ summary }) {
  const { traffic, granularity } = summary;
  const keys = Object.keys(CHANNEL_CONFIG);
  const config = Object.fromEntries(Object.entries(CHANNEL_CONFIG).filter(([key]) => hasValues(traffic?.series, [key])));
  return (
    <Section title="Visits by channel" actions={<Keys config={config} />}>
      {!traffic ? (
        <Empty>GA4 is not connected.</Empty>
      ) : hasValues(traffic.series, keys) ? (
        <Bars data={traffic.series} config={config} granularity={granularity} />
      ) : (
        <Empty>No visits.</Empty>
      )}
    </Section>
  );
}
