import React, { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Section } from "@/components/SectionBlocks";
import { fmtDay, fmtNum } from "./format";
import { Key, Segmented } from "./parts";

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

const SEARCH_CONFIG = {
  google: { label: "Google", color: C1 },
  bing: { label: "Bing", color: C4 },
};

const SEARCH_METRICS = [
  { value: "clicks", label: "Clicks" },
  { value: "impressions", label: "Impressions" },
];

/** Google and Bing on one chart, for clicks or impressions. */
export function SearchTrend({ summary }) {
  const { gsc, bing, granularity } = summary;
  const [metric, setMetric] = useState("clicks");
  const data = useMemo(() => {
    const g = gsc?.series || [];
    const b = bing?.series || [];
    // Weekly buckets end on each engine's own latest day, so their dates differ by a few
    // days: line them up from the newest bucket back, under Google's dates.
    if (granularity === "week") {
      const n = Math.max(g.length, b.length);
      return Array.from({ length: n }, (_, i) => {
        const gp = g[g.length - n + i];
        const bp = b[b.length - n + i];
        return { date: (gp || bp).date, google: gp?.[metric], bing: bp?.[metric] };
      });
    }
    const byDate = new Map();
    for (const [name, series] of [
      ["google", g],
      ["bing", b],
    ]) {
      for (const p of series) {
        const row = byDate.get(p.date) || { date: p.date };
        row[name] = p[metric];
        byDate.set(p.date, row);
      }
    }
    return [...byDate.values()].sort((a, b2) => String(a.date).localeCompare(String(b2.date)));
  }, [gsc, bing, metric, granularity]);
  const config = Object.fromEntries(Object.entries(SEARCH_CONFIG).filter(([key]) => (key === "google" ? gsc : bing)));
  return (
    <Section
      title={metric === "clicks" ? "Clicks" : "Impressions"}
      actions={
        <>
          <Keys config={config} />
          <Segmented label="Metric" value={metric} onChange={setMetric} options={SEARCH_METRICS} />
        </>
      }
    >
      {data.length ? (
        <ChartContainer config={config} className="aspect-auto h-56 w-full">
          <LineChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="date" tickFormatter={fmtDay} tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis tickLine={false} axisLine={false} width={44} allowDecimals={false} />
            {tooltip(config, granularity)}
            {Object.keys(config).map((key) => (
              <Line key={key} dataKey={key} type="monotone" stroke={`var(--color-${key})`} strokeWidth={2} dot={data.length <= 14 ? { r: 2 } : false} connectNulls />
            ))}
          </LineChart>
        </ChartContainer>
      ) : (
        <Empty>Search Console and Bing are not connected.</Empty>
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
