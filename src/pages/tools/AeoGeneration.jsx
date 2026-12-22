import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Check, ListPlus, Loader2, PenLine, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { loadPlaybook } from "./aeoPlaybook/api";
import { createBriefs, loadBriefs, nextFreeBatchLabel } from "./aeoGeneration/briefs";
import BriefCard from "./aeoGeneration/BriefCard";
import SchedulePanel from "./aeoGeneration/SchedulePanel";
import MonthPlanPanel from "./aeoGeneration/MonthPlanPanel";
import HotTakesPanel from "./aeoGeneration/HotTakesPanel";
import ModificationsPanel from "./aeoGeneration/ModificationsPanel";
import { loadCompanyName, loadHotTakes } from "./aeoGeneration/hotTakes";
import {
  approveBrief,
  generateDraft,
  loadDrafts,
  loadPublishing,
  todayHere,
  loadWriterContext,
  newHeroForDraft,
  resetToReady,
  scheduleBriefs,
  syncPublished,
  unapproveBrief,
} from "./aeoGeneration/draft";
import { rankNextUp } from "../../../lib/aeo/nextUp.js";

const BATCH_SIZE = 5;
const DONE = new Set(["published"]);

const STAGE_ORDER = ["draft", "ready", "generated", "approved", "scheduled", "skipped"];

function ElapsedTime({ since }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const secs = Math.max(0, Math.round((now - since) / 1000));
  return <span className="ml-auto tabular-nums text-sky-700">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}</span>;
}

