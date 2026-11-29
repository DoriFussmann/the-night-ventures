import test from 'node:test'
import assert from 'node:assert/strict'
import {
  anglesOf,
  buildProfilePrompt,
  buildReviewPrompt,
  cleanProfile,
  hasProfile,
  missingPairs,
  parseProfile,
  parseReview,
  profileText,
  REVIEW_ISSUES,
  thinFields,
  DIRECTIONS,
  PROMPT_MAX,
  PUSHABLE,
  STEPS,
  answerHeadings,
  briefFromTopic,
  buildPersonaPrompt,
  buildPromptsPrompt,
  buildTopicsPrompt,
  collectCited,
  collectQueries,
  decideAction,
  icpExcerpt,
  isWeak,
  listsToGetOn,
  namedIn,
  STAGE_TIER,
  buildCheckPrompt,
  buildStructurePrompt,
  isPersona,
  mergeSettings,
  sortPrompts,
  missingFields,
  parseCheck,
  parseJsonReply,
  parsePageTypes,
  parsePersona,
  parsePrompts,
  parseStructure,
  parseTopics,
  personLine,
  planRuns,
  promptIssues,
  promptLabel,
  renameForFields,
  renumberName,
  scenarioName,
  scenarioNumber,
  titleCase,
  scrubNames,
  situationText,
  staleAfter,
  topicStats,
} from '../lib/fan-out/core.js'

const OWN = 'brand-own'
const prompts = [
  { id: 'p-m', form: 'medium', prompt: 'I run a small SaaS in Austin. Should I raise money?' },
  { id: 'p-s', form: 'short', prompt: 'Should a tiny SaaS raise money?' },
]
const run = (id, promptId, runNo, fanOut, cited = [], brands = {}) => ({
  id, prompt_id: promptId, run_no: runNo, status: 'ok', fan_out: fanOut, cited, searched: fanOut.length > 0, brands,
  answer: '## 1\\. Can you raise with 7 customers?\n\ntext\n\n### Option B: An SBA microloan\n\n## $4,500\n',
})
// Shapes taken from the manual test of 2026-11-26.
const runs = [
  run('r1', 'p-m', 1, ['2025 pre-seed SaaS fundraising benchmarks SAFE valuation cap Carta', 'Florida angel investor networks Tampa Bay early stage startups 2026'], [{ domain: 'carta.com', url: 'https://carta.com/data/state-of-pre-seed-2025/', title: 'State of Pre-Seed' }]),
  run('r2', 'p-m', 2, ['Pre-seed SaaS fundraising benchmarks SAFE valuation cap Carta 2026', 'Y Combinator SAFE financing valuation cap dilution guide'], [{ domain: 'carta.com', url: 'https://carta.com/x', title: 'x' }, { domain: 'ycombinator.com', url: 'https://www.ycombinator.com/safe', title: 'SAFE' }]),
  run('r3', 'p-s', 1, ['pre-seed SaaS fundraising benchmarks SAFE valuation cap Carta'], [{ domain: 'carta.com', url: 'https://carta.com/x', title: 'x' }]),
  { id: 'r4', prompt_id: 'p-s', run_no: 2, status: 'failed', fan_out: [], cited: [], brands: {} },
]

test('staleAfter names the first later step that has data', () => {
  assert.equal(staleAfter('describe', { persona: true, prompts: true }), 'persona')
  assert.equal(staleAfter('persona', { prompts: false, run: true }), 'run')
  assert.equal(staleAfter('prompts', {}), '')
  assert.equal(staleAfter('topics', { push: true }), 'push')
  assert.deepEqual(STEPS, ['describe', 'persona', 'prompts', 'run', 'topics', 'push'])
})

test('parseJsonReply reads JSON inside a fence or a sentence and refuses a cut reply', () => {
  assert.deepEqual(parseJsonReply('```json\n{"a": 1}\n```'), { a: 1 })
  assert.deepEqual(parseJsonReply('Here it is: {"a": {"b": 2}} done'), { a: { b: 2 } })
  assert.throws(() => parseJsonReply('{"a": '), /incomplete/)
})

