import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, ExternalLink, Loader2, MoreHorizontal, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ErrorLine, Loading } from "@/components/SectionBlocks";
import {
  excludeOutreachThreads,
  getOutreachTriage,
  moveOutreachThread,
  openOutreachThread,
  resolveOutreachThread,
  saveOutreachAlerts,
} from "./api";
import { fmtDate, fmtNum } from "./format";
import { Pill } from "./parts";

// Analytics → Outreach → Replies: a daily triage the CEO can empty. Every reply to the
// company's saved campaigns, one row per person and campaign, sorted by AI into
// Interest / Not sure / No interest, and Resolved once dealt with. Mail is shown as
// plain text only and is answered in Instantly's unibox. A certain "no interest" is
// excluded automatically (server side); "Exclude this person" does it by hand.

const UNIBOX_URL = "https://app.instantly.ai/app/unibox";

const GROUPS = [
  { key: "interest", label: "Interest" },
  { key: "not_sure", label: "Not sure" },
  { key: "no_interest", label: "No interest" },
  { key: "resolved", label: "Resolved" },
];
const CLASS_LABEL = { interest: "Interest", not_sure: "Not sure", no_interest: "No interest" };

const rowKey = (r) => `${r.campaignId}|${r.lead}`;
const byTime = (a, b) => String(b.at || "").localeCompare(String(a.at || "")) || a.lead.localeCompare(b.lead);

/** The four groups from a flat list (same rules as the server's groupThreads). */
function groupRows(rows) {
  const open = rows.filter((r) => !r.resolved).sort(byTime);
  return {
    interest: open.filter((r) => r.class === "interest"),
    not_sure: open.filter((r) => r.class === "not_sure"),
    no_interest: open.filter((r) => r.class === "no_interest"),
    resolved: rows
      .filter((r) => r.resolved)
      .sort((a, b) => String(b.resolvedAt || "").localeCompare(String(a.resolvedAt || "")) || byTime(a, b)),
  };
}

function stopLine(stop) {
  if (!stop) return "";
  const v = stop.stopOnReply;
  const word = v === true ? "yes" : v === false ? "no" : "unknown";
  const auto = stop.stopOnAutoReply === true ? " (also on automatic replies)" : stop.stopOnAutoReply === false ? " (not on automatic replies)" : "";
  return `Instantly stops the sequence when someone replies: ${word}${v === true ? auto : ""}.`;
}

/** The CEO may exclude this address by hand: an older certain "no", or automatic exclusion failed. */
const canExcludeByHand = (r) => !r.excluded && !r.resolved && (r.notExcludedYet || r.excludeGaveUp || Boolean(r.excludeError));

