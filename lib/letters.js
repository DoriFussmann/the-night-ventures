/**
 * Letters (newsletter issues imported from a company's own site, see
 * src/pages/tools/articles/letterImport.js) are published like articles but are
 * not part of the content plan. Pure; shared by the browser and the server.
 */

/**
 * A library row that is a letter: imported as one (`source = 'letter'`), or with the
 * category the site uses for letters ("Letters" / "Letter", any case), which also
 * covers a letter that came back through Sync from live without its source.
 * @param {{ source?: string | null, category?: string | null } | null | undefined} row
 */
export function isLetterRow(row) {
  if (row?.source === 'letter') return true
  const category = typeof row?.category === 'string' ? row.category.trim().toLowerCase() : ''
  return category === 'letters' || category === 'letter'
}

/** The rows that are not letters. */
export function withoutLetters(rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => !isLetterRow(row))
}
