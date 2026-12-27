import React, { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Check, ChevronDown, ChevronRight, Loader2, RefreshCw } from "lucide-react";
import { Fold, SearchTable, SummaryCard } from "./Score";
import { Button } from "@/components/ui/button";
import { ACTION_TYPES, HOW, NAMED_MIN, RESULTS, RULINGS, asksIfOurs, byPersona, funnelLines, kindOf, kindOfResult, readingCurrent, readingKind, styleLine } from "../../../../lib/fan-out/results.js";
import { RUNGS, RUNG_KEYS, ladderLine } from "../../../../lib/fan-out/ladder.js";
import { RUNG_NOTE, VERDICT_LABELS, actionsOfRung, summaryOf } from "../../../../lib/fan-out/diagnosis.js";
import { ISSUES } from "../../../../lib/fan-out/recommend.js";
import { PERSONA_SETS, STYLE_BY_KEY } from "../../../../lib/fan-out/core.js";
import { ACTION_KINDS, OTHERS_FACTS_NOTE, actionCodes, actionsFromResult, evidenceLine, isNewAction } from "../../../../lib/fan-out/actions.js";
import ActionsBoard from "./ActionsBoard";
import CopyDownload from "./CopyDownload";
import { actionFileName, actionMarkdown } from "../../../../lib/fan-out/report.js";
import { modifiable } from "../../../../lib/fan-out/modify.js";

const TONE = {
  none: "border-border bg-muted text-muted-foreground",
  first: "border-emerald-300 bg-emerald-50 text-emerald-800",
  gap: "border-amber-300 bg-amber-50 text-amber-900",
  close: "border-border bg-background text-foreground",
};
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");

