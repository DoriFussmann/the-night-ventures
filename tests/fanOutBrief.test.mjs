import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, PROMPT_KEYS, placeholders } from '../lib/fan-out/core.js'
import { BRIEF_BATCH, BRIEF_BATCH_TOP, isTopBrief, actionSearches, briefLinks, briefRows, buildBriefPrompt, nextCode, parseBrief } from '../lib/fan-out/brief.js'
import { mergeFresh } from '../lib/fan-out/actions.js'
import { pipelineOf, planPublishDays, planPushToTop } from '../lib/aeo/schedule.js'

const action = {
  id: 'a1', type: 'new_article', status: 'open', title: 'Write a comparison of tools to find startup investors',
  what: 'Write a new article that compares the tools.', why: 'The search ran in 5 of 15 answers; a page of Rupert was retrieved in 0.',
  searches: ['best tools find startup investors compare OpenVC Crunchbase 2026'],
  spec: { points: ['A table of tools by price'], searches: ['best tools find startup investors compare OpenVC Crunchbase 2026', 'investor database comparison founders'], winning_pages: [{ url: 'https://x.example/best', runs: 4 }] },
  evidence: [{ situation_id: 's1', prompt_id: 'p1', code: 'F002' }],
}
const pillars = [
  { id: 'pa', code: 'A', name: 'Finding investors', topic_name: 'how to find investors', pillar_article_slug: 'how-to-find-investors' },
  { id: 'pb', code: 'B', name: 'Investor outreach', topic_name: 'investor outreach', pillar_article_slug: '' },
]
const reply = JSON.stringify({ pillar: 'a', title: 'Best Tools to Find Startup Investors Compared', primary_keyword: 'Tools to find startup investors', article_type: 'comparison', angle: 'Which tool fits which founder.', outline: [{ heading: 'The short answer', points: ['Two sentences'] }, { heading: 'The tools compared', points: ['A table: tool, price, what you still do', '', 'x'] }, { heading: 'How to choose', points: [] }, { heading: '', points: ['dropped'] }] })

test('the brief prompt: its fields, the searches word for word, pages as data, and a place in the admin settings', () => {
  assert.deepEqual(placeholders(DEFAULT_SETTINGS.prompt_brief), ['{company}', '{action}', '{searches}', '{questions}', '{cited_pages}', '{own_page}', '{pillars}', '{types}'])
  assert.ok(PROMPT_KEYS.includes('prompt_brief'))
  const p = buildBriefPrompt({ company: 'Rupert', action, pillars: [{ ...pillars[0], articles: ['Finding angel investors'] }], questions: ['Which  tool should\nI use?'], citedPages: [{ url: 'https://x.example/best', runs: 4, ok: true, text: 'Tool A costs $10.' }, { url: 'https://y.example', ok: false, text: '' }], home: { ok: true, text: 'Rupert writes the outreach.' } })
  assert.ok(!/\{[a-z_]+\}/.test(p))
  for (const want of ['- best tools find startup investors compare OpenVC Crunchbase 2026', '- investor database comparison founders', '1. Which tool should I use?', '--- https://x.example/best (cited in 4 answers)\nTool A costs $10.', '(could not be read)', 'Rupert writes the outreach.', '- A: Finding investors (topic: how to find investors). Articles it has: Finding angel investors', '- A table of tools by price']) assert.ok(p.includes(want), want)
  assert.ok(/Rupert is one of the options listed/.test(p) && /Nothing in the brief mentions ChatGPT/.test(p))
  assert.deepEqual(actionSearches(action), ['best tools find startup investors compare OpenVC Crunchbase 2026', 'investor database comparison founders'])
})

test('the reply as a brief: a pillar that exists, a type that exists, sections with a heading; an empty one is refused', () => {
  const b = parseBrief(reply, { pillars })
  assert.deepEqual([b.pillarCode, b.title, b.primaryKeyword, b.type], ['A', 'Best Tools to Find Startup Investors Compared', 'tools to find startup investors', 'comparison'])
  assert.deepEqual(b.outline.map((s) => [s.heading, s.points.length]), [['The short answer', 1], ['The tools compared', 2], ['How to choose', 0]])
  const odd = parseBrief(JSON.stringify({ ...JSON.parse(reply), pillar: 'Z', article_type: 'listicle' }), { pillars })
  assert.deepEqual([odd.pillarCode, odd.type], ['A', 'comparison'])
  assert.throws(() => parseBrief('{"title": "x", "outline": [{"heading": "one"}]}', { pillars }), /incomplete/)
  assert.throws(() => parseBrief('not json', { pillars }), /incomplete/)
})

