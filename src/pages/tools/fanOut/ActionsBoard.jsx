import React, { useMemo, useState } from "react";
import { GripVertical } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ACTION_KINDS, actionCodes, isNewAction } from "../../../../lib/fan-out/actions.js";
import { ACTION_TYPES } from "../../../../lib/fan-out/results.js";
import { ActionEntry, EarlierRow } from "./Results";

/**
 * The columns of the board. WIP is an open action with `wip_at` set. Optional: an open recommendation marked optional
 * (on "recommended, not #1", or a neutral comparison page) that has not been taken on yet; moving it to To Do or WIP
 * takes it on.
 */
export const COLUMNS = [
  { key: "optional", label: "Optional", tone: "border-violet-300", dot: "bg-violet-500" },
  { key: "open", label: "To Do", tone: "border-border", dot: "bg-foreground/40" },
  { key: "wip", label: "WIP", tone: "border-sky-300", dot: "bg-sky-600" },
  { key: "done", label: "Done", tone: "border-emerald-300", dot: "bg-emerald-600" },
  { key: "dismissed", label: "Dismissed", tone: "border-border", dot: "bg-muted-foreground/40" },
];
export const columnOf = (a) => (a.status === "done" ? "done" : a.status === "dismissed" ? "dismissed" : a.wip_at ? "wip" : a.spec?.optional && !a.spec?.accepted ? "optional" : "open");
const SHORT = 8; // Done and Dismissed show this many until "Show all"

const kindLabel = (a) => (isNewAction(a) ? ACTION_KINDS[a.type]?.label : ACTION_TYPES[a.type]?.label) || a.type;
const time = (iso) => (iso ? new Date(iso).getTime() : 0);
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");

/** Order inside a column: To Do in the order of work, WIP by when it started, Done and Dismissed newest first. */
function sortColumn(key, rows) {
  const work = (a, b) => (a.spec?.order ?? 99) - (b.spec?.order ?? 99) || (b.evidence || []).length - (a.evidence || []).length || time(a.created_at) - time(b.created_at);
  if (key === "open" || key === "optional") return [...rows].sort(work);
  if (key === "wip") return [...rows].sort((a, b) => time(a.wip_at) - time(b.wip_at));
  if (key === "done") return [...rows].sort((a, b) => time(b.done_at || b.updated_at) - time(a.done_at || a.updated_at));
  return [...rows].sort((a, b) => time(b.updated_at) - time(a.updated_at));
}

function Card({ a, working, onOpen, onMove, dragging, setDragging }) {
  const col = columnOf(a);
  const codes = actionCodes(a);
  const blocked = (key) => (key === "done" && a.type === "monitor") || (key === "optional" && !a.spec?.optional);
  return (
    <li
      draggable={!working}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", a.id); e.dataTransfer.effectAllowed = "move"; setDragging(a.id); }}
      onDragEnd={() => setDragging("")}
      className={`group rounded-md border border-border bg-background text-xs shadow-sm ${dragging === a.id ? "opacity-40" : ""} ${working ? "" : "cursor-grab active:cursor-grabbing"}`}
    >
      <div className="flex items-start gap-1.5 px-2.5 pt-2">
        <GripVertical className="mt-0.5 hidden h-3.5 w-3.5 shrink-0 text-muted-foreground/50 sm:block" aria-hidden="true" />
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onOpen(a)}>
          <span className="block text-[10px] uppercase tracking-wider text-muted-foreground">{kindLabel(a)}</span>
          <span className={`mt-0.5 line-clamp-3 font-medium leading-snug ${col === "dismissed" ? "text-muted-foreground line-through" : "text-foreground"} group-hover:underline`}>{a.title}</span>
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1 px-2.5 pb-2 pt-1.5">
        {codes.map((c) => <span key={c} className="rounded border border-border px-1 py-px text-[10px] text-muted-foreground">{c}</span>)}
        {a.spec?.brief?.id && <span className="rounded border border-sky-300 bg-sky-50 px-1 py-px text-[10px] text-sky-800">Brief made</span>}
        {a.spec?.modification?.id && <span className="rounded border border-sky-300 bg-sky-50 px-1 py-px text-[10px] text-sky-800">{a.spec.modification.status === "sent" ? (a.spec.modification.published ? "Additions published" : "Additions not live yet") : "Additions drafted"}</span>}
        {a.spec?.risk?.verdict === "high" && <span title={a.spec.risk.winning ? "Cited where you are recommended: not modified." : `Google, 90 days: ${a.spec.risk.clicks ?? 0} clicks, ${a.spec.risk.impressions ?? 0} impressions: not modified.`} className="rounded border border-amber-300 bg-amber-50 px-1 py-px text-[10px] text-amber-900">Protected page</span>}
        {a.spec?.optional && !a.spec?.accepted && <span className="rounded border border-violet-300 bg-violet-50 px-1 py-px text-[10px] text-violet-900">Optional</span>}
        {["technical_fix", "agency_seo"].includes(a.type) && <span className="rounded border border-sky-300 bg-sky-50 px-1 py-px text-[10px] text-sky-800">SEO agency</span>}
        {col === "done" && a.done_at && <span className="text-[10px] text-emerald-800">{day(a.done_at)}</span>}
        <label className="ml-auto">
          <span className="sr-only">Move to</span>
          <select
            className="h-6 rounded border border-input bg-background px-1 text-[11px] text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            value={col}
            disabled={working}
            onChange={(e) => onMove(a, e.target.value)}
          >
            {COLUMNS.filter((c) => c.key !== "optional" || a.spec?.optional).map((c) => <option key={c.key} value={c.key} disabled={blocked(c.key)}>{c.label}</option>)}
          </select>
        </label>
      </div>
    </li>
  );
}

