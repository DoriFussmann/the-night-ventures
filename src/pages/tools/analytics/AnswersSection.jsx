import React from "react";
import { Link } from "react-router-dom";
import { Section } from "@/components/SectionBlocks";
import { DataTable, Pill } from "./parts";
import { fmtDate, fmtNum, fmtPct } from "./format";

// Outcome of one prompt, best case over its runs. Order = best to worst.
const OUTCOME = {
  Named: "bg-emerald-500",
  "Cited, not named": "bg-sky-500",
  "Retrieved, not cited": "bg-amber-500",
  Absent: "bg-muted-foreground/50",
  "No search": "bg-muted-foreground/20",
};

function CountBar({ n, max, strong }) {
  return (
    <span className="block h-1.5 w-full min-w-[60px] rounded bg-muted" aria-hidden="true">
      <span className={`block h-1.5 rounded ${strong ? "bg-primary" : "bg-muted-foreground/50"}`} style={{ width: `${max > 0 ? (n / max) * 100 : 0}%` }} />
    </span>
  );
}

/** Prompt Tests in two cards: what happened to each prompt, and you against your competitors. */
export default function AnswersSection({ answers, companyId }) {
  const testsHref = `/company/${companyId}/aeo-playbook?tab=tests`;
  const link = (
    <Link to={testsHref} className="text-xs text-primary underline-offset-2 hover:underline">
      Prompt Tests →
    </Link>
  );
  if (!answers) {
    return (
      <Section title="Answer outcomes" actions={link}>
        <p className="text-xs text-muted-foreground">No prompts tested yet.</p>
      </Section>
    );
  }
  const { tested } = answers;
  const maxNamed = Math.max(0, ...answers.brands.map((b) => b.named));
  // Ranked by prompts named in, then by prompts cited in; brands level on both share a rank.
  const order = [...answers.brands].sort((a, b) => b.named - a.named || b.cited - a.cited || a.name.localeCompare(b.name));
  const ranked = order.map((b) => ({ ...b, rank: 1 + order.findIndex((o) => o.named === b.named && o.cited === b.cited) }));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section
        title="Answer outcomes"
        actions={
          <span className="text-xs text-muted-foreground">
            {answers.engine} · {fmtNum(tested)} prompts · {fmtDate(answers.lastRun)}
            {answers.partial ? " · partial" : ""}
          </span>
        }
      >
        <div
          className="mb-3 flex h-3 w-full overflow-hidden rounded bg-muted"
          role="img"
          aria-label={answers.outcomes.map((o) => `${o.label}: ${o.prompts} of ${tested} prompts`).join(". ")}
        >
          {answers.outcomes
            .filter((o) => o.prompts > 0)
            .map((o) => (
              <div key={o.label} className={`${OUTCOME[o.label] || "bg-muted-foreground/30"} border-r border-background last:border-0`} style={{ width: `${(o.prompts / tested) * 100}%` }} />
            ))}
        </div>
        <DataTable
          rowKey={(r) => r.label}
          rows={answers.outcomes}
          columns={[
            {
              key: "label",
              label: "Outcome",
              render: (r) => (
                <span className="inline-flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-[2px] ${OUTCOME[r.label] || "bg-muted-foreground/30"}`} aria-hidden="true" />
                  {r.label}
                </span>
              ),
            },
            { key: "prompts", label: "Prompts", align: "right", render: (r) => fmtNum(r.prompts) },
            { key: "share", label: "Share", align: "right", render: (r) => fmtPct(r.prompts / tested, 0) },
          ]}
        />
      </Section>

      <Section title="You vs competitors, ranked by named" actions={link}>
        <DataTable
          rowKey={(r) => r.name}
          rows={ranked}
          columns={[
            { key: "rank", label: "#", className: "w-8 text-muted-foreground", render: (r) => r.rank },
            {
              key: "name",
              label: "Brand",
              render: (r) => (
                <span className={r.own ? "font-semibold" : undefined}>
                  {r.name} {r.own ? <Pill tone="info">You</Pill> : null}
                </span>
              ),
            },
            { key: "bar", label: "", className: "w-1/4", render: (r) => <CountBar n={r.named} max={maxNamed} strong={r.own} /> },
            { key: "named", label: "Named", align: "right", render: (r) => fmtPct(r.named / tested, 0) },
            { key: "cited", label: "Cited", align: "right", render: (r) => fmtPct(r.cited / tested, 0) },
          ]}
        />
      </Section>
    </div>
  );
}