test('icpExcerpt keeps the customer line, Ideal Customer, Buyer Situations and Alternatives only', () => {
  const md = ['# ICP: Acme', 'Bootstrapped founders raising a first round.', '## Blocking Unknowns', 'secret-a', '## Ideal Customer', 'keep-ideal', '## Buyer Situations', '| S1 | First raise |', '### Notes', 'keep-note', '## Question Variables', 'secret-b', '## Alternatives', 'keep-alt'].join('\n')
  const out = icpExcerpt(md)
  for (const want of ['Bootstrapped founders', 'keep-ideal', '| S1 | First raise |', 'keep-note', 'keep-alt']) assert.ok(out.includes(want), want)
  for (const not of ['secret-a', 'secret-b']) assert.ok(!out.includes(not), not)
  assert.equal(icpExcerpt(''), '')
  const pitch = ['# ICP: Acme', 'Founders who want the Acme way.', '## Ideal Customer', 'keep-ideal', '## Problem & Reasons to Buy', 'why-acme', '## Buyer Situations', 'keep-sit'].join('\n')
  assert.ok(icpExcerpt(pitch).includes('why-acme') && icpExcerpt(pitch).includes('the Acme way'))
  const lean = icpExcerpt(pitch, 9000, { reasons: false, summary: false })
  assert.ok(lean.includes('keep-ideal') && lean.includes('keep-sit') && !lean.includes('why-acme') && !lean.includes('the Acme way'), lean)
})

const SITUATION = { who: 'Founder and CEO of a three-person B2B SaaS', trigger_event: 'Three weeks of cold outreach to investors got no reply', goal: 'Raise a seed round', stage: 'comparing', direction: 'recommend', comments: '' }

test('a Situation needs Who, Trigger, Goal and a known Stage; its text is one paragraph', () => {
  assert.deepEqual(missingFields(SITUATION), [])
  assert.deepEqual(missingFields({ who: 'x', stage: 'later' }), ['Trigger', 'Goal', 'Stage'])
  assert.equal(situationText(SITUATION), 'Founder and CEO of a three-person B2B SaaS. Three weeks of cold outreach to investors got no reply. Goal: Raise a seed round. Stage: Comparing')
})

test('free text is sorted into the fields; fields the text does not cover are flagged, not guessed', () => {
  assert.ok(buildStructurePrompt({ text: 'a tired solo founder' }).includes('a tired solo founder'))
  const out = parseStructure('{"who":"A solo founder","trigger":"","goal":"Raise money","stage":"Ready to buy","direction":"nonsense","additional_comments":"tired"}')
  assert.deepEqual(out.fields, { who: 'A solo founder', trigger_event: '', goal: 'Raise money', stage: 'ready_to_buy', direction: 'recommend', comments: 'tired' })
  assert.deepEqual(out.missing, ['Trigger'])
})

test('the overlap check lists the bank and keeps at most three matches, "same" first, from the bank only', () => {
  const bank = [
    { id: 'a', code: 'F001', title: 'Stuck after cold outreach', ...SITUATION },
    { id: 'b', code: 'F002', title: 'Old one', description: 'A founder, free text', who: '', trigger_event: '', goal: '', stage: null },
    { id: 'c', code: 'F003', title: 'Third', ...SITUATION, stage: 'exploring' },
    { id: 'd', code: 'F004', title: 'Fourth', ...SITUATION, stage: 'ready_to_buy' },
  ]
  const req = buildCheckPrompt({ fields: SITUATION, bank })
  assert.ok(req.includes('F001 · Stuck after cold outreach · trigger: Three weeks') && req.includes('F002 · Old one · (older, free text) A founder, free text'))
  assert.ok(/mainly on trigger, goal and stage/.test(req))
  assert.ok(buildCheckPrompt({ fields: SITUATION, bank: [] }).includes('(the bank is empty)'))
  const out = parseCheck('{"name":"Founder stuck after cold outreach","matches":[{"code":"F003","match":"variant","why":"other stage"},{"code":"f001","match":"same","why":"same all"},{"code":"F999","match":"same","why":"x"},{"code":"F002","match":"distinct","why":"x"},{"code":"F004","match":"variant","why":"y"},{"code":"F001","match":"variant","why":"dup"}]}', bank)
  assert.equal(out.name, 'Founder stuck after cold outreach')
  assert.deepEqual(out.matches.map((m) => [m.code, m.match]), [['F001', 'same'], ['F003', 'variant'], ['F004', 'variant']])
  assert.equal(out.matches[0].id, 'a')
})

