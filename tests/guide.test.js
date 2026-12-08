/**
 * Help Me Prompt tests.
 *
 * The critical property: the compiled prompt contains only what the user typed.
 * No invented features, no assumed tech stack.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  QUESTIONS,
  splitItems,
  validate,
  compileFromAnswers,
} from '../extension/src/compiler/guide.js';

const FULL = {
  goal: 'a login page',
  features: 'email sign in\npassword reset\nrate limiting',
  audience: 'developers on desktop',
  constraints: 'no external libraries\nmust not store plain text passwords',
  name: 'Gatekeeper',
};

test('question set covers goal and features', () => {
  const ids = QUESTIONS.map((q) => q.id);
  assert.ok(ids.includes('goal'));
  assert.ok(ids.includes('features'));
});

test('goal and features are required', () => {
  const required = QUESTIONS.filter((q) => q.required).map((q) => q.id);
  assert.deepEqual(required.sort(), ['features', 'goal']);
});

test('every question has a hint', () => {
  for (const q of QUESTIONS) assert.ok(q.hint && q.hint.length > 10, `${q.id} needs a hint`);
});

test('splitItems splits lines', () => {
  assert.deepEqual(splitItems('one\ntwo\nthree'), ['one', 'two', 'three']);
});

test('splitItems strips bullets and numbers', () => {
  assert.deepEqual(splitItems('- one\n2. two\n* three'), ['one', 'two', 'three']);
});

test('splitItems handles empty input', () => {
  assert.deepEqual(splitItems(''), []);
  assert.deepEqual(splitItems(null), []);
});

test('validate passes with required answers', () => {
  assert.equal(validate({ goal: 'x', features: 'y' }).ok, true);
});

test('validate fails without a goal', () => {
  const v = validate({ goal: '', features: 'y' });
  assert.equal(v.ok, false);
  assert.ok(v.missing.includes('goal'));
});

test('validate fails without features', () => {
  const v = validate({ goal: 'x', features: '  ' });
  assert.equal(v.ok, false);
  assert.ok(v.missing.includes('features'));
});

test('optional answers are not required', () => {
  const v = validate({ goal: 'x', features: 'y' });
  assert.equal(v.ok, true, 'audience/constraints/name must be optional');
});

test('compile produces a structured prompt', () => {
  const r = compileFromAnswers(FULL);
  assert.equal(r.ok, true);
  assert.match(r.text, /# Objective/);
  assert.match(r.text, /# Requirements/);
  assert.match(r.text, /# Constraints/);
  assert.match(r.text, /# Execution Guidelines/);
});

test('compile includes the name', () => {
  const r = compileFromAnswers(FULL);
  assert.match(r.text, /Gatekeeper/);
});

test('compile numbers the features', () => {
  const r = compileFromAnswers(FULL);
  assert.match(r.text, /1\. Email sign in/);
  assert.match(r.text, /2\. Password reset/);
  assert.match(r.text, /3\. Rate limiting/);
});

test('compile preserves a negation in constraints', () => {
  const r = compileFromAnswers(FULL);
  assert.match(r.text, /not store plain text passwords/i);
});

test('compile refuses when required answers are missing', () => {
  const r = compileFromAnswers({ goal: '', features: '' });
  assert.equal(r.ok, false);
  assert.equal(r.text, '');
  assert.ok(r.missing.length > 0);
});

test('compile omits optional sections when unanswered', () => {
  const r = compileFromAnswers({ goal: 'a thing', features: 'does stuff' });
  assert.equal(r.ok, true);
  assert.ok(!/# Audience/.test(r.text), 'audience was not given, so no section');
  assert.ok(!/# Constraints/.test(r.text), 'constraints were not given, so no section');
});

test('compile never invents content', () => {
  const answers = { goal: 'a todo app', features: 'add items\ndelete items' };
  const r = compileFromAnswers(answers);
  const input = (answers.goal + ' ' + answers.features).toLowerCase();

  const allowed = new Set([
    'role', 'context', 'objective', 'requirements', 'constraints', 'audience',
    'execution', 'guidelines', 'build', 'only', 'what', 'specified', 'above',
    'not', 'add', 'unrequested', 'features', 'something', 'essential', 'missing',
    'state', 'need', 'instead', 'guessing', 'explain', 'any', 'decision', 'that',
    'forced', 'requirements', 'software', 'engineer', 'you', 'are', 'the',
  ]);

  const invented = [];
  for (const w of r.text.toLowerCase().split(/[^a-z]+/).filter((x) => x.length > 3)) {
    if (allowed.has(w)) continue;
    if (!input.includes(w)) invented.push(w);
  }
  assert.deepEqual(invented, [], `invented: ${invented.join(', ')}`);
});

test('compile is deterministic', () => {
  assert.equal(compileFromAnswers(FULL).text, compileFromAnswers(FULL).text);
});

test('role is inferred from the domain', () => {
  const r = compileFromAnswers({ goal: 'a react page', features: 'a component with css' });
  assert.match(r.text, /frontend engineer/);
});

test('no role is invented when the domain is unclear', () => {
  const r = compileFromAnswers({ goal: 'a poem', features: 'it rhymes' });
  assert.ok(!/# Role & Context/.test(r.text), 'no role should be claimed');
});
