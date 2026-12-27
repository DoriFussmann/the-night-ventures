import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorLine, Loading } from "@/components/SectionBlocks";
import {
  applyOutreachExclusions,
  createOutreachHolding,
  getOutreachControls,
  refreshOutreachLeads,
  saveOutreachInboxes,
  searchOutreachLeads,
} from "./api";
import { fmtNum } from "./format";
import { Pill, Segmented } from "./parts";
import { parseEmailList } from "../../../../lib/analytics/outreachControls.js";

// Analytics → Outreach → Controls: which inboxes send a campaign, and who is kept out
// of it. Unlike the rest of the Outreach view, these change things in Instantly.
// Inboxes another live campaign sends from are locked here: changing them would
// change that campaign too.

const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";

const WHERE_LABEL = { campaign: "In the campaign", holding: "Waiting in holding list", saved: "Excluded (not found in this search)" };

function draftOf(inboxes) {
  const out = {};
  for (const r of inboxes || []) {
    out[r.email] = { selected: r.inCampaign, dailyLimit: r.dailyLimit == null ? "" : String(r.dailyLimit), warmup: r.warmupOn };
  }
  return out;
}

function SubHead({ title, children = null }) {
  return (
    <div className="space-y-0.5">
      <p className="text-sm font-semibold">{title}</p>
      {children ? <p className="text-xs text-muted-foreground">{children}</p> : null}
    </div>
  );
}