test('the buyer profile is taken from the ICP without the company\'s arguments, and carries no brand', () => {
  const md = '# ICP: Rupert\nFounders who want to approve every message.\n## Ideal Customer\nFounder of a small B2B company\n## Problem & Reasons to Buy\nWhy us: flat fee\n## Buyer Situations\n| S1 | x |\n## Alternatives\nRivalCo'
  const req = buildProfilePrompt({ icpMd: md, names: ['Rupert', 'RivalCo'] })
  assert.ok(req.includes('Founder of a small B2B company') && req.includes('| S1 | x |'))
  assert.ok(!/flat fee|approve every message|RivalCo|Rupert/.test(req), req)
  assert.ok(/Describe the person, not the company/.test(req) && !/\{[a-z_]+\}/.test(req))
  assert.ok(buildProfilePrompt({ icpShort: 'Founders raising' }).includes('Founders raising'))
  const p = parseProfile('{"role":"Founder and CEO","context":"A B2B startup of under ten people","knows":"Knows the product, not fundraising","vocabulary":["raise","Rupert outreach","investors"]}', ['Rupert'])
  assert.deepEqual(p, { role: 'Founder and CEO', context: 'A B2B startup of under ten people', knows: 'Knows the product, not fundraising', vocabulary: ['raise', 'investors'] })
  assert.ok(hasProfile(p) && !hasProfile({ vocabulary: ['x'] }) && !hasProfile(null))
  assert.equal(cleanProfile({ role: 'A Rupert customer', context: 'Small' }, ['Rupert']).role, '')
  assert.throws(() => parseProfile('{"role":"","context":"","knows":"","vocabulary":["x"]}'), /empty/)
  assert.equal(profileText(p), 'Role: Founder and CEO\nContext: A B2B startup of under ten people\nWhat they know: Knows the product, not fundraising\nWords they use: raise, investors')
})

test('the persona is built from the Situation and the buyer profile, never the ICP, and needs three things that matter', () => {
  const profile = { role: 'Founder and CEO', context: 'Small B2B startup', knows: 'New to fundraising', vocabulary: ['raise'] }
  const req = buildPersonaPrompt({ situation: SITUATION, profile })
  assert.ok(req.includes('Role: Founder and CEO') && req.includes('Three weeks of cold outreach') && req.includes('/ Comparing'))
  assert.ok(req.indexOf('SITUATION:') < req.indexOf('WHO THIS KIND OF BUYER IS') && !/\{[a-z_]+\}/.test(req))
  assert.ok(/what_matters comes from the Situation and the Additional context only/.test(req) && /exactly 3 short items/.test(req))
  assert.ok(buildPersonaPrompt({ situation: SITUATION, profile: null }).includes('(no profile on file'))
  const p = parsePersona('{"knowledge_level":"Novice","what_matters":["speed","cost","not wasting time","a fourth"],"vocabulary":["raise money","investors","Rupert","pitch","warm intro","seed","extra"]}', ['Rupert'])
  assert.equal(p.knowledge_level, 'novice')
  assert.deepEqual(p.what_matters, ['speed', 'cost', 'not wasting time'])
  assert.deepEqual(p.vocabulary, ['raise money', 'investors', 'pitch', 'warm intro', 'seed'])
  assert.ok(isPersona(p) && !isPersona({ who: 'an older persona' }))
  assert.deepEqual(anglesOf(p), ['speed', 'cost', 'not wasting time'])
  assert.equal(parsePersona('{"knowledge_level":"guru","what_matters":["x","y","z"],"vocabulary":[]}').knowledge_level, 'informed')
  // Three angles are needed: a persona with fewer cannot carry the three pairs of prompts.
  assert.throws(() => parsePersona('{"knowledge_level":"novice","what_matters":["x","y"],"vocabulary":["a"]}'), /fewer than 3/)
  assert.throws(() => parsePersona('{"knowledge_level":"novice","what_matters":["x","y","Rupert fit"],"vocabulary":["a"]}', ['Rupert']), /fewer than 3/)
})

test('the prompt request asks for one pair per angle, different questions, no menu of solutions, and can ask for one prompt again', () => {
  const persona = { knowledge_level: 'novice', what_matters: ['speed', 'cost', 'choosing well'], vocabulary: ['raise money', 'investors'] }
  const req = buildPromptsPrompt({ situation: SITUATION, persona })
  assert.ok(!/\{[a-z0-9_]+\}/.test(req), 'no unfilled field')
  assert.ok(req.includes('1. speed') && req.includes('2. cost') && req.includes('3. choosing well'))
  assert.ok(req.includes('BARE: 1 sentence') && req.includes('CONTEXT: 2–4 sentences'))
  assert.ok(/different versions, not rewrites/.test(req) && /DIFFERENT QUESTION/.test(req))
  assert.ok(/Do not list kinds of provider or ways to solve the problem/.test(req) && /Do not add a requirement, a condition or an exclusion/.test(req))
  assert.ok(req.includes(DIRECTIONS.recommend.rule) && /Never name any company, product or brand/.test(req) && /% or \+/.test(req))
  assert.ok(req.includes('ADDITIONAL CONTEXT: (none)') && req.includes('knowledge level novice; vocabulary: raise money, investors'))
  const adv = buildPromptsPrompt({ situation: { ...SITUATION, direction: 'advise' }, persona })
  assert.ok(adv.includes(DIRECTIONS.advise.rule) && !adv.includes(DIRECTIONS.recommend.rule))
  assert.ok(buildPromptsPrompt({ situation: { ...SITUATION, direction: 'nonsense' }, persona }).includes(DIRECTIONS.recommend.rule))
  const custom = mergeSettings({ ranges: { context: '3–5' }, prompt_prompts: '' })
  const req2 = buildPromptsPrompt({ situation: SITUATION, persona, settings: custom })
  assert.ok(req2.includes('CONTEXT: 3–5 sentences') && req2.includes('BARE: 1 sentence'))
  assert.equal(custom.runs_per_prompt, 10)
  const one = buildPromptsPrompt({ situation: SITUATION, persona, only: { form: 'context', angleNo: 2, other: 'What does it cost to get help raising?' } })
  assert.ok(one.includes('only ONE prompt: angle 2, type CONTEXT') && one.includes('- What does it cost to get help raising?'))
})

