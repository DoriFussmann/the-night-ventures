import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ARTICLE_BOILERPLATE_HEADINGS,
  articleAngle,
  articleSceneRequest,
  firstParagraphUnder,
  h2Headings,
  mergeAvoid,
  sectionHeadings,
  shortAnswerOfBody,
} from '../src/pages/tools/articles/articleScene.js'
import { letterSectionHeadings } from '../src/pages/tools/articles/letterImport.js'
import { DEFAULT_IMAGE_STYLE, buildScenePrompt } from '../lib/aeo/heroScene.js'

const BODY = [
  '## The Short Answer',
  '',
  'Seed rounds are **typically** priced on a SAFE.',
  'Most founders raise from angels first.',
  '',
  'A second paragraph.',
  '',
  '## How a SAFE works',
  'Text.',
  '### A detail',
  '## Comparing priced rounds and notes ##',
  'Text.',
  '```',
  '## not a heading',
  '```',
  '## Where Things Stand',
  '<!-- WHERE-THINGS-STAND:START -->',
  'News.',
  '<!-- WHERE-THINGS-STAND:END -->',
  '## Key Takeaways',
  '- a',
  '## FAQ',
  '## Frequently Asked Questions',
  '## Sources',
  '## Conclusion',
].join('\n')

test('h2Headings and sectionHeadings: the article\'s own sections, no boilerplate, no code, CRLF read', () => {
  assert.equal(h2Headings(BODY).length, 9)
  assert.deepEqual(sectionHeadings(BODY), ['How a SAFE works', 'Comparing priced rounds and notes'])
  assert.deepEqual(sectionHeadings(BODY.replace(/\n/g, '\r\n')), ['How a SAFE works', 'Comparing priced rounds and notes'])
  for (const h of ['The Short Answer', 'TL;DR', 'TLDR', 'tl;dr', 'Where Things Stand', 'Key Takeaways', 'FAQs', 'FAQ', 'Frequently asked questions', 'Sources', 'References', 'Further reading', 'Conclusion', 'Final thoughts', 'Table of contents', 'Contents']) {
    assert.ok(ARTICLE_BOILERPLATE_HEADINGS.test(h), h)
  }
  assert.ok(!ARTICLE_BOILERPLATE_HEADINGS.test('How a SAFE works'))
  // Letters keep their own (narrower) list.
  assert.deepEqual(letterSectionHeadings(BODY), ['How a SAFE works', 'Comparing priced rounds and notes', 'FAQ', 'Frequently Asked Questions', 'Sources', 'Conclusion'])
})

test('articleAngle: the Short Answer, else a TL;DR section, else empty', () => {
  assert.equal(articleAngle(BODY), 'Seed rounds are **typically** priced on a SAFE. Most founders raise from angels first.')
  assert.equal(shortAnswerOfBody(BODY), 'Seed rounds are **typically** priced on a SAFE. Most founders raise from angels first.')
  assert.equal(articleAngle('## TL;DR\n\nShort version.\n\n## Body'), 'Short version.')
  assert.equal(articleAngle('## Intro\n\nNo summary here.'), '')
  assert.equal(articleAngle(''), '')
  assert.equal(firstParagraphUnder('## Notes ##\r\n\r\nLine one\r\nline two\r\n\r\nmore', /^notes$/i), 'Line one line two')
  assert.equal(firstParagraphUnder('## Notes\n<!-- X:START -->\ntext', /^notes$/i), '')
})

test('articleSceneRequest: what makeHero is given for an ordinary draft', () => {
  assert.deepEqual(articleSceneRequest({ title: ' How  SAFEs work ', description: 'D', body: BODY }), {
    title: 'How SAFEs work',
    description: 'D',
    angle: 'Seed rounds are **typically** priced on a SAFE. Most founders raise from angels first.',
    outline: [{ heading: 'How a SAFE works' }, { heading: 'Comparing priced rounds and notes' }],
  })
  assert.deepEqual(articleSceneRequest({}), { title: '', description: '', angle: '', outline: [] })
})

test('mergeAvoid: this run\'s scenes first (newest first), then stored scenes; distinct, at most 6', () => {
  const run = ['run 1', 'run 2', 'run 3']
  const stored = ['stored a', 'run 2', 'stored b', 'stored c', 'stored d']
  assert.deepEqual(mergeAvoid(run, stored), ['run 3', 'run 2', 'run 1', 'stored a', 'stored b', 'stored c'])
  // A batch of 24: only the 6 most recent of this run.
  const many = Array.from({ length: 24 }, (_, i) => `scene ${i + 1}`)
  assert.deepEqual(mergeAvoid(many, stored), ['scene 24', 'scene 23', 'scene 22', 'scene 21', 'scene 20', 'scene 19'])
  assert.deepEqual(mergeAvoid([], ['  a  b ', 7, null, 'a b']), ['a b'])
  assert.deepEqual(mergeAvoid(null, null), [])
  assert.deepEqual(mergeAvoid(['x'], ['y'], 1), ['x'])
})

test('buildScenePrompt: sketches and documents show shapes only, no invented figures or readable words', () => {
  const p = buildScenePrompt({ title: 'Seed round valuation', description: 'How seed rounds are priced', angle: 'A', headings: ['One', 'Two'], imageStyle: '', note: '', avoid: [] })
  assert.match(p, /show shapes only: boxes, arrows, curves, bars, unlabelled axes, illegible grey lines of text/)
  assert.match(p, /No specific numbers, percentages, currency amounts, formulas, dates, names or readable words anywhere in the image/)
  assert.match(p, /Books and documents have blank or illegible spines and titles/)
  // The example describes shapes, not figures.
  assert.match(p, /Say what shapes any sketch or document on the desk shows \(e\.g\. "a notebook open to a hand-drawn funnel narrowing from many circles to a few"\)/)
  // The rest of the prompt is as before.
  assert.match(p, /Return only the image prompt, 90-140 words, no preamble\./)
  assert.match(p, /No abstract sculptures, floating cubes, empty rooms or generic office interiors/)
  assert.match(p, /Article title: Seed round valuation\nSummary: How seed rounds are priced\nAngle: A\nSections: One \| Two/)
  assert.ok(p.includes(`House style (follow it): ${DEFAULT_IMAGE_STYLE}`))
  assert.ok(!/Direction from the editor|Do not repeat/.test(p))
  // The default style no longer allows small legible writing.
  assert.match(DEFAULT_IMAGE_STYLE, /No readable writing: any text is illegible grey lines; no headlines, numbers or labels\./)
  assert.ok(!/Any writing is small/.test(DEFAULT_IMAGE_STYLE))
  // A company style replaces the default; the rule stays.
  const own = buildScenePrompt({ title: 'T', imageStyle: 'Flat illustration.', note: 'a term sheet', avoid: ['desk A'] })
  assert.match(own, /House style \(follow it\): Flat illustration\./)
  assert.match(own, /Direction from the editor for this image \(takes priority\): a term sheet/)
  assert.match(own, /Do not repeat these recent scenes: desk A/)
  assert.match(own, /No specific numbers/)
})