export default function AeoGeneration() {
  const { companyId } = useParams();
  const [data, setData] = useState(null);
  const [briefs, setBriefs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [mode, setMode] = useState("batch");
  const [creating, setCreating] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [drafts, setDrafts] = useState(new Map());
  const [busy, setBusy] = useState(false);
  const [genStatus, setGenStatus] = useState({});
  const [note, setNote] = useState("");
  const [taken, setTaken] = useState([]);
  const [movable, setMovable] = useState([]);
  const [publishAt, setPublishAt] = useState(new Map());
  const [progress, setProgress] = useState(null);
  // Draft pipeline: while one draft is being written, more ready briefs can be
  // lined up behind it. Lives in this tab only, like the writing run itself.
  const [drafting, setDrafting] = useState(false);
  const [writingId, setWritingId] = useState(null);
  const [queue, setQueue] = useState([]);
  const queueRef = useRef([]);
  const writingRef = useRef(null);
  const lookupsRef = useRef(null);

  // The hot takes bank, read once for the panel and every brief card.
  // takes === null while loading; missing says why the bank cannot be used.
  const [bank, setBank] = useState({ takes: null, companyName: "", missing: "" });
  const reloadBank = useCallback(async () => {
    try {
      const [takes, companyName] = await Promise.all([loadHotTakes(companyId), loadCompanyName(companyId)]);
      setBank({ takes, companyName, missing: "" });
    } catch (err) {
      const msg = err?.message || "Could not load the hot takes bank";
      setBank({ takes: [], companyName: "", missing: /aeo_hot_takes/.test(msg) ? "The bank's table is not in the database yet. Run migration 087 first." : msg });
    }
  }, [companyId]);
  useEffect(() => {
    setBank({ takes: null, companyName: "", missing: "" });
    reloadBank();
  }, [reloadBank]);

  const reload = useCallback(async () => {
    if (!companyId) return;
    setError("");
    try {
      const [pb, first] = await Promise.all([loadPlaybook(companyId), loadBriefs(companyId)]);
      const groupsById = new Map(pb.groups.map((g) => [g.id, g]));
      const changed = await syncPublished(companyId, first, groupsById).catch(() => 0);
      const b = changed ? await loadBriefs(companyId) : first;
      const fresh = changed ? await loadPlaybook(companyId) : pb;
      setData(fresh);
      setBriefs(b);
      setDrafts(await loadDrafts(b.map((x) => x.generated_article_id).filter(Boolean)));
      const publishing = await loadPublishing(companyId).catch(() => ({ taken: [], publishAt: new Map() }));
      setTaken(publishing.taken);
      setMovable(publishing.movable || []);
      setPublishAt(publishing.publishAt);
    } catch (err) {
      setError(
        /aeo_briefs|topic_name|primary_keyword/.test(err?.message || "")
          ? `${err.message}. Run migration 076_aeo_briefs.sql in Supabase first.`
          : err?.message || "Failed to load"
      );
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    reload();
  }, [reload]);

  const ranked = useMemo(() => {
    if (!data) return [];
    const exclude = new Set(briefs.map((b) => b.group_id));
    return rankNextUp({ ...data, excludeGroupIds: exclude });
  }, [data, briefs]);

  const lookups = useMemo(() => {
    if (!data) return null;
    return {
      groupById: new Map(data.groups.map((g) => [g.id, g])),
      pillarById: new Map(data.pillars.map((p) => [p.id, p])),
      personasById: new Map(data.personas.map((p) => [p.id, p])),
      promptsByGroup: data.prompts.reduce((m, p) => {
        if (p.group_id) m.set(p.group_id, [...(m.get(p.group_id) || []), p]);
        return m;
      }, new Map()),
    };
  }, [data]);

  useEffect(() => {
    lookupsRef.current = lookups;
  }, [lookups]);

  const setPipeline = (ids) => {
    queueRef.current = ids;
    setQueue(ids);
  };
  const enqueue = (list) =>
    setPipeline([
      ...queueRef.current,
      ...list.map((b) => b.id).filter((id) => id !== writingRef.current && !queueRef.current.includes(id)),
    ]);
  const unqueue = (id) => setPipeline(queueRef.current.filter((x) => x !== id));

  const liveCount = briefs.filter((b) => b.status === "published").length;
  const suggested = ranked.slice(0, mode === "batch" ? BATCH_SIZE : 1);
  // Stable order: briefs in one batch share created_at, so tie-break on the
  // group code; otherwise cards swap places on every save.
  const openBriefs = briefs
    .filter((b) => !DONE.has(b.status))
    .sort(
      (a, b) =>
        String(a.created_at).localeCompare(String(b.created_at)) ||
        String(lookups?.groupById.get(a.group_id)?.code || "").localeCompare(String(lookups?.groupById.get(b.group_id)?.code || ""))
    );
  // One list, no batch headings. Scheduled first, the next to go live on top; then the rest, closest to publishing first
  // (approved, written, ready, draft), oldest first within a stage.
  const goesLive = (b) => (b.status === "scheduled" ? publishAt.get(b.generated_article_id)?.getTime() ?? Infinity : Infinity);
  const stageRank = (b) => { const i = STAGE_ORDER.indexOf(b.status); return i === -1 ? 99 : i; };
  const allOpen = [...openBriefs].sort((a, b) =>
    (a.status === "scheduled" ? 0 : 1) - (b.status === "scheduled" ? 0 : 1) ||
    goesLive(a) - goesLive(b) ||
    stageRank(b) - stageRank(a)
  );
  const batches = new Map(allOpen.length ? [["", allOpen]] : []);

  const onCreate = async () => {
    setCreating(true);
    setError("");
    try {
      const label = mode === "batch" ? nextFreeBatchLabel(briefs) : "";
      await createBriefs(companyId, suggested, data, { batchLabel: label });
      await reload();
    } catch (err) {
      setError(err?.message || "Could not create briefs");
    } finally {
      setCreating(false);
    }
  };

  const run = async (fn) => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      await fn();
    } catch (err) {
      setError(err?.message || "Something went wrong");
    } finally {
      setBusy(false);
      setGenStatus({});
      setProgress(null);
      await reload();
    }
  };

  /** Write the listed ready briefs one after another; briefs added to the pipeline meanwhile follow on. */
  const writeDrafts = (list) => {
    if (drafting) return enqueue(list);
    setPipeline(list.map((b) => b.id));
    setDrafting(true);
    return run(async () => {
      const context = [];
      const problems = [];
      let n = 0;
      let written = 0;
      try {
        const writer = { positioning: await loadWriterContext(companyId), brandFacts: data.playbook.brand_facts };
        while (queueRef.current.length) {
          const [id, ...rest] = queueRef.current;
          setPipeline(rest);
          let title = "Article";
          try {
            // Read the brief again: it may have been edited, set back or deleted while it waited.
            const brief = (await loadBriefs(companyId)).find((x) => x.id === id);
            if (!brief || brief.status !== "ready") continue;
            title = brief.title;
            n += 1;
            const index = n;
            const count = () => `Article ${index} of ${index + queueRef.current.length}`;
            const lk = lookupsRef.current || lookups;
            const group = lk.groupById.get(brief.group_id);
            const batch = brief.batch_label || "Single articles";
            const started = Date.now();
            writingRef.current = id;
            setWritingId(id);
            setProgress({ batch, text: `${count()} · ${brief.title} · starting…`, started });
            const res = await generateDraft({
              companyId,
              brief,
              group,
              pillar: lk.pillarById.get(group?.pillar_id),
              prompts: lk.promptsByGroup.get(brief.group_id) || [],
              writer,
              batchContext: context,
              onStatus: (msg) => {
                setGenStatus((m) => ({ ...m, [id]: msg }));
                setProgress({ batch, text: `${count()} · ${brief.title} · ${msg}`, started });
              },
            });
            written += 1;
            context.push({ title: res.row.title, slug: res.row.slug, type: res.row.type, targetKeyword: res.row.target_keyword, oneLinerSummary: res.row.description });
            setProgress({ batch, text: `${count()} done: ${res.row.title}`, started });
            if (res.heroMissing) problems.push(`"${res.row.title}": no hero image; add one in Articles.`);
          } catch (err) {
            problems.push(`"${title}": ${err?.message || "writing failed"}`);
          } finally {
            writingRef.current = null;
            setWritingId(null);
            setGenStatus({});
          }
          // Show the finished draft now, not when the whole pipeline is done.
          if (queueRef.current.length) await reload();
        }
      } finally {
        writingRef.current = null;
        setWritingId(null);
        setPipeline([]);
        setDrafting(false);
      }
      const wrote = `Wrote ${written} draft${written === 1 ? "" : "s"}.`;
      setNote(problems.length ? `${wrote} Problems: ${problems.join(" ")}` : `${wrote} Read and approve below.`);
    });
  };

  const schedule = (list, start, { top = false } = {}) =>
    run(async () => {
      const placed = await scheduleBriefs({
        companyId,
        briefs: list,
        groupsById: lookups.groupById,
        pillarsById: lookups.pillarById,
        draftsById: drafts,
        start,
        top,
      });
      setNote(`Scheduled: ${placed.map((p) => `${p.day} · ${p.brief.title}`).join(" | ")}`);
    });

  return (
    <div className="space-y-5">
      <div>
        <Link
          to={`/company/${companyId}/aeo-playbook`}
          className="mb-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3 w-3" /> AEO Playbook
        </Link>
        <h1 className="flex items-center gap-2 text-lg font-medium text-foreground">
          AEO Generation
          <span className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-emerald-800">
            New
          </span>
        </h1>
        <p className="mt-0.5 max-w-3xl text-sm text-muted-foreground">
          What to write next, from the content map. Create briefs, add your hot takes and mark them ready; write the
          drafts, review and approve them, then pick a start day and schedule: one article goes live per workday.
          {liveCount > 0 ? (
            <>
              {" "}
              {liveCount} {liveCount === 1 ? "article is" : "articles are"} live — find {liveCount === 1 ? "it" : "them"} in{" "}
              <Link to={`/company/${companyId}/articles`} className="underline underline-offset-2 hover:text-foreground">
                Articles
              </Link>
              .
            </>
          ) : null}
        </p>
      </div>

      {note && <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground">{note}</p>}
      {error && (
        <p className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>
      )}

      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : data && lookups ? (
        <>
          {progress && (
            <div className="sticky top-0 z-30 -mx-1 flex flex-wrap items-center gap-2 rounded-md border border-sky-200 bg-sky-50/95 px-3 py-2 text-xs text-sky-900 shadow-sm backdrop-blur">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              <span className="min-w-0 flex-1">{progress.text}</span>
              {queue.length > 0 && <span>{queue.length} more in the pipeline</span>}
              <ElapsedTime since={progress.started} />
              <span className="text-sky-800/80">Keep this tab open</span>
            </div>
          )}

          <MonthPlanPanel
            companyId={companyId}
            data={data}
            briefs={briefs}
            lookups={lookups}
            taken={taken}
            today={todayHere()}
            busy={busy}
            drafting={drafting}
            onReload={reload}
            onError={setError}
            onWriteDrafts={writeDrafts}
            onSchedule={schedule}
          />

          <HotTakesPanel companyId={companyId} bank={bank} onReload={reloadBank} onError={setError} />

          <ModificationsPanel companyId={companyId} onError={setError} onNote={setNote} />

          <section className="space-y-3 rounded-lg border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium text-foreground">Next up</h2>
                <p className="text-xs text-muted-foreground">{ranked.length} prompt groups without an article or brief.</p>
              </div>
              <div className="flex items-center gap-2">
                <div className="inline-flex rounded-md border border-border p-0.5 text-xs">
                  {[
                    ["single", "Single"],
                    ["batch", `Weekly batch of ${BATCH_SIZE}`],
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setMode(value)}
                      className={`rounded px-2 py-1 ${mode === value ? "bg-foreground text-background" : "text-muted-foreground"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <Button type="button" size="sm" disabled={creating || !suggested.length} onClick={onCreate}>
                  {creating ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}
                  {mode === "batch" ? `Create ${suggested.length} briefs · ${nextFreeBatchLabel(briefs)}` : "Create brief"}
                </Button>
              </div>
            </div>
            <ol className="space-y-1.5">
              {(showAll ? ranked : ranked.slice(0, Math.max(suggested.length, 10))).map((item, i) => (
                <li
                  key={item.group.id}
                  className={`flex items-baseline gap-3 rounded-md px-2 py-1.5 text-sm ${i < suggested.length ? "bg-emerald-50/60" : ""}`}
                >
                  <span className="w-6 shrink-0 text-right text-xs text-muted-foreground">{item.rank}</span>
                  <span className="min-w-0">
                    <span className="text-foreground">{item.group.name}</span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      {item.group.code} · {item.reason} · {item.stats.count} prompts
                    </span>
                  </span>
                </li>
              ))}
            </ol>
            {ranked.length > 10 && (
              <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setShowAll((v) => !v)}>
                {showAll ? "Show fewer" : `Show all ${ranked.length}`}
              </button>
            )}
          </section>

          <SchedulePanel
            approved={openBriefs
              .filter((b) => b.status === "approved")
              .map((b) => {
                const pillar = lookups.pillarById.get(lookups.groupById.get(b.group_id)?.pillar_id);
                return { ...b, warn: pillar && !pillar.hub_path ? "topic page not built yet" : "" };
              })}
            today={todayHere()}
            taken={taken}
            movable={movable}
            busy={busy}
            onSchedule={schedule}
          />

          {[...batches.entries()].map(([label, list]) => (
            <section key={label} className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
<span />
                <div className="flex gap-2">
                  {(() => {
                    const written = list.filter((b) => b.status === "generated");
                    const ok = written.filter((b) => drafts.get(b.generated_article_id)?.hero_storage_path);
                    if (!ok.length) return null;
                    const skipped = written.length - ok.length;
                    return (
                      <Button type="button" variant="outline" size="sm" disabled={busy || drafting}
                        onClick={() => {
                          const msg = `Approve ${ok.length} written draft${ok.length === 1 ? "" : "s"}?` +
                            (skipped ? ` ${skipped} without a hero image stay unapproved.` : "") +
                            " You can still unapprove any of them before it is scheduled.";
                          if (window.confirm(msg)) run(async () => { for (const b of ok) await approveBrief(b); });
                        }}>
                        <Check className="mr-1.5 h-3.5 w-3.5" />
                        Approve all {ok.length}
                      </Button>
                    );
                  })()}
                  {(() => {
                    const ready = list.filter((b) => b.status === "ready");
                    const free = ready.filter((b) => b.id !== writingId && !queue.includes(b.id));
                    if (drafting) {
                      return free.length ? (
                        <Button type="button" variant="outline" size="sm" onClick={() => enqueue(free)}>
                          <ListPlus className="mr-1.5 h-3.5 w-3.5" />
                          Add {free.length} ready to draft pipeline
                        </Button>
                      ) : null;
                    }
                    return ready.length ? (
                      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => writeDrafts(ready)}>
                        {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <PenLine className="mr-1.5 h-3.5 w-3.5" />}
                        Write {ready.length} ready draft{ready.length === 1 ? "" : "s"}
                      </Button>
                    ) : null;
                  })()}
                </div>
              </div>
              {progress && (
                <p className="flex items-center gap-2 rounded-md bg-sky-50 px-3 py-2 text-xs text-sky-900">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  {progress.text}
                  <ElapsedTime since={progress.started} />
                </p>
              )}
              <div className="space-y-2">
                {list.map((b) => {
                  const group = lookups.groupById.get(b.group_id);
                  if (!group) return null;
                  return (
                    <BriefCard
                      key={b.id}
                      companyId={companyId}
                      brief={b}
                      group={group}
                      pillar={lookups.pillarById.get(group.pillar_id)}
                      prompts={lookups.promptsByGroup.get(group.id) || []}
                      personasById={lookups.personasById}
                      bank={bank}
                      onBankChanged={reloadBank}
                      onChanged={reload}
                      onError={setError}
                      draft={drafts.get(b.generated_article_id)}
                      publishAt={b.status === "scheduled" ? publishAt.get(b.generated_article_id) || null : null}
                      busy={busy}
                      genStatus={genStatus[b.id]}
                      onGenerate={() => writeDrafts([b])}
                      pipelineOpen={drafting}
                      writing={writingId === b.id}
                      queuePosition={queue.indexOf(b.id) + 1}
                      onQueue={() => enqueue([b])}
                      onUnqueue={() => unqueue(b.id)}
                      onApprove={() => run(() => approveBrief(b))}
                      onUnapprove={() => run(() => unapproveBrief(b))}
                      onNewImage={async (note) => {
                        await newHeroForDraft({
                          companyId,
                          brief: b,
                          draft: drafts.get(b.generated_article_id),
                          note,
                        });
                        await reload();
                      }}
                      onRedo={() => {
                        if (window.confirm("Write this article again from the brief? The current draft stays in the Articles library.")) {
                          run(() => resetToReady(b, group));
                        }
                      }}
                    />
                  );
                })}
              </div>
            </section>
          ))}
        </>
      ) : null}
    </div>
  );
}
