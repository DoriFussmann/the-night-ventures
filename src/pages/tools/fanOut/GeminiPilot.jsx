import React, { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { pilotStatus, pilotStep } from "./api";

const STEP = 4;

/**
 * The Gemini pilot of one Scenario, shown only with `?pilot=gemini` in the address: every prompt once on the
 * Gemini app and once on the Gemini API. The tab drives it, four captures at a time; a closed tab loses nothing.
 */
export default function GeminiPilot({ companyId, situationId }) {
  const [status, setStatus] = useState(null);
  const [running, setRunning] = useState(false);
  const [note, setNote] = useState("");
  const stop = useRef(false);

  useEffect(() => {
    stop.current = false;
    pilotStatus(companyId, situationId).then(setStatus).catch((err) => setNote(err?.message || "Could not load the pilot"));
    return () => { stop.current = true; };
  }, [companyId, situationId]);

  const run = async () => {
    setRunning(true);
    setNote("");
    try {
      let s = await pilotStatus(companyId, situationId);
      // Each capture gets two tries in all: one that fails twice is left for a later click.
      const tries = {};
      for (;;) {
        const calls = s.left.filter((c) => (tries[`${c.promptId}|${c.engine}`] || 0) < 2).slice(0, STEP);
        if (!calls.length || stop.current) break;
        for (const c of calls) tries[`${c.promptId}|${c.engine}`] = (tries[`${c.promptId}|${c.engine}`] || 0) + 1;
        const out = await pilotStep(companyId, situationId, calls);
        s = out.status;
        setStatus(s);
      }
      if (s.left.length) setNote(`${s.left.length} capture${s.left.length === 1 ? "" : "s"} failed twice. Run again to retry.`);
    } catch (err) {
      setNote(err?.message || "The pilot stopped. Run again to continue.");
    } finally {
      setRunning(false);
    }
  };

  const done = status && status.left.length === 0 && status.planned > 0;
  return (
    <section className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-4">
      <h2 className="text-sm font-medium text-foreground">Gemini pilot</h2>
      <p className="text-xs text-muted-foreground">
        Every prompt of this Scenario, once on the Gemini app and once on the Gemini API. Nothing here changes a Run or its results. Keep this tab open while it runs.
      </p>
      {status && (
        <p className="text-sm text-foreground">
          {status.done} of {status.planned} captures done
          {status.failed.length > 0 && <span className="text-destructive"> · {status.failed.length} failed</span>}
          <span className="text-muted-foreground"> · ${Number(status.cost).toFixed(2)} spent (about ${Number(status.estCost).toFixed(2)} in all)</span>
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
