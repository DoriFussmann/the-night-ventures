/**
 * The supporting keyword an AEO Generation draft is saved with.
 *
 * Across the app an article with no supporting keyword IS its pillar's article
 * (the Articles list, the keyword map, the Clusters audit, and the publisher's
 * overlap check, which refuses a second pillar article for a pillar keyword).
 * So only a pillar group's draft is saved without one; every other draft
 * carries its own target keyword (else its title), never empty. Pure.
 */
export function supportingKeywordFor({ group, targetKeyword, title } = {}) {
  if (group?.page_type === 'pillar') return ''
  return String(targetKeyword || '').trim() || String(title || '').trim()
}