test('the prompts reply is read as pairs: one prompt per angle and type, ordered Bare then With context, and a missing one is named', () => {
  const reply = '```json\n[{"angle":2,"type":"context","text":"c2"},{"angle":1,"type":"BARE","text":"one\\nline"},{"angle":1,"type":"bare","text":"a second bare for angle 1"},{"angle":2,"type":"bare","text":"b2"},{"angle":4,"type":"bare","text":"no such angle"},{"angle":1,"type":"long","text":"an earlier type"},{"angle":3,"type":"context","text":""}]\n```'
  const out = parsePrompts(reply, { angles: ['speed', 'cost', 'choosing well'] })
  assert.deepEqual(out.map((p) => [p.form, p.angle_no, p.angle, p.prompt, p.sort]), [['bare', 1, 'speed', 'one line', 0], ['bare', 2, 'cost', 'b2', 1], ['context', 2, 'cost', 'c2', 1]])
  assert.deepEqual(missingPairs(out), ['angle 1, With context', 'angle 3, Bare ask', 'angle 3, With context'])
  const full = [1, 2, 3].flatMap((n) => ['bare', 'context'].map((form) => ({ form, angle_no: n })))
  assert.deepEqual(missingPairs(full), [])
  assert.equal(parsePrompts('{"prompts":[{"angle":1,"type":"bare","text":"hi"}]}').length, 1)
  assert.throws(() => parsePrompts('[]'), /empty/)
  assert.throws(() => parsePrompts('no json here'), /incomplete/)
  const three = [{ id: '2', form: 'bare', sort: 1 }, { id: '1', form: 'bare', sort: 0 }, { id: '3', form: 'context', sort: 0 }]
  assert.equal(promptLabel(three[0], three), 'Bare ask 2')
  assert.equal(promptLabel(three[2], three), 'With context')
  // Prompts of Scenarios written before the pairs keep their types and their place after the new ones.
  assert.deepEqual(sortPrompts([{ form: 'short', sort: 0 }, { form: 'context', sort: 0 }, { form: 'bare', sort: 0 }]).map((p) => p.form), ['bare', 'context', 'short'])
})

test('the check before freezing sees only the prompts, and keeps flags for known prompts and known issues', () => {
  const prompts = [{ id: 'a', form: 'bare', angle_no: 1, sort: 0, prompt: 'Who can help me raise?' }, { id: 'b', form: 'context', angle_no: 1, sort: 0, prompt: 'I am a founder. Who can help me raise?' }, { id: 'c', form: 'bare', angle_no: 2, sort: 1, prompt: 'Is an outreach service better than an advisor?' }]
  const req = buildReviewPrompt({ prompts })
  assert.ok(req.includes('p1 · angle 1 · Bare ask\nWho can help me raise?') && req.includes('p2 · angle 2 · Bare ask') && req.includes('p3 · angle 1 · With context'))
  assert.ok(!/\{[a-z_]+\}/.test(req) && !/SITUATION|PERSONA/.test(req))
  const flags = parseReview('{"flags":[{"id":"p2","issue":"Lists","why":"names two kinds"},{"id":"p2","issue":"lists","why":"again"},{"id":"p9","issue":"steers","why":"no such prompt"},{"id":"p1","issue":"boring","why":"not an issue"}]}', prompts)
  assert.deepEqual(flags, [{ promptId: 'c', issue: 'lists', why: 'names two kinds' }])
  assert.deepEqual(parseReview('{"flags":[]}', prompts), [])
  assert.ok(REVIEW_ISSUES.steers && REVIEW_ISSUES.lists && REVIEW_ISSUES.repeats)
})

