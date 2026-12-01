// Two Scenarios shaped like real ones, for the tests of the actions and the render check.
// (1) five personas lead and one ("Quality") is named and behind, 9 to 10;
// (2) all six should have named the company: two not retrieved, two retrieved, two cited.
import { READING_VERSION, absentChecks, absentRoutes, ownInventory, promptResults } from '../../lib/fan-out/results.js'

export const OWN = { id: 'own', name: 'Rupert', name_patterns: ['Rupert'], domains: ['heyrupert.com'], is_own: true }
export const RIVAL = { id: 'riv', name: 'RivalCo', name_patterns: ['RivalCo'], domains: ['rivalco.com'], is_own: false }
export const OPENVC = { id: 'ovc', name: 'OpenVC', name_patterns: ['OpenVC'], domains: ['openvc.app'], is_own: false }
export const FOUNDERSUITE = { id: 'fs', name: 'Foundersuite', name_patterns: ['Foundersuite'], domains: ['foundersuite.com'], is_own: false }

const page = (url, title = '') => ({ url, domain: new URL(url).hostname, title })
export const HOME = page('https://heyrupert.com/', 'Rupert: investor outreach for founders')
export const HOW = page('https://heyrupert.com/how-it-works', 'How Rupert works')
export const CASES = page('https://heyrupert.com/case-studies', 'Case studies')
export const ARTICLE = page('https://heyrupert.com/articles/best-investor-outreach-services/', 'Best investor outreach services (2026)')
export const CONSULT = page('https://heyrupert.com/articles/startup-fundraising-consultant/', 'Startup fundraising consultant: what to expect')
export const ALT = page('https://heyrupert.com/articles/openvc-alternatives/', 'OpenVC alternatives for founders')
export const LIST = page('https://www.seedtable.example/best-investor-databases-seed-round-2026', 'Best Investor Databases for a Seed Round (2026)')
export const OPENVC_HOME = page('https://openvc.app/', 'OpenVC')
export const FS_ALT = page('https://heyrupert.com/articles/foundersuite-alternatives/', 'Foundersuite alternatives for founders')
export const STRIPE = page('https://stripe.com/resources/more/startup-help', "Stripe's startup help resources")
export const VC_BLOG = page('https://www.vcblog.example/fundraising-tools', 'Fundraising tools we like')
export const FS_SEARCH = 'FounderSuite investor CRM fundraising platform features pricing 2026'
export const RIVAL_HOME = page('https://rivalco.com/', 'RivalCo')

const STYLES = ['polished', 'everyday', 'rough']
const PERSONAS = ['new', 'knows', 'veteran', 'speed', 'cost', 'quality']
export const prompts = PERSONAS.flatMap((p, i) => STYLES.map((s, j) => ({ id: `${p}-${s}`, form: 'medium', persona: p, style: s, origin: 'ai', angle: '', angle_no: null, sort: i * 3 + j, prompt: `As a founder (${p}), who can help me reach investors? (${s})` })))

let n = 0
const cap = (persona, i, { answer, tags = [], searches = [], cited = [], found = [] }) => ({ id: `${persona}-a${(n += 1)}`, status: 'ok', prompt_id: `${persona}-${STYLES[i % 3]}`, prompt_form: 'medium', answer, brand_entities: tags.map((name) => ({ name })), fan_out: searches, cited, search_results: found, searched: searches.length > 0, scenario_run_id: 'run-1' })
const row = (r, analysis) => ({ id: `res-${r.persona}`, prompt_id: r.promptId, scenario_run_id: 'run-1', verdict: r.verdict, v: READING_VERSION, analysis: { outcome: r.outcome, v: READING_VERSION, ...analysis } })

/* ---------- (1) five lead, one is behind ---------- */

