/**
 * What the art-director hero image (sceneHero.makeHero → /api/aeo-hero-scene) is told
 * about an article, read from the saved body. Pure; shared by letters
 * (letterImport.js) and ordinary drafts ("Fix & publish drafts").
 */

/** The body without fenced code blocks. */
export function withoutCode(body) {
  return String(body || "").replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "");
}

/** H2 headings of a saved body outside code blocks, in order, without trailing #s. CRLF is read as LF. */
export function h2Headings(body) {
  return withoutCode(String(body || "").replace(/\r\n?/g, "\n"))
    .split("\n")
    .map((line) => line.match(/^##[ \t]+(.+?)[ \t#]*$/))
    .filter(Boolean)
    .map((m) => m[1].trim())
    .filter(Boolean);
}

/** The first paragraph under the first `##` heading matching `headingRe`; "" when there is none. */
export function firstParagraphUnder(body, headingRe) {
  const lines = String(body || "").replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((line) => {
    const m = line.match(/^##[ \t]+(.+?)[ \t#]*$/);
    return Boolean(m && headingRe.test(m[1].trim()));
  });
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

/** The first paragraph of the "## The Short Answer" section of a saved body; "" when there is none. */
export function shortAnswerOfBody(body) {
  return firstParagraphUnder(body, /^the short answer$/i);
}

/**
 * Standard sections of TNV's generated articles that say nothing about the subject:
 * The Short Answer and TL;DR (sent as the angle instead), Where Things Stand and Key
 * Takeaways (appended to every article, lib/generate-article/prompt.js), and the usual
 * FAQ / sources / conclusion / contents sections.
 */
export const ARTICLE_BOILERPLATE_HEADINGS =
  /^(?:the short answer|tl;?\s?dr|where things stand|key takeaways|faqs?|frequently asked questions|sources|references|further reading|conclusion|final thoughts|table of contents|contents)$/i;

/** The body's own ## headings, minus the sections matched by `skip`. */
export function sectionHeadings(body, skip = ARTICLE_BOILERPLATE_HEADINGS) {
  return h2Headings(body).filter((h) => !skip.test(h));
}

function oneLine(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

/**
 * The best one-line statement of an ordinary article for the scene's angle: its Short
 * Answer (every TNV-generated article opens with one), else a TL;DR section, else "".
 * The library has no search intent column, and the description is sent on its own.
 */
export function articleAngle(body) {
  return oneLine(shortAnswerOfBody(body)) || oneLine(firstParagraphUnder(body, /^tl;?\s?dr$/i));
}

/**
 * What makeHero is given for an ordinary draft.
 * @param {{ title?: string, description?: string, body?: string }} row
 */
export function articleSceneRequest(row) {
  return {
    title: oneLine(row?.title),
    description: oneLine(row?.description),
    angle: articleAngle(row?.body),
    outline: sectionHeadings(row?.body).map((heading) => ({ heading })),
  };
}

/**
 * The `avoid` list: scenes made earlier in this run first (newest first), then the
 * company's recent stored scenes; distinct, at most `max`.
 * @param {string[]} runScenes scenes made in this run, oldest first
 * @param {string[]} storedScenes from recentScenes, newest first
 */
export function mergeAvoid(runScenes, storedScenes, max = 6) {
  const out = [];
  const add = (scene) => {
    const s = oneLine(typeof scene === "string" ? scene : "");
    if (s && !out.includes(s) && out.length < max) out.push(s);
  };
  [...(Array.isArray(runScenes) ? runScenes : [])].reverse().forEach(add);
  (Array.isArray(storedScenes) ? storedScenes : []).forEach(add);
  return out;
}
