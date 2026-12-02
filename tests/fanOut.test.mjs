import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SETTINGS,
  INTENTS,
  INTENT_STAGE,
  PERSONAS,
  PERSONA_KEYS,
  PERSONA_BY_KEY,
  PROMPT_KEYS,
  PROMPT_MAX,
  REVIEW_ISSUES,
  STEPS,
  STEP_LABELS,
  STAGE_TIER,
  THIN_WARNING,
  buildCheckPrompt,
  buildPersonaPrompt,
  buildPromptsPrompt,
  buildReviewPrompt,
  isNewFormat,
  legacySituationText,
  mergeSettings,
  missingPrompts,
  parseCheck,
  parseJsonReply,
  parsePersona,
  parsePrompts,
  parseReview,
  personLine,
  personasComplete,
  personasOf,
  placeholders,
  planRuns,
  promptIssues,
  promptLabel,
  promptSort,
  scenarioName,
  cleanName,
  scenarioNumber,
  scrubNames,
  situationInputs,
  sortPrompts,
  staleAfter,
  thinSituation,
  titleCase,
} from '../lib/fan-out/core.js'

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

const NAMES = ['Rupert', 'Hey Rupert', 'RivalCo']
const SITUATION = {
  description: 'The founder and CEO of a three-person B2B software company has spent three weeks emailing investors and got no replies. Rupert came up once. She wants to raise a seed round in the next three months.',
  intent: 'comparison',
  comments: 'She has heard RivalCo is expensive.',
}
const unfilled = (text) => /\{[a-z][a-z0-9_]*\}/.test(text)
const PERSONA_TEXTS = Object.fromEntries(PERSONA_KEYS.map((k) => [k, `A founder facing this, written as the ${k} type.`]))
const allPersonas = PERSONA_KEYS.map((key) => ({ key, text: PERSONA_TEXTS[key] }))
const reply18 = (skip = []) => JSON.stringify(PERSONA_KEYS.flatMap((persona) => ['polished', 'everyday', 'rough'].filter((style) => !skip.includes(`${persona}|${style}`)).map((style) => ({ persona, style, text: `${persona} ${style}: who can help me raise a seed round?` }))))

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

test('the flow keeps its stored step keys; step 2 is the personas', () => {
  assert.equal(STEP_LABELS.persona, 'Personas')
  assert.deepEqual(Object.keys(INTENTS), ['discovery', 'comparison', 'decision'])
  assert.deepEqual(INTENT_STAGE, { discovery: 'exploring', comparison: 'comparing', decision: 'ready_to_buy' })
  assert.equal(STAGE_TIER.comparing, 'Problem')
  assert.deepEqual(PERSONAS.map((p) => [p.key, p.set, p.label]), [
    ['new', 'experience', 'New to this'], ['knows', 'experience', 'Knows the options'], ['veteran', 'experience', 'Has done it before'],
    ['speed', 'priority', 'Speed'], ['cost', 'priority', 'Cost'], ['quality', 'priority', 'Quality'],
  ])
})

test('a Situation shorter than 12 words gets a warning, never a block; empty text is missing, not thin', () => {
  assert.equal(thinSituation('A founder who wants to raise money.'), true)
  assert.equal(thinSituation('one two three four five six seven eight nine ten eleven twelve'), false)
  assert.equal(thinSituation('one two three four five six seven eight nine ten eleven - !'), true) // symbols are not words
  assert.equal(thinSituation(''), false)
  assert.equal(thinSituation(SITUATION.description), false)
  assert.equal(THIN_WARNING, 'This is short. The personas and prompts are written from this text alone: add who the person is and what just happened.')
})

