import React, { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorLine, Loading } from "@/components/SectionBlocks";
import { applyOutreachExclusions, getOutreachReplies, getOutreachReply, saveOutreachAlerts } from "./api";
import { fmtDate, fmtNum, fmtPct } from "./format";
import { Pill } from "./parts";
import { ApplyResult } from "./OutreachControls";

// Analytics → Outreach → Replies: every reply to the company's saved campaigns, across
// all sending inboxes, read from Instantly. Read-only: nothing here marks mail read or
// answers it (that happens in Instantly's unibox). Mail is shown as plain text only.
// The one change it can make is excluding the person, through the Controls' exclusions.

const UNIBOX_URL = "https://app.instantly.ai/app/unibox";

const SELECT_CLASS =
  "h-8 rounded-md border border-input bg-transparent px-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";

function mergeRows(list, more) {
  const seen = new Set(list.map((r) => r.id));
  const out = [...list, ...more.filter((r) => !seen.has(r.id))];
  return out.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")) || a.id.localeCompare(b.id));
}

function ReplyRow({ row, campaignName, onOpen }) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(row)}
        className="flex w-full items-start gap-2 rounded px-2 py-2 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${row.unread ? "bg-sky-500" : "bg-transparent"}`}
          aria-label={row.unread ? "Unread" : undefined}
        />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className={`truncate ${row.unread ? "font-semibold" : "font-medium"}`}>{row.lead || row.from || "Unknown sender"}</span>
            <span className="truncate text-muted-foreground">{row.subject || "(no subject)"}</span>
          </span>
          {row.preview ? <span className="block truncate text-muted-foreground">{row.preview}</span> : null}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
            <span>to {row.inbox || "—"}</span>
            {campaignName ? <span>· {campaignName}</span> : null}
            {row.auto ? <Pill>Auto-reply</Pill> : null}
            {row.interest != null ? <span>· AI interest {fmtPct(row.interest, 0)}</span> : null}
          </span>
        </span>
        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{fmtDate(row.at)}</span>
      </button>
    </li>
  );
}

function ExcludeResult({ result }) {
  if (!result) return null;
  // Same report as Controls → Exclude people: only "confirmed deleted" when Instantly was checked again.
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium">Excluded from this campaign.</p>
      <ApplyResult applied={result} />
    </div>
  );
}

