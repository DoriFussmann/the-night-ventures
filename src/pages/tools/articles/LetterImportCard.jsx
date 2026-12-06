import React, { useEffect, useRef, useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { DEFAULT_AUTHOR } from "../articleGeneration/publishToSite";
import { loadCompanyPositioning } from "../articleGeneration/singleArticle";
import { generateHeroPatch, heroExists } from "./publishDrafts";
import {
  LETTER_MESSAGES,
  LETTER_SOURCE,
  allowedLetterSource,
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

function saveErrorMessage(error) {
  if (error?.code === "23514") {
    return "The library cannot take letters yet (a database update is still to be applied), so nothing was imported.";
  }
  if (error?.code === "23505") {
    return "An article with this address was added in the meantime, so nothing was imported. Push the letter again from Rupert.";
  }
  return `The letter could not be saved, so nothing was imported. ${error?.message || ""}`.trim();
}

function elapsedLabel(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The company's pillars for the Related Pillar select (see companyPillars). */
async function loadPillars(companyId, libraryRows) {
  const [aeo, coverage] = await Promise.all([
    supabase.from("aeo_pillars").select("name, topic_name, sort").eq("company_id", companyId).order("sort"),
    supabase.from("content_coverage").select("pillars").eq("company_id", companyId).maybeSingle(),
  ]);
  return companyPillars({
    aeoPillars: aeo.error ? [] : aeo.data || [],
    coveragePillars: coverage.error ? [] : coverage.data?.pillars || [],
    libraryRows,
  });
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
  onOpen,
  onClose,
}) {
  // checking | confirm | refused | fetching | review | saving | done | error
  const [phase, setPhase] = useState("checking");
  const [message, setMessage] = useState("");
  const [domain, setDomain] = useState("");
  const [pending, setPending] = useState(null); // { letter, row, existing }
  const [pillars, setPillars] = useState([]);
  const [pillar, setPillar] = useState("");
  const [suggested, setSuggested] = useState("");
  const [saved, setSaved] = useState(null);
  const [problems, setProblems] = useState({ blocking: [], advisory: [] });
  // idle | running | ready | failed
  const [image, setImage] = useState({ state: "idle", startedAt: 0, reason: "" });
  const [now, setNow] = useState(Date.now());
  const clearedRef = useRef(false);
  const busyRef = useRef(false);
  const imageRunsRef = useRef(new Set());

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
    if (failed) throw new Error(`Could not check the library, so nothing was imported. ${failed.message || ""}`.trim());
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
          .is("hero_storage_path", null)
          .is("published_url", null)
          .is("published_at", null)
          .is("last_synced_at", null)
          .is("hero_source", null)
      : supabase.from("generated_articles").insert(row);
    const { data, error } = await query.select().maybeSingle();
    if (error) throw new Error(saveErrorMessage(error));
    if (!data) throw new Error(existing ? LETTER_MESSAGES.replaceRefused : LETTER_MESSAGES.publishedTaken);
    return data;
  };

  /**
   * The hero image for the letter this card just saved: the image step of
   * "Fix & publish drafts" (generateHeroPatch), never the publish step.
   * Letters only; once per row (a failure can be retried by hand); skipped when it has one.
   */
  const makeImage = async (row) => {
    if (!row?.id || row.source !== LETTER_SOURCE || imageRunsRef.current.has(row.id)) return;
    imageRunsRef.current.add(row.id);
    setImage({ state: "running", startedAt: Date.now(), reason: "" });
    try {
      if (String(row.hero_storage_path || "").trim() || (await heroExists(companyId, row))) {
        setImage({ state: "ready", startedAt: 0, reason: "" });
        return;
      }
      const positioning = await loadCompanyPositioning(companyId);
      const { patch } = await generateHeroPatch({ companyId, row, positioning });
      const { data, error } = await supabase
        .from("generated_articles")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", row.id)
        .eq("company_id", companyId)
        .eq("source", LETTER_SOURCE)
        .is("hero_storage_path", null)
        .select()
        .maybeSingle();
      if (error) throw new Error(`the image was made but could not be saved on the letter (${error.message || "database error"})`);
      if (data) {
        setSaved(data);
        onRowUpdated?.(data);
      }
      setImage({ state: "ready", startedAt: 0, reason: "" });
    } catch (err) {
      imageRunsRef.current.delete(row.id);
      setImage({ state: "failed", startedAt: 0, reason: err?.message || "unknown error" });
    }
  };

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
      const [letter, list] = await Promise.all([fetchLetter(importUrl), loadPillars(companyId, libraryRows)]);
      const row = letterToArticleRow(letter, { companyId, today: todayIsoDate(), author: DEFAULT_AUTHOR, domain });
      const { data: existing, error } = await supabase
        .from("generated_articles")
        .select("id, status, title, source, pillar_keyword, hero_storage_path, hero_source, published_url, published_at, last_synced_at")
        .eq("company_id", companyId)
        .eq("slug", row.slug)
        .maybeSingle();
      if (error) throw new Error(`Could not check the library, so nothing was imported. ${error.message || ""}`.trim());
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
    if (pillars.length > 0 && !pillar) return;
    busyRef.current = true;
    setPhase("saving");
    try {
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

  const noPillars = pillars.length === 0;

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
            draft. Nothing is published.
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
          {noPillars ? (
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
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={!noPillars && !pillar} onClick={runImport}>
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

          {image.state === "running" ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Making the image… {elapsedLabel(now - image.startedAt)}. This can take a minute; keep this tab open.
            </p>
          ) : null}
          {image.state === "ready" ? (
            <p className="text-sm font-medium text-foreground">
              {problems.blocking.length
                ? "The image is ready. Open the letter, fix the points above, then click Publish."
                : "The image is ready. Open the letter and click Publish."}
            </p>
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
              <Button type="button" size="sm" variant="outline" onClick={() => makeImage(saved)}>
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