test('a Scenario is new-format once it has an Intent; an earlier one is pre-filled from its fields', () => {
  assert.ok(isNewFormat(SITUATION) && !isNewFormat({ stage: 'comparing' }) && !isNewFormat({ intent: 'later' }) && !isNewFormat(null))
  const old = { who: 'Founder and CEO of a three-person B2B SaaS', trigger_event: 'Three weeks of cold outreach got no reply.', goal: 'Raise a seed round', stage: 'ready_to_buy', comments: 'tired', description: 'ignored' }
  assert.equal(legacySituationText(old), 'Founder and CEO of a three-person B2B SaaS. Three weeks of cold outreach got no reply. Raise a seed round.')
  assert.deepEqual(situationInputs(old), { description: legacySituationText(old), intent: 'decision', comments: 'tired' })
  assert.deepEqual(situationInputs({ description: 'A founder, free text', stage: null }), { description: 'A founder, free text', intent: '', comments: '' })
  assert.deepEqual(situationInputs({ ...SITUATION, who: 'kept but not used' }), SITUATION)
  assert.equal(personLine(SITUATION), SITUATION.description)
  assert.match(personLine(old), /^Founder and CEO .*What happened: Three weeks.*They want: Raise a seed round\.$/)
  assert.equal(personLine({ description: 'd', persona: { who: 'A founder.', where_they_stand: '7 customers.', location: 'Austin, Texas' } }), 'A founder. 7 customers. Located in Austin, Texas.')
})

test('a Scenario name is the person and the moment only: no number, no Intent; earlier names are cleaned', () => {
  assert.equal(titleCase('founder ready to raise funding round'), 'Founder Ready to Raise Funding Round')
  assert.equal(titleCase('the CEO of a B2B SaaS, in a hurry'), 'The CEO of a B2B SaaS, in a Hurry')
  assert.equal(scenarioName({ name: 'founder ready to raise funding round.' }), 'Founder Ready to Raise Funding Round')
  assert.equal(scenarioName({ name: 'Solo CEO | no income' }), 'Solo CEO, No Income')
  assert.equal(scenarioName({ name: '' }), 'Untitled')
  assert.equal(cleanName('3 | Founder Choosing a Fundraising Support Service _ Prefers Fixed Fee | Intent: Decision'), 'Founder Choosing a Fundraising Support Service, Prefers Fixed Fee')
  assert.equal(cleanName('2 | Founder | Stage: Comparing | Direction: Recommend'), 'Founder')
  assert.equal(cleanName('Founder Ready | Intent: Decision'), 'Founder Ready')
  assert.equal(cleanName('My own name'), 'My own name')
  assert.equal(scenarioNumber('F012'), 12)
})

test('the name and closeness check reads the bank, carries no brand, and keeps at most three close ones from the bank only', () => {
  const bank = [
    { id: 'a', code: 'F001', title: 'Stuck after cold outreach', description: 'A founder emailing investors with no reply, wants a seed round. Rupert user.', intent: 'comparison' },
    { id: 'b', code: 'F002', title: 'Old one', description: 'x', who: 'A founder', trigger_event: 'No replies', goal: 'Raise', stage: 'exploring' },
    { id: 'c', code: 'F003', title: 'Third', description: '', who: '', trigger_event: '', goal: '', stage: null },
    { id: 'd', code: 'F004', title: 'Fourth', description: 'Another', intent: 'decision' },
    { id: 'e', code: 'F005', title: 'Fifth', description: 'And another', intent: 'discovery' },
  ]
  const req = buildCheckPrompt({ situation: SITUATION, bank, names: NAMES })
  assert.ok(!unfilled(req), 'no unfilled field')
  assert.ok(!/Rupert|RivalCo/.test(req), req)
  assert.ok(req.includes('F001 · Stuck after cold outreach · Comparison · A founder emailing investors') && req.includes('F002 · Old one · earlier format · A founder. No replies. Raise.') && req.includes('F003 · Third · earlier format · (empty)'))
  assert.ok(req.includes('INTENT: Comparison') && req.includes('ADDITIONAL COMMENTS: She has heard the company is expensive.'))
  assert.ok(!/variant|"match"/i.test(DEFAULT_SETTINGS.prompt_check), 'no classes any more')
  assert.ok(buildCheckPrompt({ situation: SITUATION, bank: [] }).includes('(the bank is empty)'))
  const out = parseCheck('{"name":"Founder stuck after cold outreach","close":[{"code":"f004","why":"same moment"},{"code":"F999","why":"not in the bank"},{"code":"F001","why":"same person"},{"code":"F004","why":"again"},{"code":"F002","why":"older"},{"code":"F005","why":"a fourth"}]}', bank)
  assert.equal(out.name, 'Founder stuck after cold outreach')
  assert.deepEqual(out.matches.map((m) => [m.code, m.why]), [['F004', 'same moment'], ['F001', 'same person'], ['F002', 'older']])
  assert.deepEqual(Object.keys(out.matches[0]).sort(), ['code', 'id', 'title', 'why'])
  assert.deepEqual(parseCheck('{"name":"x","close":[]}', bank).matches, [])
  assert.equal(parseCheck('{"name":"x","close":[],"conflict":"The text says \\"where to start\\".\\n Cut it."}', bank).conflict, 'The text says "where to start". Cut it.')
  assert.equal(parseCheck('{"name":"x","close":[]}', bank).conflict, '')
  assert.ok(buildCheckPrompt({ situation: { ...SITUATION, intent: 'decision' }, bank: [] }).includes(`INTENT: Decision. Every prompt written for this Situation will ${INTENTS.decision.must}`))
})