test('a Situation too thin to write a prompt with context from is flagged, not blocked', () => {
  assert.deepEqual(thinFields({ who: 'Founder & CEO', trigger_event: "Believes it's time to raise capital" }), ['Who'])
  assert.deepEqual(thinFields({ who: 'CEO', trigger_event: 'Wants to raise' }), ['Who', 'Trigger'])
  assert.deepEqual(thinFields({ who: 'Founder and CEO of a three-person B2B SaaS', trigger_event: 'Three weeks of cold outreach, no replies' }), [])
  assert.deepEqual(thinFields({ who: '', trigger_event: '' }), [])
})

test('promptIssues blocks an over-long prompt and one that names any tracked brand, and warns on % and + and on length', () => {
  assert.equal(promptIssues('x'.repeat(PROMPT_MAX)).block.length, 0)
  assert.match(promptIssues('x'.repeat(PROMPT_MAX + 1)).block[0], /2,001 characters/)
  assert.match(promptIssues('Is Rupert any good for outreach?', ['Rupert', 'RivalCo']).block[0], /names Rupert/)
  assert.match(promptIssues('Is RivalCo any good?', ['Rupert', 'RivalCo']).block[0], /names RivalCo/)
  assert.equal(promptIssues('my friend rupert said so', ['Rupert']).block.length, 0) // a single word matches as a proper noun only
  assert.equal(promptIssues('growing 15% a month').warn.length, 1)
  assert.match(promptIssues('x'.repeat(901)).warn[0], /Over 900 characters/)
  assert.equal(promptIssues('').block.length, 1)
})

test('planRuns orders run 1 of every prompt before run 2, in steps of four at most, and skips captures that already returned', () => {
  assert.deepEqual(planRuns(prompts, 2), [
    [{ promptId: 'p-m', runNo: 1 }, { promptId: 'p-s', runNo: 1 }],
    [{ promptId: 'p-m', runNo: 2 }, { promptId: 'p-s', runNo: 2 }],
  ])
  // r4 failed, so it is planned again; the three ok runs are not.
  assert.deepEqual(planRuns(prompts, 2, runs), [[{ promptId: 'p-s', runNo: 2 }]])
  assert.deepEqual(planRuns(prompts, 1, runs), [])
  const nine = Array.from({ length: 9 }, (_, i) => ({ id: `p${i}` }))
  const steps = planRuns(nine, 7)
  assert.equal(steps.reduce((a, s) => a + s.length, 0), 63)
  assert.ok(steps.every((s) => s.length <= 4 && new Set(s.map((c) => c.runNo)).size === 1))
  assert.deepEqual(steps.slice(0, 3).map((s) => s.length), [4, 4, 1])
})

test('the person line reads a structured Situation, or the persona of a situation from before v2', () => {
  assert.match(personLine(SITUATION), /^Founder and CEO .*What happened: Three weeks.*They want: Raise a seed round\.$/)
  assert.equal(personLine({ description: 'd', persona: { who: 'A founder.', where_they_stand: '7 customers.', location: 'Austin, Texas' } }), 'A founder. 7 customers. Located in Austin, Texas.')
  assert.equal(STAGE_TIER.exploring, 'Learn')
  assert.equal(STAGE_TIER.comparing, 'Problem')
  assert.equal(STAGE_TIER.ready_to_buy, 'Buy')
})

test('answerHeadings reads the sub-questions and leaves out figure tiles', () => {
  assert.deepEqual(answerHeadings(runs[0].answer), ['Can you raise with 7 customers?', 'Option B: An SBA microloan'])
})

test('collectQueries merges wordings that differ only in year, case and filler, and counts runs and forms', () => {
  const q = collectQueries(runs, prompts)
  assert.equal(q.length, 3)
  assert.equal(q[0].runs, 3)
  assert.deepEqual(q[0].forms.sort(), ['medium', 'short'])
  assert.deepEqual(q.map((x) => x.id), ['q1', 'q2', 'q3'])
  assert.ok(q.slice(1).every((x) => x.runs === 1))
})

