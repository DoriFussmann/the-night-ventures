import React, { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorLine, Loading, Section } from "@/components/SectionBlocks";
import { getOutreach, listCalEventTypes, listOutreachCampaigns, removeOutreachSource, saveOutreachSource } from "./api";
import { fmtDate, fmtDay, fmtNum, fmtPct } from "./format";
import { DataTable, Key, Pill, Segmented, Tile, Tiles } from "./parts";
import OutreachControls from "./OutreachControls";
import OutreachDnc from "./OutreachDnc";
import OutreachReplies, { ReplyAlertsSetup } from "./OutreachReplies";

// Analytics → Outreach: an email campaign as Instantly counts it, laid out like the other
// views (tiles, trend, breakdown, actions). Read-only: nothing here changes a campaign,
// except the Controls dialog (OutreachControls.jsx), which says so. The range, Refresh,
// Controls and Setup buttons live in the page header (Analytics.jsx).

const DAILY_CONFIG = {
  sent: { label: "Sent", color: "hsl(var(--chart-1))" },
  replied: { label: "Replies", color: "hsl(var(--foreground))" },
};

const TONE_LABEL = { ok: "Healthy", warn: "Watch", bad: "Problem" };
const TONE_PILL = { ok: "good", warn: "warn", bad: "bad" };

/** One decimal under ten days, whole days from there. */
function fmtDays(days) {
  if (days == null) return "";
  const n = days < 10 ? Math.floor(days * 10) / 10 : Math.floor(days);
  return `${fmtNum(n)} ${n === 1 ? "day" : "days"}`;
}

/**
 * The six tiles. Calls booked comes from Cal.com when it is connected, else from leads marked
 * Meeting booked in Instantly. Leads left counts from the campaigns' start, whatever the range,
 * and turns red when the sending days left reach the alert line.
 */
function Cards({ data }) {
  if (data.cardsError) return <ErrorLine>{data.cardsError}</ErrorLine>;
  const c = data.cards;
  if (!c) return null;
  const t = c.totals;
  // No campaign found in the all-time rows: nothing to count, so the tile stays empty.
  const r = data.runwayError || !data.runway?.campaigns?.some((c) => c.found) ? null : data.runway;
  return (
    <div className="space-y-2">
      {data.previousError ? <ErrorLine>Changes not shown: {data.previousError}</ErrorLine> : null}
      {data.runwayError ? <ErrorLine>Leads left could not be read: {data.runwayError}</ErrorLine> : null}
      <Tiles>
        <Tile label="Sent" info="Emails sent in the range, first emails and follow-ups, as Instantly counts them. Days are UTC days. The badge compares with the same number of days just before." value={fmtNum(t.sent)} delta={c.change?.sent} />
        <Tile label="Delivered" info="(Sent − bounced) ÷ sent." value={fmtPct(c.rates.delivered)} />
        <Tile label="Reply rate" info="People who replied ÷ delivered emails. Each email in the sequence counts separately; automatic replies such as out-of-office notes are not counted." value={fmtPct(c.rates.replied)} />
        {data.bookingsError ? (
          <Tile label="Calls booked" value="—" />
        ) : data.bookings ? (
          <Tile
            label="Calls booked"
            value={fmtNum(data.bookings.fromEmail.total)}
            info="Cal.com bookings made in the range by someone these emails reached: a lead in the campaigns, a colleague at the same company, or a visitor through a link tagged with the campaigns' utm_source. Cancelled bookings are not counted; a rescheduled call counts once."
          />
        ) : (
          <Tile label="Meetings booked" info="Leads marked Meeting booked in Instantly in the range. It only moves when someone sets that status there. Connect Cal.com in Setup to count real bookings." value={fmtNum(t.meetings)} delta={c.change?.meetings} />
        )}
        <Tile label="Bounce rate" info="Bounced ÷ sent. Watch from 3%, problem from 5%, judged once 30 emails are sent." value={fmtPct(c.rates.bounced)} alert={c.bounceTone === "bad"}>
          {c.bounceTone && c.bounceTone !== "ok" ? <Pill tone={TONE_PILL[c.bounceTone]}>{TONE_LABEL[c.bounceTone]}</Pill> : null}
        </Tile>
        <Tile label="Leads left" info="Leads in the campaigns not yet emailed, counted from the campaigns' start whatever the range. Days = leads left ÷ emails planned per sending day, for the campaign that runs out first. Red at the alert line." value={r ? fmtNum(r.left) : null} alert={Boolean(r?.alert)}>
          {r?.days != null ? <Pill tone={r.alert ? "bad" : "muted"}>{fmtDays(r.days)}</Pill> : null}
        </Tile>
      </Tiles>
    </div>
  );
}

