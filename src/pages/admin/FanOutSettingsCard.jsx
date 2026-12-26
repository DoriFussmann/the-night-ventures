import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DEFAULT_SETTINGS, placeholders } from "../../../lib/fan-out/core.js";
import { loadEngineSettings, saveEngineSettings } from "../tools/fanOut/api";

const inputClass = "h-8 w-20 rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring";
const PROMPTS = [
  ["prompt_check", "Naming a Situation and finding close ones in the bank", "{situation} {intent} {intent_must} {additional_comments} {bank}"],
  ["prompt_between", "A new Situation between two measured ones (the scale on the Fan-Out page)", "{lower} {upper} {target} {spot} {intents} {bank}"],
  ["prompt_personas", "One persona (asked six times, once per type; no Intent)", "{situation} {additional_comments} {type_name} {type_definition}"],
  ["prompt_prompts", "The prompts of one persona in three styles (asked six times, once per persona)", "{situation} {additional_comments} {persona_name} {persona} {intent} {intent_must} {intent_must_not} {styles} {sentences} {words}"],
  ["prompt_review", "Check before freezing (sees the prompts and the Intent)", "{intent} {intent_must} {intent_must_not} {prompts}"],
  ["prompt_labels", "Mention labels (Recommended / Listed / Qualified)", "{answers}"],
  ["prompt_works", "Results: what works, where the company is named most (and the lessons of the #1 rung)", "{runs} {named} {prompt} {pair} {searches} {quotes} {pages} {known}"],
  ["prompt_behind", "Results: who is ahead and what ChatGPT says about each (kept; the diagnosis by rung does not send it)", "{runs} {company} {named} {prompt} {pair} {leaders} {leader_quotes} {own_quotes} {drops} {pages}"],
  ["prompt_diagnose", "Diagnosis: the reasons of one rung of a persona that compare texts (one call per persona and active rung)", "{company} {persona} {prompt} {rung} {facts} {quotes} {pages} {reasons} {extra}"],
  ["prompt_actions", "Actions: words the recommendations of one Scenario that the app worked out from the diagnosis (one call per 4)", "{company} {scenario} {count} {candidates} {own_pages} {not_offered} {types}"],
  ["prompt_brief", "Actions: the brief of a new article, sent to AEO Generation (one call per article)", "{company} {action} {searches} {questions} {cited_pages} {own_page} {pillars} {types}"],
  ["prompt_modify", "Actions: the additions to an existing article, sent to AEO Generation (one call per article)", "{company} {action} {searches} {title} {url} {sections} {article} {cited_pages} {max}"],
  ["prompt_gap", "Results (earlier Scenarios): why others are named more, what the company needs, and the actions", "{company} {runs} {named} {missed} {prompt} {pair} {rivals} {own_voice} {funnel} {searches} {pages} {ruling} {wins} {open_actions}"],
  ["prompt_takeaway", "The three-sentence takeaway", "{facts}"],
];
const pct = (v) => Math.round(Number(v) * 100);

/** Only what differs from the defaults is saved, so a later change to a default still reaches everyone who did not edit it. */
function overrides(s) {
  const out = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (JSON.stringify(s[k]) !== JSON.stringify(DEFAULT_SETTINGS[k])) out[k] = s[k];
  return out;
}

