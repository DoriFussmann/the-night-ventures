/**
 * Import a newsletter letter from the company's own site (hey-rupert portal:
 * "Push to Night Ventures") into the Articles library as a draft.
 *
 * Pure except `fetchLetter`, which takes an injectable fetch. Relative imports
 * only (no "@/"), so node:test can load this file directly.
 *
 * The letter becomes a generated_articles row in the shape
 * buildGeneratedArticleRow produces, with the body laid out like a generated
 * article: The Short Answer, the letter's text, Where Things Stand (between
 * the WTS markers, written with lib/article-updates/wts.js), Key Takeaways.
 *
 * Safety: the letter's values reach unescaped YAML frontmatter, file names,
 * storage paths and the live site's HTML. So the payload is refused outright
 * for a bad slug, control characters in single-line fields, raw HTML, entity
 * tricks, script/data schemes, non-http(s) link targets, TNV section markers,
 * and tags or keywords that are not plain words. What can be fixed by hand
 * (lengths, missing sections, links to unpublished pages, H1s, YAML-unsafe
 * values) is listed by letterProblems, split into blocking and advisory.
 */
import { WTS_END, WTS_START, replaceWtsSection } from "../../../../lib/article-updates/wts.js";
import { shortAnswerErrors } from "../../../../lib/generate-article/shortAnswer.js";
import { stripNoVolumeTag } from "../../../../lib/stripNoVolumeTag.js";

export const LETTER_PAYLOAD_VERSION = 1;
export const LETTER_EXPORT_PATH = "/api/newsletter/export";
export const LETTER_CATEGORY = "Letters";
/** Added to the generated_articles.source check by migration 101. */
export const LETTER_SOURCE = "letter";
export const LETTER_TYPE = "flex";
export const LETTER_FETCH_TIMEOUT_MS = 15000;
/** Largest response accepted, in bytes. */
export const MAX_PAYLOAD_BYTES = 500000;

/** The generator's slug rule (api/generate-article.js SLUG_RE). */
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN_RE = /^[A-Za-z0-9._~-]{1,512}$/;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const WTS_HEADING = "## Where Things Stand";
const SHORT_ANSWER_HEADING = "## The Short Answer";
const KEY_TAKEAWAYS_HEADING = "## Key Takeaways";

/** Caps on each field of the payload. Strings in characters, lists in items. */
export const LETTER_LIMITS = {
  title: 200,
  description: 400,
  slug: 100,
  short_answer: 3000,
  body_md: 120000,
  key_takeaways: 10,
  key_takeaway: 600,
  where_things_stand: 6000,
  faqs: 10,
  faq_question: 400,
  faq_answer: 3000,
  target_keyword: 200,
  keywords: 30,
  keyword: 100,
  tags: 12,
  tag: 60,
  internal_links: 50,
  external_links: 40,
  url: 2000,
  anchor: 300,
  label: 300,
  date: 10,
  issue_id: 200,
};

export const LETTER_MESSAGES = {
  notOurSite: "This link is not from this company's site, so nothing was imported.",
  expired: "This link has expired or was already used. Push the letter again from Rupert.",
  network: "Could not reach the site to fetch the letter. Check your connection and try again.",
  timeout: "The site took too long to answer, so nothing was imported. Push the letter again from Rupert.",
  server: "The site could not send the letter just now, so nothing was imported. Push the letter again from Rupert.",
  shape: "The letter did not arrive in a shape this tool understands, so nothing was imported.",
  replaceRefused:
    "A draft with this address is already scheduled, tied to a brief, or has been on the site. Change the letter's address in Rupert, or delete that draft here first.",
  replaceNotLetter:
    "A draft with this address already exists and did not come from Rupert. Change the letter's address in Rupert, or delete that draft here first.",
  publishedTaken:
    "A published article already uses this address. Change the letter's address in Rupert, or edit the article here.",
};

/** Bare host of a stored company domain ("https://www.x.com/" → "x.com"); "" when it is not a plain host name. */
export function apexOfDomain(value) {
  let d = String(value || "").trim().toLowerCase();
  d = d.replace(/^https?:\/\//, "").replace(/^www\./, "");
  d = d.split("/")[0].split("?")[0].split("#")[0].replace(/\.$/, "");
  return HOST_RE.test(d) ? d : "";
}

function companyDomain(company) {
  if (typeof company === "string") return company;
  return company?.domain || "";
}

/**
 * True only for https://<company domain or www.company domain>/api/newsletter/export?t=<token>:
 * https, that exact path, no user, no port, no fragment, `t` the only parameter.
 * @param {string} url
 * @param {string | { domain?: string }} company the company's site domain (company_profiles.domain)
 */
export function allowedLetterSource(url, company) {
  const apex = apexOfDomain(companyDomain(company));
  if (!apex) return false;
  const raw = String(url || "");
  if (!raw || raw.length > 2048 || /[\s\\]/.test(raw)) return false;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password || parsed.port) return false;
  if (parsed.hash || raw.includes("#")) return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== apex && host !== `www.${apex}`) return false;
  if (parsed.pathname !== LETTER_EXPORT_PATH) return false;
  // Exactly one parameter, t, with a plain URL-safe value (no percent-encoding).
  const pairs = parsed.search.replace(/^\?/, "").split("&");
  if (pairs.length !== 1 || !pairs[0].startsWith("t=")) return false;
  return TOKEN_RE.test(pairs[0].slice(2));
}

// ---------------------------------------------------------------------------
// Markup and value rules (shared by parsing and the problem list)

