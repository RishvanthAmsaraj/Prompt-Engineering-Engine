/**
 * Real-extension end-to-end test.
 *
 * Loads the unpacked extension via the CDP Extensions domain (Chrome 137+
 * removed the --load-extension flag), opens a host page over HTTP, and drives
 * the real content script: pill, popover, in-place replace, and undo.
 *
 * No API key is configured, so the model call fails on purpose. That is the
 * path that matters most: the local prune must still improve the text, and the
 * UI must say what happened rather than silently doing nothing.
 *
 * Prerequisite: a Chrome with --remote-debugging-port=9333 and
 * --enable-unsafe-extension-debugging, plus an HTTP server on 9334 serving
 * tests/fixtures/host.html. See docs/TESTING.md.
 *
 * Usage: node tests/e2e.mjs
 */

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

async function main() {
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

  let extId;
  try {
    extId = (await send('Extensions.loadUnpacked', { path: EXT_PATH })).id;
    record('extension loads', true, extId);
  } catch (err) {
    record('extension loads', false, err.message);
    return finish();
  }

  const { targetId } = await send('Target.createTarget', { url: HOST });
  await sleep(3500);

  const targets = await (await fetch(`${CDP}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page' && (t.url || '').includes(String(PORT)));
  if (!page) {
    record('host page opens', false);
    return finish();
  }
  record('host page opens', true);

  const { sessionId } = await send('Target.attachToTarget', { targetId: page.id, flatten: true });
  await send('Runtime.enable', {}, sessionId);

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result.value;
  };

  // --- injection -------------------------------------------------------
  const injected = await evaluate(`!!document.getElementById('promptforge-root')?.shadowRoot`);
  record('content script injects a shadow host', injected);
  if (!injected) return finish();

  // --- pill appears for pre-existing text (the lazy-UI bug) -------------
  const pill0 = await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    return { show: sr.querySelector('.pf-pill').dataset.show };
  })()`);
  record('pill appears for a composer that already has text', pill0.show === '1', JSON.stringify(pill0));

  // --- popover ---------------------------------------------------------
  await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    sr.querySelector('.pf-pill').click();
  })()`);
  await sleep(600);

  const pop = await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    return {
      show: sr.querySelector('.pf-pop').dataset.show,
      profiles: [...sr.querySelector('.pf-profile').options].map(o => o.value),
      modes: [...sr.querySelectorAll('.pf-modes button')].map(b => b.dataset.mode),
    };
  })()`);
  record('popover opens', pop.show === '1');
  record('profile selector populated', pop.profiles.length >= 5, pop.profiles.join(','));
  record('mode buttons present', pop.modes.join(',') === 'speed,balanced,quality', pop.modes.join(','));

  // --- rewrite (no API key: fallback path) ------------------------------
  const before = await evaluate(`document.getElementById('ta').value`);
  await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    sr.querySelector('.pf-replace').click();
  })()`);
  await sleep(5000);

  const after = await evaluate(`document.getElementById('ta').value`);
  const meta = await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    const m = sr.querySelector('.pf-meta');
    return { text: m.textContent, kind: m.dataset.kind, undo: !sr.querySelector('.pf-restore').disabled };
  })()`);

  record('text was replaced in place', after !== before);
  record('filler removed', !/\b(um|uh|basically)\b/i.test(after), after.slice(0, 70));
  record('negation preserved', /\bnot\b/i.test(after), after.slice(0, 90));
  record('requirement preserved (rate limiting)', /rate limiting/i.test(after), after.slice(0, 90));
  record('requirement preserved (login page)', /login page/i.test(after));
  record('undo enabled after replace', meta.undo);
  record('UI explains the fallback', meta.text.length > 0, `${meta.kind || 'plain'}: ${meta.text.slice(0, 80)}`);

  // --- undo ------------------------------------------------------------
  await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    sr.querySelector('.pf-restore').click();
  })()`);
  await sleep(700);
  const restored = await evaluate(`document.getElementById('ta').value`);
  record('undo restores the exact original', restored === before, restored === before ? 'byte-identical' : restored.slice(0, 60));

  // --- contenteditable --------------------------------------------------
  const ceText = await evaluate(`document.getElementById('ce').innerText`);
  record('contenteditable readable', /CSV export/i.test(ceText), ceText.slice(0, 50));

  // --- no global pollution ---------------------------------------------
  const leaked = await evaluate(`['state','ui','runCompile','adapterFor','findComposer'].filter(k => k in window)`);
  record('no globals leaked into the page', leaked.length === 0, leaked.join(','));

  ws.close();
  finish();
}

function finish() {
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('e2e crashed:', err.message);
  process.exit(1);
});
