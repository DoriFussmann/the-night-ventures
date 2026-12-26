import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { INTENTS } from "../../../../lib/fan-out/core.js";
import { MIN_GAP, aimAt, labelRows, openRange, targetIn } from "../../../../lib/fan-out/scale.js";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");
const SPOT_WORDS = { low: (a) => `close to ${a.lower.code}`, mid: () => "about halfway", high: (a) => `close to ${a.upper.code}` };

/**
 * The company's Scenarios from left to right by % Named: the share of ChatGPT's answers that name the company in
 * each Scenario's latest finished Run. A spot between two measured Scenarios can be picked, in broad strokes, for a
 * new Scenario; a Scenario written for a spot keeps where it was aimed, shown as a ring.
 */
export default function Scale({ scale, error, disabled, onOpen, onAdd }) {
  const track = useRef(null);
  const [hover, setHover] = useState(""); // the id of the Scenario under the pointer
  const [ghost, setGhost] = useState(null); // the spot under the pointer, between two Scenarios
  const [picked, setPicked] = useState(null); // the spot chosen for a new Scenario
  const points = useMemo(() => scale?.points || [], [scale]);
  const unplaced = scale?.unplaced || [];
  // A label is about 64px wide: on a narrow line, points further apart still need their own rows.
  const [width, setWidth] = useState(0);
  const attach = useCallback((node) => { track.current = node; if (node) setWidth(node.offsetWidth); }, []);
  useEffect(() => {
    const onResize = () => track.current && setWidth(track.current.offsetWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const rows = useMemo(() => labelRows(points, width ? Math.max(9, Math.ceil(6400 / width)) : 9), [points, width]);
  const range = openRange(points);
  // Each gap wide enough for a Scenario, with its three broad spots.
  const gaps = useMemo(() => {
    const out = [];
    for (let i = 0; i < points.length - 1; i += 1) {
      const lo = points[i];
      const hi = points[i + 1];
      const width = hi.pct - lo.pct;
      if (width < MIN_GAP) continue;
      const spots = [1 / 6, 1 / 2, 5 / 6].map((f) => targetIn(points, lo.pct + width * f)).filter((t) => t != null && t > lo.pct && t < hi.pct);
      const unique = [...new Set(spots)];
      if (unique.length) out.push({ lo, hi, spots: unique });
    }
    return out;
  }, [points]);

  if (error) return <p className="text-xs text-muted-foreground">The scale could not be loaded. {error}</p>;
  if (!scale) return <p className="text-xs text-muted-foreground">Loading the scale…</p>;
  if (!scale.hasOwnBrand) return <p className="text-xs text-muted-foreground">Mark the company&apos;s own brand in AEO Playbook › Prompt Tests to see the scale.</p>;
  if (!points.length) return <p className="text-xs text-muted-foreground">No Scenario has a finished Run yet. The scale starts with the first one.</p>;

  const aim = picked != null ? aimAt(points, picked) : null;
  const onPoint = (e) => e.target instanceof Element && Boolean(e.target.closest("[data-point]"));
  const at = (e) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || !box.width) return null;
    return targetIn(points, ((e.clientX - box.left) / box.width) * 100);
  };
  // Where the Scenarios not run yet were aimed, and the spots the measured ones were aimed at.
  const aimed = [...points, ...unplaced].filter((p) => p.aim);

  return (
    <div className="space-y-3">
      <div className="px-6 pb-1" style={{ paddingTop: `${30 + Math.max(0, ...rows) * 18}px` }}>
        <div
          ref={attach}
          className={`relative h-10 ${range && !disabled ? "cursor-copy" : ""}`}
          onMouseMove={(e) => range && !disabled && setGhost(onPoint(e) ? null : at(e))}
          onMouseLeave={() => setGhost(null)}
          onClick={(e) => { if (!range || disabled || onPoint(e)) return; const t = at(e); if (t != null) setPicked(t); }}
        >
          {/* The line, and the part of it a new Scenario can be aimed at. */}
          <div className="absolute left-0 right-0 top-1/2 h-px bg-border" />
          {range && <div className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-foreground/25" style={{ left: `${range.lo}%`, width: `${range.hi - range.lo}%` }} />}
          {[0, 25, 50, 75, 100].map((g) => (
            <div key={g} className="pointer-events-none absolute top-1/2 flex -translate-x-1/2 flex-col items-center" style={{ left: `${g}%` }}>
              <span className="h-2 w-px bg-border" />
              <span className="mt-1.5 text-[10px] tabular-nums text-muted-foreground">{g}%</span>
            </div>
          ))}

          {/* The margin of each measurement, as a faint band on the line. */}
          {points.map((p) => {
            const from = Math.max(0, p.pct - p.margin);
            return <span key={`band-${p.id}`} className="pointer-events-none absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-emerald-600/20" style={{ left: `${from}%`, width: `${Math.min(100, p.pct + p.margin) - from}%` }} />;
          })}

          {/* Where a Scenario was aimed when it was written. */}
          {aimed.map((p) => (
            <span key={`aim-${p.id}`} className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-dashed border-foreground/50 bg-background" style={{ left: `${p.aim.target}%` }} title={`${p.code} was aimed at about ${p.aim.target}%`} />
          ))}

          {ghost != null && picked !== ghost && (
            <span className="pointer-events-none absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center" style={{ left: `${ghost}%` }}>
              <span className="flex h-4 w-4 items-center justify-center rounded-full border border-foreground/60 bg-background"><Plus className="h-3 w-3 text-foreground/70" /></span>
            </span>
          )}
          {aim && (
            <span className="pointer-events-none absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center" style={{ left: `${aim.target}%` }}>
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-foreground text-background"><Plus className="h-3.5 w-3.5" /></span>
            </span>
          )}

          {points.map((p, i) => {
            const active = hover === p.id;
            return (
              // Scenarios on the same percentage sit side by side, so each can be reached.
              <div key={p.id} data-point className="absolute top-1/2" style={{ left: `${p.pct}%`, marginLeft: `${points.slice(0, i).filter((o) => o.pct === p.pct).length * 9}px` }}>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`${p.code}, ${p.title || "no name"}: named in ${p.x} of ${p.n} answers, ${p.pct}%`}
                  className={`absolute left-0 top-0 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-emerald-600 ${active ? "ring-2 ring-emerald-600/30" : ""}`}
                  onClick={() => onOpen(p.id)}
                  onMouseEnter={() => setHover(p.id)}
                  onMouseLeave={() => setHover("")}
                  onFocus={() => setHover(p.id)}
                  onBlur={() => setHover("")}
                />
                <span className="pointer-events-none absolute left-0 w-px bg-border" style={{ bottom: "7px", height: `${6 + rows[i] * 18}px` }} />
                <span className="pointer-events-none absolute left-0 -translate-x-1/2 whitespace-nowrap text-[11px] leading-none" style={{ bottom: `${15 + rows[i] * 18}px` }}>
                  <span className="font-medium text-foreground">{p.code}</span> <span className="tabular-nums text-muted-foreground">{p.pct}%</span>
                </span>
                {active && (
                  <div className={`pointer-events-none absolute top-4 z-10 w-56 rounded-md border border-border bg-popover px-2.5 py-2 text-xs shadow-md ${p.pct > 60 ? "right-0" : "left-0"}`}>
                    <p className="font-medium text-foreground">{p.code} · {p.title || "(no name)"}</p>
                    {INTENTS[p.intent] && <p className="text-muted-foreground">{INTENTS[p.intent].label}</p>}
                    <p className="text-muted-foreground">Named in {p.x} of {p.n} answers · {p.pct}% (±{p.margin})</p>
                    <p className="text-muted-foreground">Run {p.seq}{p.at ? ` · ${day(p.at)}` : ""}</p>
                    {p.aim && <p className="text-muted-foreground">Aimed at about {p.aim.target}% · landed {p.pct - p.aim.target >= 0 ? "+" : ""}{p.pct - p.aim.target} pts from it</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {unplaced.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Not run yet: {unplaced.map((u, i) => (
            <React.Fragment key={u.id}>
              {i > 0 && ", "}
              <button type="button" disabled={disabled} className="underline underline-offset-2 hover:text-foreground" onClick={() => onOpen(u.id)}>{u.code}</button>
              {u.aim ? ` (aimed at about ${u.aim.target}%)` : ""}
            </React.Fragment>
          ))}. A Scenario takes its place on the scale with its first finished Run.
        </p>
      )}

      {gaps.length > 0 ? (
        <div className="space-y-1.5">
          {gaps.map((g) => (
            <div key={`${g.lo.id}-${g.hi.id}`} className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">Add a Scenario between {g.lo.code} ({g.lo.pct}%) and {g.hi.code} ({g.hi.pct}%):</span>
              {g.spots.map((t) => {
                const a = aimAt(points, t);
                if (!a) return null;
                return (
                  <button key={t} type="button" disabled={disabled} onClick={() => setPicked(t)} className={`rounded-md border px-2 py-1 ${picked === t ? "border-foreground text-foreground" : "border-border text-muted-foreground hover:border-foreground/40 hover:text-foreground"}`}>
                    {SPOT_WORDS[a.spot](a)} · about {t}%
                  </button>
                );
              })}
            </div>
          ))}
          <p className="text-[11px] text-muted-foreground">Or click the line between two Scenarios. The spot is a broad aim, not a promise: the new Scenario&apos;s Run decides where it lands.</p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">A new Scenario can be aimed between two Scenarios that have been run and are at least {MIN_GAP} points apart.</p>
      )}

      {aim && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
          <span className="text-foreground">
            <span className="font-medium">New Scenario at about {aim.target}%</span> · between {aim.lower.code} ({aim.lower.pct}%) and {aim.upper.code} ({aim.upper.pct}%), {SPOT_WORDS[aim.spot](aim)}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <Button type="button" size="sm" disabled={disabled} onClick={() => onAdd(aim.target)}><Plus className="mr-1.5 h-3.5 w-3.5" />Write it for this spot</Button>
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setPicked(null)}>Cancel</Button>
          </span>
        </div>
      )}
    </div>
  );
}
