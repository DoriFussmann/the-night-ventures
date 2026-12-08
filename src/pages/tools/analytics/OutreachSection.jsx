import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { ErrorLine, Loading, Section } from "@/components/SectionBlocks";
import { getOutreach, listOutreachCampaigns, removeOutreachSource, saveOutreachSource } from "./api";
import { fmtDate, fmtDay, fmtNum, fmtPct } from "./format";
import { DataTable, Delta, Pill, Segmented } from "./parts";

// Analytics → Outreach: an email campaign as Instantly counts it, in the look of
// Rupert's Campaign Analytics (a count per card, the rate it is judged by under it,
// footnotes on how each is worked out). Read-only: nothing here changes a campaign.

const RANGES = [
  { value: "today", label: "Today" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "all", label: "All time" },
];

const DAILY_CONFIG = {
  sent: { label: "Emails sent", color: "hsl(var(--chart-1))" },
  replied: { label: "Replies", color: "hsl(var(--chart-2))" },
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

function SmallTile({ label, value, sub = "", children = null }) {
  return (
    <div className="min-w-0 rounded-md border border-border px-3 py-2">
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
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Card label="Sent" value={fmtNum(t.sent)} delta={c.change?.sent} rate="first emails and follow-ups" />
        <Card label="Delivered" value={fmtNum(t.delivered)} delta={c.change?.delivered} rate={`${fmtPct(c.rates.delivered)} of sent`} />
        <Card label="Opened" value={fmtNum(t.opened)} delta={c.change?.opened} rate={`${fmtPct(c.rates.opened)} of delivered`} note="1" />
        <Card label="Replied" value={fmtNum(t.replied)} delta={c.change?.replied} rate={`${fmtPct(c.rates.replied)} of delivered`} note="2" />
        <Card label="Meetings booked" value={fmtNum(t.meetings)} delta={c.change?.meetings} rate={`${fmtNum(t.interested)} interested`} note="3" />
      </div>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <SmallTile label="New people reached" value={fmtNum(t.newLeads)} sub="first email sent in this period" />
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
        />
      </div>
    </div>
  );
}

function DailyChart({ data }) {
  if (data.dailyError) return <ErrorLine>{data.dailyError}</ErrorLine>;
  const rows = (data.daily || []).map((d) => ({ ...d, date: d.day }));
  if (!rows.some((r) => r.sent || r.replied)) {
    return <p className="text-xs text-muted-foreground">Nothing sent in this period.</p>;
  }
  return (
    <ChartContainer config={DAILY_CONFIG} className="aspect-auto h-56 w-full">
      <ComposedChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="date" tickFormatter={fmtDay} tickLine={false} axisLine={false} minTickGap={16} />
        <YAxis yAxisId="left" tickLine={false} axisLine={false} width={36} allowDecimals={false} />
        <YAxis yAxisId="right" orientation="right" tickLine={false} axisLine={false} width={28} allowDecimals={false} />
        <ChartTooltip content={<ChartTooltipContent labelFormatter={(_, p) => fmtDay(p?.[0]?.payload?.date)} />} />
        <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />} />
        <Bar yAxisId="left" dataKey="sent" fill="var(--color-sent)" radius={[2, 2, 0, 0]} maxBarSize={36} />
        <Line yAxisId="right" dataKey="replied" type="monotone" stroke="var(--color-replied)" strokeWidth={2} dot={rows.length <= 31} />
      </ComposedChart>
    </ChartContainer>
  );
}

const rateCell = (key) => (row) => fmtPct(row[key]);

const STEP_COLUMNS = [
  { key: "label", label: "Email" },
  { key: "sent", label: "Sent", align: "right", render: (r) => fmtNum(r.sent) },
  { key: "opened", label: "Opened", align: "right", hint: "People who opened this email at least once.", render: (r) => fmtNum(r.opened) },
  { key: "openRate", label: "Open rate", align: "right", render: rateCell("openRate") },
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
        <sup className="mr-0.5">1</sup>Opened: people who opened an email at least once, each email in the sequence counted separately, out of delivered
        emails. Opens come from a tiny image in the email, so they are an estimate: some email apps block it, and some (Apple Mail) load it on their own.
      </p>
      <p>
        <sup className="mr-0.5">2</sup>Replied: people who replied, each email counted separately, out of delivered emails. Automatic replies such as
        out-of-office notes are not counted.
      </p>
      <p>
        <sup className="mr-0.5">3</sup>Meetings booked and interested: leads marked with that status in Instantly. They only move when someone sets the
        status there.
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
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  // Reset the form only when the saved settings change, not on every reload of the view.
  const savedKey = `${setup.updatedAt || ""}|${(setup.campaignIds || []).join(",")}|${setup.utmSource || ""}`;
  useEffect(() => {
    setChosen(setup.campaignIds || []);
    setUtmSource(setup.utmSource || "instantly");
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
  const save = () =>
    run("save", async () => {
      await saveOutreachSource(companyId, { apiKey: apiKey.trim(), campaignIds: chosen, utmSource });
      setApiKey("");
      await onSaved();
    });
  const remove = () =>
    run("remove", async () => {
      await removeOutreachSource(companyId);
      setCampaigns(null);
      await onSaved();
    });

  const toggle = (id) => setChosen((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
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
          <span className="block text-[11px] text-muted-foreground">Stored encrypted. Read access to campaigns and accounts is enough.</span>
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

      {error ? <ErrorLine>{error}</ErrorLine> : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={save} disabled={Boolean(busy) || !chosen.length || !canList}>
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
    </div>
  );
}

export default function OutreachSection({ companyId }) {
  const [range, setRange] = useState("7");
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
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
        <div className={loading ? "pointer-events-none space-y-6 opacity-60 transition-opacity" : "space-y-6 transition-opacity"} aria-busy={loading}>
          <Cards data={data} />

          <Section title="Emails sent per day" description="First emails and follow-ups, with the replies that came in each day.">
            <DailyChart data={data} />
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
        description="The Instantly API key and the campaigns this company's view shows."
        collapsible
        defaultOpen={!setup.configured}
      >
        <Setup companyId={companyId} setup={setup} onSaved={load} />
      </Section>
    </div>
  );
}
