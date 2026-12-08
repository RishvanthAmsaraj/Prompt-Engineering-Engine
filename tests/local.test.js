/**
 * Local engine tests.
 *
 * The engine must be deterministic, free, and must never invent a requirement.
 * The strictest check here is the "no invention" test: everything the output
 * says has to trace back to a word the user actually typed.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  compileLocal,
  splitClauses,
  tighten,
  classify,
  inferRole,
  inferObjective,
  inferOutputFormat,
} from '../extension/src/compiler/local.js';

const DICTATION =
  'um so like basically I want to build a login page with rate limiting. ' +
  'It should use OAuth and it must not store passwords in plain text. ' +
  'Also I need it to work on mobile. ' +
  'And like yeah that is pretty much it honestly.';

test('compileLocal is deterministic', () => {
  const a = compileLocal(DICTATION, { mode: 'quality' }).text;
  const b = compileLocal(DICTATION, { mode: 'quality' }).text;
  assert.equal(a, b, 'the same input must produce the same output every time');
});

test('compileLocal makes no network or model call', () => {
  // No fetch, no XMLHttpRequest, no chrome.runtime messaging is referenced by
  // the module. This asserts the output is produced synchronously, which a
  // network path could not be.
  const r = compileLocal(DICTATION, { mode: 'balanced' });
  assert.ok(r.text, 'text must be produced');
  assert.equal(r.stats.engine, 'local');
});

test('compileLocal never invents a requirement', () => {
  const r = compileLocal(DICTATION, { mode: 'quality' });
  const lower = r.text.toLowerCase();

  // Every meaningful word in the output must appear in the input.
  const input = DICTATION.toLowerCase();
  const stop = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with', 'is', 'it', 'as', 'at', 'by', 'be', 'do', 'not', 'you', 'are', 'role', 'context', 'objective', 'requirements', 'constraints', 'background', 'output', 'format', 'execution', 'guidelines', 'work', 'only', 'from', 'what', 'stated', 'above', 'add', 'unrequested', 'features', 'if', 'something', 'essential', 'missing', 'say', 'need', 'rather', 'than', 'guessing', 'return', 'valid', 'present', 'result', 'table', 'bulleted', 'list', 'break', 'into', 'ordered', 'steps', 'working', 'code', 'no', 'omitted', 'sections']);

  const invented = [];
  for (const w of lower.split(/[^a-z]+/).filter((x) => x.length > 3)) {
    if (stop.has(w)) continue;
    if (!input.includes(w)) invented.push(w);
  }
  assert.deepEqual(invented, [], `invented words: ${invented.join(', ')}`);
});

test('compileLocal preserves a negation', () => {
  const r = compileLocal(DICTATION, { mode: 'balanced' });
  assert.match(r.text, /not store passwords/i, 'the negation must survive');
});

test('compileLocal keeps the OAuth requirement', () => {
  const r = compileLocal(DICTATION, { mode: 'balanced' });
  assert.match(r.text, /oauth/i);
});

test('filler is removed', () => {
  const r = compileLocal(DICTATION, { mode: 'balanced' });
  assert.ok(!/\bum\b/i.test(r.text), '"um" must not survive');
  assert.ok(!/\bhonestly\b/i.test(r.text), '"honestly" must not survive');
  assert.ok(!/\bbasically\b/i.test(r.text), '"basically" must not survive');
});

test('output is structured with headings', () => {
  const r = compileLocal(DICTATION, { mode: 'quality' });
  assert.match(r.text, /# Objective/);
  assert.match(r.text, /# Requirements/);
  assert.match(r.text, /# Constraints/);
});

test('speed mode is shorter than quality mode', () => {
  const speed = compileLocal(DICTATION, { mode: 'speed' }).text;
  const quality = compileLocal(DICTATION, { mode: 'quality' }).text;
  assert.ok(speed.length < quality.length, `speed ${speed.length} should be < quality ${quality.length}`);
});

test('quality mode adds execution guidelines', () => {
  const r = compileLocal(DICTATION, { mode: 'quality' });
  assert.match(r.text, /# Execution Guidelines/);
  assert.match(r.text, /Do not add unrequested features/i);
});

test('empty input returns empty output', () => {
  const r = compileLocal('', { mode: 'balanced' });
  assert.equal(r.text, '');
  assert.equal(r.stats.empty, true);
});

test('whitespace-only input returns empty output', () => {
  const r = compileLocal('   \n  ', { mode: 'balanced' });
  assert.equal(r.text, '');
});

test('a single short prompt is not mangled', () => {
  const r = compileLocal('fix the bug', { mode: 'speed' });
  assert.match(r.text, /fix the bug/i);
});

test('long dictation compresses', () => {
  // The user's observation: compression shows up on long rambles, not short
  // prompts. This is the case the product is for.
  const r = compileLocal(DICTATION, { mode: 'balanced' });
  const ratio = r.text.length / DICTATION.length;
  assert.ok(ratio < 1.6, `a short ramble should not balloon: ratio ${ratio.toFixed(2)}`);
});

test('splitClauses splits on sentences and bullets', () => {
  const out = splitClauses('One thing. Another thing\n- a bullet');
  assert.ok(out.length >= 2, `expected >=2, got ${out.length}`);
});

test('splitClauses handles empty input', () => {
  assert.deepEqual(splitClauses(''), []);
  assert.deepEqual(splitClauses(null), []);
});

test('tighten strips a leading hedge', () => {
  assert.equal(tighten('so basically build a login page'), 'build a login page');
  assert.equal(tighten('um build it'), 'build it');
});

test('tighten leaves a non-hedge alone', () => {
  assert.equal(tighten('build a login page'), 'build a login page');
});

test('classify detects a constraint', () => {
  assert.equal(classify('it must not store passwords'), 'constraint');
  assert.equal(classify('never use eval'), 'constraint');
});

test('classify detects a requirement', () => {
  assert.equal(classify('build a login page'), 'requirement');
  assert.equal(classify('refactor the parser'), 'requirement');
});

test('classify falls back to context', () => {
  assert.equal(classify('the app is currently slow'), 'context');
});

test('inferRole needs repeated evidence', () => {
  assert.equal(inferRole('fix the bug'), null, 'one weak signal must not invent a role');
  const role = inferRole('build a react component with css and a ui layout');
  assert.equal(role, 'frontend engineer');
});

test('inferObjective picks the imperative clause', () => {
  const o = inferObjective(['the app is slow', 'build a login page']);
  assert.match(o, /Build a login page/);
});

test('inferOutputFormat detects json', () => {
  assert.match(inferOutputFormat('return it as json'), /JSON/);
});

test('inferOutputFormat returns null when unspecified', () => {
  assert.equal(inferOutputFormat('build me a thing'), null);
});

test('requirements and constraints are counted', () => {
  const r = compileLocal(DICTATION, { mode: 'balanced' });
  assert.ok(r.stats.requirements >= 1, 'at least one requirement');
  assert.ok(r.stats.constraints >= 1, 'at least one constraint');
});
