import React, { useState } from "react";
import { ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { groupActions } from "../../../../lib/fan-out/actions.js";

/** The Scenarios an action comes from, once each, in code order: [{ id, code }]. */
const sourcesOf = (a) => {
  const seen = new Map();
  for (const e of a.evidence || []) if (e.situation_id && !seen.has(e.situation_id)) seen.set(e.situation_id, e.code || "");
  return [...seen].map(([id, code]) => ({ id, code })).sort((x, y) => x.code.localeCompare(y.code));
};

/**
 * Every open action of the company, from all its Scenarios, in one list. Nothing is worked out here: clicking an
 * action opens the Scenario it comes from at step 6, where it is changed.
 */
export default function OpenActions({ actions, situations, disabled, onGo }) {
  const [open, setOpen] = useState(false);
  const live = new Set(situations.map((s) => s.id));
  const openOnes = actions.filter((a) => a.status === "open");
  const { groups, earlier } = groupActions(openOnes);
  const sections = [...groups.map((g) => ({ key: g.type, label: g.label, rows: g.rows })), ...(earlier.length ? [{ key: "earlier", label: "Earlier", rows: earlier }] : [])];
  const go = (id) => { setOpen(false); onGo(id); };
  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setOpen(true)}><ListChecks className="mr-1.5 h-3.5 w-3.5" />Open actions ({openOnes.length})</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base">Open actions, all Scenarios</DialogTitle>
            <DialogDescription className="text-xs">{openOnes.length} open. Click one to open the Scenario it comes from, at its actions (step 6).</DialogDescription>
          </DialogHeader>
          {!openOnes.length && <p className="text-xs text-muted-foreground">No open action.</p>}
          <div className="space-y-4">
            {sections.map((sec) => (
              <div key={sec.key} className="space-y-1.5">
                <p className="text-xs font-medium text-foreground">{sec.label} <span className="font-normal text-muted-foreground">· {sec.rows.length}</span></p>
                <ul className="space-y-1.5">
                  {sec.rows.map((a) => {
                    const from = sourcesOf(a);
                    const first = from.find((s) => live.has(s.id));
                    return (
                      <li key={a.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-xs">
                        <button type="button" className="min-w-0 flex-1 text-left text-foreground hover:underline disabled:no-underline disabled:opacity-60" disabled={!first} onClick={() => first && go(first.id)}>{a.title}</button>
                        <span className="flex flex-wrap gap-1">
                          {from.map((s) => live.has(s.id)
                            ? <button key={s.id} type="button" className="rounded border border-border px-1.5 py-0.5 text-muted-foreground hover:border-foreground hover:text-foreground" onClick={() => go(s.id)}>{s.code || "Scenario"}</button>
                            : <span key={s.id} className="rounded border border-dashed border-border px-1.5 py-0.5 text-muted-foreground" title="This Scenario was deleted">{s.code || "Scenario"} · deleted</span>)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
