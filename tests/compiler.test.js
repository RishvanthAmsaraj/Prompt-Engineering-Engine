/**
 * Compiler tests: prune + guard.
 *
 * These two modules carry the product's core claim, so they are tested before
 * anything is built on them. The claim is: we remove filler without ever
 * removing meaning, and we reject any rewrite that loses or invents content.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { prune, contentTokens } from '../extension/src/compiler/prune.js';
import { verifyRewrite, selectResult } from '../extension/src/compiler/guard.js';

// ----------------------------------------------------------------------
// prune: removes filler, preserves meaning
// ----------------------------------------------------------------------
test('removes filler sounds', () => {
  const { text } = prune('um so uh I want to uh build a login page');
  assert.ok(!/\bum\b/i.test(text), `filler survived: ${text}`);
  assert.ok(!/\buh\b/i.test(text), `filler survived: ${text}`);
  assert.match(text, /build a login page/);
});

test('removes filler phrases', () => {
  const { text } = prune('so basically I want to, you know, add a search bar');
  assert.ok(!/basically/i.test(text), `filler survived: ${text}`);
  assert.ok(!/you know/i.test(text), `filler survived: ${text}`);
  assert.match(text, /add a search bar/);
});

test('collapses stutter', () => {
  const { text } = prune('I want the the sidebar to collapse');
  assert.ok(!/\bthe the\b/i.test(text), `stutter survived: ${text}`);
  assert.match(text, /sidebar to collapse/);
});

test('removes false starts', () => {
  const { text } = prune('I was going to -- I need a CSV export');
  assert.match(text, /CSV export/);
});

test('preserves negations', () => {
  // A rule that could eat "not" would change meaning. This is the worst
  // possible failure, so it is asserted directly.
  const input = 'do not use external libraries and never touch the database';
  const { text } = prune(input);
  assert.match(text, /\bnot\b/i);
  assert.match(text, /\bnever\b/i);
});

test('preserves technical identifiers, versions, paths, flags', () => {
  const input = 'use React 18.2.1 with ./src/index.ts and --strict, call fetchData()';
  const { text } = prune(input);
  assert.match(text, /18\.2\.1/);
  assert.match(text, /\.\/src\/index\.ts/);
  assert.match(text, /--strict/);
  assert.match(text, /fetchData/);
});

test('preserves code blocks verbatim', () => {
  const input = 'um fix this:\n```js\nconst um = 1; // uh\n```\nthanks';
  const { text } = prune(input);
  assert.match(text, /const um = 1;/, 'code inside a fence must not be touched');
  assert.match(text, /\/\/ uh/, 'comments inside a fence must not be touched');
});

test('preserves inline code and quoted strings', () => {
  const input = 'change `um` to "uh" in the config';
  const { text } = prune(input);
  assert.match(text, /`um`/);
  assert.match(text, /"uh"/);
});

test('preserves URLs', () => {
  const input = 'um fetch https://example.com/api/um/thing please';
  const { text } = prune(input);
  assert.match(text, /https:\/\/example\.com\/api\/um\/thing/);
});

test('keeps "like" when it is a comparison', () => {
  const { text } = prune('make it run like Docker does');
  assert.match(text, /like Docker/i, `comparison destroyed: ${text}`);
});

test('empty and whitespace input is safe', () => {
  assert.equal(prune('').text, '');
  assert.equal(prune('   ').text, '');
  assert.doesNotThrow(() => prune(null));
  assert.doesNotThrow(() => prune(undefined));
});

test('text with no filler is unchanged in content', () => {
  const input = 'Add a dark mode toggle to the settings page.';
  const { text } = prune(input);
  assert.equal(text, input);
});

test('reports a reduction ratio', () => {
  const r = prune('um um um uh so like basically I want a button');
  assert.ok(r.removed > 0);
  assert.ok(r.ratio < 1 && r.ratio > 0);
});

// ----------------------------------------------------------------------
// contentTokens
// ----------------------------------------------------------------------
test('contentTokens ignores stopwords and filler', () => {
  const t = contentTokens('um I want to build the login page');
  assert.ok(t.has('build'));
  assert.ok(t.has('login'));
  assert.ok(!t.has('um'));
  assert.ok(!t.has('the'));
});

test('contentTokens sees inside code spans', () => {
  const t = contentTokens('call `fetchUserProfile` now');
  assert.ok(t.has('fetchuserprofile'));
});

// ----------------------------------------------------------------------
// guard: rejects lossy or inventive rewrites
// ----------------------------------------------------------------------
test('accepts a faithful rewrite', () => {
  const pruned = 'build a login page with email and password';
  const out = '## Task\nBuild a login page with email and password.';
  const r = verifyRewrite(pruned, out);
  assert.ok(r.ok, `rejected a good rewrite: ${r.reason} ${JSON.stringify(r)}`);
});

test('rejects a rewrite that drops a requirement', () => {
  const pruned = 'build a login page with email and password and rate limiting';
  const out = '## Task\nBuild a login page with email and password.';
  const r = verifyRewrite(pruned, out);
  assert.ok(!r.ok, 'dropping "rate limiting" must be rejected');
  assert.ok(r.dropped.some((t) => t.includes('limit')), `expected the dropped token, got ${r.dropped}`);
});

test('rejects a rewrite that invents a library', () => {
  const pruned = 'build a login page';
  const out = '## Task\nBuild a login page using Auth0 and bcrypt.';
  const r = verifyRewrite(pruned, out);
  assert.ok(!r.ok, 'inventing Auth0 must be rejected');
  assert.ok(r.invented.length > 0);
});

test('rejects a rewrite that invents a version number', () => {
  const pruned = 'add a search bar';
  const out = 'Add a search bar using React 18.2.1.';
  const r = verifyRewrite(pruned, out);
  assert.ok(!r.ok, 'inventing a version must be rejected');
});

test('rejects a rewrite that invents a URL', () => {
  const pruned = 'call the API';
  const out = 'Call the API at https://api.example.com/v1/users.';
  const r = verifyRewrite(pruned, out);
  assert.ok(!r.ok, 'inventing a URL must be rejected');
});

test('allows structural vocabulary to be added', () => {
  const pruned = 'build a login page';
  const out = '## Task\nBuild a login page.\n\n## Constraints\n- Do not add dependencies.\n\n## Acceptance\n- Page renders.';
  const r = verifyRewrite(pruned, out);
  assert.ok(r.ok, `structural headings must be allowed, got: ${r.reason} ${JSON.stringify(r)}`);
});

test('accepts a compression that drops non-requirement words', () => {
  // Found by the live model run: a correct rewrite of "it needs rate limiting
  // too" dropped "needs" and "too", and the guard rejected the whole thing.
  // Those words carry no requirement, so the rewrite must be accepted.
  const pruned = 'build a login page and it needs rate limiting too';
  const out = '## Task\nBuild a login page.\n\n## Constraints\n- Rate limiting required.';
  const r = verifyRewrite(pruned, out);
  assert.ok(r.ok, `must accept a valid compression, got: ${r.reason} ${JSON.stringify(r)}`);
});

test('still rejects dropping a real requirement', () => {
  // The loosening above must not weaken the core guarantee.
  const pruned = 'build a login page with rate limiting and audit logging';
  const out = '## Task\nBuild a login page with rate limiting.';
  const r = verifyRewrite(pruned, out);
  assert.ok(!r.ok, 'dropping "audit logging" must still be rejected');
  assert.ok(r.dropped.some((t) => t.includes('audit')), `got ${r.dropped}`);
});

test('still rejects dropping a negation', () => {
  const pruned = 'build a login page and do not use external libraries';
  const out = '## Task\nBuild a login page using external libraries.';
  const r = verifyRewrite(pruned, out);
  assert.ok(!r.ok, 'flipping a prohibition must be rejected');
});

test('accepts a hyphenated compound the model joined', () => {
  // Found by the live model run: it wrote "rate-limiting" where the input had
  // "rate limiting", and the guard flagged "-limiting" as an invented CLI flag.
  const pruned = 'build a login page and it needs rate limiting';
  const out = '## Task\nBuild a login page with rate-limiting.';
  const r = verifyRewrite(pruned, out);
  assert.ok(r.ok, `hyphenation is not invention, got: ${r.reason} ${JSON.stringify(r)}`);
});

test('still rejects a genuinely invented CLI flag', () => {
  const pruned = 'build a login page';
  const out = 'Build a login page. Run it with --strict.';
  const r = verifyRewrite(pruned, out);
  assert.ok(!r.ok, 'an invented flag must still be rejected');
});

test('rejects empty output', () => {
  assert.equal(verifyRewrite('build a page', '').ok, false);
  assert.equal(verifyRewrite('build a page', '   ').ok, false);
});

test('selectResult falls back to the safe prune on failure', () => {
  const pruned = 'build a login page with rate limiting';
  const lossy = 'Build a login page.';
  const res = selectResult(pruned, lossy);
  assert.equal(res.verified, false);
  assert.equal(res.text, pruned, 'must fall back to the deterministic result');
});

test('selectResult ships a verified rewrite', () => {
  const pruned = 'build a login page';
  const good = '## Task\nBuild a login page.';
  const res = selectResult(pruned, good);
  assert.equal(res.verified, true);
  assert.equal(res.text, good);
});

test('guard never throws on malformed input', () => {
  assert.doesNotThrow(() => verifyRewrite(null, null));
  assert.doesNotThrow(() => verifyRewrite(undefined, 'x'));
  assert.doesNotThrow(() => selectResult('', ''));
});
