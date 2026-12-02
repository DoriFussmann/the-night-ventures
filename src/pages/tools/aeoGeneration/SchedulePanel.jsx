import React, { useMemo, useState } from "react";
import { CalendarCheck, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addDays, isWeekend } from "../../../../lib/publish-schedule/plan.js";
import { pipelineOf, planPublishDays, planPushToTop } from "../../../../lib/aeo/schedule.js";
import { isTopBrief } from "../../../../lib/fan-out/brief.js";
import { formatDay } from "./DraftPanel";

function firstWorkdayAfter(day) {
  let d = addDays(day, 1);
  while (isWeekend(d)) d = addDays(d, 1);
  return d;
}

/**
 * Pick a start workday, tick approved articles in the order they should go
 * out: each tick takes the next free workday.
 */
export default function SchedulePanel({ approved, today, taken, movable = taken, busy, onSchedule }) {
  const [start, setStart] = useState(() => firstWorkdayAfter(today));
  const [order, setOrder] = useState([]);
  // Where the ticked articles go: after everything scheduled ("end"), before it ("top"), or from a day you pick ("day").
  const [where, setWhere] = useState("end");
  const pipeline = useMemo(() => pipelineOf(taken, today), [taken, today]);
  const topStart = planPushToTop(1, { today, fixed: taken.filter((d) => !movable.includes(d)) }).days[0] || firstWorkdayAfter(today);
  const endStart = planPublishDays(1, { today, start: pipeline.last ? addDays(pipeline.last, 1) : "", taken })[0] || firstWorkdayAfter(today);

  const startProblem = where !== "day"
    ? ""
    : !start
    ? "Pick a start day."
    : start <= today
      ? "Pick a day after today."
      : isWeekend(start)
        ? "Pick a workday (Monday to Friday)."
        : "";

  const pushed = useMemo(
    () => {
      // The days of articles that can move (scheduled) and of those that cannot (being written or published), as the scheduling itself counts them.
      const left = [...movable];
      const fixed = taken.filter((d) => { const i = left.indexOf(d); if (i === -1) return true; left.splice(i, 1); return false; });
      return planPushToTop(order.length, { today, scheduled: movable.map((d, i) => ({ id: `${d}-${i}`, publish_on: d })), fixed });
    },
    [order.length, taken, movable, today]
  );
  const days = useMemo(
    () => (startProblem ? [] : where === "top" ? pushed.days : planPublishDays(order.length, { today, start: where === "end" ? endStart : start, taken })),
    [order.length, start, startProblem, taken, today, where, pushed, endStart]
  );
  const lastAfterPush = pushed.moves.reduce((m, x) => (x.to > m ? x.to : m), pipeline.last);
  const dayFor = new Map(order.map((id, i) => [id, days[i]]));
  const skipped = where === "day" ? taken.filter((d) => d >= start && days.length && d <= days[days.length - 1]) : [];

  // Ticking an article marked for the top of the pipeline (in Fan-Out) pre-selects "Push to the top"; it can still be changed.
  const toggle = (id) => {
    if (!order.includes(id) && isTopBrief(approved.find((b) => b.id === id))) setWhere("top");
    setOrder((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  if (!approved.length) return null;

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium text-foreground">Schedule approved articles</h2>
          <p className="text-xs text-muted-foreground">
            Choose where they go, then tick articles in the order they should go out. One per workday.
          </p>
        </div>
        {where === "day" && (
          <label className="space-y-1">
            <span className="block text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Start on</span>
            <Input type="date" className="h-8 w-44 text-xs" value={start} min={addDays(today, 1)} onChange={(e) => setStart(e.target.value)} />
          </label>
        )}
      </div>
      <div className="space-y-1.5 rounded-md border border-border bg-muted/30 p-3 text-xs">
        <p className="font-medium text-foreground">
          {pipeline.count
            ? `In the pipeline now: ${pipeline.count} article${pipeline.count === 1 ? "" : "s"} scheduled, the last on ${formatDay(pipeline.last)}.`
            : "Nothing is scheduled after today."}
        </p>
        {[
          ["end", "Add to the end of the pipeline", pipeline.count ? `Starts ${formatDay(endStart)}, after the ${pipeline.count} already scheduled. Nothing moves.` : `Starts ${formatDay(endStart)}.`],
          ["top", "Push to the top of the pipeline", pipeline.count ? `Starts ${formatDay(topStart)}. ${order.length ? `${pushed.moves.length} scheduled article${pushed.moves.length === 1 ? "" : "s"} move back; the last would go out on ${formatDay(lastAfterPush)} instead of ${formatDay(pipeline.last)}.` : "The articles already scheduled move back, one workday for each article you tick."}` : `Starts ${formatDay(topStart)}.`],
          ["day", "Start on a day I pick", "Takes the free workdays from that day on. Nothing moves."],
        ].map(([key, label, hint]) => (
          <label key={key} className="flex cursor-pointer items-start gap-2">
            <input type="radio" name="schedule-where" className="mt-0.5" checked={where === key} disabled={busy} onChange={() => setWhere(key)} />
            <span>
              <span className="text-foreground">{label}</span>
              <span className="block text-muted-foreground">{hint}</span>
            </span>
          </label>
        ))}
      </div>
      {startProblem && <p className="text-xs text-destructive">{startProblem}</p>}

      <label className="flex cursor-pointer items-center gap-3 rounded-md border-b border-border px-2 pb-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          disabled={busy}
          checked={order.length === approved.length}
          ref={(el) => { if (el) el.indeterminate = order.length > 0 && order.length < approved.length; }}
          onChange={() => { if (order.length !== approved.length && approved.some(isTopBrief)) setWhere("top"); setOrder(order.length === approved.length ? [] : approved.map((b) => b.id)); }}
        />
        Select all {approved.length}, in the order listed
      </label>

      <ul className="space-y-1">
        {approved.map((b) => {
          const pos = order.indexOf(b.id);
          return (
            <li key={b.id}>
              <label className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted/40">
                <input type="checkbox" checked={pos !== -1} onChange={() => toggle(b.id)} disabled={busy} />
                <span className="w-8 text-right text-xs text-muted-foreground">{pos !== -1 ? `#${pos + 1}` : ""}</span>
                <span className="min-w-0 flex-1 truncate">
                  {b.title}
                  {isTopBrief(b) ? <span className="ml-2 text-[11px] text-emerald-700">top of the pipeline</span> : null}
                  {b.warn ? <span className="ml-2 text-[11px] text-amber-700">{b.warn}</span> : null}
                </span>
                <span className="w-28 shrink-0 text-right text-xs text-foreground">{dayFor.get(b.id) ? formatDay(dayFor.get(b.id)) : ""}</span>
              </label>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <span className="text-[11px] text-muted-foreground">
          {skipped.length ? `Skipping ${skipped.map(formatDay).join(", ")}: another article already publishes that day.` : ""}
        </span>
        <Button
          type="button"
          size="sm"
          disabled={busy || !order.length || Boolean(startProblem)}
          onClick={async () => {
            await onSchedule(order.map((id) => approved.find((b) => b.id === id)).filter(Boolean), where === "end" ? endStart : where === "day" ? start : "", { top: where === "top" });
            setOrder([]);
          }}
        >
          {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <CalendarCheck className="mr-1.5 h-3.5 w-3.5" />}
          Schedule {order.length || ""} article{order.length === 1 ? "" : "s"}
        </Button>
      </div>
    </section>
  );
}
