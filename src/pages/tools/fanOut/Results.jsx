import React, { useState } from "react";
import { Check, ChevronDown, ChevronRight, Loader2, RefreshCw } from "lucide-react";
import { Fold, SummaryCard } from "./Score";
import { Button } from "@/components/ui/button";
import { ACTION_TYPES, HOW, RESULTS, RULINGS, byPersona, funnelLines, kindOf, kindOfResult, readingCurrent, styleLine } from "../../../../lib/fan-out/results.js";
import { PERSONA_SETS, STYLE_BY_KEY } from "../../../../lib/fan-out/core.js";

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
      <p className="text-muted-foreground">{label}{by === "ai" && <span className="ml-1 rounded bg-muted px-1 text-[10px] uppercase tracking-wider">estimate</span>}</p>
      <div className="min-w-0 text-foreground">{children}</div>
    </div>
  );
}

const link = (p) => <a className="break-all underline underline-offset-2" href={p.url} target="_blank" rel="noreferrer">{p.title && p.title !== p.domain ? p.title : p.url.replace(/^https?:\/\/(www\.)?/, "")}</a>;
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
      <Line label="What ChatGPT searched"><Searches rows={r.searchesNamed} /></Line>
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
              {why[x.name] && <span className="mt-0.5 block">{why[x.name]} <span className="rounded bg-muted px-1 text-[10px] uppercase tracking-wider text-muted-foreground">estimate</span></span>}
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
            {r.ownUnused.length > 1 && <span className="mt-1 block text-muted-foreground">Found and not used: {r.ownUnused.slice(0, 4).map((p, i) => <React.Fragment key={p.url}>{i > 0 && " · "}{link(p)} ({p.runs})</React.Fragment>)}</span>}
          </>
        )}
      </Line>
      <Line label="What ChatGPT searched"><Searches rows={r.searchesMissed.length ? r.searchesMissed : r.searchesNamed} /></Line>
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

