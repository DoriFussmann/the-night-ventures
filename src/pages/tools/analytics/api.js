import { supabase } from "@/lib/supabase";

const ENDPOINT = "/api/audit-snapshot";

async function authHeaders() {
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw new Error("Not signed in");
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

async function request(url, options) {
  const res = await fetch(url, { ...options, headers: await authHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

/**
 * @param {string} companyId
 * @param {number} days
 */
export function getAnalyticsSummary(companyId, days) {
  const qs = new URLSearchParams({ action: "analytics.summary", companyId, days: String(days) });
  return request(`${ENDPOINT}?${qs}`, { method: "GET" });
}

/**
 * Pull fresh data now. `ai: true` also runs the paid AI visibility checks.
 * @param {string} companyId
 * @param {{ ai?: boolean }} [options]
 */
export function refreshAnalytics(companyId, { ai = false } = {}) {
  return request(`${ENDPOINT}?action=analytics.refresh`, {
    method: "POST",
    body: JSON.stringify({ action: "analytics.refresh", companyId, ai }),
  });
}

/**
 * @param {string} companyId
 * @param {{ gsc: string, ga4: string, bing: string }} overrides
 */
export function saveAnalyticsSettings(companyId, overrides) {
  return request(`${ENDPOINT}?action=analytics.settings`, {
    method: "POST",
    body: JSON.stringify({ action: "analytics.settings", companyId, ...overrides }),
  });
}

/**
 * Events view for one metric: weekly series, annotations, event log.
 * @param {string} companyId
 * @param {string} metric
 */
export function getAnalyticsEvents(companyId, metric) {
  const qs = new URLSearchParams({ action: "analytics.events", companyId, metric: metric || "" });
  return request(`${ENDPOINT}?${qs}`, { method: "GET" });
}

function post(action, payload) {
  return request(`${ENDPOINT}?action=${action}`, { method: "POST", body: JSON.stringify({ action, ...payload }) });
}

/** Explain moves in weeks not analysed yet; `annotationId` re-checks one annotation. */
export function analyzeEvents(companyId, metric, annotationId = "") {
  return post("analytics.events.analyze", { companyId, metric, annotationId });
}

/** @param {{ id?: string, date: string, type: string, title: string, detail: string }} event */
export function saveAnalyticsEvent(companyId, event) {
  return post("analytics.events.save", { companyId, event });
}

export function deleteAnalyticsEvent(companyId, id) {
  return post("analytics.events.delete", { companyId, id });
}

/** @param {{ id: string, verdict: string, summary: string, eventIds: string[] }} annotation */
export function saveAnnotation(companyId, annotation) {
  return post("analytics.events.annotate", { companyId, annotation });
}

// --- Outreach (Instantly) ---------------------------------------------------

/** The Outreach view for a range: 'today' | '7' | '30' | 'all'. */
export function getOutreach(companyId, range) {
  const qs = new URLSearchParams({ action: "analytics.outreach", companyId, range });
  return request(`${ENDPOINT}?${qs}`, { method: "GET" });
}

/** Campaigns in the Instantly workspace, with a new key (not saved) or the saved one. */
export function listOutreachCampaigns(companyId, apiKey = "") {
  return post("analytics.outreach.campaigns", { companyId, apiKey });
}

/** @param {{ apiKey?: string, campaignIds: string[], utmSource: string }} source */
export function saveOutreachSource(companyId, source) {
  return post("analytics.outreach.save", { companyId, ...source });
}

export function removeOutreachSource(companyId) {
  return post("analytics.outreach.remove", { companyId });
}

/** Event types in the last 180 days of Cal.com bookings, with a new key (not saved) or the saved one. */
export function listCalEventTypes(companyId, calApiKey = "") {
  return post("analytics.outreach.calEventTypes", { companyId, calApiKey });
}

// --- Outreach controls (these change things in Instantly) --------------------

/** Inboxes and holding list for one saved campaign (the first when none is given). */
export function getOutreachControls(companyId, campaignId = "") {
  return post("analytics.outreach.controls", { companyId, campaignId });
}

/**
 * Only the fields the user changed, with the value they started from.
 * @param {{ email: string, field: "selected"|"dailyLimit"|"warmup", from: any, to: any }[]} changes
 */
export function saveOutreachInboxes(companyId, campaignId, changes) {
  return post("analytics.outreach.controls.saveInboxes", { companyId, campaignId, changes });
}

/** Create the campaign's holding list in Instantly. */
export function createOutreachHolding(companyId, campaignId) {
  return post("analytics.outreach.controls.setHolding", { companyId, campaignId });
}

/** by: "first" | "last" | "email" | "company". */
export function searchOutreachLeads(companyId, campaignId, q, by = "first") {
  return post("analytics.outreach.leads.search", { companyId, campaignId, q, by });
}

/**
 * @param {{ exclude: { email: string, firstName: string, lastName: string, companyName: string }[],
 *   restore: { email: string, firstName: string, lastName: string }[], recheck: string[] }} changes
 */
export function applyOutreachExclusions(companyId, campaignId, changes) {
  return post("analytics.outreach.exclusions.apply", { companyId, campaignId, ...changes });
}

/** Move the holding list's leads into the campaign, minus excluded people. */
export function refreshOutreachLeads(companyId, campaignId) {
  return post("analytics.outreach.leads.refresh", { companyId, campaignId });
}

// --- Outreach replies triage and the daily summary ------------------------------

/** A bounded sync with Instantly (new replies sorted by AI), then the groups. */
export function getOutreachTriage(companyId) {
  return post("analytics.outreach.triage", { companyId });
}

/** One thread, newest message first; marks its latest reply opened. */
export function openOutreachThread(companyId, campaignId, leadEmail) {
  return post("analytics.outreach.triage.open", { companyId, campaignId, leadEmail });
}

/** Resolve (true) or reopen (false) a thread. */
export function resolveOutreachThread(companyId, campaignId, leadEmail, resolved) {
  return post("analytics.outreach.triage.resolve", { companyId, campaignId, leadEmail, resolved });
}

/** Exclude these threads' addresses (that address only) from every saved campaign: [{ campaignId, leadEmail }]. */
export function excludeOutreachThreads(companyId, items) {
  return post("analytics.outreach.triage.exclude", { companyId, items });
}

/** Move a thread to another group: "interest" | "not_sure" | "no_interest". */
export function moveOutreachThread(companyId, campaignId, leadEmail, cls) {
  return post("analytics.outreach.triage.move", { companyId, campaignId, leadEmail, class: cls });
}

/** The daily summary address; "" turns it off. Creates or deletes the Instantly webhooks that sort replies on arrival. */
export function saveOutreachAlerts(companyId, email) {
  return post("analytics.outreach.alerts.save", { companyId, email });
}

// --- Outreach Do Not Contact (read only) ---------------------------------------

export function getOutreachDnc(companyId) {
  return post("analytics.outreach.dnc", { companyId });
}

export function getOutreachContacted(companyId, q = "", page = 0) {
  return post("analytics.outreach.dnc.contacted", { companyId, q, page });
}

export function getOutreachContactedAll(companyId) {
  return post("analytics.outreach.dnc.contactedAll", { companyId });
}