/** A raw HTML tag, closing tag, comment or declaration. A plain "<" before a space, digit or "$" is text. */
const RAW_TAG = /<[A-Za-z/!]/;
/** Entities that can hide a scheme or a tag. */
const RISKY_ENTITY = /&#|&colon;|&tab;|&newline;/i;
/** javascript: / vbscript: with whitespace or control characters anywhere inside, and data: before a media type. */
const SCHEME_GAP = "[\\s\\u0000-\\u001F\\u007F]*";
const SCRIPT_SCHEME = new RegExp(
  `(?<![a-z0-9])(?:${["javascript", "vbscript"].map((w) => w.split("").join(SCHEME_GAP)).join("|")})${SCHEME_GAP}:`,
  "i"
);
const DATA_SCHEME = new RegExp(`(?<![a-z0-9])d${SCHEME_GAP}a${SCHEME_GAP}t${SCHEME_GAP}a${SCHEME_GAP}:${SCHEME_GAP}[a-z-]+/`, "i");
/** TNV section markers (<!-- NAME:START -->), the marker word alone, and the WTS name. */
const MARKER_TEXT = /WHERE-THINGS-STAND|<!--\s*[A-Za-z][A-Za-z0-9-]*:(?:START|END)\s*-->/i;
const MARKER_WORD = /\b[A-Z][A-Z0-9-]*:(?:START|END)\b/;
const SINGLE_LINE_BAD = /[\u0000-\u001F\u007F\u0085\u2028\u2029]/;
const MULTI_LINE_BAD = /[\u0000-\u0008\u000B-\u001F\u007F\u0085\u2028\u2029]/;
/** Tags and keywords: plain words (letters, digits, spaces, hyphens) with at least one letter. */
const PLAIN_WORDS = /^[\p{L}\p{N}](?:[\p{L}\p{N} -]*[\p{L}\p{N}])?$/u;
const YAML_RESERVED = /^(?:true|false|null|yes|no|on|off|y|n|~)$/i;
const YAML_NUMBER = /^[-+]?(?:(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?|0x[0-9a-f]+|0o[0-7]+|\.inf|\.nan)$/i;

/** A tag or keyword YAML reads back as the same string: plain words, a letter, not a reserved word or a number like 1e3. */
function isPlainWords(value) {
  return PLAIN_WORDS.test(value) && /\p{L}/u.test(value) && !YAML_RESERVED.test(value) && !YAML_NUMBER.test(value);
}

/** Link targets in markdown: inline [x](target), images, and reference definitions [x]: target. */
export function markdownLinkTargets(text) {
  const source = String(text || "");
  const targets = [];
  const inline = /\]\(\s*<?([^)\s>]*)/g;
  const reference = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*<?([^\s>]+)/gm;
  let m;
  while ((m = inline.exec(source))) targets.push(m[1]);
  while ((m = reference.exec(source))) targets.push(m[1]);
  return targets;
}

