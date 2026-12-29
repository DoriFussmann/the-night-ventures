// Reads and writes for the Fan-Out Engine page. Rows are read and edited through
// Supabase directly; Claude and ChatGPT are reached through /api/fan-out.
import { supabase } from "@/lib/supabase";
import { INTENT_STAGE, cleanName, mergeSettings, scenarioNumber, sortPrompts } from "../../../../lib/fan-out/core.js";

const ENDPOINT = "/api/fan-out";
/** Run columns the page lists; the full answer and raw reply are read per run, on demand. */
const RUN_COLS = "id, scenario_run_id, prompt_id, run_no, status, error, attempts, model, ran_at, seconds, cost, fan_out, search_results, cited, searched, brands, own_cited_urls";

const ok = (res, what) => {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
};

async function post(action, companyId, body = {}) {
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw new Error("Not signed in");
  const res = await fetch(`${ENDPOINT}?action=${encodeURIComponent(action)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action, companyId, ...body }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `Request failed (${res.status})`);
  return out;
}

/** A suggested name and the saved Situations close to this one. Nothing is saved. */
export const checkSituation = (companyId, situation, situationId = "") => post("check", companyId, { situation, situationId });
/** The six personas, or with `only` (a persona key) that one again. */
export const writePersonas = (companyId, situationId, only = "") => post("personas", companyId, { situationId, only });
/** The check before freezing: a reader who sees only the prompts flags any that steer, list kinds of solution, or ask a different question than the rest of their persona. */
export const reviewPrompts = (companyId, situationId) => post("review", companyId, { situationId });
/** All prompts again, or with promptId only that one, in new words. */
export const writePrompts = (companyId, situationId, promptId = "") => post("prompts", companyId, { situationId, promptId });
/** Opens a Run (the Baseline if the Scenario has none). Nothing is asked of ChatGPT yet. */
/** `mini`: a mini run, every prompt asked once. */
/** `engines`: the engines the Run asks (any of "chatgpt", "gemini", "ai_mode"); every engine when left out. */
export const startRun = (companyId, situationId, mini = false, engines = null) => post("start_run", companyId, { situationId, ...(mini ? { mini: true } : {}), ...(Array.isArray(engines) ? { engines } : {}) });
export const runStep = (companyId, scenarioRunId, calls) => post("run", companyId, { scenarioRunId, calls });
/** Ends a Run: records the actual cost and labels the mentions. */
export const finishRun = (companyId, scenarioRunId, stopped = false) => post("finish_run", companyId, { scenarioRunId, stopped });
export const labelRun = (companyId, scenarioRunId) => post("label", companyId, { scenarioRunId });
/** The score of every Run of a Scenario, calculated now from the stored answers and today's brand list. */
export const loadScore = (companyId, situationId) => post("score", companyId, { situationId });
/** Reads one result (a persona, or a prompt of an earlier format): the cited pages are read, then the AI's estimate of why and what to do. Its actions go to the company's list. */
/**
 * Reads one result: a persona is diagnosed rung by rung. `pass`: the pass it belongs to ({ id, cost }): the server
 * keeps the pass's spend under its id and holds it to the budget; `cost` is only used before migration 109.
 */
export const analyzePrompt = (companyId, scenarioRunId, promptId, pass = {}) => post("analyze", companyId, { scenarioRunId, promptId, passId: pass.id || "", passCost: pass.cost || 0 });
export const writeTakeaway = (companyId, scenarioRunId) => post("takeaway", companyId, { scenarioRunId });
/** Works out the actions of one Scenario from the readings of its latest Run. Answers `missing` (persona names) when a reading is needed first. */
export const writeActions = (companyId, situationId, pass = {}) => post("actions", companyId, { situationId, passId: pass.id || "", passCost: pass.cost || 0 });
/** A new pass id: every paid call made under it counts against one budget. */
export const newPassId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `p${Date.now()}${Math.random().toString(36).slice(2)}`);
/** Done, Decided, Dismiss or Reopen. Reopening where an open entry with the same key exists merges into it (`merged`, `message`). Answers the company's list. */
export const setActionStatus = (companyId, actionId, status) => post("action_status", companyId, { actionId, status });
/** An action "write a new article" as a draft brief in AEO Generation (asked twice, the same brief). Answers the brief and the company's list. */
export const makeActionBrief = (companyId, actionId, top = false) => post("action_brief", companyId, { actionId, top: Boolean(top) });

/** An action "upgrade an existing article" as draft additions in AEO Generation (asked twice, the same draft). Answers the modification and the company's list. */
export const makeActionAdditions = (companyId, actionId) => post("action_modify", companyId, { actionId });
/** Additions left waiting as a pull request, published now (their branch merged into the live site). */
export const publishModification = (companyId, modificationId) => post("modification_publish", companyId, { modificationId });
/** A draft of additions published to the site: committed and merged into the live branch. */
export const sendModification = (companyId, modificationId) => post("modification_send", companyId, { modificationId });
/** A draft of additions set aside; its action can be sent again. */
export const discardModification = (companyId, modificationId) => post("modification_discard", companyId, { modificationId });
/** Google's volume, difficulty, CPC and intent for the top keywords of a Run: kept ones, or one paid lookup (`again` pays for a new one). */
export const keywordFigures = (companyId, scenarioRunId, again = false) => post("keywords", companyId, { scenarioRunId, again: Boolean(again) });

/** The engine's admin settings: the defaults with what was saved on top. */
export async function loadEngineSettings() {
  const res = await supabase.from("fo_settings").select("values").eq("id", "global").maybeSingle();
  return mergeSettings(res.error ? {} : res.data?.values);
}

/** Saves the admin settings. Only what differs from the defaults needs to be in `values`. */
export async function saveEngineSettings(values) {
  ok(await supabase.from("fo_settings").upsert({ id: "global", values, updated_at: new Date().toISOString() }), "Settings");
  return mergeSettings(values);
}

/** When each Scenario of a company was last run (its latest Run that returned anything), for the re-run reminder. */
export async function lastRuns(companyId) {
  // Full Runs only: a mini run does not put off the reminder to run the Scenario again.
  // Nor does a Run that did not ask ChatGPT: the reminder is about the measurement the Scenario is read by.
  const rows = ok(await supabase.from("fo_scenario_runs").select("situation_id, started_at, finished_at, engines").eq("company_id", companyId).eq("mini", false).order("started_at", { ascending: false }).limit(1000), "Runs") || [];
  const out = {};
  for (const r of rows) if (!out[r.situation_id] && (!Array.isArray(r.engines) || r.engines.includes("chatgpt"))) out[r.situation_id] = r.finished_at || r.started_at;
  return out;
}

export async function listSituations(companyId) {
  return ok(await supabase.from("fo_situations").select("id, code, title, description, intent, step, stale_from, created_at, version").eq("company_id", companyId).order("created_at", { ascending: false }), "Situations") || [];
}

export async function loadSituation(id) {
  const [situation, prompts, results, scenarioRuns] = await Promise.all([
    supabase.from("fo_situations").select("*").eq("id", id).maybeSingle(),
    supabase.from("fo_prompts").select("*").eq("situation_id", id).is("archived_at", null),
    supabase.from("fo_prompt_results").select("id, scenario_run_id, prompt_id, verdict, close:stats->close, v:analysis->v, how, pages, analysis, details, updated_at").eq("situation_id", id),
    supabase.from("fo_scenario_runs").select("*").eq("situation_id", id).order("seq"),
  ]);
  const all = ok(scenarioRuns, "Runs") || [];
  const latest = all[all.length - 1];
  // Only the captures of the latest Run are listed on the page; earlier Runs are read by the score.
  const runs = latest ? ok(await supabase.from("fo_runs").select(RUN_COLS).eq("scenario_run_id", latest.id).order("run_no").limit(1000), "Runs") || [] : [];
  return { situation: ok(situation, "Situation"), prompts: sortPrompts(ok(prompts, "Prompts") || []), runs, results: ok(results, "Results") || [], scenarioRuns: all };
}

/** Takes a discovered brand off the Discovered card for this company. It is still counted wherever every named brand is counted. */
export async function ignoreBrand(companyId, name) {
  ok(await supabase.from("fo_ignored_brands").insert({ company_id: companyId, name: String(name).trim().slice(0, 80) }), "Ignore");
}

export async function restoreBrand(companyId, name) {
  ok(await supabase.from("fo_ignored_brands").delete().eq("company_id", companyId).ilike("name", String(name).trim().replace(/[%_\\]/g, "\\$&")), "Restore");
}

/** Adds a brand ChatGPT named to the tracked list, as a competitor. */
export async function trackBrand(companyId, name, brands) {
  const clean = String(name).trim().toLowerCase();
  if ((brands || []).some((b) => String(b.name).trim().toLowerCase() === clean)) throw new Error(`${name} is already on the tracked list.`);
  const row = { company_id: companyId, name: String(name).trim().slice(0, 80), is_own: false, sort: (brands || []).length };
  return ok(await supabase.from("pt_brands").insert(row).select("id, name, is_own").single(), "Brand");
}

/**
 * Says that a name ChatGPT used is the company itself (a founder's name, a product name): it becomes another
 * name of the company's own brand, so answers that use it count as naming the company.
 */
export async function aliasOwnBrand(companyId, name) {
  const alias = String(name).trim().slice(0, 80);
  const own = ok(await supabase.from("pt_brands").select("id, name, name_patterns").eq("company_id", companyId).eq("is_own", true).order("sort").limit(1).maybeSingle(), "Brand");
  if (!own) throw new Error("This company has no brand of its own on the tracked list yet. Add it in AEO Playbook › Prompt Tests first.");
  const names = [...new Set([...(own.name_patterns?.length ? own.name_patterns : [own.name]), alias])];
  return ok(await supabase.from("pt_brands").update({ name_patterns: names }).eq("id", own.id).select("id, name, name_patterns").single(), "Brand");
}

/** The user's answers to "should the company have been named here?" for a Scenario, one per persona. */
export async function loadGates(situationId) {
  return ok(await supabase.from("fo_gates").select("persona, verdict, reason, decided_at").eq("situation_id", situationId), "Answers") || [];
}

/**
 * Saves the answer for one persona of a Scenario ("ours", or "not_ours" with a reason of at most 200 characters).
 * It holds for every Run of the Scenario.
 */
export async function saveGate(companyId, situationId, persona, verdict, reason = "") {
  if (!["ours", "not_ours"].includes(verdict)) throw new Error("Unknown answer");
  const why = String(reason || "").trim().slice(0, 200);
  if (verdict === "not_ours" && !why) throw new Error("Say in a few words why this is not something you offer.");
  const row = { company_id: companyId, situation_id: situationId, persona, verdict, reason: why, decided_at: new Date().toISOString() };
  return ok(await supabase.from("fo_gates").upsert(row, { onConflict: "situation_id,persona" }).select("persona, verdict, reason, decided_at").single(), "Answer");
}

/** Takes back the answer for one persona: it counts again as "should have been named". */
export async function clearGate(situationId, persona) {
  ok(await supabase.from("fo_gates").delete().eq("situation_id", situationId).eq("persona", persona), "Answer");
}

/** The company's list of actions, from every Scenario: articles to write and changes to make by hand. */
export async function loadActions(companyId) {
  // Every action of the company, read in pages so that none is missed.
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const page = ok(await supabase.from("fo_actions").select("*").eq("company_id", companyId).order("created_at").order("id").range(from, from + 999), "Actions") || [];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

export async function loadRunDetail(id) {
  return ok(await supabase.from("fo_runs").select("answer, raw").eq("id", id).maybeSingle(), "Run");
}

export async function loadContentMap(companyId) {
  const [pillars, groups, own, ignored] = await Promise.all([
    supabase.from("aeo_pillars").select("id, code, name").eq("company_id", companyId).order("sort"),
    supabase.from("aeo_prompt_groups").select("id, code, name, pillar_id, status").eq("company_id", companyId).order("code"),
    supabase.from("pt_brands").select("id, name, name_patterns, is_own").eq("company_id", companyId).order("sort"),
    supabase.from("fo_ignored_brands").select("id, name").eq("company_id", companyId).order("name"),
  ]);
  const brands = ok(own, "Brands") || [];
  const brand = brands.find((b) => b.is_own);
  const names = brand ? [brand.name, ...(Array.isArray(brand.name_patterns) ? brand.name_patterns : [])] : [];
  const every = brands.flatMap((b) => [b.name, ...(Array.isArray(b.name_patterns) ? b.name_patterns : [])]);
  return {
    pillars: ok(pillars, "Pillars") || [],
    groups: ok(groups, "Topics") || [],
    brands: brands.map((b) => ({ id: b.id, name: b.name, is_own: b.is_own })),
    // Discovered brands the company chose not to track.
    ignored: ignored.error ? [] : ignored.data || [],
    ownNames: [...new Set(names.map((n) => String(n || "").trim()).filter((n) => n.length >= 2))],
    // Own brand and competitors, with aliases: prompts are unbranded.
    allNames: [...new Set(every.map((n) => String(n || "").trim()).filter((n) => n.length >= 2))],
  };
}

/**
 * The three inputs of step 1 as stored. The legacy Stage and Direction columns still have constraints, so they are
 * written from the Intent; nothing reads them for new Scenarios.
 */
export function situationRow(input) {
  return {
    description: String(input.description || "").trim(),
    intent: input.intent,
    comments: String(input.comments || "").trim(),
    stage: INTENT_STAGE[input.intent] || null,
    direction: "recommend",
  };
}

/**
 * The serial number the next Scenario of a company gets, read from the database now (not from the list on the
 * page, which can be out of date or empty). Scenario 12 has the code F012.
 */
export async function nextScenarioNumber(companyId) {
  const rows = ok(await supabase.from("fo_situations").select("code").eq("company_id", companyId), "Scenarios") || [];
  return rows.reduce((m, r) => Math.max(m, scenarioNumber(r.code)), 0) + 1;
}

/**
 * Saves a new Situation to the bank. The serial number is taken from the database at this moment, and the code is unique per company: if two are
 * saved at once, the second takes the next number. The name carries neither the number nor the Intent.
 */
export async function createSituation(companyId, { situation, title, scale = null }) {
  const settings = await loadEngineSettings();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const number = await nextScenarioNumber(companyId);
    const row = {
      company_id: companyId,
      code: `F${String(number).padStart(3, "0")}`,
      version: 2,
      runs: settings.runs_per_prompt,
      title: cleanName(title).slice(0, 160),
      ...situationRow(situation),
      // Written for a spot on the scale: where it was aimed, kept to compare with where its Run lands.
      ...(scale ? { details: { scale } } : {}),
    };
    const res = await supabase.from("fo_situations").insert(row).select("*").single();
    if (!res.error) return res.data;
    if (res.error.code !== "23505") throw new Error(`Situation: ${res.error.message}`);
  }
  throw new Error("Another Scenario was being saved at the same moment. Try again.");
}

export async function updateSituation(id, patch) {
  return ok(await supabase.from("fo_situations").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).select("*").single(), "Situation");
}

export async function deleteSituation(id) {
  ok(await supabase.from("fo_situations").delete().eq("id", id), "Situation");
}

const hasRuns = async (promptId) => {
  const res = await supabase.from("fo_runs").select("id", { count: "exact", head: true }).eq("prompt_id", promptId);
  if (res.error) throw new Error(`Runs: ${res.error.message}`);
  return (res.count || 0) > 0;
};

/** The user's own prompt, added to a persona. It is read with that persona's prompts. */
export async function addPrompt(situation, persona, prompt, sort) {
  const row = { company_id: situation.company_id, situation_id: situation.id, form: "medium", persona, style: null, prompt, sort, origin: "user", angle: "" };
  return ok(await supabase.from("fo_prompts").insert(row).select("*").single(), "Prompt");
}

/**
 * New wording for a prompt. If the prompt already has runs, it is archived and the new wording is saved
 * as a new prompt in its place, so every stored run stays tied to the exact text that produced it.
 */
export async function savePromptText(prompt, text) {
  if (!(await hasRuns(prompt.id))) {
    return ok(await supabase.from("fo_prompts").update({ prompt: text, updated_at: new Date().toISOString() }).eq("id", prompt.id).select("*").single(), "Prompt");
  }
  // The new wording is saved first, so a failed save leaves the old prompt in place.
  const row = { company_id: prompt.company_id, situation_id: prompt.situation_id, form: prompt.form, prompt: text, sort: prompt.sort, origin: prompt.origin, angle: prompt.angle, angle_no: prompt.angle_no ?? null, persona: prompt.persona ?? null, style: prompt.style ?? null };
  const made = ok(await supabase.from("fo_prompts").insert(row).select("*").single(), "Prompt");
  ok(await supabase.from("fo_prompts").update({ archived_at: new Date().toISOString() }).eq("id", prompt.id), "Prompt");
  return made;
}

/** Takes a prompt out of the Scenario. One with runs is archived, so its raw runs are kept. */
export async function removePrompt(prompt) {
  if (await hasRuns(prompt.id)) ok(await supabase.from("fo_prompts").update({ archived_at: new Date().toISOString() }).eq("id", prompt.id), "Prompt");
  else ok(await supabase.from("fo_prompts").delete().eq("id", prompt.id), "Prompt");
}


/** What ChatGPT searched across every Scenario of the company (the latest finished Run of each), counted on the server. */
export const loadCompanySearches = (companyId) => post("searches", companyId);
/** Keywords to promote, across the company's Scenarios, ranked by impact. `lookup`: get Google's figures (one paid call). */
export const companyKeywords = (companyId, { lookup = false, again = false } = {}) => post("company_keywords", companyId, { lookup, again });
/** Every Scenario of the company by % Named in its latest finished Run: { points, unplaced, hasOwnBrand, range }. */
export const loadScale = (companyId) => post("scale", companyId);
/** A Situation and an Intent written for a spot on the scale, from its two neighbors. Nothing is saved. */
export const writeBetween = (companyId, target) => post("between", companyId, { target });

/** A pilot of a Scenario (`set`: "gemini", "gemini2" or "aimode"): where it stands, one step of up to four captures, one step of Google checks. */
export const pilotStatus = (companyId, situationId, set) => post("pilot_status", companyId, { situationId, set });
export const pilotStep = (companyId, situationId, set, calls) => post("pilot_step", companyId, { situationId, set, calls });
export const pilotSerp = (companyId, situationId, set, queries) => post("pilot_serp", companyId, { situationId, set, queries });

/** Another engine in a Run (`engine`: "gemini", the default, or "ai_mode"): where it stands, one step of work, and what to show. */
export const engineStatus = (companyId, scenarioRunId, engine) => post("engine_status", companyId, { scenarioRunId, engine });
export const engineStep = (companyId, scenarioRunId, work, engine) => post("engine_step", companyId, { scenarioRunId, ...work, engine });
export const engineSummary = (companyId, scenarioRunId, engine) => post("engine_summary", companyId, { scenarioRunId, engine });
/** % Named by engine (Gemini, Google AI Mode) for Runs of a Scenario: { runs: { [runId]: { gemini?, ai_mode? } } }. */
export const engineTrend = (companyId, situationId, runIds) => post("engine_trend", companyId, { situationId, runIds });
export const engineLabel = (companyId, scenarioRunId) => post("engine_label", companyId, { scenarioRunId });
