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
 */
import { WTS_END, WTS_START, replaceWtsSection } from "../../../../lib/article-updates/wts.js";
import { shortAnswerErrors } from "../../../../lib/generate-article/shortAnswer.js";

export const LETTER_PAYLOAD_VERSION = 1;
export const LETTER_EXPORT_PATH = "/api/newsletter/export";
export const LETTER_CATEGORY = "Letters";
/** Added to the generated_articles.source check by migration 101. */
export const LETTER_SOURCE = "letter";
export const LETTER_TYPE = "flex";
export const LETTER_FETCH_TIMEOUT_MS = 15000;
/** Largest response accepted, in characters of JSON text. */
export const MAX_PAYLOAD_CHARS = 500000;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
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
  slug: 120,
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
  keyword: 200,
  tags: 12,
  tag: 80,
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
// Payload parsing

class ShapeError extends Error {}

function fail(message) {
  throw new ShapeError(message);
}

/** Drop control characters other than tab and newline; normalise line ends. */
function clean(text) {
  return String(text)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

function readString(obj, key, max, { required = false, label = key } = {}) {
  const value = obj[key];
  if (value == null) {
    if (required) fail(`${label} is missing.`);
    return "";
  }
  if (typeof value !== "string") fail(`${label} is not text.`);
  const text = clean(value).trim();
  if (text.length > max) fail(`${label} is too long (${text.length} characters, at most ${max}).`);
  if (required && !text) fail(`${label} is empty.`);
  return text;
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
    const text = clean(item).trim();
    if (text.length > maxEach) fail(`${label} item ${i + 1} is too long.`);
    return text;
  });
}

function readObjectList(obj, key, maxItems, label, readItem) {
  return readList(obj, key, maxItems, label).map((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) fail(`${label} item ${i + 1} is not an object.`);
    return readItem(item, `${label} item ${i + 1}`);
  });
}

/** Tags and URLs that never belong in a letter's text; such a letter is refused. */
const UNSAFE_MARKUP = /<\s*\/?\s*(?:script|iframe|object|embed|form|style|link|meta|base)\b|\bjavascript\s*:|\bvbscript\s*:|\bdata\s*:\s*text\/html/i;

/**
 * Check the export's JSON and return the letter with every field typed,
 * trimmed and within its cap. Unknown fields are ignored.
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
    const letter = {
      title: readString(src, "title", L.title, { required: true }),
      description: readString(src, "description", L.description),
      slug: readString(src, "slug", L.slug, { required: true }),
      short_answer: readString(src, "short_answer", L.short_answer),
      body_md: readString(src, "body_md", L.body_md, { required: true, label: "body_md (the letter's text)" }),
      key_takeaways: readStringList(src, "key_takeaways", L.key_takeaways, L.key_takeaway).filter(Boolean),
      where_things_stand: readString(src, "where_things_stand", L.where_things_stand),
      faqs: readObjectList(src, "faqs", L.faqs, "faqs", (item, label) => ({
        question: readString(item, "question", L.faq_question, { label: `${label} question` }),
        answer: readString(item, "answer", L.faq_answer, { label: `${label} answer` }),
      })).filter((f) => f.question || f.answer),
      target_keyword: readString(src, "target_keyword", L.target_keyword),
      keywords: readStringList(src, "keywords", L.keywords, L.keyword).filter(Boolean),
      tags: readStringList(src, "tags", L.tags, L.tag).filter(Boolean),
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
    const texts = [
      letter.title, letter.description, letter.short_answer, letter.body_md, letter.where_things_stand,
      ...letter.key_takeaways, ...letter.faqs.flatMap((f) => [f.question, f.answer]),
    ];
    if (texts.some((t) => UNSAFE_MARKUP.test(t))) fail("The letter contains script or embed markup.");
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
 * @param {object} letter from parseLetterPayload
 * @param {{ companyId?: string, today?: string, author?: string, domain?: string, now?: string }} [options]
 *   today: YYYY-MM-DD, used when the letter has no date; author: the publish path's default
 *   author id; domain: the company's site domain, to turn internal links into slugs.
 */