export const TRACK_SEARCH = 'investor outreach firm verifiable track record'
export function case1() {
  const brands = [OWN, RIVAL]
  const runs = []
  for (const p of PERSONAS.slice(0, 5)) {
    for (let i = 0; i < 15; i += 1) {
      const named = i < 12
      const rival = i >= 10
      runs.push(cap(p, i, {
        answer: [named ? 'Rupert researches investors, writes the outreach and the founder approves every message.' : '', rival ? 'RivalCo prepares fundraising materials for founders.' : ''].filter(Boolean).join('\n'),
        searches: ['investor outreach service for founders'],
        cited: [...(named ? [HOW] : []), ...(rival ? [RIVAL_HOME] : [])],
        found: [HOW, RIVAL_HOME],
      }))
    }
  }
  // Quality: RivalCo in 10, Rupert in 9; the track-record search ran in 4 answers and Rupert is named in 1 of them.
  for (let i = 0; i < 15; i += 1) {
    const rupertAt = [0, 4, 5, 6, 7, 8, 9, 10, 11]
    const us = rupertAt.includes(i)
    const rival = i < 10
    runs.push(cap('quality', i, {
      answer: [us ? 'Rupert launched in 2026, so you cannot yet independently verify its track record. It researches investors and writes the outreach.' : '', rival ? 'RivalCo, founded by Joel Arberman, offers institutional-quality fundraising materials and a playbook.' : '', !us && !rival ? 'It depends on your stage.' : ''].filter(Boolean).join('\n'),
      searches: i < 4 ? [TRACK_SEARCH] : ['fundraising advisor quality materials seed'],
      cited: [...(us ? [HOW] : []), ...(rival ? [RIVAL_HOME] : []), ...(i === 11 ? [CASES] : [])],
      found: [HOW, RIVAL_HOME],
    }))
  }
  const results = promptResults(prompts, runs, brands)
  const byKey = Object.fromEntries(results.map((r) => [r.persona, r]))
  const readings = results.map((r) => {
    if (r.outcome === 'leads') return row(r, { fit: 'The page says the founder approves every message.', lessons: [{ lesson: 'The page says who approves each message.', evidence: 'How it works, step 3.' }] })
    return row(r, {
      kind: 'behind',
      leaders: [{ name: 'RivalCo', key: 'b:riv', runs: 10, first: 6, quotes: [], how: 'own_page', pages: [RIVAL_HOME] }],
      drops: [{ id: 's1', query: TRACK_SEARCH, wordings: [TRACK_SEARCH, 'verifiable track record investor outreach firm'], kind: 'options', here: { named: 1, answers: 4 }, elsewhere: { named: 8, answers: 11 } }],
      ownQuotes: [],
      ownPageRead: true,
      missing: [
        { point: 'RivalCo was founded by Joel Arberman.', leader: 'RivalCo', quote: 'RivalCo, founded by Joel Arberman', onOurPage: 'yes' },
        { point: 'RivalCo offers institutional-quality fundraising materials and a playbook.', leader: 'RivalCo', quote: 'offers institutional-quality fundraising materials and a playbook', onOurPage: 'no' },
      ],
      aboutUs: [
        { point: 'Rupert launched in 2026, so its track record is short.', quote: 'Rupert launched in 2026, so you cannot yet independently verify its track record', kind: 'reservation' },
        { point: 'Its results cannot yet be verified independently.', quote: 'you cannot yet independently verify its track record', kind: 'reservation' },
        { point: 'Rupert researches investors and writes the outreach.', quote: 'It researches investors and writes the outreach', kind: 'strength' },
      ],
      drop: { search: 's1', query: TRACK_SEARCH, why: 'Rupert is named in 1 of the 4 answers where ChatGPT searched for a verifiable track record.' },
    })
  })
  const inventory = ownInventory(runs, OWN, [HOME.url, HOW.url, CASES.url, ARTICLE.url])
  return { situation: { id: 'sit-1', code: 'F010', title: 'Founder Choosing Help to Reach Investors' }, runId: 'run-1', brands, runs, results, readings, inventory, quality: byKey.quality }
}

/* ---------- (2) all six should have named the company ---------- */

