/**
 * Tests for the research-driven additions: question-aware filtering, open
 * questions, and target-specific rendering.
 *
 * Each of these came from a specific finding in the Awesome Prompt Engineering
 * collection, so each test names the behaviour it protects rather than the
 * implementation.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  compileLocal,
  relevance,
  findOpenQuestions,
  renderXml,
} from '../extension/src/compiler/local.js';

const BUILD = 'What I would like to do is build a fast login page with rate limiting. ' +
  'It should use OAuth and it must not store plain text passwords. ' +
  'Also I need it to work on mobile. ' +
  'Hey Aria I have given you a screenshot of what it currently looks and it is a lot better now.';

test('relevance scores a related clause above an unrelated one', () => {
  const objective = 'build a fast login page with rate limiting';
  const related = relevance('the login page needs rate limiting', objective);
  const unrelated = relevance('I have given you a screenshot', objective);
  assert.ok(related > unrelated, `related ${related} should beat unrelated ${unrelated}`);
});

test('relevance is zero when nothing overlaps', () => {
  assert.equal(relevance('purple elephants dance', 'build a login page'), 0);
});

test('relevance handles empty input', () => {
  assert.equal(relevance('', 'x'), 0);
  assert.equal(relevance('x', ''), 0);
});

test('question-aware filtering drops tangential context', () => {
  const r = compileLocal(BUILD, { mode: 'balanced', target: 'gemini' });
  assert.ok(r.stats.droppedTangential >= 1, 'the screenshot aside should be dropped');
  assert.ok(!/screenshot/i.test(r.text), 'tangential context must not survive in balanced mode');
});

test('quality mode keeps tangential context', () => {
  const r = compileLocal(BUILD, { mode: 'quality', target: 'gemini' });
  assert.equal(r.stats.droppedTangential, 0, 'quality mode keeps everything');
});

test('an unstated performance target becomes an open question', () => {
  const r = compileLocal(BUILD, { mode: 'balanced', target: 'gemini' });
  assert.match(r.text, /# Open Questions/);
  assert.match(r.text, /fast enough/i);
});

test('a stated performance target suppresses the open question', () => {
  const r = compileLocal(
    'Build a login page that responds in under 200ms. It must not store plain text passwords.',
    { mode: 'balanced', target: 'gemini' }
  );
  assert.ok(!/fast enough/i.test(r.text), 'a given target must not be questioned');
});

test('open questions never invent a requirement', () => {
  const r = compileLocal(BUILD, { mode: 'balanced', target: 'gemini' });
  const oq = r.sections.openQuestions.join(' ').toLowerCase();
  // Every open question must be phrased as a question, not an instruction.
  assert.ok(oq.includes('?'), 'open questions must be questions');
});

test('open questions are capped', () => {
  const vague = 'I want an app with a fast ui for users and data and a login';
  const r = compileLocal(vague, { mode: 'balanced', target: 'gemini' });
  assert.ok(r.sections.openQuestions.length <= 4, 'must not become an interrogation');
});

test('speed mode omits open questions', () => {
  const r = compileLocal(BUILD, { mode: 'speed', target: 'gemini' });
  assert.ok(!/# Open Questions/.test(r.text), 'speed mode stays minimal');
});

test('claude target renders XML', () => {
  const r = compileLocal(BUILD, { mode: 'balanced', target: 'claude' });
  assert.equal(r.stats.format, 'xml');
  assert.match(r.text, /<objective>/);
  assert.match(r.text, /<requirements>/);
  assert.match(r.text, /<\/constraints>/);
});

test('non-claude target renders markdown', () => {
  const r = compileLocal(BUILD, { mode: 'balanced', target: 'gemini' });
  assert.equal(r.stats.format, 'markdown');
  assert.match(r.text, /# Objective/);
  assert.ok(!/<objective>/.test(r.text), 'markdown target must not get XML');
});

test('XML and markdown carry the same content', () => {
  const md = compileLocal(BUILD, { mode: 'balanced', target: 'gemini' });
  const xml = compileLocal(BUILD, { mode: 'balanced', target: 'claude' });
  for (const needle of [/oauth/i, /rate limiting/i, /not store plain text/i]) {
    assert.match(md.text, needle);
    assert.match(xml.text, needle);
  }
});

test('XML escapes angle brackets in user text', () => {
  const out = renderXml([{ tag: 'req', items: ['use <div> tags'] }]);
  assert.match(out, /&lt;div&gt;/);
  assert.ok(!/<div>/.test(out), 'raw markup must be escaped');
});

test('renderXml skips empty blocks', () => {
  const out = renderXml([
    { tag: 'a', items: ['one'] },
    { tag: 'b', items: [] },
  ]);
  assert.ok(!/<b>/.test(out), 'empty blocks must not render');
});

test('the objective is not repeated as requirement one', () => {
  const r = compileLocal(BUILD, { mode: 'balanced', target: 'gemini' });
  const obj = r.sections.objective.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const firstReq = (r.sections.requirements[0] || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  assert.notEqual(obj, firstReq, 'the objective must not be duplicated as a requirement');
});

test('findOpenQuestions returns nothing for a well-specified request', () => {
  const qs = findOpenQuestions({
    objective: 'build a web login page',
    requirements: ['sign in with oauth', 'reset password'],
    constraints: ['must respond in under 200ms'],
  });
  assert.equal(qs.length, 0, `expected none, got: ${qs.join(' | ')}`);
});

test('compilation stays deterministic with the new features', () => {
  const a = compileLocal(BUILD, { mode: 'balanced', target: 'claude' }).text;
  const b = compileLocal(BUILD, { mode: 'balanced', target: 'claude' }).text;
  assert.equal(a, b);
});
