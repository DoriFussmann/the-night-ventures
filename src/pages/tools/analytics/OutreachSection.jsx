import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw, SlidersHorizontal } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, LabelList, Line, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { ErrorLine, Loading, Section } from "@/components/SectionBlocks";
import { getOutreach, listCalEventTypes, listOutreachCampaigns, removeOutreachSource, saveOutreachSource } from "./api";
import { fmtDate, fmtDay, fmtNum, fmtPct } from "./format";
import { DataTable, Delta, Pill, Segmented } from "./parts";
import OutreachControls from "./OutreachControls";
import OutreachDnc from "./OutreachDnc";
import OutreachReplies, { ReplyAlertsSetup } from "./OutreachReplies";
import { labelEvery } from "../../../../lib/analytics/outreach.js";

// Analytics → Outreach: an email campaign as Instantly counts it, in the look of
// Rupert's Campaign Analytics (a count per card, the rate it is judged by under it,
// footnotes on how each is worked out). Read-only: nothing here changes a campaign,
// except the Controls dialog (OutreachControls.jsx), which says so.

const RANGES = [
  { value: "today", label: "Today" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "all", label: "All time" },
];

const DAILY_CONFIG = {
  sent: { label: "Emails sent", color: "hsl(var(--chart-1))" },
  cumRate: { label: "Reply rate since start", color: "hsl(var(--chart-2))" },
};

const TONE_LABEL = { ok: "Healthy", warn: "Watch", bad: "Problem" };
const TONE_PILL = { ok: "good", warn: "warn", bad: "bad" };

function Card({ label, value, rate = "", note = "", delta = null, children = null }) {
  return (
    <div className="min-w-0 rounded-md border border-border px-3 py-3">
      <p className="truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="mt-1 flex flex-wrap items-baseline gap-1.5">
        <p className="text-2xl font-semibold tabular-nums">{value ?? "—"}</p>
        <Delta value={delta} className="" />
      </div>
      {rate ? (
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {rate}
          {note ? <sup className="ml-0.5 text-[9px]">{note}</sup> : null}
        </p>
      ) : null}
      {children}
    </div>
  );
}

function SmallTile({ label, value, sub = "", children = null, className = "" }) {
  return (
    <div className={`min-w-0 rounded-md border border-border px-3 py-2 ${className}`}>
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <p className="text-base font-semibold tabular-nums">{value ?? "—"}</p>
        {children}
      </div>
      {sub ? <p className="truncate text-[11px] text-muted-foreground">{sub}</p> : null}
    </div>
  );
}

