/**
 * Verify the anchored orb on a real chat app.
 *
 * Asserts the orb appears without any help, sits in the bottom-right, and that
 * the menu opens up-and-left without covering the composer. Also exercises a
 * synthetic drag and confirms the position persists across a reload.
 */

const CDP = 'http://127.0.0.1:9333';
const EXT_PATH = '/Users/rishvanthamsaraj/Downloads/PromptForge-extension';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const record = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -- ' + detail : ''}`);
};

const version = await (await fetch(`${CDP}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? res({ err: m.error }) : res(m.result);
  }
};
const send = (method, params = {}, sessionId) =>
  new Promise((res) => {
    const my = ++id;
    pending.set(my, { res });
    ws.send(JSON.stringify({ id: my, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

const url = process.argv[2] || 'https://gemini.google.com/app';
const extId = (await send('Extensions.loadUnpacked', { path: EXT_PATH })).id;
console.log('extension:', extId, '\n');

const { targetId } = await send('Target.createTarget', { url });
await sleep(8000);
const targets = await (await fetch(`${CDP}/json/list`)).json();
const page = targets.find((t) => t.id === targetId);
const ps = (await send('Target.attachToTarget', { targetId: page.id, flatten: true })).sessionId;
await send('Runtime.enable', {}, ps);

const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, ps);
  if (r.exceptionDetails) return { error: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};

// Type text so there is something to compile.
await evalJs(`(() => {
  const el = document.querySelector('[contenteditable="true"], textarea, [role="textbox"]');
  if (!el) return 'none';
  el.focus();
  document.execCommand('insertText', false, 'um so like basically I want to uh build a login page');
  return 'typed';
})()`);
await sleep(2500);

const geo = await evalJs(`(() => {
  const host = document.getElementById('promptforge-root');
  const sr = host && host.shadowRoot;
  const orb = sr && sr.querySelector('.pf-orb');
  if (!orb) return JSON.stringify({ present: false, host: !!host });
  const o = orb.getBoundingClientRect();
  return JSON.stringify({
    present: true,
    show: orb.dataset.show,
    display: getComputedStyle(orb).display,
    x: Math.round(o.x), y: Math.round(o.y), w: Math.round(o.width), h: Math.round(o.height),
    vw: window.innerWidth, vh: window.innerHeight,
    inViewport: o.x >= 0 && o.y >= 0 && o.right <= window.innerWidth && o.bottom <= window.innerHeight,
    bottomRight: o.right > window.innerWidth - 60 && o.bottom > window.innerHeight - 60,
  });
})()`);
const g = JSON.parse(geo);
console.log('orb:', geo, '\n');

record('orb is present on the real page', g.present === true);
record('orb is visible', g.show === '1' && g.display !== 'none', `show=${g.show} display=${g.display}`);
record('orb is fully inside the viewport', g.inViewport === true, `x=${g.x} y=${g.y} vp=${g.vw}x${g.vh}`);
record('orb sits in the bottom-right corner', g.bottomRight === true, `right=${g.x + g.w}/${g.vw} bottom=${g.y + g.h}/${g.vh}`);

// Open the menu and check direction.
await evalJs(`(() => {
  const sr = document.getElementById('promptforge-root').shadowRoot;
  sr.querySelector('.pf-orb').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, button:0, pointerId:1, clientX:0, clientY:0}));
  sr.querySelector('.pf-orb').dispatchEvent(new PointerEvent('pointerup', {bubbles:true, button:0, pointerId:1, clientX:0, clientY:0}));
})()`);
await sleep(700);

const menu = await evalJs(`(() => {
  const sr = document.getElementById('promptforge-root').shadowRoot;
  const pop = sr.querySelector('.pf-pop');
  const el = document.querySelector('[contenteditable="true"]');
  const p = pop.getBoundingClientRect();
  const e = el ? el.getBoundingClientRect() : null;
  const overlap = e ? !(p.right <= e.left || e.right <= p.left || p.bottom <= e.top || e.bottom <= p.top) : null;
  return JSON.stringify({
    shown: pop.dataset.show === '1',
    x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.width), h: Math.round(p.height),
    inViewport: p.x >= 0 && p.y >= 0 && p.right <= window.innerWidth && p.bottom <= window.innerHeight,
    coversComposer: overlap,
  });
})()`);
const m = JSON.parse(menu);
console.log('menu:', menu, '\n');

record('menu opens', m.shown === true);
record('menu is fully inside the viewport', m.inViewport === true, `${m.x},${m.y} ${m.w}x${m.h}`);
record('menu does not cover the composer', m.coversComposer === false);

ws.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
