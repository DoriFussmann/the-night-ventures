import React, { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Check, ChevronDown, ChevronRight, Loader2, RefreshCw } from "lucide-react";
import { Fold, SearchTable, SummaryCard } from "./Score";
import { Button } from "@/components/ui/button";
import { ACTION_TYPES, APPEARS, HOW, NAMED_MIN, OUTCOMES, OUTCOME_SHORT, RESULTS, ROUTES, RULINGS, SEARCH_KINDS, SEARCH_KIND_KEYS, SEARCH_NOTE, SHOULD_HAVE, asksIfOurs, companySearchLine, byPersona, funnelLines, kindOf, kindOfResult, outcomeLine, outcomeRollupLine, readingCurrent, readingKind, styleLine, whyWeWin } from "../../../../lib/fan-out/results.js";
import { PERSONA_SETS, STYLE_BY_KEY } from "../../../../lib/fan-out/core.js";
import { ACTION_KINDS, OTHERS_FACTS_NOTE, actionCodes, actionsFromResult, evidenceLine, groupActions } from "../../../../lib/fan-out/actions.js";

const TONE = {
  none: "border-border bg-muted text-muted-foreground",
  first: "border-emerald-300 bg-emerald-50 text-emerald-800",
  gap: "border-amber-300 bg-amber-50 text-amber-900",
  close: "border-border bg-background text-foreground",
};
/** The colour of each outcome: leads green, behind amber, should have been named red, the rest grey. */
const OUTCOME_TONE = {
  none: TONE.none,
  not_ours: TONE.none,
  leads: TONE.first,
  behind: TONE.gap,
  not_retrieved: "border-red-300 bg-red-50 text-red-800",
  retrieved: "border-red-300 bg-red-50 text-red-800",
  cited: "border-red-300 bg-red-50 text-red-800",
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
  return <span className="block text-amber-800">Could not be read: {bad.map((p) => `${p.domain} (${p.error})`).join("; ")}</span>;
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

/** Whether the company's page that was read states a point ChatGPT makes about a brand ahead of it (the AI's check). */
const ON_PAGE = {
  yes: ["Your page says this", "border-emerald-300 bg-emerald-50 text-emerald-800"],
  no: ["Your page does not say this", "border-amber-300 bg-amber-50 text-amber-900"],
  unclear: ["Not checked", "border-border bg-muted text-muted-foreground"],
};

/** The searches of a persona where the company is named less often than in the persona's other answers. Counts of the app. */
export function DropTable({ drops }) {
  if (!(drops || []).length) return <span className="text-muted-foreground">No search ran in at least 2 of these answers with you named in a smaller share of them than of the other answers.</span>;
  return (
    <div className="space-y-1">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] text-left text-xs">
          <thead className="text-muted-foreground">
            <tr className="border-b border-border">
              <th className="py-1.5 pr-2 font-normal">Search</th>
              <th className="py-1.5 pr-2 font-normal">Kind</th>
              <th className="py-1.5 pr-2 font-normal">You named where it ran</th>
              <th className="py-1.5 pr-2 font-normal">You named elsewhere</th>
            </tr>
          </thead>
          <tbody className="tabular-nums text-foreground">
            {drops.map((d) => (
              <tr key={d.id} className="border-b border-border/60 align-top">
                <td className="py-1.5 pr-2 font-mono text-[11px]" title={d.wordings?.length > 1 ? d.wordings.join("\n") : undefined}>{d.query}{d.wordings?.length > 1 && <span className="font-sans text-muted-foreground"> · {d.wordings.length} wordings</span>}</td>
                <td className="whitespace-nowrap py-1.5 pr-2">{SEARCH_KINDS[d.kind]?.label}</td>
                <td className="py-1.5 pr-2">{d.here.named} of {d.here.answers}</td>
                <td className="py-1.5 pr-2">{d.elsewhere.named} of {d.elsewhere.answers}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-muted-foreground">Searches that ran in at least 2 of this persona&apos;s answers, where you are named in a smaller share of those answers than of its other answers; the widest difference first. {SEARCH_NOTE}</p>
    </div>
  );
}

/**
 * A persona where the company is named and another brand in more answers: who is ahead, where the company drops,
 * and what ChatGPT says about each. No action and no list of what to have: that is a later step.
 */
function Behind({ r, saved }) {
  const a = saved?.analysis || null;
  const leaders = a?.leaders?.length ? a.leaders : r.above.slice(0, 2).map((x) => ({ name: x.name, runs: x.runs, first: x.first, pages: x.pages, quotes: x.quotes }));
  const names = leaders.map((l) => l.name).join(" or ");
  const strengths = (a?.aboutUs || []).filter((x) => x.kind === "strength");
  const doubts = (a?.aboutUs || []).filter((x) => x.kind === "reservation");
  return (
    <>
      <Line label="Who is ahead">
        <ul className="space-y-2">
          {leaders.map((l) => (
            <li key={l.name}>
              <span className="font-medium">{l.name}</span> <span className="text-muted-foreground">· named in {l.runs} of {r.runs} answers{l.first ? `, first in ${l.first}` : ""}</span>
              {a && l.how && <span className="block text-muted-foreground">{HOW[l.how]}</span>}
              {(l.pages || []).length > 0 && <span className="block">{pageList(l.pages, l.runs, 3)}</span>}
            </li>
          ))}
        </ul>
        <span className="mt-1 block text-muted-foreground">You: named in {r.own.x} of {r.runs} answers{r.own.first ? `, first in ${r.own.first}` : ""}.</span>
        <Unread pages={saved?.pages} />
      </Line>
      <Line label="Your pages ChatGPT cited">{r.ownCited.length ? pageList(r.ownCited, r.own.x) : "None of your pages was cited in the answers that name you."}</Line>
      {a ? (
        <>
          <Line label="Where you drop"><DropTable drops={a.drops} /></Line>
          <Line label={`What ChatGPT says about ${names} and not about you`} by="ai">
            {(a.missing || []).length ? (
              <ul className="space-y-1.5">
                {a.missing.map((m) => (
                  <li key={`${m.leader}-${m.point}`}>
                    {m.point} <Chip tone={(ON_PAGE[m.onOurPage] || ON_PAGE.unclear)[1]}>{(ON_PAGE[m.onOurPage] || ON_PAGE.unclear)[0]}</Chip>
                    <span className="block text-muted-foreground">ChatGPT on {m.leader}: “{m.quote}”</span>
                  </li>
                ))}
              </ul>
            ) : <span className="text-muted-foreground">Nothing ChatGPT says about {names} stands out against what it says about you.</span>}
            {!a.ownPageRead && (a.missing || []).length > 0 && <span className="mt-1 block text-muted-foreground">No page of yours could be read, so none of these was checked against your page.</span>}
          </Line>
          <Line label="What ChatGPT says about you" by="ai">
            {strengths.length + doubts.length ? (
              <ul className="space-y-1.5">
                {strengths.map((x) => <li key={x.point}>{x.point}<span className="block text-muted-foreground">“{x.quote}”</span></li>)}
                {doubts.map((x) => <li key={x.point} className="border-l-2 border-amber-400 pl-2"><Chip tone="border-amber-300 bg-amber-50 text-amber-900">Reservation</Chip> {x.point}<span className="block text-muted-foreground">“{x.quote}”</span></li>)}
              </ul>
            ) : <span className="text-muted-foreground">No point could be drawn from what ChatGPT says about you here.</span>}
          </Line>
          <Line label="Where you lose most" by="ai">
            {a.drop ? <>{a.drop.why} <span className="block font-mono text-[11px] text-muted-foreground">{a.drop.query}</span></> : <span className="text-muted-foreground">No search above explains it.</span>}
          </Line>
        </>
      ) : <Line label="Where you drop"><span className="text-muted-foreground">Shown once the pages are read: the searches where you are named less often, and what ChatGPT says about {names} and about you.</span></Line>}
      <Line label="What ChatGPT searched">{r.searchRecord ? <SearchTable rec={r.searchRecord} /> : <Searches rows={r.searchesMissed.length ? r.searchesMissed : r.searchesNamed} />}</Line>
    </>
  );
}

/** "Through its own page", for a line of its own. */
const routeText = (route) => (ROUTES[route] ? `${ROUTES[route][0].toUpperCase()}${ROUTES[route].slice(1)}.` : "");

/**
 * Every way a brand named instead came to be named, each with its count: its own page cited; someone else's page
 * that was read and names it; a page of others cited and not checked; searched by name. A winner saved before
 * routes were counted shows its one route.
 */
function Routes({ w }) {
  const of = w.answers;
  if (!(w.routes || []).length) {
    if (!w.route) return <span className="block text-muted-foreground">How it came to be named is shown once the pages are read.</span>;
    const pages = w.route === "third_party" ? w.via || [] : w.pages || [];
    return <><span className="block text-muted-foreground">{routeText(w.route)}</span>{pages.length > 0 && <span className="block">{pageList(pages, of, 3)}</span>}</>;
  }
  return (
    <ul className="mt-0.5 space-y-0.5">
      {w.routes.map((x) => (
        <li key={x.how}>
          {x.how === "own_page" && <><span className="text-muted-foreground">Its own page cited in {x.answers} of the {of} answers that name it:</span> {pageList(x.pages || [], of, 3)}</>}
          {x.how === "third_party" && <><span className="text-muted-foreground">On someone else&apos;s page that names it:</span> {pageList(x.pages || [], of, 3)}</>}
          {x.how === "unchecked" && <><span className="text-muted-foreground">A page of others was cited, not checked:</span> {pageList(x.pages || [], of, 3)}</>}
          {x.how === "searched" && <span className="text-muted-foreground">Searched by name in {x.answers} of the {of} answers that name it.</span>}
          {x.how === "memory" && <span className="text-muted-foreground">{routeText("memory")}</span>}
        </li>
      ))}
    </ul>
  );
}
const aiChip = <span className="rounded bg-muted px-1 text-[10px] uppercase tracking-wider text-muted-foreground">AI estimate</span>;
const appChip = <span className="rounded border border-border px-1 text-[10px] uppercase tracking-wider text-muted-foreground">Counted by the app</span>;

/**
 * A persona where the company should have been named: what ChatGPT searched in the answers that do not name it,
 * who was named instead and how, the pages of others used, and the company's own pages for its outcome. The
 * counts are the app's; the AI's lines are marked. No action and no list of what to have: that is a later step.
 */
function Absent({ r, saved }) {
  const a = saved?.analysis || null;
  const f = a?.facts || r.absent || null;
  const who = r.own.name;
  if (!f) return <Line label="Result"><span className="text-muted-foreground">There are no answers that do not name you.</span></Line>;
  const n = f.n;
  const checks = a?.checks || { pages: [], cited: null };
  const checkOf = (url) => (checks.pages || []).find((c) => c.url === url) || null;
  const listAi = Object.fromEntries((a?.lists || []).map((l) => [l.url, l.what]));
  const readOk = (role) => (saved?.pages || []).some((p) => p.role === role && p.ok);
  const sk = f.searchKinds || { n, byKind: {}, themes: [] };
  const companyLine = companySearchLine(f);
  const subject = (f.onSubject || []).filter((x) => x.page);
  return (
    <>
      <Line label="What ChatGPT searched here">
        <span className="block text-muted-foreground">Over the {n} answers that do not name you. By kind, answers that ran at least one: {SEARCH_KIND_KEYS.map((k) => `${SEARCH_KINDS[k].label.toLowerCase()} ${sk.byKind?.[k] || 0}`).join(" · ")}.</span>
        {companyLine && <span className="block">{companyLine}</span>}
        <div className="mt-1"><SearchTable rec={{ themes: sk.themes || [], hasOwn: true }} named={false} /></div>
      </Line>
      <Line label="Who was named, and how">
        {(f.winners || []).length ? (
          <ul className="space-y-2">
            {f.winners.map((w) => (
              <li key={w.name}>
                <span className="font-medium">{w.name}</span> <span className="text-muted-foreground">· named in {w.answers} of these {n} answers{w.first ? `, first in ${w.first}` : ""}</span>
                <Routes w={w} />
                {(w.quotes || []).slice(0, 2).map((q) => <span key={q} className="block text-muted-foreground">ChatGPT: “{q}”</span>)}
              </li>
            ))}
          </ul>
        ) : <span className="text-muted-foreground">No other company is named in these answers.</span>}
        <Unread pages={saved?.pages} />
      </Line>
      <Line label="Pages of others that were used">
        {(f.lists || []).length ? (
          <ul className="space-y-1.5">
            {f.lists.map((p) => {
              const c = checkOf(p.url);
              return (
                <li key={p.url || p.domain}>
                  {p.url ? link(p) : p.domain} <span className="text-muted-foreground">· cited in {p.runs} of these {n} answers</span>
                  {c && <span className="block text-muted-foreground">{c.names.length ? `Names ${c.names.join(", ")}` : "Names none of the brands above"} · {c.listsUs ? `names ${who}` : `does not name ${who}`} {appChip}</span>}
                  {listAi[p.url] && <span className="block">{listAi[p.url]} {aiChip}</span>}
                </li>
              );
            })}
          </ul>
        ) : <span className="text-muted-foreground">Every page cited in these answers is yours or belongs to a brand named in them.</span>}
        {(f.lists || []).length > 0 && <span className="mt-1 block text-muted-foreground">Pages cited in these answers that belong neither to you nor to a brand named in them. For the pages that were read, the app reads off their text which brands they name.</span>}
      </Line>
      {r.outcome === "not_retrieved" && (
        <Line label="Your pages on this subject">
          {!a ? <span className="text-muted-foreground">Shown once the pages are read: the app looks through every page of yours seen in your Runs, and your sitemap.</span> : subject.length ? (
            <>
              <ul className="space-y-1.5">
                {subject.map((x) => (
                  <li key={x.id}>
                    <span className="font-mono text-[11px]">{x.query}</span>
                    <span className="block">{link(x.page)} <span className="text-muted-foreground">· {x.page.retrieved ? `in the search results of ${x.page.retrieved} of these answers` : "not in the search results of any of these answers"}</span></span>
                  </li>
                ))}
              </ul>
              <span className="mt-1 block text-muted-foreground">A page “looks on the subject” when its address and title share most of the words of the search. The app checked {f.ownPagesKnown?.count ?? 0} pages of yours{f.ownPagesKnown?.sitemapRead ? ", from your Runs and your sitemap" : ", from your Runs (your sitemap could not be read)"}.</span>
            </>
          ) : <span className="text-muted-foreground">No page of yours looks on this subject. The app checked {f.ownPagesKnown?.count ?? 0} pages of yours{f.ownPagesKnown?.sitemapRead ? ", from your Runs and your sitemap" : ", from your Runs (your sitemap could not be read)"}.</span>}
        </Line>
      )}
      {r.outcome === "retrieved" && (
        <>
          <Line label="Your page that was in the results">
            {(f.ownRetrieved || []).length ? <ul className="space-y-0.5">{f.ownRetrieved.map((p) => <li key={p.url || p.domain}>{p.url ? link(p) : p.domain} <span className="text-muted-foreground">· in the search results, not a source, in {p.runs} of these {n} answers</span></li>)}</ul> : <span className="text-muted-foreground">None.</span>}
          </Line>
          <Line label="The pages used instead">
            {(f.chosenInstead || []).length ? <ul className="space-y-0.5">{f.chosenInstead.map((p) => <li key={p.url || p.domain}>{p.url ? link(p) : p.domain} <span className="text-muted-foreground">· cited in {p.runs} of the {f.chosenOf} answers where your page was in the results, not a source</span></li>)}</ul> : <span className="text-muted-foreground">No page was cited in the answers where your page was in the results.</span>}
          </Line>
          {a && (
            <Line label="What those pages have on this that yours does not" by="ai">
              {a.ourPage?.lacks?.length ? <ul className="list-disc space-y-0.5 pl-4">{a.ourPage.lacks.map((l) => <li key={l}>{l}</li>)}</ul> : <span className="text-muted-foreground">{readOk("own_retrieved") ? "Nothing specific that can be checked on the pages came out of the reading." : "Your page could not be read, so nothing was compared."}</span>}
            </Line>
          )}
        </>
      )}
      {r.outcome === "cited" && (
        <>
          <Line label="Your page that was used as a source">
            {(f.ownCited || []).length ? <ul className="space-y-0.5">{f.ownCited.map((p) => <li key={p.url || p.domain}>{p.url ? link(p) : p.domain} <span className="text-muted-foreground">· cited in {p.runs} of these {n} answers, with you not named</span></li>)}</ul> : <span className="text-muted-foreground">None.</span>}
          </Line>
          {a && (
            <Line label={`How ${who} appears on it`} by="ai">
              {a.ourCited ? <span className="block">{APPEARS[a.ourCited.appears]}{a.ourCited.note ? `. ${a.ourCited.note}` : "."}{checks.cited?.confirmed === false && <> <Chip tone="border-amber-300 bg-amber-50 text-amber-900">Not confirmed by the page text</Chip></>}</span> : <span className="text-muted-foreground">{readOk("own_cited") ? "No estimate came out of the reading." : "Your page could not be read."}</span>}
              {checks.cited && <span className="mt-0.5 block text-muted-foreground">The app read the page text: it {checks.cited.listsUs ? "names" : "does not name"} {who}. {appChip}</span>}
            </Line>
          )}
          <Line label="Which of the brands named instead it names">
            {checks.cited ? <>{checks.cited.names.length} of {checks.cited.of}{checks.cited.names.length ? `: ${checks.cited.names.join(", ")}` : ""} <span className="text-muted-foreground">· read off the page text by the app</span></> : <span className="text-muted-foreground">{a ? "Your page could not be read." : "Shown once the pages are read."}</span>}
          </Line>
        </>
      )}
    </>
  );
}

/**
 * "Why you win here": every persona where the company leads, together. The pages, searches and quotes are the
 * app's counts and ChatGPT's own words; the reasons are the AI's, from the saved readings.
 */
export function WhyYouWin({ w }) {
  if (!w) return null;
  const n = w.personas.length;
  return (
    <div className="space-y-1 rounded-md border border-emerald-300 px-3 py-2">
      <p className="text-sm font-medium text-foreground">Why you win here <span className="text-xs font-normal text-muted-foreground">· {n === 1 ? "the persona" : `the ${n} personas`} where you lead ({w.personas.map((p) => p.label).join(", ")}), {w.answers} answers</span></p>
      <div className="divide-y divide-border/60">
        <Line label="Your pages ChatGPT cited">
          {w.pages.length ? (
            <ul className="space-y-0.5">{w.pages.slice(0, 6).map((p) => <li key={p.url || p.domain}>{p.url ? link(p) : p.domain} <span className="text-muted-foreground">· cited in {p.answers} of {w.answers} answers{n > 1 ? `, in ${p.personas} of ${n} personas` : ""}</span></li>)}</ul>
          ) : "None of your pages was cited in these answers: ChatGPT named you from what it already knew."}
        </Line>
        <Line label="Searches where you are named most">
          {w.searches.length ? (
            <ul className="space-y-0.5">{w.searches.map((t) => <li key={t.query}><span className="font-mono text-[11px]">{t.query}</span> <span className="text-muted-foreground">· {SEARCH_KINDS[t.kind]?.label.toLowerCase()} · you named in {t.named} of the {t.answers} answers where it ran</span></li>)}</ul>
          ) : <span className="text-muted-foreground">ChatGPT ran no web search in the answers that name you.</span>}
          {w.searches.length > 0 && <span className="mt-0.5 block text-muted-foreground">{SEARCH_NOTE}</span>}
        </Line>
        <Quotes label="How ChatGPT describes you" quotes={w.quotes} />
        {w.reservations.length > 0 && <Line label="Reservations ChatGPT states"><ul className="space-y-0.5">{w.reservations.map((q) => <li key={q} className="border-l-2 border-amber-400 pl-2 text-muted-foreground">“{q}”</li>)}</ul></Line>}
        <Line label="Why these pages fit" by="ai">
          {w.reasons.length ? (
            <ul className="list-disc space-y-1 pl-4">{w.reasons.map((l) => <li key={l.lesson}>{l.lesson} <span className="text-muted-foreground">In {l.personas} of {n} {n === 1 ? "persona" : "personas"}{l.labels.length ? ` (${l.labels.join(", ")})` : ""}.</span></li>)}</ul>
          ) : <span className="text-muted-foreground">{w.read ? "The readings drew no lesson: no page of yours could be read." : "Not read yet. Read the pages to see what on them fits."}</span>}
          {w.read > 0 && w.read < n && <span className="mt-0.5 block text-muted-foreground">From {w.read} of {n} personas: the others are not read yet.</span>}
        </Line>
      </div>
    </div>
  );
}

/** Everything about one result: the prompts, who is named, the reading and the actions. */
function Detail({ r, saved, actions, working, onRead, framed = true }) {
  const kind = kindOfResult(r);
  const reading = readingKind(r);
  // The company is named most, but in fewer answers than count as named: not a win to learn from.
  const weakWin = kind === "first" && Boolean(r.own) && r.own.x < NAMED_MIN(r.runs);
  // A persona is read by its outcome: why it leads, who is ahead of it, or who was named where it should have been.
  const byOutcome = Boolean(r.persona && r.outcome) && (reading === "works" || reading === "behind" || reading === "absent");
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
                {byOutcome ? (reading === "works" ? <Works r={r} saved={saved} /> : reading === "behind" ? <Behind r={r} saved={saved} /> : <Absent r={r} saved={saved} />) : weakWin ? <Line label="Result">Named in too few answers to read as a win: {r.own.x} of {r.runs}, fewer than {NAMED_MIN(r.runs)}. Nothing is read here yet.</Line> : kind === "first" ? <Works r={r} saved={saved} /> : <Gap r={r} saved={reading === "gap" ? saved : null} actions={reading === "gap" ? actions : []} />}
              </>
            )}
          </div>
          {reading && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onRead(r.promptId)}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />{saved ? "Read again" : "Read the pages"}</Button>
              {!saved && <span className="text-muted-foreground">{reading === "behind" ? "Reads the pages ChatGPT cited and writes the AI estimate. No action is proposed here." : reading === "absent" ? "Reads the pages ChatGPT cited and your home page, looks through your pages, and writes the AI estimate. No action is proposed here." : "Reads the pages ChatGPT cited and writes the AI estimate."}</span>}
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

/** One persona as a closed card: the result, the company's count, who leads, and how far its pages got. */
function PersonaCard({ r, open, onToggle }) {
  const kind = kindOfResult(r);
  const lead = r.ranking.find((x) => !x.ignored);
  const o = r.outcome;
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className={`flex h-full flex-col gap-1 rounded-md border px-2.5 py-2 text-left ${open ? "border-foreground" : "border-border hover:border-foreground/40"}`}>
      {o ? (
        <span className={`w-fit rounded border px-1.5 py-0.5 text-[11px] ${OUTCOME_TONE[o]}`} title={OUTCOMES[o]}>
          {SHOULD_HAVE.includes(o) && <span className="block">Should have been named</span>}
          <span className={SHOULD_HAVE.includes(o) ? "font-medium" : ""}>{OUTCOME_SHORT[o]}</span>
        </span>
      ) : <span className={`w-fit rounded border px-1.5 py-0.5 text-[11px] ${TONE[kind]}`}>{RESULTS[kind]}</span>}
      <span className="text-xs font-medium text-foreground">{r.label}</span>
      <span className="text-[11px] text-muted-foreground">{PERSONA_SETS[r.set]?.label}</span>
      {r.own ? <span className="text-2xl font-medium tabular-nums leading-none text-foreground">{r.own.x} <span className="text-xs font-normal text-muted-foreground">of {r.runs} name you</span></span> : <span className="text-xs text-muted-foreground">{r.runs} answers</span>}
      <span className="truncate text-xs text-muted-foreground">{lead ? `Top: ${lead.own ? "You" : lead.name} ${lead.runs}` : "No company named"}</span>
      {r.reach?.hasOwn && <span className="text-xs text-muted-foreground">Page retrieved {r.reach.found.x} · cited {r.reach.cited.x}</span>}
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
  const suggest = saved?.analysis?.kind === "absent" && saved.analysis.fit?.verdict === "not_ours" ? saved.analysis.fit : null;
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
  // Every persona where the company leads, read together.
  const win = perPersona ? whyWeWin(list, list.filter((r) => r.outcome === "leads").map((r) => savedOf(r.promptId)).filter(Boolean), { searches: run.leadSearches }) : null;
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
          <p className="text-xs text-muted-foreground">{outcomeRollupLine(run.rollup) || groups.filter(([kind, key]) => kind !== "close" && run.rollup[key]).map(([, key, label]) => `${label}: ${run.rollup[key]}`).join(" · ")}. Open a persona to see its three writing styles and the detail.</p>
          <WhyYouWin w={win} />
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {list.map((r) => <PersonaCard key={r.promptId} r={r} open={shown?.promptId === r.promptId} onToggle={() => setPicked(shown?.promptId === r.promptId ? "" : r.promptId)} />)}
          </div>
          {shown && (
            <div className="space-y-3 rounded-md border border-foreground px-3 py-3">
              <p className="text-sm font-medium text-foreground">{shown.label} <span className="text-xs font-normal text-muted-foreground">· {PERSONA_SETS[shown.set]?.label} · {shown.outcome ? OUTCOMES[shown.outcome] : RESULTS[kindOfResult(shown)]}</span></p>
              {shown.outcome && <p className="text-xs text-foreground">{outcomeLine(shown)}</p>}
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
        {perPersona && list.some((r) => r.outcome) && (
          <>
            <p className="text-foreground"><span className="font-medium">What each card says.</span> Retrieved: a page of yours was in the search results ChatGPT got back, cited or not. Cited: it was among the sources of the answer. Named: you are named in the answer. We cannot see whether ChatGPT opened or read a page.</p>
            <p className="text-foreground"><span className="font-medium">{OUTCOMES.leads}:</span> you are named in at least a third of the persona&apos;s answers, and no other company is named in more (a tie counts as leading). <span className="font-medium">{OUTCOMES.behind}:</span> you are named in at least a third, and another company is named in more.</p>
            <p className="text-foreground"><span className="font-medium">Should have been named:</span> you are named in fewer than a third of the answers. The card says the furthest step your pages reached in at least a third of the answers: cited, not named (a page of yours was among the sources); retrieved, not a source (a page of yours was in the search results); or not retrieved (neither, in enough answers to count). The open persona shows the split.</p>
            <p className="text-foreground"><span className="font-medium">{OUTCOMES.not_ours}:</span> you confirmed that the persona asks for something you do not offer, with your reason. <span className="font-medium">{OUTCOMES.none}:</span> ChatGPT does not answer these prompts by naming companies.</p>
          </>
        )}
        {perPersona && <p className="text-foreground"><span className="font-medium">By persona:</span> a handful of answers to one prompt is too few to read, so each persona is read on its three prompts together. They ask the same question in three writing styles; the count for each style shows whether the wording changed the result.</p>}
        {perPersona && list.some((r) => r.outcome) && (
          <>
            <p className="text-foreground"><span className="font-medium">Why you win here:</span> every persona where you lead, together: your pages cited in their answers, the searches in which you are named most, and what ChatGPT says about you, counted by the app. The reasons are the AI&apos;s, from the reading of each persona, with the number of personas that gave each one.</p>
            <p className="text-foreground"><span className="font-medium">Should have been named, read:</span> over the answers that do not name you, what ChatGPT searched by kind, who was named instead and every way it came to be named, with its count (its own page cited, someone else&apos;s page that names it, a page of others not checked, or searched by name), the pages of others that were used, and your own pages: those that look on the subject of the searches, the one in the results with the pages used instead, or the one used as a source. Counted by the app; the lines marked AI estimate say what is on the pages. The actions that follow are in step 6.</p>
            <p className="text-foreground"><span className="font-medium">{OUTCOMES.behind}, read:</span> who is ahead and how, the searches where you are named in a smaller share of the answers than elsewhere (counted by the app), and the AI&apos;s estimate of what ChatGPT says about the brand ahead and not about you, each with ChatGPT&apos;s own words. The actions that follow are in step 6.</p>
          </>
        )}
        {!(perPersona && list.some((r) => r.outcome)) && (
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
function EarlierRow({ a, working, onChange, startOpen = false }) {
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
        {a.status === "open" && !article && <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onChange(a.id, { status: "done", done_at: new Date().toISOString() })}><Check className="mr-1.5 h-3.5 w-3.5" />Done</Button>}
        {a.status === "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "dismissed" })}>Dismiss</button>}
        {a.status === "done" && <span className="text-emerald-800">Done {day(a.done_at)}</span>}
        {a.status === "dismissed" && <span className="text-muted-foreground">Dismissed</span>}
        {a.status !== "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "open", done_at: null })}>Reopen</button>}
      </div>
      {open && (
        <div className="divide-y divide-border/60 border-t border-border px-3 pb-2">
          <Line label={article ? "What to write" : "What to do"}>{a.what}{a.page && <span className="block">Page: {link({ url: a.page })}</span>}</Line>
          <Line label="Why" by="ai">{a.why || "–"}</Line>
          {(a.cover || []).length > 0 && <Line label="What to cover" by="ai"><ul className="list-disc space-y-0.5 pl-4">{a.cover.map((l) => <li key={l}>{l}</li>)}</ul></Line>}
          {(a.searches || []).length > 0 && <Line label="Searches it answers"><ul className="space-y-0.5 font-mono text-[11px]">{a.searches.map((q) => <li key={q}>{q}</li>)}</ul></Line>}
          <Line label="From"><ul className="space-y-0.5">{(a.evidence || []).map((e, i) => <li key={`${e.result_id}-${i}`}>{e.code} · {e.prompt} <span className="text-muted-foreground">· you were named in {e.named} answers · {day(e.at)}</span></li>)}</ul></Line>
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
function ActionEntry({ a, situationCode, working, onChange, startOpen = false }) {
  const { companyId } = useParams();
  const [open, setOpen] = useState(startOpen);
  const [top, setTop] = useState(false);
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
        {codes.map((c) => <Chip key={c} tone={c === situationCode ? "border-foreground/30 bg-background text-foreground" : undefined}>{c}</Chip>)}
        {a.status === "open" && a.type !== "monitor" && <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onChange(a.id, { status: "done", done_at: new Date().toISOString() })}><Check className="mr-1.5 h-3.5 w-3.5" />{done}</Button>}
        {a.status === "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "dismissed" })}>Dismiss</button>}
        {a.status === "done" && <span className="text-emerald-800">{done} {day(a.done_at)}</span>}
        {a.status === "dismissed" && <span className="text-muted-foreground">Dismissed</span>}
        {a.status !== "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "open", done_at: null })}>Reopen</button>}
      </div>
      {open && (
        <div className="divide-y divide-border/60 border-t border-border px-3 pb-2">
          <Line label="What to do" by={ai ? "ai" : ""}>{a.what}</Line>
          {(spec.points || []).length > 0 && <Line label={POINTS_LABEL[a.type] || "Points"} by={ai ? "ai" : ""}><ul className="list-disc space-y-0.5 pl-4">{spec.points.map((l) => <li key={l}>{l}</li>)}</ul></Line>}
          <Line label="Why" by={ai ? "ai" : ""}>{a.why || "–"}</Line>
          {target && <Line label="The page">{link({ url: target, title: spec.target_title })}</Line>}
          {!target && spec.target_title && <Line label="Aimed at">{spec.target_title}</Line>}
          <AimedAt searches={spec.searches || a.searches || []} />
          {(spec.rule || []).length > 0 && <Line label="The rule that made it"><ul className="space-y-0.5">{spec.rule.map((t) => <li key={t}>{t}</li>)}</ul></Line>}
          {(spec.notes || []).filter((t) => t.startsWith(DROP_NOTE)).map((t) => <p key={t} className="my-1 rounded-md bg-amber-50 px-2 py-1 text-amber-900">{t} {aiChip}</p>)}
          {(spec.notes || []).filter((t) => !t.startsWith(DROP_NOTE)).length > 0 && <Line label="Found on the pages"><ul className="space-y-0.5">{spec.notes.filter((t) => !t.startsWith(DROP_NOTE)).map((t) => <li key={t}>{t}</li>)}</ul></Line>}
          {(spec.winning_pages || []).length > 0 && <Line label="Pages used instead"><ul className="space-y-0.5">{spec.winning_pages.map((p) => <li key={p.url}>{link({ url: p.url })} <span className="text-muted-foreground">· cited in {p.runs} answers</span></li>)}</ul></Line>}
          {wins.map((w) => (
            <Line key={w.situation_id} label={`What works in ${w.code}`}>
              <ul className="space-y-0.5">{(w.pages || []).map((p) => <li key={p.url || p.domain}>{p.url ? link(p) : p.domain} <span className="text-muted-foreground">· cited in {p.answers} of {w.answers} answers</span></li>)}</ul>
              {(w.searches || []).length > 0 && <ul className="mt-1 space-y-0.5">{w.searches.slice(0, 4).map((t) => <li key={t.query}><span className="font-mono text-[11px]">{t.query}</span> <span className="text-muted-foreground">· you named in {t.named} of the {t.answers} answers where it ran</span></li>)}</ul>}
              {(w.reasons || []).length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-4">{w.reasons.map((l) => <li key={l.lesson}>{l.lesson} {aiChip}</li>)}</ul>}
            </Line>
          ))}
          <Line label="From">
            <ul className="space-y-0.5">{(a.evidence || []).map((e, i) => <li key={`${e.result_id}-${e.prompt_id}-${i}`}>{evidenceLine(e)}</li>)}</ul>
          </Line>
          {(spec.quotes || []).length > 0 && <Quotes label="ChatGPT's words" quotes={spec.quotes} />}
          {ai && <p className="py-1.5 text-muted-foreground">{OTHERS_FACTS_NOTE}</p>}
          {a.type === "new_article" && (
            <div className="flex flex-wrap items-center gap-2 py-1.5">
              {spec.brief?.id ? (
                <>
                  <span className="text-foreground">Brief in AEO Generation: {spec.brief.title} · {spec.brief.pillar}</span>
                  <Link className="underline underline-offset-2 hover:text-foreground" to={`/company/${companyId}/aeo-generation`}>Open AEO Generation</Link>
                </>
              ) : a.status === "open" ? (
                <>
                  <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onChange(a.id, { brief: true, top })}>
                    {working ? "Working…" : "Make the brief in AEO Generation"}
                  </Button>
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
        </div>
      )}
    </li>
  );
}

/**
 * The company's list of actions (one list per company, from every Scenario), grouped by kind in the order of work,
 * with the button that works out the actions of the open Scenario from its readings. The actions of the earlier
 * gap reading are listed under "Earlier", as they were.
 */
export function ActionsBlock({ actions, situationId, situationCode = "", working, onChange, onWrite = null, writing = false, progress = "", missing = [], note = "", canWrite = true, onReadFirst = null, startOpen = false }) {
  const [all, setAll] = useState(true);
  const { groups, earlier } = groupActions(actions, { situationId, all });
  const here = actions.some((a) => a.key && (a.evidence || []).some((e) => e.situation_id === situationId));
  const elsewhere = actions.filter((a) => !(a.evidence || []).some((e) => e.situation_id === situationId)).length;
  return (
    <div className="space-y-4">
      {onWrite && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Button type="button" size="sm" variant={here ? "outline" : "default"} disabled={working || !canWrite} onClick={onWrite}>
              {writing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}{here ? "Work them out again" : "Work out the actions"}
            </Button>
            <span className="text-muted-foreground">{canWrite ? `Works out the actions of ${situationCode || "this Scenario"} from the readings of its latest Run: the app picks them by fixed rules, the AI words them. Needs a current reading of every persona (step 5). Done and dismissed actions are kept as they are.` : "Actions are worked out for personas. This Scenario was read prompt by prompt, in an earlier format: its actions stay as they were."}</span>
          </div>
          {missing.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <span>Read the pages first: {missing.length === 1 ? "this persona has" : "these personas have"} no current reading: {missing.join(", ")}.</span>
              {onReadFirst && <Button type="button" size="sm" variant="outline" disabled={working} onClick={onReadFirst}>Read the pages</Button>}
            </div>
          )}
          {progress && <p className="flex items-center gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900"><Loader2 className="h-3.5 w-3.5 animate-spin" />{progress}</p>}
        </div>
      )}
      {note && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">{note}</p>}
      {elsewhere > 0 && (
        <div className="flex items-center gap-1 text-xs" role="group" aria-label="Which actions to show">
          <button type="button" className={`rounded border px-2 py-0.5 ${!all ? "border-foreground text-foreground" : "border-border text-muted-foreground"}`} aria-pressed={!all} onClick={() => setAll(false)}>This Scenario only</button>
          <button type="button" className={`rounded border px-2 py-0.5 ${all ? "border-foreground text-foreground" : "border-border text-muted-foreground"}`} aria-pressed={all} onClick={() => setAll(true)}>All</button>
          <span className="ml-1 text-muted-foreground">{elsewhere} from this company&apos;s other Scenarios, marked with their codes.</span>
        </div>
      )}
      {!groups.length && !earlier.length && <p className="text-xs text-muted-foreground">No action yet. Read the pages in step 5, then work out the actions here.</p>}
      {groups.map((g) => (
        <div key={g.type} className="space-y-1.5">
          <p className="text-xs font-medium text-foreground">{g.label} <span className="font-normal text-muted-foreground">· {g.who}</span></p>
          <ul className="space-y-1.5">{g.rows.map((a) => <ActionEntry key={a.id} a={a} situationCode={situationCode} working={working} onChange={onChange} startOpen={startOpen} />)}</ul>
        </div>
      ))}
      {earlier.length > 0 && (
        <div className="space-y-1.5 border-t border-border pt-3">
          <p className="text-xs font-medium text-foreground">Earlier <span className="font-normal text-muted-foreground">· from the earlier reading, one prompt at a time</span></p>
          <ul className="space-y-1.5">{earlier.map((a) => <EarlierRow key={a.id} a={a} working={working} onChange={onChange} startOpen={startOpen} />)}</ul>
        </div>
      )}
      {groups.length > 0 && <p className="text-xs text-muted-foreground">The app picks each action by fixed rules from what the data shows happened; the lines marked AI estimate are the AI&apos;s wording. Each says only what your own pages state. {ACTION_KINDS.new_article.label}: {ACTION_KINDS.new_article.who}.</p>}
    </div>
  );
}