/** A link target this import accepts at all: http(s), a path, or a #fragment. Anything with another scheme is refused. */
function acceptableTarget(target) {
  const t = String(target || "").trim();
  if (!t) return true;
  if (/^https?:\/\//i.test(t)) return true;
  if (t.startsWith("//")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return false;
  return true;
}

/** Why a piece of letter text is unsafe, or "" when it is not. */
export function unsafeMarkup(text) {
  const t = String(text || "");
  if (MARKER_TEXT.test(t) || MARKER_WORD.test(t)) return "contains a section marker";
  if (RAW_TAG.test(t)) return "contains raw HTML";
  if (RISKY_ENTITY.test(t)) return "contains an HTML entity";
  if (SCRIPT_SCHEME.test(t) || DATA_SCHEME.test(t)) return "contains a script or data address";
  if (markdownLinkTargets(t).some((target) => !acceptableTarget(target))) return "links to an address that is not http or https";
  return "";
}

/**
 * True when serializeArticleMarkdown would write this value unquoted and YAML
 * would not read it back as the same string (a list item, a quote, a number,
 * a boolean, null...). Mirrors yamlEscape in serializeArticleMarkdown.js.
 */
export function yamlUnsafeValue(value) {
  const text = String(value ?? "");
  const quoted =
    text === "" ||
    /[:#{}[\],&*?|>!%@`]/.test(text) ||
    /^\s|\s$/.test(text) ||
    text.includes("\n") ||
    text.includes('"') ||
    /^(true|false|null|yes|no|on|off)$/i.test(text) ||
    /^\d{4}-\d{2}-\d{2}/.test(text);
  if (quoted) return false;
  return /^(?:- |-$|'|~|=)/.test(text) || YAML_RESERVED.test(text) || YAML_NUMBER.test(text);
}

// ---------------------------------------------------------------------------
// Payload parsing

class ShapeError extends Error {}

function fail(message) {
  throw new ShapeError(message);
}

function readString(obj, key, max, { required = false, label = key, multiline = false } = {}) {
  const value = obj[key];
  if (value == null) {
    if (required) fail(`${label} is missing.`);
    return "";
  }
  if (typeof value !== "string") fail(`${label} is not text.`);
  const text = multiline ? value.replace(/\r\n?/g, "\n") : value;
  if ((multiline ? MULTI_LINE_BAD : SINGLE_LINE_BAD).test(text)) {
    fail(`${label} contains ${multiline ? "a control character" : "a line break or control character"}.`);
  }
  const trimmed = text.trim();
  if (trimmed.length > max) fail(`${label} is too long (${trimmed.length} characters, at most ${max}).`);
  if (required && !trimmed) fail(`${label} is empty.`);
  const why = unsafeMarkup(trimmed);
  if (why) fail(`${label} ${why}.`);
  return trimmed;
}

function readList(obj, key, max, label = key) {
  const value = obj[key];
  if (value == null) return [];
  if (!Array.isArray(value)) fail(`${label} is not a list.`);
  if (value.length > max) fail(`${label} has ${value.length} items (at most ${max}).`);
  return value;
}

function readStringList(obj, key, maxItems, maxEach, label = key) {
  return readList(obj, key, maxItems, label).map((item, i) => {
    if (typeof item !== "string") fail(`${label} item ${i + 1} is not text.`);
    return readString({ v: item }, "v", maxEach, { label: `${label} item ${i + 1}` });
  });
}

function readObjectList(obj, key, maxItems, label, readItem) {
  return readList(obj, key, maxItems, label).map((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) fail(`${label} item ${i + 1} is not an object.`);
    return readItem(item, `${label} item ${i + 1}`);
  });
}

function plainWordsList(list, label) {
  list.forEach((value, i) => {
    if (!isPlainWords(value)) {
      fail(`${label} item ${i + 1} ("${value.slice(0, 40)}") must be plain words: letters, digits, spaces and hyphens.`);
    }
  });
  return list;
}

/**
 * Check the export's JSON and return the letter with every field typed,
 * trimmed, within its cap and free of markup. Unknown fields are ignored.
 * @returns {{ ok: true, letter: object } | { ok: false, error: string }}
 */
export function parseLetterPayload(data) {
  try {
    if (!data || typeof data !== "object" || Array.isArray(data)) fail("The answer is not an object.");
    if (data.version !== LETTER_PAYLOAD_VERSION) {
      fail(`Unknown export version ${JSON.stringify(data.version ?? null).slice(0, 20)} (this tool reads version ${LETTER_PAYLOAD_VERSION}).`);
    }
    const src = data.letter;
    if (!src || typeof src !== "object" || Array.isArray(src)) fail("The letter is missing.");
    const L = LETTER_LIMITS;
    const slug = readString(src, "slug", L.slug, { required: true });
    if (!SLUG_RE.test(slug)) {
      fail(`slug "${slug.slice(0, 60)}" must be lower-case letters, digits and single hyphens.`);
    }
    const letter = {
      title: readString(src, "title", L.title, { required: true }),
      description: readString(src, "description", L.description),
      slug,
      short_answer: readString(src, "short_answer", L.short_answer, { multiline: true }),
      body_md: readString(src, "body_md", L.body_md, { required: true, multiline: true, label: "body_md (the letter's text)" }),
      key_takeaways: readStringList(src, "key_takeaways", L.key_takeaways, L.key_takeaway).filter(Boolean),
      where_things_stand: readString(src, "where_things_stand", L.where_things_stand, { multiline: true }),
      faqs: readObjectList(src, "faqs", L.faqs, "faqs", (item, label) => ({
        question: readString(item, "question", L.faq_question, { label: `${label} question` }),
        answer: readString(item, "answer", L.faq_answer, { label: `${label} answer`, multiline: true }),
      })).filter((f) => f.question || f.answer),
      target_keyword: readString(src, "target_keyword", L.target_keyword),
      keywords: plainWordsList(readStringList(src, "keywords", L.keywords, L.keyword).filter(Boolean), "keywords"),
      tags: plainWordsList(readStringList(src, "tags", L.tags, L.tag).filter(Boolean), "tags"),
      internal_links: readObjectList(src, "internal_links", L.internal_links, "internal_links", (item, label) => ({
        url: readString(item, "url", L.url, { label: `${label} url` }),
        anchor: readString(item, "anchor", L.anchor, { label: `${label} anchor` }),
      })),
      external_links: readObjectList(src, "external_links", L.external_links, "external_links", (item, label) => ({
        label: readString(item, "label", L.label, { label: `${label} label` }),
        url: readString(item, "url", L.url, { label: `${label} url` }),
      })),
      date: readString(src, "date", L.date),
      issue_id: readString(src, "issue_id", L.issue_id),
    };
    if (letter.date && !ISO_DATE_RE.test(letter.date)) fail(`date "${letter.date}" is not YYYY-MM-DD.`);
    return { ok: true, letter };
  } catch (err) {
    if (err instanceof ShapeError) return { ok: false, error: err.message };
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Row building

function isoToday(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function oneLine(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function httpUrl(value) {
  try {
    const u = new URL(String(value || ""));
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

/**
 * The slug of an article of the company's own site from a full URL
 * (https://www.<domain>/articles/<slug>/), else "".
 */
export function articleSlugFromUrl(url, domain) {
  const apex = apexOfDomain(domain);
  if (!apex) return "";
  let u;
  try {
    u = new URL(String(url || ""));
  } catch {
    return "";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "";
  if (u.username || u.password || u.port || u.search) return "";
  const host = u.hostname.toLowerCase();
  if (host !== apex && host !== `www.${apex}`) return "";
  const m = u.pathname.match(/^\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/);
  return m ? m[1] : "";
}

/**
 * Portal internal links → TNV / site frontmatter shape { slug, anchor }; anything not an article of this site is dropped.
 * @param {Array<{ url?: string, anchor?: string }>} links
 * @param {{ domain?: string, ownSlug?: string }} [options]
 */
export function convertInternalLinks(links, { domain, ownSlug } = {}) {
  const out = [];
  const seen = new Set();
  for (const link of Array.isArray(links) ? links : []) {
    const slug = articleSlugFromUrl(link?.url, domain);
    const anchor = oneLine(link?.anchor).slice(0, LETTER_LIMITS.anchor);
    if (!slug || !anchor || slug === ownSlug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, anchor });
    if (out.length >= LETTER_LIMITS.internal_links) break;
  }
  return out;
}

/**
 * Portal external links → TNV rows' shape { label, url, addedAt, kind }; http(s) only, one per URL.
 * @param {Array<{ label?: string, url?: string }>} links
 * @param {{ addedAt?: string }} [options]
 */
export function convertExternalLinks(links, { addedAt } = {}) {
  const out = [];
  const seen = new Set();
  for (const link of Array.isArray(links) ? links : []) {
    const url = httpUrl(link?.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ label: oneLine(link?.label) || url, url, addedAt, kind: "" });
    if (out.length >= LETTER_LIMITS.external_links) break;
  }
  return out;
}

/** The Where Things Stand section, written exactly as wts.js writes it; "" when there is no paragraph. */
export function buildWtsSection(paragraph) {
  const skeleton = `${WTS_HEADING}\n${WTS_START}\n${WTS_END}`;
  const filled = replaceWtsSection(skeleton, paragraph);
  return filled.ok ? filled.content : "";
}

/**
 * The article body in the order generated articles use:
 * The Short Answer, the letter's text, Where Things Stand, Key Takeaways.
 * An empty part is left out (letterProblems says so).
 */
export function buildLetterBody(letter) {
  const parts = [];
  const shortAnswer = String(letter?.short_answer || "").trim();
  if (shortAnswer) parts.push(`${SHORT_ANSWER_HEADING}\n\n${shortAnswer}`);
  const main = String(letter?.body_md || "").trim();
  if (main) parts.push(main);
  const wts = buildWtsSection(letter?.where_things_stand);
  if (wts) parts.push(wts);
  const takeaways = (Array.isArray(letter?.key_takeaways) ? letter.key_takeaways : [])
    .map((t) => oneLine(t).replace(/^(?:[-*+]|\d+[.)])\s+/, ""))
    .filter(Boolean);
  if (takeaways.length) parts.push(`${KEY_TAKEAWAYS_HEADING}\n\n${takeaways.map((t) => `- ${t}`).join("\n")}`);
  return parts.join("\n\n") + "\n";
}

export function letterImageAlt(title) {
  const t = oneLine(title).replace(/[.!?]+$/, "");
  return `Illustration for the letter: ${t}.`;
}

/**
 * A generated_articles row for a parsed letter, in the shape buildGeneratedArticleRow produces.
 * Only call with a letter from parseLetterPayload (the slug is checked there; checked again here).
 * @param {object} letter from parseLetterPayload
 * @param {{ companyId?: string, today?: string, author?: string, domain?: string, now?: string, pillarKeyword?: string }} [options]
 *   today: YYYY-MM-DD, used when the letter has no date; author: the publish path's default
 *   author id; domain: the company's site domain, to turn internal links into slugs;
 *   pillarKeyword: the Related Pillar chosen on the card (saved as generated cluster articles save it).
 */
export function letterToArticleRow(letter, { companyId, today, author, domain, now, pillarKeyword } = {}) {
  const slug = String(letter?.slug || "").trim();
  if (!SLUG_RE.test(slug) || slug.length > LETTER_LIMITS.slug) throw new Error("The letter's address (slug) is not valid.");
  const day = ISO_DATE_RE.test(String(today || "")) ? today : isoToday();
  const date = ISO_DATE_RE.test(String(letter?.date || "")) ? letter.date : day;
  const title = oneLine(letter?.title);
  const strings = (list) => (Array.isArray(list) ? list.map(oneLine).filter(Boolean) : []);
  const targetKeyword = oneLine(letter?.target_keyword);
  return {
    company_id: companyId,
    ...letterPillarFields({ pillarKeyword, targetKeyword, title }),
    type: LETTER_TYPE,
    target_keyword: targetKeyword,
    status: "drafted",
    title,
    h1: title || null,
    description: oneLine(letter?.description),
    slug,
    date,
    updated_date: date,
    author: author ? String(author) : null,
    category: LETTER_CATEGORY,
    tags: strings(letter?.tags),
    image_alt: letterImageAlt(title),
    keywords: strings(letter?.keywords),
    draft: true,
    internal_links: convertInternalLinks(letter?.internal_links, { domain, ownSlug: slug }),
    external_links: convertExternalLinks(letter?.external_links, { addedAt: date }),
    faqs: (Array.isArray(letter?.faqs) ? letter.faqs : [])
      .map((f) => ({ question: oneLine(f?.question), answer: String(f?.answer || "").trim() }))
      .filter((f) => f.question || f.answer),
    body: buildLetterBody(letter),
    where_things_stand_sources: [],
    source: LETTER_SOURCE,
    updated_at: now || new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Related Pillar

/**
 * pillar_keyword and supporting_keyword for a letter. pillar_keyword is the pillar's
 * name as saveGeneratedArticles stores it (stripNoVolumeTag). supporting_keyword is
 * never empty: everything that tells a pillar article from a supporting one
 * (Articles' isPillarArticle, the coverage map on publish, the Clusters audit, the
 * articles summary) reads an empty supporting_keyword as "the pillar article itself".
 * The letter's target keyword is used, else its title.
 * @param {{ pillarKeyword?: string, targetKeyword?: string, title?: string }} [fields]
 */
export function letterPillarFields({ pillarKeyword, targetKeyword, title } = {}) {
  const pillar = stripNoVolumeTag(pillarKeyword);
  const supporting = stripNoVolumeTag(targetKeyword) || oneLine(title) || "letter";
  return { pillar_keyword: pillar, supporting_keyword: supporting };
}

const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from has have how i if in into is it its of on or our that the their them they this to vs was what when where which who why will with without you your".split(" ")
);

/** Lower-case word stems: stop words dropped, plurals folded (investors → investor, companies → company). */
export function pillarWords(text) {
  const out = new Set();
  for (const raw of String(text || "").toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!raw || STOP_WORDS.has(raw)) continue;
    let w = raw;
    if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
    else if (w.length > 4 && /(?:ses|xes|zes|ches|shes)$/.test(w)) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith("s") && !/(?:ss|us|is)$/.test(w)) w = w.slice(0, -1);
    out.add(w);
  }
  return out;
}

/** Weights of the letter's fields in the pillar suggestion, highest first. */
export const PILLAR_FIELD_WEIGHTS = { target_keyword: 8, keywords: 4, tags: 2, title: 1 };

/**
 * The company's pillars for the Related Pillar select, best source first:
 * the AEO Playbook's pillars (their site topic name, which AEO Generation saves as
 * pillar_keyword and the site's topic hubs match exactly), else the keyword map
 * (content_coverage.pillars), else the pillar names already in the library.
 * Each with its count of published library articles.
 * @param {{ aeoPillars?: Array<{ topic_name?: string, name?: string }>, coveragePillars?: Array<{ keyword?: string }>, libraryRows?: Array<{ pillar_keyword?: string, status?: string }> }} sources
 * @returns {Array<{ keyword: string, label: string, published: number }>}
 */
export function companyPillars({ aeoPillars, coveragePillars, libraryRows } = {}) {
  const rows = Array.isArray(libraryRows) ? libraryRows : [];
  const published = new Map();
  const inLibrary = [];
  const text = (v) => (typeof v === "string" ? v : "");
  for (const row of rows) {
    const key = stripNoVolumeTag(text(row?.pillar_keyword));
    if (!key) continue;
    if (!inLibrary.includes(key)) inLibrary.push(key);
    if (row?.status === "published") published.set(key, (published.get(key) || 0) + 1);
  }
  const pick = (list) => {
    const out = [];
    for (const item of list) {
      const keyword = stripNoVolumeTag(text(item.keyword));
      if (!keyword || out.some((p) => p.keyword === keyword)) continue;
      const name = text(item.name).trim();
      const label = name && name.toLowerCase() !== keyword.toLowerCase() ? `${keyword} (${name})` : keyword;
      out.push({ keyword, label, published: published.get(keyword) || 0 });
    }
    return out;
  };
  const fromAeo = pick((Array.isArray(aeoPillars) ? aeoPillars : []).map((p) => ({ keyword: p?.topic_name, name: p?.name })));
  if (fromAeo.length) return fromAeo;
  const fromMap = pick((Array.isArray(coveragePillars) ? coveragePillars : []).map((p) => ({ keyword: p?.keyword })));
  if (fromMap.length) return fromMap;
  return pick(inLibrary.sort((a, b) => a.localeCompare(b)).map((keyword) => ({ keyword })));
}

/**
 * The pillar that best fits a letter: for each pillar, the share of its words found in
 * the letter's target keyword, keywords, tags and title, weighted in that order.
 * Ties go to the pillar with more published articles, then alphabetically.
 * Null when no pillar shares a word with the letter (the CEO picks).
 * @param {{ target_keyword?: string, keywords?: string[], tags?: string[], title?: string }} letter
 * @param {Array<{ keyword: string, published?: number }>} pillars
 * @returns {{ keyword: string, score: number } | null}
 */
export function suggestPillar(letter, pillars) {
  const fields = {
    target_keyword: pillarWords(letter?.target_keyword),
    keywords: pillarWords((Array.isArray(letter?.keywords) ? letter.keywords : []).join(" ")),
    tags: pillarWords((Array.isArray(letter?.tags) ? letter.tags : []).join(" ")),
    title: pillarWords(letter?.title),
  };
  let best = null;
  for (const pillar of Array.isArray(pillars) ? pillars : []) {
    const words = pillarWords(pillar?.keyword);
    if (!words.size) continue;
    let score = 0;
    for (const [field, weight] of Object.entries(PILLAR_FIELD_WEIGHTS)) {
      let hits = 0;
      for (const w of words) if (fields[field].has(w)) hits += 1;
      score += weight * (hits / words.size);
    }
    const candidate = { keyword: pillar.keyword, score, published: Number(pillar.published) || 0 };
    if (
      !best ||
      candidate.score > best.score + 1e-9 ||
      (Math.abs(candidate.score - best.score) <= 1e-9 &&
        (candidate.published > best.published ||
          (candidate.published === best.published && candidate.keyword.localeCompare(best.keyword) < 0)))
    ) {
      best = candidate;
    }
  }
  return best && best.score > 0 ? { keyword: best.keyword, score: best.score } : null;
}

// ---------------------------------------------------------------------------
// The art-director hero image for a letter (sceneHero.makeHero / /api/aeo-hero-scene)

const SCENE_SKIP_HEADINGS = /^(?:the short answer|where things stand|key takeaways)$/i;

/** H2 headings of a saved body outside code blocks, in order, without trailing #s. */
function h2Headings(body) {
  return withoutCode(String(body || "").replace(/\r\n?/g, "\n"))
    .split("\n")
    .map((line) => line.match(/^##[ \t]+(.+?)[ \t#]*$/))
    .filter(Boolean)
    .map((m) => m[1].trim())
    .filter(Boolean);
}

/** The first paragraph of the "## The Short Answer" section of a saved body; "" when there is none. */
export function shortAnswerOfBody(body) {
  const lines = String(body || "").replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^##[ \t]+The Short Answer[ \t]*$/i.test(line));
  if (start === -1) return "";
  const para = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}[ \t]/.test(line) || /^<!--/.test(line.trim())) break;
    if (!line.trim()) {
      if (para.length) break;
      continue;
    }
    para.push(line.trim());
  }
  return para.join(" ");
}

/** The body's own section headings: every ## heading except The Short Answer, Where Things Stand and Key Takeaways. */
export function letterSectionHeadings(body) {
  return h2Headings(body).filter((h) => !SCENE_SKIP_HEADINGS.test(h));
}

/**
 * What makeHero is given for a letter: title, description, angle = the Short Answer
 * (the payload's while it is in memory, else from the saved body), outline = the
 * body's section headings (makeHero sends them as `headings`).
 * @param {{ title?: string, description?: string, body?: string }} row
 * @param {{ shortAnswer?: string }} [options]
 */
export function letterSceneRequest(row, { shortAnswer } = {}) {
  const angle = oneLine(shortAnswer) || oneLine(shortAnswerOfBody(row?.body));
  return {
    title: oneLine(row?.title),
    description: oneLine(row?.description),
    angle,
    outline: letterSectionHeadings(row?.body).map((heading) => ({ heading })),
  };
}

/**
 * Scenes of the company's recent images (rows newest first), for the endpoint's `avoid`: distinct, at most 6, not this row's.
 * @param {Array<{ id?: string, hero_source?: { scene?: string } | null }>} rows
 * @param {{ excludeId?: string, max?: number }} [options]
 */
export function recentScenes(rows, { excludeId, max = 6 } = {}) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (excludeId && row?.id === excludeId) continue;
    const scene = typeof row?.hero_source?.scene === "string" ? oneLine(row.hero_source.scene) : "";
    if (!scene || out.includes(scene)) continue;
    out.push(scene);
    if (out.length >= max) break;
  }
  return out;
}

/** hero_source for an art-director image, as AEO Generation's newHeroForDraft writes it. */
export function sceneHeroSource(scene, note) {
  return { source: "openai", sourceId: null, attribution: null, scene: String(scene || ""), note: oneLine(note) || null };
}

/**
 * Storage name a new letter image is first uploaded under: `<slug>--new-<time in base 36>`.
 * A slug never contains "--", so the upload's own "record the path on the row with this
 * slug" step matches no row, and the letter's current image file is never touched until
 * the new one is promoted (letterHero.promoteLetterHero).
 * @param {string} slug
 * @param {number} nowMs a clock value (Date.now())
 */
export function tempHeroName(slug, nowMs) {
  const s = String(slug || "").trim();
  const t = Math.max(0, Math.floor(Number(nowMs) || 0)).toString(36);
  return `${s}--new-${t}`;
}

/** Busy image runs, one id per row: a new set with the id added. */
export function addBusy(set, id) {
  const next = new Set(set || []);
  if (id) next.add(id);
  return next;
}

/** Busy image runs: a new set with the id removed (other runs stay busy). */
export function removeBusy(set, id) {
  const next = new Set(set || []);
  next.delete(id);
  return next;
}

/** May "Make another image" run for this row? Letters that are not published only. */
export function canMakeLetterImage(row) {
  return Boolean(row?.id) && row.source === LETTER_SOURCE && row.status !== "published";
}

/**
 * The rows a bulk publish may act on: never a letter whose image is still being made.
 * @param {object[]} rows
 * @param {Set<string> | string[] | string | null | undefined} busy one id, or the busy ids
 */
export function withoutImageInProgress(rows, busy) {
  const list = Array.isArray(rows) ? rows : [];
  const ids = busy instanceof Set ? busy : new Set(Array.isArray(busy) ? busy : busy ? [busy] : []);
  return ids.size ? list.filter((row) => !ids.has(row?.id)) : list;
}

// ---------------------------------------------------------------------------
// Replacing an earlier draft

/**
 * Columns cleared when an earlier import is replaced (they are empty when replacing is allowed;
 * cleared again for safety). The image (hero_storage_path, hero_source) is kept: same letter,
 * same address, same image, and no second paid generation.
 */
export const REPLACE_CLEARS = {
  published_url: null,
  published_at: null,
  last_synced_at: null,
};

/**
 * May a draft with the same slug be replaced by the letter? Only an earlier import
 * of a letter: source 'letter', never published, nothing live (no published URL,
 * date or sync), no open publish-schedule item and no brief pointing at it.
 * Its hero image does not stop it: the image is kept.
 * @param {object} existing generated_articles row (at least source, status and the hero / published columns)
 * @param {{ scheduled?: boolean, briefed?: boolean }} links
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export function replaceDecision(existing, { scheduled = false, briefed = false } = {}) {
  if (!existing) return { ok: true };
  if (existing.status === "published") return { ok: false, message: LETTER_MESSAGES.publishedTaken };
  if (existing.source !== LETTER_SOURCE) return { ok: false, message: LETTER_MESSAGES.replaceNotLetter };
  const filled = (v) => v != null && !(typeof v === "string" && !v.trim());
  if (
    scheduled ||
    briefed ||
    filled(existing.published_url) ||
    filled(existing.published_at) ||
    filled(existing.last_synced_at)
  ) {
    return { ok: false, message: LETTER_MESSAGES.replaceRefused };
  }
  return { ok: true };
}

/** The update that replaces an allowed earlier draft (company_id and slug stay as they are). */
export function replacementPatch(row) {
  const { company_id: _companyId, slug: _slug, ...rest } = row;
  return { ...rest, ...REPLACE_CLEARS };
}

// ---------------------------------------------------------------------------
// Problems (the rules validateGeneratedArticle and the site's schema and build enforce)

function countOccurrences(text, token) {
  let count = 0;
  let idx = text.indexOf(token);
  while (idx !== -1) {
    count += 1;
    idx = text.indexOf(token, idx + token.length);
  }
  return count;
}

/** Same rule as countKeyTakeawayBullets in api/generate-article.js. */
function keyTakeawayBullets(body) {
  const match = body.match(/(?:^|\n)##\s+Key Takeaways\s*\n([\s\S]*?)(?=\n##\s+|\n<!--|$)/);
  if (!match) return 0;
  return match[1].split("\n").filter((line) => /^\s*[-*+]\s+\S/.test(line)).length;
}

/** The body without fenced code blocks, so a "#" inside code is not an H1. */
function withoutCode(body) {
  return String(body || "").replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "");
}

/**
 * Links in the body to this site that are not https://www.<domain>/articles/<slug>/ of a
 * published article: relative links, other pages of the site, or articles not published.
 * @param {string} body
 * @param {{ domain?: string, publishedSlugs?: Iterable<string>, ownSlug?: string }} [options]
 * @returns {string[]} the link targets, as written
 */
export function badSiteLinks(body, { domain, publishedSlugs, ownSlug } = {}) {
  const apex = apexOfDomain(domain);
  const known = new Set(publishedSlugs || []);
  const bad = [];
  for (const raw of markdownLinkTargets(withoutCode(body))) {
    const target = String(raw || "").trim();
    if (!target || target.startsWith("#")) continue;
    if (!/^https?:\/\//i.test(target)) {
      bad.push(target); // relative or protocol-relative: always on this site
      continue;
    }
    let u;
    try {
      u = new URL(target);
    } catch {
      bad.push(target);
      continue;
    }
    const host = u.hostname.toLowerCase();
    if (!apex || (host !== apex && host !== `www.${apex}`)) continue; // another site
    const m = u.pathname.match(/^\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)\/$/);
    const exact =
      u.protocol === "https:" && host === `www.${apex}` && !u.username && !u.port && !u.search && !u.hash && m;
    if (!exact || m[1] === ownSlug || !known.has(m[1])) bad.push(target);
  }
  return [...new Set(bad)];
}

/**
 * What would stop the article from passing the site's schema and build
 * (blocking), or TNV's generation checks only (advisory), in plain words.
 * @param {object} row a generated_articles row
 * @param {{ domain?: string, publishedSlugs?: Iterable<string> }} [options]
 *   domain: the company's site domain; publishedSlugs: slugs of the company's published
 *   articles (missing = none known, so every link to an article of the site is blocking).
 * @returns {{ blocking: string[], advisory: string[] }}
 */
export function letterProblems(row, { domain, publishedSlugs } = {}) {
  const blocking = [];
  const advisory = [];
  const title = String(row?.title || "");
  const description = String(row?.description || "");
  const slug = String(row?.slug || "").trim();
  const body = String(row?.body || "");
  const tags = Array.isArray(row?.tags) ? row.tags.map((t) => String(t ?? "")).filter((t) => t.trim()) : [];
  const keywords = Array.isArray(row?.keywords) ? row.keywords.map((t) => String(t ?? "")).filter((t) => t.trim()) : [];
  const faqs = Array.isArray(row?.faqs) ? row.faqs : [];
  const externalLinks = Array.isArray(row?.external_links) ? row.external_links : [];
  const imageAlt = String(row?.image_alt || "");

  // Site schema (seo-core articleSchema): the build fails without these.
  if (title.length < 55 || title.length > 60) {
    blocking.push(`The title is ${title.length} characters. It must be 55 to 60.`);
  }
  if (description.length < 140 || description.length > 160) {
    blocking.push(`The description is ${description.length} characters. It must be 140 to 160.`);
  }
  if (tags.length < 4 || tags.length > 6) {
    blocking.push(`There ${tags.length === 1 ? "is 1 tag" : `are ${tags.length} tags`}. It needs 4 to 6.`);
  }
  if (!SLUG_RE.test(slug)) {
    blocking.push(`The address "${slug}" can only use lower-case letters, numbers and single hyphens.`);
  }
  if (!body.trim()) blocking.push("The article has no text.");
  if (imageAlt.trim().length < 10) blocking.push("The image description (alt text) needs at least 10 characters.");
  if (!ISO_DATE_RE.test(String(row?.date || ""))) blocking.push("The date is missing or not in YYYY-MM-DD form.");

  // Values the frontmatter writer would leave unquoted and YAML would misread.
  const yamlBad = [];
  if (yamlUnsafeValue(title)) yamlBad.push("the title");
  if (yamlUnsafeValue(description)) yamlBad.push("the description");
  if (row?.target_keyword && yamlUnsafeValue(row.target_keyword)) yamlBad.push("the target keyword");
  if (row?.supporting_keyword && yamlUnsafeValue(stripNoVolumeTag(row.supporting_keyword))) yamlBad.push("the supporting keyword");
  faqs.forEach((faq, i) => {
    if (yamlUnsafeValue(faq?.question)) yamlBad.push(`FAQ ${i + 1}'s question`);
    if (yamlUnsafeValue(faq?.answer)) yamlBad.push(`FAQ ${i + 1}'s answer`);
  });
  externalLinks.forEach((link, i) => {
    if (yamlUnsafeValue(link?.label || link?.url)) yamlBad.push(`link ${i + 1}'s label`);
  });
  if (yamlBad.length) {
    blocking.push(
      `${yamlBad.join(", ")} would not be read as text by the site (it is only a number, a word like true or null, or starts with "- ", ' or ~). Reword it.`.replace(/^./, (c) => c.toUpperCase())
    );
  }
  if (row?.pillar_keyword && yamlUnsafeValue(row.pillar_keyword)) {
    blocking.push(
      `The Related Pillar "${row.pillar_keyword}" would not be read as text by the site (a number, or it starts with "- ", ' or ~). Rename the pillar's site topic name in AEO Playbook › Content Map, then import the letter again.`
    );
  }
  const notPlain = [...tags, ...keywords].filter((t) => !isPlainWords(t.trim()));
  if (notPlain.length) {
    blocking.push(`Tags and keywords must be plain words (letters, digits, spaces, hyphens): ${notPlain.map((t) => `"${t}"`).join(", ")}.`);
  }

  // Build audit: the WTS markers.
  const starts = countOccurrences(body, WTS_START);
  const ends = countOccurrences(body, WTS_END);
  if (starts === 0 && ends === 0) {
    blocking.push("The Where Things Stand section is missing. The site build fails without it.");
  } else if (starts !== 1 || ends !== 1) {
    blocking.push(`The Where Things Stand markers must appear once each (found ${starts} start, ${ends} end).`);
  } else if (body.indexOf(WTS_END) < body.indexOf(WTS_START)) {
    blocking.push("The Where Things Stand markers are in the wrong order.");
  } else if (!body.slice(body.indexOf(WTS_START) + WTS_START.length, body.indexOf(WTS_END)).trim()) {
    advisory.push("The Where Things Stand section is empty.");
  }

  // Build audit (default): Key Takeaways.
  const takeawayHeadings = body.match(/(?:^|\n)##\s+Key Takeaways\s*(?:\n|$)/g) || [];
  if (takeawayHeadings.length === 0) {
    blocking.push("The Key Takeaways section is missing.");
  } else if (takeawayHeadings.length > 1) {
    blocking.push(`Key Takeaways appears ${takeawayHeadings.length} times. It must appear once.`);
  } else {
    const bullets = keyTakeawayBullets(body);
    if (bullets < 3 || bullets > 5) {
      advisory.push(`Key Takeaways has ${bullets} point${bullets === 1 ? "" : "s"}. It needs 3 to 5.`);
    }
  }

  // The body's own markup: an H1 (the page already has one), raw HTML, unsafe links.
  const prose = withoutCode(body);
  if (/^#[ \t]+\S|^#[ \t]*$/m.test(prose) || /^[^\s#>\-*].*\n=+[ \t]*$/m.test(prose) || /<h1\b/i.test(prose)) {
    blocking.push("The text has a top-level heading (# or <h1>). The page already has its title as the heading; use ## instead.");
  }
  const withoutMarkers = body.split(WTS_START).join("").split(WTS_END).join("");
  const markup = unsafeMarkup(withoutMarkers);
  if (markup) blocking.push(`The text ${markup}. Remove it.`);
  const siteLinks = badSiteLinks(body, { domain, publishedSlugs, ownSlug: slug });
  if (siteLinks.length) {
    const apex = apexOfDomain(domain) || "the site";
    blocking.push(
      `The text links to pages of this site that are not published articles at https://www.${apex}/articles/<address>/: ${siteLinks.join(", ")}. The site build fails on a link to a page that does not exist; use full addresses of published articles only.`
    );
  }

  // Generator rules that the site does not enforce.
  if (body.trim()) {
    for (const err of shortAnswerErrors(body)) {
      const words = err.match(/is (\d+) words/);
      if (/must open with/.test(err)) {
        advisory.push('The text should open with "The Short Answer" section, once.');
      } else if (words) {
        advisory.push(`The Short Answer is ${words[1]} words. Write 60 to 90 (the check allows 40 to 100).`);
      } else {
        advisory.push(`The Short Answer: ${err}`);
      }
    }
  }
  if (faqs.length < 2 || faqs.length > 4) {
    advisory.push(`There ${faqs.length === 1 ? "is 1 FAQ" : `are ${faqs.length} FAQs`}. It needs 2 to 4.`);
  } else {
    faqs.forEach((faq, i) => {
      if (!String(faq?.question || "").trim()) advisory.push(`FAQ ${i + 1} has no question.`);
      if (!String(faq?.answer || "").trim()) advisory.push(`FAQ ${i + 1} has no answer.`);
    });
  }

  return { blocking, advisory };
}

/**
 * The check the Articles tool runs before a letter row is committed to the site
 * (Save, Publish, Fix & publish drafts, Publish to Site). Empty for rows that are
 * not letters.
 * @param {object} row
 * @param {{ domain?: string, publishedSlugs?: Iterable<string> }} [options]
 */
export function letterPublishBlockers(row, { domain, publishedSlugs } = {}) {
  if (row?.source !== LETTER_SOURCE) return [];
  if (!apexOfDomain(domain)) {
    return ["The company's site address could not be loaded, so this letter's links cannot be checked. Reload the page and try again."];
  }
  return letterProblems(row, { domain, publishedSlugs }).blocking;
}

// ---------------------------------------------------------------------------
// Fetch

export class LetterImportError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
}

const TOO_LARGE = () => new LetterImportError(`${LETTER_MESSAGES.shape} (The answer is too large.)`, "shape");

/** Read the body, stopping as soon as it passes `maxBytes`. */
export async function readCappedText(res, maxBytes = MAX_PAYLOAD_BYTES) {
  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw TOO_LARGE();
  const reader = res.body && typeof res.body.getReader === "function" ? res.body.getReader() : null;
  if (!reader) {
    const text = await res.text();
    if (typeof text !== "string" || new TextEncoder().encode(text).length > maxBytes) throw TOO_LARGE();
    return text;
  }
  const decoder = new TextDecoder("utf-8");
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore: the answer is refused either way
      }
      throw TOO_LARGE();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * Fetch the export once (no cookies, no redirects, 15 s) and parse it.
 * Call only with a URL that passed allowedLetterSource.
 * @returns {Promise<object>} the parsed letter
 * @throws {LetterImportError} with a plain message
 */
export async function fetchLetter(
  url,
  { fetchImpl = globalThis.fetch, timeoutMs = LETTER_FETCH_TIMEOUT_MS, maxBytes = MAX_PAYLOAD_BYTES } = {}
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let text;
  try {
    let res;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
    } catch (err) {
      throw networkError(controller, err);
    }
    if (res.status >= 400 && res.status < 500) throw new LetterImportError(LETTER_MESSAGES.expired, "expired");
    if (!res.ok) throw new LetterImportError(LETTER_MESSAGES.server, "server");
    try {
      text = await readCappedText(res, maxBytes);
    } catch (err) {
      if (err instanceof LetterImportError) throw err;
      throw networkError(controller, err);
    }
  } finally {
    clearTimeout(timer);
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new LetterImportError(`${LETTER_MESSAGES.shape} (The answer is not JSON.)`, "shape");
  }
  const parsed = parseLetterPayload(data);
  const result = /** @type {{ ok: boolean, letter?: object, error?: string }} */ (parsed);
  if (!result.ok) throw new LetterImportError(`${LETTER_MESSAGES.shape} (${result.error})`, "shape");
  return result.letter;
}

function networkError(controller, err) {
  if (controller.signal.aborted || err?.name === "AbortError") {
    return new LetterImportError(LETTER_MESSAGES.timeout, "timeout");
  }
  return new LetterImportError(LETTER_MESSAGES.network, "network");
}
