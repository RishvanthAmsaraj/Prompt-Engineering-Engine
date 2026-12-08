/**
 * Diagnose: why does clicking the orb do nothing?
 *
 * Captures console errors and exceptions from the page, then clicks the orb
 * and reports whether the menu opened.
 */

const CDP = 'http://127.0.0.1:9333';
const EXT = '/Users/rishvanthamsaraj/Downloads/PromptForge-extension';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const version = await (await fetch(`${CDP}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
const events = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? res({ err: m.error }) : res(m.result);
  } else if (m.method) {
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      events.push('EXCEPTION: ' + (d.exception?.description || d.text) + ' @' + (d.url || '').split('/').pop() + ':' + d.lineNumber);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      events.push('CONSOLE.ERROR: ' + m.params.args.map((a) => a.value || a.description).join(' '));
    }
  }
};
const send = (method, params = {}, sessionId) =>
  new Promise((res) => {
    const my = ++id;
    pending.set(my, { res });
    ws.send(JSON.stringify({ id: my, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

await send('Extensions.loadUnpacked', { path: EXT });
const { targetId } = await send('Target.createTarget', { url: 'https://gemini.google.com/app' });
await sleep(8000);
const ts = await (await fetch(`${CDP}/json/list`)).json();
const page = ts.find((t) => t.id === targetId);
const ps = (await send('Target.attachToTarget', { targetId: page.id, flatten: true })).sessionId;
await send('Runtime.enable', {}, ps);
await send('Log.enable', {}, ps).catch(() => {});

const ev = async (x) => {
  const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }, ps);
  if (r.exceptionDetails) return { err: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};

console.log('=== typing ===');
await ev(`(() => { const el = document.querySelector('[contenteditable="true"]'); if (el) { el.focus(); document.execCommand('insertText', false, 'um so like I want to build a login page'); } return !!el; })()`);
await sleep(2000);

console.log('=== orb state ===');
console.log(await ev(`(() => {
  const host = document.getElementById('promptforge-root');
  const sr = host && host.shadowRoot;
  const orb = sr && sr.querySelector('.pf-orb');
  if (!orb) return JSON.stringify({ host: !!host, orb: false });
  const r = orb.getBoundingClientRect();
  return JSON.stringify({ orb: true, show: orb.dataset.show, display: getComputedStyle(orb).display, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width)] });
})()`));

console.log('\n=== clicking orb (real pointer events) ===');
const clicked = await ev(`(() => {
  const sr = document.getElementById('promptforge-root').shadowRoot;
  const orb = sr.querySelector('.pf-orb');
  const r = orb.getBoundingClientRect();
  const cx = r.x + r.width/2, cy = r.y + r.height/2;
  const f = (t,x,y) => orb.dispatchEvent(new PointerEvent(t, { bubbles:true, cancelable:true, button:0, pointerId:1, clientX:x, clientY:y, isPrimary:true }));
  f('pointerdown', cx, cy);
  f('pointerup', cx, cy);
  return 'dispatched';
})()`);
console.log('  ', clicked);
await sleep(1000);

console.log('\n=== menu state after click ===');
console.log(await ev(`(() => {
  const sr = document.getElementById('promptforge-root').shadowRoot;
  const pop = sr.querySelector('.pf-pop');
  const o = sr.querySelector('.pf-out');
  return JSON.stringify({ popShow: pop.dataset.show, popDisplay: getComputedStyle(pop).display, outShow: o ? o.dataset.show : null, meta: sr.querySelector('.pf-meta')?.textContent });
})()`));

console.log('\n=== errors captured ===');
console.log(events.length ? events.join('\n') : '(none)');

ws.close();
