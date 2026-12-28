import React from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/SectionBlocks";
import { ActionButtons } from "./OpportunitiesSection";
import { DataTable, Delta, PageLink, Pill } from "./parts";
import { fmtDate, fmtNum, fmtPct } from "./format";

function sessionsChange(r) {
  return r.prevSessions > 0 ? (r.sessions - r.prevSessions) / r.prevSessions : null;
}

const EVIDENCE = {
  cited: { label: "Cited", tone: "good" },
  read: { label: "Read", tone: "info" },
  clicked: { label: "Clicked", tone: "muted" },
};

const dash = <span className="text-muted-foreground">—</span>;

/** Pages AI systems used: cited in a tested answer, read live, or clicked through to. */
function CitedPages({ citations }) {
  return (
    <Section title="Cited pages">
      <DataTable
        rowKey={(r) => r.path}
        rows={citations}
        limit={10}
        empty="No cited pages."
        columns={[
          { key: "path", label: "Page", className: "break-all", render: (r) => <PageLink url={r.url}>{r.path}</PageLink> },
          {
            key: "evidence",
            label: "Evidence",
            render: (r) => (
              <span className="flex flex-wrap gap-1">
                {r.evidence.map((e) => (
                  <Pill key={e} tone={EVIDENCE[e]?.tone}>
                    {EVIDENCE[e]?.label || e}
                  </Pill>
                ))}
              </span>
            ),
          },
          { key: "assistants", label: "AI systems", render: (r) => r.assistants.join(", ") || dash },
          {
            key: "prompts",
            label: "Prompts",
            align: "right",
            sortValue: (r) => r.questionCount || r.questions.length,
            render: (r) => {
              const count = r.questionCount || r.questions.length;
              return count ? <span title={r.questions.map((q) => q.question).join("\n")}>{fmtNum(count)}</span> : dash;
            },
          },
          { key: "visits", label: "Visits", align: "right", sortValue: (r) => r.visits || 0, render: (r) => (r.visits ? fmtNum(r.visits) : dash) },
          { key: "reads", label: "Live AI reads", align: "right", sortValue: (r) => r.liveReads || 0, render: (r) => (r.liveReads ? fmtNum(r.liveReads) : dash) },
        ]}
      />
    </Section>
  );
}

/** Google AI Overviews for the core keywords; a keyword that cites others gets the button to fix it. */
function Overviews({ summary, companyId, onCheckAi, checkingAi }) {
  const { ai, setup } = summary;
  const gaps = new Map((summary.opportunities?.ai_gap || []).map((item) => [item.query, item]));
  return (
    <Section
      title="Actions · Google AI Overview"
      actions={
        <>
          {setup.aiCheckedAt ? <span className="text-xs text-muted-foreground">Checked {fmtDate(setup.aiCheckedAt)}</span> : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onCheckAi}
            disabled={checkingAi || !setup.dataforseoConfigured || !summary.keywordCount}
            title="Runs paid DataForSEO checks for up to 20 keywords"
          >
            {checkingAi ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
            {checkingAi ? "Checking…" : "Check now"}
          </Button>
        </>
      }
    >
      <DataTable
        rowKey={(r) => r.keyword}
        rows={ai.checks}
        empty={summary.keywordCount ? "Not checked yet." : "No core keywords: add pillars in the Content Map."}
        columns={[
          { key: "keyword", label: "Keyword", className: "break-words" },
          {
            key: "aio",
            label: "Overview",
            render: (r) =>
              r.error ? <Pill tone="warn">Check failed</Pill> : <Pill tone={r.has_ai_overview ? "info" : "muted"}>{r.has_ai_overview ? "Shown" : "None"}</Pill>,
          },
          {
            key: "cited",
            label: "You cited",
            render: (r) =>
              r.error || !r.has_ai_overview ? (
                dash
              ) : (
                <span className="inline-flex items-center gap-1">
                  <Pill tone={r.cited ? "good" : "bad"}>{r.cited ? "Yes" : "No"}</Pill>
                  {r.previouslyCited != null && r.previouslyCited !== r.cited ? (
                    <span className="text-[10px] text-muted-foreground">{r.cited ? "new" : "lost"}</span>
                  ) : null}
                </span>
              ),
          },
          { key: "rank", label: "Google rank", align: "right", render: (r) => (r.organic_position ? fmtNum(r.organic_position) : dash) },
          {
            key: "who",
            label: "Cited instead",
            className: "break-words",
            render: (r) => {
              const rivals = Array.isArray(r.competitors_cited) ? r.competitors_cited : [];
              const others = Array.isArray(r.cited_domains) ? r.cited_domains.slice(0, 3) : [];
              if (!rivals.length && !others.length) return dash;
              return (
                <span>
                  {rivals.length ? <span className="font-medium">{rivals.join(", ")}</span> : null}
                  {rivals.length && others.length ? " · " : null}
                  {others.join(", ")}
                </span>
              );
            },
          },
          {
            key: "action",
            label: "",
            align: "right",
            className: "whitespace-nowrap",
            render: (r) => (gaps.has(r.keyword) ? <ActionButtons companyId={companyId} item={gaps.get(r.keyword)} /> : null),
          },
        ]}
      />
    </Section>
  );
}

/** The AI view's breakdown and actions. */
export default function AiSection({ summary, companyId, onCheckAi, checkingAi }) {
  const { traffic, ai, bots } = summary;
  const assistants = traffic?.assistants?.filter((a) => a.sessions > 0 || a.prevSessions > 0) || [];

  return (
    <>
      <CitedPages citations={ai.citations || []} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Assistants">
          <DataTable
            rowKey={(r) => r.name}
            rows={assistants}
            empty={traffic ? "No AI visits." : "GA4 is not connected."}
            columns={[
              { key: "name", label: "Assistant" },
              { key: "sessions", label: "Visits", align: "right", render: (r) => fmtNum(r.sessions) },
              { key: "engaged", label: "Engaged", align: "right", render: (r) => (r.sessions > 0 ? fmtPct(r.engaged / r.sessions, 0) : "—") },
              { key: "delta", label: "Δ", align: "right", render: (r) => <Delta value={sessionsChange(r)} /> },
            ]}
          />
        </Section>
        <Section title="AI bots">
          <DataTable
            rowKey={(r) => r.bot}
            rows={bots.installed ? bots.byBot : []}
            limit={8}
            empty={bots.installed ? "No crawler hits." : "Crawler tracking is not installed."}
            columns={[
              { key: "bot", label: "Crawler" },
              { key: "kind", label: "Type", render: (r) => <Pill tone={r.kind === "search" ? "muted" : "info"}>{r.kindLabel}</Pill> },
              { key: "hits", label: "Hits", align: "right", render: (r) => fmtNum(r.hits) },
              { key: "pages", label: "Pages", align: "right", render: (r) => fmtNum(r.pages) },
              { key: "delta", label: "Δ", align: "right", render: (r) => <Delta value={r.prevHits > 0 ? (r.hits - r.prevHits) / r.prevHits : null} /> },
            ]}
          />
        </Section>
      </div>

      <Overviews summary={summary} companyId={companyId} onCheckAi={onCheckAi} checkingAi={checkingAi} />
    </>
  );
}
