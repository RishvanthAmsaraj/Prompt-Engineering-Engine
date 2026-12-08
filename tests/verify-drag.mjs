/**
 * Verify dragging: move the orb, confirm it follows, stays clamped, and the
 * new position survives a reload.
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

const extId = (await send('Extensions.loadUnpacked', { path: EXT_PATH })).id;

// Clear any saved orb position, or a previous run's clamped (0,0) leaves the
// orb in a corner with no room to drag into.
const sw = (await (await fetch(`${CDP}/json/list`)).json()).find(
  (t) => t.type === 'service_worker' && (t.url || '').includes(extId)
);
if (sw) {
  const sws = (await send('Target.attachToTarget', { targetId: sw.id, flatten: true })).sessionId;
  await send('Runtime.enable', {}, sws);
  await send(
    'Runtime.evaluate',
    { expression: `chrome.storage.local.remove(['pf_orbPos']).then(() => 'cleared')`, returnByValue: true, awaitPromise: true },
    sws
  );
  console.log('cleared saved orb position');
}

const open = async (url) => {
  const { targetId } = await send('Target.createTarget', { url });
  await sleep(7000);
  const ts = await (await fetch(`${CDP}/json/list`)).json();
  const page = ts.find((t) => t.id === targetId);
  const ps = (await send('Target.attachToTarget', { targetId: page.id, flatten: true })).sessionId;
  await send('Runtime.enable', {}, ps);
  return {
    targetId,
    evalJs: async (expression) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, ps);
      if (r.exceptionDetails) return { error: r.exceptionDetails.exception?.description };
      return r.result.value;
    },
  };
};

const url = 'https://gemini.google.com/app';
let page = await open(url);

await page.evalJs(`(() => {
  const el = document.querySelector('[contenteditable="true"], [role="textbox"]');
  if (el) { el.focus(); document.execCommand('insertText', false, 'um uh build a login page'); }
})()`);
await sleep(2000);

const read = () =>
  page.evalJs(`(() => {
    const sr = document.getElementById('promptforge-root')?.shadowRoot;
    const orb = sr?.querySelector('.pf-orb');
    if (!orb) return JSON.stringify({ present: false });
    const r = orb.getBoundingClientRect();
    return JSON.stringify({ present: true, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) });
  })()`);

const before = JSON.parse(await read());
console.log('before drag:', JSON.stringify(before));

// Drag toward the viewport centre. Targeting a fixed delta fails when a
// previous run left the orb clamped in a corner with no room in that
// direction; aiming at the centre always has room.
const drag = await page.evalJs(`(() => {
  const sr = document.getElementById('promptforge-root').shadowRoot;
  const orb = sr.querySelector('.pf-orb');
  const r = orb.getBoundingClientRect();
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  const tx = window.innerWidth / 2, ty = window.innerHeight / 2;
  const ev = (type, x, y) => orb.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX: x, clientY: y,
  }));
  ev('pointerdown', cx, cy);
  ev('pointermove', (cx + tx) / 2, (cy + ty) / 2);
  ev('pointermove', tx, ty);
  ev('pointerup', tx, ty);
  const n = orb.getBoundingClientRect();
  return JSON.stringify({ x: Math.round(n.x), y: Math.round(n.y) });
})()`);
const after = JSON.parse(drag);
console.log('after drag: ', JSON.stringify(after));

const moved = Math.hypot(after.x - before.x, after.y - before.y);
record('orb moved when dragged', moved > 100, `moved ${Math.round(moved)}px`);
record('drag did not open the menu', await page.evalJs(`(() => {
  const sr = document.getElementById('promptforge-root').shadowRoot;
  return sr.querySelector('.pf-pop').dataset.show === '0';
})()`));

// Drag far off-screen: must clamp.
const clamped = await page.evalJs(`(() => {
  const sr = document.getElementById('promptforge-root').shadowRoot;
  const orb = sr.querySelector('.pf-orb');
  const r = orb.getBoundingClientRect();
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  const ev = (type, x, y) => orb.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, button: 0, pointerId: 2, clientX: x, clientY: y,
  }));
  ev('pointerdown', cx, cy);
  ev('pointermove', -5000, -5000);
  ev('pointerup', -5000, -5000);
  const n = orb.getBoundingClientRect();
  return JSON.stringify({ x: Math.round(n.x), y: Math.round(n.y), vw: innerWidth, vh: innerHeight });
})()`);
const c = JSON.parse(clamped);
record('drag off-screen clamps to the viewport', c.x >= 0 && c.y >= 0, `x=${c.x} y=${c.y}`);

// Persistence. The drag above ended at (0,0) after clamping, and onEnd wrote
// that to storage, so a reload must restore exactly (0,0) rather than the
// default bottom-right corner.
//
// An earlier version of this test called chrome.storage.local.set from the
// page's main world, where chrome.storage does not exist; the failure was
// swallowed and the assertion checked a position that was never stored.
await send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
page = await open(url);
await page.evalJs(`(() => {
  const el = document.querySelector('[contenteditable="true"], [role="textbox"]');
  if (el) { el.focus(); document.execCommand('insertText', false, 'um uh build a login page'); }
})()`);
await sleep(2500);
const reloaded = JSON.parse(await read());
console.log('after reload:', JSON.stringify(reloaded));
record('position survives a page reload', reloaded.x === c.x && reloaded.y === c.y,
  `x=${reloaded.x} y=${reloaded.y} (expected ${c.x},${c.y} from the last drag, not the default corner)`);
record('reload did not reset to the default corner', !(reloaded.x > 1100 && reloaded.y > 600),
  `x=${reloaded.x} y=${reloaded.y}`);

ws.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
