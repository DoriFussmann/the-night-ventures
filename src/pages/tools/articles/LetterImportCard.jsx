import React, { useEffect, useRef, useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { DEFAULT_AUTHOR } from "../articleGeneration/publishToSite";
import {
  LETTER_MESSAGES,
  allowedLetterSource,
  apexOfDomain,
  fetchLetter,
  letterProblems,
  letterToArticleRow,
  replaceDecision,
  replacementPatch,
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

/**
 * Shown on the Articles page when it opens with ?import_letter=<export URL>.
 * Asks first, then fetches the letter from the company's own site and saves it
 * as a drafted library row. Nothing from the letter is rendered as HTML.
 *
 * @param {{
 *   companyId: string,
 *   importUrl: string,
 *   publishedSlugs?: string[] | null,
 *   onClearParam: () => void,
 *   onImported: (row: object) => void,
 *   onOpen: (row: object) => void,
 *   onClose: () => void,
 * }} props
 */
export default function LetterImportCard({
  companyId,
  importUrl,
  publishedSlugs,
  onClearParam,
  onImported,
  onOpen,
  onClose,
}) {
  // checking | confirm | refused | working | replace | done | error
  const [phase, setPhase] = useState("checking");
  const [message, setMessage] = useState("");
  const [domain, setDomain] = useState("");
  const [pending, setPending] = useState(null);
  const [saved, setSaved] = useState(null);
  const [problems, setProblems] = useState({ blocking: [], advisory: [] });
  const clearedRef = useRef(false);
  const busyRef = useRef(false);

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
          .eq("source", "letter")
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
  };

  const runImport = async () => {
    if (phase !== "confirm" || busyRef.current) return;
    busyRef.current = true;
    // The link is single-use: once fetched it cannot run again, so take it out of the address bar now.
    clearParam();
    setPhase("working");
    setMessage("");
    try {
      const letter = await fetchLetter(importUrl);
      const row = letterToArticleRow(letter, {
        companyId,
        today: todayIsoDate(),
        author: DEFAULT_AUTHOR,
        domain,
      });
      const { data: existing, error } = await supabase
        .from("generated_articles")
        .select("id, status, title, source, hero_storage_path, hero_source, published_url, published_at, last_synced_at")
        .eq("company_id", companyId)
        .eq("slug", row.slug)
        .maybeSingle();
      if (error) throw new Error(`Could not check the library, so nothing was imported. ${error.message || ""}`.trim());
      if (existing) {
        const quick = replaceDecision(existing);
        if (!quick.ok) throw new Error(/** @type {{ message: string }} */ (quick).message);
        const decision = replaceDecision(existing, await draftLinks(existing));
        if (!decision.ok) throw new Error(/** @type {{ message: string }} */ (decision).message);
        setPending({ row, existing });
        setPhase("replace");
        return;
      }
      finish(await save(row, null));
    } catch (err) {
      setMessage(err?.message || "The import failed, so nothing was imported.");
      setPhase("error");
    } finally {
      busyRef.current = false;
    }
  };

  const confirmReplace = async () => {
    if (!pending || busyRef.current) return;
    busyRef.current = true;
    setPhase("working");
    try {
      finish(await save(pending.row, pending.existing));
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
    phase === "refused" || phase === "error"
      ? "border-destructive/30 bg-destructive/5"
      : phase === "done"
        ? problems.blocking.length || problems.advisory.length
          ? "border-amber-200 bg-amber-50"
          : "border-emerald-200 bg-emerald-50"
        : "border-border bg-muted/30";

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
            Import a letter from {apexOfDomain(domain)}? It is saved here as a draft. Nothing is published.
          </p>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={runImport}>
              Import
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </>
      ) : null}

      {phase === "working" ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Importing the letter…
        </p>
      ) : null}

      {phase === "replace" && pending ? (
        <>
          <p className="text-sm text-foreground">
            An earlier import of this letter is in the library as a draft: “
            {pending.existing.title || pending.row.slug}”. Replace it? Its title, description, text, tags,
            keywords, FAQs and links are replaced with the letter, and any edits made to it here are lost.
          </p>
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={confirmReplace}>
              Replace the draft
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setPending(null);
                setMessage("Nothing was imported. The draft was left as it was.");
                setPhase("error");
              }}
            >
              Keep the draft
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
          <p className="text-sm text-foreground">“{saved.title}”</p>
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
          {problems.blocking.length ? null : (
            <>
              {problems.advisory.length ? null : (
                <p className="text-sm text-foreground">It passes the article checks.</p>
              )}
              <p className="text-xs text-muted-foreground">
                To publish: use “Fix &amp; publish drafts” below (the list now shows only this letter). It adds a
                hero image, then publishes. The Publish button inside the article needs an image first: upload one
                there with Add image.
              </p>
            </>
          )}
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={() => onOpen?.(saved)}>
              Open it
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