function DailyChart({ data }) {
  if (data.dailyError) return <ErrorLine>{data.dailyError}</ErrorLine>;
  const rows = (data.daily || []).map((d) => ({ ...d, date: d.day }));
  if (!rows.some((r) => r.sent || r.replied)) {
    return <p className="text-xs text-muted-foreground">Nothing sent.</p>;
  }
  return (
    <ChartContainer config={DAILY_CONFIG} className="aspect-auto h-56 w-full">
      <ComposedChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="date" tickFormatter={fmtDay} tickLine={false} axisLine={false} minTickGap={16} />
        <YAxis yAxisId="left" tickLine={false} axisLine={false} width={36} allowDecimals={false} />
        <YAxis yAxisId="right" orientation="right" tickLine={false} axisLine={false} width={28} allowDecimals={false} />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_, p) => fmtDay(p?.[0]?.payload?.date)}
              formatter={(value, name) => (
                <div className="flex w-full items-center justify-between gap-3">
                  <span className="text-muted-foreground">{DAILY_CONFIG[name]?.label || name}</span>
                  <span className="font-mono font-medium tabular-nums text-foreground">{fmtNum(value)}</span>
                </div>
              )}
            />
          }
        />
        <Bar yAxisId="left" dataKey="sent" fill="var(--color-sent)" radius={[2, 2, 0, 0]} maxBarSize={56} />
        <Line yAxisId="right" dataKey="replied" type="monotone" stroke="var(--color-replied)" strokeWidth={2} dot={rows.length <= 31 ? { r: 2 } : false} />
      </ComposedChart>
    </ChartContainer>
  );
}

const rateCell = (key) => (row) => fmtPct(row[key]);

const STEP_COLUMNS = [
  { key: "label", label: "Email", render: (r) => (r.variantLabel ? `${r.label} · ${r.variantLabel}` : r.label) },
  { key: "sent", label: "Sent", align: "right", render: (r) => fmtNum(r.sent) },
  { key: "replied", label: "Replies", align: "right", render: (r) => fmtNum(r.replied) },
  { key: "replyRate", label: "Reply rate", align: "right", render: rateCell("replyRate") },
  { key: "clicks", label: "Clicks", align: "right", render: (r) => fmtNum(r.clicks) },
  { key: "meetings", label: "Meetings", align: "right", render: (r) => fmtNum(r.meetings) },
];

/** One row per email in the sequence; an email with A/B variants shows a row per variant instead. */
function Steps({ data }) {
  if (data.stepsError) return <ErrorLine>{data.stepsError}</ErrorLine>;
  const s = data.steps || { steps: [], variants: [] };
  const rows = s.steps.flatMap((step) => {
    const variants = s.variants.filter((v) => v.step === step.step);
    return variants.length > 1 ? variants : [step];
  });
  return <DataTable columns={STEP_COLUMNS} rows={rows} rowKey={(r) => `${r.step}-${r.variant ?? ""}`} empty="Nothing sent." />;
}

const STATUS_TONE = { Upcoming: "info", Held: "good", "No-show": "warn", Cancelled: "bad", Unconfirmed: "warn", Rescheduled: "muted" };

const BOOKING_COLUMNS = [
  {
    key: "name",
    label: "Who",
    render: (r) => (
      <span className="block min-w-0">
        <span className="block truncate">{r.name || r.email || "—"}</span>
        {r.name && r.email ? <span className="block truncate text-[11px] text-muted-foreground">{r.email}</span> : null}
      </span>
    ),
  },
  { key: "bookedAt", label: "Booked", render: (r) => (r.bookedAt ? fmtDate(r.bookedAt) : "—") },
  { key: "start", label: "Call", render: (r) => (r.start ? fmtDate(r.start) : "—") },
  { key: "status", label: "Status", render: (r) => <Pill tone={STATUS_TONE[r.status] || "muted"}>{r.status}</Pill> },
  {
    key: "match",
    label: "From email",
    render: (r) => (r.match ? <Pill tone="good">{r.match}</Pill> : <span className="text-muted-foreground">{r.source ? `No · ${r.source}` : "No"}</span>),
  },
];