/** Everything about one result: the prompts, who is named, the reading and the actions. */
function Detail({ r, saved, actions, working, onRead, framed = true }) {
  const kind = kindOfResult(r);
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
                {kind === "close" && <Line label="Result">A close call: the brand named most leads you by {r.lead} of {r.runs} answers, which is no more than chance produces at this number of answers. Nothing is read and no action is proposed. A later Run shows whether it is a real gap.</Line>}
                {kind === "first" ? <Works r={r} saved={saved} /> : <Gap r={r} saved={kind === "gap" ? saved : null} actions={kind === "gap" ? actions : []} />}
              </>
            )}
          </div>
          {(kind === "first" || kind === "gap") && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onRead(r.promptId)}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />{saved ? "Read again" : "Read the pages"}</Button>
              {!saved && <span className="text-muted-foreground">Reads the pages ChatGPT cited and writes the estimate.</span>}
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
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className={`flex h-full flex-col gap-1 rounded-md border px-2.5 py-2 text-left ${open ? "border-foreground" : "border-border hover:border-foreground/40"}`}>
      <span className={`w-fit rounded border px-1.5 py-0.5 text-[11px] ${TONE[kind]}`}>{RESULTS[kind]}</span>
      <span className="text-xs font-medium text-foreground">{r.label}</span>
      <span className="text-[11px] text-muted-foreground">{PERSONA_SETS[r.set]?.label}</span>
      {r.own ? <span className="text-2xl font-medium tabular-nums leading-none text-foreground">{r.own.x} <span className="text-xs font-normal text-muted-foreground">of {r.runs} name you</span></span> : <span className="text-xs text-muted-foreground">{r.runs} answers</span>}
      <span className="truncate text-xs text-muted-foreground">{lead ? `Top: ${lead.own ? "You" : lead.name} ${lead.runs}` : "No company named"}</span>
      {r.reach?.hasOwn && <span className="text-xs text-muted-foreground">Page retrieved {r.reach.found.x} · cited {r.reach.cited.x}</span>}
      <span className="mt-auto flex items-center gap-1 pt-1 text-[11px] text-muted-foreground">{open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}{open ? "Close" : "Open"}</span>
    </button>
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
export default function ResultsBlock({ run, results, actions, working, busy, progress, onAnalyze, onRead, startOpen = false }) {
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
  const unread = list.filter((r) => !savedOf(r.promptId) && (["first", "gap"].includes(kindOfResult(r)) || rowOf(r.promptId))).length;
  const changed = list.filter((r) => rowOf(r.promptId) && !savedOf(r.promptId)).length;
  // Closed by default; `startOpen` (used when rendering for a check) shows the first one.
  const shown = picked === "" ? null : list.find((r) => r.promptId === picked) || (startOpen && perPersona ? list[0] : null);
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
          <p className="text-xs text-muted-foreground">{groups.filter(([, key]) => run.rollup[key]).map(([, key, label]) => `${label}: ${run.rollup[key]}`).join(" · ")}. Open a persona to see its three writing styles and the detail.</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {list.map((r) => <PersonaCard key={r.promptId} r={r} open={shown?.promptId === r.promptId} onToggle={() => setPicked(shown?.promptId === r.promptId ? "" : r.promptId)} />)}
          </div>
          {shown && (
            <div className="space-y-3 rounded-md border border-foreground px-3 py-3">
              <p className="text-sm font-medium text-foreground">{shown.label} <span className="text-xs font-normal text-muted-foreground">· {PERSONA_SETS[shown.set]?.label} · {RESULTS[kindOfResult(shown)]}</span></p>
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
        {perPersona && <p className="text-foreground"><span className="font-medium">By persona:</span> a handful of answers to one prompt is too few to read, so each persona is read on its three prompts together. They ask the same question in three writing styles; the count for each style shows whether the wording changed the result.</p>}
        <p className="text-foreground"><span className="font-medium">No companies recommended:</span> ChatGPT named a company in fewer than 3 of 10 answers. It is not thinking in terms of recommending, so there is nothing to do. On a Discovery Scenario this is common.</p>
        <p className="text-foreground"><span className="font-medium">You are named most:</span> no brand is named in more answers than you. The card shows which of your pages ChatGPT cited, and the estimate of what on them fits what was asked.</p>
        <p className="text-foreground"><span className="font-medium">Others are named more:</span> a clear gap. The card shows up to three brands named in more answers than you, how ChatGPT described them, the pages cited in the answers that name them, and how far your own pages got: not found, found and not used, or cited without you being named. The app rules on the kind of action from the pages ChatGPT used; the AI writes it.</p>
        <p className="text-foreground"><span className="font-medium">Close call:</span> others lead by fewer than 3 of 10 answers. At this number of answers that is no more than chance produces, so nothing is read and no action is proposed.</p>
        <p className="text-muted-foreground">The counts are the app&apos;s. Lines marked “estimate” are the AI&apos;s reading of the pages ChatGPT cited: we can see what it searched and cited, not why it chose those pages. The next Run tests the estimate.</p>
      </Fold>
    </SummaryCard>
  );
}

function ActionRow({ a, working, onChange, startOpen = false }) {
  const [open, setOpen] = useState(startOpen);
  const article = a.type === "article";
  return (
    <li className={`rounded-md border ${a.status === "done" ? "border-emerald-300" : "border-border"} text-xs`}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button type="button" className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
          {!article && <Chip>{ACTION_TYPES[a.type]?.label || a.type}</Chip>}
          <span className={`min-w-0 font-medium ${a.status === "dismissed" ? "text-muted-foreground line-through" : "text-foreground"}`}>{a.title}</span>
        </button>
        <span className="text-muted-foreground">{[...new Set((a.evidence || []).map((e) => e.code))].join(", ")}{(a.evidence || []).length > 1 ? ` · from ${(a.evidence || []).length} results` : ""}</span>
        {a.status === "open" && !article && <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onChange(a.id, { status: "done", done_at: new Date().toISOString() })}><Check className="mr-1.5 h-3.5 w-3.5" />Done</Button>}
        {a.status === "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "dismissed" })}>Dismiss</button>}
        {a.status === "done" && <span className="text-emerald-800">Done {day(a.done_at)}</span>}
        {a.status !== "open" && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => onChange(a.id, { status: "open", done_at: null })}>Undo</button>}
      </div>
      {open && (
        <div className="divide-y divide-border/60 border-t border-border px-3 pb-2">
          <Line label={article ? "What to write" : "What to do"}>{a.what}{a.page && <span className="block">Page: <a className="break-all underline underline-offset-2" href={a.page} target="_blank" rel="noreferrer">{a.page}</a></span>}</Line>
          <Line label="Why" by="ai">{a.why || "–"}</Line>
          {article && <Line label="What to cover" by="ai"><ul className="list-disc space-y-0.5 pl-4">{(a.cover || []).map((l) => <li key={l}>{l}</li>)}</ul></Line>}
          {article && <Line label="Searches it answers">{(a.searches || []).length ? <ul className="space-y-0.5 font-mono text-[11px]">{a.searches.map((q) => <li key={q}>{q}</li>)}</ul> : <span className="text-muted-foreground">None picked.</span>}</Line>}
          {article && <Line label="Where you fit" by="ai">{a.angle || <span className="text-muted-foreground">Not written: none of your pages was read for it.</span>}</Line>}
          <Line label="Where it comes from">
            <ul className="space-y-0.5">{(a.evidence || []).map((e) => <li key={e.result_id}>{e.code} · {e.prompt} <span className="text-muted-foreground">· you were named in {e.named} answers · {day(e.at)}</span></li>)}</ul>
          </Line>
        </div>
      )}
    </li>
  );
}

/**
 * The company's list of actions, from every Scenario, in two parts that never mix: articles to write (they will
 * go to AEO Generation; not wired yet) and changes to make by hand, each marked done by the user.
 */
export function ActionsBlock({ actions, situationId, working, onChange, startOpen = false }) {
  const [all, setAll] = useState(startOpen);
  const mine = (a) => (a.evidence || []).some((e) => e.situation_id === situationId);
  const shown = actions.filter((a) => all || mine(a));
  const elsewhere = actions.filter((a) => !mine(a)).length;
  // Open first, then by how many prompts led to it: the most-supported action is at the top.
  const order = (a, b) => Number(a.status !== "open") - Number(b.status !== "open") || (b.evidence || []).length - (a.evidence || []).length;
  const part = (kind) => shown.filter((a) => kindOf(a.type) === kind).sort(order);
  const section = (title, hint, rows, empty) => (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-foreground">{title} <span className="font-normal text-muted-foreground">· {hint}</span></p>
      {rows.length ? <ul className="space-y-1.5">{rows.map((a) => <ActionRow key={a.id} a={a} working={working} onChange={onChange} startOpen={startOpen} />)}</ul> : <p className="text-xs text-muted-foreground">{empty}</p>}
    </div>
  );
  return (
    <div className="space-y-4">
      {elsewhere > 0 && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Also show the {elsewhere} from this company&apos;s other Scenarios
        </label>
      )}
      {section("Articles to write", "new content. Sending these to AEO Generation is not connected yet: for now this is the list", part("article"), "No article came out of the results so far.")}
      {section("Changes to make by hand", "your site and other sites. Mark each one done when it is", part("manual"), "No manual change came out of the results so far.")}
    </div>
  );
}
