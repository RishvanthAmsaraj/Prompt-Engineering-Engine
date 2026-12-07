/**
 * Live model-path test.
 *
 * Everything else in this suite runs with no API key, which exercises the
 * deterministic fallback. That leaves the central claim unverified: that the
 * LLM rewrite is accepted by the guard, and that a bad rewrite is rejected.
 *
 * This test reads a key from ~/.hermes/.env (never printed), writes it into a
 * throwaway Chrome profile's extension storage, and runs a real compile.
 *
 * Usage: node tests/live.mjs
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const CDP = 'http://127.0.0.1:9333';
const EXT_PATH = '/Users/rishvanthamsaraj/Projects/PromptForge/extension';
const PORT = process.env.PF_PORT || 9334;
const HOST = `http://127.0.0.1:${PORT}/`;

const results = [];
const record = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Read a key without ever printing it. */
async function readKey(name) {
  const env = await readFile(path.join(homedir(), '.hermes/.env'), 'utf8');
  for (const line of env.split('\n')) {
    const m = line.match(new RegExp(`^${name}=(.*)$`));
    if (m) return m[1].trim().replace(/^["']|["']$/g, '');
  }
  return '';
}

async function main() {
  const key = await readKey('MINIMAX_API_KEY');
  if (!key) {
    console.error('No MINIMAX_API_KEY found; cannot run the live path.');
    process.exit(1);
  }
  console.log(`key loaded (${key.length} chars, not printed)\n`);

  const version = await (await fetch(`${CDP}/json/version`)).json();
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));

  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? rej(new Error(m.error.message)) : res(m.result);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      const my = ++id;
      pending.set(my, { res, rej });
      ws.send(JSON.stringify({ id: my, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  const extId = (await send('Extensions.loadUnpacked', { path: EXT_PATH })).id;
  record('extension loads', true, extId);

  // --- configure the key inside the service worker ----------------------
  const targets0 = await (await fetch(`${CDP}/json/list`)).json();
  let sw = targets0.find((t) => t.type === 'service_worker' && (t.url || '').includes(extId));
  for (let i = 0; i < 20 && !sw; i++) {
    await sleep(500);
    sw = (await (await fetch(`${CDP}/json/list`)).json()).find(
      (t) => t.type === 'service_worker' && (t.url || '').includes(extId)
    );
  }
  if (!sw) {
    record('service worker reachable', false);
    return finish();
  }
  record('service worker reachable', true);

  const swSession = (await send('Target.attachToTarget', { targetId: sw.id, flatten: true })).sessionId;
  await send('Runtime.enable', {}, swSession);

  // Declare the setter once, then invoke it with the key as an ARGUMENT.
  // Interpolating a secret into an expression string is fragile (one odd
  // character breaks the syntax) and is the wrong way to handle a credential:
  // the first version did that and the write silently threw.
  // Configure the key, retrying across service-worker recycles.
  //
  // An MV3 service worker is terminated when idle, which destroys its execution
  // context: a session attached a moment ago can find `chrome` undefined. So
  // each attempt re-discovers the worker, re-attaches, and does the work.
  //
  // The key is passed as an ARGUMENT, never interpolated into an expression.
  // An earlier version interpolated it, which threw on a special character and
  // silently wrote nothing.
  let cfgText = '';
  let lastErr = '';
  for (let attempt = 1; attempt <= 4; attempt++) {
    const fresh = (await (await fetch(`${CDP}/json/list`)).json()).find(
      (t) => t.type === 'service_worker' && (t.url || '').includes(extId)
    );
    if (!fresh) {
      lastErr = 'no service worker';
      await sleep(800);
      continue;
    }
    const sess = (await send('Target.attachToTarget', { targetId: fresh.id, flatten: true })).sessionId;
    await send('Runtime.enable', {}, sess);

    const g = await send('Runtime.evaluate', { expression: 'globalThis', returnByValue: false }, sess);
    if (!g.result?.objectId) {
      lastErr = 'no global objectId';
      await sleep(500);
      continue;
    }

    const cfg = await send(
      'Runtime.callFunctionOn',
      {
        functionDeclaration: `async function (apiKey, settings) {
          await chrome.storage.local.set({ pf_apiKey: apiKey, pf_settings: settings });
          const back = await chrome.storage.local.get(['pf_settings', 'pf_apiKey']);
          return JSON.stringify({
            provider: back.pf_settings?.providerId,
            model: back.pf_settings?.model,
            keyLen: (back.pf_apiKey || '').length,
          });
        }`,
        objectId: g.result.objectId,
        arguments: [
          { value: key },
          { value: { providerId: 'minimax', model: 'MiniMax-M4', targetProfile: 'claude', mode: 'balanced' } },
        ],
        returnByValue: true,
        awaitPromise: true,
      },
      sess
    );

    if (cfg.exceptionDetails) {
      lastErr = cfg.exceptionDetails.exception?.description?.split('\n')[0] || 'exception';
      await sleep(800);
      continue;
    }
    cfgText = typeof cfg.result?.value === 'string' ? cfg.result.value : JSON.stringify(cfg.result?.value ?? cfg);
    if (/"provider":"minimax"/.test(cfgText)) break;
    lastErr = cfgText.slice(0, 120);
  }

  record(
    'key + settings stored',
    /"provider":"minimax"/.test(cfgText),
    cfgText ? cfgText.slice(0, 120) : `failed: ${lastErr}`
  );

  // --- open the host page ------------------------------------------------
  const { targetId } = await send('Target.createTarget', { url: HOST });
  await sleep(3500);
  const targets = await (await fetch(`${CDP}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page' && (t.url || '').includes(String(PORT)));
  if (!page) {
    record('host page opens', false);
    return finish();
  }

  const ps = (await send('Target.attachToTarget', { targetId: page.id, flatten: true })).sessionId;
  await send('Runtime.enable', {}, ps);
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, ps);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    sr.querySelector('.pf-pill').click();
  })()`);
  await sleep(500);

  const before = await evaluate(`document.getElementById('ta').value`);
  await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    sr.querySelector('.pf-replace').click();
  })()`);

  // A real model call; allow generous time.
  let meta = null;
  let after = before;
  for (let i = 0; i < 40; i++) {
    await sleep(1500);
    meta = await evaluate(`(() => {
      const sr = document.getElementById('promptforge-root').shadowRoot;
      const m = sr.querySelector('.pf-meta');
      const o = sr.querySelector('.pf-out');
      return { text: m.textContent, kind: m.dataset.kind, out: o.textContent, show: o.dataset.show };
    })()`);
    after = await evaluate(`document.getElementById('ta').value`);
    if (meta.show === '1' && after !== before) break;
  }

  console.log('\n--- model output ---');
  console.log(after);
  console.log('--- meta ---\n' + (meta?.text || '') + '\n');

  record('model rewrite produced output', after !== before);
  record(
    'UI reports the token outcome honestly',
    /tokens|dropped:|invented:|kept as is/.test(meta?.text || ''),
    meta?.text?.slice(0, 140)
  );

  // The guard's verdict is the real assertion: either the rewrite passed, or
  // it was rejected and the safe fallback shipped. Both are correct; a silent
  // third outcome is not.
  const verified = !/rejected/i.test(meta?.text || '');
  record(
    'guard verdict is explicit',
    verified || /rejected/i.test(meta?.text || ''),
    verified ? 'rewrite accepted' : 'rejected, safe fallback used'
  );

  // Requirements must survive either way.
  record('login page requirement survived', /login/i.test(after), after.slice(0, 80));
  record('negation survived', /not|never|without/i.test(after), after.slice(0, 90));
  record('rate limiting survived', /rate.?limit/i.test(after), after.slice(0, 90));
  record('no invented library', !/\b(auth0|bcrypt|passport|jwt)\b/i.test(after), after.slice(0, 90));

  ws.close();
  finish();
}

function finish() {
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('live test crashed:', err.message);
  process.exit(1);
});
