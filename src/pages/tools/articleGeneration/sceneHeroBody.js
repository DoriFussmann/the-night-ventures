/**
 * The JSON body makeHero sends to /api/aeo-hero-scene. Pure, so it can be tested.
 * `avoid` is added only when it has entries, so AEO Generation's body (which never
 * passes it) is exactly what it was before the move.
 * @param {{ title?: string, description?: string, angle?: string, outline?: Array<{ heading?: string }>, imageStyle?: string, note?: string, avoid?: string[] }} [input]
 */
export function heroSceneBody({ title, description, angle, outline, imageStyle, note = "", avoid = [] } = {}) {
  const recent = Array.isArray(avoid) ? avoid.filter(Boolean) : [];
  return {
    title,
    description,
    angle,
    headings: (outline || []).map((s) => s.heading).filter(Boolean),
    imageStyle,
    note,
    ...(recent.length ? { avoid: recent } : {}),
  };
}