test('the topics request lists every search with its id; the reply keeps each search in one topic and drops none', () => {
  const queries = collectQueries(runs, prompts)
  const req = buildTopicsPrompt({ situation: { persona: { who: 'w', where_they_stand: 's', location: 'Austin, Texas' } }, prompts, queries, runs, pillars: [{ code: 'A', name: 'Raising' }], groups: [{ code: 'A01', name: 'SAFE basics' }], ownNames: ['Rupert'], companyName: 'Rupert' })
  for (const q of queries) assert.ok(req.includes(`${q.id} · ${q.runs} · ${q.q}`))
  assert.ok(req.includes('c1 · carta.com · x · https://carta.com/x') && req.includes('A01 · SAFE basics') && req.includes('Never write Rupert'))
  assert.ok(req.includes('"pages": [{"id": "c1", "type": "vendor"}]'))
  const florida = queries.find((q) => /Florida/.test(q.q)).id
  const reply = JSON.stringify({ topics: [
    { title: 'Pre-seed benchmarks for SaaS', queries: ['q1', 'q1', 'q99'], local: false, recommendation: false, owner_note: 'Carta owns the data.', answer_points: ['Median cap', ''], match_group: '', pillar: 'A' },
    { title: 'Florida angels', queries: [florida, 'q1'], local: true, recommendation: true, owner_note: '', answer_points: [], match_group: '', pillar: '' },
  ] })
  const topics = parseTopics(reply, queries)
  assert.deepEqual(topics[0].queryIds, ['q1'])
  assert.deepEqual(topics[0].answer_points, ['Median cap'])
  assert.deepEqual(topics[1].queryIds, [florida]) // q1 already belongs to the first topic
  assert.equal(topics[2].title, 'Other searches') // the search the model left out is kept
  assert.equal(topics.flatMap((t) => t.queryIds).length, queries.length)
  assert.throws(() => parseTopics('{"topics": []}', queries), /No topics/)
})

test('cited pages get ids, most cited first, and a type from the reply; an unknown type is "other"', () => {
  const cited = collectCited(runs)
  assert.deepEqual(cited.map((c) => [c.id, c.url, c.runs]), [['c1', 'https://carta.com/x', 2], ['c2', 'https://carta.com/data/state-of-pre-seed-2025/', 1], ['c3', 'https://www.ycombinator.com/safe', 1]])
  const types = parsePageTypes('{"topics": [], "pages": [{"id": "c1", "type": "Data"}, {"id": "c3", "type": "blog"}]}', cited)
  assert.deepEqual(types, { 'https://carta.com/x': 'data', 'https://carta.com/data/state-of-pre-seed-2025/': 'other', 'https://www.ycombinator.com/safe': 'other' })
})

test('namedIn counts tracked brands and the brands ChatGPT tagged, once per run, most named first', () => {
  const brands = [{ id: OWN, name: 'Rupert', is_own: true }, { id: 'b-o', name: 'OpenVC', is_own: false }]
  const rs = [
    { status: 'ok', brands: { 'b-o': { named: true } }, brand_entities: [{ name: 'openvc', title: 'Investor database' }, { markdown: 'Signal NFX', title: 'Investor network' }, { name: 'Signal NFX' }] },
    { status: 'ok', brands: { 'b-o': { named: true }, [OWN]: { named: true } }, brand_entities: [] },
    { status: 'failed', brands: { 'b-o': { named: true } }, brand_entities: [{ name: 'Ghost' }] },
  ]
  assert.deepEqual(namedIn(rs, brands), [
    { name: 'OpenVC', runs: 2, tracked: true, own: false },
    { name: 'Rupert', runs: 1, tracked: true, own: true },
    { name: 'Signal NFX', runs: 1, tracked: false, own: false },
  ])
  assert.deepEqual(namedIn([], brands), [])
})

test('topicStats counts runs, forms and who is cited, and labels where the company stands', () => {
  const queries = collectQueries(runs, prompts)
  const stats = topicStats({ queryIds: ['q1'] }, queries, runs, prompts, OWN)
  assert.equal(stats.runs_seen, 3)
  assert.equal(stats.forms_seen, 2)
  assert.deepEqual(stats.winners.map((w) => [w.domain, w.cited]), [['carta.com', 3], ['ycombinator.com', 1]])
  assert.equal(stats.standing, 'Absent')
  const named = runs.map((r) => (r.id === 'r1' ? { ...r, brands: { [OWN]: { named: true, cited: false, retrieved: false } } } : r))
  assert.equal(topicStats({ queryIds: ['q1'] }, queries, named, prompts, OWN).standing, 'Named')
  // page types and who is named ride along when given
  const typed = topicStats({ queryIds: ['q1'] }, queries, named, prompts, OWN, { brands: [{ id: OWN, name: 'Rupert', is_own: true }], pageTypes: { 'https://carta.com/x': 'data', 'https://www.ycombinator.com/safe': 'vendor' } })
  assert.equal(typed.winners[0].type, 'data')
  assert.deepEqual(typed.winners[0].pages.map((p) => [p.url, p.type, p.cited]), [['https://carta.com/x', 'data', 2], ['https://carta.com/data/state-of-pre-seed-2025/', 'other', 1]])
  assert.deepEqual(typed.named, [{ name: 'Rupert', runs: 1, tracked: true, own: true }])
})

