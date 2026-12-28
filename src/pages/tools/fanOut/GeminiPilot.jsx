import React, { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { pilotSerp, pilotStatus, pilotStep } from "./api";

const STEP = 4;
const SERP_STEP = 6;
const TEXT = {
  gemini: "Every prompt of this Scenario, once on the Gemini app and once on the Gemini API.",
  gemini2: "Every prompt of this Scenario on the Gemini API with the app's own model, once as it comes and once told to search. Then each search it ran is checked on Google.",
  aimode: "Every prompt of this Scenario, once on Google AI Mode: the answer and the pages it cites.",
};
const TITLE = { gemini: "Gemini pilot", gemini2: "Gemini pilot 2", aimode: "Google AI Mode pilot" };
const idOf = (c) => `${c.pilot}|${c.promptId}|${c.engine}`;

/**
 * A pilot of one Scenario (Gemini, or Google AI Mode), shown only with `?pilot=gemini`, `?pilot=gemini2` or
 * `?pilot=aimode` in the address. The tab
 * drives it, a few captures at a time; a closed tab loses nothing.
 */
export default function GeminiPilot({ companyId, situationId, set }) {
  const [status, setStatus] = useState(null);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState("");
  const stop = useRef(false);

  useEffect(() => {
    stop.current = false;
    pilotStatus(companyId, situationId, set).then(setStatus).catch((err) => setNote(err?.message || "Could not load the pilot"));
    return () => { stop.current = true; };
  }, [companyId, situationId, set]);

  const run = async () => {
    setRunning(true);
    setNote("");
    try {
      let s = await pilotStatus(companyId, situationId, set);
      // Each capture and each Google check gets two tries in all: one that fails twice is left for a later click.
      const tries = {};
      const pick = (items, key, n) => {
        const out = items.filter((x) => (tries[key(x)] || 0) < 2).slice(0, n);
        for (const x of out) tries[key(x)] = (tries[key(x)] || 0) + 1;
        return out;
      };
      for (;;) {
        const calls = pick(s.left, idOf, STEP);
        if (!calls.length || stop.current) break;
        s = (await pilotStep(companyId, situationId, set, calls)).status;
        setStatus(s);
      }
      while (s.serp?.ready && !stop.current) {
        const queries = pick(s.serp.left, (q) => `q|${q}`, SERP_STEP);
        if (!queries.length) break;
        s = (await pilotSerp(companyId, situationId, set, queries)).status;
        setStatus(s);
      }
      const leftOver = s.left.length + (s.serp?.left.length || 0);
      if (leftOver) setNote(`${leftOver} step${leftOver === 1 ? "" : "s"} failed twice. Run again to retry.`);
    } catch (err) {
      setNote(err?.message || "The pilot stopped. Run again to continue.");
    } finally {
      setRunning(false);
    }
  };

  // With Google checks (pilot 2), a capture that keeps failing does not hold "Done" back: the checks decide.
  const done = status && status.planned > 0 && (status.serp ? status.serp.ready && status.serp.left.length === 0 && status.done > 0 : status.left.length === 0);
  return (
    <section className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-4">
      <h2 className="text-sm font-medium text-foreground">{TITLE[set] || TITLE.gemini}</h2>
      <p className="text-xs text-muted-foreground">{TEXT[set] || TEXT.gemini} Nothing here changes a Run or its results. Keep this tab open while it runs.</p>
      {status && (
        <p className="text-sm text-foreground">
          {status.done} of {status.planned} captures done
          {status.serp?.ready && <span> · {status.serp.done} of {status.serp.planned} Google checks done</span>}
          {status.failed.length > 0 && <span className="text-destructive"> · {status.failed.length} failed</span>}
          <span className="text-muted-foreground"> · ${Number(status.cost).toFixed(2)} spent</span>
        </p>
      )}
      {status && status.failed.length > 0 && <p className="text-xs text-destructive">{status.failed[0].error}</p>}
      {note && <p className="text-xs text-destructive">{note}</p>}
      {done ? (
        <p className="text-sm font-medium text-emerald-800">Done. Tell Claude the pilot has finished.</p>
      ) : (
        <Button size="sm" onClick={run} disabled={running || !status || status.planned === 0}>
          {running ? <><Loader2 className="mr-1 h-3 w-3 animate-spin" /> Running…</> : status && status.done > 0 ? "Continue the pilot" : "Run the pilot"}
        </Button>
      )}
    </section>
  );
}