/**
 * The company's actions as a board: To Do, WIP, Done, Dismissed. Move a card by dragging it or with its menu; click it
 * for the full action. `scope` (a Scenario id) starts the filter on that Scenario.
 */
export default function ActionsBoard({ actions, situations = [], scope = "", working, onChange, situationCode = "" }) {
  const [filter, setFilter] = useState(scope || "");
  const [shown, setShown] = useState(null); // the action open in the dialog
  const [dragging, setDragging] = useState("");
  const [over, setOver] = useState("");
  const [all, setAll] = useState({}); // column key -> show every card
  const codeOf = useMemo(() => Object.fromEntries(situations.map((s) => [s.id, s.code])), [situations]);
  // Scenarios that have actions, in code order, for the filter.
  const sources = useMemo(() => {
    const seen = new Map();
    for (const a of actions) for (const e of a.evidence || []) if (e.situation_id && !seen.has(e.situation_id)) seen.set(e.situation_id, codeOf[e.situation_id] || e.code || "Scenario");
    return [...seen].map(([id, code]) => ({ id, code, gone: !codeOf[id] })).sort((x, y) => x.code.localeCompare(y.code));
  }, [actions, codeOf]);
  const visible = filter ? actions.filter((a) => (a.evidence || []).some((e) => e.situation_id === filter)) : actions;
  const byCol = Object.fromEntries(COLUMNS.map((c) => [c.key, sortColumn(c.key, visible.filter((a) => columnOf(a) === c.key))]));
  const live = shown ? actions.find((a) => a.id === shown.id) || null : null; // gone (merged away): the dialog closes
  // The Optional column is shown only when some action is optional.
  const hasOptional = actions.some((a) => a.spec?.optional);

  const move = (a, key) => {
    if (!a || columnOf(a) === key) return;
    if (key === "done" && a.type === "monitor") return;
    if (key === "optional" && !a.spec?.optional) return;
    onChange(a.id, { status: key });
  };
  const drop = (e, key) => {
    e.preventDefault();
    setOver("");
    const id = e.dataTransfer.getData("text/plain");
    move(actions.find((a) => a.id === id), key);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="text-muted-foreground" htmlFor="fo-board-filter">Scenario</label>
        <select id="fo-board-filter" className="h-8 rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All Scenarios</option>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.code}{s.gone ? " (deleted)" : ""}</option>)}
        </select>
        <span className="text-muted-foreground">{visible.length} {visible.length === 1 ? "action" : "actions"} · drag a card or use its menu to move it</span>
      </div>
      {!actions.length ? (
        <p className="text-xs text-muted-foreground">No action yet. Actions are worked out in step 6 of a Scenario, from the readings of its latest Run.</p>
      ) : (
        <div className={`grid gap-3 sm:grid-cols-2 ${hasOptional ? "xl:grid-cols-5" : "xl:grid-cols-4"}`}>
          {COLUMNS.filter((c) => c.key !== "optional" || hasOptional).map((c) => {
            const rows = byCol[c.key];
            const cut = (c.key === "done" || c.key === "dismissed") && !all[c.key] ? rows.slice(0, SHORT) : rows;
            return (
              <section
                key={c.key}
                aria-label={c.label}
                onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(c.key); } }}
                onDragLeave={() => setOver((o) => (o === c.key ? "" : o))}
                onDrop={(e) => drop(e, c.key)}
                className={`flex min-h-[8rem] flex-col rounded-lg border ${c.tone} ${over === c.key ? "bg-muted" : "bg-muted/40"} p-2`}
              >
                <h4 className="flex items-center gap-1.5 px-1 pb-2 text-xs font-medium text-foreground">
                  <span className={`h-2 w-2 rounded-full ${c.dot}`} aria-hidden="true" />{c.label}
                  <span className="font-normal text-muted-foreground">{rows.length}</span>
                </h4>
                <ul className="flex flex-1 flex-col gap-2">
                  {cut.map((a) => <Card key={a.id} a={a} working={working} onOpen={setShown} onMove={move} dragging={dragging} setDragging={setDragging} />)}
                  {!rows.length && <li className="rounded-md border border-dashed border-border px-2 py-3 text-center text-[11px] text-muted-foreground">Nothing here</li>}
                </ul>
                {rows.length > cut.length && <button type="button" className="mt-2 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => setAll((x) => ({ ...x, [c.key]: true }))}>Show all {rows.length}</button>}
              </section>
            );
          })}
        </div>
      )}
      <Dialog open={Boolean(live)} onOpenChange={(v) => !v && setShown(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base">{live?.title}</DialogTitle>
            <DialogDescription className="text-xs">{live ? `${kindLabel(live)} · ${COLUMNS.find((c) => c.key === columnOf(live))?.label}` : ""}</DialogDescription>
          </DialogHeader>
          {live && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1 text-xs" role="group" aria-label="Move to">
                <span className="mr-1 text-muted-foreground">Move to</span>
                {COLUMNS.filter((c) => c.key !== "optional" || live.spec?.optional).map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    disabled={working || columnOf(live) === c.key || (c.key === "done" && live.type === "monitor") || (c.key === "optional" && !live.spec?.optional)}
                    aria-pressed={columnOf(live) === c.key}
                    onClick={() => move(live, c.key)}
                    className={`rounded border px-2 py-0.5 disabled:cursor-default ${columnOf(live) === c.key ? "border-foreground text-foreground" : "border-border text-muted-foreground hover:border-foreground hover:text-foreground disabled:opacity-50"}`}
                  >{c.label}</button>
                ))}
              </div>
              <ul>{isNewAction(live) ? <ActionEntry a={live} situationCode={situationCode} working={working} onChange={onChange} startOpen hideStatus /> : <EarlierRow a={live} working={working} onChange={onChange} startOpen hideStatus />}</ul>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
