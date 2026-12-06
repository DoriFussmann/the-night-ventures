import React, { useEffect, useRef, useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { DEFAULT_AUTHOR } from "../articleGeneration/publishToSite";
import { saveLetterHero } from "./letterHero";
import {
  LETTER_MESSAGES,
  LETTER_SOURCE,
  allowedLetterSource,
  canMakeLetterImage,
  apexOfDomain,
  companyPillars,
  fetchLetter,
  letterPillarFields,
  letterProblems,
  letterToArticleRow,
  replaceDecision,
  replacementPatch,
  suggestPillar,
} from "./letterImport";

/** Publish-schedule items that still act on their article. */
const OPEN_SCHEDULE_STATUSES = ["to_write", "scheduled", "publishing", "failed"];

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

const PUSH_AGAIN = "Push the letter again from Rupert.";

/** An error after the (single-use) link was fetched: the remedy is pushing again. */
function afterFetch(text) {
  const t = String(text || "").trim();
  return /Rupert/.test(t) ? t : `${t} ${PUSH_AGAIN}`;
}

function saveErrorMessage(error) {
  if (error?.code === "23514") {
    return afterFetch("The library cannot take letters yet (a database update is still to be applied), so nothing was imported.");
  }
  if (error?.code === "23505") {
    return afterFetch("An article with this address was added in the meantime, so nothing was imported.");
  }
  return afterFetch(`The letter could not be saved, so nothing was imported (${error?.message || "database error"}).`);
}

export const IMAGE_BUSY_REASON = "An image is being made for a letter. Wait for it to finish.";
export const BULK_RUNNING_REASON = "“Fix & publish drafts” is running. Images wait until it finishes.";

function elapsedLabel(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * The company's pillars for the Related Pillar select (see companyPillars).
 * A failed read is an error, never "no pillars": the keyword map is read only when the
 * AEO Playbook genuinely has none.
 * @returns {Promise<{ pillars: Array<{ keyword: string, label: string, published: number }>, error: string }>}
 */
async function loadPillars(companyId, libraryRows) {
  const aeo = await supabase.from("aeo_pillars").select("name, topic_name, sort").eq("company_id", companyId).order("sort");
  if (aeo.error) return { pillars: [], error: aeo.error.message || "read failed" };
  let coveragePillars = [];
  const fromPlaybook = companyPillars({ aeoPillars: aeo.data || [] });
  if (!fromPlaybook.length) {
    const coverage = await supabase.from("content_coverage").select("pillars").eq("company_id", companyId).maybeSingle();
    if (coverage.error) return { pillars: [], error: coverage.error.message || "read failed" };
    coveragePillars = coverage.data?.pillars || [];
  }
  return { pillars: companyPillars({ aeoPillars: aeo.data || [], coveragePillars, libraryRows }), error: "" };
}

/**
 * Shown on the Articles page when it opens with ?import_letter=<export URL>.
 * 1. Asks first ("Get the letter"), then fetches the letter from the company's own site.
 * 2. Shows the Related Pillar, preselected, and saves the letter as a draft on "Import".
 * 3. Makes the hero image for that letter right away (the paid image step of
 *    "Fix & publish drafts", without publishing), so the CEO only opens it and clicks Publish.
 * Nothing from the letter is rendered as HTML.
 *
 * @param {{
 *   companyId: string,
 *   importUrl: string,
 *   publishedSlugs?: string[] | null,
 *   libraryRows?: object[],
 *   onClearParam: () => void,
 *   onImported: (row: object) => void,
 *   onRowUpdated?: (row: object) => void,
 *   onImageBusy?: (rowId: string, busy: boolean) => void,
 *   imageBusyIds?: Set<string>,
 *   bulkRunning?: boolean,
 *   onOpen: (row: object) => void,
 *   onClose: () => void,
 * }} props
 */
export default function LetterImportCard({
  companyId,
  importUrl,
  publishedSlugs,
  libraryRows,
  onClearParam,
  onImported,
  onRowUpdated,
  onImageBusy,
  imageBusyIds,
  bulkRunning = false,
  onOpen,
  onClose,
}) {
  // checking | confirm | refused | fetching | review | saving | done | error
  const [phase, setPhase] = useState("checking");
  const [message, setMessage] = useState("");
  const [domain, setDomain] = useState("");
  const [pending, setPending] = useState(null); // { letter, row, existing }
  const [pillars, setPillars] = useState([]);
  const [pillarsError, setPillarsError] = useState("");
  const [pillarsLoading, setPillarsLoading] = useState(false);
  const [pillar, setPillar] = useState("");
  const [suggested, setSuggested] = useState("");
  const [saved, setSaved] = useState(null);
  const [problems, setProblems] = useState({ blocking: [], advisory: [] });
  // idle | waiting | running | ready | failed
  const [image, setImage] = useState({ state: "idle", startedAt: 0, reason: "" });
  const [now, setNow] = useState(Date.now());
  const clearedRef = useRef(false);
  const busyRef = useRef(false);
  const imageRunsRef = useRef(new Set());
  // The letter's Short Answer as sent (the scene's angle) while it is in memory.
  const shortAnswerRef = useRef("");
  const [note, setNote] = useState("");
  // The automatic image waits here while "Fix & publish drafts" runs.
  const waitingRowRef = useRef(null);

  const clearParam = () => {
    if (clearedRef.current) return;
    clearedRef.current = true;
    onClearParam?.();
  };

  useEffect(() => {
    let cancelled = false;
    clearedRef.current = false;
    setPhase("checking");
    setMessage("");
    setPending(null);
    setSaved(null);
    setProblems({ blocking: [], advisory: [] });
    setImage({ state: "idle", startedAt: 0, reason: "" });
    (async () => {
      const { data, error } = await supabase
        .from("company_profiles")
        .select("domain")
        .eq("company_id", companyId)
        .maybeSingle();
      if (cancelled) return;
      const stored = String(data?.domain || "");
      if (error || !apexOfDomain(stored) || !allowedLetterSource(importUrl, stored)) {
        setPhase("refused");
        setMessage(
          error
            ? `Could not check the link (${error.message || "database error"}), so nothing was imported.`
            : LETTER_MESSAGES.notOurSite
        );
        clearParam();
        return;
      }
      setDomain(stored);
      setPhase("confirm");
    })();
    return () => {
      cancelled = true;
    };
    // The check runs once per link; onClearParam is a fresh closure each render.
  }, [companyId, importUrl]);

  // Elapsed time while the image is being made.
  useEffect(() => {
    if (image.state !== "running") return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [image.state]);

  /** Is the existing draft tied to a schedule item or a brief? */
  const draftLinks = async (existing) => {
    const [schedule, briefs] = await Promise.all([
      supabase
        .from("publish_schedule_items")
        .select("id")
        .eq("company_id", companyId)
        .eq("generated_article_id", existing.id)
        .in("status", OPEN_SCHEDULE_STATUSES)
        .limit(1),
      supabase
        .from("aeo_briefs")
        .select("id")
        .eq("company_id", companyId)
        .eq("generated_article_id", existing.id)
        .limit(1),
    ]);
    const failed = schedule.error || briefs.error;
    if (failed) throw new Error(afterFetch(`Could not check the library, so nothing was imported (${failed.message || "database error"}).`));
    return { scheduled: (schedule.data || []).length > 0, briefed: (briefs.data || []).length > 0 };
  };

  const save = async (row, existing) => {
    const query = existing
      ? supabase
          .from("generated_articles")
          .update(replacementPatch(row))
          .eq("id", existing.id)
          .eq("company_id", companyId)
          .eq("source", LETTER_SOURCE)
          .neq("status", "published")
          .is("published_url", null)
          .is("published_at", null)
          .is("last_synced_at", null)
      : supabase.from("generated_articles").insert(row);
    const { data, error } = await query.select().maybeSingle();
    if (error) throw new Error(saveErrorMessage(error));
    if (!data) throw new Error(existing ? LETTER_MESSAGES.replaceRefused : LETTER_MESSAGES.publishedTaken);
    return data;
  };

  /**
   * The hero image for the letter this card just saved: the art-director path
   * (letterHero.saveLetterHero → sceneHero.makeHero), never a publish step.
   * Letters only; one run at a time per row. Automatic run: skipped when the row
   * records an image (a replaced earlier import keeps its image); a new import always
   * gets a fresh image (an object a deleted draft left at <companyId>/<slug>.png is
   * overwritten). "Make another image" (another: true) always runs; if it fails, the
   * earlier image is kept.
   */
  const makeImage = async (row, { another = false, direction = "" } = {}) => {
    if (!canMakeLetterImage(row) || imageRunsRef.current.has(row.id) || imageBusyIds?.has(row.id)) return;
    const hadImage = Boolean(String(row.hero_storage_path || "").trim());
    if (hadImage && !another) {
      setImage({ state: "ready", startedAt: 0, reason: "" });
      return;
    }
    if (bulkRunning) {
      if (another) return;
      // Never alongside a bulk publish: start when it finishes.
      waitingRowRef.current = row;
      setImage({ state: "waiting", startedAt: 0, reason: "" });
      return;
    }
    imageRunsRef.current.add(row.id);
    setImage({ state: "running", startedAt: Date.now(), reason: "" });
    onImageBusy?.(row.id, true);
    try {
      const data = await saveLetterHero({ companyId, row, note: direction, shortAnswer: shortAnswerRef.current });
      setSaved(data);
      onRowUpdated?.(data);
      setNote("");
      setImage({ state: "ready", startedAt: 0, reason: "" });
    } catch (err) {
      const reason = err?.message || "unknown error";
      const kept = err?.earlierKept !== false;
      setImage(
        hadImage
          ? { state: "ready", startedAt: 0, reason: `The new image could not be made: ${reason}.${kept ? " The earlier image is kept." : ""}` }
          : { state: "failed", startedAt: 0, reason }
      );
    } finally {
      imageRunsRef.current.delete(row.id);
      onImageBusy?.(row.id, false);
    }
  };

  // Start a waiting automatic image once the bulk publish has finished.
  useEffect(() => {
    if (bulkRunning || !waitingRowRef.current) return;
    const row = (libraryRows || []).find((r) => r.id === waitingRowRef.current.id) || waitingRowRef.current;
    waitingRowRef.current = null;
    makeImage(row);
    // makeImage reads the latest props when it runs.
  }, [bulkRunning]);

  const finish = (row) => {
    setSaved(row);
    setProblems(
      letterProblems(row, {
        domain,
        publishedSlugs: Array.isArray(publishedSlugs) ? publishedSlugs : undefined,
      })
    );
    setPhase("done");
    onImported?.(row);
    makeImage(row);
  };

  /** Step 1: fetch the letter (the link is single-use), work out the pillar and any draft it replaces. */
  const getLetter = async () => {
    if (phase !== "confirm" || busyRef.current) return;
    busyRef.current = true;
    // The link is single-use: once fetched it cannot run again, so take it out of the address bar now.
    clearParam();
    setPhase("fetching");
    setMessage("");
    try {
      const letter = await fetchLetter(importUrl);
      const loaded = await loadPillars(companyId, libraryRows);
      const list = loaded.pillars;
      const row = letterToArticleRow(letter, { companyId, today: todayIsoDate(), author: DEFAULT_AUTHOR, domain });
      const { data: existing, error } = await supabase
        .from("generated_articles")
        .select("id, status, title, source, pillar_keyword, hero_storage_path, hero_source, published_url, published_at, last_synced_at")
        .eq("company_id", companyId)
        .eq("slug", row.slug)
        .maybeSingle();
      if (error) throw new Error(afterFetch(`Could not check the library, so nothing was imported (${error.message || "database error"}).`));
      if (existing) {
        const quick = replaceDecision(existing);
        if (!quick.ok) throw new Error(/** @type {{ message: string }} */ (quick).message);
        const decision = replaceDecision(existing, await draftLinks(existing));
        if (!decision.ok) throw new Error(/** @type {{ message: string }} */ (decision).message);
      }
      const suggestion = suggestPillar(letter, list)?.keyword || "";
      const earlier = String(existing?.pillar_keyword || "").trim();
      const options = earlier && !list.some((p) => p.keyword === earlier)
        ? [...list, { keyword: earlier, label: earlier, published: 0 }]
        : list;
      setPillars(options);
      setPillarsError(loaded.error);
      setSuggested(suggestion);
      setPillar(earlier || suggestion);
      setPending({ letter, row, existing: existing || null });
      setPhase("review");
    } catch (err) {
      setMessage(err?.message || "The import failed, so nothing was imported.");
      setPhase("error");
    } finally {
      busyRef.current = false;
    }
  };

  /** Step 2: save the letter with its Related Pillar. */
  const runImport = async () => {
    if (phase !== "review" || !pending || busyRef.current) return;
    if (pillarsError || pillarsLoading) return;
    if (pillars.length > 0 && !pillar) return;
    busyRef.current = true;
    setPhase("saving");
    try {
      shortAnswerRef.current = String(pending.letter?.short_answer || "");
      const row = {
        ...pending.row,
        ...letterPillarFields({ pillarKeyword: pillar, targetKeyword: pending.row.target_keyword, title: pending.row.title }),
      };
      finish(await save(row, pending.existing));
    } catch (err) {
      setMessage(err?.message || "The import failed, so nothing was imported.");
      setPhase("error");
    } finally {
      setPending(null);
      busyRef.current = false;
    }
  };

  /** Reload only the pillar list (the fetched letter stays in memory). */
  const retryPillars = async () => {
    if (!pending || pillarsLoading) return;
    setPillarsLoading(true);
    try {
      const loaded = await loadPillars(companyId, libraryRows);
      if (loaded.error) {
        setPillarsError(loaded.error);
        return;
      }
      const earlier = String(pending.existing?.pillar_keyword || "").trim();
      const list = earlier && !loaded.pillars.some((p) => p.keyword === earlier)
        ? [...loaded.pillars, { keyword: earlier, label: earlier, published: 0 }]
        : loaded.pillars;
      const suggestion = suggestPillar(pending.letter, loaded.pillars)?.keyword || "";
      setPillars(list);
      setSuggested(suggestion);
      setPillar(earlier || suggestion);
      setPillarsError("");
    } finally {
      setPillarsLoading(false);
    }
  };

  const cancel = () => {
    clearParam();
    onClose?.();
  };

  const tone =
    phase === "refused" || phase === "error" || (phase === "done" && image.state === "failed")
      ? "border-destructive/30 bg-destructive/5"
      : phase === "done"
        ? problems.blocking.length || problems.advisory.length
          ? "border-amber-200 bg-amber-50"
          : "border-emerald-200 bg-emerald-50"
        : "border-border bg-muted/30";

  const noPillars = pillars.length === 0 && !pillarsError;
  // The letter as it is now in the library (it may have been edited or published since import).
  const current = saved ? (libraryRows || []).find((r) => r.id === saved.id) || saved : null;

  return (
    <div className={`rounded-lg border px-4 py-3 space-y-2 ${tone}`} role="status">
      <div className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Mail className="h-4 w-4 shrink-0" />
        {phase === "done" ? "The letter is in your library as a draft." : "Import a letter from Rupert"}
      </div>

      {phase === "checking" ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Checking the link…
        </p>
      ) : null}

      {phase === "confirm" ? (
        <>
          <p className="text-sm text-foreground">
            Import a letter from {apexOfDomain(domain)}? You choose its Related Pillar next. It is saved here as a
            draft. Nothing is published. The link works once: after this, cancelling or closing the tab means
            pushing again from Rupert.
          </p>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={getLetter}>
              Get the letter
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </>
      ) : null}

      {phase === "fetching" || phase === "saving" ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {phase === "fetching" ? "Getting the letter…" : "Saving the letter…"}
        </p>
      ) : null}

      {phase === "review" && pending ? (
        <>
          <p className="text-sm text-foreground">“{pending.row.title}”</p>
          {pillarsError ? (
            <div className="space-y-1">
              <p className="text-sm text-destructive">The pillars could not be loaded.</p>
              <Button type="button" size="sm" variant="outline" disabled={pillarsLoading} onClick={retryPillars}>
                {pillarsLoading ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : null}
                Try again
              </Button>
            </div>
          ) : noPillars ? (
            <p className="text-sm text-muted-foreground">
              This company has no pillars yet, so the letter is imported without a Related Pillar.
            </p>
          ) : (
            <div className="space-y-1">
              <label htmlFor="letter-related-pillar" className="text-xs font-medium text-foreground">
                Related Pillar
              </label>
              <select
                id="letter-related-pillar"
                className="block h-9 w-full max-w-md rounded-md border border-input bg-background px-2 text-sm"
                value={pillar}
                onChange={(e) => setPillar(e.target.value)}
              >
                <option value="">Choose a pillar…</option>
                {pillars.map((p) => (
                  <option key={p.keyword} value={p.keyword}>
                    {p.label}
                    {p.keyword === suggested ? " (suggested)" : ""}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                {pending.existing?.pillar_keyword
                  ? "The pillar chosen for the earlier import is selected. Change it if it fits better elsewhere."
                  : suggested
                    ? "Suggested from the letter's keywords, tags and title. Change it if another pillar fits better."
                    : "No pillar shares words with the letter. Choose the one it belongs to."}
              </p>
            </div>
          )}
          {pending.existing ? (
            <p className="text-sm text-foreground">
              An earlier import of this letter is in the library as a draft: “
              {pending.existing.title || pending.row.slug}”. Importing replaces its title, description, text, tags,
              keywords, FAQs, links and Related Pillar with this letter, and any edits made to it here are lost.
              {pending.existing.hero_storage_path ? " The earlier draft's image is kept." : ""}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={Boolean(pillarsError) || pillarsLoading || (!noPillars && !pillar)}
              onClick={runImport}
            >
              {pending.existing ? "Replace the draft" : "Import"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setPending(null);
                setMessage(
                  pending.existing
                    ? "Nothing was imported. The draft was left as it was."
                    : "Nothing was imported. Push the letter again from Rupert to import it."
                );
                setPhase("error");
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : null}

      {phase === "refused" || phase === "error" ? (
        <>
          <p className="text-sm text-destructive">{message}</p>
          <Button type="button" size="sm" variant="outline" onClick={onClose}>
            Close
          </Button>
        </>
      ) : null}

      {phase === "done" && saved ? (
        <>
          <p className="text-sm text-foreground">
            “{saved.title}”{saved.pillar_keyword ? ` · Related Pillar: ${saved.pillar_keyword}` : ""}
          </p>
          {problems.blocking.length ? (
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                Fix these in the article first. It cannot be published until they are fixed:
              </p>
              <ul className="list-disc pl-5 text-sm text-foreground space-y-0.5">
                {problems.blocking.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {problems.advisory.length ? (
            <div className="space-y-1">
              <p className="text-sm text-foreground">Worth fixing too:</p>
              <ul className="list-disc pl-5 text-sm text-foreground space-y-0.5">
                {problems.advisory.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {!problems.blocking.length && !problems.advisory.length ? (
            <p className="text-sm text-foreground">It passes the article checks.</p>
          ) : null}

          {image.state === "waiting" ? (
            <p className="text-sm text-muted-foreground">
              The image starts when “Fix &amp; publish drafts” finishes. Keep this tab open.
            </p>
          ) : null}
          {image.state === "running" ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Making the image… {elapsedLabel(now - image.startedAt)}. This can take a minute; keep this tab open.
            </p>
          ) : null}
          {image.state === "ready" ? (
            <>
              {image.reason ? <p className="text-sm text-destructive">{image.reason}</p> : null}
              <p className="text-sm font-medium text-foreground">
                {problems.blocking.length
                  ? "The image is ready. Open the letter, fix the points above, then click Publish."
                  : "The image is ready. Open the letter and click Publish."}
              </p>
              {canMakeLetterImage(current) ? (
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      aria-label="Direction for the new image (optional)"
                      className="h-8 w-full max-w-sm rounded-md border border-input bg-background px-2 text-sm"
                      placeholder="Optional: e.g. a term sheet and a calculator, morning light"
                      maxLength={300}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={Boolean(imageBusyIds?.has(current.id)) || bulkRunning}
                      title={bulkRunning ? BULK_RUNNING_REASON : undefined}
                      onClick={() => makeImage(current, { another: true, direction: note })}
                    >
                      Make another image
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {bulkRunning ? BULK_RUNNING_REASON : "Each image costs about the same as an article image."}
                  </p>
                </div>
              ) : null}
            </>
          ) : null}
          {image.state === "failed" ? (
            <p className="text-sm text-destructive">
              The letter is imported, but the image could not be made: {image.reason}. Open the letter and use Add
              image, or try again.
            </p>
          ) : null}

          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={() => onOpen?.(saved)}>
              Open it
            </Button>
            {image.state === "failed" ? (
              <Button type="button" size="sm" variant="outline" disabled={bulkRunning} onClick={() => makeImage(current)}>
                Try again
              </Button>
            ) : null}
            <Button type="button" size="sm" variant="outline" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
