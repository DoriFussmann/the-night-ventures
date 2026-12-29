import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import GeminiPilot from "./fanOut/GeminiPilot";
import GeminiRun from "./fanOut/GeminiRun";
import AiModeRun from "./fanOut/AiModeRun";
import { askEngine, askGemini, engineProgress, geminiProgress } from "./fanOut/geminiLoop";
import { ArrowLeft, Check, ChevronRight, Download, FastForward, Loader2, Lock, Play, Plus, RefreshCw, Square, Trash2, Unlock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  INTENTS,
  PERSONAS,
  latestFullRun,
  RUN_ENGINES,
  RUN_ENGINE_LABELS,
  asksAll,
  asksChatgpt,
  drives,
  engineNames,
  enginesOf,
  PERSONA_BY_KEY,
  PERSONA_SETS,
  PROMPT_MAX,
  REVIEW_ISSUES,
  STEPS,
  STEP_LABELS,
  STYLE_BY_KEY,
  THIN_WARNING,
  cleanName,
  isNewFormat,
  personasComplete,
  personasOf,
  planRuns,
  promptIssues,
  promptLabel,
  scenarioName,
  situationInputs,
  staleAfter,
  thinSituation,
} from "../../../lib/fan-out/core.js";
import {
  addPrompt,
  aliasOwnBrand,
  checkSituation,
  clearGate,
  createSituation,
  writeBetween,
  deleteSituation,
  finishRun,
  ignoreBrand,
  labelRun,
  lastRuns,
  loadEngineSettings,
  loadGates,
  loadScale,
  loadScore,
  listSituations,
  loadContentMap,
  loadActions,
  loadRunDetail,
  loadSituation,
  removePrompt,
  restoreBrand,
  reviewPrompts,
  runStep,
  saveGate,
  savePromptText,
  situationRow,
  startRun,
  trackBrand,
  updateSituation,
  analyzePrompt,
  writePersonas,
  writePrompts,
  writeTakeaway,
  writeActions,
  newPassId,
  setActionStatus,
  makeActionBrief,
  makeActionAdditions,
  keywordFigures,
} from "./fanOut/api";
import ScoreBlock, { DiscoveredCard, runName } from "./fanOut/Score";
import ResultsBlock, { ActionsBlock } from "./fanOut/Results";
import { applyGates, readingCurrent, readingKind } from "../../../lib/fan-out/results.js";
import CompanySearches from "./fanOut/Searches";
import ActionsBoard from "./fanOut/ActionsBoard";
import NamedChart from "./fanOut/NamedChart";
import Scale from "./fanOut/Scale";
import CompanyKeywords from "./fanOut/CompanyKeywords";
import { snapTarget } from "../../../lib/fan-out/scale.js";
import CompareBlock from "./fanOut/Compare";
import TopKeywords from "./fanOut/TopKeywords";
import { dueForRerun } from "../../../lib/fan-out/compare.js";
import { buildReport, reportFileName } from "../../../lib/fan-out/report.js";

const inputClass = "h-8 rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring";
const domainOf = (c) => c?.domain || "";

/** A textarea as tall as its text: no scroll inside. Grows and shrinks as the text or the width changes. */
function AutoTextarea({ value, className = "", ...props }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const fit = () => { el.style.height = "auto"; el.style.height = `${el.scrollHeight + 2}px`; };
    fit();
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth !== width) { width = el.clientWidth; fit(); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, [value]);
  return <Textarea ref={ref} rows={1} value={value} className={`resize-none overflow-hidden ${className}`} {...props} />;
}