test('the rows of a brief: the group under its pillar, the buyers\' prompts with the other searches as keywords, a draft brief', () => {
  const groups = [{ id: 'g1', code: 'A07', pillar_id: 'pa', status: 'live', live_slug: 'finding-angels', name: 'Finding angel investors' }, { id: 'g2', code: 'B02', pillar_id: 'pb', status: 'live', live_slug: 'cold-email', name: 'Cold email' }, { id: 'g3', code: 'A01', pillar_id: 'pa', status: 'live', live_slug: 'how-to-find-investors', name: 'Pillar' }]
  const rows = briefRows({ companyId: 'co', action, brief: parseBrief(reply, { pillars }), pillar: pillars[0], groups, prompts: [{ code: 'R306' }, { code: 'R012' }], questions: ['Which tool should I use?', 'What is cheapest?'], intent: 'decision', codes: ['F002'] })
  assert.deepEqual([rows.group.code, rows.group.pillar_id, rows.group.status, rows.group.page_type, rows.group.primary_keyword], ['A08', 'pa', 'new', 'supporting', 'tools to find startup investors'])
  assert.ok(rows.group.notes.startsWith('From Fan-Out F002: Write a comparison'))
  assert.deepEqual(rows.prompts.map((p) => [p.code, p.intent_tier, p.prompt, p.keyword]), [['R307', 'Buy', 'Which tool should I use?', 'best tools find startup investors compare OpenVC Crunchbase 2026'], ['R308', 'Buy', 'What is cheapest?', 'investor database comparison founders']])
  assert.deepEqual([rows.brief.status, rows.brief.batch_label, rows.brief.article_type, rows.brief.key_points, rows.brief.cta.primary], ['draft', BRIEF_BATCH, 'comparison', '', 'consultation'])
  assert.deepEqual(rows.brief.link_targets.map((l) => [l.slug, l.kind]), [['how-to-find-investors', 'pillar'], ['finding-angels', 'sibling']])
  assert.deepEqual(briefLinks(pillars[1], groups).map((l) => l.slug), ['cold-email'])
  // No prompt behind the action: the searches stand in as the reader questions.
  const bare = briefRows({ companyId: 'co', action, brief: parseBrief(reply, { pillars }), pillar: pillars[1], groups: [], prompts: [], questions: [], intent: 'discovery' })
  assert.deepEqual([bare.group.code, bare.prompts.length, bare.prompts[0].code, bare.prompts[0].intent_tier, bare.brief.cta.primary], ['B01', 2, 'R001', 'Problem', 'tool'])
  // Marked for the top of the pipeline: its own batch, read back by the schedule.
  const topRows = briefRows({ companyId: 'co', action, brief: parseBrief(reply, { pillars }), pillar: pillars[1], top: true })
  assert.deepEqual([topRows.brief.batch_label, isTopBrief(topRows.brief), isTopBrief(bare.brief)], [BRIEF_BATCH_TOP, true, false])
  assert.equal(nextCode([{ code: 'A09' }, { code: 'AX' }, { code: 'B40' }], 'A', 2), 'A10')
})

test('working the actions out again keeps the brief an action was sent to', () => {
  const current = { type: 'new_article', evidence: [{ situation_id: 's1', result_id: 'r', line: 'old' }], spec: { brief: { id: 'b1', title: 'T' } } }
  const patch = mergeFresh(current, { type: 'new_article', worded: true, title: 'New', what: 'W', why: 'Y', points: ['p'], searches: ['q'], evidence: [{ situation_id: 's1', result_id: 'r', line: 'new' }], target: { url: '' }, spec: { rules: ['E3'] } }, 's1')
  assert.deepEqual([patch.title, patch.spec.brief.id, patch.spec.rules[0]], ['New', 'b1', 'E3'])
})

test('the pipeline: add to the end, or push to the top and move what is scheduled back in order', () => {
  // 2026-12-02 is a Wednesday. Scheduled: Thu 3, Fri 4, Mon 7, and Wed 9 (Tue 8 is free).
  const scheduled = [{ id: 'a', publish_on: '2026-12-03' }, { id: 'b', publish_on: '2026-12-04' }, { id: 'c', publish_on: '2026-12-07' }, { id: 'd', publish_on: '2026-12-09' }, { id: 'old', publish_on: '2026-12-02' }]
  const taken = scheduled.map((x) => x.publish_on)
  assert.deepEqual(pipelineOf(taken, '2026-12-02'), { count: 4, last: '2026-12-09' })
  assert.deepEqual(pipelineOf([], '2026-12-02'), { count: 0, last: '' })
  // The end: the first free workday after the last one.
  assert.deepEqual(planPublishDays(2, { today: '2026-12-02', start: '2026-12-10', taken }), ['2026-12-10', '2026-12-11'])
  // The top, one article: it takes Thu 3; a, b, c each move one workday; the free Tuesday takes c, so d stays.
  const one = planPushToTop(1, { today: '2026-12-02', scheduled })
  assert.deepEqual(one.days, ['2026-12-03'])
  assert.deepEqual(one.moves, [{ id: 'a', from: '2026-12-03', to: '2026-12-04' }, { id: 'b', from: '2026-12-04', to: '2026-12-07' }, { id: 'c', from: '2026-12-07', to: '2026-12-08' }])
  // Two articles: Thu and Fri; everything moves, over the weekend, in the same order, one a day.
  const two = planPushToTop(2, { today: '2026-12-02', scheduled })
  assert.deepEqual(two.days, ['2026-12-03', '2026-12-04'])
  assert.deepEqual(two.moves.map((m) => [m.id, m.to]), [['a', '2026-12-07'], ['b', '2026-12-08'], ['c', '2026-12-09'], ['d', '2026-12-10']])
  // Nothing scheduled: nothing moves. Today's article is never touched.
  assert.deepEqual(planPushToTop(1, { today: '2026-12-02', scheduled: [] }), { days: ['2026-12-03'], moves: [] })
  assert.ok(!two.moves.some((m) => m.id === 'old'))
  // A day that cannot move (an article being written) is never taken: the new one goes to Fri, and b moves past it.
  const held = planPushToTop(1, { today: '2026-12-02', scheduled: [{ id: 'b', publish_on: '2026-12-04' }, { id: 'c', publish_on: '2026-12-07' }], fixed: ['2026-12-03'] })
  assert.deepEqual([held.days, held.moves.map((m) => [m.id, m.to])], [['2026-12-04'], [['b', '2026-12-07'], ['c', '2026-12-08']]])
  // An article scheduled on a Saturday stays there when nothing takes its day.
  const sat = planPushToTop(1, { today: '2026-12-02', scheduled: [{ id: 's', publish_on: '2026-12-05' }, { id: 'm', publish_on: '2026-12-07' }] })
  assert.deepEqual(sat.moves, [])
})