test('a persona is written on its own: the Situation, the comments and its one type, with no Intent and no brand', () => {
  const req = buildPersonaPrompt({ situation: SITUATION, key: 'speed', names: NAMES })
  assert.ok(!unfilled(req), 'no unfilled field')
  assert.ok(!/Rupert|RivalCo/.test(req), req)
  assert.ok(req.includes('three weeks emailing investors') && req.includes('She has heard the company is expensive.'))
  assert.ok(req.includes('2. THE TYPE OF PERSON: Speed (a type by priority') && req.includes(PERSONA_BY_KEY.speed.definition))
  assert.ok(buildPersonaPrompt({ situation: SITUATION, key: 'new' }).includes('New to this (a type by experience'))
  // Only its own type, and nothing about what the person will ask.
  for (const p of PERSONAS.filter((x) => x.key !== 'speed')) assert.ok(!req.includes(p.definition), p.key)
  assert.ok(!/INTENT|Comparison/.test(req) && !req.includes(INTENTS.comparison.rule) && /Describe the person, not their question/.test(req))
  assert.ok(/two or three sentences, in the third person/.test(req) && /No company, product or brand names/.test(req) && /Invent no facts/.test(req) && /the type wins/.test(req))
  assert.ok(buildPersonaPrompt({ situation: { ...SITUATION, comments: '' }, key: 'cost' }).includes('ADDITIONAL COMMENTS: (none)'))
})

test('the reply of a persona: its text under its key; an empty one or one that names a tracked brand is refused', () => {
  assert.deepEqual(parsePersona('{"text":"Watches the budget.\\n Two lines."}', { key: 'cost' }), { key: 'cost', text: 'Watches the budget. Two lines.' })
  assert.deepEqual(parsePersona('```json\n{"personas":[{"key":"cost","text":"x"}]}\n```', { key: 'cost' }), { key: 'cost', text: 'x' })
  assert.throws(() => parsePersona('{"text":""}', { key: 'cost' }), /left out Cost/)
  assert.throws(() => parsePersona('not json', { key: 'quality' }), /left out Quality/)
  assert.throws(() => parsePersona('{"text":"Compares prices with Rupert first."}', { key: 'cost', names: NAMES }), /Cost came back naming a company/)
  // As stored: known keys only, in the fixed order.
  assert.deepEqual(personasOf({ personas: [{ key: 'quality', text: 'q' }, { key: 'bogus', text: 'b' }, { key: 'new', text: 'n' }] }), [{ key: 'new', text: 'n' }, { key: 'quality', text: 'q' }])
  assert.ok(personasComplete({ personas: allPersonas }) && !personasComplete({ personas: allPersonas.slice(1) }) && !personasComplete({ personas: [...allPersonas.slice(1), { key: 'new', text: '' }] }) && !personasComplete(null))
})

