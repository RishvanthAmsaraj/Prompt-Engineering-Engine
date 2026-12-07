/**
 * Desktop CLI tests.
 *
 * The desktop surface shares the compiler with the extension, so these focus on
 * what is genuinely desktop-specific: clipboard portability, config resolution
 * that must never persist a key, and the local-only path that works with no
 * network at all.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, 'desktop', 'cli.mjs');

/** Run the CLI and return {stdout, stderr, code}. Never throws on non-zero. */
async function pfc(args, env = {}) {
  try {
    const { stdout, stderr } = await run(process.execPath, [cli, ...args], {
      env: { ...process.env, ...env },
      cwd: root,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { stdout, stderr, code: 0 };
  } catch (err) {
    return { stdout: err.stdout || '', stderr: err.stderr || '', code: err.code ?? 1 };
  }
}

const RAMBLE =
  'um so like basically I want to uh build a login page with email and password, ' +
  'and it should not use any external libraries, and like it needs rate limiting too';

// ----------------------------------------------------------------------
// local-only path: no key, no network, must still improve the text
// ----------------------------------------------------------------------
test('--local strips filler with no model call', async () => {
  const r = await pfc(['--local', '--text', RAMBLE]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!/\b(um|uh|basically)\b/i.test(r.stdout), `filler survived: ${r.stdout}`);
  assert.match(r.stdout, /login page/i);
  assert.match(r.stdout, /rate limiting/i);
});

test('--local preserves negations', async () => {
  const r = await pfc(['--local', '--text', RAMBLE]);
  assert.match(r.stdout, /\bnot\b/i, 'a prohibition must survive');
});

test('--local preserves technical identifiers', async () => {
  const r = await pfc(['--local', '--text', 'um use React 18.2.1 with ./src/index.ts and --strict']);
  assert.match(r.stdout, /18\.2\.1/);
  assert.match(r.stdout, /\.\/src\/index\.ts/);
  assert.match(r.stdout, /--strict/);
});

test('--local works with no API key in the environment', async () => {
  const r = await pfc(['--local', '--text', RAMBLE], {
    PF_API_KEY: '',
    MINIMAX_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    OPENAI_API_KEY: '',
    GEMINI_API_KEY: '',
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /login page/i);
});

test('missing key falls back to the local prune and says so', async () => {
  const r = await pfc(['--text', RAMBLE], {
    PF_API_KEY: '',
    MINIMAX_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    OPENAI_API_KEY: '',
    GEMINI_API_KEY: '',
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /No API key/i, 'must explain why no model was used');
  assert.match(r.stdout, /login page/i, 'must still deliver a usable result');
});

test('reports the token delta', async () => {
  const r = await pfc(['--local', '--text', RAMBLE]);
  assert.match(r.stderr, /tokens/, 'the delta must be reported');
});

// ----------------------------------------------------------------------
// input handling
// ----------------------------------------------------------------------
test('empty input exits 1 with a message', async () => {
  const r = await pfc(['--local', '--text', '   ']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Nothing to rewrite/i);
});

test('all-filler input is rejected, not sent empty', async () => {
  const r = await pfc(['--local', '--text', 'um uh like you know']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /all filler/i);
});

test('unknown profile exits 2', async () => {
  const r = await pfc(['--local', '--profile', 'nonsense', '--text', RAMBLE]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /unknown profile/i);
});

test('unknown mode exits 2', async () => {
  const r = await pfc(['--local', '--mode', 'nonsense', '--text', RAMBLE]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /unknown mode/i);
});

test('--stdin reads piped input', async () => {
  // execFile has no `input` option, so spawn and write to stdin directly.
  const { spawn } = await import('node:child_process');
  const out = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, '--local', '--stdin'], { cwd: root });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ stdout, stderr, code }));
    child.stdin.write(RAMBLE);
    child.stdin.end();
  });

  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /login page/i, 'piped input must be compiled');
  assert.ok(!/\bum\b/i.test(out.stdout), `filler survived: ${out.stdout}`);
});

test('--json emits parseable output with the guard verdict', async () => {
  const r = await pfc(['--local', '--json', '--text', RAMBLE]);
  assert.equal(r.code, 0, r.stderr);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(typeof parsed.text, 'string');
  assert.equal(typeof parsed.verified, 'boolean');
  assert.equal(typeof parsed.tokens.before, 'number');
  assert.equal(typeof parsed.tokens.after, 'number');
});

// ----------------------------------------------------------------------
// config
// ----------------------------------------------------------------------
test('--config reports settings and key presence without printing a key', async () => {
  const r = await pfc(['--config'], { PF_API_KEY: 'super-secret-value-do-not-print' });
  assert.equal(r.code, 0, r.stderr);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.apiKeyPresent, true);
  assert.equal(parsed.apiKeySource, 'PF_API_KEY');
  assert.ok(!r.stdout.includes('super-secret-value-do-not-print'), 'the key must never be echoed');
});

test('--config reports a missing key honestly', async () => {
  const r = await pfc(['--config'], {
    PF_API_KEY: '',
    MINIMAX_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    OPENAI_API_KEY: '',
    GEMINI_API_KEY: '',
  });
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.apiKeyPresent, false);
  assert.equal(parsed.apiKeySource, 'none');
});

test('--config names the clipboard tool for this platform', async () => {
  const r = await pfc(['--config']);
  const parsed = JSON.parse(r.stdout);
  assert.equal(typeof parsed.clipboard, 'string');
  assert.ok(parsed.clipboard.length > 0);
});

// ----------------------------------------------------------------------
// help
// ----------------------------------------------------------------------
test('--help documents every flag and exits 0', async () => {
  const r = await pfc(['--help']);
  assert.equal(r.code, 0);
  for (const flag of ['--local', '--profile', '--mode', '--json', '--serve', '--stdin', '--config']) {
    assert.ok(r.stdout.includes(flag), `help must mention ${flag}`);
  }
});