/** Cal.com bookings made in the period: those that came from these emails, or all of them. */
function Bookings({ data }) {
  const [all, setAll] = useState(false);
  const b = data.bookingsError ? null : data.bookings;
  const rows = b ? (all ? b.rows : b.rows.filter((r) => r.fromEmail)) : [];
  const warnings = b
    ? [
        b.unchecked ? `${fmtNum(b.unchecked)} bookers not checked against Instantly.` : "",
        b.lookupFailures ? `${fmtNum(b.lookupFailures)} Instantly lookups failed.` : "",
        b.truncated ? "Only the latest 1,000 bookings were read." : "",
      ].filter(Boolean)
    : [];
  return (
    <Section
      title="Calls booked"
      actions={
        b ? (
          <Segmented
            label="Bookings shown"
            value={all ? "all" : "email"}
            onChange={(v) => setAll(v === "all")}
            options={[
              { value: "email", label: `From email ${fmtNum(b.fromEmail.total)}` },
              { value: "all", label: `All ${fmtNum(b.all.total)}` },
            ]}
          />
        ) : null
      }
    >
      {data.bookingsError ? (
        <ErrorLine>{data.bookingsError}</ErrorLine>
      ) : !b ? (
        <p className="text-xs text-muted-foreground">Cal.com is not connected.</p>
      ) : (
        <div className="space-y-2">
          {warnings.length ? <p className="text-[11px] text-muted-foreground">{warnings.join(" ")}</p> : null}
          <DataTable columns={all ? BOOKING_COLUMNS : BOOKING_COLUMNS.slice(0, 4)} rows={rows} rowKey={(r) => r.uid} limit={8} empty="No bookings." />
        </div>
      )}
    </Section>
  );
}

const CAMPAIGN_COLUMNS = [
  { key: "name", label: "Campaign", render: (r) => r.name || <span className="font-mono text-muted-foreground">{r.id}</span> },
  { key: "status", label: "Status", render: (r) => <Pill tone={r.statusTone}>{r.status}</Pill> },
  { key: "sent", label: "Sent", align: "right", render: (r) => fmtNum(r.sent) },
  { key: "bounceRate", label: "Bounce", align: "right", render: rateCell("bounceRate") },
  { key: "replyRate", label: "Reply rate", align: "right", render: rateCell("replyRate") },
  {
    key: "left",
    label: "Leads left",
    align: "right",
    render: (r) => (r.left == null ? "—" : <span className={r.leftAlert ? "font-semibold text-destructive" : undefined}>{fmtNum(r.left)}</span>),
  },
];

/** Each campaign for the period, with the leads it has left to contact. */
function Campaigns({ data }) {
  if (data.campaignsError) return <ErrorLine>{data.campaignsError}</ErrorLine>;
  const runway = new Map((data.runwayError ? [] : data.runway?.campaigns || []).filter((c) => c.found).map((c) => [c.id, c]));
  const rows = (data.campaigns || []).map((c) => ({ ...c, left: runway.get(c.id)?.left ?? null, leftAlert: Boolean(runway.get(c.id)?.alert) }));
  return <DataTable columns={CAMPAIGN_COLUMNS} rows={rows} rowKey={(r) => r.id} empty="No campaigns." />;
}

const VISIT_COLUMNS = (first) => [
  { key: "name", label: first, className: "break-all" },
  { key: "sessions", label: "Visits", align: "right", render: (r) => fmtNum(r.sessions) },
  { key: "engaged", label: "Engaged", align: "right", render: (r) => fmtNum(r.engaged) },
  { key: "keyEvents", label: "Key events", align: "right", render: (r) => fmtNum(r.keyEvents) },
];

/** GA4 visits tagged with the campaigns' utm_source, by landing page or by utm_campaign. */
function Visits({ data, utmSource }) {
  const [by, setBy] = useState("pages");
  const v = data.visitsError ? null : data.visits;
  const ready = Boolean(v?.connected && v.sessions > 0);
  return (
    <Section
      title="Site visits from email"
      actions={
        ready ? (
          <Segmented
            label="Group by"
            value={by}
            onChange={setBy}
            options={[
              { value: "pages", label: "Landing page" },
              { value: "campaigns", label: "Campaign" },
            ]}
          />
        ) : null
      }
    >
      {data.visitsError ? (
        <ErrorLine>{data.visitsError}</ErrorLine>
      ) : !v?.connected ? (
        <p className="text-xs text-muted-foreground">GA4 is not connected.</p>
      ) : !ready ? (
        <p className="text-xs text-muted-foreground">
          No visits tagged{" "}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">utm_source={utmSource}</code>.
        </p>
      ) : (
        <DataTable
          key={by}
          columns={VISIT_COLUMNS(by === "pages" ? "Landing page" : "Campaign")}
          rows={by === "pages" ? v.pages : v.campaigns}
          rowKey={(r) => r.name}
          limit={8}
        />
      )}
    </Section>
  );
}