export function case2({ tweak = null } = {}) {
  const brands = [OWN, OPENVC, FOUNDERSUITE]
  const runs = []
  const ovc = 'OpenVC is a free investor database where founders filter funds by stage.'
  const fs = 'Foundersuite is a fundraising CRM with an investor database.'
  // Not retrieved (new, knows): 14 of 15 answers searched for OpenVC by name; the list cited in 10 names OpenVC and Foundersuite.
  for (const p of ['new', 'knows']) {
    for (let i = 0; i < 15; i += 1) {
      runs.push(cap(p, i, {
        answer: `${ovc}${i < 10 ? `\n${fs}` : ''}`,
        tags: i < 10 ? ['Foundersuite'] : [],
        searches: i < 14 ? [i % 2 ? 'OpenVC investor database review' : 'OpenVC investor database free 2026'] : ['seed round investor database'],
        // Two pages of others cited in 2 answers only: too few for an off-site action.
        cited: [OPENVC_HOME, ...(i < 10 ? [LIST] : []), ...(i === 10 || i === 11 ? [STRIPE] : []), ...(i === 12 || i === 13 ? [VC_BLOG] : [])],
        found: [OPENVC_HOME, ...(i < 10 ? [LIST] : []), ...(i === 3 ? [ALT] : [])],
      }))
    }
  }
  // Retrieved (veteran, speed): the comparison article in the results of 8, never a source.
  for (const p of ['veteran', 'speed']) {
    for (let i = 0; i < 15; i += 1) {
      runs.push(cap(p, i, {
        answer: `${ovc}\n${fs}`,
        tags: ['Foundersuite'],
        // A search that names one brand with a word asking for options: rule E2's, on the company's page about it.
        searches: [i === 0 ? 'OpenVC pricing 2026' : i >= 11 ? FS_SEARCH : 'best investor outreach services 2026'],
        cited: [OPENVC_HOME, page('https://www.foundersuite.com/pricing', 'Foundersuite pricing')],
        found: [OPENVC_HOME, ...(i < 8 ? [ARTICLE] : [])],
      }))
    }
  }
  // Cited (cost): the comparison article is a source in 9, and lists Rupert as one of its options.
  for (let i = 0; i < 15; i += 1) {
    runs.push(cap('cost', i, {
      answer: `${ovc}\n${fs}`,
      tags: ['Foundersuite'],
      searches: [i === 0 ? 'OpenVC pricing 2026' : 'best investor outreach services cheap'],
      cited: [...(i < 9 ? [ARTICLE] : []), OPENVC_HOME],
      found: [ARTICLE, OPENVC_HOME],
    }))
  }
  // Cited (quality): the consultant article is a source in 9; Rupert is its publisher, not one of the options it lists.
  for (let i = 0; i < 15; i += 1) {
    runs.push(cap('quality', i, {
      answer: `${ovc}\n${fs}`,
      tags: ['Foundersuite'],
      searches: [i === 0 ? 'OpenVC pricing 2026' : 'startup fundraising consultant quality'],
      cited: [...(i < 9 ? [CONSULT] : []), OPENVC_HOME],
      found: [CONSULT, OPENVC_HOME],
    }))
  }
  if (tweak) runs.forEach((r, i) => Object.assign(r, tweak(r, i) || {}))
  const results = promptResults(prompts, runs, brands)
  const homeRead = { url: HOME.url, domain: 'heyrupert.com', role: 'own_home', ok: true, text: 'Rupert researches investors and writes the outreach. The founder approves every message.' }
  const readings = results.map((r) => {
    const f = r.absent
    const pagesRead = [
      ...(r.outcome === 'not_retrieved' ? [
        { ...LIST, role: 'list', ok: true, runs: 10, text: 'Best Investor Databases for a Seed Round (2026). 1. OpenVC: free. 2. Foundersuite: CRM.' },
        { ...STRIPE, role: 'list', ok: true, runs: 2, text: 'Startup help: SCORE mentors, and Foundersuite for investor CRM.' },
        { ...VC_BLOG, role: 'list', ok: true, runs: 2, text: 'Tools we like: OpenVC.' },
      ] : []),
      ...(r.outcome === 'cited' ? [{ ...(r.persona === 'cost' ? ARTICLE : CONSULT), role: 'own_cited', ok: true, runs: 9, text: r.persona === 'cost' ? 'Best investor outreach services: OpenVC, Foundersuite and Rupert compared.' : 'What a startup fundraising consultant does. By Rupert. Options: OpenVC, Foundersuite.' }] : []),
      ...(r.outcome === 'retrieved' ? [{ ...ARTICLE, role: 'own_retrieved', ok: true, runs: 8, text: 'Best investor outreach services: Rupert writes outreach.' }] : []),
      { ...OPENVC_HOME, role: 'rival', brand: 'OpenVC', ok: true, runs: 15, text: 'OpenVC: free investor database.' },
      homeRead,
    ]
    const winners = absentRoutes(f.winners, brands, pagesRead)
    const ourCited = r.outcome === 'cited' ? { url: r.persona === 'cost' ? ARTICLE.url : CONSULT.url, appears: r.persona === 'cost' ? 'entry' : 'author_only', note: '' } : null
    const ourPage = r.outcome === 'retrieved' ? { url: ARTICLE.url, lacks: ['A price for each service', 'A named free tier', 'The number of investors in each database', 'A table of features by service'] } : null
    const { ownSeen: _seen, ...kept } = f
    return row(r, { kind: 'absent', facts: { ...kept, winners }, checks: absentChecks(pagesRead, winners, brands, ourCited), fit: { verdict: 'ours', why: '' }, lists: [], ourPage, ourCited })
  })
  const inventory = ownInventory(runs, OWN, [HOME.url, HOW.url, ARTICLE.url, CONSULT.url, ALT.url, FS_ALT.url]).map((p) => (p.url === FS_ALT.url ? { ...p, title: FS_ALT.title } : p))
  return { situation: { id: 'sit-2', code: 'F011', title: 'Founder Looking for an Investor Database' }, runId: 'run-1', brands, runs, results, readings, inventory }
}

/** A reply of the AI for the actions of a case: every action kept, worded plainly; `decide` makes those ids decisions. */
export function replyFor(candidates, { decide = [], drop = [] } = {}) {
  return JSON.stringify({
    actions: candidates.filter((c) => c.id).map((c) => (drop.includes(c.id)
      ? { id: c.id, keep: false, why: 'The pages of Rupert do not say this.' }
      : {
          id: c.id,
          keep: true,
          type: decide.includes(c.id) ? 'decision' : c.type,
          title: `Act on ${c.target?.title || c.target?.url || 'this'} for ${c.rules.join('+')}`,
          what: `Do the thing for ${c.target?.url || c.target?.title || 'this'}. Check it after.`,
          points: decide.includes(c.id) ? ['Add the playbook to the offer', 'Say plainly that it is not offered'] : ['A first concrete point', 'A second concrete point'],
          why: `${c.evidence[0]?.line || ''}`.slice(0, 200),
        })),
  })
}
