/**
 * Art-director hero images outside AEO Generation: letters (import card, article window,
 * "Fix & publish drafts") and, since 2026-12-06, ordinary drafts in "Fix & publish drafts"
 * (makeArticleHero).
 *
 * The hero image for a letter: the art-director path AEO Generation uses
 * (sceneHero.makeHero), with the letter's own title, description, Short Answer and
 * section headings, the company's image style, and the company's recent scenes to avoid.
 *
 * Storage: publishing reads a hero only from `<companyId>/<slug>.<ext>`
 * (lib/publish-to-site/handler.js heroPathForSlug), so that is where a letter's image
 * must end up. To never touch the current image until it is safe:
 *   1. makeHero uploads the new image under a temporary name (`<slug>--new-<time>`,
 *      see tempHeroName). Its "record the path on the row with this slug" step matches
 *      no row (no slug contains "--"). A run that times out can only land there.
 *   2. Only then is the row checked (still a draft letter) and the new image copied
 *      onto `<companyId>/<slug>.png`, and the row updated, guarded the same way.
 *   3. The temporary file is removed (best effort).
 */
import { supabase } from "@/lib/supabase";
import { HERO_BUCKET, heroStoragePath } from "../articleGeneration/heroImageStorage";
import { HERO_TIMEOUT_MS, makeHero, withTimeout } from "../articleGeneration/sceneHero";
import { LETTER_SOURCE, letterSceneRequest, recentScenes, sceneHeroSource, tempHeroName } from "./letterImport";
import { articleSceneRequest, mergeAvoid } from "./articleScene";

/** Rows read to find recent scenes (newest first); the avoid list keeps at most 6. */
const RECENT_ROWS = 30;

/**
 * An image error that says whether the letter's earlier image is untouched.
 * stage: "before" (nothing stored on the letter), "not_draft" (made, letter no longer a
 * draft: nothing changed), "after" (the image file was replaced but the row was not updated).
 */
export class LetterHeroError extends Error {
  constructor(message, stage) {
    super(message);
    this.stage = stage;
  }

  get earlierKept() {
    return this.stage !== "after";
  }
}

/**
 * The company's image style and its recent stored scenes (newest first, not this row's).
 * The scenes are a nicety: a failed read only means no list.
 */
async function sceneContext(companyId, rowId) {
  const [profile, recent] = await Promise.all([
    supabase.from("company_profiles").select("image_style").eq("company_id", companyId).maybeSingle(),
    supabase
      .from("generated_articles")
      .select("id, hero_source")
      .eq("company_id", companyId)
      .not("hero_source", "is", null)
      .order("updated_at", { ascending: false })
      .limit(RECENT_ROWS),
  ]);
  if (profile.error) throw new Error(`the company profile could not be read (${profile.error.message || "database error"})`);
  return {
    imageStyle: String(profile.data?.image_style || "").trim(),
    stored: recent.error ? [] : recentScenes(recent.data, { excludeId: rowId }),
  };
}

/**
 * The art-director image for an ordinary draft in "Fix & publish drafts" (called only
 * when the draft has no image: heroExists is false). Made under a temporary name, then
 * copied to the draft's own path, `<companyId>/<slug>.png`. `runScenes` are the scenes
 * made earlier in the same run; they go first in the avoid list.
 * @param {{ companyId: string, row: object, runScenes?: string[] }} args
 * @returns {Promise<{ patch: { hero_storage_path: string, hero_source: object }, scene: string }>}
 */
export async function makeArticleHero({ companyId, row, runScenes = [] }) {
  try {
    const { imageStyle, stored } = await sceneContext(companyId, row.id);
    const hero = await withTimeout(
      makeHero({
        companyId,
        slug: tempHeroName(row.slug, Date.now()),
        ...articleSceneRequest(row),
        imageStyle,
        note: "",
        avoid: mergeAvoid(runScenes, stored),
      }),
      HERO_TIMEOUT_MS,
      "The image"
    );
    // Made under a temporary name, then put at the draft's own path: a run that timed
    // out and finishes late can only land on the temporary file.
    const path = await promoteLetterHero({ companyId, row, tempPath: hero.storagePath });
    return {
      patch: { hero_storage_path: path, hero_source: sceneHeroSource(hero.scene, "") },
      scene: hero.scene,
    };
  } catch (err) {
    if (err instanceof LetterHeroError) throw err;
    throw new LetterHeroError(`the image could not be made (${err?.message || "unknown error"})`, "before");
  }
}

