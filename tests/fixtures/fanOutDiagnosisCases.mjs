// Answers shaped like real captures, for the tests of the ladder, the diagnosis and the recommendations.
// One persona ("Cost", three writing styles, 15 answers); the company is Rupert (heyrupert.com).
import { READING_VERSION, promptResults } from '../../lib/fan-out/results.js'

const list = (v) => (Array.isArray(v) ? v : [])
import { appReasons, diagnosisRecord, finishRung, parseDiagnose, personaContext, personaSummary, rungFacts, rungQuotes } from '../../lib/fan-out/diagnosis.js'

export const OWN = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
export const OPENVC = { id: 'ovc', name: 'OpenVC', name_patterns: ['OpenVC'], domains: ['openvc.app'], is_own: false }
export const FOUNDERSUITE = { id: 'fs', name: 'Foundersuite', name_patterns: ['Foundersuite'], domains: ['foundersuite.com'], is_own: false }
export const BRANDS = [OWN, OPENVC, FOUNDERSUITE]

export const page = (url, title = '') => ({ url, domain: new URL(url).hostname, title })
export const HOME = page('https://heyrupert.com/', 'Rupert: investor outreach for founders')
export const SERVICES = page('https://heyrupert.com/investor-outreach-services', 'Investor outreach services for founders')
export const ARTICLE = page('https://heyrupert.com/articles/best-investor-outreach-services/', 'Best investor outreach services (2026)')
export const PRICING = page('https://heyrupert.com/pricing', 'Pricing')
export const CASES = page('https://heyrupert.com/case-studies', 'Case studies')
export const ALT = page('https://heyrupert.com/articles/openvc-alternatives/', 'OpenVC alternatives for founders')
export const LIST = page('https://www.seedtable.example/best-investor-outreach-services', 'Best investor outreach services')
export const LIST2 = page('https://www.vcblog.example/fundraising-tools', 'Fundraising tools we like')
export const OPENVC_HOME = page('https://openvc.app/', 'OpenVC')
export const FS_PRICING = page('https://www.foundersuite.com/pricing', 'Foundersuite pricing')

export const STYLES = ['polished', 'everyday', 'rough']
export const prompts = STYLES.map((s, j) => ({ id: `cost-${s}`, form: 'medium', persona: 'cost', style: s, origin: 'ai', angle: '', angle_no: null, sort: 12 + j, prompt: `I am a founder on a budget: who can help me reach investors? (${s})` }))

let n = 0
/** One capture of the persona: answer i (0 to 14). */
export const cap = (i, { answer = 'OpenVC is a free investor database.', searches = [], cited = [], found = [], searched, labels = {} } = {}) => ({
  id: `a${(n += 1)}`, status: 'ok', prompt_id: `cost-${STYLES[i % 3]}`, prompt_form: 'medium', answer, brand_entities: [], fan_out: searches, cited, search_results: found,
  searched: searched ?? searches.length > 0, mention_labels: labels, scenario_run_id: 'run-1',
})
/** Fifteen captures, each made by `f(i)`. */
export const fifteen = (f) => Array.from({ length: 15 }, (_, i) => cap(i, f(i)))
export const label = (brandId, l, quote) => ({ [brandId]: { label: l, quote } })

/** The persona result of a set of captures. */
export const personaOf = (runs, brands = BRANDS, options = {}) => promptResults(prompts, runs, brands, options).find((r) => r.persona === 'cost')

/**
 * The diagnosis of the persona, made the way the handler makes it, with no network: the pages read are given
 * (`texts`: url -> text; a url missing is "could not be read"), the checks too, and the AI's reply per rung.
 */
export function diagnoseSync(runs, { brands = BRANDS, inventory = [], checks = {}, texts = {}, rendered = [], signals = null, replies = {}, lessons = [], ignored = [], gates = [], subject = {} } = {}) {
  const result = personaOf(runs, brands, { ignored, gates })
  const ctx = personaContext(result, runs, brands, { ignored, inventory })
  const rungs = {}
  for (const k of ctx.ladder.active) {
    const facts = rungFacts(ctx, k)
    const read = facts.pages.map((p) => (texts[p.url] ? { ...p, ok: true, text: texts[p.url], rendered: rendered.includes(p.url) } : { ...p, ok: false, text: '', error: 'not read' }))
    let reply = typeof replies[k] === 'function' ? replies[k](facts) : replies[k]
    // "On the subject" (S) is the AI's. Unless a test says otherwise (`subject[rung]`: the pages it names, [] for none,
    // null for no answer), the AI is taken to agree with the app's word overlap.
    if (['not_retrieved', 'retrieved'].includes(k) && subject[k] !== null && !(reply && typeof reply === 'object' && list(reply.reasons).some((x) => x.key === 'S'))) {
      const pages = subject[k] !== undefined ? subject[k] : k === 'not_retrieved' ? [...new Set(facts.subject.filter((x) => x.page).map((x) => x.page.url))] : [facts.page?.onSubject ? facts.page.url : '', facts.subjectOwn?.url || ''].filter(Boolean)
      const searchesOf = (page) => (k === 'not_retrieved' ? facts.subject.filter((x) => x.page?.url === page).map((x) => ({ text: x.query })) : [])
      const s = pages.length ? pages.map((page) => ({ key: 'S', verdict: 'yes', why: 'On the subject.', page, items: searchesOf(page) })) : [{ key: 'S', verdict: 'no', why: 'No candidate is on the subject.', page: '' }]
      reply = typeof reply === 'string' ? reply : { ...(reply || {}), reasons: [...s, ...list(reply?.reasons)] }
    }
    const ai = reply ? parseDiagnose(typeof reply === 'string' ? reply : JSON.stringify(reply), { rung: k, quotes: rungQuotes(facts), pagesRead: read, facts }) : null
    const app = appReasons(ctx, facts, { checks, pagesRead: read, signals, ai })
    rungs[k] = finishRung(facts, app, ai, { lessons: k === 'top' ? lessons : [], pagesRead: read })
  }
  const summary = personaSummary(result, runs, brands, { ignored })
  const analysis = { ...diagnosisRecord({ result, summary, rungs, outcome: result.outcome, gate: result.gate }), lessons }
  return { result, ctx, rungs, row: { id: 'res-cost', prompt_id: result.promptId, scenario_run_id: 'run-1', verdict: result.verdict, v: READING_VERSION, analysis } }
}
