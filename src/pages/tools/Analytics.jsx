import React, { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Loader2, RefreshCw, Settings, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorLine, Loading } from "@/components/SectionBlocks";
import { cn } from "@/lib/utils";
import { getAnalyticsSummary, refreshAnalytics, saveAnalyticsSettings } from "./analytics/api";
import { AI_OLD_AFTER_MS, freshness } from "../../../lib/analytics/freshness.js";
import { fmtDate } from "./analytics/format";
import { Pill, Segmented } from "./analytics/parts";
import Scorecard from "./analytics/Scorecard";
import { AiTrend, DEFAULT_METRIC, SearchTrend, TrafficTrend } from "./analytics/TrendCharts";
import SourcesSection from "./analytics/SourcesSection";
import PagesSection from "./analytics/PagesSection";
import AiSection from "./analytics/AiSection";
import AnswersSection from "./analytics/AnswersSection";
import OpportunitiesSection from "./analytics/OpportunitiesSection";
import SetupSection from "./analytics/SetupSection";
import EventsSection from "./analytics/EventsSection";
import OutreachSection from "./analytics/OutreachSection";

// Every view is laid out the same way: tiles, trend, breakdown, actions. One range for all of
// them (7 days unless changed); Setup and Outreach's Controls open from the header.

const RANGES = [
  { value: "7", label: "7 days" },
  { value: "28", label: "28 days" },
  { value: "90", label: "90 days" },
];
const ALL_TIME = { value: "all", label: "All" };

const VIEWS = [
  { value: "search", label: "Search" },
  { value: "ai", label: "AI" },
  { value: "traffic", label: "Traffic" },
  { value: "events", label: "Events" },
  { value: "outreach", label: "Outreach" },
];

function needsSetup(summary) {
  const s = summary?.setup;
  if (!s) return false;
  return !s.status?.gsc?.ok || !s.status?.ga4?.ok || !summary.bots?.installed;
}

function ViewTabs({ value, onChange }) {
  return (
    <div role="group" aria-label="Analytics view" className="flex flex-wrap border-b border-border">
      {VIEWS.map((v) => (
        <button
          key={v.value}
          type="button"
          aria-pressed={value === v.value}
          onClick={() => onChange(v.value)}
          className={cn(
            "-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === v.value ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
          )}
        >
          {v.label}
        </button>
      ))}
    </div>
  );
}