/**
 * Make the image under a temporary storage name. Touches no row and no current image.
 * @param {{ companyId: string, row: object, note?: string, shortAnswer?: string, now?: number }} args
 * @returns {Promise<{ tempPath: string, scene: string, note: string }>}
 */
export async function makeLetterHero({ companyId, row, note = "", shortAnswer = "", now = Date.now() }) {
  try {
    const { imageStyle, stored: avoid } = await sceneContext(companyId, row.id);
    const direction = String(note || "").trim();
    const hero = await withTimeout(
      makeHero({
        companyId,
        slug: tempHeroName(row.slug, now),
        ...letterSceneRequest(row, { shortAnswer }),
        imageStyle,
        note: direction,
        avoid,
      }),
      HERO_TIMEOUT_MS,
      "The image"
    );
    return { tempPath: hero.storagePath, scene: hero.scene, note: direction };
  } catch (err) {
    throw new LetterHeroError(`the image could not be made (${err?.message || "unknown error"})`, "before");
  }
}

/**
 * Copy the temporary image onto the letter's own path (`<companyId>/<slug>.png`),
 * then remove the temporary file. Returns the letter's path.
 */
export async function promoteLetterHero({ companyId, row, tempPath }) {
  const target = heroStoragePath(companyId, row.slug, "png");
  if (!target || !tempPath) throw new LetterHeroError("the image could not be stored (no storage path)", "before");
  const bucket = supabase.storage.from(HERO_BUCKET);
  const { data, error } = await bucket.download(tempPath);
  if (error || !data) throw new LetterHeroError(`the image could not be stored (${error?.message || "download failed"})`, "before");
  const up = await bucket.upload(target, data, { contentType: "image/png", upsert: true });
  if (up.error) throw new LetterHeroError(`the image could not be stored (${up.error.message || "upload failed"})`, "before");
  await bucket.remove([tempPath]).catch(() => {});
  return target;
}

/** Is the row still a draft letter? */
async function stillDraftLetter(companyId, rowId) {
  const { data, error } = await supabase
    .from("generated_articles")
    .select("id, source, status")
    .eq("id", rowId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw new LetterHeroError(`the letter could not be checked (${error.message || "database error"})`, "before");
  return Boolean(data && data.source === LETTER_SOURCE && data.status !== "published");
}

const NOT_DRAFT = "the new image was made, but the letter is no longer a draft (published or deleted meanwhile), so its image was not changed";

/**
 * Make the image and save it on the letter (a draft letter only). Returns the saved row.
 * @param {{ companyId: string, row: object, note?: string, shortAnswer?: string }} args
 * @throws {LetterHeroError}
 */
export async function saveLetterHero({ companyId, row, note = "", shortAnswer = "" }) {
  const made = await makeLetterHero({ companyId, row, note, shortAnswer });
  const discard = () => supabase.storage.from(HERO_BUCKET).remove([made.tempPath]).catch(() => {});
  if (!(await stillDraftLetter(companyId, row.id))) {
    await discard();
    throw new LetterHeroError(NOT_DRAFT, "not_draft");
  }
  const path = await promoteLetterHero({ companyId, row, tempPath: made.tempPath });
  const { data, error } = await supabase
    .from("generated_articles")
    .update({ hero_storage_path: path, hero_source: sceneHeroSource(made.scene, made.note), updated_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("company_id", companyId)
    .eq("source", LETTER_SOURCE)
    .neq("status", "published")
    .select()
    .maybeSingle();
  if (error) {
    throw new LetterHeroError(`the new image was stored, but the letter could not be updated (${error.message || "database error"})`, "after");
  }
  if (!data) {
    throw new LetterHeroError("the new image was stored, but the letter stopped being a draft at that moment, so its record was not updated", "after");
  }
  return data;
}