const INBOX_COLUMNS = [
  { key: "email", label: "Inbox", className: "break-all" },
  { key: "score", label: "Health score", align: "right", render: (r) => (r.score == null ? "—" : fmtNum(r.score)) },
  { key: "inboxRate", label: "Landed in inbox", align: "right", render: rateCell("inboxRate") },
  {
    key: "tone",
    label: "",
    render: (r) => (r.tone === "muted" ? <Pill>Warm-up off</Pill> : <Pill tone={r.tone}>{r.tone === "good" ? "Healthy" : "Watch"}</Pill>),
  },
];

function Inboxes({ data }) {
  if (data.inboxesError) return <ErrorLine>{data.inboxesError}</ErrorLine>;
  return <DataTable columns={INBOX_COLUMNS} rows={data.inboxes || []} rowKey={(r) => r.email} empty="No sending inboxes found on these campaigns." />;
}

function Setup({ companyId, setup, onSaved }) {
  const [apiKey, setApiKey] = useState("");
  const [campaigns, setCampaigns] = useState(null);
  const [chosen, setChosen] = useState(setup.campaignIds || []);
  const [utmSource, setUtmSource] = useState(setup.utmSource || "instantly");
  const [calKey, setCalKey] = useState("");
  const [eventTypes, setEventTypes] = useState(null);
  const [typesNote, setTypesNote] = useState("");
  const [chosenTypes, setChosenTypes] = useState(setup.calEventTypes || []);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  // Reset the form only when the saved settings change, not on every reload of the view.
  const savedKey = `${setup.updatedAt || ""}|${(setup.campaignIds || []).join(",")}|${setup.utmSource || ""}|${(setup.calEventTypes || []).join(",")}`;
  useEffect(() => {
    setChosen(setup.campaignIds || []);
    setUtmSource(setup.utmSource || "instantly");
    setChosenTypes(setup.calEventTypes || []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  async function run(kind, fn) {
    setBusy(kind);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err?.message || "Something went wrong");
    } finally {
      setBusy("");
    }
  }

  const loadCampaigns = () =>
    run("list", async () => {
      const res = await listOutreachCampaigns(companyId, apiKey.trim());
      setCampaigns(res.campaigns || []);
    });
  const loadEventTypes = () =>
    run("types", async () => {
      const res = await listCalEventTypes(companyId, calKey.trim());
      setEventTypes(res.eventTypes || []);
      setTypesNote(res.note || "");
    });
  const save = (extra = {}) =>
    run(extra.calRemove ? "calRemove" : "save", async () => {
      await saveOutreachSource(companyId, {
        apiKey: apiKey.trim(),
        campaignIds: chosen,
        utmSource,
        calApiKey: calKey.trim(),
        calEventTypes: extra.calRemove ? [] : chosenTypes,
        ...extra,
      });
      setApiKey("");
      setCalKey("");
      if (extra.calRemove) setEventTypes(null);
      await onSaved();
    });
  const remove = () =>
    run("remove", async () => {
      await removeOutreachSource(companyId);
      setCampaigns(null);
      await onSaved();
    });

  const toggle = (id) => setChosen((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const toggleType = (slug) => setChosenTypes((list) => (list.includes(slug) ? list.filter((x) => x !== slug) : [...list, slug]));
  const canListTypes = Boolean(calKey.trim() || setup.hasCalKey);
  const shownTypes = eventTypes
    ? [...eventTypes, ...chosenTypes.filter((slug) => !eventTypes.some((t) => t.slug === slug)).map((slug) => ({ slug, title: slug, count: 0 }))]
    : null;
  const canList = Boolean(apiKey.trim() || setup.hasKey);
  // Saved campaigns not in the loaded list stay visible so they can be unticked.
  const shown = campaigns ? [...campaigns, ...chosen.filter((id) => !campaigns.some((c) => c.id === id)).map((id) => ({ id, name: "", status: "Not found" }))] : null;

  return (
    <div className="space-y-4 text-sm">
      <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <label className="space-y-1">
          <span className="text-xs font-medium">Instantly API key</span>
          <Input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={setup.hasKey ? `Saved (${setup.keyHint || "hidden"}) — paste a new one to replace it` : "Instantly → Settings → Integrations → API keys"}
          />
          <span className="block text-[11px] text-muted-foreground">
            Stored encrypted. Read access to campaigns and accounts is enough for this view; Controls also need write access to campaigns, accounts and leads.
          </span>
        </label>
        <label className="space-y-1">
          <span className="text-xs font-medium">utm_source on the campaign&apos;s links</span>
          <Input value={utmSource} onChange={(e) => setUtmSource(e.target.value)} placeholder="instantly" />
          <span className="block text-[11px] text-muted-foreground">Used to find visits from these emails in GA4.</span>
        </label>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={loadCampaigns} disabled={!canList || Boolean(busy)}>
            {busy === "list" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            {campaigns ? "Reload campaigns" : "Load campaigns"}
          </Button>
          <span className="text-xs text-muted-foreground">
            {chosen.length ? `${chosen.length} campaign${chosen.length === 1 ? "" : "s"} chosen` : "Choose the campaigns this company's view shows."}
          </span>
        </div>
        {shown ? (
          shown.length ? (
            <ul className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-border p-2">
              {shown.map((c) => (
                <li key={c.id}>
                  <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-accent">
                    <input type="checkbox" checked={chosen.includes(c.id)} onChange={() => toggle(c.id)} />
                    <span className="min-w-0 flex-1 truncate">{c.name || <span className="font-mono text-muted-foreground">{c.id}</span>}</span>
                    <Pill tone={c.status === "Active" ? "good" : c.status === "Not found" ? "bad" : "muted"}>{c.status}</Pill>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">No campaigns in this Instantly workspace.</p>
          )
        ) : null}
      </div>

      <div className="space-y-2 border-t border-border pt-4">
        <label className="block space-y-1">
          <span className="text-xs font-medium">Cal.com API key (optional, for calls booked)</span>
          <Input
            type="password"
            autoComplete="off"
            value={calKey}
            onChange={(e) => setCalKey(e.target.value)}
            placeholder={setup.hasCalKey ? `Saved (${setup.calKeyHint || "hidden"}) — paste a new one to replace it` : "Cal.com → Settings → Developer → API keys"}
          />
          <span className="block text-[11px] text-muted-foreground">Stored encrypted. Bookings are only read, never changed.</span>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={loadEventTypes} disabled={!canListTypes || Boolean(busy)}>
            {busy === "types" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            {eventTypes ? "Reload event types" : "Load event types"}
          </Button>
          <span className="text-xs text-muted-foreground">
            {chosenTypes.length ? `Counting ${chosenTypes.length} event type${chosenTypes.length === 1 ? "" : "s"}` : "Counting every event type"}
          </span>
        </div>
        {shownTypes ? (
          shownTypes.length ? (
            <ul className="space-y-1 rounded-md border border-border p-2">
              {shownTypes.map((t) => (
                <li key={t.slug}>
                  <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-accent">
                    <input type="checkbox" checked={chosenTypes.includes(t.slug)} onChange={() => toggleType(t.slug)} />
                    <span className="min-w-0 flex-1 truncate">{t.title}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{t.slug}</span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">{t.count ? `${t.count} in 180 days` : "none recently"}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">No event types found.</p>
          )
        ) : null}
        {typesNote ? <p className="text-xs text-muted-foreground">{typesNote}</p> : null}
        {setup.hasCalKey ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => save({ calRemove: true })} disabled={Boolean(busy)}>
            {busy === "calRemove" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            Disconnect Cal.com
          </Button>
        ) : null}
      </div>

      {error ? <ErrorLine>{error}</ErrorLine> : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={() => save()} disabled={Boolean(busy) || !chosen.length || !canList}>
          {busy === "save" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          Save
        </Button>
        {setup.hasKey ? (
          <Button type="button" size="sm" variant="ghost" onClick={remove} disabled={Boolean(busy)}>
            {busy === "remove" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            Disconnect
          </Button>
        ) : null}
        {setup.updatedAt ? <span className="text-[11px] text-muted-foreground">Last saved {fmtDate(setup.updatedAt)}</span> : null}
      </div>

      {setup.configured ? <ReplyAlertsSetup companyId={companyId} setup={setup} onSaved={onSaved} /> : null}
    </div>
  );
}

/**
 * @param {{
 *   companyId: string,
 *   range: string,                 "7" | "28" | "90" | "all", from the page header
 *   reloadKey: number,             a new value reads Instantly again (the header's Refresh)
 *   controlsOpen: boolean, onControlsOpenChange: (open: boolean) => void,
 *   setupOpen: boolean, onSetupOpenChange: (open: boolean) => void,
 *   onState: (state: { ready: boolean, configured: boolean, loading: boolean }) => void,
 * }} props
 */
export default function OutreachSection({ companyId, range, reloadKey, controlsOpen, onControlsOpenChange, setupOpen, onSetupOpenChange, onState }) {
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [dncVersion, setDncVersion] = useState(0);
  const controlsChanged = useRef(false);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const res = await getOutreach(companyId, range);
      if (id === requestId.current) setResult(res);
    } catch (err) {
      if (id === requestId.current) setError(err?.message || "Failed to load outreach");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [companyId, range]);

  useEffect(() => {
    load();
  }, [load, reloadKey]);

  const configured = Boolean(result?.setup?.configured);
  const ready = Boolean(result);
  useEffect(() => {
    onState?.({ ready, configured, loading });
  }, [onState, ready, configured, loading]);

  if (!result) {
    if (loading) return <Loading />;
    return (
      <div className="space-y-3">
        <ErrorLine>{error}</ErrorLine>
        <Button type="button" size="sm" variant="outline" onClick={load}>
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          Try again
        </Button>
      </div>
    );
  }

  const { setup, data } = result;
  const campaignNames = Object.fromEntries((data?.campaigns || []).map((c) => [c.id, c.name]));
  const replyCampaigns = setup.campaignIds.map((id) => ({ id, name: campaignNames[id] || "" }));
  const dim = loading ? "pointer-events-none space-y-4 opacity-60 transition-opacity" : "space-y-4 transition-opacity";

  return (
    <div className="space-y-4">
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {result.error ? <ErrorLine>{result.error}</ErrorLine> : null}

      {!setup.configured ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-dashed border-border px-4 py-6">
          <p className="text-sm text-muted-foreground">Outreach is not set up.</p>
          <Button type="button" size="sm" onClick={() => onSetupOpenChange(true)}>
            Open Setup
          </Button>
        </div>
      ) : null}

      {setup.configured && data ? (
        <div className={dim} aria-busy={loading}>
          <Cards data={data} />

          <Section
            title="Sent and replies"
            actions={
              <>
                <Key color={DAILY_CONFIG.sent.color}>Sent</Key>
                <Key color={DAILY_CONFIG.replied.color}>Replies</Key>
              </>
            }
          >
            <DailyChart data={data} />
          </Section>

          <div className="grid gap-4 lg:grid-cols-2">
            <Section title="Sequence">
              <Steps data={data} />
            </Section>
            <Section title="Campaigns">
              <Campaigns data={data} />
            </Section>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Bookings data={data} />
            <Visits data={data} utmSource={setup.utmSource} />
          </div>
        </div>
      ) : null}

      {/* One place in the tree whether or not the counts loaded, so it never mounts twice. */}
      {setup.configured ? <OutreachReplies companyId={companyId} campaigns={replyCampaigns} /> : null}

      <Dialog open={setupOpen} onOpenChange={onSetupOpenChange}>
        <DialogContent className="flex max-h-[90vh] w-[calc(100%-2rem)] max-w-3xl flex-col gap-4 overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Outreach setup</DialogTitle>
            <DialogDescription>The Instantly API key, the campaigns shown, and Cal.com for calls booked.</DialogDescription>
          </DialogHeader>
          <Setup companyId={companyId} setup={setup} onSaved={load} />
        </DialogContent>
      </Dialog>

      {setup.configured ? (
        <OutreachControls
          companyId={companyId}
          open={controlsOpen}
          onChanged={() => {
            controlsChanged.current = true;
            // Exclusions may have changed: the Do Not Contact list below reads again.
            setDncVersion((v) => v + 1);
          }}
          onOpenChange={(next) => {
            onControlsOpenChange(next);
            // Something was changed in Instantly: show the view as it is now.
            if (!next && controlsChanged.current) {
              controlsChanged.current = false;
              load();
            }
          }}
        >
          <div className="space-y-2 border-t border-border pt-4">
            <h3 className="text-sm font-semibold">Sending inboxes</h3>
            {data ? <Inboxes data={data} /> : null}
          </div>
          <div className="space-y-2 border-t border-border pt-4">
            <h3 className="text-sm font-semibold">Do Not Contact</h3>
            <OutreachDnc companyId={companyId} campaignNames={campaignNames} version={dncVersion} />
          </div>
        </OutreachControls>
      ) : null}
    </div>
  );
}
