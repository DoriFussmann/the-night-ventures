import React, { useState } from "react";
import { Section } from "@/components/SectionBlocks";
import { DataTable, Delta, Segmented } from "./parts";
import { fmtNum, fmtPct } from "./format";

function ShareBar({ value }) {
  const pct = Math.max(0, Math.min(1, Number(value) || 0));
  return (
    <div className="h-1.5 w-full min-w-[60px] rounded bg-muted" aria-hidden="true">
      <div className="h-1.5 rounded bg-primary" style={{ width: `${pct * 100}%` }} />
    </div>
  );
}

function change(current, previous) {
  return previous > 0 ? (current - previous) / previous : null;
}

/** Where visits come from: one row per source, with its channel. */
export default function SourcesSection({ traffic }) {
  const [channel, setChannel] = useState("all");
  const sources = traffic?.sources || [];
  const total = traffic?.current.sessions || 0;
  const share = (row) => (total > 0 ? row.sessions / total : 0);
  const channels = [...new Set(sources.map((s) => s.channel).filter(Boolean))];
  const active = channels.includes(channel) ? channel : "all";
  const rows = active === "all" ? sources : sources.filter((s) => s.channel === active);

  return (
    <Section
      title="Sources"
      actions={
        channels.length > 1 ? (
          <Segmented
            label="Channel"
            value={active}
            onChange={setChannel}
            options={[{ value: "all", label: "All" }, ...channels.map((c) => ({ value: c, label: c }))]}
          />
        ) : null
      }
    >
      <DataTable
        key={active}
        rowKey={(r) => r.name}
        rows={rows}
        empty={traffic ? "No visits." : "GA4 is not connected."}
        defaultSort={{ key: "sessions", dir: "desc" }}
        columns={[
          { key: "name", label: "Source", className: "break-all" },
          { key: "channel", label: "Channel", render: (r) => r.channel || <span className="text-muted-foreground">—</span> },
          { key: "bar", label: "", render: (r) => <ShareBar value={share(r)} />, className: "w-1/5" },
          { key: "share", label: "Share", align: "right", render: (r) => fmtPct(share(r), 0) },
          { key: "sessions", label: "Visits", align: "right", sortValue: (r) => r.sessions, render: (r) => fmtNum(r.sessions) },
          {
            key: "engaged",
            label: "Engaged",
            align: "right",
            sortValue: (r) => (r.sessions > 0 ? r.engaged / r.sessions : -1),
            render: (r) => (r.sessions > 0 ? fmtPct(r.engaged / r.sessions, 0) : "—"),
          },
          { key: "delta", label: "Δ", align: "right", render: (r) => <Delta value={change(r.sessions, r.prevSessions)} /> },
        ]}
      />
    </Section>
  );
}
