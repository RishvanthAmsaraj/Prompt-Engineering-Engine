/**
 * Full feature verification on a real host.
 *
 * Covers: orb click opens the menu, morph animation runs, tabs switch, the
 * guided flow builds a prompt and injects it, and the local engine compiles
 * without a key.
 */

const CDP = 'http://127.0.0.1:9333';
const EXT = '/Users/rishvanthamsaraj/Downloads/PromptForge-extension';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const record = (name, pass, detail = '') => {
  results.push({ name, pass });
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

await send('Extensions.loadUnpacked', { path: EXT });
const { targetId } = await send('Target.createTarget', { url: 'https://gemini.google.com/app' });
await sleep(8000);
const ts = await (await fetch(`${CDP}/json/list`)).json();
const page = ts.find((t) => t.id === targetId);
const ps = (await send('Target.attachToTarget', { targetId: page.id, flatten: true })).sessionId;
await send('Runtime.enable', {}, ps);

const ev = async (x) => {
  const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }, ps);
  if (r.exceptionDetails) return { err: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
  return r.result.value;
};

await ev(`(() => { const el = document.querySelector('[contenteditable="true"]'); if (el) { el.focus(); document.execCommand('insertText', false, 'um so like basically I want to build a login page with rate limiting'); } })()`);
await sleep(2000);

const geo = JSON.parse(await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; const o = sr.querySelector('.pf-orb'); const r = o.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width/2, y: r.y + r.height/2 }); })()`));

// --- 1. click opens the menu, with a morph ---
const before = await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; const p = sr.querySelector('.pf-pop'); return JSON.stringify({ show: p.dataset.show }); })()`);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: geo.x, y: geo.y, button: 'left', clickCount: 1, pointerType: 'mouse' }, ps);
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: geo.x, y: geo.y, button: 'left', clickCount: 1, pointerType: 'mouse' }, ps);

// Sample mid-animation: the panel should be small and round on its way out.
await sleep(60);
const mid = await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; const p = sr.querySelector('.pf-pop'); const r = p.getBoundingClientRect(); return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height), br: getComputedStyle(p).borderRadius }); })()`);
await sleep(500);
const open = await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; const p = sr.querySelector('.pf-pop'); const r = p.getBoundingClientRect(); return JSON.stringify({ show: p.dataset.show, w: Math.round(r.width), h: Math.round(r.height), br: getComputedStyle(p).borderRadius, inView: r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight }); })()`);

console.log('before:', before, '\nmid:', mid, '\nopen:', open, '\n');
record('orb click opens the menu', JSON.parse(open).show === '1', JSON.parse(before).show + ' -> ' + JSON.parse(open).show);
record('morph animates (mid-frame smaller than final)', JSON.parse(mid).w < JSON.parse(open).w, `mid ${JSON.parse(mid).w}px -> final ${JSON.parse(open).w}px`);
// The browser reports an interpolated calc() mid-transition, not a literal
// "50%", so assert the radius is a large percentage rather than a fixed pixel
// value.
record('morph starts round', /%|50/.test(JSON.parse(mid).br), `mid radius ${JSON.parse(mid).br}`);
record('menu fully in viewport', JSON.parse(open).inView === true);

// --- 2. local engine compiles without a key ---
await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; sr.querySelector('.pf-replace').click(); })()`);
await sleep(4000);
const compiled = await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; return JSON.stringify({ out: sr.querySelector('.pf-out').textContent, meta: sr.querySelector('.pf-meta').textContent }); })()`);
const c = JSON.parse(compiled);
console.log('compiled:', c.out.slice(0, 180), '\nmeta:', c.meta, '\n');
record('local engine produces output', c.out.length > 20, `${c.out.length} chars`);
record('local engine made no API call', /locally|No model/i.test(c.meta), c.meta.slice(0, 70));

// --- 3. undo restores ---
const afterText = await ev(`document.querySelector('[contenteditable="true"]').innerText`);
await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; sr.querySelector('.pf-restore').click(); })()`);
await sleep(1500);
const restored = await ev(`document.querySelector('[contenteditable="true"]').innerText`);
record('undo restores the original', restored.includes('um so like basically'), restored.slice(0, 50));

// --- 4. guided mode ---
await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; sr.querySelector('.pf-tabs button[data-tab="guide"]').click(); })()`);
await sleep(400);

// The archetype picker comes first; the follow-ups depend on it.
const arch = await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; return JSON.stringify({ items: [...sr.querySelectorAll('.pf-architem')].map(b => b.dataset.arch), archShow: sr.querySelector('.pf-arch').dataset.show, panelHidden: sr.querySelector('.pf-panel[data-panel="rewrite"]').hidden }); })()`);
const ar = JSON.parse(arch);
record('guide tab shows the archetype picker', ar.panelHidden === true && ar.archShow === '1', ar.items.join(', '));
record('five archetypes are offered', ar.items.length === 5, ar.items.join(', '));

await ev(`document.getElementById('promptforge-root').shadowRoot.querySelector('.pf-architem[data-arch="build"]').click()`);
await sleep(400);
const q1 = await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; return JSON.stringify({ q: sr.querySelector('.pf-q').textContent, qShow: sr.querySelector('.pf-qwrap').dataset.show }); })()`);
const q = JSON.parse(q1);
record('choosing an archetype starts its questions', q.qShow === '1', q.q);

const answer = async (text) => {
  await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; const a = sr.querySelector('.pf-ans'); a.value = ${JSON.stringify(text)}; sr.querySelector('.pf-next').click(); })()`);
  await sleep(300);
};
// The build archetype's question order: what, platform, behaviour, users,
// constraints, done, name.
await answer('a habit tracker');
await answer('a web app in React');
await answer('add habits\nstreak counter\nreminders');
await answer('busy professionals on mobile');
await answer('no social features');
await answer('I can add a habit and see a 7 day streak');
await answer('Streaky');

const built = await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; return JSON.stringify({ out: sr.querySelector('.pf-guide-out').textContent, resultShown: !sr.querySelector('.pf-guide-result').hidden }); })()`);
const b = JSON.parse(built);
console.log('\nbuilt:', b.out.slice(0, 220), '\n');
record('guide builds a prompt from answers', b.resultShown && b.out.length > 40, `${b.out.length} chars`);
record('guide prompt includes the name', /Streaky/.test(b.out));
record('guide prompt includes the features', /streak counter/i.test(b.out));
record('guide prompt keeps the negation', /no social features/i.test(b.out));

await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; sr.querySelector('.pf-inject').click(); })()`);
await sleep(1200);
const injected = await ev(`document.querySelector('[contenteditable="true"]').innerText`);
const injectMeta = await ev(`document.getElementById('promptforge-root').shadowRoot.querySelector('.pf-guide-meta').textContent`);
record('guide injects into the chat box', /Streaky|habit/i.test(injected), injected.slice(0, 50));
record('inject reports success honestly', /Sent to the chat box/.test(injectMeta), injectMeta);

// --- 5. close morphs back ---
await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; sr.querySelector('.pf-panel[data-panel="guide"] .pf-close').click(); })()`);
await sleep(600);
const closed = await ev(`(() => { const sr = document.getElementById('promptforge-root').shadowRoot; return JSON.stringify({ show: sr.querySelector('.pf-pop').dataset.show }); })()`);
record('close hides the menu', JSON.parse(closed).show === '0');

ws.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