function Chip({ children, tone = "border-border bg-muted text-muted-foreground" }) {
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] ${tone}`}>{children}</span>;
}

/** One line of a result: what it is, who set it (the app's count, or the AI's estimate), and the content. */
function Line({ label, by, children }) {
  return (
    <div className="grid gap-x-3 gap-y-0.5 py-1.5 text-xs sm:grid-cols-[11rem_1fr]">
      <p className="text-muted-foreground">{label}{by === "ai" && <span className="ml-1 rounded bg-muted px-1 text-[10px] uppercase tracking-wider">AI estimate</span>}</p>
      <div className="min-w-0 text-foreground">{children}</div>
    </div>
  );
}

/** Only a web address (http or https) is a link; anything else that came from the data is shown as plain text. */
export const isWebUrl = (u) => /^https?:\/\//i.test(String(u || "").trim());
const link = (p) => {
  const url = String(p?.url || "").trim();
  const label = p?.title && p.title !== p.domain ? p.title : url.replace(/^https?:\/\/(www\.)?/, "");
  return isWebUrl(url) ? <a className="break-all underline underline-offset-2" href={url} target="_blank" rel="noreferrer">{label}</a> : <span className="break-all">{label || url}</span>;
};
const pageList = (pages, of, max = 4) => (
  <ul className="space-y-0.5">
    {pages.slice(0, max).map((p) => <li key={p.url || p.domain}>{p.url ? link(p) : p.domain} <span className="text-muted-foreground">· {p.runs} of {of}</span></li>)}
  </ul>
);

function Searches({ rows }) {
  if (!rows.length) return <span className="text-muted-foreground">ChatGPT ran no web search in those answers.</span>;
  return (
    <ul className="space-y-0.5 font-mono text-[11px]">
      {rows.slice(0, 6).map((q) => <li key={q.q}>{q.q} <span className="font-sans text-muted-foreground">· in {q.runs} answers{q.variants > 1 ? `, ${q.variants} wordings` : ""}</span></li>)}
      {rows.length > 6 && <li className="font-sans text-muted-foreground">and {rows.length - 6} more</li>}
    </ul>
  );
}

function Quotes({ label, quotes }) {
  if (!(quotes || []).length) return null;
  return <Line label={label}><ul className="space-y-0.5 text-muted-foreground">{quotes.map((q) => <li key={q}>“{q}”</li>)}</ul></Line>;
}

function Unread({ pages }) {
  const bad = (pages || []).filter((p) => !p.ok);
  if (!bad.length) return null;
  return <span className="block text-amber-800">Could not be read: {bad.map((p) => `${p.url || p.domain} (${p.error})`).join("; ")}</span>;
}

/** Where the company is the brand named most: what works, to be repeated elsewhere. */
function Works({ r, saved }) {
  const a = saved?.analysis || {};
  return (
    <>
      <Line label="Your pages ChatGPT cited">
        {r.ownCited.length ? pageList(r.ownCited, r.own.x) : "None of your pages was cited in the answers that name you: ChatGPT named you from what it already knew."}
        <Unread pages={saved?.pages} />
      </Line>
      <Line label="What ChatGPT searched">{r.searchRecord ? <SearchTable rec={r.searchRecord} /> : <Searches rows={r.searchesNamed} />}</Line>
      <Quotes label="How ChatGPT described you" quotes={r.ownQuotes} />
      {saved && (
        <Line label="What works" by="ai">
          {a.fit && <span className="block">{a.fit}</span>}
          {(a.lessons || []).length > 0 ? (
            <ul className="mt-1 list-disc space-y-1 pl-4">
              {a.lessons.map((l) => <li key={l.lesson}>{l.lesson} <span className="text-muted-foreground">{l.evidence}</span></li>)}
            </ul>
          ) : !a.fit && <span className="text-muted-foreground">No lesson could be drawn: no page of yours could be read here.</span>}
          {(a.lessons || []).length > 0 && <span className="mt-1 block text-muted-foreground">These lessons are offered where others are named more, and used there only when they fit.</span>}
        </Line>
      )}
    </>
  );
}

/** Where others are named more: who, through which pages, how far the company's own pages got, and what it needs. */
function Gap({ r, saved, actions }) {
  const a = saved?.analysis || {};
  const how = Object.fromEntries((saved?.how || []).map((h) => [h.name, h]));
  const why = Object.fromEntries((a.rivals || []).map((x) => [x.name, x.why]));
  const lines = funnelLines(r);
  return (
    <>
      <Line label="Named more than you">
        <ul className="space-y-2">
          {r.above.map((x) => (
            <li key={x.key}>
              <span className="font-medium">{x.name}</span> <span className="text-muted-foreground">· named in {x.runs} of {r.runs} answers{x.first ? `, first in ${x.first}` : ""}</span>
              {saved && how[x.name] && <span className="block text-muted-foreground">{HOW[how[x.name].how]}</span>}
              {(how[x.name]?.pages?.length ? how[x.name].pages : x.pages).length > 0 && <span className="block">{pageList(how[x.name]?.pages?.length ? how[x.name].pages : x.pages, x.runs, 3)}</span>}
              {(x.quotes || []).slice(0, 2).map((q) => <span key={q} className="block text-muted-foreground">ChatGPT: “{q}”</span>)}
              {why[x.name] && <span className="mt-0.5 block">{why[x.name]} <span className="rounded bg-muted px-1 text-[10px] uppercase tracking-wider text-muted-foreground">AI estimate</span></span>}
            </li>
          ))}
        </ul>
        <Unread pages={saved?.pages} />
      </Line>
      {(r.ownVoice?.reservations || []).length > 0 && (
        <Line label="What ChatGPT says about you">
          <span className="block text-muted-foreground">Where it does name you, in this Run. A reservation that matches what is asked here explains the gap better than any page.</span>
          <ul className="mt-0.5 space-y-0.5">{r.ownVoice.reservations.map((q) => <li key={q}>“{q}”</li>)}</ul>
        </Line>
      )}
      <Line label="How far your pages got">
        {r.missed === 0 ? "You are named in every answer; others are named in as many or more." : (
          <>
            <span className="block text-muted-foreground">In the {r.missed} of {r.runs} answers that do not name you:</span>
            <ul className="list-disc space-y-0.5 pl-4">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
            {r.ownUnused.length > 1 && <span className="mt-1 block text-muted-foreground">Retrieved, not a source: {r.ownUnused.slice(0, 4).map((p, i) => <React.Fragment key={p.url}>{i > 0 && " · "}{link(p)} ({p.runs})</React.Fragment>)}</span>}
          </>
        )}
      </Line>
      <Line label="What ChatGPT searched">{r.searchRecord ? <SearchTable rec={r.searchRecord} /> : <Searches rows={r.searchesMissed.length ? r.searchesMissed : r.searchesNamed} />}</Line>
      {saved && (
        <>
          {r.ruling && <Line label="Kind of action">{RULINGS[r.ruling]}</Line>}
          <Line label="What you need to have" by="ai">
            {(a.need || []).length ? <ul className="list-disc space-y-0.5 pl-4">{a.need.map((l) => <li key={l}>{l}</li>)}</ul> : <span className="text-muted-foreground">Nothing could be said from the pages that were read.</span>}
          </Line>
          <Line label="From what already works" by="ai">
            {(a.fromWins || []).length ? (
              <ul className="list-disc space-y-1 pl-4">{a.fromWins.map((w) => <li key={w.lesson}>{w.how} <span className="text-muted-foreground">Lesson{w.source ? ` from ${w.source}` : ""}: {w.lesson}{w.search ? ` It answers the search “${w.search}”.` : ""}</span></li>)}</ul>
            ) : <span className="text-muted-foreground">No lesson from where you are named most fits this one. That is normal: a lesson is used only when it helps.</span>}
          </Line>
          <Line label="Actions">
            {actions.length ? (
              <ul className="space-y-1">
                {actions.map((x) => <li key={x.id}><Chip tone={kindOf(x.type) === "article" ? "border-sky-300 bg-sky-50 text-sky-800" : "border-foreground/30 bg-background text-foreground"}>{ACTION_TYPES[x.type]?.label || x.type}</Chip> {x.title}{x.status === "done" ? <span className="text-emerald-800"> · done {day(x.done_at)}</span> : x.status === "dismissed" ? <span className="text-muted-foreground"> · dismissed</span> : ""}</li>)}
              </ul>
            ) : <span className="text-muted-foreground">{a.ruledOut ? "The AI proposed an article, which the app's ruling excludes here, so nothing was kept. Read again to get another proposal." : "No action came out of this reading."}</span>}
            {actions.length > 0 && <span className="mt-1 block text-muted-foreground">The full text of each is in step 6, Actions.</span>}
          </Line>
        </>
      )}
    </>
  );
}

const aiChip = <span className="rounded bg-muted px-1 text-[10px] uppercase tracking-wider text-muted-foreground">AI estimate</span>;
const appChip = <span className="rounded border border-border px-1 text-[10px] uppercase tracking-wider text-muted-foreground">Counted by the app</span>;

/** The colour of each rung on the bar: grey where nothing can be done, red to amber below "named", blue to green above. */
const RUNG_TONE = {
  none: "bg-muted-foreground/25",
  memory: "bg-muted-foreground/45",
  not_retrieved: "bg-red-500",
  retrieved: "bg-orange-400",
  cited: "bg-amber-400",
  qualified: "bg-yellow-300",
  listed: "bg-sky-400",
  recommended: "bg-emerald-400",
  top: "bg-emerald-700",
  unlabeled: "bg-slate-300",
};
const VERDICT_TONE = { yes: "border-amber-300 bg-amber-50 text-amber-900", no: "border-border bg-background text-muted-foreground", unclear: "border-border bg-muted text-muted-foreground", info: "border-border bg-background text-foreground" };

/** The rung counts of a persona as one bar, every rung that holds answers, the active ones marked. */
export function LadderBar({ ladder, n, compact = false }) {
  const counts = ladder?.counts || {};
  const shown = RUNG_KEYS.filter((k) => counts[k]);
  if (!shown.length) return null;
  const active = new Set(ladder?.active || []);
  return (
    <div className="space-y-1">
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={shown.map((k) => `${RUNGS[k].label} ${counts[k]}`).join(", ")}>
        {shown.map((k) => <span key={k} className={`${RUNG_TONE[k]} ${active.has(k) ? "" : "opacity-60"}`} style={{ width: `${(counts[k] / Math.max(1, n)) * 100}%` }} title={`${RUNGS[k].label}: ${counts[k]} of ${n}`} />)}
      </div>
      {!compact && (
        <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
          {shown.map((k) => (
            <li key={k} className={active.has(k) ? "font-medium text-foreground" : ""}>
              <span className={`mr-1 inline-block h-2 w-2 rounded-full ${RUNG_TONE[k]}`} aria-hidden="true" />{RUNGS[k].label} {counts[k]}{active.has(k) ? " · active" : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The summary table of a persona (CEO, 2026-12-15): the counts, the pages retrieved (folded) and cited (shown), the rival. */
function SummaryTable({ s }) {
  const [allRetrieved, setAllRetrieved] = useState(false);
  if (!s) return null;
  const pages = (list, max) => (
    <ul className="mt-0.5 space-y-0.5">{list.slice(0, max).map((p) => <li key={p.url}>{link(p)} <span className="text-muted-foreground">· {p.runs} of {s.n}</span></li>)}</ul>
  );
  return (
    <div className="space-y-2 rounded-md border border-border px-3 py-2 text-xs">
      <div className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[repeat(4,minmax(0,1fr))]">
        <div>
          <p className="text-muted-foreground">Mentioned</p>
          <p className="text-lg font-medium tabular-nums leading-tight text-foreground">{s.mentioned.x} of {s.mentioned.n} <span className="text-xs font-normal text-muted-foreground">{s.mentioned.pct}%</span></p>
          {s.labels ? <p className="text-muted-foreground">Recommended {s.labels.recommended} · Listed {s.labels.listed} · Qualified {s.labels.qualified}</p> : <p className="text-muted-foreground">Labels shown once diagnosed.</p>}
        </div>
        <div>
          <p className="text-muted-foreground">First named</p>
          <p className="text-lg font-medium tabular-nums leading-tight text-foreground">{s.first} <span className="text-xs font-normal text-muted-foreground">of {s.n}</span></p>
        </div>
        <div>
          <p className="text-muted-foreground">Retrieved</p>
          <p className="text-lg font-medium tabular-nums leading-tight text-foreground">{s.retrieved.answers} <span className="text-xs font-normal text-muted-foreground">of {s.n} · {s.retrieved.pages.length} {s.retrieved.pages.length === 1 ? "page" : "pages"}</span></p>
          {s.retrieved.pages.length > 0 && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => setAllRetrieved((v) => !v)}>{allRetrieved ? "Hide the pages" : "Show the pages"}</button>}
        </div>
        <div>
          <p className="text-muted-foreground">Cited</p>
          <p className="text-lg font-medium tabular-nums leading-tight text-foreground">{s.cited.answers} <span className="text-xs font-normal text-muted-foreground">of {s.n} · {s.cited.pages.length} {s.cited.pages.length === 1 ? "page" : "pages"}</span></p>
        </div>
      </div>
      {allRetrieved && <div><p className="text-muted-foreground">Pages retrieved (in how many answers)</p>{pages(s.retrieved.pages, 12)}</div>}
      {s.cited.pages.length > 0 && <div><p className="text-muted-foreground">Pages cited (in how many answers)</p>{pages(s.cited.pages, 6)}</div>}
      <p className="text-muted-foreground">Top rival: {s.rival ? <span className="text-foreground">{s.rival.name}, named in {s.rival.answers} of {s.n}</span> : "none"}</p>
      <LadderBar ladder={s.ladder} n={s.n} />
    </div>
  );
}

/** One reason of a rung: its verdict, who decided it, why, and what was found. */
function Reason({ x }) {
  return (
    <li className="py-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`rounded border px-1.5 py-0.5 text-[11px] ${VERDICT_TONE[x.verdict] || VERDICT_TONE.unclear}`}>{VERDICT_LABELS[x.verdict] || x.verdict}</span>
        <span className="font-medium text-foreground">{x.key} · {x.label}</span>
        {x.by === "ai" ? aiChip : appChip}
      </div>
      {x.why && <p className="mt-0.5 text-foreground">{x.why}</p>}
      {x.page && <p className="text-muted-foreground">Page: {link({ url: x.page })}</p>}
      {x.quote && <p className="text-muted-foreground">“{x.quote}”</p>}
      {(x.items || []).length > 0 && <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-muted-foreground">{x.items.map((i) => <li key={i.text}>{i.text}{i.quote ? ` (“${i.quote}”)` : ""}</li>)}</ul>}
      {(x.targets || []).filter((t) => t.search).length > 0 && x.key !== "C" && <ul className="mt-0.5 space-y-0.5 font-mono text-[11px] text-muted-foreground">{x.targets.filter((t) => t.search).slice(0, 4).map((t) => <li key={t.search}>{t.search}</li>)}</ul>}
      {(x.targets || []).filter((t) => t.rank).map((t) => <p key={t.search} className="text-muted-foreground">Rank check for “{t.search}”: Google {t.rank.google ? `#${t.rank.google.position}` : "not in the first 20"} · Bing {t.rank.bing ? `#${t.rank.bing.position}` : "not in the first 20"}</p>)}
    </li>
  );
}