function ReplyDialog({ companyId, row, campaignName, onOpenChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [excludeError, setExcludeError] = useState("");
  const [excluded, setExcluded] = useState(null);

  useEffect(() => {
    if (!row) return undefined;
    let alive = true;
    setData(null);
    setError("");
    setConfirming(false);
    setExcludeError("");
    setExcluded(null);
    getOutreachReply(companyId, row.id).then(
      (res) => alive && setData(res),
      (err) => alive && setError(err?.message || "Could not load this reply")
    );
    return () => {
      alive = false;
    };
  }, [companyId, row]);

  async function exclude() {
    setBusy(true);
    setExcludeError("");
    try {
      const res = await applyOutreachExclusions(companyId, data.campaignId, {
        exclude: [{ email: data.lead, firstName: "", lastName: "", companyName: "" }],
        restore: [],
        recheck: [],
      });
      setExcluded(res);
      setConfirming(false);
    } catch (err) {
      setExcludeError(err?.message || "Could not exclude");
    } finally {
      setBusy(false);
    }
  }

  const alreadyExcluded = Boolean(data?.excluded || excluded);

  return (
    <Dialog open={Boolean(row)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words pr-6">{row?.subject || "(no subject)"}</DialogTitle>
          <DialogDescription>
            {row?.lead || row?.from || "Unknown sender"}
            {campaignName ? ` · ${campaignName}` : ""} · shown as plain text
          </DialogDescription>
        </DialogHeader>

        {error ? <ErrorLine>{error}</ErrorLine> : null}
        {!data && !error ? <Loading /> : null}

        {data ? (
          <div className="space-y-4">
            {data.threadError ? <p className="text-xs text-muted-foreground">{data.threadError}</p> : null}
            <ol className="space-y-3">
              {data.thread.map((m) => (
                <li
                  key={m.id}
                  className={`rounded-md border p-3 ${m.direction === "received" ? "border-border bg-card" : "border-dashed border-border bg-muted/40"}`}
                >
                  <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                    <Pill tone={m.direction === "received" ? "info" : "muted"}>{m.direction === "received" ? "Received" : "Sent"}</Pill>
                    <span className="break-all">
                      {m.from || "—"}
                      {m.to.length ? ` → ${m.to.join(", ")}` : ""}
                    </span>
                    <span className="ml-auto tabular-nums">{fmtDate(m.at)}</span>
                  </div>
                  {m.subject ? <p className="mb-1 break-words text-xs font-medium">{m.subject}</p> : null}
                  <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed">{m.body || "(no text)"}</pre>
                </li>
              ))}
            </ol>

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <Button asChild size="sm" variant="outline">
                <a href={UNIBOX_URL} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                  Open Instantly
                </a>
              </Button>
              {alreadyExcluded ? (
                <Button type="button" size="sm" variant="ghost" disabled>
                  Already excluded
                  {data.excludedBy && data.excludedBy !== data.lead ? ` (as ${data.excludedBy})` : ""}
                </Button>
              ) : confirming ? (
                <>
                  <span className="text-xs">Exclude {data.lead} from this campaign for good?</span>
                  <Button type="button" size="sm" variant="destructive" onClick={exclude} disabled={busy}>
                    {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                    Yes, exclude
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)} disabled={!data.lead}>
                  Exclude this person
                </Button>
              )}
            </div>
            {confirming ? (
              <p className="text-[11px] text-muted-foreground">
                Their leads are deleted from the campaign and its holding list, and they are never sent this campaign again. You can let them back in
                from Controls.
              </p>
            ) : null}
            {excludeError ? <ErrorLine>{excludeError}</ErrorLine> : null}
            <ExcludeResult result={excluded} />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * @param {{ companyId: string, campaigns: { id: string, name: string }[] }} props
 */
export default function OutreachReplies({ companyId, campaigns }) {
  const [campaignId, setCampaignId] = useState("");
  const [includeAuto, setIncludeAuto] = useState(false);
  const [rows, setRows] = useState([]);
  // The next page, tagged with the filter it belongs to; never sent for another filter.
  const [page, setPage] = useState(null); // { filter: string, cursor: object } | null
  const [autoHidden, setAutoHidden] = useState(0);
  const [loading, setLoading] = useState(""); // "" | "load" | "more"
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(null);
  const requestId = useRef(0);

  const names = Object.fromEntries((campaigns || []).map((c) => [c.id, c.name]));
  const campaignKey = (campaigns || []).map((c) => c.id).join(",");
  const filter = `${campaignId}|${includeAuto ? "auto" : ""}`;
  const cursor = page && page.filter === filter ? page.cursor : null;

  // A campaign no longer saved: back to all campaigns.
  useEffect(() => {
    if (campaignId && !campaignKey.split(",").includes(campaignId)) setCampaignId("");
  }, [campaignId, campaignKey]);

  const load = useCallback(
    async (more = null) => {
      const id = ++requestId.current;
      const tag = `${campaignId}|${includeAuto ? "auto" : ""}`;
      setLoading(more ? "more" : "load");
      setError("");
      if (!more) {
        // A fresh list: nothing from the previous filter stays on screen or in the cursor.
        setRows([]);
        setPage(null);
        setAutoHidden(0);
        setLoaded(false);
      }
      try {
        const res = await getOutreachReplies(companyId, { campaignId, includeAuto, cursor: more });
        if (id !== requestId.current) return;
        setRows((list) => (more ? mergeRows(list, res.rows || []) : mergeRows([], res.rows || [])));
        setAutoHidden((n) => (more ? n : 0) + (res.autoHidden || 0));
        setPage(res.cursor ? { filter: tag, cursor: res.cursor } : null);
        if (res.error) setError(res.error);
        setLoaded(true);
      } catch (err) {
        if (id === requestId.current) setError(err?.message || "Could not load replies");
      } finally {
        if (id === requestId.current) setLoading("");
      }
    },
    [companyId, campaignId, includeAuto]
  );

  useEffect(() => {
    load();
  }, [load]);

  const unread = rows.filter((r) => r.unread).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {(campaigns || []).length > 1 ? (
          <select
            aria-label="Campaign"
            className={SELECT_CLASS}
            value={campaignId}
            onChange={(e) => setCampaignId(e.target.value)}
            disabled={Boolean(loading)}
          >
            <option value="">All campaigns</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || c.id}
              </option>
            ))}
          </select>
        ) : null}
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={includeAuto} onChange={(e) => setIncludeAuto(e.target.checked)} disabled={Boolean(loading)} />
          Show auto-replies
        </label>
        <span className="text-xs text-muted-foreground">
          {loaded ? `${fmtNum(rows.length)} shown · ${fmtNum(unread)} unread${!includeAuto && autoHidden ? ` · ${fmtNum(autoHidden)} auto-replies hidden` : ""}` : ""}
        </span>
        <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={() => load()} disabled={Boolean(loading)}>
          {loading === "load" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
          Refresh
        </Button>
      </div>

      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {!loaded && loading ? <Loading label="Loading replies…" /> : null}

      {loaded ? (
        rows.length ? (
          <ul className="divide-y divide-border rounded-md border border-border">
            {rows.map((r) => (
              <ReplyRow key={r.id} row={r} campaignName={(campaigns || []).length > 1 ? names[r.campaignId] : ""} onOpen={setOpen} />
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">{cursor ? "None on this page." : "No replies yet."}</p>
        )
      ) : null}

      {cursor ? (
        <Button type="button" size="sm" variant="outline" onClick={() => load(cursor)} disabled={Boolean(loading)}>
          {loading === "more" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          Load more
        </Button>
      ) : null}

      <p className="text-[11px] text-muted-foreground">
        Read from Instantly&apos;s unibox. Opening a reply here does not mark it read; answer it in Instantly.
      </p>

      <ReplyDialog companyId={companyId} row={open} campaignName={names[open?.campaignId] || ""} onOpenChange={(next) => !next && setOpen(null)} />
    </div>
  );
}

function SaveReport({ report }) {
  if (!report) return null;
  const lines = [];
  if (report.created.length) lines.push(`Webhook created in Instantly for ${report.created.length} campaign${report.created.length === 1 ? "" : "s"}.`);
  if (report.created.some((c) => c.active === false)) lines.push("Instantly says one or more of them is not active.");
  if (report.deleted) lines.push(`${report.deleted} old webhook${report.deleted === 1 ? "" : "s"} deleted.`);
  return (
    <div className="space-y-0.5 text-xs">
      {lines.map((l) => (
        <p key={l} className="text-muted-foreground">
          {l}
        </p>
      ))}
      {report.createFailed.map((f) => (
        <p key={`c-${f.campaignId}`} className="text-destructive">
          Webhook not created for campaign {f.campaignId}: {f.error}
        </p>
      ))}
      {report.deleteFailed.map((f) => (
        <p key={`d-${f.hookId}`} className="text-destructive">
          Old webhook {f.hookId} could not be deleted ({f.error}).{" "}
          {(report.untracked || []).some((u) => u.hookId === f.hookId)
            ? "It is no longer tracked here: delete it in Instantly. Its deliveries are refused here."
            : "It is still tracked and will be deleted again on the next save; its deliveries are refused here."}
        </p>
      ))}
    </div>
  );
}

/**
 * Setup: the address new replies are emailed to.
 * @param {{ companyId: string, setup: any, onSaved: () => Promise<void> | void }} props
 */
export function ReplyAlertsSetup({ companyId, setup, onSaved }) {
  const alerts = setup.alerts || {};
  const [email, setEmail] = useState(alerts.email || "");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [report, setReport] = useState(null);

  useEffect(() => {
    setEmail(alerts.email || "");
  }, [alerts.email]);

  async function save(value) {
    setBusy(value ? "save" : "off");
    setError("");
    setReport(null);
    try {
      const res = await saveOutreachAlerts(companyId, value);
      setReport(res.report || null);
      await onSaved();
    } catch (err) {
      setError(err?.message || "Could not save");
    } finally {
      setBusy("");
    }
  }

  const total = (setup.campaignIds || []).length;
  const hooked = (alerts.hookedCampaigns || []).length;

  return (
    <div className="space-y-2 border-t border-border pt-4">
      <label className="block space-y-1">
        <span className="text-xs font-medium">Email me new replies</span>
        <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
        <span className="block text-[11px] text-muted-foreground">
          One email per batch of new replies to these campaigns. Out-of-office and other automatic replies are left out. Saving creates a webhook in
          Instantly for each campaign.
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => save(email.trim())} disabled={Boolean(busy) || !email.trim() || !setup.configured}>
          {busy === "save" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          {alerts.on ? "Save alerts" : "Turn on alerts"}
        </Button>
        {alerts.on ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => save("")} disabled={Boolean(busy)}>
            {busy === "off" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            Turn off
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        {alerts.on
          ? `On: new replies go to ${alerts.email}. Webhooks for ${hooked} of ${total} campaign${total === 1 ? "" : "s"}.${alerts.checkedAt ? ` Last checked ${fmtDate(alerts.checkedAt)}.` : ""}`
          : "Off."}
      </p>
      {alerts.on ? (
        <p className="text-xs text-muted-foreground">
          {alerts.hookAt
            ? `Last ping from Instantly: ${fmtDate(alerts.hookAt)}.`
            : "No ping from Instantly yet: until Instantly's first ping arrives, alerts may be late."}
        </p>
      ) : null}
      {alerts.campaignsChanged ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">Campaigns changed since alerts were saved: save alerts again to update the webhooks.</p>
      ) : null}
      {alerts.hooksFailed?.length ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          {`Instantly did not create the webhook for ${alerts.hooksFailed.length} campaign${alerts.hooksFailed.length === 1 ? "" : "s"}, so replies there may be late. Save alerts again to retry.`}
        </p>
      ) : null}
      {alerts.on && alerts.error ? <p className="text-xs text-destructive">Last check failed: {alerts.error}</p> : null}
      {!alerts.emailConfigured ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">Email sending is not configured on the server (RESEND_API_KEY), so no alert can be sent yet.</p>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <SaveReport report={report} />
    </div>
  );
}
