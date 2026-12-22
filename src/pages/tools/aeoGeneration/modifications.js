// Additions to live articles (from Fan-Out): the rows are read and edited through Supabase directly; writing the
// additions, sending them to the site and discarding them go through /api/fan-out.
import { supabase } from "@/lib/supabase";

const COLS = "id, action_id, slug, path, url, title, status, additions, base_body, source, branch, pr_url, sent_at, created_at, updated_at";

/** The company's modifications, drafts first then the newest sent ones. `missing` when the table is not there yet. */
export async function loadModifications(companyId) {
  const res = await supabase.from("aeo_modifications").select(COLS).eq("company_id", companyId).in("status", ["draft", "sending", "sent"]).order("created_at", { ascending: false }).limit(60);
  if (res.error) {
    if (["42P01", "PGRST205"].includes(res.error.code) || /aeo_modifications/.test(res.error.message || "")) return { rows: [], missing: true };
    throw new Error(`Modifications: ${res.error.message}`);
  }
  const rows = res.data || [];
  return { rows: [...rows.filter((r) => r.status !== "sent"), ...rows.filter((r) => r.status === "sent").slice(0, 10)], missing: false };
}

/** Saves the additions of a draft as edited (texts, headings, which are on). Only a draft is written. */
export async function saveAdditions(companyId, id, additions) {
  const res = await supabase.from("aeo_modifications").update({ additions, updated_at: new Date().toISOString() }).eq("id", id).eq("company_id", companyId).eq("status", "draft").select("id");
  if (res.error) throw new Error(`The changes could not be saved: ${res.error.message}`);
  if (!(res.data || []).length) throw new Error("These additions are no longer a draft. Reload the page.");
}