function Cards({ data }) {
  if (data.cardsError) return <ErrorLine>{data.cardsError}</ErrorLine>;
  const c = data.cards;
  if (!c) return null;
  const t = c.totals;
  const visits = data.visits;
  return (
    <div className="space-y-3">
      {data.previousError ? <p className="text-[11px] text-muted-foreground">Changes not shown: the period before could not be loaded ({data.previousError}).</p> : null}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card label="Sent" value={fmtNum(t.sent)} delta={c.change?.sent} rate="first emails and follow-ups" />
        <Card label="Delivered" value={fmtNum(t.delivered)} delta={c.change?.delivered} rate={`${fmtPct(c.rates.delivered)} of sent`} />
        <Card label="Replied" value={fmtNum(t.replied)} delta={c.change?.replied} rate={`${fmtPct(c.rates.replied)} of delivered`} note="1" />
        {data.bookingsError ? (
          <Card label="Calls booked" value="—" rate="Cal.com could not be read" />
        ) : data.bookings ? (
          <Card
            label="Calls booked"
            value={fmtNum(data.bookings.fromEmail.total)}
            rate={`from email · ${fmtNum(data.bookings.all.total)} booked in all`}
            note="2"
          />
        ) : (
          <Card label="Meetings booked" value={fmtNum(t.meetings)} delta={c.change?.meetings} rate={`${fmtNum(t.interested)} interested`} note="2" />
        )}
      </div>
      {/* 6 tiles: 2 or 3 columns. 7 (with Cal.com): 2 or 4 columns, the last one wide, so no tile sits alone on a row. */}
      <div className={`grid gap-3 sm:grid-cols-2 ${data.bookings ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
        <SmallTile label="New people reached" value={fmtNum(t.newLeads)} sub="first email sent in this period" />
        {data.bookings ? (
          <SmallTile label="Booked per reply" value={fmtPct(t.replied ? data.bookings.fromEmail.total / t.replied : null, 0)} sub={`${fmtNum(t.meetings)} marked Meeting booked in Instantly`} />
        ) : null}
        <SmallTile label="Bounced" value={fmtNum(t.bounced)} sub={`${fmtPct(c.rates.bounced)} of sent`}>
          {c.bounceTone ? <Pill tone={TONE_PILL[c.bounceTone]}>{TONE_LABEL[c.bounceTone]}</Pill> : null}
        </SmallTile>
        <SmallTile label="Unsubscribed" value={fmtNum(t.unsubscribed)} />
        <SmallTile label="Link clicks" value={fmtNum(t.clicks)} sub="people, per email · if tracking is on" />
        <SmallTile
          label="Site visits from email"
          value={visits?.connected ? fmtNum(visits.sessions) : "—"}
          sub={visits?.connected ? `GA4 · utm_source=${visits.utmSource}` : data.visitsError ? "GA4 error" : "GA4 not connected"}
        />
        <SmallTile
          label="Key events from email"
          value={visits?.connected ? fmtNum(visits.keyEvents) : "—"}
          sub="GA4 conversions on those visits"
          className={data.bookings ? "sm:col-span-2" : ""}
        />
      </div>
    </div>
  );
}

/** One decimal under ten days, whole days from there. */
function fmtDays(days) {
  if (days == null) return "—";
  const n = days < 10 ? Math.floor(days * 10) / 10 : Math.floor(days);
  return `${fmtNum(n)} ${n === 1 ? "sending day" : "sending days"}`;
}

/**
 * Leads not yet contacted against the emails planned per day. Always counted from the
 * campaigns' start, whatever range is shown. Nothing is done about it here: leads are
 * added by hand (Lead Finder → the holding list → Controls → Refresh leads).
 */
function LeadsLeft({ data }) {
  if (data.runwayError) return <ErrorLine>Leads left could not be read: {data.runwayError}</ErrorLine>;
  const r = data.runway;
  if (!r) return null;
  const rows = r.campaigns.filter((c) => c.found);
  if (!rows.length) return null;
  const line = (c) => {
    if (!c.sending) return `${c.status}: not sending`;
    if (c.perDay == null) return "emails per day not known";
    if (c.left === 0) return "none left to contact";
    const plan =
      c.inboxLimit != null && c.inboxLimit === c.perDay
        ? `${fmtNum(c.perDay)} a day (${fmtNum(c.inboxes)} inboxes)`
        : `${fmtNum(c.perDay)} a day`;
    return `${plan} · ${fmtDays(c.days)}${c.lastDay ? ` · lasts through ${fmtDay(c.lastDay)}` : ""}`;
  };
  return (
    <div className={`rounded-md border px-3 py-2 ${r.alert ? "border-destructive bg-destructive/5" : "border-border"}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-xs text-muted-foreground">Leads left</p>
        <p className="text-base font-semibold tabular-nums">{fmtNum(r.left)}</p>
        {r.alert ? <Pill tone="bad">Add leads</Pill> : r.days != null ? <Pill tone="good">Enough</Pill> : null}
        {rows.length === 1 ? <p className="min-w-0 text-[11px] text-muted-foreground">{line(rows[0])}</p> : null}
      </div>
      {rows.length > 1 ? (
        <ul className="mt-1 space-y-0.5">
          {rows.map((c) => (
            <li key={c.id} className={`text-[11px] ${c.alert ? "font-medium text-destructive" : "text-muted-foreground"}`}>
              {c.name || c.id}: {fmtNum(c.left)} left · {line(c)}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-1 text-[11px] text-muted-foreground">
        {r.alert ? `${r.alertDays} sending days or fewer. ` : ""}
        Not yet contacted, since the start. Leads waiting in a holding list are not counted until Refresh leads moves them in.
        {rows.some((c) => c.followUps) ? " Follow-ups share the daily limit, so it lasts longer than shown." : ""}
      </p>
    </div>
  );
}

/** A number over a bar, only on the points labelEvery keeps (so labels never overlap). */
function BarLabel({ x, y, width, value, index, show }) {
  if (!show(index) || !value) return null;
  return (
    <text x={Number(x) + Number(width) / 2} y={Number(y) - 4} textAnchor="middle" fontSize={10} className="fill-foreground tabular-nums">
      {fmtNum(value)}
    </text>
  );
}

/** The cumulative reply rate over a point, as a whole percent (the tooltip has the exact value). */
function RateLabel({ x, y, value, index, show }) {
  if (!show(index) || value == null) return null;
  return (
    <text x={Number(x)} y={Number(y) - 8} textAnchor="middle" fontSize={10} fill="var(--color-cumRate)" className="tabular-nums">
      {fmtPct(value, 0)}
    </text>
  );
}

function DailyChart({ data }) {
  if (data.dailyError) return <ErrorLine>{data.dailyError}</ErrorLine>;
  const rows = (data.daily || []).map((d) => ({ ...d, date: d.day }));
  if (!rows.some((r) => r.sent || r.replied)) {
    return <p className="text-xs text-muted-foreground">Nothing sent in this period.</p>;
  }
  const show = labelEvery(rows.length);
  const hasRate = rows.some((r) => r.cumRate != null);
  return (
    <ChartContainer config={DAILY_CONFIG} className="aspect-auto h-full min-h-[14rem] w-full">
      <ComposedChart data={rows} margin={{ top: 22, right: 4, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="date" tickFormatter={fmtDay} tickLine={false} axisLine={false} minTickGap={16} />
        <YAxis yAxisId="left" tickLine={false} axisLine={false} width={36} allowDecimals={false} />
        {hasRate ? (
          <YAxis yAxisId="right" orientation="right" tickLine={false} axisLine={false} width={36} tickFormatter={(v) => fmtPct(v, 0)} domain={[0, "auto"]} />
        ) : null}
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_, p) => fmtDay(p?.[0]?.payload?.date)}
              formatter={(value, name, item) => (
                <div className="flex w-full items-center justify-between gap-3">
                  <span className="text-muted-foreground">{DAILY_CONFIG[name]?.label || name}</span>
                  <span className="font-mono font-medium tabular-nums text-foreground">
                    {name === "cumRate"
                      ? `${fmtPct(value)} (${fmtNum(item?.payload?.cumReplied)} of ${fmtNum(item?.payload?.cumSent)})`
                      : fmtNum(value)}
                  </span>
                </div>
              )}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />} />
        <Bar yAxisId="left" dataKey="sent" fill="var(--color-sent)" radius={[2, 2, 0, 0]} maxBarSize={36}>
          <LabelList dataKey="sent" content={(p) => <BarLabel {...p} show={show} />} />
        </Bar>
        {hasRate ? (
          <Line yAxisId="right" dataKey="cumRate" type="monotone" stroke="var(--color-cumRate)" strokeWidth={2} dot={rows.length <= 31} connectNulls>
            <LabelList dataKey="cumRate" content={(p) => <RateLabel {...p} show={show} />} />
          </Line>
        ) : null}
      </ComposedChart>
    </ChartContainer>
  );
}

/** The chart beside the cards: bars sent per day, line the reply rate since the campaigns started. */
function DailyPanel({ data }) {
  const cum = data.cumulative;
  return (
    <div className="flex h-full min-w-0 flex-col rounded-md border border-border px-3 py-3">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Emails sent per day</p>
      <p className="text-[11px] text-muted-foreground">Bars: emails sent. Line: replies ÷ emails sent, counted from the campaign&apos;s start.</p>
      <div className="mt-2 min-h-[14rem] flex-1">
        <DailyChart data={data} />
      </div>
      {data.cumulativeError ? <p className="mt-1 text-[11px] text-muted-foreground">Reply rate not shown: {data.cumulativeError}</p> : null}
      {cum?.capped ? (
        <p className="mt-1 text-[11px] text-muted-foreground">The reply rate counts from {fmtDay(cum.from)} {cum.from.slice(0, 4)}: at most 365 days back.</p>
      ) : null}
    </div>
  );
}

const rateCell = (key) => (row) => fmtPct(row[key]);

const STEP_COLUMNS = [
  { key: "label", label: "Email" },
  { key: "sent", label: "Sent", align: "right", render: (r) => fmtNum(r.sent) },
  { key: "replied", label: "Replies", align: "right", hint: "People who replied to this email, automatic replies excluded.", render: (r) => fmtNum(r.replied) },
  { key: "replyRate", label: "Reply rate", align: "right", render: rateCell("replyRate") },
  { key: "clicks", label: "Clicks", align: "right", render: (r) => fmtNum(r.clicks) },
  { key: "meetings", label: "Meetings", align: "right", hint: "Leads from this email now marked Meeting booked in Instantly.", render: (r) => fmtNum(r.meetings) },
];

const VARIANT_COLUMNS = [
  { key: "label", label: "Email", render: (r) => `${r.label} · ${r.variantLabel}` },
  ...STEP_COLUMNS.slice(1),
];

function Steps({ data }) {
  if (data.stepsError) return <ErrorLine>{data.stepsError}</ErrorLine>;
  const s = data.steps || { steps: [], variants: [] };
  return (
    <div className="space-y-4">
      <DataTable columns={STEP_COLUMNS} rows={s.steps} rowKey={(r) => String(r.step)} empty="Nothing sent in this period." />
      {s.variants.length ? (
        <div className="space-y-1">
          <p className="text-xs font-medium">A/B variants</p>
          <DataTable columns={VARIANT_COLUMNS} rows={s.variants} rowKey={(r) => `${r.step}-${r.variant}`} />
        </div>
      ) : null}
    </div>
  );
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
    hint: "Lead in campaign: the booker's address is a lead in these campaigns. Same company: another address at their company is. Link from email: the booking carries the campaign's utm_source.",
    render: (r) => (r.match ? <Pill tone="good">{r.match}</Pill> : <span className="text-muted-foreground">{r.source ? `No · ${r.source}` : "No"}</span>),
  },
];

function Bookings({ data }) {
  if (data.bookingsError) return <ErrorLine>{data.bookingsError}</ErrorLine>;
  const b = data.bookings;
  if (!b) {
    return <p className="text-xs text-muted-foreground">Add a Cal.com API key in Setup, below, to count the calls these emails book.</p>;
  }
  const f = b.fromEmail;
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        From email: {fmtNum(f.total)} booked · {fmtNum(f.upcoming)} upcoming · {fmtNum(f.held)} held · {fmtNum(f.noShow)} no-show
        {b.cancelled ? ` · ${fmtNum(b.cancelled)} cancelled` : ""}. All bookings in the period: {fmtNum(b.all.total)}.
        {b.unchecked ? ` ${fmtNum(b.unchecked)} bookers not checked against Instantly (over 100).` : ""}
        {b.lookupFailures ? ` ${fmtNum(b.lookupFailures)} Instantly lookups failed; those bookers may be missing from email.` : ""}
        {b.truncated ? " Only the latest 1,000 bookings were read." : ""}
      </p>
      <BookingTable rows={b.rows} />
    </div>
  );
}

function BookingTable({ rows }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.filter((r) => r.fromEmail);
  return (
    <div className="space-y-2">
      <Segmented
        label="Bookings shown"
        value={all ? "all" : "email"}
        onChange={(v) => setAll(v === "all")}
        options={[
          { value: "email", label: "From email" },
          { value: "all", label: "All bookings" },
        ]}
      />
      <DataTable columns={BOOKING_COLUMNS} rows={shown} rowKey={(r) => r.uid} empty={all ? "No bookings in this period." : "No bookings from email in this period."} />
    </div>
  );
}

const CAMPAIGN_COLUMNS = [
  { key: "name", label: "Campaign", render: (r) => r.name || <span className="font-mono text-muted-foreground">{r.id}</span> },
  { key: "status", label: "Status", render: (r) => <Pill tone={r.statusTone}>{r.status}</Pill> },
  { key: "leads", label: "Leads", align: "right", hint: "All leads in the campaign.", render: (r) => fmtNum(r.leads) },
  { key: "contacted", label: "Contacted", align: "right", hint: "Leads whose sequence has started (all time).", render: (r) => fmtNum(r.contacted) },
  { key: "sent", label: "Sent", align: "right", render: (r) => fmtNum(r.sent) },
  { key: "bounceRate", label: "Bounce rate", align: "right", render: rateCell("bounceRate") },
  { key: "replied", label: "Replies", align: "right", render: (r) => fmtNum(r.replied) },
  { key: "replyRate", label: "Reply rate", align: "right", render: rateCell("replyRate") },
];

function Campaigns({ data }) {
  if (data.campaignsError) return <ErrorLine>{data.campaignsError}</ErrorLine>;
  return <DataTable columns={CAMPAIGN_COLUMNS} rows={data.campaigns || []} rowKey={(r) => r.id} />;
}

const VISIT_COLUMNS = (first) => [
  { key: "name", label: first, className: "break-all" },
  { key: "sessions", label: "Visits", align: "right", render: (r) => fmtNum(r.sessions) },
  { key: "engaged", label: "Engaged", align: "right", render: (r) => fmtNum(r.engaged) },
  { key: "keyEvents", label: "Key events", align: "right", render: (r) => fmtNum(r.keyEvents) },
];

function Visits({ data, utmSource }) {
  if (data.visitsError) return <ErrorLine>{data.visitsError}</ErrorLine>;
  const v = data.visits;
  if (!v?.connected) {
    return <p className="text-xs text-muted-foreground">GA4 isn&apos;t connected for this company. Connect it in the Search view&apos;s Setup to see visits from email.</p>;
  }
  const example = `?utm_source=${utmSource}&utm_medium=email&utm_campaign=<campaign-name>`;
  return (
    <div className="space-y-4">
      {v.sessions === 0 ? (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>No visits tagged utm_source={utmSource} in this period.</p>
          <p>
            Add this to every link in the campaign&apos;s emails so GA4 can tell the visits apart:{" "}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">{example}</code>
          </p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <DataTable columns={VISIT_COLUMNS("utm_campaign")} rows={v.campaigns} rowKey={(r) => r.name} />
          <DataTable columns={VISIT_COLUMNS("Landing page")} rows={v.pages} rowKey={(r) => r.name} />
        </div>
      )}
    </div>
  );
}

const INBOX_COLUMNS = [
  { key: "email", label: "Inbox", className: "break-all" },
  { key: "score", label: "Health score", align: "right", hint: "Instantly's warm-up health score (0–100).", render: (r) => (r.score == null ? "—" : fmtNum(r.score)) },
  { key: "inboxRate", label: "Landed in inbox", align: "right", hint: "Warm-up emails that landed in the inbox, not spam.", render: rateCell("inboxRate") },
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

function Footnotes() {
  return (
    <div className="max-w-prose space-y-1 text-[11px] leading-relaxed text-muted-foreground">
      <p>
        Numbers come straight from Instantly. Days are UTC days. Delivered is sent minus bounced. Changes compare with the period of the same length just
        before.
      </p>
      <p>
        <sup className="mr-0.5">1</sup>Replied: people who replied, each email counted separately, out of delivered emails. Automatic replies such as
        out-of-office notes are not counted.
      </p>
      <p>
        <sup className="mr-0.5">2</sup>With Cal.com connected: calls booked in the period (cancelled and rescheduled-away bookings not counted) whose
        booker is a lead in these campaigns, works at the same company as one, or arrived through a link tagged with the campaign&apos;s utm_source.
        A rescheduled call counts once, in the period its new booking was made. Without it: leads marked Meeting booked in Instantly, which only moves when someone sets that status there.
      </p>
      <p>Bounced: watch from 3%, problem from 5%, judged once 30 emails are sent.</p>
    </div>
  );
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

export default function OutreachSection({ companyId }) {
  const [range, setRange] = useState("7");
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [controlsOpen, setControlsOpen] = useState(false);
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
  }, [load]);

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
  const names = (data?.campaigns || []).map((c) => c.name).filter(Boolean);
  const campaignNames = Object.fromEntries((data?.campaigns || []).map((c) => [c.id, c.name]));
  const replyCampaigns = setup.campaignIds.map((id) => ({ id, name: campaignNames[id] || "" }));
  const dim = loading ? "pointer-events-none space-y-6 opacity-60 transition-opacity" : "space-y-6 transition-opacity";
  const replies = <OutreachReplies companyId={companyId} campaigns={replyCampaigns} />;

  return (
    <div className="space-y-6">
      {setup.configured ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {names.length ? names.join(" · ") : `${setup.campaignIds.length} campaign${setup.campaignIds.length === 1 ? "" : "s"}`} · from Instantly
            {result.fetchedAt ? ` · loaded ${fmtDate(result.fetchedAt)}` : ""}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented label="Outreach range" value={range} onChange={setRange} options={RANGES} />
            <Button type="button" size="sm" variant="outline" onClick={() => setControlsOpen(true)}>
              <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
              Controls
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={load} disabled={loading}>
              {loading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
              Refresh
            </Button>
          </div>
        </div>
      ) : null}

      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {result.error ? <ErrorLine>{result.error}</ErrorLine> : null}

      {setup.configured && data ? (
        <div className={dim} aria-busy={loading}>
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="min-w-0 lg:col-span-2">
              <Cards data={data} />
              <div className="mt-3">
                <LeadsLeft data={data} />
              </div>
            </div>
            <div className="min-w-0">
              <DailyPanel data={data} />
            </div>
          </div>
        </div>
      ) : null}

      {/* One place in the tree whether or not the counts loaded, so it never mounts twice. */}
      {setup.configured ? replies : null}

      {setup.configured ? (
        <Section
          title="Do Not Contact"
          description="Everyone Refresh leads keeps out of this company's campaigns: people excluded, and people already contacted."
          collapsible
          defaultOpen={false}
        >
          <OutreachDnc companyId={companyId} campaignNames={campaignNames} version={dncVersion} />
        </Section>
      ) : null}

      {setup.configured && data ? (
        <div className={dim} aria-busy={loading}>
          <Section title="Calls booked" description="Cal.com bookings made in the period, and which came from these emails.">
            <Bookings data={data} />
          </Section>

          <Section title="By email in the sequence" description="How the first email and each follow-up perform; A/B variants when there are any.">
            <Steps data={data} />
          </Section>

          <Section title="Site visits from email" description="GA4 visits whose utm_source matches the campaign's links, and the key events on them.">
            <Visits data={data} utmSource={setup.utmSource} />
          </Section>

          <Section title="Campaigns" description="Each campaign in this view, for the period.">
            <Campaigns data={data} />
          </Section>

          <Section title="Sending inboxes" description="The inboxes these campaigns send from, with Instantly's warm-up health.">
            <Inboxes data={data} />
          </Section>

          <Footnotes />
        </div>
      ) : null}

      <Section
        title="Setup"
        description="The Instantly API key, the campaigns this company's view shows, and Cal.com for calls booked."
        collapsible
        defaultOpen={!setup.configured}
      >
        <Setup companyId={companyId} setup={setup} onSaved={load} />
      </Section>

      {setup.configured ? (
        <OutreachControls
          companyId={companyId}
          open={controlsOpen}
          onChanged={() => {
            controlsChanged.current = true;
          }}
          onOpenChange={(next) => {
            setControlsOpen(next);
            // Exclusions may have changed: the Do Not Contact list reads again.
            if (!next) setDncVersion((v) => v + 1);
            // Something was changed in Instantly: show the view as it is now.
            if (!next && controlsChanged.current) {
              controlsChanged.current = false;
              load();
            }
          }}
        />
      ) : null}
    </div>
  );
}