test('the prompts of a persona are asked on their own: Situation, that persona, the Intent as a hard rule, the styles, in that order', () => {
  const cost = allPersonas.find((p) => p.key === 'cost')
  const req = buildPromptsPrompt({ situation: SITUATION, persona: cost, names: NAMES })
  assert.ok(!unfilled(req), 'no unfilled field')
  assert.ok(!/Rupert|RivalCo/.test(req), req)
  assert.ok(req.includes(`2. THE PERSONA (who is asking): Cost\n${PERSONA_TEXTS.cost}`))
  for (const p of PERSONAS.filter((x) => x.key !== 'cost')) assert.ok(!req.includes(PERSONA_TEXTS[p.key]), `only its own persona, not ${p.key}`)
  const order = ['1. THE SITUATION', '2. THE PERSONA', '3. THE INTENT: Comparison', '4. THE THREE WRITING STYLES'].map((h) => req.indexOf(h))
  assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), `order ${order}`)
  assert.ok(req.includes(`- The question MUST ${INTENTS.comparison.must}`) && req.includes(`- The question MUST NOT ${INTENTS.comparison.mustNot}`))
  assert.ok(req.includes('polished · Polished') && req.includes('everyday · Everyday') && req.includes('rough · Rough'))
  assert.ok(req.includes('is 2–3 sentences and about 40–70 words, whatever the style') && /never how long it is/.test(req))
  assert.ok(/does not list kinds of provider or ways to solve the problem/.test(req) && /adds no requirement, condition or exclusion/.test(req))
  assert.ok(/never names any company, product or brand/.test(req) && /% or \+/.test(req) && /same message written three ways/.test(req) && /the Intent wins/.test(req))
  assert.ok(/never a caricature/.test(req) && /uses only facts from the Situation/.test(req))
  const dec = buildPromptsPrompt({ situation: { ...SITUATION, intent: 'decision' }, persona: cost })
  assert.ok(dec.includes('3. THE INTENT: Decision') && dec.includes(INTENTS.decision.must) && /an approach, a path, a strategy/.test(dec) && !dec.includes(INTENTS.comparison.must))
  for (const k of Object.keys(INTENTS)) assert.ok(INTENTS[k].must && INTENTS[k].mustNot, k)
  const custom = mergeSettings({ prompt_sentences: '3–4', prompt_words: '60–90' })
  assert.ok(buildPromptsPrompt({ situation: SITUATION, persona: cost, settings: custom }).includes('is 3–4 sentences and about 60–90 words'))
  const one = buildPromptsPrompt({ situation: SITUATION, persona: cost, names: NAMES, only: { style: 'rough', others: ['What does it cost to get help raising? Rupert seems pricey.'] } })
  assert.ok(one.includes('only ONE prompt: style rough (Rough)') && one.includes('- What does it cost to get help raising? the company seems pricey.') && !/Rupert/.test(one))
  // The reply of one persona carries styles only; the persona is the one asked for.
  const three = parsePrompts('[{"style":"rough","text":"c"},{"style":"polished","text":"a"},{"persona":"new","style":"everyday","text":"b"}]', { persona: 'cost' })
  assert.deepEqual(three.map((p) => [p.persona, p.style, p.prompt, p.sort]), [['cost', 'polished', 'a', 12], ['cost', 'everyday', 'b', 13], ['cost', 'rough', 'c', 14]])
})

test('the prompts reply needs all 18; a missing one is named, one that names a brand is dropped, and they come back in order with their labels', () => {
  const out = parsePrompts(reply18(), { names: NAMES })
  assert.equal(out.length, 18)
  assert.deepEqual(missingPrompts(out), [])
  assert.deepEqual(out.slice(0, 4).map((p) => [p.persona, p.style, p.sort]), [['new', 'polished', 0], ['new', 'everyday', 1], ['new', 'rough', 2], ['knows', 'polished', 3]])
  assert.equal(out[17].sort, promptSort('quality', 'rough'))
  assert.equal(promptSort('quality', 'rough'), 17)
  const branded = JSON.parse(reply18(['cost|rough']))
  branded.push({ persona: 'cost', style: 'rough', text: 'is rupert or RivalCo cheaper' }, { persona: 'cost', style: 'shouty', text: 'x' }, { persona: 'boss', style: 'rough', text: 'x' })
  const partial = parsePrompts(JSON.stringify(branded), { names: NAMES })
  assert.deepEqual(missingPrompts(partial), ['Cost · Rough'])
  assert.deepEqual(missingPrompts(parsePrompts(reply18(['new|polished', 'quality|everyday']))), ['New to this · Polished', 'Quality · Everyday'])
  assert.equal(parsePrompts('{"prompts":[{"persona":"new","style":"rough","text":"one\\nline"}]}')[0].prompt, 'one line')
  assert.throws(() => parsePrompts('[]'), /empty/)
  assert.throws(() => parsePrompts('no json here'), /incomplete/)
  // Labels: persona and style; the user's own carries its persona; earlier prompts keep their old names.
  const rows = out.map((p, i) => ({ id: `p${i}`, ...p, origin: 'ai' }))
  const mine = { id: 'own', persona: 'cost', style: null, origin: 'user', prompt: 'mine' }
  assert.equal(promptLabel(rows[0], rows), 'New to this · Polished')
  assert.equal(promptLabel(rows[14], rows), 'Cost · Rough')
  assert.equal(promptLabel(mine, [...rows, mine]), 'Cost, your own')
  const two = [...rows, mine, { ...mine, id: 'own2', created_at: '2026-12-01' }]
  assert.deepEqual([promptLabel(two[18], two), promptLabel(two[19], two)], ['Cost, your own 1', 'Cost, your own 2'])
  // The user's own prompt sits after its persona's three, before the next persona.
  const sorted = sortPrompts([...rows].reverse().concat(mine))
  assert.deepEqual(sorted.slice(12, 16).map((p) => p.id), ['p12', 'p13', 'p14', 'own'])
  const earlier = [{ id: '2', form: 'bare', sort: 1, angle_no: 2 }, { id: '1', form: 'bare', sort: 0, angle_no: 1 }, { id: '3', form: 'context', sort: 0, angle_no: 1 }, { id: '4', form: 'short', sort: 0 }]
  assert.deepEqual([promptLabel(earlier[0], earlier), promptLabel(earlier[2], earlier), promptLabel(earlier[3], earlier)], ['Bare ask 2', 'With context 1', 'Short, your own'])
  assert.deepEqual(sortPrompts([{ form: 'short', sort: 0 }, { form: 'context', sort: 0 }, { form: 'bare', sort: 0 }, { form: 'medium', persona: 'new', style: 'rough' }]).map((p) => p.form), ['medium', 'bare', 'context', 'short'])
})

