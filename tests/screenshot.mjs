/**
 * Screenshot the UI state for visual confirmation.
 * Numbers passing is not the same as it looking right.
 */
const CDP = 'http://127.0.0.1:9333';
const PORT = process.env.PF_PORT || 9334;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const targets = await (await fetch(`${CDP}/json/list`)).json();
const page = targets.find((t) => t.type === 'page' && (t.url || '').includes(String(PORT)));
if (!page) {
  console.error('no host page');
  process.exit(1);
}
const ps = (await send('Target.attachToTarget', { targetId: page.id, flatten: true })).sessionId;
await send('Runtime.enable', {}, ps);
await send('Page.enable', {}, ps);

const shot = async (label) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, ps);
  const path = `/tmp/pf-${label}.png`;
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path, Buffer.from(r.data, 'base64'));
  console.log(`${label}: ${path}`);
};

await sleep(500);
await shot('1-closed');

// Open the menu.
await send(
  'Runtime.evaluate',
  {
    expression: `(() => {
      const sr = document.getElementById('promptforge-root').shadowRoot;
      sr.querySelector('.pf-orb').click();
    })()`,
    returnByValue: true,
  },
  ps
);
await sleep(800);
await shot('2-open');

ws.close();