export function letterToArticleRow(letter, { companyId, today, author, domain, now } = {}) {
  const day = ISO_DATE_RE.test(String(today || "")) ? today : isoToday();
  const date = ISO_DATE_RE.test(String(letter?.date || "")) ? letter.date : day;
  const slug = String(letter?.slug || "").trim();
  const title = oneLine(letter?.title);
  const strings = (list) => (Array.isArray(list) ? list.map(oneLine).filter(Boolean) : []);
  return {
    company_id: companyId,
    pillar_keyword: "",
    supporting_keyword: null,
    type: LETTER_TYPE,
    target_keyword: oneLine(letter?.target_keyword),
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

/** Paths of this site's articles linked from the body ("/articles/x/" or full URLs on the domain). */
export function bodyArticleLinks(body, domain) {
  const slugs = new Set();
  const re = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
  let m;
  while ((m = re.exec(String(body || "")))) {
    const href = m[1];
    const rel = href.match(/^\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?(?:[#?].*)?$/);
    if (rel) {
      slugs.add(rel[1]);
      continue;
    }
    const abs = articleSlugFromUrl(href.replace(/#.*$/, ""), domain);
    if (abs) slugs.add(abs);
  }
  return [...slugs];
}

/**
 * What would stop the article from passing TNV's generation checks or the
 * site's build, in plain words. Empty when it is in order. Never blocks the import.
 * @param {object} row a generated_articles row
 * @param {{ domain?: string, publishedSlugs?: Iterable<string> }} [options]
 *   publishedSlugs: slugs of the company's published articles; when given, links in the
 *   text to other articles of the site are checked against it.
 */
export function letterProblems(row, { domain, publishedSlugs } = {}) {
  const problems = [];
  const title = String(row?.title || "");
  const description = String(row?.description || "");
  const slug = String(row?.slug || "").trim();
  const body = String(row?.body || "");
  const tags = Array.isArray(row?.tags) ? row.tags.filter((t) => String(t || "").trim()) : [];
  const faqs = Array.isArray(row?.faqs) ? row.faqs : [];
  const imageAlt = String(row?.image_alt || "");

  if (title.length < 55 || title.length > 60) {
    problems.push(`The title is ${title.length} characters. It must be 55 to 60.`);
  }
  if (description.length < 140 || description.length > 160) {
    problems.push(`The description is ${description.length} characters. It must be 140 to 160.`);
  }
  if (tags.length < 4 || tags.length > 6) {
    problems.push(`There ${tags.length === 1 ? "is 1 tag" : `are ${tags.length} tags`}. It needs 4 to 6.`);
  }
  if (!SLUG_RE.test(slug)) {
    problems.push(`The address "${slug}" can only use lower-case letters, numbers and single hyphens.`);
  }
  if (!body.trim()) {
    problems.push("The article has no text.");
  }
  if (imageAlt.trim().length < 10) {
    problems.push("The image description (alt text) needs at least 10 characters.");
  }
  if (!ISO_DATE_RE.test(String(row?.date || ""))) {
    problems.push("The date is missing or not in YYYY-MM-DD form.");
  }

  if (body.trim()) {
    for (const err of shortAnswerErrors(body)) {
      const words = err.match(/is (\d+) words/);
      if (/must open with/.test(err)) {
        problems.push('The text must open with "The Short Answer" section, once.');
      } else if (words) {
        problems.push(`The Short Answer is ${words[1]} words. Write 60 to 90 (the check allows 40 to 100).`);
      } else {
        problems.push(`The Short Answer: ${err}`);
      }
    }
  }

  const starts = countOccurrences(body, WTS_START);
  const ends = countOccurrences(body, WTS_END);
  if (starts === 0 && ends === 0) {
    problems.push("The Where Things Stand section is missing. The site build fails without it.");
  } else if (starts !== 1 || ends !== 1) {
    problems.push(`The Where Things Stand markers must appear once each (found ${starts} start, ${ends} end).`);
  } else if (body.indexOf(WTS_END) < body.indexOf(WTS_START)) {
    problems.push("The Where Things Stand markers are in the wrong order.");
  } else if (!body.slice(body.indexOf(WTS_START) + WTS_START.length, body.indexOf(WTS_END)).trim()) {
    problems.push("The Where Things Stand section is empty.");
  }

  const takeawayHeadings = body.match(/(?:^|\n)##\s+Key Takeaways\s*(?:\n|$)/g) || [];
  if (takeawayHeadings.length === 0) {
    problems.push("The Key Takeaways section is missing.");
  } else if (takeawayHeadings.length > 1) {
    problems.push(`Key Takeaways appears ${takeawayHeadings.length} times. It must appear once.`);
  } else {
    const bullets = keyTakeawayBullets(body);
    if (bullets < 3 || bullets > 5) {
      problems.push(`Key Takeaways has ${bullets} point${bullets === 1 ? "" : "s"}. It needs 3 to 5.`);
    }
  }

  if (faqs.length < 2 || faqs.length > 4) {
    problems.push(`There ${faqs.length === 1 ? "is 1 FAQ" : `are ${faqs.length} FAQs`}. It needs 2 to 4.`);
  } else {
    faqs.forEach((faq, i) => {
      if (!String(faq?.question || "").trim()) problems.push(`FAQ ${i + 1} has no question.`);
      if (!String(faq?.answer || "").trim()) problems.push(`FAQ ${i + 1} has no answer.`);
    });
  }

  if (publishedSlugs) {
    const known = new Set(publishedSlugs);
    const missing = bodyArticleLinks(body, domain).filter((s) => s !== slug && !known.has(s));
    if (missing.length) {
      problems.push(
        `The text links to ${missing.length === 1 ? "an article" : "articles"} this library does not show as published (${missing
          .map((s) => `/articles/${s}/`)
          .join(", ")}). The site build fails on a link to a page that does not exist, so check ${missing.length === 1 ? "it" : "them"} first.`
      );
    }
  }

  return problems;
}

// ---------------------------------------------------------------------------
// Fetch

export class LetterImportError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
}

/**
 * Fetch the export once (no cookies, no redirects, 15 s) and parse it.
 * Call only with a URL that passed allowedLetterSource.
 * @returns {Promise<object>} the parsed letter
 * @throws {LetterImportError} with a plain message
 */
export async function fetchLetter(url, { fetchImpl = globalThis.fetch, timeoutMs = LETTER_FETCH_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  let text;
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
    text = await res.text();
  } catch (err) {
    if (controller.signal.aborted || err?.name === "AbortError") {
      throw new LetterImportError(LETTER_MESSAGES.timeout, "timeout");
    }
    throw new LetterImportError(LETTER_MESSAGES.network, "network");
  } finally {
    clearTimeout(timer);
  }

  if (res.status >= 400 && res.status < 500) throw new LetterImportError(LETTER_MESSAGES.expired, "expired");
  if (!res.ok) throw new LetterImportError(LETTER_MESSAGES.server, "server");
  if (typeof text !== "string" || text.length > MAX_PAYLOAD_CHARS) {
    throw new LetterImportError(`${LETTER_MESSAGES.shape} (The answer is too large.)`, "shape");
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