test('the check before freezing sees the prompts and the Intent, grouped by persona and style, and flags steers, lists, differs and intent', () => {
  const rows = parsePrompts(reply18()).map((p, i) => ({ id: `p${i}`, ...p, origin: 'ai' }))
  const mine = { id: 'own', persona: 'new', style: null, origin: 'user', prompt: 'Is an outreach service better than an advisor?' }
  const req = buildReviewPrompt({ prompts: [...rows, mine], situation: { intent: 'decision' } })
  assert.ok(!unfilled(req), 'no unfilled field')
  assert.ok(req.includes('p1 · New to this · Polished\nnew polished: who can help me raise a seed round?') && req.includes('p4 · New to this, your own\nIs an outreach service') && req.includes('p5 · Knows the options · Polished'))
  assert.ok(!/SITUATION|PERSONA/.test(req) && req.includes(`THE INTENT of every prompt: Decision. Its final question must ${INTENTS.decision.must} It must not ${INTENTS.decision.mustNot}`) && /- intent: its final question is not what the Intent requires/.test(req) && /differs: it asks a different question than the other prompts of its kind of person/.test(req) && !/repeats/.test(req))
  const flags = parseReview('{"flags":[{"id":"p4","issue":"Lists","why":"names two kinds"},{"id":"p4","issue":"lists","why":"again"},{"id":"p2","issue":"differs","why":"asks about cost"},{"id":"p99","issue":"steers","why":"no such prompt"},{"id":"p1","issue":"repeats","why":"no longer an issue"},{"id":"p5","issue":"intent","why":"asks for an approach"}]}', [...rows, mine])
  assert.deepEqual(flags, [{ promptId: 'own', issue: 'lists', why: 'names two kinds' }, { promptId: 'p1', issue: 'differs', why: 'asks about cost' }, { promptId: 'p3', issue: 'intent', why: 'asks for an approach' }])
  assert.deepEqual(parseReview('{"flags":[]}', rows), [])
  const old = buildReviewPrompt({ prompts: rows, situation: { intent: null } })
  assert.ok(!/THE INTENT|- intent:|\(none\)/.test(old) && /- differs:/.test(old))
  assert.deepEqual(Object.keys(REVIEW_ISSUES), ['steers', 'lists', 'differs', 'intent'])
})