test('listsToGetOn gathers list and directory pages across topics, skipping removed topics', () => {
  const topics = [
    { title: 'T1', status: 'proposed', winners: [{ domain: 'a.com', pages: [{ url: 'https://a.com/best', title: 'Best tools', type: 'list', cited: 3 }, { url: 'https://a.com/guide', title: 'Guide', type: 'guide', cited: 5 }] }] },
    { title: 'T2', status: 'approved', winners: [{ domain: 'a.com', pages: [{ url: 'https://a.com/best', title: 'Best tools', type: 'list', cited: 2 }] }, { domain: 'dir.io', pages: [{ url: 'https://dir.io/', title: '', type: 'directory', cited: 1 }] }] },
    { title: 'T3', status: 'removed', winners: [{ domain: 'x.com', pages: [{ url: 'https://x.com/top', title: 'Top', type: 'list', cited: 9 }] }] },
  ]
  assert.deepEqual(listsToGetOn(topics), [
    { url: 'https://a.com/best', domain: 'a.com', title: 'Best tools', type: 'list', cited: 3, topics: ['T1', 'T2'] },
    { url: 'https://dir.io/', domain: 'dir.io', title: 'dir.io', type: 'directory', cited: 1, topics: ['T2'] },
  ])
})

test('decideAction follows the rules in order and gives the rule as the reason', () => {
  const base = { standing: 'Absent', local: false, recommendation: false, matchGroup: null }
  assert.equal(decideAction({ ...base, local: true, standing: 'Named' }).action, 'skip')
  assert.equal(decideAction({ ...base, standing: 'Named' }).action, 'won')
  assert.equal(decideAction({ ...base, standing: 'Cited, not named' }).action, 'page_fix')
  assert.equal(decideAction({ ...base, standing: 'Retrieved, not cited' }).action, 'improve_page')
  assert.equal(decideAction({ ...base, recommendation: true, matchGroup: { code: 'A01' } }).action, 'commercial_page')
  const existing = decideAction({ ...base, matchGroup: { code: 'A01' } })
  assert.equal(existing.action, 'existing_group')
  assert.ok(existing.reason.includes('A01'))
  assert.equal(decideAction(base).action, 'new_article')
  assert.ok(decideAction({ ...base, hasOwnBrand: false }).reason.includes('No own brand is tracked'))
})

test('a topic seen in one run is weak only when there were at least three runs', () => {
  assert.equal(isWeak({ runs_seen: 1 }, 3), true)
  assert.equal(isWeak({ runs_seen: 2 }, 10), false)
  assert.equal(isWeak({ runs_seen: 1 }, 2), false)
})

test('briefFromTopic fills title, keyword, angle and outline, and leaves hot takes out', () => {
  const b = briefFromTopic({
    title: 'Pre-seed benchmarks for SaaS',
    queries: [{ q: 'pre-seed SAFE valuation cap median', runs: 3 }, { q: 'carta state of pre-seed', runs: 1 }],
    answer_points: ['What cap is typical at $5k MRR.', 'How much dilution to expect'],
    owner_note: 'Carta owns the data; nobody answers it for solo founders.',
    winners: [{ domain: 'carta.com', cited: 3 }],
  })
  assert.equal(b.title, 'Pre-seed benchmarks for SaaS')
  assert.equal(b.primary_keyword, 'pre-seed SAFE valuation cap median')
  assert.ok(b.angle.includes('Carta owns the data') && b.angle.includes('Cited today: carta.com.'))
  assert.equal(b.outline[0].heading, 'The short story')
  assert.ok(b.outline[0].points.includes('pre-seed SAFE valuation cap median'))
  assert.deepEqual(b.outline.slice(1).map((s) => s.heading), ['What cap is typical at $5k MRR', 'How much dilution to expect'])
  assert.ok(!('key_points' in b))
  assert.equal(b.article_type, null)
})