function ThreadRow({ row, campaignName, busy, onOpen, onResolve, onMove, onExclude }) {
  return (
    <li className="flex items-start gap-1 px-1 py-1">
      <button
        type="button"
        onClick={() => onOpen(row)}
        className="flex min-w-0 flex-1 items-start gap-2 rounded px-1 py-1 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${row.unread ? "bg-sky-600" : "bg-transparent"}`} aria-hidden="true" />
        {row.unread ? <span className="sr-only">Unread.</span> : null}
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className={`truncate ${row.unread ? "font-semibold" : "font-medium"}`}>{row.name ? `${row.name} · ${row.lead}` : row.lead}</span>
            <span className="truncate text-muted-foreground">{row.subject || "(no subject)"}</span>
          </span>
          {row.preview ? <span className="block truncate text-muted-foreground">{row.preview}</span> : null}
          {row.reason ? <span className="block truncate text-[11px] italic text-muted-foreground">{row.reason}</span> : null}
          <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="tabular-nums">{fmtDate(row.at)}</span>
            {campaignName ? <span>· {campaignName}</span> : null}
            {row.notice ? <Pill>Not a reply</Pill> : row.auto ? <Pill>Auto-reply</Pill> : null}
            {row.manual ? <Pill>Moved by you</Pill> : null}
            {row.excluded ? <Pill tone="warn">Excluded</Pill> : null}
            {row.excludedEarlier ? <Pill>Excluded earlier</Pill> : null}
            {row.notExcludedYet ? <Pill tone="warn">Not excluded yet</Pill> : null}
            {row.excludeError ? (
              <span title={`${row.excludeError}. New leads with this address are still kept out wherever it is on the excluded list.`}>
                <Pill tone="bad">{row.excludeGaveUp ? "Not confirmed gone — stopped retrying" : "Not confirmed gone — will retry"}</Pill>
              </span>
            ) : null}
          </span>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
        {canExcludeByHand(row) ? (
          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy} onClick={() => onExclude([row])}>
            Exclude this address
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={busy} onClick={() => onResolve(row, !row.resolved)}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : row.resolved ? "Reopen" : "Resolved"}
        </Button>
        {!row.resolved ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0" disabled={busy} aria-label="Move to another group">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {Object.entries(CLASS_LABEL)
                .filter(([k]) => k !== row.class)
                .map(([k, label]) => (
                  <DropdownMenuItem key={k} onSelect={() => onMove(row, k)}>
                    Move to {label}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </li>
  );
}

/** What "Exclude this address" did, said plainly (per address: excluded, not confirmed, not reached). */
function ExcludeResult({ result }) {
  if (!result) return null;
  const r = (result.results || [])[0];
  if (!r) return null;
  const text =
    r.outcome === "excluded"
      ? "Excluded: this address is on the excluded list of every campaign here, and Instantly confirmed its leads are gone."
      : r.outcome === "already"
        ? "This address was already excluded."
        : r.outcome === "left"
          ? "Not started: not enough time left. Try again."
          : `Not confirmed: ${r.error || "the exclusion failed"}`;
  return <p className={`text-xs ${r.outcome === "excluded" || r.outcome === "already" ? "" : "text-destructive"}`}>{text}</p>;
}

function ThreadDialog({ companyId, row, campaignName, onOpenChange, onRow, onResolve, resolving }) {
  // Address-only exclusion across the saved campaigns (the same action as the row button).
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [excludeError, setExcludeError] = useState("");
  const [excluded, setExcluded] = useState(null);
  const key = row ? rowKey(row) : "";

  useEffect(() => {
    if (!key) return undefined;
    const [campaignId, lead] = key.split("|");
    let alive = true;
    setData(null);
    setError("");
    setConfirming(false);
    setExcludeError("");
    setExcluded(null);
    openOutreachThread(companyId, campaignId, lead).then(
      (res) => {
        if (!alive) return;
        setData(res);
        if (res.row) onRow(res.row);
      },
      (err) => alive && setError(err?.message || "Could not load this reply")
    );
    return () => {
      alive = false;
    };
  }, [companyId, key, onRow]);

  async function exclude() {
    setBusy(true);
    setExcludeError("");
    try {
      const res = await excludeOutreachThreads(companyId, [{ campaignId: row.campaignId, leadEmail: row.lead }]);
      setExcluded(res);
      const updated = (res.results || [])[0]?.row;
      if (updated) onRow(updated);
      setConfirming(false);
    } catch (err) {
      setExcludeError(err?.message || "Could not exclude");
    } finally {
      setBusy(false);
    }
  }

  const addressExcluded = Boolean(row?.excluded);

  return (
    <Dialog open={Boolean(row)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="break-words pr-6">{row?.subject || "(no subject)"}</DialogTitle>
          <DialogDescription>
            {row?.name ? `${row.name} · ` : ""}
            {row?.lead || "Unknown sender"}
            {campaignName ? ` · ${campaignName}` : ""} · newest first, shown as plain text
          </DialogDescription>
        </DialogHeader>

        {row?.reason ? (
          <p className="text-xs text-muted-foreground">
            {row.notice ? "" : `${CLASS_LABEL[row.class] || ""}: `}
            {row.reason}
          </p>
        ) : null}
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
                    <Pill tone="strong">{m.direction === "received" ? "Received" : "Sent"}</Pill>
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
              <Button type="button" size="sm" variant="outline" disabled={resolving} onClick={() => onResolve(row, !row.resolved)}>
                {resolving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                {row?.resolved ? "Reopen" : "Resolved"}
              </Button>
              <Button asChild size="sm" variant="outline">
                <a href={UNIBOX_URL} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                  Answer in Instantly
                </a>
              </Button>
              {addressExcluded ? (
                <Button type="button" size="sm" variant="ghost" disabled>
                  Address excluded
                </Button>
              ) : confirming ? (
                <>
                  <span className="text-xs">Exclude {row.lead} from every campaign here for good?</span>
                  <Button type="button" size="sm" variant="destructive" onClick={exclude} disabled={busy}>
                    {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                    Yes, exclude
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)} disabled={!row?.lead}>
                  Exclude this address
                </Button>
              )}
            </div>
            {!addressExcluded && data.excluded ? (
              <p className="text-[11px] text-muted-foreground">
                Already excluded from this campaign in Controls{data.excludedBy && data.excludedBy !== data.lead ? ` (as ${data.excludedBy})` : ""}.
              </p>
            ) : null}
            {confirming ? (
              <p className="text-[11px] text-muted-foreground">
                Only this address: its leads are deleted from every campaign here and their holding lists, and it is never sent these campaigns
                again. You can let it back in from Controls.
              </p>
            ) : null}
            <p className="text-[11px] text-muted-foreground">
              To exclude the person at every address they use, use Controls → Exclude people.
            </p>
            {row?.excludeError ? (
              <p className="text-xs text-destructive">
                {row.excludeError}
                {row.excludeGaveUp ? " No longer retried automatically." : " Retried automatically later."} New leads with this address are still kept out
                wherever it is on the excluded list.
              </p>
            ) : null}
            {row?.notExcludedYet ? (
              <p className="text-xs text-muted-foreground">
                A clear &quot;stop&quot; from before sorting started: not excluded automatically. Use &quot;Exclude this address&quot; in the list.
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
  const [panelOpen, setPanelOpen] = useState(false);
  const [group, setGroup] = useState(null);
  const [rows, setRows] = useState([]);
  // Resolved threads older than the 50 the server sends (counted, not listed).
  const [olderResolved, setOlderResolved] = useState(0);
  const [info, setInfo] = useState(null); // { pending, stop, syncError, truncated, campaigns }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [open, setOpen] = useState(null);
  const requestId = useRef(0);

  const names = useMemo(() => {
    const out = Object.fromEntries((campaigns || []).map((c) => [c.id, c.name]));
    for (const c of info?.campaigns || []) if (c.name && !out[c.id]) out[c.id] = c.name;
    return out;
  }, [campaigns, info]);
  const multi = (campaigns || []).length > 1;
  // Setup's campaigns changed: load again.
  const campaignKey = (campaigns || []).map((c) => c.id).join(",");

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const res = await getOutreachTriage(companyId);
      if (id !== requestId.current) return;
      const g = res.groups || {};
      setRows([...(g.interest || []), ...(g.not_sure || []), ...(g.no_interest || []), ...(g.resolved || [])]);
      setOlderResolved(Math.max(0, (res.counts?.resolved || 0) - (g.resolved || []).length));
      setInfo({
        pending: res.pending || 0,
        stop: res.stop,
        syncError: res.syncError || "",
        truncated: Boolean(res.truncated),
        campaigns: res.campaigns || [],
        noAiKey: Boolean(res.noAiKey),
      });
    } catch (err) {
      if (id === requestId.current) setError(err?.message || "Could not load replies");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
    // campaignKey: reload when Setup's campaigns change.
  }, [companyId, campaignKey]);

  useEffect(() => {
    load();
  }, [load]);

  const replaceRow = useCallback((next) => {
    setRows((list) => list.map((r) => (rowKey(r) === rowKey(next) ? next : r)));
    setOpen((cur) => (cur && rowKey(cur) === rowKey(next) ? next : cur));
  }, []);

  async function resolve(row, resolved) {
    setBusyKey(rowKey(row));
    setActionError("");
    try {
      const res = await resolveOutreachThread(companyId, row.campaignId, row.lead, resolved);
      replaceRow(res.row);
    } catch (err) {
      setActionError(err?.message || "Could not change it");
    } finally {
      setBusyKey("");
    }
  }

  const [excludeReport, setExcludeReport] = useState("");
  async function excludeRows(list) {
    if (!list.length) return;
    setBusyKey(list.length === 1 ? rowKey(list[0]) : "all");
    setActionError("");
    setExcludeReport("");
    let excluded = 0;
    let failed = 0;
    let left = 0;
    try {
      for (let i = 0; i < list.length; i += 50) {
        const batch = list.slice(i, i + 50);
        const res = await excludeOutreachThreads(
          companyId,
          batch.map((r) => ({ campaignId: r.campaignId, leadEmail: r.lead }))
        );
        for (const r of res.results || []) if (r.row) replaceRow(r.row);
        excluded += res.excluded || 0;
        failed += res.failed || 0;
        left += res.left || 0;
        if (res.left) {
          left += list.length - i - batch.length;
          break;
        }
      }
      setExcludeReport(
        [
          `${fmtNum(excluded)} address${excluded === 1 ? "" : "es"} excluded`,
          failed ? `${fmtNum(failed)} failed (see the red tags)` : "",
          left ? `${fmtNum(left)} not reached in time: click again` : "",
        ]
          .filter(Boolean)
          .join(" · ")
      );
    } catch (err) {
      setActionError(err?.message || "Could not exclude");
    } finally {
      setBusyKey("");
    }
  }

  async function move(row, cls) {
    setBusyKey(rowKey(row));
    setActionError("");
    try {
      const res = await moveOutreachThread(companyId, row.campaignId, row.lead, cls);
      replaceRow(res.row);
    } catch (err) {
      setActionError(err?.message || "Could not move it");
    } finally {
      setBusyKey("");
    }
  }

  const groups = groupRows(rows);
  const counts = {
    interest: groups.interest.length,
    not_sure: groups.not_sure.length,
    no_interest: groups.no_interest.length,
    resolved: groups.resolved.length + olderResolved,
  };
  const unread = rows.filter((r) => !r.resolved && r.unread).length;
  const pending = rows.filter((r) => !r.resolved && r.pending).length;

  return (
    <section className="rounded-lg border border-border bg-card">
      <header className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3 ${panelOpen ? "border-b border-border" : ""}`}>
        <button
          type="button"
          onClick={() => setPanelOpen((v) => !v)}
          aria-expanded={panelOpen}
          className="min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span role="heading" aria-level={2} className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <ChevronRight className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${panelOpen ? "rotate-90" : ""}`} />
            Replies
            {unread > 0 ? <Pill tone="strong">{fmtNum(unread)} unread</Pill> : null}
            {loading && !rows.length ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" /> : null}
          </span>
          <span className="block pl-[22px] text-xs text-muted-foreground">
            {`${fmtNum(counts.interest)} interest · ${fmtNum(counts.not_sure)} not sure · ${fmtNum(counts.no_interest)} no interest · ${fmtNum(counts.resolved)} resolved`}
          </span>
        </button>
        {panelOpen ? (
          <Button type="button" size="sm" variant="outline" onClick={load} disabled={loading}>
            {loading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
            Refresh
          </Button>
        ) : null}
      </header>
      <div className={`space-y-3 px-4 py-4 ${panelOpen ? "" : "hidden"}`}>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        {actionError ? <ErrorLine>{actionError}</ErrorLine> : null}
        {excludeReport ? <p className="text-xs">{excludeReport}.</p> : null}
        {info?.noAiKey ? <p className="text-xs text-amber-700 dark:text-amber-300">Sorting is off: no AI key configured.</p> : null}
        {info?.syncError ? <p className="text-xs text-amber-700 dark:text-amber-300">Instantly could not be read in full just now: {info.syncError}</p> : null}
        {pending > 0 ? (
          <p className="text-xs text-muted-foreground">
            {fmtNum(pending)} repl{pending === 1 ? "y" : "ies"} still being sorted — refresh in a minute.
          </p>
        ) : null}

        <div className="divide-y divide-border rounded-md border border-border">
          {GROUPS.map((g) => {
            const list = groups[g.key];
            const isOpen = group === g.key;
            return (
              <div key={g.key}>
                <button
                  type="button"
                  onClick={() => setGroup(isOpen ? null : g.key)}
                  aria-expanded={isOpen}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${isOpen ? "rotate-90" : ""}`} />
                  <span>{g.label}</span>
                  <span className="tabular-nums text-muted-foreground">{fmtNum(counts[g.key])}</span>
                  {g.key !== "resolved" && list.some((r) => r.unread) ? (
                    <>
                      <span className="ml-1 h-2 w-2 rounded-full bg-sky-600" aria-hidden="true" />
                      <span className="sr-only">Has unread replies.</span>
                    </>
                  ) : null}
                </button>
                {isOpen && g.key === "no_interest" && list.some((r) => r.notExcludedYet) ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
                    <span>
                      Clear &quot;stop&quot; replies from before sorting started are not excluded automatically. Each address is excluded only as that
                      address, from every campaign here.
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      disabled={Boolean(busyKey)}
                      onClick={() => excludeRows(list.filter((r) => r.notExcludedYet))}
                    >
                      {busyKey === "all" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                      Exclude all {fmtNum(list.filter((r) => r.notExcludedYet).length)}
                    </Button>
                  </div>
                ) : null}
                {isOpen ? (
                  list.length ? (
                    <ul className="divide-y divide-border border-t border-border">
                      {list.map((r) => (
                        <ThreadRow
                          key={rowKey(r)}
                          row={r}
                          campaignName={multi ? names[r.campaignId] : ""}
                          busy={busyKey === rowKey(r) || busyKey === "all"}
                          onOpen={setOpen}
                          onResolve={resolve}
                          onMove={move}
                          onExclude={excludeRows}
                        />
                      ))}
                      {g.key === "resolved" && olderResolved > 0 ? (
                        <li className="px-3 py-2 text-[11px] text-muted-foreground">And {fmtNum(olderResolved)} resolved earlier, not listed.</li>
                      ) : null}
                    </ul>
                  ) : (
                    <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">Nothing here.</p>
                  )
                ) : null}
              </div>
            );
          })}
        </div>

        <div className="space-y-0.5 text-[11px] text-muted-foreground">
          {info?.stop ? <p>{stopLine(info.stop)}</p> : null}
          <p>
            One row per address and campaign, with their latest reply. Sorted by AI: only a clear yes is Interest and only a clear request to stop is No
            interest; everything else is Not sure. A clear request to stop that arrives after sorting started excludes that address (only that
            address) from every campaign here automatically, unless the same address answered differently in another campaign since. A new reply
            reopens a resolved row; an automatic reply does not. Reminders from your own Superhuman are not replies: they go straight to Resolved. Answer in Instantly&apos;s unibox.
          </p>
        </div>
      </div>

      <ThreadDialog
        companyId={companyId}
        row={open}
        campaignName={names[open?.campaignId] || ""}
        onOpenChange={(next) => !next && setOpen(null)}
        onRow={replaceRow}
        onResolve={resolve}
        resolving={Boolean(open) && busyKey === (open ? rowKey(open) : "")}
      />
    </section>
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
 * Setup: the address the daily summary of replies (5pm Pacific) goes to. Saving also
 * creates the Instantly webhooks that sort replies as they arrive.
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
        <span className="text-xs font-medium">Daily summary of replies at 5pm Pacific</span>
        <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
        <span className="block text-[11px] text-muted-foreground">
          One email a day at 5pm Pacific with the open replies in Interest and Not sure (automatic replies counted on one line), and how many said
          no. It is sent every day: on a day with nothing open it says so. Saving also creates a webhook in Instantly for each campaign, so replies are sorted as they
          arrive.
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => save(email.trim())} disabled={Boolean(busy) || !email.trim() || !setup.configured}>
          {busy === "save" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          {alerts.on ? "Save" : "Turn on"}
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
          ? `On: the summary goes to ${alerts.email}. Webhooks for ${hooked} of ${total} campaign${total === 1 ? "" : "s"}.${alerts.digestSentOn ? ` Last summary sent for ${alerts.digestSentOn} (Pacific).` : " No summary sent yet."}`
          : "Off: no summary is sent, and replies are sorted only when the Replies panel is opened."}
      </p>
      {alerts.on ? (
        <p className="text-xs text-muted-foreground">
          {alerts.hookAt
            ? `Last ping from Instantly: ${fmtDate(alerts.hookAt)}${alerts.checkedAt ? `; last sort on arrival started ${fmtDate(alerts.checkedAt)}` : ""}.`
            : "No ping from Instantly yet: until it comes, replies are sorted when the panel is opened and before the summary."}
        </p>
      ) : null}
      {alerts.campaignsChanged ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">Campaigns changed since this was saved: save again to update the webhooks.</p>
      ) : null}
      {alerts.hooksFailed?.length ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          {`Instantly did not create the webhook for ${alerts.hooksFailed.length} campaign${alerts.hooksFailed.length === 1 ? "" : "s"}, so replies there are sorted later. Save again to retry.`}
        </p>
      ) : null}
      {alerts.on && alerts.error ? <p className="text-xs text-destructive">Last problem: {alerts.error}</p> : null}
      {!alerts.emailConfigured ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">Email sending is not configured on the server (RESEND_API_KEY), so no summary can be sent yet.</p>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <SaveReport report={report} />
    </div>
  );
}