test('settings: 5 runs per prompt, one prompt length for every style, and a saved prompt of an earlier design falls back to the default', () => {
  assert.equal(DEFAULT_SETTINGS.runs_per_prompt, 5)
  const d = mergeSettings({})
  assert.deepEqual([d.runs_per_prompt, d.prompt_sentences, d.prompt_words], [5, '2–3', '40–70'])
  assert.ok(!('ranges' in DEFAULT_SETTINGS) && !('prompt_structure' in DEFAULT_SETTINGS) && !('prompt_profile' in DEFAULT_SETTINGS) && !('prompt_persona' in DEFAULT_SETTINGS))
  assert.deepEqual(PROMPT_KEYS, ['prompt_check', 'prompt_personas', 'prompt_prompts', 'prompt_review', 'prompt_labels', 'prompt_works', 'prompt_behind', 'prompt_absent', 'prompt_actions', 'prompt_brief', 'prompt_gap', 'prompt_takeaway'])
  const m = mergeSettings({ runs_per_prompt: 40, prompt_sentences: '  ', prompt_words: '50–80', real_move_points: '', signal: { strong: 0.2, occasional: 0.5 } })
  assert.deepEqual([m.runs_per_prompt, m.prompt_sentences, m.prompt_words, m.real_move_points, m.signal.strong], [10, '2–3', '50–80', 15, 0.5])
  // An edit that keeps every field is used; one written for the earlier prompts (with {angle_1}) or missing a field is not.
  const edited = `${DEFAULT_SETTINGS.prompt_prompts}\nOne more rule.`
  assert.equal(mergeSettings({ prompt_prompts: edited }).prompt_prompts, edited)
  assert.equal(mergeSettings({ prompt_prompts: `${DEFAULT_SETTINGS.prompt_prompts} {angle_1}` }).prompt_prompts, DEFAULT_SETTINGS.prompt_prompts)
  assert.equal(mergeSettings({ prompt_review: 'Check these.' }).prompt_review, DEFAULT_SETTINGS.prompt_review)
  assert.equal(mergeSettings({ prompt_check: '' }).prompt_check, DEFAULT_SETTINGS.prompt_check)
  // The fields each template carries (the admin card names the same ones).
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_check), ['{situation}', '{intent}', '{intent_must}', '{additional_comments}', '{bank}'])
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_personas), ['{situation}', '{additional_comments}', '{type_name}', '{type_definition}'])
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_prompts), ['{situation}', '{additional_comments}', '{persona_name}', '{persona}', '{intent}', '{intent_must}', '{intent_must_not}', '{styles}', '{sentences}', '{words}'])
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_review), ['{intent}', '{intent_must}', '{intent_must_not}', '{prompts}'])
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_behind), ['{runs}', '{company}', '{named}', '{prompt}', '{pair}', '{leaders}', '{leader_quotes}', '{own_quotes}', '{drops}', '{pages}'])
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_absent), ['{runs}', '{company}', '{named}', '{missed}', '{prompt}', '{pair}', '{outcome}', '{searches}', '{winners}', '{winner_quotes}', '{lists}', '{own_pages}', '{outcome_facts}', '{not_offered}', '{pages}'])
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_actions), ['{company}', '{scenario}', '{count}', '{candidates}', '{own_pages}', '{not_offered}', '{types}'])
  assert.equal(mergeSettings({ prompt_absent: DEFAULT_SETTINGS.prompt_absent.replace('{own_pages}', '') }).prompt_absent, DEFAULT_SETTINGS.prompt_absent)
  // A saved "named, behind" template missing a field falls back to the default.
  assert.equal(mergeSettings({ prompt_behind: DEFAULT_SETTINGS.prompt_behind.replace('{drops}', '') }).prompt_behind, DEFAULT_SETTINGS.prompt_behind)
  // The admin card lists, for every template, exactly the fields the default carries.
  const card = readFileSync(new URL('../src/pages/admin/FanOutSettingsCard.jsx', import.meta.url), 'utf8')
  const rows = Object.fromEntries([...card.matchAll(/\["(prompt_[a-z_]+)", "[^"]*", "([^"]*)"\]/g)].map((m) => [m[1], m[2].split(' ').filter(Boolean)]))
  assert.deepEqual(Object.keys(rows), PROMPT_KEYS)
  for (const k of PROMPT_KEYS) assert.deepEqual([...rows[k]].sort(), [...placeholders(DEFAULT_SETTINGS[k])].sort(), k)
})

test('brand names are scrubbed from what goes to the AI', () => {
  assert.equal(scrubNames('Strategic ICP for Hey Rupert. Rupert sells to founders; rupert is a name. RivalCo too.', NAMES), 'Strategic ICP for the company. the company sells to founders; rupert is a name. the company too.')
})
