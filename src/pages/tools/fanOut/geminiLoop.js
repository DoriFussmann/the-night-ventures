import { engineLabel, engineStatus, engineStep } from "./api";

/**
 * Asks Gemini for a Run, stage by stage (answers, likely searches, Google checks), a few at a time, until
 * nothing is left or everything left has failed twice. The tab drives it; what is made is kept if it stops.
 * @param {{ onStatus?: (s: object) => void, stopped?: () => boolean }} [o]
 * @returns {Promise<object>} the last status
 */
export async function askGemini(companyId, runId, o = {}) {
  let s = await engineStatus(companyId, runId);
  o.onStatus?.(s);
  // Each answer, search and check gets two tries in all: one that fails twice is left for a later "Continue".
  const tries = {};
  const pick = (items, key, n) => {
    const out = items.filter((x) => (tries[key(x)] || 0) < 2).slice(0, n);
    for (const x of out) tries[key(x)] = (tries[key(x)] || 0) + 1;
    return out;
  };
  let labeled = false;
  let labelError = null;
  for (let i = 0; i < 400 && !o.stopped?.(); i += 1) {
    const captures = pick(s.captures.left, (c) => `c|${c.promptId}|${c.runNo}`, 4);
    // Once the answers are in, how each brand is named in them is labeled (Recommended, Listed, Qualified),
    // before the searches: the counts are then complete even if a later stage stops.
    if (!captures.length && (s.labelReady ?? s.searches.ready) && !labeled) {
      labeled = true;
      o.onStage?.("labeling");
      // A labeling failure does not hold the later stages back; it is raised once they are done.
      await labelGemini(companyId, runId).catch((err) => { labelError = err; });
    }
    const searches = captures.length || !s.searches.ready ? [] : pick(s.searches.left, (id) => `s|${id}`, 6);
    const serps = captures.length || searches.length || !s.serps.ready ? [] : pick(s.serps.left, (q) => `q|${q}`, 6);
    if (!captures.length && !searches.length && !serps.length) break;
    s = (await engineStep(companyId, runId, { captures, searches, serps })).status;
    o.onStatus?.(s);
  }
  if (labelError) throw new Error(`The answers could not be labeled (${labelError?.message || "unknown error"}). Everything else is in; try the labels again from Gemini's card.`);
  return s;
}

/** One line on where Gemini stands in a Run, for a progress note. */
export function geminiProgress(s) {
  if (!s) return "Asking Gemini…";
  const parts = [`answers ${s.captures.done} of ${s.captures.planned}`];
  if (s.searches.ready) parts.push(`likely searches ${s.searches.done} of ${s.searches.planned}`);
  if (s.serps.ready) parts.push(`Google checks ${s.serps.done} of ${s.serps.planned}`);
  return `Asking Gemini: ${parts.join(", ")}. Keep this tab open.`;
}

/** Labels how each brand is named in Gemini's answers, in rounds, until none is left or a round labels nothing. */
export async function labelGemini(companyId, runId) {
  let out = null;
  for (let i = 0; i < 6; i += 1) {
    out = (await engineLabel(companyId, runId)).labels;
    if (!out.left || !out.labeled) break;
  }
  return out;
}