function StepList({ result }) {
  if (!result) return null;
  if (result.nothing) return <p className="text-xs text-muted-foreground">Nothing to change.</p>;
  return (
    <div className="space-y-1 rounded-md border border-border p-2 text-xs">
      <p className={result.ok ? "font-medium text-emerald-700 dark:text-emerald-300" : "font-medium text-red-700 dark:text-red-300"}>
        {result.ok ? "Saved in Instantly." : "Not everything was saved. Done steps are live in Instantly; the rest were not changed."}
      </p>
      <ul className="space-y-0.5">
        {result.steps.map((s, i) => (
          <li key={i} className="flex flex-wrap items-baseline gap-1.5">
            <Pill tone={s.outcome === "done" ? "good" : s.outcome === "failed" ? "bad" : "muted"}>
              {s.outcome === "done" ? "Done" : s.outcome === "failed" ? "Failed" : "Not tried"}
            </Pill>
            <span className="break-all">{s.label}</span>
            {s.detail ? <span className="text-muted-foreground">— {s.detail}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Only what the user changed, with the value it started from (the server refuses it if Instantly moved on). */
function changesOf(rows, draft) {
  const out = [];
  for (const r of rows) {
    const d = draft[r.email];
    if (!d) continue;
    if (d.selected !== r.inCampaign) out.push({ email: r.email, field: "selected", from: r.inCampaign, to: d.selected });
    if (!d.selected) continue;
    const limit = String(d.dailyLimit ?? "").trim();
    if (limit !== "" && limit !== (r.dailyLimit == null ? "" : String(r.dailyLimit))) {
      out.push({ email: r.email, field: "dailyLimit", from: r.dailyLimit, to: limit });
    }
    if (d.warmup !== r.warmupOn) out.push({ email: r.email, field: "warmup", from: r.warmupOn, to: d.warmup });
  }
  return out;
}

function Inboxes({ companyId, data, onSaved }) {
  const [draft, setDraft] = useState(() => draftOf(data.inboxes));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [resetPending, setResetPending] = useState(false);

  // Reset the form when Instantly's state changes, not on every reload of the dialog…
  const savedKey = JSON.stringify(data.inboxes);
  useEffect(() => {
    setDraft(draftOf(data.inboxes));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);
  // …and after every save, from the reloaded data.
  useEffect(() => {
    if (!resetPending) return;
    setDraft(draftOf(data.inboxes));
    setResetPending(false);
  }, [resetPending, data]);

  const blocked = data.campaign.usesTags
    ? "This campaign picks its inboxes by tag in Instantly. Change its inboxes there."
    : data.otherTagCampaigns?.length
      ? `Other campaigns in this Instantly workspace pick inboxes by tag (${data.otherTagCampaigns.join(", ")}), so it can't be told here which inboxes they use. Change inboxes in Instantly.`
      : "";

  const set = (email, patch) => setDraft((d) => ({ ...d, [email]: { ...d[email], ...patch } }));
  const chosen = data.inboxes.filter((r) => draft[r.email]?.selected).length;
  // What the ticked inboxes can send in a day together, as the form stands now (saved or not).
  const tickedDrafts = Object.values(draft).filter((d) => d.selected);
  const totalPerDay = tickedDrafts.reduce((sum, d) => sum + (Number.parseInt(String(d.dailyLimit ?? "").trim(), 10) || 0), 0);
  const noLimit = tickedDrafts.filter((d) => String(d.dailyLimit ?? "").trim() === "").length;
  const changes = changesOf(data.inboxes, draft);

  async function save() {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const res = await saveOutreachInboxes(companyId, data.campaignId, changes);
      setResult(res);
      if (!res.nothing) await onSaved({ changed: res.steps.some((s) => s.outcome === "done") });
    } catch (err) {
      setError(err?.message || "Could not save");
      await onSaved({ changed: false });
    } finally {
      setResetPending(true);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <SubHead title="Inboxes">
        Tick the inboxes that send this campaign. Emails per day and warm-up are settings of the inbox itself. Inboxes another campaign sends from
        can&apos;t be changed here.
      </SubHead>
      {blocked ? <ErrorLine>{blocked}</ErrorLine> : null}
      {data.inboxesTruncated ? <p className="text-xs text-muted-foreground">Only the first 1,000 inboxes in the workspace are listed.</p> : null}
      {data.inboxes.length ? (
        <div className="max-h-72 overflow-auto rounded-md border border-border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background">
              <tr className="border-b border-border text-left text-muted-foreground">
                <th className="px-2 py-1.5 font-medium">Sends this campaign</th>
                <th className="px-2 py-1.5 text-right font-medium">Emails per day</th>
                <th className="px-2 py-1.5 text-center font-medium">Warm-up</th>
              </tr>
            </thead>
            <tbody>
              {data.inboxes.map((r) => {
                const d = draft[r.email] || {};
                const lockedOut = r.locked && !r.inCampaign;
                const settingsOff = r.locked || !d.selected || Boolean(blocked);
                const others = r.otherCampaigns.filter((c) => c.status !== "Completed");
                return (
                  <tr key={r.email} className={lockedOut ? "border-b border-border text-muted-foreground opacity-60" : "border-b border-border"}>
                    <td className="px-2 py-1.5">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={Boolean(d.selected)}
                          disabled={lockedOut || Boolean(blocked) || busy}
                          onChange={(e) => set(r.email, { selected: e.target.checked })}
                        />
                        <span className="min-w-0 break-all">{r.email}</span>
                      </label>
                      {r.locked ? (
                        <span className="ml-6 block text-[11px] text-muted-foreground">On: {others.map((c) => c.name || c.id).join(", ")}</span>
                      ) : null}
                      {r.status === 2 ? <span className="ml-6 block text-[11px] text-muted-foreground">Paused in Instantly</span> : null}
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <Input
                        type="number"
                        min={data.limits.min}
                        max={data.limits.max}
                        step={1}
                        className="ml-auto h-7 w-20 text-right text-xs"
                        value={d.dailyLimit ?? ""}
                        disabled={settingsOff || busy}
                        onChange={(e) => set(r.email, { dailyLimit: e.target.value })}
                        aria-label={`Emails per day for ${r.email}`}
                      />
                    </td>
                    <td className="px-2 py-1.5 text-center">
                      <input
                        type="checkbox"
                        checked={Boolean(d.warmup)}
                        disabled={settingsOff || busy}
                        onChange={(e) => set(r.email, { warmup: e.target.checked })}
                        aria-label={`Warm-up for ${r.email}`}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No inboxes in this Instantly workspace.</p>
      )}
      <p className="text-sm">
        <span className="font-medium tabular-nums">Total: {fmtNum(totalPerDay)} emails per day</span>
        <span className="text-xs text-muted-foreground">
          {" "}
          across {chosen} ticked inbox{chosen === 1 ? "" : "es"}
          {noLimit ? ` · ${noLimit} with no limit set, not counted` : ""}
          {data.campaign.dailyLimit != null && totalPerDay > data.campaign.dailyLimit
            ? ` · the campaign's own limit of ${fmtNum(data.campaign.dailyLimit)} a day applies first`
            : ""}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={save} disabled={busy || Boolean(blocked) || !chosen || !changes.length}>
          {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          Save inboxes
        </Button>
        <span className="text-xs text-muted-foreground">
          {chosen} inbox{chosen === 1 ? "" : "es"} ticked{changes.length ? ` · ${changes.length} change${changes.length === 1 ? "" : "s"} to save` : ""} · emails per day {data.limits.min}–{data.limits.max}
          {data.campaign.dailyLimit != null ? ` · the campaign itself sends at most ${fmtNum(data.campaign.dailyLimit)} a day` : ""}
        </span>
      </div>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <StepList result={result} />
    </div>
  );
}

function Holding({ companyId, data, onSaved }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(null);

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

  const create = () =>
    run("create", async () => {
      await createOutreachHolding(companyId, data.campaignId);
      await onSaved({ changed: false });
    });
  const runRefresh = () =>
    run("refresh", async () => {
      setRefresh(null);
      const res = await refreshOutreachLeads(companyId, data.campaignId);
      setRefresh(res);
      await onSaved({ changed: Boolean(res.moved || res.running || res.heldBackDeleted || res.contactedDeleted) });
    });

  const r = refresh;
  return (
    <div className="space-y-3">
      <SubHead title="New leads">
        New leads wait in a holding list. Refresh leads moves them into the campaign, leaving out anyone excluded below.
      </SubHead>
      {data.holding ? (
        <>
          <p className="text-xs">
            <span className="font-medium">Holding list: </span>
            {data.holding.name}
          </p>
          <p className="rounded-md bg-muted px-2 py-1.5 text-xs">In Instantly&apos;s Lead Finder, send leads to this list, not to the campaign.</p>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={create} disabled={Boolean(busy)}>
            {busy === "create" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            Create holding list
          </Button>
          <span className="text-xs text-muted-foreground">Creates a lead list named &ldquo;{data.holdingName}&rdquo; in Instantly.</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={runRefresh} disabled={Boolean(busy) || !data.holding}>
          {busy === "refresh" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          Refresh leads
        </Button>
        {!data.holding ? <span className="text-xs text-muted-foreground">Create a holding list first.</span> : null}
      </div>
      {r && r.syncing ? (
        <p className="text-xs text-muted-foreground">
          {`Still reading who is already in your campaigns (${fmtNum(r.syncRead)} so far). Nothing was moved yet; press Refresh leads again.`}
        </p>
      ) : r ? (
        <div className="space-y-1 text-xs">
          <p>
            {r.found
              ? [
                  r.moved ? `${fmtNum(r.moved)} added to the campaign` : "",
                  r.running ? `${fmtNum(r.running)} requested, still being moved by Instantly` : "",
                  r.heldBackCount
                    ? `${fmtNum(r.heldBackCount)} held back: ${r.heldBack.join(", ")}${r.heldBackCount > r.heldBack.length ? "…" : ""}`
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · ") || "Nothing moved."
              : "The holding list is empty."}
          </p>
          {r.skippedDuplicates ? <p className="text-muted-foreground">{fmtNum(r.skippedDuplicates)} were already in the campaign.</p> : null}
          {r.contactedCount ? (
            <p className="text-muted-foreground">
              {fmtNum(r.contactedCount)} skipped: already in one of this company&apos;s campaigns
              {r.contactedDeleted < r.contactedCount
                ? ` (${fmtNum(r.contactedDeleted)} deleted from the holding list; the rest stay there and are skipped again next time)`
                : "; deleted from the holding list"}
              .
            </p>
          ) : null}
          {r.heldBackCount ? (
            <p className="text-muted-foreground">
              Held-back people were deleted from the holding list
              {r.heldBackDeleteFailed ? ` (${fmtNum(r.heldBackDeleteFailed)} could not be; they stay there and are skipped again next time)` : ""}.
            </p>
          ) : null}
          {r.pendingCount ? (
            <p className="text-muted-foreground">{fmtNum(r.pendingCount)} left alone: an earlier move is still being finished by Instantly.</p>
          ) : null}
          {r.remaining ? <p className="text-muted-foreground">More leads are waiting; refresh again to move the next batch.</p> : null}
          {r.error ? <ErrorLine>{`${fmtNum(r.notMoved)} not moved: ${r.error}`}</ErrorLine> : null}
        </div>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </div>
  );
}

const stillIn = (r) => r.excluded && (r.where === "campaign" || r.where === "holding");

export function ApplyResult({ applied }) {
  if (!applied) return null;
  const a = applied;
  const lines = [];
  if (a.excluded) lines.push(`${fmtNum(a.excluded)} excluded.`);
  if (a.rechecked) lines.push(`${fmtNum(a.rechecked)} looked for again.`);
  if (a.found || a.excluded || a.rechecked) {
    lines.push(
      a.found
        ? `${fmtNum(a.found)} matching lead${a.found === 1 ? "" : "s"} found in Instantly; ${fmtNum(a.confirmedGone)} confirmed deleted.`
        : "None of them were found in the campaign or holding list."
    );
  }
  if (a.restored) lines.push(`${fmtNum(a.restored)} let back in.`);
  const problems = [
    a.stillPresent ? `${fmtNum(a.stillPresent)} still in Instantly after deleting` : "",
    a.deleteFailed ? `${fmtNum(a.deleteFailed)} could not be deleted` : "",
    a.unconfirmed ? `${fmtNum(a.unconfirmed)} deleted but not confirmed` : "",
    a.lookupFailed ? `${fmtNum(a.lookupFailed)} could not be looked up` : "",
    a.notChecked ? `${fmtNum(a.notChecked)} not checked (out of time)` : "",
  ].filter(Boolean);
  return (
    <div className="space-y-1 text-xs">
      {lines.length ? <p>{lines.join(" ")}</p> : null}
      {a.notRestored?.map((n) => (
        <p key={n.email} className="text-amber-800 dark:text-amber-300">
          {n.via
            ? `${n.email} is still excluded: it is the same person as ${n.via}, who is excluded. Untick ${n.via} to let them back in.`
            : `${n.email} was not on the excluded list, so nothing changed.`}
        </p>
      ))}
      {problems.length ? (
        <ErrorLine>
          {`${problems.join(". ")}${a.errors?.length ? ` (${a.errors.join("; ")})` : ""}. They stay excluded and Refresh leads leaves them out; Apply again to look for them again.`}
        </ErrorLine>
      ) : null}
      {a.truncated ? <p className="text-muted-foreground">Some searches had many matches; only the first few hundred were checked.</p> : null}
    </div>
  );
}

const SEARCH_BY = [
  { value: "first", label: "First name" },
  { value: "last", label: "Last name" },
  { value: "email", label: "Email" },
  { value: "company", label: "Company" },
];
const PLACEHOLDER = {
  first: "First name (at least 2 letters)",
  last: "Last name (at least 2 letters)",
  email: "Email or part of it, e.g. @acme.com",
  company: "Company name",
};
const NONE_FOUND = { first: "that first name", last: "that last name", email: "that email", company: "that company" };

/** Sum of several Apply reports (the server takes 20 addresses a call). */
function mergeReports(list) {
  const out = { notRestored: [], errors: [] };
  for (const r of list) {
    for (const [k, v] of Object.entries(r || {})) {
      if (typeof v === "number") out[k] = (out[k] || 0) + v;
      else if (Array.isArray(v)) out[k] = [...(out[k] || []), ...v].slice(0, k === "errors" ? 3 : 50);
      else if (typeof v === "boolean") out[k] = Boolean(out[k] || v);
    }
  }
  return out;
}

function ExcludeEmails({ companyId, data, onSaved }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [applied, setApplied] = useState(null);
  const [done, setDone] = useState([]);
  const [error, setError] = useState("");
  const parsed = useMemo(() => parseEmailList(text), [text]);

  async function run() {
    setBusy(true);
    setError("");
    setApplied(null);
    setDone([]);
    const reports = [];
    const sent = [];
    try {
      const batches = [];
      for (let i = 0; i < parsed.valid.length; i += 20) batches.push(parsed.valid.slice(i, i + 20));
      for (let i = 0; i < batches.length; i += 1) {
        setProgress(`${fmtNum(Math.min((i + 1) * 20, parsed.valid.length))} of ${fmtNum(parsed.valid.length)}…`);
        reports.push(await applyOutreachExclusions(companyId, data.campaignId, { exclude: batches[i].map((email) => ({ email })), restore: [], recheck: [] }));
        sent.push(...batches[i]);
      }
      setDone(sent);
      const merged = mergeReports(reports);
      setApplied(merged);
      setText("");
      await onSaved({ changed: Boolean(merged.deleted) });
    } catch (err) {
      if (reports.length) setApplied(mergeReports(reports));
      setDone(sent);
      setError(`${err?.message || "Could not exclude"}${reports.length ? ` (the first ${fmtNum(reports.length * 20)} were done)` : ""}`);
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  return (
    <div className="space-y-2">
      <SubHead title="Exclude by email">
        Paste addresses (one per line, or separated by commas). Each is saved as excluded, whether or not it is in Instantly today, so Refresh leads keeps
        it out of every one of this company&apos;s campaigns; if it is in the campaign or holding list now, it is deleted there.
      </SubHead>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        disabled={busy}
        rows={4}
        placeholder={"jane@acme.com\nbob@startup.io, ceo@example.com"}
        className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={run} disabled={busy || !parsed.valid.length}>
          {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          {parsed.valid.length ? `Exclude ${fmtNum(parsed.valid.length)} address${parsed.valid.length === 1 ? "" : "es"}` : "Exclude"}
        </Button>
        <span className="text-xs text-muted-foreground">
          {progress ||
            [
              parsed.invalid.length ? `Not an email, skipped: ${parsed.invalid.join(", ")}` : "",
              parsed.over ? `${fmtNum(parsed.over)} over the 500 limit, skipped: paste them next` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
        </span>
      </div>
      {done.length ? (
        <div className="space-y-1 rounded-md border border-border bg-muted/30 p-2 text-xs">
          <p className="font-medium">
            {fmtNum(done.length)} excluded{applied?.deleted ? `; ${fmtNum(applied.deleted)} found in the campaign or holding list and deleted there` : "; none of them is in the campaign or holding list right now"}
            . They stay excluded and are listed under Do Not Contact → Excluded by you.
          </p>
          <p className="break-all font-mono text-muted-foreground">{done.join(", ")}</p>
        </div>
      ) : null}
      {applied?.errors?.length || applied?.lookupFailed ? <ApplyResult applied={applied} /> : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </div>
  );
}

function Exclusions({ companyId, data, onSaved }) {
  const [name, setName] = useState("");
  const [by, setBy] = useState("first");
  const [found, setFound] = useState(null);
  const [ticked, setTicked] = useState({});
  // Email-only exclusions (from Replies) the user chose to turn into person exclusions.
  const [upgrade, setUpgrade] = useState({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [applied, setApplied] = useState(null);

  const show = (res) => {
    setFound(res);
    setUpgrade({});
    setTicked(Object.fromEntries(res.results.map((r) => [`${r.where}-${r.id || r.email}`, r.excluded])));
  };
  const keyOf = (r) => `${r.where}-${r.id || r.email}`;

  async function search(e) {
    e?.preventDefault?.();
    if (name.trim().length < 2) return;
    setBusy("search");
    setError("");
    try {
      show(await searchOutreachLeads(companyId, data.campaignId, name.trim(), by));
    } catch (err) {
      setError(err?.message || "Search failed");
    } finally {
      setBusy("");
    }
  }

  const rows = found?.results || [];
  const exclude = rows.filter((r) => ticked[keyOf(r)] && (!r.excluded || (r.emailOnly && upgrade[keyOf(r)])));
  const restore = rows.filter((r) => !ticked[keyOf(r)] && r.excluded);
  // The server takes 20 people at a time; rechecks beyond that wait for the next Apply.
  const recheckAll = [...new Set(rows.filter((r) => ticked[keyOf(r)] && stillIn(r)).map((r) => r.excludedBy || r.email))];
  const recheck = recheckAll.slice(0, Math.max(0, 20 - exclude.length));

  async function apply() {
    setBusy("apply");
    setError("");
    setApplied(null);
    try {
      const res = await applyOutreachExclusions(companyId, data.campaignId, {
        exclude: exclude.map((r) => ({ email: r.email, firstName: r.firstName, lastName: r.lastName, companyName: r.companyName })),
        restore: restore.map((r) => ({ email: r.email, firstName: r.firstName, lastName: r.lastName })),
        recheck,
      });
      setApplied(res);
      await onSaved({ changed: Boolean(res.deleted) });
      show(await searchOutreachLeads(companyId, data.campaignId, name.trim(), by));
    } catch (err) {
      setError(err?.message || "Could not apply");
    } finally {
      setBusy("");
    }
  }

  const summary = [
    exclude.length ? `${exclude.length} to exclude` : "",
    restore.length ? `${restore.length} to let back in` : "",
    recheck.length ? `${recheck.length} excluded but still in Instantly: Apply removes them` : "",
    recheckAll.length > recheck.length ? `${recheckAll.length - recheck.length} more will be removed on the next Apply` : "",
  ].filter(Boolean);

  return (
    <div className="space-y-3">
      <SubHead title="Exclude people">
        Excluded people are deleted from the campaign and the holding list, and never sent any of this company&apos;s campaigns again. {fmtNum(data.exclusions)} excluded in this campaign; the full list is under Do Not Contact.
      </SubHead>
      <p className="text-xs text-muted-foreground">
        Letting someone back in only takes them off this list: they can be sent this campaign again the next time Lead Finder brings them in.
      </p>
      <form className="flex flex-wrap gap-2" onSubmit={search}>
        <Segmented
          label="Search by"
          value={by}
          onChange={(v) => {
            setBy(v);
            setFound(null);
          }}
          options={SEARCH_BY}
        />
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={PLACEHOLDER[by]}
          disabled={Boolean(busy)}
          className="min-w-[12rem] flex-1"
        />
        <Button type="submit" size="sm" variant="outline" disabled={Boolean(busy) || name.trim().length < 2}>
          {busy === "search" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Search className="mr-1.5 h-3.5 w-3.5" />}
          Find
        </Button>
      </form>
      {found ? (
        rows.length ? (
          <div className="max-h-72 overflow-auto rounded-md border border-border">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-background">
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th className="px-2 py-1.5 font-medium">Exclude</th>
                  <th className="px-2 py-1.5 font-medium">Company</th>
                  <th className="px-2 py-1.5 font-medium">Where</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={keyOf(r)} className="border-b border-border">
                    <td className="px-2 py-1.5">
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={Boolean(ticked[keyOf(r)])}
                          disabled={Boolean(busy)}
                          onChange={(e) => setTicked((t) => ({ ...t, [keyOf(r)]: e.target.checked }))}
                        />
                        <span className="min-w-0">
                          <span className="block">{`${r.firstName} ${r.lastName}`.trim() || r.email}</span>
                          <span className="block break-all text-[11px] text-muted-foreground">{r.email}</span>
                        </span>
                      </label>
                    </td>
                    <td className="px-2 py-1.5">{r.companyName || "—"}</td>
                    <td className="px-2 py-1.5">
                      <span className="text-muted-foreground">{WHERE_LABEL[r.where] || r.where}</span>
                      {stillIn(r) ? (
                        <span className="ml-1.5">
                          <Pill tone="bad">Excluded — still in Instantly</Pill>
                        </span>
                      ) : null}
                      {r.excluded && r.excludedBy && r.excludedBy !== r.email ? (
                        <span className="block text-[11px] text-muted-foreground">Same person as {r.excludedBy}</span>
                      ) : null}
                      {r.excluded && r.emailOnly ? (
                        <label className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                          <input
                            type="checkbox"
                            checked={Boolean(upgrade[keyOf(r)])}
                            disabled={!ticked[keyOf(r)]}
                            onChange={(e) => setUpgrade((u) => ({ ...u, [keyOf(r)]: e.target.checked }))}
                          />
                          Excluded as this address only (from Replies). Exclude the person too
                        </label>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Nobody with {NONE_FOUND[by]} in the campaign{found.hasHolding ? " or its holding list" : ""}.</p>
        )
      ) : null}
      {found?.truncated ? <p className="text-xs text-muted-foreground">Many matches: only the first few hundred were checked. Type more to narrow it.</p> : null}
      {found ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={apply} disabled={Boolean(busy) || !summary.length}>
            {busy === "apply" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            Apply
          </Button>
          <span className="text-xs text-muted-foreground">{summary.length ? summary.join(" · ") : "Tick people to exclude; untick to let someone back in."}</span>
        </div>
      ) : null}
      <ApplyResult applied={applied} />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </div>
  );
}

/** `children` are read-only sections shown under the controls (sending inboxes, Do Not Contact). */
export default function OutreachControls({ companyId, open, onOpenChange, onChanged, children = null }) {
  const [campaignId, setCampaignId] = useState("");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const loadedId = useRef("");

  const load = useCallback(
    async (id) => {
      const rid = ++requestId.current;
      setLoading(true);
      setError("");
      try {
        const res = await getOutreachControls(companyId, id);
        if (rid !== requestId.current) return;
        setData(res);
        setCampaignId(res.campaignId);
        loadedId.current = res.campaignId;
      } catch (err) {
        if (rid !== requestId.current) return;
        setError(err?.message || "Failed to load controls");
        // The selector shows the campaign whose controls are on screen.
        setCampaignId(loadedId.current);
      } finally {
        if (rid === requestId.current) setLoading(false);
      }
    },
    [companyId]
  );

  useEffect(() => {
    if (open) load(loadedId.current);
  }, [open, load]);

  const reload = async ({ changed = false } = {}) => {
    if (changed) onChanged?.();
    await load(loadedId.current);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] w-[calc(100%-2rem)] max-w-4xl flex-col gap-4 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Outreach controls</DialogTitle>
          <DialogDescription>Changes here are made in Instantly straight away.</DialogDescription>
        </DialogHeader>

        <label className="block space-y-1">
          <span className="text-xs font-medium">Campaign</span>
          <select
            className={SELECT_CLASS}
            value={campaignId}
            disabled={loading || !data}
            onChange={(e) => {
              setCampaignId(e.target.value);
              load(e.target.value);
            }}
          >
            {(data?.campaigns || []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || c.id} · {c.status}
              </option>
            ))}
          </select>
        </label>

        {error ? <ErrorLine>{error}</ErrorLine> : null}
        {!data && loading ? <Loading /> : null}

        {data ? (
          <div className={loading ? "pointer-events-none space-y-6 opacity-60 transition-opacity" : "space-y-6 transition-opacity"} aria-busy={loading}>
            <Inboxes key={data.campaignId} companyId={companyId} data={data} onSaved={reload} />
            <div className="border-t border-border pt-4">
              <Holding key={data.campaignId} companyId={companyId} data={data} onSaved={reload} />
            </div>
            <div className="border-t border-border pt-4">
              <Exclusions key={data.campaignId} companyId={companyId} data={data} onSaved={reload} />
            </div>
            <div className="border-t border-border pt-4">
              <ExcludeEmails key={`emails-${data.campaignId}`} companyId={companyId} data={data} onSaved={reload} />
            </div>
          </div>
        ) : null}
        {children}
      </DialogContent>
    </Dialog>
  );
}
