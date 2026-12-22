import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import CopyDownload from "../fanOut/CopyDownload";
import { discardModification, publishModification, sendModification } from "../fanOut/api";
import { loadModifications, saveAdditions } from "./modifications";
import { ADD_KINDS, applyAdditions, checkAddition, modificationMarkdown, placeLine } from "../../../../lib/fan-out/modify.js";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
/** An address from the data is a link only when it is a web address. */
const isWebUrl = (u) => /^https?:\/\//i.test(String(u || "").trim());
const Chip = ({ children, tone = "border-border bg-muted text-muted-foreground" }) => <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] ${tone}`}>{children}</span>;

/** The article as it would be, the added lines marked. Built from the article as it was when the additions were written. */
function Preview({ body, additions }) {
  const made = useMemo(() => applyAdditions(body, additions), [body, additions]);
  const added = useMemo(() => {
    const s = new Set();
    for (const m of made.marks) for (let i = m.from; i <= m.to; i += 1) s.add(i);
    return s;
  }, [made]);
  return (
    <div className="max-h-[28rem] overflow-auto rounded-md border border-border bg-background p-2 font-mono text-[11px] leading-relaxed">
      {made.body.split("\n").map((l, i) => (
        <div key={i} className={added.has(i) ? "whitespace-pre-wrap border-l-2 border-emerald-500 bg-emerald-50 pl-2 text-emerald-950" : "whitespace-pre-wrap pl-2.5 text-muted-foreground"}>{l || "\u00a0"}</div>
      ))}
    </div>
  );
}

export function ModificationCard({ companyId, row, onChanged, onError, startOpen }) {
  const draft = row.status === "draft";
  const published = row.status === "sent" && Boolean(row.source?.published_at);
  // Sent before publishing was direct, or GitHub refused the merge: the change waits as a pull request.
  const waiting = row.status === "sent" && !published;
  // A send that never finished: after ten minutes the row may be discarded.
  const stuck = row.status === "sending" && Date.now() - new Date(row.updated_at || 0).getTime() > 10 * 60 * 1000;
  const [open, setOpen] = useState(startOpen);
  const [adds, setAdds] = useState(row.additions || []);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [preview, setPreview] = useState(false);
  useEffect(() => { setAdds(row.additions || []); setDirty(false); }, [row.id, row.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const edit = (id, patch) => { setAdds((xs) => xs.map((a) => (a.id === id ? { ...a, ...patch } : a))); setDirty(true); };
  // Why an addition would not go in, against the article as it was when they were written; the site's file is checked again on send.
  const problems = useMemo(() => {
    const out = new Map();
    for (const a of adds) { if (a.on === false) continue; const c = checkAddition(a); if (!c.ok) out.set(a.id, c.reason); }
    for (const r of applyAdditions(row.base_body, adds).refused) if (!out.has(r.id)) out.set(r.id, r.reason);
    return out;
  }, [adds, row.base_body]);
  const on = adds.filter((a) => a.on !== false);
  const run = async (what, fn) => {
    setBusy(what);
    onError("");
    try { await fn(); } catch (err) { onError(err?.message || "That did not work. Try again."); } finally { setBusy(""); }
  };
  const save = () => run("save", async () => { await saveAdditions(companyId, row.id, adds); setDirty(false); await onChanged(); });
  const send = () => run("send", async () => {
    if (!window.confirm(`Publish ${on.length} ${on.length === 1 ? "addition" : "additions"} to "${row.title}" now? They go live on the site in a few minutes.`)) return;
    if (dirty) await saveAdditions(companyId, row.id, adds);
    const out = await sendModification(companyId, row.id);
    setDirty(false);
    await onChanged(out.published ? `Published: the additions to "${row.title}" are on the site's live branch. The site rebuilds in a few minutes.` : out.note || "");
  });
  const publish = () => run("send", async () => {
    if (!window.confirm(`Publish the additions to "${row.title}" now? They go live on the site in a few minutes.`)) return;
    await publishModification(companyId, row.id);
    await onChanged(`Published: the additions to "${row.title}" are on the site's live branch. The site rebuilds in a few minutes.`);
  });
  const discard = () => run("discard", async () => {
    if (!window.confirm(`Discard these additions to "${row.title}"? The Fan-Out action stays, and can be sent again.`)) return;
    await discardModification(companyId, row.id);
    await onChanged();
  });
  const src = row.source || {};
  return (
    <li className={`rounded-md border ${published ? "border-emerald-300" : "border-border"} text-xs`}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button type="button" className="flex min-w-0 flex-1 basis-60 items-center gap-2 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 font-medium text-foreground">{row.title}</span>
        </button>
        <Chip>{on.length} of {adds.length} {adds.length === 1 ? "addition" : "additions"}</Chip>
        {(src.codes || []).map((c) => <Chip key={c}>{c}</Chip>)}
        {published ? <Chip tone="border-emerald-300 bg-emerald-50 text-emerald-800">Published {day(row.source.published_at)}</Chip> : waiting ? <Chip tone="border-amber-300 bg-amber-50 text-amber-900">Not live yet</Chip> : row.status === "sending" ? <Chip tone="border-sky-300 bg-sky-50 text-sky-900">Sending…</Chip> : <Chip tone="border-amber-300 bg-amber-50 text-amber-900">Draft</Chip>}
        {isWebUrl(row.pr_url) && <a className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground" href={row.pr_url} target="_blank" rel="noreferrer">{published ? "The change on GitHub" : "Pull request"} <ExternalLink className="h-3 w-3" /></a>}
      </div>
      {open && (
        <div className="space-y-3 border-t border-border px-3 py-3">
          <div className="space-y-0.5 text-muted-foreground">
            {row.url && <p>Article: {isWebUrl(row.url) ? <a className="underline underline-offset-2 hover:text-foreground" href={row.url} target="_blank" rel="noreferrer">{row.url}</a> : row.url}</p>}
            {src.action_title && <p>From Fan-Out: <span className="text-foreground">{src.action_title}</span></p>}
            {src.why && <p>Why: {src.why}</p>}
            {(src.searches || []).length > 0 && <p>Searches it is aimed at: <span className="font-mono text-[11px] text-foreground">{src.searches.join(" · ")}</span></p>}
          </div>
          <ol className="space-y-2">
            {adds.map((a, i) => (
              <li key={a.id} className={`space-y-1.5 rounded-md border p-2 ${a.on === false ? "border-border opacity-60" : problems.has(a.id) ? "border-destructive/40" : "border-border"}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex cursor-pointer items-center gap-1.5 text-foreground">
                    <input type="checkbox" checked={a.on !== false} disabled={!draft || Boolean(busy)} onChange={(e) => edit(a.id, { on: e.target.checked })} />
                    <span className="font-medium">{i + 1}. {ADD_KINDS[a.kind] || a.kind}</span>
                  </label>
                  <span className="text-muted-foreground">{placeLine(a)}</span>
                </div>
                {a.why && <p className="text-muted-foreground">{a.why}</p>}
                {a.place === "new_section" && (draft
                  ? <Input value={a.heading} disabled={Boolean(busy) || a.on === false} onChange={(e) => edit(a.id, { heading: e.target.value })} className="h-8 text-xs" aria-label="Heading of the new section" />
                  : <p className="font-medium text-foreground">## {a.heading}</p>)}
                {draft
                  ? <Textarea value={a.markdown} disabled={Boolean(busy) || a.on === false} onChange={(e) => edit(a.id, { markdown: e.target.value })} rows={Math.min(14, Math.max(3, String(a.markdown || "").split("\n").length + 1))} className="font-mono text-[11px]" aria-label="Text to add" />
                  : <pre className="whitespace-pre-wrap rounded bg-muted/40 p-2 font-mono text-[11px] text-foreground">{a.markdown}</pre>}
                {a.on !== false && problems.has(a.id) && <p className="text-destructive">It will not go in: {problems.get(a.id)}</p>}
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-2">
            {draft && (
              <>
                <Button type="button" size="sm" disabled={Boolean(busy) || !on.length || problems.size > 0} onClick={send}>
                  {busy === "send" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}Publish to the site
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={Boolean(busy) || !dirty} onClick={save}>{busy === "save" ? "Saving…" : dirty ? "Save changes" : "Saved"}</Button>
              </>
            )}
            {waiting && (
              <Button type="button" size="sm" disabled={Boolean(busy)} onClick={publish}>
                {busy === "send" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}Publish now
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => setPreview((v) => !v)}>{preview ? "Hide the preview" : "Preview the article"}</Button>
            <CopyDownload filename={`additions-${row.slug}.md`} content={() => modificationMarkdown({ ...row, additions: adds })} disabled={Boolean(busy)} />
            {(draft || stuck || waiting) && <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" disabled={Boolean(busy)} onClick={discard}>Discard</button>}
          </div>
          {stuck && <p className="text-amber-900">Publishing did not finish. Open the article on the site first: the additions may already be live. If they are, discard these; if not, discard these and make the additions again from Fan-Out.</p>}
          {draft && <p className="text-muted-foreground">Publish to the site puts only these additions and today&apos;s updated date on the site&apos;s live branch; the site rebuilds in a few minutes. It is not scheduled and takes no place in the pipeline. The article is read again from the site at that moment; if it changed under an addition, nothing is published and you are told which.</p>}
          {waiting && <p className="text-amber-900">These additions are on GitHub as a pull request and are not live. Publish now merges them into the site&apos;s live branch. If they are no longer wanted, or GitHub keeps refusing, discard them and make new ones from Fan-Out.{row.source?.publish_error ? ` GitHub said: ${row.source.publish_error}` : ""}</p>}
          {published && <p className="text-muted-foreground">On the site&apos;s live branch since {day(row.source.published_at)}. The preview shows the article as it was when these were written, with the additions.</p>}
          {preview && <Preview body={row.base_body} additions={adds} />}
        </div>
      )}
    </li>
  );
}

/**
 * AEO Generation: additions to live articles, written from Fan-Out's "upgrade an existing article" actions.
 * A modification only adds; it is reviewed here and published to the site from here.
 */
export default function ModificationsPanel({ companyId, onError = () => {}, onNote = () => {} }) {
  const [state, setState] = useState({ rows: null, missing: false });
  const ref = useRef(null);
  const here = typeof window !== "undefined" && window.location.hash === "#modifications";
  const reload = useCallback(async (note = "") => {
    try {
      setState(await loadModifications(companyId));
      if (note) onNote(note);
    } catch (err) {
      onError(err?.message || "The modifications could not be loaded.");
      setState((s) => ({ rows: s.rows || [], missing: s.missing }));
    }
  }, [companyId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { reload(); }, [reload]);
  // Arriving from Fan-Out (#modifications): scrolled to once, not again after every save.
  const scrolled = useRef(false);
  useEffect(() => { if (here && state.rows && ref.current && !scrolled.current) { scrolled.current = true; ref.current.scrollIntoView({ block: "start" }); } }, [here, state.rows]);
  if (state.missing || !state.rows) return null;
  const drafts = state.rows.filter((r) => r.status !== "sent");
  const sent = state.rows.filter((r) => r.status === "sent");
  return (
    <section id="modifications" ref={ref} className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div>
        <h2 className="text-sm font-medium text-foreground">Modifications</h2>
        <p className="text-xs text-muted-foreground">
          Additions to live articles, from Fan-Out. Each one only adds (a section, a table, questions and answers, a line): nothing of the article is rewritten, removed, retitled or moved. {drafts.length} in draft{sent.length ? `, ${sent.filter((r) => r.source?.published_at).length} published` : ""}{sent.some((r) => !r.source?.published_at) ? `, ${sent.filter((r) => !r.source?.published_at).length} not live yet` : ""}.
        </p>
      </div>
      {!state.rows.length && <p className="text-xs text-muted-foreground">None yet. In Fan-Out, open an action &quot;Upgrade an existing article&quot; and choose &quot;Make the additions in AEO Generation&quot;.</p>}
      {state.rows.length > 0 && (
        <ul className="space-y-2">
          {[...drafts, ...sent.filter((r) => !r.source?.published_at), ...sent.filter((r) => r.source?.published_at)].map((r, i) => <ModificationCard key={r.id} companyId={companyId} row={r} onChanged={reload} onError={onError} startOpen={here && i === 0 && r.status === "draft"} />)}
        </ul>
      )}
    </section>
  );
}