function Chip({ children, tone = "border-border bg-muted text-muted-foreground" }) {
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] ${tone}`}>{children}</span>;
}

const STATE_CHIP = {
  done: ["Done", "border-emerald-300 bg-emerald-50 text-emerald-800"],
  current: ["Next", "border-foreground bg-foreground text-background"],
  stale: ["Out of date", "border-amber-400 bg-amber-50 text-amber-900"],
  upcoming: ["Not yet", "border-border bg-muted text-muted-foreground"],
};

/**
 * One step as a single clickable row: its name and state. The step itself (what went in, what it did, what came out,
 * and the exact request and reply behind it) opens in a modal.
 */
function Panel({ step, state, did, busy, open, onOpenChange, details, children, inline = false }) {
  const n = STEPS.indexOf(step) + 1;
  const tone = state === "current" ? "border-foreground/40" : state === "stale" ? "border-amber-300" : "border-border";
  const [chip, chipTone] = STATE_CHIP[state] || STATE_CHIP.upcoming;
  // Step 1 is shown on the page itself, not in a modal: it is what a Scenario opens on.
  if (inline) return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="text-sm font-medium text-foreground">{n}. {STEP_LABELS[step]}</h2>
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-700" />}
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">{did}</p>
      </div>
      {state === "stale" && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">Out of date: an earlier step changed. Redo this step.</p>}
      <div className="min-w-0 space-y-3">{children}</div>
    </section>
  );
  return (
    <section>
      <button type="button" onClick={() => onOpenChange(true)} className={`flex w-full items-center gap-2 rounded-lg border bg-card px-4 py-2.5 text-left hover:bg-muted/50 ${tone} ${state === "upcoming" ? "opacity-60" : ""}`}>
        <span className="text-sm font-medium text-foreground">{n}. {STEP_LABELS[step]}</span>
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-700" />}
        <span className="ml-auto"><Chip tone={chipTone}>{chip}</Chip></span>
      </button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">{n}. {STEP_LABELS[step]} <Chip tone={chipTone}>{chip}</Chip></DialogTitle>
            <DialogDescription className="text-xs">{did}</DialogDescription>
          </DialogHeader>
          {state === "stale" && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">Out of date: an earlier step changed. Redo this step.</p>}
          <div className="min-w-0 space-y-3">
            {children}
            {details?.request != null && (
              <details className="rounded-md border border-border bg-muted/30 text-xs">
                <summary className="cursor-pointer px-3 py-1.5 text-muted-foreground">Show details: the exact request and reply</summary>
                <div className="space-y-2 border-t border-border p-3">
                  <p className="font-medium text-foreground">Sent to Claude</p>
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">{details.request || "(nothing was sent)"}</pre>
                  <p className="font-medium text-foreground">Reply</p>
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">{details.reply}</pre>
                </div>
              </details>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function RunRow({ run, brands }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(null);
  const hits = brands.filter((b) => run.brands?.[b.id]?.named);
  // The company's own name gets its own pill, in yellow, so it is found at a glance.
  const own = hits.filter((b) => b.is_own).map((b) => b.name);
  const named = hits.filter((b) => !b.is_own).map((b) => b.name);
  const toggle = async () => {
    setOpen((v) => !v);
    if (!detail && run.status === "ok") setDetail(await loadRunDetail(run.id).catch(() => ({ answer: "The answer could not be loaded." })));
  };
  if (run.status !== "ok") {
    return (
      <li className="rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs">
        <span className="font-medium text-destructive">Run {run.run_no} failed</span> after {run.attempts} {run.attempts === 1 ? "try" : "tries"}: {String(run.error || "no result").replace(/\.+$/, "")}. Not charged.
      </li>
    );
  }
  return (
    <li className="rounded-md border border-border px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-foreground">Run {run.run_no}</span>
        <span className="tabular-nums text-muted-foreground">{run.seconds}s · ${Number(run.cost).toFixed(3)}{run.attempts > 1 ? " · second try" : ""}</span>
        {!run.searched && <Chip>No search</Chip>}
        {own.length > 0 && <Chip tone="border-yellow-300 bg-yellow-100 font-medium text-yellow-900">Named: {own.join(", ")}</Chip>}
        {named.length > 0 && <Chip tone="border-sky-300 bg-sky-50 text-sky-800">{own.length > 0 ? "Also named" : "Named"}: {named.join(", ")}</Chip>}
        <button type="button" onClick={toggle} className="ml-auto text-muted-foreground underline underline-offset-2 hover:text-foreground">{open ? "Hide answer" : "Show answer"}</button>
      </div>
      {run.fan_out.length > 0 && (
        <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 font-mono text-[11px] text-foreground">
          {run.fan_out.map((q, i) => <li key={i}>{q}</li>)}
        </ol>
      )}
      <p className="mt-1.5 text-muted-foreground">
        Cited: {[...new Set(run.cited.map(domainOf))].join(", ") || "nothing"} · Found on {new Set(run.search_results.map(domainOf)).size} {new Set(run.search_results.map(domainOf)).size === 1 ? "site" : "sites"}
        {run.own_cited_urls.length > 0 ? ` · Own pages cited: ${run.own_cited_urls.join(", ")}` : ""}
      </p>
      {open && <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-2 text-[11px] text-foreground">{detail ? detail.answer : "Loading…"}</pre>}
    </li>
  );
}

/** True while a Run of the Scenario is open: a Run never changes under way, so nothing it is built from can be edited. */
const scenarioRunsOpen = (data) => (data?.scenarioRuns || []).some((r) => r.status === "running");
const OPEN_RUN = "A Run of this Scenario is open. Continue it or end it in step 4 first.";

const EMPTY_INPUTS = { description: "", intent: "", comments: "" };
const sameInputs = (a, b) => Object.keys(EMPTY_INPUTS).every((k) => String(a[k] || "").trim() === String(b[k] || "").trim());
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const EARLIER_FORMAT = "This Scenario was written in an earlier format. Its Runs and results are kept. To use it in the new flow, confirm the Situation below: personas and prompts are then written new, and the next Run is a new Baseline.";

/** The three inputs of step 1: the Situation in the user's own words, the Intent, and optional comments. */
function SituationInputs({ value, onChange, disabled, idPrefix }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  return (
    <div className="space-y-3">
      <div>
        <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-situation`}>Situation <span className="font-normal text-muted-foreground">· the person and the moment, in your own words</span></label>
        <Textarea id={`${idPrefix}-situation`} className="mt-1 min-h-[55px]" rows={2} value={value.description} disabled={disabled} onChange={(e) => set("description", e.target.value)} placeholder="For example: the founder and CEO of a three-person B2B software company has spent three weeks emailing investors and got no replies. She wants to raise a seed round in the next three months." />
        {thinSituation(value.description) && <p className="mt-1 text-xs text-amber-800">{THIN_WARNING}</p>}
      </div>
      <fieldset>
        <legend className="text-xs font-medium text-foreground">Intent <span className="font-normal text-muted-foreground">· what they want from ChatGPT right now. It decides what every prompt asks for.</span></legend>
        <div className="mt-1 grid grid-cols-3 gap-2">
          {Object.entries(INTENTS).map(([k, it]) => (
            <label key={k} title={`“${it.ask}”`} className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-xs ${value.intent === k ? "border-foreground" : "border-border"}`}>
              <input type="radio" name={`${idPrefix}-intent`} checked={value.intent === k} disabled={disabled} onChange={() => set("intent", k)} />
              <span className="font-medium text-foreground">{it.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label className="text-xs font-medium text-foreground" htmlFor={`${idPrefix}-comments`}>Additional comments <span className="font-normal text-muted-foreground">· optional; passed as extra context to the personas and the prompts</span></label>
        <input id={`${idPrefix}-comments`} className={`${inputClass} mt-1 h-9 w-full text-sm`} value={value.comments} disabled={disabled} onChange={(e) => set("comments", e.target.value)} />
      </div>
    </div>
  );
}

/**
 * Step 1 for a new Scenario: write the Situation and choose the Intent, get a suggested name and the Situations of
 * this company that are close to it, then choose: open a close one, or create this one anyway.
 */
function NewSituation({ companyId, working, guard, busy, onCreated, onOpen, extra, target = null }) {
  const [input, setInput] = useState(EMPTY_INPUTS);
  const [written, setWritten] = useState(null); // what the AI wrote for the spot on the scale: { aim, record, moved, levers, why, … }
  const [checked, setChecked] = useState(null); // { name, matches, input }: the check, and the inputs it was made for
  const [name, setName] = useState("");
  const current = checked && sameInputs(checked.input, input) ? checked : null;
  const ready = Boolean(input.description.trim()) && Boolean(INTENTS[input.intent]);

  const check = () => guard("check", async () => {
    const out = await checkSituation(companyId, input);
    setChecked({ ...out, input });
    // The name is the person and the moment only: the code (F003) and the Intent are shown beside it.
    setName(scenarioName({ name: out.name }));
  });

  // A Scenario aimed at a spot on the scale: the AI writes the Situation and the Intent from the two neighbors.
  const between = () => guard("between", async () => {
    const out = await writeBetween(companyId, target);
    setWritten(out);
    setInput({ description: out.description, intent: out.intent, comments: "" });
    setChecked(null);
  });

  // `to`: after saving, run every step on its own up to the Results ("topics") or the Actions ("push").
  const save = (to = "") => guard("create", async () => {
    if (!name.trim()) throw new Error("Give the Situation a name first.");
    onCreated(await createSituation(companyId, { situation: input, title: name, scale: written?.record || null }), to);
  });

  return (
    <div className="space-y-4">
      {target != null && (
        <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-foreground">
              <span className="font-medium">Aimed at about {target}% of answers naming the company.</span>{" "}
              {written ? <>Between {written.aim.lower.code} ({written.aim.lower.pct}%) and {written.aim.upper.code} ({written.aim.upper.pct}%).</> : "The AI writes the Situation and the Intent from the two Scenarios on either side of this spot, moving one thing at a time."}
            </p>
            <Button type="button" size="sm" className="ml-auto" variant={written ? "outline" : "default"} disabled={working} onClick={between}>
              {busy === "between" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}{written ? "Write it again" : "Write the Situation for this spot"}
            </Button>
          </div>
          {written && (
            <>
              {written.moved.length > 0 && (
                <div>
                  <p className="font-medium text-foreground">What was moved</p>
                  <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-muted-foreground">{written.moved.map((m) => <li key={m}>{m}</li>)}</ul>
                </div>
              )}
              {written.why && <p className="text-muted-foreground">{written.why}</p>}
              {written.intentFixed && <p className="text-amber-800">The AI chose an Intent outside the two neighbors&apos;; the nearer neighbor&apos;s Intent was used instead.</p>}
              {written.levers.length > 0 && (
                <details className="rounded-md border border-border bg-background">
                  <summary className="cursor-pointer px-3 py-1.5 text-muted-foreground">What differs between {written.aim.lower.code} and {written.aim.upper.code} ({written.levers.length})</summary>
                  <table className="w-full border-t border-border text-left">
                    <thead><tr className="text-muted-foreground"><th className="px-3 py-1 font-normal">Lever</th><th className="px-3 py-1 font-normal">{written.aim.lower.code} ({written.aim.lower.pct}%)</th><th className="px-3 py-1 font-normal">{written.aim.upper.code} ({written.aim.upper.pct}%)</th></tr></thead>
                    <tbody>{written.levers.map((l) => <tr key={l.lever} className="border-t border-border align-top"><td className="px-3 py-1 text-foreground">{l.lever}</td><td className="px-3 py-1 text-muted-foreground">{l.lower || "—"}</td><td className="px-3 py-1 text-muted-foreground">{l.upper || "—"}</td></tr>)}</tbody>
                  </table>
                </details>
              )}
              <p className="text-muted-foreground">Edit the Situation below if you want, then name it. The two neighbors will show as close ones: that is expected, create this one anyway. The spot is an aim; the Run decides where it lands.</p>
            </>
          )}
        </div>
      )}
      <SituationInputs idPrefix="fo-new" value={input} onChange={setInput} disabled={working} />

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant={current ? "outline" : "default"} disabled={working || !ready} onClick={check}>
          {busy === "check" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}{current ? "Check again" : "Name it and look for close ones"}
        </Button>
        {!ready && <span className="text-xs text-muted-foreground">Write the Situation and choose the Intent first.</span>}
        {checked && !current && <span className="text-xs text-amber-800">The Situation changed since the check. Check again.</span>}
        {extra}
      </div>

      {current && (
        <div className="space-y-3 rounded-md border border-border p-3">
          <div>
            <label className="text-xs font-medium text-foreground" htmlFor="fo-name">Name <span className="font-normal text-muted-foreground">· suggested; edit or accept</span></label>
            <input id="fo-name" className={`${inputClass} mt-1 h-9 w-full text-sm`} value={name} disabled={working} onChange={(e) => setName(e.target.value)} />
          </div>
          {current.conflict && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900"><span className="font-medium">The Situation and the Intent pull apart.</span> {current.conflict} The Situation should say who the person is and what moment they are in; the Intent alone decides what they ask.</p>}
          {current.matches.length === 0 ? (
            <p className="text-xs text-emerald-800">Nothing in this company&apos;s Situations is close to this one.</p>
          ) : (
            <div className="space-y-2 rounded-md bg-amber-50 p-3 text-xs">
              <p className="text-amber-900">{current.matches.length === 1 ? "One Situation of this company is" : `${current.matches.length} Situations of this company are`} close to this one. Running an existing Scenario again is how you check it over time: open it, or create this one anyway.</p>
              {current.matches.map((m) => (
                <div key={m.id} className="flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-background px-3 py-2">
                  <span className="font-medium text-foreground">{m.code} · {cleanName(m.title) || "(no name)"}</span>
                  <span className="min-w-0 basis-full text-muted-foreground md:flex-1 md:basis-0">{m.why}</span>
                  <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => onOpen(m.id)}>Open this one</Button>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={working || !name.trim()} onClick={() => save()}>
              {busy === "create" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}{current.matches.length ? "Create this one anyway" : "Save to the bank"}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={working || !name.trim()} onClick={() => save("topics")}><FastForward className="mr-1.5 h-3.5 w-3.5" />Save and Run all (to 5)</Button>
            <Button type="button" size="sm" variant="outline" disabled={working || !name.trim()} onClick={() => save("push")}><FastForward className="mr-1.5 h-3.5 w-3.5" />Save and Run all (to 6)</Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function FanOut() {
  const { companyId } = useParams();
  const [params, setParams] = useSearchParams();
  const sParam = params.get("s") || "";
  const isNew = sParam === "new"; // "Add New": the form of a new Scenario
  const currentId = isNew ? "" : sParam;
  const [situations, setSituations] = useState([]);
  const [map, setMap] = useState({ pillars: [], groups: [], ownNames: [], allNames: [], brands: [], ignored: [] });
  const [pickedRun, setPickedRun] = useState("");
  // Moves when the page has asked Gemini for a Run by itself, so the Gemini card reads the result again.
  const [geminiTick, setGeminiTick] = useState(0);
  // Moves when an engine was asked from its own card: the % Named chart reads the engines' shares again.
  const [chartTick, setChartTick] = useState(0);
  // The engines the next Run asks (step 4): every one unless unticked.
  const [runEngines, setRunEngines] = useState(() => [...RUN_ENGINES]);
  const scenarioKey = params.get("s") || "";
  // Another Scenario starts with every engine ticked again.
  useEffect(() => { setRunEngines([...RUN_ENGINES]); }, [scenarioKey]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [input, setInput] = useState(EMPTY_INPUTS);
  const [title, setTitle] = useState("");
  const [personaEdit, setPersonaEdit] = useState({}); // persona key -> its text as edited
  const [promptEdit, setPromptEdit] = useState({});
  const [adding, setAdding] = useState(null); // { persona, text }: the user's own prompt being written
  const [progress, setProgress] = useState("");
  const [score, setScore] = useState(null);
  const [actions, setActions] = useState([]); // the company's list of actions, from every Scenario
  const [analysis, setAnalysis] = useState("");
  const [actionsWork, setActionsWork] = useState({ progress: "", missing: [], note: "" }); // step 6: working out the actions
  const passRef = useRef(null); // the pass the "Diagnose" buttons of step 5 belong to: { id, cost, runId }
  const [lastRun, setLastRun] = useState({}); // situation id -> when it was last run
  const [keywordsOpen, setKeywordsOpen] = useState(false); // "Keywords to promote" is collapsed until asked for
  const [scale, setScale] = useState({ data: null, error: "" }); // every Scenario by % Named in its latest finished Run
  const atParam = sParam === "new" ? snapTarget(params.get("at")) : null; // the spot on the scale a new Scenario is aimed at
  const [reminderDays, setReminderDays] = useState(30);
  const stopRef = useRef(false);
  const [modal, setModal] = useState(""); // the step open in the modal
  const [missing, setMissing] = useState(""); // a Scenario id in the address that does not exist (deleted)

  const shownRef = useRef("");
  shownRef.current = currentId;

  // The scale is read whenever the landing is shown: a Run finished since moves its Scenario.
  const onLanding = !sParam;
  useEffect(() => {
    if (!onLanding) return undefined;
    let live = true;
    loadScale(companyId).then((d) => live && setScale({ data: d, error: "" })).catch((err) => live && setScale((s) => ({ data: s.data, error: err?.message || "Try again." })));
    return () => { live = false; };
  }, [companyId, onLanding]);

  const guard = useCallback(async (label, fn) => {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (err) {
      setError(err?.message || "Something went wrong");
    } finally {
      setBusy("");
    }
  }, []);

  const reloadList = useCallback(async () => setSituations(await listSituations(companyId)), [companyId]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.all([listSituations(companyId), loadContentMap(companyId)])
      .then(([list, m]) => { if (live) { setSituations(list); setMap(m); } })
      .then(() => loadActions(companyId).then((rows) => live && setActions(rows)).catch(() => null))
      .then(() => Promise.all([lastRuns(companyId), loadEngineSettings()]).then(([last, st]) => { if (live) { setLastRun(last); setReminderDays(st.reminder_days); } }).catch(() => null))
      .catch((err) => live && setError(err?.message || "Could not load"))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [companyId]);

  const show = useCallback((loaded) => {
    setData(loaded);
    setInput(situationInputs(loaded.situation));
    setTitle(cleanName(loaded.situation.title));
    setPersonaEdit(Object.fromEntries(personasOf(loaded.situation).map((p) => [p.key, p.text])));
    setPromptEdit({});
    setAdding(null);
    setCheckFailed(false);
  }, []);

  const open = useCallback(async (id) => {
    if (!id) return setData(null);
    const loaded = await loadSituation(id);
    // Data that arrives after the user moved to another Scenario is dropped.
    if (shownRef.current !== id) return;
    if (!loaded.situation) { setMissing(id); return setData(null); }
    show(loaded);
  }, [show]);

  useEffect(() => {
    setPickedRun("");
    open(currentId).catch((err) => setError(err?.message || "Could not load the situation"));
  }, [currentId, open]);

  const refreshScore = useCallback(async (id) => {
    if (!id) return setScore(null);
    const out = await loadScore(companyId, id);
    // A score that arrives after the user moved to another Scenario is dropped.
    if (shownRef.current === id) setScore(out);
    return out;
  }, [companyId]);

  useEffect(() => {
    setScore(null);
    if (!currentId) return;
    refreshScore(currentId).catch((err) => setError(err?.message || "Could not calculate the score"));
  }, [currentId, refreshScore, companyId]);

  const situation = data?.situation || null;
  const prompts = useMemo(() => data?.prompts || [], [data]);
  const scenarioRuns = useMemo(() => data?.scenarioRuns || [], [data]);
  // The Run on the page is the latest one: its captures feed the list in step 4 and the results in step 5.
  const latestRun = scenarioRuns[scenarioRuns.length - 1] || null;
  const openRun = latestRun?.status === "running" ? latestRun : null;
  const runs = useMemo(() => (latestRun ? (data?.runs || []).filter((r) => r.scenario_run_id === latestRun.id) : []), [data, latestRun]);
  const results = useMemo(() => data?.results || [], [data]);
  // The Run the Scenario is read, diagnosed and acted on: the latest full Run. A mini run (every prompt once) is
  // shown when picked and drives nothing: not the reading, not the actions.
  const scoredRun = latestFullRun(score?.runs);
  // The Run on screen in the cards that show one Run's answers (Gemini, keywords, discovered brands): the picked
  // one, else the latest full Run, else a mini run when there is nothing else yet.
  const viewRun = score?.runs?.find((r) => r.id === pickedRun) || scoredRun || (score?.runs?.length ? score.runs[score.runs.length - 1] : null);
  // Read: the pages behind the latest Run's results have been read and the estimates written.
  const read = Boolean(scoredRun) && scoredRun.prompts.some((p) => results.some((r) => r.scenario_run_id === scoredRun.id && r.prompt_id === p.promptId && readingCurrent(r, p)));
  const myActions = useMemo(() => actions.filter((a) => (a.evidence || []).some((e) => e.situation_id === situation?.id)), [actions, situation?.id]);
  const okRuns = runs.filter((r) => r.status === "ok").length;
  // A Scenario is in the new format once its Situation has an Intent; an older one keeps its Runs and results.
  const newFormat = isNewFormat(situation);
  const personas = useMemo(() => personasOf(situation), [situation]);
  const personasDone = personasComplete(situation);
  const personasFrozen = Boolean(situation?.persona_confirmed_at);
  const frozen = Boolean(situation?.prompts_confirmed_at);
  const runOpen = scenarioRunsOpen(data);
  const has = useMemo(() => ({ persona: personas.length > 0, prompts: prompts.length > 0, run: runs.length > 0 || scenarioRuns.some((r) => r.status !== "running" && asksChatgpt(r)), topics: results.length > 0, push: results.length > 0 }), [personas, prompts, runs, results, scenarioRuns]);

  const states = useMemo(() => {
    const done = {
      describe: Boolean(situation),
      persona: has.persona,
      prompts: has.prompts,
      run: okRuns > 0 || scenarioRuns.some((r) => r.status !== "running" && !asksChatgpt(r)),
      topics: read,
      push: myActions.length > 0,
    };
    const staleAt = situation?.stale_from ? STEPS.indexOf(situation.stale_from) : -1;
    const out = {};
    let currentSet = false;
    STEPS.forEach((step, i) => {
      const stale = staleAt !== -1 && i >= staleAt && done[step];
      if (stale) out[step] = "stale";
      else if (done[step]) out[step] = "done";
      else if (!currentSet) { out[step] = "current"; currentSet = true; }
      else out[step] = "upcoming";
    });
    return out;
  }, [situation, has, okRuns, read, myActions]);

  useEffect(() => setModal(""), [situation?.id]);
  const panel = (step) => ({ step, state: states[step], open: modal === step, onOpenChange: (v) => setModal(v ? step : "") });

  const patchSituation = async (patch) => {
    const next = await updateSituation(situation.id, patch);
    setData((d) => ({ ...d, situation: next }));
    return next;
  };

  /* Step 1: the Situation */
  const inputsDirty = Boolean(situation) && (!sameInputs(input, situationInputs(situation)) || cleanName(title) !== cleanName(situation.title));
  const inputsReady = Boolean(input.description.trim()) && Boolean(INTENTS[input.intent]);

  // Saves the three inputs. For an earlier-format Scenario this is the move to the new flow: personas and prompts
  // are then written new, and the next Run is a new Baseline. Its Runs and results stay.
  const persistInputs = async () => {
    if (runOpen) throw new Error(OPEN_RUN);
    if (!input.description.trim()) throw new Error("Write the Situation first.");
    if (!INTENTS[input.intent]) throw new Error("Choose the Intent first.");
    const converting = !newFormat;
    const changed = converting || !sameInputs(input, situationInputs(situation));
    // Personas are written without the Intent, so a change of Intent alone leaves them as they are: only the
    // prompts, and everything after them, go out of date.
    const before = situationInputs(situation);
    const textChanged = converting || ["description", "comments"].some((k) => String(input[k] || "").trim() !== String(before[k] || "").trim());
    if (converting && scenarioRuns.length && !window.confirm("This moves the Scenario to the new flow. Its Runs and results stay stored, but the personas and prompts are written new and the next Run is a new Baseline. Go on?")) return false;
    const saved = await patchSituation({
      ...situationRow(input),
      // The name carries neither the number nor the Intent: both are shown beside it.
      title: cleanName(title).slice(0, 160),
      // A changed Situation (or Intent) makes the personas, and everything after them, out of date.
      stale_from: textChanged ? staleAfter("describe", has) : changed ? (situation.stale_from === "persona" ? "persona" : staleAfter("persona", has) || situation.stale_from) : situation.stale_from,
      ...(textChanged ? { persona_confirmed_at: null } : {}),
      ...(changed ? { prompts_confirmed_at: null, baseline_run_id: null } : {}),
      // The new flow asks 18 prompts, so a converted Scenario starts from the new default of runs per prompt.
      ...(converting ? { runs: 5 } : {}),
    });
    setTitle(cleanName(saved.title));
    setInput(situationInputs(saved));
    await reloadList();
    return true;
  };
  const saveInputs = () => guard("describe", persistInputs);

  // Runs stay stored when what produced them changes, but they stop counting: say so before it happens.
  const okToReset = (what) => scenarioRuns.length === 0 || window.confirm(`${what} The runs you already have stay stored, but they no longer count: the next Run is a new Baseline. Go on?`);

  /* Step 2: the six personas */
  const textOfPersona = (key) => String(personaEdit[key] ?? "").replace(/\s+/g, " ").trim();
  const personaDirty = newFormat && PERSONAS.some((p) => textOfPersona(p.key) !== (personas.find((x) => x.key === p.key)?.text || ""));

  // All six, or with `only` one of them. Edits to the other personas are kept on the page.
  const doPersonas = (only = "") => guard(only ? `persona-${only}` : "persona", async () => {
    if (runOpen) throw new Error(OPEN_RUN);
    if (has.prompts && !okToReset(only ? "Writing a persona again makes the prompts out of date." : "Writing the personas again makes the prompts out of date.")) return;
    const out = await writePersonas(companyId, situation.id, only);
    setData((d) => ({ ...d, situation: out.situation }));
    const fresh = Object.fromEntries(personasOf(out.situation).map((p) => [p.key, p.text]));
    setPersonaEdit((e) => (only ? { ...e, [only]: fresh[only] } : fresh));
    if (out.failed?.length) throw new Error(`Not written: ${out.failed.join(", ")}. The others are saved. Write ${out.failed.length === 1 ? "that one" : "those"} again.`);
  });

  const confirmPersonas = () => guard("persona-edit", async () => {
    if (runOpen && personaDirty) throw new Error(OPEN_RUN);
    const next = PERSONAS.map((p) => ({ key: p.key, text: textOfPersona(p.key) }));
    const empty = next.filter((p) => !p.text).map((p) => PERSONA_BY_KEY[p.key].label);
    if (empty.length) throw new Error(`Each persona needs its definition. Still empty: ${empty.join(", ")}.`);
    const named = next.filter((p) => promptIssues(p.text, map.allNames).block.length).map((p) => PERSONA_BY_KEY[p.key].label);
    if (named.length) throw new Error(`The personas are brand-blind: none of them knows any company exists. Remove the company names from: ${named.join(", ")}.`);
    if (personaDirty && has.prompts && !okToReset("Changing a persona makes the prompts out of date.")) return;
    await patchSituation({
      personas: next,
      persona_confirmed_at: new Date().toISOString(),
      // Prompts written from the earlier personas are out of date.
      ...(personaDirty ? { stale_from: staleAfter("persona", has) || situation.stale_from, prompts_confirmed_at: null, baseline_run_id: null } : situation.stale_from === "persona" ? { stale_from: staleAfter("persona", has) } : {}),
    });
  });

  const unlockPersonas = () => guard("persona-edit", async () => {
    if (runOpen) throw new Error(OPEN_RUN);
    await patchSituation({ persona_confirmed_at: null });
  });

  /* Step 3: the prompts */
  const textOf = (p) => promptEdit[p.id] ?? p.prompt;
  const issues = useMemo(() => Object.fromEntries(prompts.map((p) => [p.id, promptIssues(promptEdit[p.id] ?? p.prompt, map.allNames)])), [prompts, promptEdit, map.allNames]);
  const blocked = prompts.some((p) => issues[p.id]?.block.length);
  const unsaved = prompts.some((p) => textOf(p).trim() !== p.prompt);
  const promptsHaveRuns = scenarioRuns.length > 0;
  const locked = frozen || runOpen; // v1 Scenarios are never frozen, but an open Run locks their prompts too
  // Prompts written from the personas, and prompts of an earlier format (kept, read-only, until the prompts are written).
  const personaPrompts = useMemo(() => prompts.filter((p) => PERSONA_BY_KEY[p.persona]), [prompts]);
  const earlierPrompts = useMemo(() => prompts.filter((p) => !PERSONA_BY_KEY[p.persona]), [prompts]);
  // Every persona needs at least one prompt: a Run on part of the personas would not compare with any other.
  const lackingPersonas = PERSONAS.filter((p) => !personaPrompts.some((x) => x.persona === p.key)).map((p) => p.label);
  const canFreeze = personaPrompts.length > 0 && earlierPrompts.length === 0 && lackingPersonas.length === 0;

  const doPrompts = () => guard("prompts", async () => {
    if (!okToReset("Writing the prompts again replaces them.")) return;
    const out = await writePrompts(companyId, situation.id);
    await open(situation.id);
    if (out?.failed?.length) throw new Error(`Not written: the prompts of ${out.failed.join(", ")}. The others are saved. Writing the prompts again writes all six personas again.`);
  });

  const hasRunsOf = (p) => runs.some((r) => r.prompt_id === p.id) || scenarioRuns.some((r) => (r.prompt_ids || []).includes(p.id));
  const okToReplace = (p, what) => !hasRunsOf(p) || window.confirm(`${promptLabel(p, prompts)} already has runs. ${what} Its runs stay stored, but they no longer count for this Scenario. Go on?`);

  const redoPrompt = (p) => guard(`prompt-${p.id}`, async () => {
    if (!okToReplace(p, "Regenerating replaces it.")) return;
    await writePrompts(companyId, situation.id, p.id);
    await open(situation.id);
  });

  const savePromptEdit = (p) => guard("prompt-edit", async () => {
    const text = textOf(p).trim();
    const revert = () => setPromptEdit((s) => ({ ...s, [p.id]: undefined }));
    if (!text) return revert(); // an emptied box goes back to the saved prompt; Delete removes one
    if (text === p.prompt) return;
    if (!okToReplace(p, "A new wording replaces it.")) return revert();
    if (text.length > PROMPT_MAX) throw new Error(`${promptLabel(p, prompts)} is ${text.length.toLocaleString("en-US")} characters; the engine takes ${PROMPT_MAX.toLocaleString("en-US")} at most.`);
    await savePromptText(p, text);
    await updateSituation(situation.id, { stale_from: staleAfter("prompts", has) || situation.stale_from, baseline_run_id: null, details: unchecked() });
    await open(situation.id);
  });

  const dropPrompt = (p) => guard("prompt-edit", async () => {
    if (!okToReplace(p, "Deleting takes it out of the Scenario.")) return;
    await removePrompt(p);
    await updateSituation(situation.id, { stale_from: staleAfter("prompts", has) || situation.stale_from, baseline_run_id: null, details: unchecked() });
    await open(situation.id);
  });

  const saveOwnPrompt = () => guard("prompt-edit", async () => {
    const text = String(adding?.text || "").trim();
    const found = promptIssues(text, map.allNames);
    if (found.block.length) throw new Error(found.block[0]);
    // Placed after its persona's three; the order on the page comes from the persona, not from this number.
    await addPrompt(situation, adding.persona, text, PERSONAS.findIndex((p) => p.key === adding.persona) * 3 + 2);
    await updateSituation(situation.id, { stale_from: staleAfter("prompts", has) || situation.stale_from, baseline_run_id: null, details: unchecked() });
    await open(situation.id);
  });

  // The check before freezing is tied to the prompts it read: any edit, addition or deletion clears it.
  const unchecked = () => ({ ...(situation.details || {}), review: null });
  // A check counts only for the prompts it read: a different set of prompts (edited in another tab, say) is unchecked.
  const reviewed = situation?.details?.review || null;
  const checked = reviewed && (reviewed.prompts || []).join() === prompts.map((p) => p.id).sort().join() ? reviewed : null;
  // The check is advice, never a block: if it cannot run, the next click freezes without it.
  const [checkFailed, setCheckFailed] = useState(false);
  const flags = checked?.flags || [];

  const confirmPrompts = () => guard("prompt-check", async () => {
    if (!checked && !checkFailed) {
      // First click: a reader who sees only the prompts checks them. Flags are shown; the second click freezes.
      let out;
      try {
        out = await reviewPrompts(companyId, situation.id);
      } catch (err) {
        setCheckFailed(true);
        throw new Error(`The check could not run (${err?.message || "no reply"}). Click again to freeze the prompts without it.`);
      }
      setData((d) => ({ ...d, situation: out.situation }));
      if (out.flags.length) return;
    }
    setCheckFailed(false);
    await patchSituation({ prompts_confirmed_at: new Date().toISOString(), stale_from: situation.stale_from === "prompts" ? staleAfter("prompts", has) : situation.stale_from });
  });

  const unlockPrompts = () => guard("prompt-edit", async () => {
    if (runOpen) throw new Error(OPEN_RUN);
    if (promptsHaveRuns && !window.confirm("The prompts are frozen so that every Run asks the same thing. If you edit them, the comparison resets and the next Run is a new Baseline. Unlock?")) return;
    await patchSituation({ prompts_confirmed_at: null, baseline_run_id: null });
  });

  /* Step 4: the Run */
  const needsConfirm = Number(situation?.version) >= 2 && !frozen;
  const hasBaseline = Boolean(situation?.baseline_run_id) && scenarioRuns.some((r) => r.id === situation.baseline_run_id);
  // An open Run asks the prompts it was started with.
  const runPrompts = useMemo(() => (openRun ? (openRun.prompt_ids || []).map((id) => ({ id })) : prompts), [openRun, prompts]);
  const perPrompt = openRun ? openRun.runs_per_prompt : situation?.runs || 5;
  const plan = useMemo(() => planRuns(runPrompts, perPrompt, openRun ? runs : []), [runPrompts, perPrompt, openRun, runs]);
  const callsLeft = plan.reduce((a, s) => a + s.length, 0);

  const endRun = async (run, stopped) => {
    setProgress("Closing the Run and recording its cost…");
    const out = await finishRun(companyId, run.id, stopped);
    await open(situation.id);
    if (out.removed) {
      setScore(null);
      await refreshScore(situation.id);
      throw new Error("Nothing came back from ChatGPT in this Run, so it was removed. Nothing was charged. Try again in a few minutes.");
    }
    // Labeling is its own step: if it is slow or fails, the Run is still closed and scored, and "Label them" finishes the job.
    setProgress("Labeling how each brand is named (Recommended, Listed or Qualified)…");
    await labelRun(companyId, run.id).catch(() => null);
    await refreshScore(situation.id);
    setProgress("");
    // Step 5 follows on its own: the pages behind each prompt's result are read. Not for a mini run: one answer a
    // prompt is a quick look at who is named, with nothing to read into.
    if (run.mini) { setPickedRun(run.id); return; }
    // A full Run just ended: it is the one on screen, whatever Run was picked before (a mini run, an older Run).
    setPickedRun("");
    await analyze(run.id);
  };

  // Every Run asks Gemini too, once ChatGPT's part is closed and read (CEO, 2026-12-26). Never fatal to the Run:
  // what Gemini did not answer stays behind "Continue" in its card.
  const geminiAfter = async (run, say) => {
    const runId = run.id;
    // Only the engines this Run was started with (every one, for a Run made before they could be picked).
    const picked = enginesOf(run);
    // True when an engine stopped on an error: a Run that stands on its engines alone is then left open.
    let broke = false;
    if (picked.includes("gemini")) try {
      await askGemini(companyId, runId, { onStatus: (s) => say(geminiProgress(s)), stopped: () => stopRef.current });
    } catch (err) {
      broke = true;
      setError(asksChatgpt(run) ? `Gemini stopped: ${err?.message || "unknown error"}. The Run itself is complete; continue Gemini from its card.` : `Gemini stopped: ${err?.message || "unknown error"}. The Run is still open: continue it in step 4, or end it there with the answers it has.`);
    } finally {
      setGeminiTick((n) => n + 1);
    }
    // Then Google AI Mode, the third engine (CEO, 2026-12-28): answers only. Never fatal to the Run either: what
    // it did not answer stays behind "Continue" in its card.
    if (stopRef.current || !picked.includes("ai_mode")) return broke;
    try {
      await askEngine(companyId, runId, "ai_mode", { onStatus: (s) => say(engineProgress(s)), stopped: () => stopRef.current });
    } catch (err) {
      broke = true;
      setError(asksChatgpt(run) ? `Google AI Mode stopped: ${err?.message || "unknown error"}. The Run itself is complete; continue from its card.` : `Google AI Mode stopped: ${err?.message || "unknown error"}. The Run is still open: continue it in step 4, or end it there with the answers it has.`);
    } finally {
      setGeminiTick((n) => n + 1);
    }
    return broke;
  };

  // Closes a Run and then asks Gemini. Reading the results can fail after the Run is closed and paid: Gemini is
  // still asked, and the failure is raised afterwards. A Run that was removed (nothing came back) asks nothing.
  const endThenGemini = async (run, stopped, say, { ask = true } = {}) => {
    // A Run that does not ask ChatGPT: its engines are asked first and it is closed on their answers. Nothing of
    // it is read or diagnosed (the reading is of ChatGPT's answers); it is the Run on screen once it ends.
    if (!asksChatgpt(run)) {
      const broke = ask ? await geminiAfter(run, say) : false;
      // Stopped by hand, or an engine stopped on an error (a timeout, the monthly cap) while the engines were
      // asked: the Run stays open, to continue or to end as it is. It is not closed as complete on a few answers.
      if (ask && (stopRef.current || broke)) return open(situation.id);
      say("Closing the Run…");
      const out = await finishRun(companyId, run.id, stopped);
      await open(situation.id);
      setScore(null);
      await refreshScore(situation.id);
      if (out.removed) throw new Error("Nothing came back from the engines in this Run, so it was removed. Try again in a few minutes.");
      setPickedRun(run.id);
      setGeminiTick((n) => n + 1);
      return undefined;
    }
    let failed = null;
    try {
      await endRun(run, stopped);
    } catch (err) {
      if (/it was removed/.test(err?.message || "")) throw err;
      failed = err;
    }
    if (!stopRef.current) await geminiAfter(run, say);
    if (failed) throw failed;
  };

  // `mini`: a mini run, every prompt once (it only matters when a new Run is started).
  const doRun = (mini = false) => guard("run", async () => {
    stopRef.current = false;
    let run = openRun;
    // An open Run that does not ask ChatGPT has no captures to make: it goes on to its engines.
    let steps = openRun && !asksChatgpt(openRun) ? [] : plan;
    if (!run) {
      const started = await startRun(companyId, situation.id, mini === true, runEngines);
      if (started.capReached) throw new Error(`This Run is estimated at $${Number(started.estCost).toFixed(2)}, which would pass the monthly cap: $${Number(started.monthSpent).toFixed(2)} of $${Number(started.cap).toFixed(2)} is spent. Raise the cap in AEO Playbook › Prompt Tests.`);
      run = started.run;
      steps = asksChatgpt(run) ? planRuns(prompts, run.runs_per_prompt, []) : [];
      setData((d) => ({ ...d, situation: started.situation, scenarioRuns: [...d.scenarioRuns, run] }));
    }
    const total = steps.reduce((a, s) => a + s.length, 0);
    let done = 0;
    for (const calls of steps) {
      if (stopRef.current) break;
      setProgress(`Asking ChatGPT: ${done} of ${total} captures done (run ${calls[0].runNo} of ${run.runs_per_prompt} for each prompt). A capture takes 35 to 60 seconds and ${calls.length} run at a time. Keep this tab open.`);
      const out = await runStep(companyId, run.id, calls);
      if (out.capReached) throw new Error(`The monthly cap is reached: $${Number(out.monthSpent).toFixed(2)} of $${Number(out.cap).toFixed(2)} spent. Raise it in AEO Playbook › Prompt Tests, then continue this Run.`);
      done += calls.length;
      setData(await loadSituation(situation.id));
    }
    // Stopped by hand: the Run stays open, to continue or to end as it is.
    if (stopRef.current) return open(situation.id);
    // Captures that failed are tried once more by "Continue"; the Run closes only when the user ends it or nothing is missing.
    const fresh = await loadSituation(situation.id);
    const missing = asksChatgpt(run) ? planRuns((run.prompt_ids || []).map((id) => ({ id })), run.runs_per_prompt, fresh.runs.filter((r) => r.scenario_run_id === run.id)) : [];
    if (missing.length) {
      setData(fresh);
      await refreshScore(situation.id);
      return;
    }
    await endThenGemini(run, false, setProgress);
  }).finally(() => setProgress(""));

  const closeRun = () => guard("run", async () => {
    if (!asksChatgpt(openRun)) {
      if (!window.confirm("End this Run with the answers its engines have given so far? With none, it is removed.")) return;
      stopRef.current = false;
      await endThenGemini(openRun, true, setProgress, { ask: false });
      return;
    }
    const planned = (openRun.prompt_ids || []).length * openRun.runs_per_prompt;
    if (!window.confirm(okRuns ? `End this Run with ${okRuns} of ${planned} captures? It will be scored on the runs it has. A smaller Run has a wider margin.` : "Nothing has come back in this Run. Remove it?")) return;
    stopRef.current = false;
    await endThenGemini(openRun, true, setProgress);
  }).finally(() => setProgress(""));

  const doLabel = (scenarioRunId) => guard("label", async () => {
    const out = await labelRun(companyId, scenarioRunId);
    await refreshScore(situation.id);
    if (out.labels?.left) throw new Error(`${out.labels.left} mentions could not be labeled. Try again.`);
  });

  // One click each. Tracking a brand scores it in every Run; its mentions are labeled right away so Recommended is complete.
  const doTrack = (name) => guard("track", async () => {
    await trackBrand(companyId, name, map.brands);
    setMap(await loadContentMap(companyId));
    const shown = score?.runs?.find((r) => r.id === pickedRun) || scoredRun;
    await refreshScore(situation.id);
    if (shown && shown.status !== "running") {
      await labelRun(companyId, shown.id).catch(() => null);
      await refreshScore(situation.id);
    }
  });

  // An ignored brand is still shown where it is named, but it no longer decides a prompt's result: the results are counted again.
  const doIgnore = (name) => guard("track", async () => {
    await ignoreBrand(companyId, name);
    setMap(await loadContentMap(companyId));
    await refreshScore(situation.id);
  });

  const doRestore = (name) => guard("track", async () => {
    await restoreBrand(companyId, name);
    setMap(await loadContentMap(companyId));
    await refreshScore(situation.id);
  });

  // A name ChatGPT used for the company itself (a founder, a product) becomes another name of its own brand.
  const doOwn = (name) => guard("track", async () => {
    if (!window.confirm(`Count "${name}" as ${map.brands.find((b) => b.is_own)?.name || "your company"}? Answers that use this name will count as naming you, in every Scenario.`)) return;
    await aliasOwnBrand(companyId, name);
    setMap(await loadContentMap(companyId));
    await refreshScore(situation.id);
  });

  // "Should the company have been named here?": the answer is saved for the persona in this Scenario (every Run),
  // and the outcomes are worked out again on the page from the answers. Nothing is run again.
  const doGate = (persona, verdict, reason = "") => guard("gate", async () => {
    const id = situation.id;
    if (verdict) await saveGate(companyId, id, persona, verdict, reason);
    else await clearGate(id, persona);
    const gates = await loadGates(id);
    if (shownRef.current !== id) return;
    setScore((s) => (s && s.situationId === id ? { ...s, gates, runs: s.runs.map((r) => applyGates(r, gates)) } : s));
  });

  // Mentions the AI left without a label are asked again when the summary is opened, once per Run per visit.
  // The "Label them" notice is then only seen when that retry did not finish the job.
  const retriedRef = useRef(new Set());
  const [labeling, setLabeling] = useState("");
  const shownRun = score?.runs?.find((r) => r.id === pickedRun) || scoredRun;
  useEffect(() => {
    if (!shownRun || !situation || score?.situationId !== situation.id) return;
    if (!shownRun.unlabeled || shownRun.status === "running" || busy || retriedRef.current.has(shownRun.id)) return;
    retriedRef.current.add(shownRun.id);
    const id = situation.id;
    setLabeling(shownRun.id);
    labelRun(companyId, shownRun.id)
      .catch(() => null)
      .then(() => refreshScore(id))
      .catch(() => null)
      .finally(() => setLabeling(""));
  }, [shownRun, situation, score, busy, companyId, refreshScore]);

  /** Steps 1 to 5 of this Scenario, for the Run on the page, as a Markdown file. Nothing is recalculated: it is what the page shows. */
  const downloadReport = () => {
    // The report is of ChatGPT's answers: a Run that did not ask ChatGPT gives the latest full Run's report.
    const run = shownRun?.score?.runs > 0 ? shownRun : scoredRun;
    if (!run) return;
    const company = map.brands.find((b) => b.is_own)?.name || "";
    const text = buildReport({ company, situation, prompts, run, allRuns: score.runs, scenarioRuns, results, actions, ignored: map.ignored || [], points: score.realMove });
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = reportFileName(situation, run, situation.baseline_run_id);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  /* Step 5: the results. The app counts, persona by persona; the AI reads the cited pages and writes the estimate. */
  const analyze = async (runId, { again = false } = {}) => {
    try {
      const fresh = await refreshScore(situation.id);
      const run = fresh?.runs?.find((r) => r.id === runId);
      if (run) {
        // Already read: a saved reading made for the kind of result the prompt has now.
        const now = Object.fromEntries(run.prompts.map((p) => [p.promptId, p]));
        const have = new Set(again ? [] : (await loadSituation(situation.id)).results.filter((r) => r.scenario_run_id === runId && readingCurrent(r, now[r.prompt_id])).map((r) => r.prompt_id));
        // Earlier-format prompts: where the company wins first (its lessons are offered where others are named more).
        // Personas: each is diagnosed rung by rung; the cost of the pass is carried from one to the next (its budget).
        const rank = { works: 0, diagnosis: 1, gap: 3, "": 4 };
        const todo = [...run.prompts].sort((a, b) => rank[readingKind(a)] - rank[readingKind(b)]).filter((p) => !have.has(p.promptId));
        let n = 0;
        // One pass: the server holds every diagnosis of it to one budget.
        const pass = { id: newPassId(), cost: 0 };
        passRef.current = { ...pass, runId };
        for (const p of todo) {
          n += 1;
          if (readingKind(p)) setAnalysis(`${readingKind(p) === "diagnosis" ? "Diagnosing" : "Reading the pages ChatGPT cited for"} ${p.label} (${n} of ${todo.length})…`);
          // One that fails does not stop the others; it can be read again from its own button.
          const out = await analyzePrompt(companyId, runId, p.promptId, pass).catch(() => null);
          if (out?.passCost != null) pass.cost = out.passCost;
        }
        passRef.current = { ...pass, runId };
        setAnalysis("Writing the takeaway…");
        await writeTakeaway(companyId, runId);
      }
    } finally {
      setAnalysis("");
    }
    await open(situation.id);
    await refreshScore(situation.id);
    setActions(await loadActions(companyId).catch(() => actions));
    setLastRun(await lastRuns(companyId).catch(() => lastRun));
  };

  const doAnalyze = () => guard("analyze", async () => {
    const upToDate = (p) => results.some((r) => r.scenario_run_id === scoredRun.id && r.prompt_id === p.promptId && readingCurrent(r, p));
    const stale = (p) => !upToDate(p) && results.some((r) => r.scenario_run_id === scoredRun.id && r.prompt_id === p.promptId);
    const again = scoredRun.prompts.every((p) => upToDate(p) || (!readingKind(p) && !stale(p)));
    if (again && read && !window.confirm("This reads the pages again, as they are now, and writes every estimate again. Actions that came from this Run and are still open are replaced; done ones are kept. Go on?")) return;
    await analyze(scoredRun.id, { again });
  });

  const doRead = (promptId) => guard("analyze", async () => {
    if (results.some((r) => r.prompt_id === promptId && r.scenario_run_id === scoredRun.id) && !window.confirm("This reads the pages again, as they are now. Open actions that came only from this result are replaced; done ones are kept. Go on?")) return;
    try {
      setAnalysis("Reading the pages ChatGPT cited…");
      // The button continues the pass of this Run started in this page, or starts one: the budget holds either way.
      if (passRef.current?.runId !== scoredRun.id) passRef.current = { id: newPassId(), cost: 0, runId: scoredRun.id };
      const out = await analyzePrompt(companyId, scoredRun.id, promptId, passRef.current);
      if (out?.passCost != null) passRef.current = { ...passRef.current, cost: out.passCost };
    } finally {
      setAnalysis("");
    }
    await open(situation.id);
    setActions(await loadActions(companyId).catch(() => actions));
  });

  /* Step 6: the actions of this Scenario, worked out from the readings of its latest Run. */
  /*
   * One pass: every persona whose diagnosis is missing or out of date is diagnosed (checks, pages, the AI reading of
   * each active rung), then the recommendations are worked out and worded. Nothing is captured again: this is also how
   * an existing Scenario is regenerated. The cost of the pass is carried from call to call (its budget) and shown.
   */
  const workActions = async () => {
    // A new pass: its id goes with every call, and the server holds them all to one budget.
    const passObj = { id: newPassId(), cost: 0 };
    let pass = 0;
    const failed = [];
    const money = (x) => `$${Number(x || 0).toFixed(2)}`;
    const say = (progress) => setActionsWork({ progress, missing: [], note: "" });
    say(`Working out the actions of ${situation.code}: checking which personas need a diagnosis…`);
    try {
      const fresh = await refreshScore(situation.id);
      // The latest full Run, as the server takes it: a mini run made since is not diagnosed.
      const run = latestFullRun(fresh?.runs);
      if (run && run.status !== "running") {
        const saved = (await loadSituation(situation.id)).results.filter((r) => r.scenario_run_id === run.id);
        const todo = run.prompts.filter((p) => p.persona && readingKind(p) && !saved.some((r) => r.prompt_id === p.promptId && readingCurrent(r, p)));
        for (const [i, p] of todo.entries()) {
          say(`Diagnosing ${p.label} (${i + 1} of ${todo.length}): checks, pages and the AI reading. Cost so far ${money(pass)}.`);
          try {
            const out = await analyzePrompt(companyId, run.id, p.promptId, { ...passObj, cost: pass });
            if (out?.passCost != null) pass = out.passCost;
          } catch (err) {
            failed.push(`${p.label}${err?.message ? ` (${err.message})` : ""}`);
          }
        }
      }
      say(`Working out the recommendations and wording them. Cost so far ${money(pass)}.`);
      const out = await writeActions(companyId, situation.id, { ...passObj, cost: pass });
      await open(situation.id);
      if (out.missing?.length) return setActionsWork({ progress: "", missing: out.missing, note: failed.length ? `The diagnosis failed for ${failed.join(", ")}. Try again.` : "" });
      if (out.passCost != null) pass = out.passCost;
      if (out.actions) setActions(out.actions);
      setActionsWork({ progress: "", missing: [], note: [
        `This pass cost ${money(pass)} (budget ${money(out.budget || 10)}).`,
        out.over ? `Left out: ${out.overText || "some checks or readings (marked unclear; they make no recommendation)."}` : "",
        failed.length ? `The diagnosis failed for ${failed.join(", ")}: its earlier diagnosis was kept.` : "",
        out.partial ? `These actions are from a Run that was stopped: ${out.partial.answers} of ${out.partial.of} answers.` : "",
        out.unworded || "",
      ].filter(Boolean).join(" ") });
    } catch (err) {
      setActionsWork({ progress: "", missing: [], note: pass ? `This pass cost ${money(pass)} before it stopped.` : "" });
      throw err;
    }
  };
  const doActions = () => guard("actions", workActions);
  useEffect(() => setActionsWork({ progress: "", missing: [], note: "" }), [situation?.id]);

  // Done, Decided, Dismiss, Reopen. A failure is shown in plain words; a reopen that meets an open entry with the same key merges into it.
  // Answers what happened ({ ok, text }) so the entry that was clicked can say it in place: the note and the error of the page sit far above it.
  const changeAction = async (id, patch) => {
    let said = null;
    await guard("action-edit", async () => {
    try {
      if (patch.brief) {
        const made = await makeActionBrief(companyId, id, patch.top);
        if (made.actions) setActions(made.actions);
        const note = made.existed ? "This action already has its brief in AEO Generation." : `Brief made in AEO Generation, under "Fan-Out": ${made.brief?.title || ""} (${made.brief?.pillar || ""}). Read it there, complete it and write the article.${patch.top && !made.existed ? " It is marked for the top of the pipeline: that is pre-selected when you schedule it." : ""}`;
        setActionsWork((w) => ({ ...w, note }));
        said = { ok: true, text: note };
        return;
      }
      if (patch.modify) {
        const made = await makeActionAdditions(companyId, id);
        if (made.actions) setActions(made.actions);
        const n = made.modification?.additions || 0;
        const note = made.existed ? "This action already has its additions in AEO Generation." : `${n} ${n === 1 ? "addition" : "additions"} written for "${made.modification?.title || ""}", in AEO Generation under Modifications. Read them there, change or drop any, then publish them to the site.${(made.refused || []).length ? ` ${made.refused.length} more ${made.refused.length === 1 ? "was" : "were"} left out because ${made.refused.length === 1 ? "it" : "they"} would not only add.` : ""}`;
        setActionsWork((w) => ({ ...w, note }));
        said = { ok: true, text: note };
        return;
      }
      const out = await setActionStatus(companyId, id, patch.status);
      if (out.actions) setActions(out.actions);
      setActionsWork((w) => ({ ...w, note: out.merged ? out.message : w.note }));
    } catch (err) {
      const text = err?.message && !/violates|duplicate key|constraint|relation|syntax/i.test(err.message) ? err.message : patch.brief ? "The brief could not be made. Try again." : patch.modify ? "The additions could not be written. Try again." : "This change could not be saved. Try again.";
      said = { ok: false, text: /failed to fetch|networkerror|load failed/i.test(text) ? "The connection dropped before an answer came back. Reload the page: if the work finished, it shows here." : text };
      throw new Error(said.text);
    }
    });
    return said;
  };

  /*
   * Run all: from the saved Situation, every step on its own, each one confirmed, up to the Results (step 5) or
   * the Actions (step 6). A step that is done and up to date is skipped; an open Run is continued. Each stage reads
   * the Scenario fresh from the database, so nothing depends on what the page showed when the button was clicked.
   */
  const [allStage, setAllStage] = useState("");
  const runAll = (to) => guard("all", async () => {
    stopRef.current = false;
    setModal("");
    const id = situation.id;
    if (openRun?.mini) throw new Error("A mini run of this Scenario is still open. Continue it or end it in step 4 first, then Run all: Run all needs a full Run.");
    if (openRun && !asksChatgpt(openRun)) throw new Error("A Run of this Scenario that does not ask ChatGPT is still open. Continue it or end it in step 4 first: Run all needs a full Run that asks ChatGPT.");
    if (personaDirty) throw new Error("The personas in step 2 have edits that are not saved. Save or confirm them first, then Run all.");
    if (unsaved) throw new Error("A prompt in step 3 has an edit that is not saved. Save it first, then Run all.");
    const count = frozen && prompts.length ? prompts.length : PERSONAS.length * 3;
    const perRun = situation.runs || 5;
    const captures = count * perRun;
    const mins = (sec) => Math.max(1, Math.round((perRun * Math.ceil(count / 4) * sec) / 60));
    const steps = to === "push" ? "personas, prompts, the Run, the results and the actions" : "personas, prompts, the Run and the results";
    if (!window.confirm(`Run all ${to === "push" ? "(to 6)" : "(to 5)"}: writes and confirms the ${steps}, skipping any step that is already done and up to date. A new Run asks about ${captures} captures (${count} prompts × ${perRun}): about $${(captures * 0.004).toFixed(2)} and ${mins(35)} to ${mins(60)} minutes. Keep this tab open.${scenarioRuns.length ? " If the personas or prompts are written again, the Runs you have stay stored but no longer count: the next Run is a new Baseline." : ""} Go on?`)) return;
    const stopped = () => stopRef.current;
    const hasOf = (d) => ({ persona: personasOf(d.situation).length > 0, prompts: d.prompts.length > 0, run: d.runs.length > 0 || (d.scenarioRuns || []).some((r) => r.status !== "running" && asksChatgpt(r)), topics: d.results.length > 0, push: d.results.length > 0 });
    const staleAt = (d) => (d.situation.stale_from ? STEPS.indexOf(d.situation.stale_from) : -1);
    const staleBy = (d, step) => staleAt(d) !== -1 && staleAt(d) <= STEPS.indexOf(step);
    try {
      // Step 1: the Situation as typed on the page.
      if (inputsDirty || !newFormat) {
        setAllStage("Step 1: saving the Situation…");
        if (!(await persistInputs())) return;
      }
      let d = await loadSituation(id);

      // Step 2: write the personas if they are missing or out of date, then confirm them.
      if (stopped()) return;
      if (!personasComplete(d.situation) || staleBy(d, "persona")) {
        setAllStage("Step 2: writing the six personas…");
        const out = await writePersonas(companyId, id);
        if (out.failed?.length) throw new Error(`Run all stopped at step 2: not written: ${out.failed.join(", ")}. Write ${out.failed.length === 1 ? "that one" : "those"} again in step 2.`);
        d = await loadSituation(id);
      }
      if (!d.situation.persona_confirmed_at) {
        const named = personasOf(d.situation).filter((p) => promptIssues(p.text, map.allNames).block.length).map((p) => PERSONA_BY_KEY[p.key]?.label || p.key);
        if (named.length) throw new Error(`Run all stopped at step 2: the personas are brand-blind, and these name a company: ${named.join(", ")}. Fix them in step 2.`);
        setAllStage("Step 2: confirming the personas…");
        await updateSituation(id, { persona_confirmed_at: new Date().toISOString(), ...(d.situation.stale_from === "persona" ? { stale_from: staleAfter("persona", hasOf(d)) } : {}) });
        d = await loadSituation(id);
      }

      // Step 3: write the prompts if they are missing, incomplete or out of date, check them, then freeze them.
      if (stopped()) return;
      const fromPersonas = d.prompts.filter((p) => PERSONA_BY_KEY[p.persona]);
      const incomplete = !fromPersonas.length || fromPersonas.length < d.prompts.length || PERSONAS.some((p) => !fromPersonas.some((x) => x.persona === p.key));
      if (incomplete || staleBy(d, "prompts")) {
        setAllStage("Step 3: writing the 18 prompts…");
        const out = await writePrompts(companyId, id);
        if (out?.failed?.length) throw new Error(`Run all stopped at step 3: the prompts of ${out.failed.join(", ")} were not written. Write the prompts again in step 3.`);
        d = await loadSituation(id);
      }
      const bad = d.prompts.filter((p) => promptIssues(p.prompt, map.allNames).block.length);
      if (bad.length) throw new Error(`Run all stopped at step 3: ${bad.length === 1 ? "a prompt cannot" : `${bad.length} prompts cannot`} be confirmed yet; see the note under ${bad.length === 1 ? "it" : "them"} in step 3.`);
      if (!d.situation.prompts_confirmed_at) {
        setAllStage("Step 3: checking the prompts before freezing them…");
        // The check is advice: its flags stay shown in step 3, and the prompts are frozen either way.
        await reviewPrompts(companyId, id).catch(() => null);
        d = await loadSituation(id);
        setAllStage("Step 3: freezing the prompts…");
        await updateSituation(id, { prompts_confirmed_at: new Date().toISOString(), stale_from: d.situation.stale_from === "prompts" ? staleAfter("prompts", hasOf(d)) : d.situation.stale_from });
        d = await loadSituation(id);
      }
      setData(d);

      // Step 4: the Run. An open Run is continued; a finished, up-to-date Run is kept as it is.
      if (stopped()) return;
      const runsOf = (dd) => dd.scenarioRuns || [];
      let run = runsOf(d).find((r) => r.status === "running") || null;
      // The last full Run: a mini run made since does not stand in for the Run that Run all needs.
      const last = latestFullRun(runsOf(d));
      // Only the captures of the very latest Run are loaded. When a mini run came after the last full Run, that
      // full Run is finished, and a finished Run always returned something (one that did not is removed).
      const newest = runsOf(d)[runsOf(d).length - 1];
      const lastOk = last && (d.runs.some((r) => r.scenario_run_id === last.id && r.status === "ok") || (newest?.id !== last.id && last.status !== "running"));
      if (run || !lastOk || staleBy(d, "run")) {
        if (!run) {
          setAllStage("Step 4: starting the Run…");
          const started = await startRun(companyId, id);
          if (started.capReached) throw new Error(`Run all stopped at step 4: this Run is estimated at $${Number(started.estCost).toFixed(2)}, which would pass the monthly cap: $${Number(started.monthSpent).toFixed(2)} of $${Number(started.cap).toFixed(2)} is spent. Raise the cap in AEO Playbook › Prompt Tests.`);
          run = started.run;
        }
        setAllStage("Step 4: asking ChatGPT…");
        const ids = (run.prompt_ids || []).map((x) => ({ id: x }));
        // Two passes: the second tries once more the captures that failed in the first.
        for (let pass = 0; pass < 2; pass += 1) {
          const fresh = await loadSituation(id);
          const plan = planRuns(ids, run.runs_per_prompt, fresh.runs.filter((r) => r.scenario_run_id === run.id));
          const total = plan.reduce((a, x) => a + x.length, 0);
          let done = 0;
          for (const calls of plan) {
            if (stopped()) break;
            setProgress(`Asking ChatGPT${pass ? " again for the captures that failed" : ""}: ${done} of ${total} captures done (run ${calls[0].runNo} of ${run.runs_per_prompt} for each prompt). A capture takes 35 to 60 seconds and ${calls.length} run at a time. Keep this tab open.`);
            const out = await runStep(companyId, run.id, calls);
            if (out.capReached) throw new Error(`Run all stopped at step 4: the monthly cap is reached ($${Number(out.monthSpent).toFixed(2)} of $${Number(out.cap).toFixed(2)}). Raise it in AEO Playbook › Prompt Tests, then continue the Run in step 4.`);
            done += calls.length;
            setData(await loadSituation(id));
          }
          if (stopped()) break;
        }
        setProgress("");
        if (stopped()) return;
        const fresh = await loadSituation(id);
        const missing = planRuns(ids, run.runs_per_prompt, fresh.runs.filter((r) => r.scenario_run_id === run.id)).length > 0;
        // Step 5 follows inside: labeling, then the pages behind each result are read.
        setAllStage("Step 5: labeling and reading the results…");
        await endThenGemini(run, missing, (t) => { if (/Gemini|AI Mode/.test(t)) setAllStage("Step 5: asking Gemini and Google AI Mode…"); setProgress(t); });
        setProgress("");
      } else if (!read) {
        setAllStage("Step 5: reading the results…");
        await analyze(last.id);
      }

      // Step 6: the actions, only when asked for.
      if (to === "push" && !stopped()) {
        setAllStage("Step 6: working out the actions…");
        await workActions();
      }
    } finally {
      setAllStage("");
      setProgress("");
      await open(id).catch(() => null);
    }
  });
  // "Save and Run all" on a new Scenario: runs once the new Scenario is on the page.
  const [pendingAll, setPendingAll] = useState(null); // { id, to }
  const runAllRef = useRef(runAll);
  runAllRef.current = runAll;
  useEffect(() => {
    if (!pendingAll || situation?.id !== pendingAll.id || busy) return;
    const { to } = pendingAll;
    setPendingAll(null);
    runAllRef.current(to);
  }, [pendingAll, situation?.id, busy]);

  const remove = () => guard("delete", async () => {
    if (!window.confirm(`Delete ${situation.code} with its prompts, Runs and results? Actions already on the company's list stay there.`)) return;
    await deleteSituation(situation.id);
    setParams({});
    await reloadList();
  });

  const spent = runs.reduce((a, r) => a + Number(r.cost || 0), 0);
  const working = Boolean(busy);
  const captures = prompts.length * (situation?.runs || 0);
  // Captures run four at a time, one run number after another: 18 prompts are 5 steps per run number.
  const minutes = (seconds) => Math.max(1, Math.round(((situation?.runs || 0) * Math.ceil(prompts.length / 4) * seconds) / 60));
  // The monthly reminder, shown in the tool only. Runs are always started by hand.
  const due = situations.filter((s) => dueForRerun(lastRun[s.id], reminderDays));

  return (
    <div className="space-y-5">
      <div>
        <Link to={`/company/${companyId}/aeo-playbook`} className="mb-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-3 w-3" /> AEO Playbook
        </Link>
        <h1 className="flex items-center gap-2 text-lg font-medium text-foreground">
          Fan-Out Engine
          <span className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-emerald-800">New</span>
        </h1>
      </div>

      {error && <p className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

      {["gemini", "gemini2", "aimode"].includes(params.get("pilot")) && situation && <GeminiPilot key={`${situation.id}-${params.get("pilot")}`} companyId={companyId} situationId={situation.id} set={params.get("pilot")} />}

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
      ) : (
        <>
          {!situation && !isNew && !currentId && (
            <>
              {situations.length > 0 && (
                <details className="group rounded-lg border border-border bg-card" open={keywordsOpen} onToggle={(e) => setKeywordsOpen(e.currentTarget.open)}>
                  <summary className="flex cursor-pointer list-none items-center gap-2 p-4 [&::-webkit-details-marker]:hidden">
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
                    <h2 className="text-sm font-medium text-foreground">Keywords to promote <span className="font-normal text-muted-foreground">· all Scenarios · ranked by impact, with volume and difficulty</span></h2>
                  </summary>
                  {/* Read only once opened: it loads the searches of every Scenario's latest Run. */}
                  {keywordsOpen && (
                    <div className="px-4 pb-4">
                      <CompanyKeywords key={companyId} companyId={companyId} company={map.brands.find((b) => b.is_own)?.name || ""} disabled={working} />
                    </div>
                  )}
                </details>
              )}
              <section className="space-y-3 rounded-lg border border-border bg-card p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-medium text-foreground">Scenarios <span className="font-normal text-muted-foreground">· {situations.length}</span></h2>
                  <span className="ml-auto">{situations.length > 0 && <CompanySearches key={companyId} companyId={companyId} disabled={working} />}</span>
                </div>
                {situations.length > 0 && (
                  <div className="rounded-lg border border-border bg-background p-3">
                    <p className="text-xs font-medium text-foreground">The scale <span className="font-normal text-muted-foreground">· each Scenario by % Named in its latest Run, from the lowest to the highest</span></p>
                    <Scale scale={scale.data} error={scale.data ? "" : scale.error} disabled={working} onOpen={(id) => setParams({ s: id })} onAdd={(t) => setParams({ s: "new", at: String(t) })} />
                  </div>
                )}
                {due.length > 0 && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">Due for a re-run (last run more than {reminderDays} days ago): {due.map((s) => s.code).join(", ")}.</p>}
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {situations.map((s) => (
                    <button key={s.id} type="button" disabled={working} onClick={() => setParams({ s: s.id })} className="min-w-0 rounded-lg border border-border bg-background px-3 py-2.5 text-left hover:border-foreground/40 hover:bg-muted/40">
                      <span className="flex items-center gap-1.5 text-sm">
                        <span className="shrink-0 font-medium text-foreground">{s.code}</span>
                        <span className="min-w-0 truncate text-foreground">{cleanName(s.title) || "(no name)"}</span>
                        {INTENTS[s.intent] && <span className="ml-auto shrink-0 rounded border border-border px-1 text-[10px] text-muted-foreground">{INTENTS[s.intent].label}</span>}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={s.description}>{s.description || "No description"}</span>
                      <span className={`mt-1 block text-[11px] ${due.includes(s) ? "text-amber-800" : "text-muted-foreground"}`}>{lastRun[s.id] ? `Last run ${new Date(lastRun[s.id]).toLocaleDateString("en-US", { month: "short", day: "numeric" })}${due.includes(s) ? " · due for a re-run" : ""}` : "Not run yet"}</span>
                    </button>
                  ))}
                  <button type="button" disabled={working} onClick={() => setParams({ s: "new" })} className="flex min-h-[4.5rem] items-center justify-center gap-1.5 rounded-lg border border-dashed border-border px-3 py-2.5 text-sm text-muted-foreground hover:border-foreground/40 hover:text-foreground">
                    <Plus className="h-4 w-4" />Add New
                  </button>
                </div>
              </section>
              <section className="space-y-3 rounded-lg border border-border bg-card p-4">
                <h2 className="text-sm font-medium text-foreground">Actions <span className="font-normal text-muted-foreground">· all Scenarios</span></h2>
                {actionsWork.note && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">{actionsWork.note}</p>}
                <ActionsBoard actions={actions} situations={situations} working={working} onChange={changeAction} />
              </section>
            </>
          )}

          {(isNew || currentId) && (
            <button type="button" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50" disabled={working} onClick={() => setParams({})}>
              <ArrowLeft className="h-3 w-3" /> All Scenarios
            </button>
          )}

          {isNew && (
            <section className="space-y-3 rounded-lg border border-border bg-card p-4">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <h2 className="text-sm font-medium text-foreground">1. {STEP_LABELS.describe} <span className="font-normal text-muted-foreground">· new Scenario</span></h2>
                <p className="text-xs text-muted-foreground">Define the Situation: the moment that makes this person open ChatGPT.</p>
              </div>
              <NewSituation key={`${companyId}-${atParam ?? ""}`} companyId={companyId} target={atParam} working={working} busy={busy} guard={guard} onOpen={(id) => setParams({ s: id })} onCreated={async (row, to) => { await reloadList(); if (to) setPendingAll({ id: row.id, to }); setParams({ s: row.id }); }} />
            </section>
          )}

          {currentId && missing === currentId && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">This Scenario no longer exists. Go back to All Scenarios.</p>}
          {currentId && missing !== currentId && situation?.id !== currentId && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading the Scenario…</p>}

          {situation && situation.id === currentId && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="min-w-0 text-base font-medium text-foreground">{situation.code} · {cleanName(situation.title) || "(no name)"}</h2>
                {INTENTS[situation.intent] && <Chip>{INTENTS[situation.intent].label}</Chip>}
                {due.includes(situation) && <Chip tone="border-amber-300 bg-amber-50 text-amber-900">Due for a re-run</Chip>}
                <span className="ml-auto" />
                <CompanySearches key={companyId} companyId={companyId} disabled={working} />
                <Button type="button" size="sm" variant="ghost" disabled={working} onClick={remove}><Trash2 className="mr-1.5 h-3.5 w-3.5" />Delete</Button>
              </div>
              {busy === "all" && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs text-sky-900">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="font-medium">Run all · {allStage || "Working…"}</p>
                    {(progress || analysis || actionsWork.progress) && <p>{progress || analysis || actionsWork.progress}</p>}
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => { stopRef.current = true; setAllStage("Stopping after the step under way…"); }}><Square className="mr-1.5 h-3.5 w-3.5" />Stop</Button>
                </div>
              )}
              <Panel {...panel("describe")} inline did={`${situation.code}: the person and the moment, in your words, and what they want from ChatGPT. The personas and the prompts are written from it.`}>
                <div>
                  <label className="text-xs font-medium text-foreground" htmlFor="fo-title">Name</label>
                  <input id="fo-title" className={`${inputClass} mt-1 h-9 w-full text-sm`} value={title} disabled={working} onChange={(e) => setTitle(e.target.value)} />
                </div>
                {!newFormat && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">{EARLIER_FORMAT}</p>}
                {situation.details?.original_description && (
                  <details className="rounded-md border border-border bg-muted/30 text-xs">
                    <summary className="cursor-pointer px-3 py-1.5 text-muted-foreground">The original description, as first written</summary>
                    <p className="whitespace-pre-wrap border-t border-border p-3 text-foreground">{situation.details.original_description}</p>
                  </details>
                )}
                <SituationInputs idPrefix="fo-edit" value={input} onChange={setInput} disabled={working} />
                <div className="flex flex-wrap items-center gap-2">
                  {newFormat ? (
                    <Button type="button" size="sm" variant={inputsDirty ? "default" : "outline"} disabled={working || !inputsDirty || !inputsReady} onClick={saveInputs}>
                      {busy === "describe" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}Save the Situation
                    </Button>
                  ) : (
                    <Button type="button" size="sm" disabled={working || !inputsReady} onClick={saveInputs}>
                      {busy === "describe" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-3.5 w-3.5" />}Confirm the Situation
                    </Button>
                  )}
                  {newFormat && (
                    <>
                      <Button type="button" size="sm" variant="outline" disabled={working || !inputsReady} onClick={() => runAll("topics")}><FastForward className="mr-1.5 h-3.5 w-3.5" />Run all (to 5)</Button>
                      <Button type="button" size="sm" variant="outline" disabled={working || !inputsReady} onClick={() => runAll("push")}><FastForward className="mr-1.5 h-3.5 w-3.5" />Run all (to 6)</Button>
                    </>
                  )}
                  {!inputsReady && <span className="text-xs text-muted-foreground">Write the Situation and choose the Intent.</span>}
                  {newFormat && inputsDirty && inputsReady && has.persona && <span className="text-xs text-amber-800">Saving a changed Situation marks the personas, and everything after them, out of date.</span>}
                </div>
              </Panel>

              <section className="space-y-3 rounded-lg border border-border bg-card p-4">
                <h2 className="text-sm font-medium text-foreground">% Named <span className="font-normal text-muted-foreground">· the share of answers that name you, Baseline and every Run since, by engine</span></h2>
                <NamedChart key={situation.id} score={score?.situationId === situation.id ? score : null} baselineId={situation.baseline_run_id} companyId={companyId} situationId={situation.id} tick={geminiTick + chartTick} onResults={scenarioRuns.length ? () => setModal("topics") : null} />
              </section>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Panel {...panel("persona")} details={situation.details?.personas} did="Six kinds of person in this Situation, each written on its own from the Situation and the comments only. A persona says who is asking, never what they ask: the Intent is not part of it. Three differ by experience, three by priority.">
                {!newFormat ? (
                  <p className="text-xs text-muted-foreground">Confirm the Situation in step 1 first. The personas are written from it.</p>
                ) : (
                  <>
                    {personasFrozen && (
                      <p className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
                        <Lock className="h-3.5 w-3.5" /> Confirmed on {day(situation.persona_confirmed_at)}. The prompts are written from these personas.
                        <button type="button" className="ml-auto text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={unlockPersonas}><Unlock className="mr-1 inline h-3 w-3" />Unlock to edit</button>
                      </p>
                    )}
                    {Object.entries(PERSONA_SETS).map(([set, about]) => (
                      <div key={set} className="space-y-2">
                        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{about.label}<span className="ml-1.5 font-normal normal-case tracking-normal">{about.note}</span></p>
                        {PERSONAS.filter((p) => p.set === set).map((p) => (
                          <div key={p.key}>
                            <div className="flex flex-wrap items-baseline gap-2">
                              <label className="text-xs font-medium text-foreground" htmlFor={`fo-persona-${p.key}`}>{p.label}</label>
                              <span className="min-w-0 flex-1 text-xs text-foreground">{p.definition}</span>
                              {!personasFrozen && personas.some((x) => x.key === p.key && x.text) && (
                                <button type="button" className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => doPersonas(p.key)}>{busy === `persona-${p.key}` ? "Writing…" : "Write again"}</button>
                              )}
                            </div>
                            <AutoTextarea id={`fo-persona-${p.key}`} className="mt-1 min-h-0 text-foreground disabled:cursor-default disabled:opacity-100" value={personaEdit[p.key] ?? ""} disabled={working || personasFrozen} onChange={(e) => setPersonaEdit((x) => ({ ...x, [p.key]: e.target.value }))} />
                          </div>
                        ))}
                      </div>
                    ))}
                    <p className="text-xs text-muted-foreground">Brand-blind: no persona knows any company exists. No company or product names here.</p>
                    <div className="flex flex-wrap items-center gap-2">
                      {!personasFrozen && (has.persona || personaDirty) && (
                        <Button type="button" size="sm" disabled={working} onClick={confirmPersonas}>
                          <Check className="mr-1.5 h-3.5 w-3.5" />{personaDirty ? "Save and confirm the personas" : "Confirm the personas"}
                        </Button>
                      )}
                      {!personasFrozen && (
                        <Button type="button" size="sm" variant={has.persona ? "outline" : "default"} disabled={working || !String(situation.description || "").trim()} onClick={() => doPersonas()}>
                          {busy === "persona" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}{has.persona ? "Write all again" : "Write the personas"}
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </Panel>

              <Panel {...panel("prompts")} details={situation.details?.prompts} did="What each persona would type into ChatGPT, written one persona at a time: the same message in three styles (Polished, Everyday, Rough), all the same length. The Intent decides the final question of every prompt. 18 prompts.">
                {frozen && (
                  <p className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
                    <Lock className="h-3.5 w-3.5" /> Frozen on {day(situation.prompts_confirmed_at)}. Every Run of this Scenario asks exactly these prompts.{runOpen ? " A Run is open: end it before unlocking." : ""}
                    {canFreeze && <button type="button" className="ml-auto text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={working} onClick={unlockPrompts}><Unlock className="mr-1 inline h-3 w-3" />Unlock to edit</button>}
                  </p>
                )}
                {Object.entries(PERSONA_SETS).map(([set, about]) => {
                  const groups = PERSONAS.filter((p) => p.set === set && personaPrompts.some((x) => x.persona === p.key));
                  if (!groups.length) return null;
                  return (
                    <div key={set} className="space-y-2">
                      <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{about.label}</p>
                      {groups.map((pp) => (
                        <div key={pp.key} className="space-y-2 rounded-md border border-border p-3">
                          <p className="text-xs"><span className="font-medium text-foreground">{pp.label}</span> <span className="text-foreground">{personas.find((x) => x.key === pp.key)?.text || pp.definition}</span></p>
                          {personaPrompts.filter((x) => x.persona === pp.key).map((p) => {
                            const text = textOf(p);
                            const over = text.length > PROMPT_MAX;
                            const style = p.origin !== "user" ? STYLE_BY_KEY[p.style] : null;
                            return (
                              <div key={p.id}>
                                <div className="flex flex-wrap items-baseline gap-2">
                                  <label className="text-xs font-medium text-foreground" htmlFor={`fo-p-${p.id}`}>{style ? style.label : promptLabel(p, prompts).replace(`${pp.label}, `, "").replace(/^your own/, "Your own")}</label>
                                  <span className="text-xs text-muted-foreground">{style ? style.definition : "written by you"}</span>
                                  <span className={`text-xs tabular-nums ${over ? "font-medium text-destructive" : "text-muted-foreground"}`}>{text.length.toLocaleString("en-US")} characters</span>
                                  {!locked && (
                                    <span className="ml-auto flex gap-3 text-xs text-muted-foreground">
                                      {style && <button type="button" className="underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => redoPrompt(p)}>{busy === `prompt-${p.id}` ? "Writing…" : "Regenerate"}</button>}
                                      <button type="button" className="underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => dropPrompt(p)}>Delete</button>
                                    </span>
                                  )}
                                </div>
                                <Textarea id={`fo-p-${p.id}`} className="mt-1 min-h-[72px]" value={text} disabled={working || locked} onChange={(e) => setPromptEdit((x) => ({ ...x, [p.id]: e.target.value }))} onBlur={() => savePromptEdit(p)} />
                                {issues[p.id]?.block.map((m) => <p key={m} className="mt-1 text-xs text-destructive">{m}</p>)}
                                {issues[p.id]?.warn.map((m) => <p key={m} className="mt-1 text-xs text-amber-800">{m}</p>)}
                                {flags.filter((f) => f.promptId === p.id).map((f) => <p key={f.issue} className="mt-1 text-xs text-amber-800"><span className="font-medium">Check: {REVIEW_ISSUES[f.issue]}.</span> {f.why}</p>)}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  );
                })}
                {earlierPrompts.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Earlier prompts</p>
                    <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">{newFormat ? "These prompts were written in an earlier format. They stay here, with their Runs, until you write the prompts: then they are replaced." : "These prompts were written in an earlier format. They are kept with their Runs and results. To write new ones, confirm the Situation in step 1."}</p>
                    {earlierPrompts.map((p) => (
                      <div key={p.id}>
                        <p className="text-xs"><span className="font-medium text-foreground">{promptLabel(p, earlierPrompts)}</span> <span className="text-muted-foreground">{p.origin === "user" ? "your own" : p.angle}</span></p>
                        <p className="mt-1 whitespace-pre-wrap rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-foreground">{p.prompt}</p>
                      </div>
                    ))}
                  </div>
                )}
                {personaPrompts.length > 0 && !locked && !adding && (
                  <p className="text-xs text-muted-foreground">
                    <button type="button" className="underline underline-offset-2 hover:text-foreground" disabled={working} onClick={() => setAdding({ persona: PERSONAS[0].key, text: "" })}>Add your own prompt</button> to a persona. It is read with that persona&apos;s prompts.
                  </p>
                )}
                {adding && (
                  <div className="rounded-md border border-dashed border-border p-2">
                    <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
                      <label className="font-medium text-foreground" htmlFor="fo-own-persona">Your own prompt, for</label>
                      <select id="fo-own-persona" className={inputClass} value={adding.persona} disabled={working} onChange={(e) => setAdding({ ...adding, persona: e.target.value })}>
                        {PERSONAS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                      </select>
                    </div>
                    <Textarea className="min-h-[72px]" value={adding.text} disabled={working} placeholder="In this person's words. No company or product names." onChange={(e) => setAdding({ ...adding, text: e.target.value })} />
                    <div className="mt-2 flex gap-2">
                      <Button type="button" size="sm" disabled={working || !adding.text.trim()} onClick={saveOwnPrompt}>Add this prompt</Button>
                      <Button type="button" size="sm" variant="ghost" disabled={working} onClick={() => setAdding(null)}>Cancel</Button>
                    </div>
                  </div>
                )}
                {checked && !locked && canFreeze && (
                  flags.length
                    ? <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">A reader who saw only these prompts flagged {flags.length === 1 ? "one thing" : `${flags.length} things`}, shown under the {flags.length === 1 ? "prompt" : "prompts"} above. Edit or regenerate, or freeze them as they are: a flag is advice, not a block.</p>
                    : <p className="text-xs text-emerald-800">Checked: a reader who saw only these prompts found none that steers toward one kind of provider, lists kinds of solution, or asks a different question than the other prompts of its persona.</p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  {canFreeze && !locked && (
                    <Button type="button" size="sm" disabled={working || blocked || unsaved} onClick={confirmPrompts}>{busy === "prompt-check" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Lock className="mr-1.5 h-3.5 w-3.5" />}{checkFailed ? "Freeze without the check" : !checked ? "Check and freeze the prompts" : flags.length ? "Freeze them as they are" : "Freeze the prompts"}</Button>
                  )}
                  {newFormat && !locked && (
                    <Button type="button" size="sm" variant={personaPrompts.length ? "outline" : "default"} disabled={working || !personasDone} onClick={doPrompts}>
                      {busy === "prompts" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}{personaPrompts.length ? "Write all again" : "Write the prompts"}
                    </Button>
                  )}
                  {!newFormat && <span className="text-xs text-muted-foreground">Confirm the Situation in step 1 first.</span>}
                  {newFormat && !personasDone && <span className="text-xs text-muted-foreground">Write the six personas in step 2 first.</span>}
                  {personasDone && !personasFrozen && !personaPrompts.length && <span className="text-xs text-amber-800">The personas are not confirmed yet. You can still go on.</span>}
                  {personaPrompts.length > 0 && lackingPersonas.length > 0 && !locked && <span className="text-xs text-amber-800">No prompts yet for {lackingPersonas.join(", ")}. Write the prompts again before freezing.</span>}
                  {blocked && canFreeze && <span className="text-xs text-destructive">A prompt cannot be confirmed yet; see the note under it.</span>}
                </div>
              </Panel>

              <Panel {...panel("run")} busy={Boolean(progress)} did="Each prompt is asked on real ChatGPT several times, in a fresh session with no memory. Web search is not forced, so a Run shows whether the prompt triggers a search on its own.">
                {scenarioRuns.length > 0 && (
                  <ul className="space-y-1 text-xs">
                    {scenarioRuns.map((r) => {
                      const scored = score?.runs?.find((x) => x.id === r.id)?.score;
                      const isLatest = r.id === latestRun?.id;
                      // A Run that did not ask ChatGPT has no captures of it: its answers and cost are in its engines' cards.
                      const good = !asksChatgpt(r) ? null : isLatest ? okRuns : scored ? scored.runs : null;
                      const cost = r.status === "running" ? spent : Number(r.cost);
                      const name = runName({ ...r, baseline: r.id === situation.baseline_run_id });
                      return (
                        <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-1.5">
                          <span className="font-medium text-foreground">{name}</span>
                          {r.id === situation.baseline_run_id && r.seq > 1 && <span className="text-muted-foreground">(Run {r.seq})</span>}
                          <span className="tabular-nums text-muted-foreground">{day(r.started_at)}{good == null ? "" : ` · ${good} ${r.legacy ? "" : `of ${(r.prompt_ids || []).length * r.runs_per_prompt} `}captures returned`} · ${cost.toFixed(2)} actual{r.legacy ? "" : ` (estimated $${Number(r.est_cost).toFixed(2)})`}</span>
                          {r.status === "running" && <Chip tone="border-sky-300 bg-sky-50 text-sky-800">Open</Chip>}
                          {r.mini && <Chip>Mini · each prompt once</Chip>}
                          {!asksAll(r) && <Chip>{engineNames(r)} only</Chip>}
                          {r.status === "stopped" && <Chip>Ended early</Chip>}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {!openRun && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label className="text-muted-foreground" htmlFor="fo-runs">Runs per prompt</label>
                    <input id="fo-runs" type="number" min={1} max={10} className={`${inputClass} w-16`} value={situation.runs} disabled={working} onChange={(e) => patchSituation({ runs: Math.max(1, Math.min(10, Math.round(Number(e.target.value) || 1))) }).catch((err) => setError(err.message))} />
                    <span className="text-muted-foreground">{prompts.length} prompts × {situation.runs} runs = {captures} captures. Estimated: ${(captures * 0.004).toFixed(2)} for the captures, {minutes(35)} to {minutes(60)} minutes. Failed captures are not charged.</span>
                  </div>
                )}
                {hasBaseline && !openRun && situation.runs !== scenarioRuns.find((r) => r.id === situation.baseline_run_id)?.runs_per_prompt && <p className="text-xs text-amber-800">The Baseline used {scenarioRuns.find((r) => r.id === situation.baseline_run_id)?.runs_per_prompt} runs per prompt. A different number still compares, with a different margin.</p>}
                <div className="flex flex-wrap items-center gap-2">
                  {busy === "run" ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => { stopRef.current = true; setProgress("Stopping after the captures that are under way…"); }}><Square className="mr-1.5 h-3.5 w-3.5" />Stop</Button>
                  ) : openRun ? (
                    <>
                      {asksChatgpt(openRun)
                        ? <Button type="button" size="sm" disabled={working || callsLeft === 0} onClick={doRun}><Play className="mr-1.5 h-3.5 w-3.5" />Continue: {callsLeft} {callsLeft === 1 ? "capture" : "captures"} missing</Button>
                        : <Button type="button" size="sm" disabled={working} onClick={doRun}><Play className="mr-1.5 h-3.5 w-3.5" />Continue: ask {engineNames(openRun)}</Button>}
                      <Button type="button" size="sm" variant="outline" disabled={working} onClick={closeRun}>{okRuns || !asksChatgpt(openRun) ? "End the Run here" : "Remove this Run"}</Button>
                    </>
                  ) : (
                    <>
                      {/* Which engines the Run asks, then how much: a full Run or a mini run. */}
                      <fieldset className="flex basis-full flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                        <legend className="sr-only">Engines to ask</legend>
                        <span className="text-muted-foreground">Ask:</span>
                        {RUN_ENGINES.map((k) => (
                          <label key={k} className="flex items-center gap-1.5 text-foreground">
                            <input type="checkbox" className="h-3.5 w-3.5" checked={runEngines.includes(k)} disabled={working} onChange={(e) => setRunEngines((v) => RUN_ENGINES.filter((x) => (x === k ? e.target.checked : v.includes(x))))} />
                            {RUN_ENGINE_LABELS[k]}
                          </label>
                        ))}
                        {runEngines.length === 0 && <span className="text-destructive">Tick at least one engine.</span>}
                        {runEngines.length > 0 && !runEngines.includes("chatgpt") && <span className="text-muted-foreground">Without ChatGPT a Run is shown on the chart and in its engines&apos; cards. It is never the Baseline, and it is not read or acted on: those are of ChatGPT&apos;s answers.</span>}
                      </fieldset>
                      <Button type="button" size="sm" disabled={working || !has.prompts || needsConfirm || blocked || unsaved || runEngines.length === 0} onClick={() => doRun(false)}>
                        <Play className="mr-1.5 h-3.5 w-3.5" />{!runEngines.includes("chatgpt") ? "Full Run" : hasBaseline ? "Full Run, to compare with the Baseline" : "Full Run: the Baseline"} · {prompts.length * (situation?.runs || 5)} answers an engine, about ${(prompts.length * (situation?.runs || 5) * 0.004 * runEngines.length + (runEngines.includes("gemini") ? 0.24 : 0)).toFixed(2)}
                      </Button>
                      <Button type="button" size="sm" variant="outline" disabled={working || !has.prompts || needsConfirm || blocked || unsaved || runEngines.length === 0} onClick={() => doRun(true)} title="Every prompt asked once on each engine ticked (answers only: no likely searches, no Google checks). Never the Baseline; left out of the scale, the keywords and the actions.">
                        <Play className="mr-1.5 h-3.5 w-3.5" />Mini run · {prompts.length} prompts once an engine, about ${(prompts.length * 0.004 * runEngines.length).toFixed(2)}
                      </Button>
                    </>
                  )}
                  {has.prompts && needsConfirm && <span className="text-xs text-muted-foreground">Confirm the prompts in step 3 first: a Run uses frozen prompts.</span>}
                  {!openRun && busy !== "run" && has.prompts && !needsConfirm && <span className="basis-full text-xs text-muted-foreground">A mini run asks every prompt once: a quick look at who is named, in a few minutes. It is never the Baseline and is left out of the scale, the keywords and the actions, since one answer a prompt is too few to decide anything.</span>}
                  {blocked && <span className="text-xs text-destructive">A prompt cannot run yet; see the note under it.</span>}
                  {!openRun && !hasBaseline && scenarioRuns.some(drives) && !needsConfirm && <span className="text-xs text-muted-foreground">The Scenario changed since its last Run (or its runs are from before Baselines), so the next Run is a new Baseline.</span>}
                </div>
                {progress && <p className="flex items-center gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900"><Loader2 className="h-3.5 w-3.5 animate-spin" />{progress}</p>}
                {runs.length > 0 && (
                  <details className="rounded-md border border-border text-xs">
                    <summary className="cursor-pointer px-3 py-1.5 text-muted-foreground">The {runs.length} captures of the latest Run: searches, citations and answers</summary>
                    <div className="space-y-3 border-t border-border p-3">
                      {[...new Set(runs.map((r) => r.prompt_id))].map((pid) => {
                        const p = prompts.find((x) => x.id === pid);
                        const mine = runs.filter((r) => r.prompt_id === pid);
                        return (
                          <div key={pid}>
                            <p className="text-xs font-medium text-foreground">{p ? promptLabel(p, prompts) : "A prompt replaced since"} {p && <span className="font-normal text-muted-foreground">· {p.prompt.length > 110 ? `${p.prompt.slice(0, 110)}…` : p.prompt}</span>}</p>
                            <ul className="mt-1 space-y-1.5">{mine.map((r) => <RunRow key={r.id} run={r} brands={map.brands || []} />)}</ul>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                )}
              </Panel>

              <Panel {...panel("topics")} busy={Boolean(analysis)} did="Two halves that never mix: the counts are the app's, with fixed rules; the reading of the pages is the AI's estimate and never touches a number.">
                {scenarioRuns.length === 0 && <p className="text-xs text-muted-foreground">The results appear after the first Run.</p>}
                {shownRun && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Button type="button" size="sm" variant="outline" disabled={working || Boolean(analysis)} onClick={downloadReport}><Download className="mr-1.5 h-3.5 w-3.5" />Download report (.md)</Button>
                    <span className="text-muted-foreground">Steps 1 to 6 of this Scenario in one Markdown file: Situation, Personas, Prompts, Run, results and actions.</span>
                  </div>
                )}
                {scenarioRuns.length > 0 && <ScoreBlock data={score} baselineId={situation.baseline_run_id} takeaway={scoredRun?.takeaway} pick={pickedRun} onPick={setPickedRun} working={working} busy={busy} labeling={labeling} onLabel={doLabel} />}
                {viewRun && viewRun.status !== "running" && <GeminiRun key={viewRun.id} companyId={companyId} runId={viewRun.id} disabled={working} tick={geminiTick} onAsked={() => setChartTick((n) => n + 1)} />}
                {viewRun && viewRun.status !== "running" && <AiModeRun key={`ai-${viewRun.id}`} companyId={companyId} runId={viewRun.id} disabled={working} tick={geminiTick} onAsked={() => setChartTick((n) => n + 1)} />}
                {viewRun && viewRun.status !== "running" && <TopKeywords run={viewRun} company={map.brands.find((b) => b.is_own)?.name || ""} scenario={situation.code} working={working} onFigures={(runId, again) => keywordFigures(companyId, runId, again)} />}
                {scoredRun && scoredRun.status !== "running" && <ResultsBlock run={scoredRun} results={results} actions={actions} working={working} busy={busy} progress={analysis} onAnalyze={doAnalyze} onRead={doRead} onGate={doGate} />}
                {viewRun && viewRun.score?.runs > 0 && <DiscoveredCard run={viewRun} ignored={map.ignored || []} working={working} onTrack={doTrack} onIgnore={doIgnore} onRestore={doRestore} onOwn={doOwn} />}
                {scenarioRuns.length > 1 && <CompareBlock data={score} baselineId={situation.baseline_run_id} actions={actions} />}
              </Panel>

              <Panel {...panel("push")} busy={Boolean(actionsWork.progress)} did="What follows from the diagnosis: each reason found on an active rung of a persona makes one recommendation, a page is only added to when it is safe to, and work for your SEO agency is marked as such. The app picks each one by fixed rules; the AI words it. One list per company: the same action reached from several personas or Scenarios is one entry.">
                <ActionsBlock
                  actions={actions}
                  situations={situations}
                  situationId={situation.id}
                  situationCode={situation.code}
                  working={working}
                  onChange={changeAction}
                  onWrite={scoredRun && scoredRun.status !== "running" ? doActions : null}
                  writing={busy === "actions"}
                  progress={actionsWork.progress}
                  missing={actionsWork.missing}
                  note={actionsWork.note}
                  canWrite={Boolean(scoredRun?.prompts?.some((p) => p.persona))}
                  onReadFirst={scoredRun ? doAnalyze : null}
                />
                {shownRun && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs">
                    <Button type="button" size="sm" variant="outline" disabled={working || Boolean(analysis)} onClick={downloadReport}><Download className="mr-1.5 h-3.5 w-3.5" />Download report (.md)</Button>
                    <span className="text-muted-foreground">Steps 1 to 6 of this Scenario in one Markdown file, these actions included. The same file as the download in step 5.</span>
                  </div>
                )}
              </Panel>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