/** Admin: every setting of the Fan-Out Engine, visible and editable, and the Insights counts across all companies. */
export default function FanOutSettingsCard({ cardClass = "" }) {
  const [open, setOpen] = useState(false);
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!open || s) return;
    loadEngineSettings().then(setS).catch((err) => setNote(err?.message || "Could not load the settings"));
  }, [open, s]);

  const num = (key, min, max) => (
    <input type="number" min={min} max={max} className={inputClass} value={s[key]} onChange={(e) => setS({ ...s, [key]: Math.max(min, Math.min(max, Math.round(Number(e.target.value) || min))) })} />
  );
  const text = (key) => <input className={inputClass} value={s[key]} onChange={(e) => setS({ ...s, [key]: e.target.value.slice(0, 12) })} />;
  const share = (group, key) => (
    <input type="number" min={1} max={100} className={inputClass} value={pct(s[group][key])} onChange={(e) => setS({ ...s, [group]: { ...s[group], [key]: Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1))) / 100 } })} />
  );
  const save = async () => {
    setBusy(true);
    setNote("");
    try {
      if (s.signal.occasional >= s.signal.strong) throw new Error("Occasional must start below Strong.");
      if (!String(s.prompt_sentences).trim() || !String(s.prompt_words).trim()) throw new Error("Fill in the sentences and the words per prompt.");
      for (const [key, label, fields] of PROMPTS) {
        const missing = fields.split(" ").filter((f) => !String(s[key]).includes(f));
        if (missing.length) throw new Error(`"${label}" is missing ${missing.join(", ")}. Put ${missing.length === 1 ? "it" : "them"} back, or reset the prompt.`);
        const extra = placeholders(s[key]).filter((f) => !fields.split(" ").includes(f));
        if (extra.length) throw new Error(`"${label}" has ${extra.join(", ")}, which the engine does not fill. Take ${extra.length === 1 ? "it" : "them"} out (text in curly braces is read as a field).`);
      }
      setS(await saveEngineSettings(overrides(s)));
      setNote("Saved. It applies to every company from the next action on.");
    } catch (err) {
      setNote(err?.message || "Could not save");
    } finally {
      setBusy(false);
    }
  };

  const row = (label, control, hint) => (
    <div className="flex flex-wrap items-center gap-2 py-1 text-xs">
      <span className="w-56 text-foreground">{label}</span>
      {control}
      {hint && <span className="text-muted-foreground">{hint}</span>}
    </div>
  );

  return (
    <section className={`${cardClass} col-span-full`}>
      <button type="button" className="flex w-full items-center gap-2 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
        <span className="text-sm font-medium text-foreground">Fan-Out Engine settings</span>
        <span className="text-xs text-muted-foreground">Prompts, counts and thresholds, for every company</span>
      </button>
      {open && !s && <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…</p>}
      {open && s && (
        <div className="mt-3 space-y-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Prompts and runs</p>
            {row("Prompts per Scenario", <span className="text-foreground">18</span>, "Six personas, three styles each. The three prompts of a persona ask the same question.")}
            {row("Sentences per prompt", text("prompt_sentences"), "The same for every style.")}
            {row("Words per prompt", text("prompt_words"), "About this many. The same for every style: style changes how a prompt is written, never how long it is.")}
            {row("Runs per prompt", num("runs_per_prompt", 1, 10), "For new Scenarios. Each Scenario can change its own. With 5, each persona is read on 15 answers.")}
            {row("Re-run reminder", num("reminder_days", 1, 365), "days after the last Run. Shown in the tool only.")}
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Thresholds</p>
            {row("Signal: Strong from", share("signal", "strong"))}
            {row("Signal: Occasional from", share("signal", "occasional"), "Below this is Noise.")}
            {row("Real move: a change of at least", num("real_move_points", 1, 100), "points between two Runs, and larger than their noise. Below this it is Within noise.")}
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Results</p>
            {row("Pages read per result", num("pages_per_prompt", 0, 8), "Per persona (or per prompt, for earlier Scenarios). The pages behind the brands named most, and your own. A page that needs a browser is loaded through the scraping service.")}
            {row("ChatGPT names companies when", <span className="text-foreground">3 of 10 answers</span>, "name at least one. Below that there is nothing to do.")}
          </div>
          <div>
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Diagnosis and recommendations</p>
            {row("A rung is diagnosed from", <span className="text-foreground">a third of the answers</span>, "5 of 15. A search counts from 3 answers.")}
            {row("Do not modify a page with", num("lowrisk_clicks", 0, 100000), "Google clicks or more in 90 days (or a page cited where you are recommended): a new page is proposed instead.")}
            {row("… or with", num("lowrisk_impressions", 0, 10000000), "Google impressions or more in 90 days.")}
            {row("Budget of one pass, in dollars", num("pass_budget", 1, 50), "Rank checks, pages loaded through a browser and the AI, per Scenario and per pass of \"Work out the actions\". Past it, the rest is skipped and marked unclear.")}
          </div>
          <div className="space-y-3">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">AI prompts <span className="normal-case tracking-normal">· the words in {"{braces}"} are filled in by the app and must stay</span></p>
            {PROMPTS.map(([key, label, fields]) => (
              <details key={key} className="rounded-md border border-border">
                <summary className="cursor-pointer px-3 py-1.5 text-xs text-foreground">{label}{s[key] !== DEFAULT_SETTINGS[key] ? <span className="ml-2 text-amber-800">edited</span> : null}</summary>
                <div className="space-y-2 border-t border-border p-3">
                  <p className="text-xs text-muted-foreground">Dynamic fields: {fields}</p>
                  <Textarea className="min-h-[220px] font-mono text-xs md:text-xs" value={s[key]} onChange={(e) => setS({ ...s, [key]: e.target.value })} />
                  <button type="button" className="text-xs text-muted-foreground underline underline-offset-2" onClick={() => setS({ ...s, [key]: DEFAULT_SETTINGS[key] })}>Reset to the default</button>
                </div>
              </details>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={save}>{busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Save settings</Button>
            {note && <span className="text-xs text-foreground">{note}</span>}
          </div>
        </div>
      )}
    </section>
  );
}