/** One active rung of a persona: its searches, its reasons, and the recommendations made from them. */
function RungBlock({ k, x, runs, recs, onOpen }) {
  const searches = x.facts?.searches || [];
  return (
    <div className="rounded-md border border-border px-3 py-2 text-xs">
      <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground"><span className={`inline-block h-2.5 w-2.5 rounded-full ${RUNG_TONE[k]}`} aria-hidden="true" />{RUNGS[k].label} <span className="text-xs font-normal text-muted-foreground">· {x.answers} of {runs} answers · {RUNGS[k].rule}</span></p>
      {k === "listed" && x.facts?.position != null && <p className="mt-1 text-muted-foreground">Your average place in the list: <span className="text-foreground">{x.facts.position}</span>{x.facts.priority && x.facts.priority !== "strongest" ? ` · this persona's priority: ${x.facts.priority}` : ""}</p>}
      {searches.length > 0 && <p className="mt-1 text-muted-foreground">Searches in 3 or more of these answers: <span className="font-mono text-[11px] text-foreground">{searches.map((t) => t.query).join(" · ")}</span></p>}
      <ul className="mt-1 divide-y divide-border/60">{(x.reasons || []).map((y, i) => <Reason key={`${y.key}-${y.page || ""}-${i}`} x={y} />)}</ul>
      {(x.lessons || []).length > 0 && <Line label="Why you win" by="ai"><ul className="list-disc space-y-0.5 pl-4">{x.lessons.map((l) => <li key={l.lesson}>{l.lesson}</li>)}</ul></Line>}
      <div className="mt-1.5 border-t border-border pt-1.5">
        <p className="text-muted-foreground">Recommendations from this rung</p>
        {recs.length ? (
          <ul className="mt-0.5 space-y-0.5">
            {recs.map((a) => (
              <li key={a.id}>
                {onOpen ? <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => onOpen(a)}>{a.title}</button> : <span className="text-foreground">{a.title}</span>}
                <span className="text-muted-foreground"> · {ACTION_KINDS[a.type]?.label || a.type}{a.spec?.optional && !a.spec?.accepted ? " · Optional" : ""} · {a.status === "open" ? (a.wip_at ? "WIP" : "To do") : a.status}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-muted-foreground">{(x.reasons || []).some((y) => y.verdict === "yes") ? "None yet: work out the actions in step 6." : "None: no reason holds here."}</p>}
      </div>
    </div>
  );
}

/** A persona read rung by rung: the summary, the ladder, and each active rung with its reasons and recommendations. */
function Diagnosis({ r, saved, actions }) {
  const a = saved?.analysis?.kind === "diagnosis" ? saved.analysis : null;
  const s = summaryOf(r, saved);
  const counts = r.ladder?.counts || {};
  const notes = ["none", "memory", "unlabeled"].filter((k) => counts[k] >= Math.ceil(r.runs / 3));
  return (
    <div className="space-y-2 py-2">
      <SummaryTable s={s} />
      {notes.map((k) => <p key={k} className="text-xs text-muted-foreground"><span className="font-medium text-foreground">{RUNGS[k].label} ({counts[k]}):</span> {RUNG_NOTE[k]}</p>)}
      {!a ? (
        <p className="text-xs text-muted-foreground">{(r.ladder?.active || []).length ? `Not diagnosed yet. Active: ${r.ladder.active.map((k) => RUNGS[k].label).join(", ")}. Read the pages (or work out the actions in step 6) to check the reasons of each.` : "No rung holds a third of the answers: nothing to diagnose."}</p>
      ) : (
        <>
          {RUNG_KEYS.filter((k) => a.rungs?.[k]?.active).map((k) => <RungBlock key={k} k={k} x={a.rungs[k]} runs={r.runs} recs={actionsOfRung(actions, saved.id, k)} />)}
          {!(a.active || []).length && <p className="text-xs text-muted-foreground">No rung holds a third of the answers: nothing to diagnose.</p>}
          {(a.incomplete || a.over_budget) && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">Something was skipped while this persona was diagnosed ({a.skipped?.cap ? "monthly cap reached" : "the pass reached its budget"}): it is marked unclear, and the next pass diagnoses this persona again.</p>}
          {a.cost > 0 && <p className="text-xs text-muted-foreground">This diagnosis cost ${Number(a.cost).toFixed(2)}.</p>}
        </>
      )}
    </div>
  );
}

/** Everything about one result: the prompts, who is named, the reading and the actions. */
function Detail({ r, saved, actions, working, onRead, framed = true }) {
  const kind = kindOfResult(r);
  const reading = readingKind(r);
  // The company is named most, but in fewer answers than count as named: not a win to learn from.
  const weakWin = kind === "first" && Boolean(r.own) && r.own.x < NAMED_MIN(r.runs);
  // A persona is read rung by rung (its diagnosis); a prompt of an earlier format by its kind of result.
  const byLadder = Boolean(r.persona && r.own);
  // Brands set aside are shown where they are named, without a rank: they do not decide the result.
  const top = r.ranking.filter((x) => !x.ignored).slice(0, 3);
  const aside = r.ranking.filter((x) => x.ignored);
  return (
        <div className={framed ? "border-t border-border px-3 pb-2.5" : ""}>
          <div className="divide-y divide-border/60">
            {r.persona ? (
              <Line label="The prompts">
                <span className="block text-muted-foreground">Three wordings of one question, typed by the same kind of person. Read together.</span>
                <ul className="mt-1 space-y-1">
                  {r.prompts.map((p) => {
                    const count = (r.byStyle || []).find((b) => b.style === p.style && b.x != null);
                    return <li key={p.id}><span className="font-medium">{p.style ? STYLE_BY_KEY[p.style].label : "Your own"}</span>{count && <span className="text-muted-foreground"> · you were named in {count.x} of {count.n}</span>}<span className="block whitespace-pre-wrap">{p.text}</span></li>;
                  })}
                </ul>
                {styleLine(r) && <span className="mt-1 block text-muted-foreground">{styleLine(r)}</span>}
              </Line>
            ) : (
              <Line label="The prompt"><span className="whitespace-pre-wrap">{r.text}</span>{r.angle && <span className="block text-muted-foreground">Angle{r.angleNo ? ` ${r.angleNo}` : ""}: {r.angle}</span>}</Line>
            )}
            {r.verdict === "none" ? (
              <Line label="Result">{r.onlyAside ? `ChatGPT named companies in ${r.namesAny} of ${r.runs} answers, but only ones you set aside (${r.ranking.filter((x) => x.ignored).map((x) => x.name).join(", ")}). None of them is a competitor here, so there is nothing to do.` : `ChatGPT named a company in ${r.namesAny} of ${r.runs} answers. It does not answer ${r.persona ? "these prompts" : "this prompt"} by recommending companies, so there is nothing to do here.`}</Line>
            ) : (
              <>
                <Line label="Named most">
                  {top.map((x, i) => <span key={x.key} className={x.own ? "font-medium" : ""}>{i > 0 && " · "}{x.rank}. {x.own ? "You" : x.name} ({x.runs} of {r.runs})</span>)}
                  {r.own && !top.some((x) => x.own) && <span className="text-muted-foreground"> · You: {r.own.rank ? `number ${r.own.rank}, ` : ""}{r.own.x} of {r.runs}</span>}
                  {aside.length > 0 && <span className="block text-muted-foreground">Also named, set aside by you: {aside.map((x) => `${x.name} (${x.runs})`).join(", ")}</span>}
                  <span className="block text-muted-foreground">ChatGPT searched the web in {r.searched} of {r.runs} answers.</span>
                </Line>
                {r.pair && <Line label={r.pair.form === "bare" ? "Same question, bare" : "Same question, with context"}>You were named in {r.pair.x} of {r.pair.n} answers ({r.pair.label}). <span className="text-muted-foreground">The two prompts ask the same thing; only the context differs.</span></Line>}
                {!r.persona && kind === "close" && <Line label="Result">A close call: the brand named most leads you by {r.lead} of {r.runs} answers, which is no more than chance produces at this number of answers. Nothing is read and no action is proposed. A later Run shows whether it is a real gap.</Line>}
                {byLadder ? (reading === "diagnosis" ? <Diagnosis r={r} saved={saved} actions={actions} /> : <Line label="Result">You said this persona asks for something you do not offer: it is not diagnosed.</Line>) : weakWin ? <Line label="Result">Named in too few answers to read as a win: {r.own.x} of {r.runs}, fewer than {NAMED_MIN(r.runs)}. Nothing is read here yet.</Line> : kind === "first" ? <Works r={r} saved={saved} /> : <Gap r={r} saved={reading === "gap" ? saved : null} actions={reading === "gap" ? actions : []} />}
              </>
            )}
          </div>
          {reading && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onRead(r.promptId)}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />{reading === "diagnosis" ? (saved ? "Diagnose again" : "Diagnose") : saved ? "Read again" : "Read the pages"}</Button>
              {!saved && <span className="text-muted-foreground">{reading === "diagnosis" ? "Checks the reasons of each active rung: your pages and the pages cited, robots.txt, your Google and Bing data, a rank check where it applies, and one AI reading per rung. No action is written here: that is step 6." : "Reads the pages ChatGPT cited and writes the AI estimate."}</span>}
            </div>
          )}
        </div>
  );
}

function PromptCard({ r, saved, actions, working, onRead, startOpen = false }) {
  const [open, setOpen] = useState(startOpen);
  const kind = kindOfResult(r);
  return (
    <div className="rounded-md border border-border">
      <button type="button" className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
        <span className="shrink-0 text-xs font-medium text-foreground">{r.label}</span>
        {r.persona && <span className="shrink-0 text-xs text-muted-foreground">{PERSONA_SETS[r.set]?.label}</span>}
        <span className="min-w-0 flex-1 basis-60 truncate text-xs text-muted-foreground">{r.persona ? styleLine(r) || r.prompts[0]?.text : r.text}</span>
        <Chip tone={TONE[kind]}>{RESULTS[kind]}</Chip>
        {r.own && r.recommends && <Chip>You: {r.own.x} of {r.runs}</Chip>}
      </button>
      {open && <Detail r={r} saved={saved} actions={actions} working={working} onRead={onRead} />}
    </div>
  );
}

/** One persona as a closed card: the company's count, the top rival, the ladder, and the rungs to diagnose. */
function PersonaCard({ r, open, onToggle }) {
  const kind = kindOfResult(r);
  const lead = r.ranking.find((x) => !x.ignored && !x.own);
  const active = r.ladder?.active || [];
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className={`flex h-full flex-col gap-1 rounded-md border px-2.5 py-2 text-left ${open ? "border-foreground" : "border-border hover:border-foreground/40"}`}>
      {r.own && r.gate?.verdict === "not_ours" ? <span className={`w-fit rounded border px-1.5 py-0.5 text-[11px] ${TONE.none}`}>Not ours</span> : !r.own ? <span className={`w-fit rounded border px-1.5 py-0.5 text-[11px] ${TONE[kind]}`}>{RESULTS[kind]}</span> : null}
      <span className="text-xs font-medium text-foreground">{r.label}</span>
      <span className="text-[11px] text-muted-foreground">{PERSONA_SETS[r.set]?.label}</span>
      {r.own ? <span className="text-2xl font-medium tabular-nums leading-none text-foreground">{r.own.x} <span className="text-xs font-normal text-muted-foreground">of {r.runs} name you</span></span> : <span className="text-xs text-muted-foreground">{r.runs} answers</span>}
      <span className="truncate text-xs text-muted-foreground">{lead ? `Top rival: ${lead.name} ${lead.runs}` : "No other company named"}</span>
      {r.own && r.ladder && <LadderBar ladder={r.ladder} n={r.runs} compact />}
      {r.own && <span className="text-[11px] text-muted-foreground">{active.length ? `Active: ${active.map((k) => RUNGS[k].short).join(", ")}` : "No active rung"}</span>}
      <span className="mt-auto flex items-center gap-1 pt-1 text-[11px] text-muted-foreground">{open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}{open ? "Close" : "Open"}</span>
    </button>
  );
}

/**
 * "Should the company have been named here?", for a persona where it is named in fewer than a third of the
 * answers. Until the user says no (with a reason), it counts as "should have been named"; nothing is stored.
 */
function OursQuestion({ r, saved, working, onGate }) {
  const [choosing, setChoosing] = useState(false);
  const [reason, setReason] = useState("");
  const who = r.own.name;
  const question = `Should ${who} have been named here?`;
  if (r.gate?.verdict === "not_ours") {
    return (
      <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
        <p className="font-medium text-foreground">{question}</p>
        <p className="mt-0.5 text-foreground">No, this is not something {who} offers. <span className="text-muted-foreground">Your reason: “{r.gate.reason}”</span></p>
        <button type="button" className="mt-1 text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working || !onGate} onClick={() => onGate(r.persona, "")}>Undo</button>
      </div>
    );
  }
  const name = `ours-${r.persona}`;
  // The engine's suggestion, from the saved reading: shown only when it estimates "not ours". Nothing is stored until the user saves.
  // From the diagnosis: on "cited, not named", the brands named offer something your pages do not (reason A, AI estimate).
  const offer = saved?.analysis?.kind === "diagnosis" ? (saved.analysis.rungs?.cited?.reasons || []).find((x) => x.key === "A" && x.verdict === "yes") : null;
  const suggest = offer ? { why: [offer.why, ...(offer.items || []).map((i) => i.text)].filter(Boolean).join(" ") } : null;
  const save = (e) => { e.preventDefault(); if (reason.trim()) onGate(r.persona, "not_ours", reason.trim()); };
  return (
    <div className="rounded-md border border-border px-3 py-2 text-xs">
      <p className="font-medium text-foreground">{question}</p>
      <p className="text-muted-foreground">{who} is named in {r.own.x} of {r.runs} answers, fewer than {NAMED_MIN(r.runs)}. Until you say otherwise, this persona counts as one where {who} should have been named.</p>
      {suggest && (
        <div className="mt-1.5 rounded border border-border bg-muted/40 px-2 py-1.5">
          <p className="text-foreground">The engine&apos;s suggestion (AI estimate): this may not be something {who} offers. {suggest.why}</p>
          <button type="button" className="mt-0.5 text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working || !onGate} onClick={() => { setChoosing(true); setReason(String(suggest.why || "").slice(0, 200)); }}>Use this as my reason</button>
        </div>
      )}
      <div className="mt-1.5 space-y-1">
        <label className="flex items-center gap-2 text-foreground"><input type="radio" name={name} checked={!choosing} disabled={working || !onGate} onChange={() => { setChoosing(false); setReason(""); }} />Yes, it should have been</label>
        <label className="flex items-center gap-2 text-foreground"><input type="radio" name={name} checked={choosing} disabled={working || !onGate} onChange={() => setChoosing(true)} />No, this is not something we offer</label>
      </div>
      {choosing && (
        <form className="mt-1.5 flex flex-wrap items-center gap-2" onSubmit={save}>
          <input className="h-8 min-w-0 flex-1 basis-64 rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring" value={reason} maxLength={200} required placeholder={`What this persona asks for that ${who} does not offer`} aria-label="Why this is not something you offer" onChange={(e) => setReason(e.target.value)} />
          <Button type="submit" size="sm" variant="outline" disabled={working || !reason.trim()}>Save</Button>
          <span className="w-full text-muted-foreground">Required, up to 200 characters. It holds for every Run of this Scenario.</span>
        </form>
      )}
    </div>
  );
}

/** The three writing styles of a persona side by side, each measured the same four ways. */
function StyleTable({ r }) {
  const rows = (r.byStyle || []);
  if (!rows.length) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] text-left text-xs">
        <thead className="text-muted-foreground">
          <tr className="border-b border-border">
            <th className="py-1.5 pr-2 font-normal">Writing style</th>
            <th className="py-1.5 pr-2 font-normal">You named</th>
            <th className="py-1.5 pr-2 font-normal">Named most</th>
            <th className="py-1.5 pr-2 font-normal">Your page retrieved</th>
            <th className="py-1.5 pr-2 font-normal">Your page cited</th>
          </tr>
        </thead>
        <tbody className="tabular-nums text-foreground">
          {rows.map((b) => (
            <tr key={b.style} className="border-b border-border/60">
              <td className="py-1.5 pr-2 font-medium">{STYLE_BY_KEY[b.style]?.label || b.style}</td>
              <td className="py-1.5 pr-2">{b.x == null ? "–" : `${b.x} of ${b.n}`}</td>
              <td className="py-1.5 pr-2">{b.top ? `${b.top.own ? "You" : b.top.name} · ${b.top.runs} of ${b.n}` : "No company"}</td>
              <td className="py-1.5 pr-2">{b.x == null ? "–" : `${b.found} of ${b.n}`}</td>
              <td className="py-1.5 pr-2">{b.x == null ? "–" : `${b.cited} of ${b.n}`}</td>
            </tr>
          ))}
          <tr className="font-medium">
            <td className="py-1.5 pr-2">All prompts</td>
            <td className="py-1.5 pr-2">{r.own ? `${r.own.x} of ${r.runs}` : "–"}</td>
            <td className="py-1.5 pr-2">{(() => { const l = r.ranking.find((x) => !x.ignored); return l ? `${l.own ? "You" : l.name} · ${l.runs} of ${r.runs}` : "No company"; })()}</td>
            <td className="py-1.5 pr-2">{r.reach?.hasOwn ? `${r.reach.found.x} of ${r.runs}` : "–"}</td>
            <td className="py-1.5 pr-2">{r.reach?.hasOwn ? `${r.reach.cited.x} of ${r.runs}` : "–"}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/**
 * Results, persona by persona (prompt by prompt for Scenarios written before personas): where ChatGPT names no
 * companies (nothing to do), where the company is named most (what works), and where others are named more (why,
 * and what the company needs to have).
 */
export default function ResultsBlock({ run, results, actions, working, busy, progress, onAnalyze, onRead, onGate, startOpen = false }) {
  const [picked, setPicked] = useState(null);
  if (!run) return null;
  const list = run.prompts || [];
  const perPersona = byPersona(list);
  const unit = perPersona ? "persona" : "prompt";
  const per = list[0]?.byStyle?.[0]?.n;
  // A reading counts only while the prompt still has the kind of result it was made for.
  const rowOf = (id) => results.find((x) => x.prompt_id === id && x.scenario_run_id === run.id) || null;
  const savedOf = (id) => { const row = rowOf(id); const r = list.find((x) => x.promptId === id); return readingCurrent(row, r) ? row : null; };
  const actionsOf = (saved) => (saved ? actions.filter((a) => (a.evidence || []).some((e) => e.result_id === saved.id)) : []);
  // To read: results never read, and results that changed since they were read (a brand set aside, a new name for you).
  const unread = list.filter((r) => !savedOf(r.promptId) && (readingKind(r) || rowOf(r.promptId))).length;
  const changed = list.filter((r) => rowOf(r.promptId) && !savedOf(r.promptId)).length;
  // Closed by default; `startOpen` (used when rendering for a check) shows the first one.
  const shown = picked === "" ? null : list.find((r) => r.promptId === picked) || (startOpen && perPersona ? list[0] : null);
  // How many personas have each rung active.
  const activeCount = Object.fromEntries(RUNG_KEYS.map((k) => [k, list.filter((r) => (r.ladder?.active || []).includes(k)).length]));
  const groups = [
    ["gap", "behind", "Others are named more", "a clear gap: who is named, through which pages, and what you need to have"],
    ["close", "close", "Close calls", "others lead by no more than chance produces: nothing to do yet"],
    ["first", "first", "You are named most", "what works, so it can be repeated"],
    ["none", "none", "No companies recommended", "ChatGPT does not answer these by naming companies: nothing to do"],
  ];
  return (
    <SummaryCard
      title={`Results by ${unit}`}
      hint={perPersona ? `${list.length} ${list.length === 1 ? "persona" : "personas"}, each asked ${list[0]?.runs ?? 0} times: three wordings of one question${per ? `, ${per} times each` : ""}. The latest Run.` : `${list.length} prompts, each asked ${list[0]?.runs ?? 0} times. The latest Run.`}
      right={(
        <Button type="button" size="sm" variant={unread ? "default" : "outline"} disabled={working} onClick={onAnalyze}>
          {busy === "analyze" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}{unread ? "Read the pages" : "Read all again"}
        </Button>
      )}
    >
      {changed > 0 && !progress && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">{changed === 1 ? `One ${unit} has` : `${changed} ${unit}s have`} a reading that is out of date: the brand list changed, or the way pages are read did. Read the pages to bring the readings and the actions in step 6 up to date.</p>}
      {progress && <p className="flex items-center gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900"><Loader2 className="h-3.5 w-3.5 animate-spin" />{progress}</p>}
      {perPersona ? (
        <>
          <p className="text-xs text-muted-foreground">{RUNG_KEYS.some((k) => activeCount[k]) ? `Personas with each rung active: ${RUNG_KEYS.filter((k) => activeCount[k]).map((k) => `${RUNGS[k].label} ${activeCount[k]}`).join(" · ")}` : groups.filter(([kind, key]) => kind !== "close" && run.rollup[key]).map(([, key, label]) => `${label}: ${run.rollup[key]}`).join(" · ")}. Open a persona to see its summary, its ladder and the reasons behind each active rung.</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {list.map((r) => <PersonaCard key={r.promptId} r={r} open={shown?.promptId === r.promptId} onToggle={() => setPicked(shown?.promptId === r.promptId ? "" : r.promptId)} />)}
          </div>
          {shown && (
            <div className="space-y-3 rounded-md border border-foreground px-3 py-3">
              <p className="text-sm font-medium text-foreground">{shown.label} <span className="text-xs font-normal text-muted-foreground">· {PERSONA_SETS[shown.set]?.label}{shown.own && shown.ladder ? ` · ${ladderLine(shown.ladder)}` : ` · ${RESULTS[kindOfResult(shown)]}`}</span></p>
              {asksIfOurs(shown) && <OursQuestion key={`${shown.persona}-${shown.gate?.verdict || ""}`} r={shown} saved={savedOf(shown.promptId)} working={working} onGate={onGate} />}
              {actionsFromResult(actions, savedOf(shown.promptId)?.id) > 0 && <p className="text-xs text-foreground">Actions from this persona: {actionsFromResult(actions, savedOf(shown.promptId)?.id)}, in step 6.</p>}
              <StyleTable r={shown} />
              <Detail r={shown} saved={savedOf(shown.promptId)} actions={actionsOf(savedOf(shown.promptId))} working={working} onRead={onRead} framed={false} />
            </div>
          )}
        </>
      ) : (
        <>
      <ul className="grid gap-2 sm:grid-cols-4">
        {groups.map(([kind, key, label]) => (
          <li key={kind} className="rounded-md border border-border px-3 py-2">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-0.5 text-2xl font-medium tabular-nums leading-none text-foreground">{run.rollup[key] ?? 0} <span className="text-xs font-normal text-muted-foreground">of {run.rollup.prompts}</span></p>
          </li>
        ))}
      </ul>
      {groups.map(([v, , label, hint]) => {
        const mine = list.filter((r) => kindOfResult(r) === v);
        if (!mine.length) return null;
        return (
          <div key={v} className="space-y-1.5">
            <p className="text-xs font-medium text-foreground">{label} <span className="font-normal text-muted-foreground">· {hint}</span></p>
            {mine.map((r) => <PromptCard key={r.promptId} r={r} saved={savedOf(r.promptId)} actions={actionsOf(savedOf(r.promptId))} working={working} onRead={onRead} startOpen={startOpen} />)}
          </div>
        );
      })}
        </>
      )}
      <Fold title="How to read this" figure="what the kinds of result mean, and what is counted or estimated">
        {perPersona && list.some((r) => r.ladder && r.own) && (
          <>
            <p className="text-foreground"><span className="font-medium">The ladder.</span> Each answer sits on one rung: no companies named; not named and no search; not retrieved (no page of yours in the search results); retrieved, not cited; cited, not named; named with a caveat (qualified); named as one option (listed); recommended, not #1; recommended and named first (#1). The mention labels decide the named rungs; an answer that names you with no label yet asks to label first. We cannot see whether ChatGPT opened or read a page.</p>
            <p className="text-foreground"><span className="font-medium">Active rungs.</span> A rung that holds a third of a persona&apos;s answers (5 of 15) is diagnosed: each of its reasons gets a verdict (yes, no or unclear) with its evidence. Most verdicts are the app&apos;s (counts, your pages, robots.txt, your Google and Bing data, a rank check); where texts must be compared, one AI reading per rung decides, marked AI estimate. A search counts when it ran in 3 or more of the rung&apos;s answers.</p>
            <p className="text-foreground"><span className="font-medium">Not ours:</span> you said the persona asks for something you do not offer, with your reason: it is not diagnosed. <span className="font-medium">No companies named:</span> ChatGPT does not answer these prompts by naming companies.</p>
          </>
        )}
        {perPersona && <p className="text-foreground"><span className="font-medium">By persona:</span> a handful of answers to one prompt is too few to read, so each persona is read on its three prompts together. They ask the same question in three writing styles; the count for each style shows whether the wording changed the result.</p>}
        {!(perPersona && list.some((r) => r.ladder && r.own)) && (
        <>
        <p className="text-foreground"><span className="font-medium">No companies recommended:</span> ChatGPT named a company in fewer than 3 of 10 answers. It is not thinking in terms of recommending, so there is nothing to do. On a Discovery Scenario this is common.</p>
        <p className="text-foreground"><span className="font-medium">You are named most:</span> no brand is named in more answers than you. The card shows which of your pages ChatGPT cited, and the estimate of what on them fits what was asked.</p>
        <p className="text-foreground"><span className="font-medium">Others are named more:</span> a clear gap. The card shows up to three brands named in more answers than you, how ChatGPT described them, the pages cited in the answers that name them, and how far your own pages got: not retrieved, retrieved but not a source, or cited without you being named. The app rules on the kind of action from the pages ChatGPT used; the AI writes it.</p>
        {!perPersona && <p className="text-foreground"><span className="font-medium">Close call:</span> others lead by fewer than 3 of 10 answers. At this number of answers that is no more than chance produces, so nothing is read and no action is proposed.</p>}
        </>
        )}
        <p className="text-muted-foreground">The counts are the app&apos;s. Lines marked “AI estimate” are the AI&apos;s reading of the pages ChatGPT cited: we can see what it searched and cited, not why it chose those pages. The next Run tests the estimate.</p>
      </Fold>
    </SummaryCard>
  );
}

/** An action of the earlier gap reading (one per prompt), shown under "Earlier" as it was. */
export function EarlierRow({ a, working, onChange, startOpen = false, hideStatus = false }) {
  const [open, setOpen] = useState(startOpen);
  const article = a.type === "article";
  return (
    <li className={`rounded-md border ${a.status === "done" ? "border-emerald-300" : "border-border"} text-xs`}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button type="button" className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
          <Chip>{ACTION_TYPES[a.type]?.label || a.type}</Chip>
          <span className={`min-w-0 font-medium ${a.status === "dismissed" ? "text-muted-foreground line-through" : "text-foreground"}`}>{a.title}</span>
        </button>
        <span className="text-muted-foreground">{actionCodes(a).join(", ")}</span>
        {!hideStatus && a.status === "open" && !article && <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onChange(a.id, { status: "done", done_at: new Date().toISOString() })}><Check className="mr-1.5 h-3.5 w-3.5" />Done</Button>}
        {!hideStatus && a.status === "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "dismissed" })}>Dismiss</button>}
        {!hideStatus && a.status === "done" && <span className="text-emerald-800">Done {day(a.done_at)}</span>}
        {!hideStatus && a.status === "dismissed" && <span className="text-muted-foreground">Dismissed</span>}
        {!hideStatus && a.status !== "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "open", done_at: null })}>Reopen</button>}
      </div>
      {open && (
        <div className="divide-y divide-border/60 border-t border-border px-3 pb-2">
          <Line label={article ? "What to write" : "What to do"}>{a.what}{a.page && <span className="block">Page: {link({ url: a.page })}</span>}</Line>
          <Line label="Why" by="ai">{a.why || "–"}</Line>
          {(a.cover || []).length > 0 && <Line label="What to cover" by="ai"><ul className="list-disc space-y-0.5 pl-4">{a.cover.map((l) => <li key={l}>{l}</li>)}</ul></Line>}
          {(a.searches || []).length > 0 && <Line label="Searches it answers"><ul className="space-y-0.5 font-mono text-[11px]">{a.searches.map((q) => <li key={q}>{q}</li>)}</ul></Line>}
          <Line label="From"><ul className="space-y-0.5">{(a.evidence || []).map((e, i) => <li key={`${e.result_id}-${i}`}>{e.code} · {e.prompt} <span className="text-muted-foreground">· you were named in {e.named} answers · {day(e.at)}</span></li>)}</ul></Line>
          <div className="flex flex-wrap items-center gap-2 py-1.5"><CopyDownload filename={actionFileName(a)} content={() => actionMarkdown(a)} /></div>
        </div>
      )}
    </li>
  );
}

const DROP_NOTE = "The engine would now drop this: ";
/** What the points of each kind of action are. */
const POINTS_LABEL = { new_article: "What to cover", upgrade_article: "Changes", change_core_page: "Changes", add_core_page: "Sections", off_site: "What to ask for", decision: "Options" };

/** The searches an action is aimed at, word for word; more than three are folded. */
function AimedAt({ searches }) {
  const [all, setAll] = useState(false);
  if (!(searches || []).length) return null;
  const shown = all ? searches : searches.slice(0, 3);
  return (
    <Line label="Searches it is aimed at">
      <ul className="space-y-0.5 font-mono text-[11px]">{shown.map((q) => <li key={q}>{q}</li>)}</ul>
      {searches.length > 3 && <button type="button" className="mt-0.5 text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${searches.length}`}</button>}
    </Line>
  );
}

/** One action of the new kinds: what to do, the points, why, the page, the searches, where it comes from. */
export function ActionEntry({ a, situationCode, working, onChange, startOpen = false, hideStatus = false }) {
  const { companyId } = useParams();
  const [open, setOpen] = useState(startOpen);
  const [top, setTop] = useState(false);
  // What this entry's own button is doing and what came of it, said next to the button.
  const [said, setSaid] = useState(null); // { state: "working" | "ok" | "error", text }
  const [secs, setSecs] = useState(0);
  const mine = said?.state === "working";
  useEffect(() => {
    if (!mine) return undefined;
    setSecs(0);
    const t = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [mine]);
  const ask = async (patch, text) => {
    setSaid({ state: "working", text });
    const out = await onChange(a.id, patch);
    setSaid(out?.text ? { state: out.ok ? "ok" : "error", text: out.text } : null);
  };
  const saidLine = said && (
    <p role="status" className={`basis-full rounded-md px-2 py-1.5 ${said.state === "error" ? "bg-destructive/10 text-destructive" : said.state === "ok" ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
      {said.state === "working" ? `${said.text} ${secs} s so far. Keep this page open.` : said.state === "error" ? `It did not work: ${said.text}` : said.text}
    </p>
  );
  const spec = a.spec || {};
  const ai = spec.worded_by === "ai";
  const codes = actionCodes(a);
  const target = spec.target_url || a.page || "";
  const done = a.type === "decision" ? "Decided" : "Done";
  const wins = spec.wins || [];
  return (
    <li className={`rounded-md border ${a.status === "done" ? "border-emerald-300" : "border-border"} text-xs`}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button type="button" className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
          <span className={`min-w-0 font-medium ${a.status === "dismissed" ? "text-muted-foreground line-through" : "text-foreground"}`}>{a.title}</span>
          {ai && aiChip}
        </button>
        {spec.risk?.verdict === "high" && <Chip tone="border-amber-300 bg-amber-50 text-amber-900">Protected page</Chip>}
        {spec.optional && !spec.accepted && <Chip tone="border-violet-300 bg-violet-50 text-violet-900">Optional</Chip>}
        {["technical_fix", "agency_seo"].includes(a.type) && <Chip tone="border-sky-300 bg-sky-50 text-sky-900">For your SEO agency</Chip>}
        {codes.map((c) => <Chip key={c} tone={c === situationCode ? "border-foreground/30 bg-background text-foreground" : undefined}>{c}</Chip>)}
        {!hideStatus && a.status === "open" && a.type !== "monitor" && <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onChange(a.id, { status: "done", done_at: new Date().toISOString() })}><Check className="mr-1.5 h-3.5 w-3.5" />{done}</Button>}
        {!hideStatus && a.status === "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "dismissed" })}>Dismiss</button>}
        {!hideStatus && a.status === "done" && <span className="text-emerald-800">{done} {day(a.done_at)}</span>}
        {!hideStatus && a.status === "dismissed" && <span className="text-muted-foreground">Dismissed</span>}
        {!hideStatus && a.status !== "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "open", done_at: null })}>Reopen</button>}
      </div>
      {open && (
        <div className="divide-y divide-border/60 border-t border-border px-3 pb-2">
          <Line label="What to do" by={ai ? "ai" : ""}>{a.what}</Line>
          {(spec.points || []).length > 0 && <Line label={POINTS_LABEL[a.type] || "Points"} by={ai ? "ai" : ""}><ul className="list-disc space-y-0.5 pl-4">{spec.points.map((l) => <li key={l}>{l}</li>)}</ul></Line>}
          <Line label="Why" by={ai ? "ai" : ""}>{a.why || "–"}</Line>
          {target && <Line label="The page">{link({ url: target, title: spec.target_title })}</Line>}
          {spec.issue && <Line label="The issue">{spec.issue_text || ISSUES[spec.issue] || spec.issue}</Line>}
          {spec.rank && <Line label="Rank check">Google {spec.rank.google ? `#${spec.rank.google.position}` : "not in the first 20"} · Bing {spec.rank.bing ? `#${spec.rank.bing.position}` : "not in the first 20"} <span className="text-muted-foreground">(US, English)</span></Line>}
          {spec.risk && <Line label={spec.risk.verdict === "high" ? "Protected page" : "Safe to change?"}>{spec.risk.verdict === "low" ? "Yes: only additions, nothing rewritten or removed." : `No: ${spec.risk.winning ? "it is cited where you are recommended" : spec.risk.verdict === "unknown" ? "there is no Google data to show it is safe" : "it has Google traffic"}, so a new page is proposed instead${spec.instead_of ? ` of changing ${spec.instead_of}` : ""}.`} <span className="text-muted-foreground">Google, 90 days: {spec.risk.clicks ?? "–"} clicks, {spec.risk.impressions ?? "–"} impressions.</span></Line>}
          {spec.optional && !spec.accepted && <Line label="Optional">You decide: move it to To Do to take it on, or dismiss it.</Line>}
          {!target && spec.target_title && <Line label="Aimed at">{spec.target_title}</Line>}
          <AimedAt searches={spec.searches || a.searches || []} />
          {(spec.rule || []).length > 0 && <Line label="The rule that made it"><ul className="space-y-0.5">{spec.rule.map((t) => <li key={t}>{t}</li>)}</ul></Line>}
          {(spec.notes || []).filter((t) => t.startsWith(DROP_NOTE)).map((t) => <p key={t} className="my-1 rounded-md bg-amber-50 px-2 py-1 text-amber-900">{t} {aiChip}</p>)}
          {(spec.notes || []).filter((t) => !t.startsWith(DROP_NOTE)).length > 0 && <Line label="Found on the pages"><ul className="space-y-0.5">{spec.notes.filter((t) => !t.startsWith(DROP_NOTE)).map((t) => <li key={t}>{t}</li>)}</ul></Line>}
          {(spec.winning_pages || []).length > 0 && <Line label="Pages used instead"><ul className="space-y-0.5">{spec.winning_pages.map((p) => <li key={p.url}>{link({ url: p.url })} <span className="text-muted-foreground">· cited in {p.runs} answers</span></li>)}</ul></Line>}
          {wins.map((w) => (
            <Line key={w.situation_id} label={`What works in ${w.code}`}>
              <ul className="space-y-0.5">{(w.pages || []).map((p) => <li key={p.url || p.domain}>{p.url ? link(p) : p.domain} <span className="text-muted-foreground">· cited in {p.answers} of {w.answers} answers</span></li>)}</ul>
              {(w.searches || []).length > 0 && <ul className="mt-1 space-y-0.5">{w.searches.slice(0, 4).map((t) => <li key={t.query}><span className="font-mono text-[11px]">{t.query}</span> {Number(t.answers) > 0 && t.named != null && <span className="text-muted-foreground">· you named in {t.named} of the {t.answers} answers where it ran</span>}</li>)}</ul>}
              {(w.reasons || []).length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-4">{w.reasons.map((l) => <li key={l.lesson}>{l.lesson} {aiChip}</li>)}</ul>}
            </Line>
          ))}
          <Line label="From">
            <ul className="space-y-0.5">{(a.evidence || []).map((e, i) => <li key={`${e.result_id}-${e.prompt_id}-${i}`}>{evidenceLine(e)}</li>)}</ul>
          </Line>
          {(spec.quotes || []).length > 0 && <Quotes label="ChatGPT's words" quotes={spec.quotes} />}
          {ai && <p className="py-1.5 text-muted-foreground">{OTHERS_FACTS_NOTE}</p>}
          {a.type === "upgrade_article" && (
            <div className="flex flex-wrap items-center gap-2 py-1.5">
              {spec.modification?.id ? (
                <>
                  <span className="text-foreground">
                    {spec.modification.status === "sent" ? (spec.modification.published ? "Additions published to the site" : "Additions on GitHub, not live yet: publish them in AEO Generation") : `${spec.modification.additions || ""} ${spec.modification.additions === 1 ? "addition" : "additions"} in AEO Generation, in draft`}
                  </span>
                  {spec.modification.status === "sent" && spec.modification.pr_url && link({ url: spec.modification.pr_url, title: spec.modification.published ? "The change on GitHub" : "Open the pull request" })}
                  <Link className="underline underline-offset-2 hover:text-foreground" to={`/company/${companyId}/aeo-generation#modifications`}>Open AEO Generation</Link>
                  {saidLine}
                </>
              ) : a.status === "open" && !modifiable(a) ? (
                <>
                  <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => ask({ modify: true }, "Reading the live article and writing the additions. This takes one to three minutes.")}>
                    {mine ? "Writing the additions…" : "Make the additions in AEO Generation"}
                  </Button>
                  {saidLine}
                  <span className="basis-full text-muted-foreground">Reads the live article and writes what to add: sections, a table, questions and answers or a line, each with its place. Nothing of the article is rewritten or removed. Takes about a minute. You read the additions there, change or drop any, then publish them to the site from there.</span>
                </>
              ) : a.status === "open" ? (
                <span className="text-muted-foreground">{modifiable(a)}</span>
              ) : null}
            </div>
          )}
          {a.type === "new_article" && (
            <div className="flex flex-wrap items-center gap-2 py-1.5">
              {spec.brief?.id ? (
                <>
                  <span className="text-foreground">Brief in AEO Generation: {spec.brief.title} · {spec.brief.pillar}</span>
                  <Link className="underline underline-offset-2 hover:text-foreground" to={`/company/${companyId}/aeo-generation`}>Open AEO Generation</Link>
                  {saidLine}
                </>
              ) : a.status === "open" ? (
                <>
                  <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => ask({ brief: true, top }, "Writing the brief. This takes about a minute.")}>
                    {mine ? "Writing the brief…" : "Make the brief in AEO Generation"}
                  </Button>
                  {saidLine}
                  <label className="flex cursor-pointer items-center gap-1.5 text-foreground">
                    <input type="checkbox" checked={top} disabled={working} onChange={(e) => setTop(e.target.checked)} />
                    Top of the pipeline
                  </label>
                  <span className="basis-full text-muted-foreground">Ticked: when the article is written and approved, "Push to the top" is pre-selected for it in the schedule. Nothing is scheduled now.</span>
                  <span className="text-muted-foreground">Writes a draft brief from these searches, the buyers' prompts and the pages ChatGPT cited. Takes about a minute. You read it, complete it and write the article there.</span>
                </>
              ) : null}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 py-1.5">
            <CopyDownload filename={actionFileName(a)} content={() => actionMarkdown(a)} />
            <span className="text-muted-foreground">Everything in this recommendation, as Markdown.</span>
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * Step 6: the button that works out the actions of the open Scenario from its readings, then the company's actions
 * as a board (To Do, WIP, Done, Dismissed), filtered to this Scenario to start with.
 */
export function ActionsBlock({ actions, situations = [], situationId, situationCode = "", working, onChange, onWrite = null, writing = false, progress = "", missing = [], note = "", canWrite = true, onReadFirst = null }) {
  const here = actions.some((a) => a.key && (a.evidence || []).some((e) => e.situation_id === situationId));
  const mine = actions.some((a) => (a.evidence || []).some((e) => e.situation_id === situationId));
  return (
    <div className="space-y-4">
      {onWrite && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Button type="button" size="sm" variant={here ? "outline" : "default"} disabled={working || !canWrite} onClick={onWrite}>
              {writing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}{here ? "Work them out again" : "Work out the actions"}
            </Button>
            <span className="text-muted-foreground">{canWrite ? `Diagnoses every persona of ${situationCode || "this Scenario"} that needs it (the checks, the pages, one AI reading per active rung), then works out and words the recommendations. No new captures. A pass may cost up to $10; the cost is shown at the end. Done and Dismissed actions are kept as they are; WIP actions may be reworded but are never removed.` : "Actions are worked out for personas. This Scenario was read prompt by prompt, in an earlier format: its actions stay as they were."}</span>
          </div>
          {missing.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <span>{missing.length === 1 ? "This persona has" : "These personas have"} no current diagnosis: {missing.join(", ")}. Work them out again, or diagnose them in step 5.</span>
              {onReadFirst && <Button type="button" size="sm" variant="outline" disabled={working} onClick={onReadFirst}>Read the pages</Button>}
            </div>
          )}
          {progress && <p className="flex items-center gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900"><Loader2 className="h-3.5 w-3.5 animate-spin" />{progress}</p>}
        </div>
      )}
      {note && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">{note}</p>}
      <ActionsBoard actions={actions} situations={situations} scope={mine ? situationId : ""} situationCode={situationCode} working={working} onChange={onChange} />
      {actions.some(isNewAction) && <p className="text-xs text-muted-foreground">Each recommendation comes from a reason found on an active rung of a persona, picked by fixed rules; the lines marked AI estimate are the AI&apos;s wording. A page is only added to (never rewritten) and never touched when it is cited where you are recommended or has Google traffic. Optional ones wait under Optional until you take them on.</p>}
    </div>
  );
}