export default function Analytics() {
  const { companyId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = VIEWS.some((v) => v.value === searchParams.get("view")) ? searchParams.get("view") : "search";
  // "all" exists only in Outreach; every other view reads it as 7 days.
  const [range, setRange] = useState("7");
  const days = range === "all" ? 7 : Number(range);
  const setView = (next) => {
    const params = new URLSearchParams(searchParams);
    if (next === "search") params.delete("view");
    else params.set("view", next);
    setSearchParams(params, { replace: true });
    if (next !== "outreach" && range === "all") setRange("7");
  };
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(""); // "" | "refresh" | "ai" | "save"
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [metrics, setMetrics] = useState(DEFAULT_METRIC); // per view, the tile that is on the chart
  const [setupOpen, setSetupOpen] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [outreachReload, setOutreachReload] = useState(0);
  const [aiOffer, setAiOffer] = useState(false); // after a Refresh: offer the paid AI check
  const [outreach, setOutreach] = useState({ ready: false, configured: false, loading: false });
  const requestId = useRef(0);

  const load = useCallback(async () => {
    if (!companyId) return;
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const data = await getAnalyticsSummary(companyId, days);
      if (id === requestId.current) setSummary(data);
    } catch (err) {
      if (id === requestId.current) setError(err?.message || "Failed to load analytics");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [companyId, days]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    setOutreach({ ready: false, configured: false, loading: false });
  }, [companyId]);

  async function runAction(kind, fn, successMessage) {
    setBusy(kind);
    setActionError("");
    setNotice("");
    try {
      await fn();
      setNotice(successMessage);
      await load();
    } catch (err) {
      setActionError(err?.message || "Something went wrong");
    } finally {
      setBusy("");
    }
  }

  // One Refresh for every view: Search, Traffic and Events are pulled from Google and Bing (free, seconds);
  // Outreach is read again from Instantly; the AI view's paid check is then offered, never run unasked.
  const onRefresh = async () => {
    setAiOffer(false);
    setOutreachReload((n) => n + 1);
    await runAction("refresh", () => refreshAnalytics(companyId), "Data refreshed: Search, Traffic, Events and Outreach.");
    setAiOffer(true);
  };
  const onCheckAi = async () => {
    setAiOffer(false);
    await runAction("ai", () => refreshAnalytics(companyId, { ai: true }), "AI check done.");
  };
  const onSaveOverrides = (overrides) =>
    runAction("save", () => saveAnalyticsSettings(companyId, overrides), "Saved. Refresh to pull with the new settings.");

  const isOutreach = view === "outreach";
  const refreshing = busy === "refresh";
  const fresh = freshness(summary?.setup?.syncedAt);
  const aiAge = freshness(summary?.setup?.aiCheckedAt, Date.now(), AI_OLD_AFTER_MS);
  const aiPossible = Boolean(summary?.setup?.dataforseoConfigured && summary?.keywordCount);
  const setupNeeded = isOutreach ? outreach.ready && !outreach.configured : needsSetup(summary);

  return (
    <div className="space-y-4 pb-16">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">Analytics</h1>
        <div className="flex flex-wrap items-center gap-2">
          {summary ? (
            fresh.stale ? (
              <span className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
                {fresh.never ? "No data pulled yet. Refresh to get it." : `Out of date: last refreshed ${fmtDate(summary.setup.syncedAt)} (${fresh.age}). Refresh to update.`}
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">Up to date · refreshed {fresh.age}</span>
            )
          ) : null}
          {view === "events" ? (
            <Pill>Weekly</Pill>
          ) : (
            <Segmented label="Date range" value={range} onChange={setRange} options={isOutreach ? [...RANGES, ALL_TIME] : RANGES} />
          )}
          <Button type="button" size="sm" variant={summary && fresh.stale ? "default" : "outline"} onClick={onRefresh} disabled={Boolean(busy) || refreshing || !summary}>
            {refreshing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
            {busy === "refresh" ? "Refreshing…" : "Refresh"}
          </Button>
          {isOutreach && outreach.configured ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setControlsOpen(true)}>
              <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
              Controls
            </Button>
          ) : null}
          <Button type="button" size="sm" variant={setupNeeded ? "default" : "outline"} onClick={() => setSetupOpen(true)} disabled={isOutreach ? !outreach.ready : !summary}>
            <Settings className="mr-1.5 h-3.5 w-3.5" />
            Setup
          </Button>
        </div>
      </header>

      <ViewTabs value={view} onChange={setView} />

      {busy === "refresh" ? <p className="text-xs text-muted-foreground">Pulling Search Console, GA4 and Bing. A few seconds; a minute or two on the first run.</p> : null}
      {busy === "ai" ? <p className="text-xs text-muted-foreground">Running the AI check: one to three minutes. Keep this page open.</p> : null}
      {aiOffer && !busy && aiPossible ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
          <span className="text-foreground">
            {aiAge.never ? "The AI check has never been run." : `The AI check was last run ${fmtDate(summary.setup.aiCheckedAt)} (${aiAge.age})${aiAge.stale ? ", over a week old" : ""}.`}
            {" "}Run it now? It is paid: about $0.20 to $0.30, and takes one to three minutes.
          </span>
          <Button type="button" size="sm" variant={aiAge.stale ? "default" : "outline"} onClick={onCheckAi}>Run the AI check</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setAiOffer(false)}>Not now</Button>
        </div>
      ) : null}
      {actionError ? <ErrorLine>{actionError}</ErrorLine> : null}
      {notice ? <p className="text-xs text-emerald-700 dark:text-emerald-300">{notice}</p> : null}

      {loading && !summary ? (
        <Loading />
      ) : error && !summary ? (
        <ErrorLine>{error}</ErrorLine>
      ) : summary ? (
        <>
          {error ? <ErrorLine>{error}</ErrorLine> : null}
          {!summary.domain ? (
            <ErrorLine>No domain set for this company. Add it in AEO Playbook → Company.</ErrorLine>
          ) : null}
          <div className={loading && !isOutreach ? "pointer-events-none opacity-60 transition-opacity" : "transition-opacity"} aria-busy={loading && !isOutreach}>
            <div className="space-y-4">
              {view === "events" ? (
                <EventsSection key={companyId} companyId={companyId} />
              ) : isOutreach ? (
                <OutreachSection
                  key={companyId}
                  companyId={companyId}
                  range={range}
                  reloadKey={outreachReload}
                  controlsOpen={controlsOpen}
                  onControlsOpenChange={setControlsOpen}
                  setupOpen={setupOpen}
                  onSetupOpenChange={setSetupOpen}
                  onState={setOutreach}
                />
              ) : (
                <Scorecard summary={summary} view={view} metric={metrics[view]} onMetric={(id) => setMetrics((m) => ({ ...m, [view]: id }))} />
              )}

              {view === "search" ? (
                <>
                  <SearchTrend summary={summary} metric={metrics.search} />
                  <PagesSection key={`${companyId}-${days}`} pages={summary.pages} />
                  <OpportunitiesSection key={`${companyId}-${days}-search`} companyId={companyId} opportunities={summary.opportunities} />
                </>
              ) : null}

              {view === "ai" ? (
                <>
                  <AiTrend summary={summary} metric={metrics.ai} />
                  <AnswersSection answers={summary.ai.answers} companyId={companyId} />
                  <AiSection summary={summary} companyId={companyId} />
                </>
              ) : null}

              {view === "traffic" ? (
                <>
                  <TrafficTrend summary={summary} metric={metrics.traffic} />
                  <SourcesSection key={`${companyId}-${days}`} traffic={summary.traffic} />
                </>
              ) : null}
            </div>
          </div>

          {isOutreach ? null : (
            <Dialog open={setupOpen} onOpenChange={setSetupOpen}>
              <DialogContent className="flex max-h-[90vh] w-[calc(100%-2rem)] max-w-3xl flex-col gap-4 overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>Analytics setup</DialogTitle>
                  <DialogDescription>Connections, property overrides and AI crawler tracking.</DialogDescription>
                </DialogHeader>
                {actionError ? <ErrorLine>{actionError}</ErrorLine> : null}
                {notice ? <p className="text-xs text-emerald-700 dark:text-emerald-300">{notice}</p> : null}
                <SetupSection
                  setup={summary.setup}
                  domain={summary.domain}
                  botsInstalled={summary.bots.installed}
                  onSaveOverrides={onSaveOverrides}
                  saving={busy === "save"}
                />
              </DialogContent>
            </Dialog>
          )}
        </>
      ) : null}
    </div>
  );
}