test('a comparison article is pushable, never chosen by rule, and its brief compares the named options without the own brand', () => {
  assert.ok(PUSHABLE.has('comparison_article'))
  for (const s of ['Named', 'Cited, not named', 'Retrieved, not cited', 'Absent']) {
    for (const recommendation of [true, false]) assert.notEqual(decideAction({ standing: s, local: false, recommendation, matchGroup: null }).action, 'comparison_article')
  }
  const b = briefFromTopic({
    title: 'Who can run investor outreach for a seed round',
    action: 'comparison_article',
    queries: [{ q: 'investor outreach service for startups', runs: 4 }],
    answer_points: ['What each option costs'],
    named: [{ name: 'OpenVC', runs: 4, tracked: true, own: false }, { name: 'Rupert', runs: 1, tracked: true, own: true }],
    winners: [{ domain: 'openvc.app', cited: 4 }],
  })
  assert.equal(b.article_type, 'comparison')
  assert.deepEqual(b.outline.map((s) => s.heading), ['The short story', 'The options compared', 'What each option costs'])
  assert.ok(b.outline[1].points.some((p) => p.includes('OpenVC')) && !JSON.stringify(b.outline).includes('Rupert'))
  assert.ok(b.angle.includes('Named today: OpenVC.'))
})

test('brand names are scrubbed from what goes to the AI, and a prompt that names one is dropped', () => {
  const names = ['Rupert', 'Hey Rupert', 'RivalCo']
  assert.equal(scrubNames('Strategic ICP for Hey Rupert. Rupert sells to founders; rupert is a name. RivalCo too.', names), 'Strategic ICP for the company. the company sells to founders; rupert is a name. the company too.')
  const persona = { knowledge_level: 'novice', what_matters: ['speed', 'cost', 'fit'], vocabulary: ['investors'] }
  const situation = { who: 'Founder who heard of Rupert', trigger_event: 'RivalCo raised prices', goal: 'Raise a seed round', stage: 'comparing', direction: 'recommend', comments: 'Rupert user' }
  const a = buildPromptsPrompt({ situation, persona, names })
  const b = buildPersonaPrompt({ situation, profile: { role: 'A Rupert customer', context: 'Founders' }, names })
  const c = buildProfilePrompt({ icpMd: '# ICP: Rupert\nRupert sells to founders.\n## Ideal Customer\nFounders who left RivalCo', names })
  for (const req of [a, b, c]) assert.ok(!/Rupert|RivalCo/.test(req), req)
  const out = parsePrompts('[{"angle":1,"type":"bare","text":"Is Rupert good?"},{"angle":2,"type":"bare","text":"Who helps founders raise?"}]', { names })
  assert.deepEqual(out.map((p) => p.prompt), ['Who helps founders raise?'])
  assert.equal(parsePrompts('Note {x}: [{"angle":1,"type":"bare","text":"hi"}]').length, 1)
})

test('a Scenario name is always "number | Title Case Name | Stage | Direction", and follows the Stage and Direction', () => {
  assert.equal(titleCase('founder ready to raise funding round'), 'Founder Ready to Raise Funding Round')
  assert.equal(titleCase('the CEO of a B2B SaaS, in a hurry'), 'The CEO of a B2B SaaS, in a Hurry')
  assert.equal(titleCase('what to look for'), 'What to Look For')
  const name = scenarioName({ number: 1, name: 'founder ready to raise funding round.', stage: 'exploring', direction: 'recommend' })
  assert.equal(name, '1 | Founder Ready to Raise Funding Round | Stage: Exploring | Direction: Recommend')
  // Formatting a name that is already in the form does not double it.
  assert.equal(scenarioName({ number: 4, name, stage: 'ready_to_buy', direction: 'advise' }), '4 | Founder Ready to Raise Funding Round | Stage: Ready to Buy | Direction: Advise')
  assert.equal(scenarioName({ number: 2, name: 'Solo CEO | no income', stage: 'comparing', direction: 'nonsense' }), '2 | Solo CEO No Income | Stage: Comparing | Direction: Recommend')
  assert.equal(renameForFields(name, 'comparing', 'explain'), '1 | Founder Ready to Raise Funding Round | Stage: Comparing | Direction: Explain')
  assert.equal(renameForFields('My own name', 'comparing', 'explain'), 'My own name')
  assert.equal(scenarioNumber('F012'), 12)
  // The leading number is the Scenario's serial number, whatever was typed.
  assert.equal(renumberName(name, 7), '7 | Founder Ready to Raise Funding Round | Stage: Exploring | Direction: Recommend')
  assert.equal(renumberName('Founder Ready | Stage: Exploring | Direction: Recommend', 3), '3 | Founder Ready | Stage: Exploring | Direction: Recommend')
  assert.equal(renumberName('My own name', 3), 'My own name')
})

test('a persona item that names a brand is dropped before the list is cut to three', () => {
  const p = parsePersona('{"knowledge_level":"novice","what_matters":["speed","a Rupert-like service","cost","fit"],"vocabulary":["a"]}', ['Rupert'])
  assert.deepEqual(p.what_matters, ['speed', 'cost', 'fit'])
})
