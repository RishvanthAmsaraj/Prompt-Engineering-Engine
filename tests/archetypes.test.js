/**
 * Archetype tests.
 *
 * The critical property is that a compiled prompt contains only what the user
 * answered. Archetypes add structure, never content.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ARCHETYPES,
  archetypeById,
  questionsFor,
  validateArchetype,
  compileArchetype,
} from '../extension/src/compiler/archetypes.js';

test('every archetype has a label, blurb and questions', () => {
  for (const a of ARCHETYPES) {
    assert.ok(a.label && a.blurb, `${a.id} needs a label and blurb`);
    assert.ok(a.questions.length >= 4, `${a.id} needs real follow-ups, got ${a.questions.length}`);
  }
});

test('every question has a hint', () => {
  for (const a of ARCHETYPES) {
    for (const q of a.questions) {
      assert.ok(q.hint && q.hint.length > 8, `${a.id}/${q.id} needs a hint`);
    }
  }
});

test('every archetype requires at least one answer', () => {
  for (const a of ARCHETYPES) {
    assert.ok(a.questions.some((q) => q.required), `${a.id} must require something`);
  }
});

test('archetypeById finds and misses correctly', () => {
  assert.equal(archetypeById('build').id, 'build');
  assert.equal(archetypeById('nope'), null);
});

test('questionsFor returns the right set', () => {
  assert.equal(questionsFor('research').length, archetypeById('research').questions.length);
  assert.deepEqual(questionsFor('nope'), []);
});

const BUILD = {
  what: 'a habit tracker',
  platform: 'a web app in React',
  behaviour: 'add habits\nstreak counter\nreminders',
  users: 'busy professionals on mobile',
  constraints: 'no social features\nmust work offline',
  done: 'I can add a habit and see a 7 day streak',
  name: 'Streaky',
};

test('validateArchetype passes with required answers', () => {
  assert.equal(validateArchetype('build', BUILD).ok, true);
});

test('validateArchetype fails when required are missing', () => {
  const v = validateArchetype('build', { what: 'a thing' });
  assert.equal(v.ok, false);
  assert.ok(v.missing.includes('platform'));
  assert.ok(v.missing.includes('behaviour'));
});

test('compile builds a structured prompt', () => {
  const r = compileArchetype('build', BUILD);
  assert.equal(r.ok, true);
  assert.match(r.text, /# Objective/);
  assert.match(r.text, /# Requirements/);
  assert.match(r.text, /# Constraints/);
  assert.match(r.text, /# Acceptance Criteria/);
});

test('compile numbers the behaviours', () => {
  const r = compileArchetype('build', BUILD);
  assert.match(r.text, /1\. Add habits/);
  assert.match(r.text, /2\. Streak counter/);
});

test('compile keeps the negation in constraints', () => {
  const r = compileArchetype('build', BUILD);
  assert.match(r.text, /no social features/i);
});

test('compile omits optional sections when unanswered', () => {
  const r = compileArchetype('build', {
    what: 'a thing',
    platform: 'web',
    behaviour: 'does stuff',
  });
  assert.equal(r.ok, true);
  assert.ok(!/# Audience/.test(r.text), 'no audience section');
  assert.ok(!/# Acceptance Criteria/.test(r.text), 'no acceptance section');
});

test('compile refuses when required answers are missing', () => {
  const r = compileArchetype('build', {});
  assert.equal(r.ok, false);
  assert.equal(r.text, '');
});

test('research archetype shapes a research prompt', () => {
  const r = compileArchetype('research', {
    topic: 'how transformer attention works',
    depth: 'a working understanding',
    sources: 'peer-reviewed papers only',
    output: 'a comparison table',
  });
  assert.equal(r.ok, true);
  assert.match(r.text, /# Source Requirements/);
  assert.match(r.text, /# Output Format/);
});

test('research adds an evidence guideline', () => {
  const r = compileArchetype('research', { topic: 'x', depth: 'deep' });
  assert.match(r.text, /distinguish evidence from inference/i);
});

test('fix archetype asks for cause before change', () => {
  const r = compileArchetype('fix', {
    symptom: 'the page freezes after login',
    expected: 'it should load the dashboard',
    error: 'TypeError: cannot read x of undefined',
  });
  assert.equal(r.ok, true);
  assert.match(r.text, /# Symptom/);
  assert.match(r.text, /# Expected Behaviour/);
  assert.match(r.text, /Explain the cause before proposing a change/);
});

test('fix keeps the exact error text verbatim', () => {
  const r = compileArchetype('fix', {
    symptom: 'crash',
    expected: 'no crash',
    error: 'TypeError: cannot read "x" of undefined',
  });
  assert.match(r.text, /TypeError: cannot read "x" of undefined/);
});

test('write archetype warns against invented credentials', () => {
  const r = compileArchetype('write', {
    piece: 'a cover letter',
    audience: 'a hiring manager',
  });
  assert.equal(r.ok, true);
  assert.match(r.text, /Do not invent facts, credentials, or achievements/i);
});

test('ask archetype produces a question prompt', () => {
  const r = compileArchetype('ask', { question: 'why is the sky blue' });
  assert.equal(r.ok, true);
  assert.match(r.text, /why is the sky blue/i);
});

test('unknown archetype fails cleanly', () => {
  const r = compileArchetype('nope', {});
  assert.equal(r.ok, false);
  assert.equal(r.text, '');
});

test('claude target renders XML', () => {
  const r = compileArchetype('build', BUILD, { target: 'claude' });
  assert.match(r.text, /<objective>/);
  assert.match(r.text, /<\/requirements>/);
  assert.ok(!/# Objective/.test(r.text), 'XML must replace headings');
});

test('markdown and XML carry the same content', () => {
  const md = compileArchetype('build', BUILD);
  const xml = compileArchetype('build', BUILD, { target: 'claude' });
  for (const n of [/Streaky/, /streak counter/i, /no social features/i]) {
    assert.match(md.text, n);
    assert.match(xml.text, n);
  }
});

test('compile never invents content', () => {
  const answers = { what: 'a todo app', platform: 'web', behaviour: 'add items' };
  const r = compileArchetype('build', answers);
  const input = Object.values(answers).join(' ').toLowerCase();

  const allowed = new Set([
    'role', 'context', 'objective', 'platform', 'requirements', 'audience',
    'constraints', 'acceptance', 'criteria', 'execution', 'guidelines', 'build',
    'only', 'what', 'stated', 'above', 'not', 'add', 'unrequested', 'features',
    'something', 'essential', 'missing', 'say', 'need', 'instead', 'guessing',
    'software', 'engineer', 'you', 'are', 'the', 'and', 'for', 'with', 'that',
    'this', 'from', 'work', 'must', 'should', 'have', 'has',
  ]);

  const invented = [];
  for (const w of r.text.toLowerCase().split(/[^a-z]+/).filter((x) => x.length > 3)) {
    if (allowed.has(w)) continue;
    if (!input.includes(w)) invented.push(w);
  }
  assert.deepEqual(invented, [], `invented: ${invented.join(', ')}`);
});

test('compile is deterministic', () => {
  assert.equal(compileArchetype('build', BUILD).text, compileArchetype('build', BUILD).text);
});

test('a role needs repeated evidence', () => {
  const weak = compileArchetype('build', { what: 'a poem', platform: 'paper', behaviour: 'it rhymes' });
  assert.ok(!/# Role & Context/.test(weak.text), 'no role should be claimed');
});
