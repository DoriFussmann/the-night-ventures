import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorLine, Loading } from "@/components/SectionBlocks";
import {
  applyOutreachExclusions,
  getOutreachControls,
  refreshOutreachLeads,
  saveOutreachInboxes,
  searchOutreachLeads,
  setOutreachHolding,
} from "./api";
import { fmtNum } from "./format";
import { Pill } from "./parts";

// Analytics → Outreach → Controls: which inboxes send a campaign, and who is kept out
// of it. Unlike the rest of the Outreach view, these change things in Instantly.
// Inboxes another live campaign sends from are locked here: changing them would
// change that campaign too.

const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";

const WHERE_LABEL = { campaign: "In the campaign", holding: "Waiting in holding list", removed: "Not in Instantly any more" };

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

function Inboxes({ companyId, data, onSaved }) {
  const [draft, setDraft] = useState(() => draftOf(data.inboxes));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  // Reset the form when Instantly's state changes, not on every reload of the dialog.
  const savedKey = JSON.stringify(data.inboxes);
  useEffect(() => {
    setDraft(draftOf(data.inboxes));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  const blocked = data.campaign.usesTags
    ? "This campaign picks its inboxes by tag in Instantly. Change its inboxes there."
    : data.otherTagCampaigns?.length
      ? `Other campaigns in this Instantly workspace pick inboxes by tag (${data.otherTagCampaigns.join(", ")}), so it can't be told here which inboxes they use. Change inboxes in Instantly.`
      : "";

  const set = (email, patch) => setDraft((d) => ({ ...d, [email]: { ...d[email], ...patch } }));
  const chosen = data.inboxes.filter((r) => draft[r.email]?.selected).length;

  async function save() {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const inboxes = data.inboxes.map((r) => {
        const d = draft[r.email] || {};
        const limit = String(d.dailyLimit ?? "").trim();
        return { email: r.email, selected: Boolean(d.selected), dailyLimit: limit === "" ? null : Number(limit), warmup: Boolean(d.warmup) };
      });
      const res = await saveOutreachInboxes(companyId, data.campaignId, inboxes);
      setResult(res);
      await onSaved();
    } catch (err) {
      setError(err?.message || "Could not save");
    } finally {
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
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={save} disabled={busy || Boolean(blocked) || !chosen}>
          {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          Save inboxes
        </Button>
        <span className="text-xs text-muted-foreground">
          {chosen} inbox{chosen === 1 ? "" : "es"} ticked · emails per day {data.limits.min}–{data.limits.max}
          {data.campaign.dailyLimit != null ? ` · the campaign itself sends at most ${fmtNum(data.campaign.dailyLimit)} a day` : ""}
        </span>
      </div>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <StepList result={result} />
    </div>
  );
}

function Holding({ companyId, data, onSaved }) {
  const [listId, setListId] = useState(data.holding?.id || "");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(null);

  useEffect(() => {
    setListId(data.holding?.id || "");
    setRefresh(null);
  }, [data.campaignId, data.holding?.id]);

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

  const choose = (choice) =>
    run(choice.createName ? "create" : "choose", async () => {
      await setOutreachHolding(companyId, data.campaignId, choice);
      setNewName("");
      await onSaved();
    });
  const runRefresh = () =>
    run("refresh", async () => {
      setRefresh(null);
      setRefresh(await refreshOutreachLeads(companyId, data.campaignId));
    });

  const lists = data.holding && !data.leadLists.some((l) => l.id === data.holding.id) ? [data.holding, ...data.leadLists] : data.leadLists;

  return (
    <div className="space-y-3">
      <SubHead title="New leads">
        New leads wait in a holding list. Refresh leads moves them into the campaign, leaving out anyone excluded below.
      </SubHead>
      <p className="text-xs">
        <span className="font-medium">Holding list: </span>
        {data.holding ? data.holding.name || data.holding.id : <span className="text-muted-foreground">none yet</span>}
      </p>
      <p className="rounded-md bg-muted px-2 py-1.5 text-xs">In Instantly&apos;s Lead Finder, send leads to this list, not to the campaign.</p>
      {data.leadListsError ? <ErrorLine>Lead lists could not be loaded: {data.leadListsError}</ErrorLine> : null}
      <div className="grid gap-2 md:grid-cols-2">
        <div className="flex gap-2">
          <select className={SELECT_CLASS} value={listId} onChange={(e) => setListId(e.target.value)} disabled={Boolean(busy)} aria-label="Lead list">
            <option value="">Choose a lead list…</option>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name || l.id}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => choose({ listId })}
            disabled={Boolean(busy) || !listId || listId === data.holding?.id}
          >
            {busy === "choose" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            Use
          </Button>
        </div>
        <div className="flex gap-2">
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Or name a new list" disabled={Boolean(busy)} />
          <Button type="button" size="sm" variant="outline" onClick={() => choose({ createName: newName.trim() })} disabled={Boolean(busy) || !newName.trim()}>
            {busy === "create" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            Create
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={runRefresh} disabled={Boolean(busy) || !data.holding}>
          {busy === "refresh" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          Refresh leads
        </Button>
        {!data.holding ? <span className="text-xs text-muted-foreground">Choose a holding list first.</span> : null}
      </div>
      {refresh ? (
        <div className="space-y-1 text-xs">
          <p>
            {fmtNum(refresh.moved)} added to the campaign
            {refresh.heldBackCount ? `, ${fmtNum(refresh.heldBackCount)} held back: ${refresh.heldBack.join(", ")}${refresh.heldBackCount > refresh.heldBack.length ? "…" : ""}` : ""}.
            {refresh.moved ? " Instantly moves them in the background; they can take a minute to show." : ""}
          </p>
          {refresh.remaining ? <p className="text-muted-foreground">More leads are waiting; refresh again to move the next batch.</p> : null}
          {refresh.error ? <ErrorLine>{`${fmtNum(refresh.notMoved)} not moved: ${refresh.error}`}</ErrorLine> : null}
        </div>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </div>
  );
}

function Exclusions({ companyId, data, onSaved }) {
  const [name, setName] = useState("");
  const [found, setFound] = useState(null);
  const [ticked, setTicked] = useState({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [applied, setApplied] = useState(null);

  useEffect(() => {
    setFound(null);
    setApplied(null);
    setTicked({});
  }, [data.campaignId]);

  async function search(e) {
    e?.preventDefault?.();
    if (name.trim().length < 2) return;
    setBusy("search");
    setError("");
    try {
      const res = await searchOutreachLeads(companyId, data.campaignId, name.trim());
      setFound(res);
      setTicked(Object.fromEntries(res.results.map((r) => [r.email, r.excluded])));
    } catch (err) {
      setError(err?.message || "Search failed");
    } finally {
      setBusy("");
    }
  }

  const rows = found?.results || [];
  const exclude = rows.filter((r) => ticked[r.email] && !r.excluded);
  const restore = rows.filter((r) => !ticked[r.email] && r.excluded);

  async function apply() {
    setBusy("apply");
    setError("");
    setApplied(null);
    try {
      const res = await applyOutreachExclusions(
        companyId,
        data.campaignId,
        exclude.map((r) => ({ email: r.email, firstName: r.firstName, lastName: r.lastName, companyName: r.companyName })),
        restore.map((r) => r.email)
      );
      setApplied(res);
      await onSaved();
      const again = await searchOutreachLeads(companyId, data.campaignId, name.trim());
      setFound(again);
      setTicked(Object.fromEntries(again.results.map((r) => [r.email, r.excluded])));
    } catch (err) {
      setError(err?.message || "Could not apply");
    } finally {
      setBusy("");
    }
  }

  const rm = applied?.removal;

  return (
    <div className="space-y-3">
      <SubHead title="Exclude people">
        Excluded people are never sent this campaign again: they are taken out of it now, and Refresh leads leaves them out. {fmtNum(data.exclusions)}{" "}
        excluded so far.
      </SubHead>
      <form className="flex gap-2" onSubmit={search}>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="First name (at least 2 letters)" disabled={Boolean(busy)} />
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
                  <tr key={`${r.where}-${r.id || r.email}`} className="border-b border-border">
                    <td className="px-2 py-1.5">
                      <label className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={Boolean(ticked[r.email])}
                          disabled={Boolean(busy)}
                          onChange={(e) => setTicked((t) => ({ ...t, [r.email]: e.target.checked }))}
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
                      {r.excluded ? (
                        <span className="ml-1.5">
                          <Pill tone="warn">Excluded</Pill>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Nobody with that first name in the campaign{found.hasHolding ? " or its holding list" : ""}.</p>
        )
      ) : null}
      {found?.truncated ? <p className="text-xs text-muted-foreground">Many matches: only the first few hundred were checked. Type more of the name to narrow it.</p> : null}
      {found ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={apply} disabled={Boolean(busy) || (!exclude.length && !restore.length)}>
            {busy === "apply" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            Apply
          </Button>
          <span className="text-xs text-muted-foreground">
            {exclude.length || restore.length
              ? [exclude.length ? `${exclude.length} to exclude` : "", restore.length ? `${restore.length} to let back in` : ""].filter(Boolean).join(" · ")
              : "Tick people to exclude; untick to let someone back in."}
          </span>
        </div>
      ) : null}
      {applied ? (
        <div className="space-y-1 text-xs">
          <p>
            {applied.saved ? `${fmtNum(applied.saved)} excluded` : ""}
            {applied.saved && applied.restored ? " · " : ""}
            {applied.restored ? `${fmtNum(applied.restored)} let back in (they go into the campaign at the next refresh if they are in the holding list)` : ""}.
          </p>
          {applied.saved ? (
            <p className="text-muted-foreground">
              {rm.moveRequested ? `${fmtNum(rm.inCampaign)} being taken out of the campaign (moved to the holding list; Instantly does it in the background). ` : ""}
              {rm.notInCampaign ? `${fmtNum(rm.notInCampaign)} were not in the campaign. ` : ""}
            </p>
          ) : null}
          {rm?.lookupFailed || rm?.notChecked || rm?.moveFailed || rm?.error ? (
            <ErrorLine>
              {[
                rm.error,
                rm.lookupFailed ? `${fmtNum(rm.lookupFailed)} could not be looked up in Instantly` : "",
                rm.notChecked ? `${fmtNum(rm.notChecked)} not checked (out of time)` : "",
                rm.moveFailed ? `${fmtNum(rm.moveFailed)} not taken out of the campaign` : "",
              ]
                .filter(Boolean)
                .join(". ")}
              . They stay excluded and Refresh leads leaves them out, but they may still be in the campaign: apply again or remove them in Instantly.
            </ErrorLine>
          ) : null}
        </div>
      ) : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </div>
  );
}

export default function OutreachControls({ companyId, open, onOpenChange }) {
  const [campaignId, setCampaignId] = useState("");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);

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
      } catch (err) {
        if (rid === requestId.current) setError(err?.message || "Failed to load controls");
      } finally {
        if (rid === requestId.current) setLoading(false);
      }
    },
    [companyId]
  );

  useEffect(() => {
    if (open) load(campaignId);
    // Load when opened; a campaign change loads through onChange below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, load]);

  const reload = () => load(campaignId);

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
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
