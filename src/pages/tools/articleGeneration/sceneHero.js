/**
 * The art-director hero image: Claude writes one concrete scene for the
 * article (/api/aeo-hero-scene, lib/aeo/heroScene.js), in the company's image
 * style, then the image model renders it at high quality.
 *
 * Moved unchanged from aeoGeneration/draft.js (makeHero, HERO_TIMEOUT_MS,
 * withTimeout) so the Articles tool can use it without loading the AEO
 * Generation writer. The one addition: an optional `avoid` list of recent
 * scenes, sent only when it is not empty, so AEO Generation's request is
 * exactly what it was.
 */
import { jsonAuthHeaders } from "@/lib/authHeaders";
import { generateOneImage, imageSrcFromResult } from "../aiImage/generateImageClient";
import { cropImageTo16x9 } from "../aiImage/cropImage";
import { finishHeroImage } from "./heroImageStorage";
import { heroSceneBody } from "./sceneHeroBody";

// The image server function stops at ~2.5 minutes; past this the request is treated as stuck.
export const HERO_TIMEOUT_MS = 4 * 60 * 1000;

export function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${Math.round(ms / 60000)} minutes and was stopped. Try again.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Hero image: Claude writes a concrete scene for this article in the
 * company's image style, then the image model renders it (high quality).
 */
export async function makeHero({ companyId, slug, title, description, angle, outline, imageStyle, note = "", avoid = [] }) {
  const res = await fetch("/api/aeo-hero-scene", {
    method: "POST",
    headers: await jsonAuthHeaders(),
    body: JSON.stringify(heroSceneBody({ title, description, angle, outline, imageStyle, note, avoid })),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.scene) throw new Error(body.error || `Image scene failed (${res.status})`);
  const raw = await generateOneImage({ prompt: body.scene, size: "1536x1024", quality: "high" });
  const src = imageSrcFromResult(raw);
  if (!src) throw new Error("No image returned");
  const cropped = await cropImageTo16x9(src);
  const finished = await finishHeroImage({ companyId, slug, cropped });
  if (!finished.storagePath) throw new Error(finished.storageError || "The image was not saved");
  return { storagePath: finished.storagePath, scene: body.scene };
}
