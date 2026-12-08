/**
 * UI placement verification.
 *
 * The complaint this addresses: the trigger was inside the composer's top-right
 * and the menu opened as a card that covered the text being rewritten. These
 * checks assert the new contract:
 *
 *   - the orb sits ABOVE the send button and outside the composer's box
 *   - the orb does not overlap the composer or the send button
 *   - the menu opens upward and does not cover the composer
 *   - auto-detect resolves the target from the page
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

  const extId = (await send('Extensions.loadUnpacked', { path: EXT_PATH })).id;
  record('extension loads', true, extId);

  const { targetId } = await send('Target.createTarget', { url: HOST });
  await sleep(4000);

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

  // --- geometry ---------------------------------------------------------
  const geo = await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root')?.shadowRoot;
    if (!sr) return null;
    const orb = sr.querySelector('.pf-orb');
    const ta = document.getElementById('ta');
    const send = document.querySelector('.send');
    const oval = document.querySelector('.oval');
    const rect = (n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
    const overlap = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    const o = rect(orb), s = rect(send), t = rect(ta), ov = rect(oval);
    return {
      orb: o, send: s, textarea: t, oval: ov,
      orbVisible: orb.dataset.show === '1',
      orbAboveSend: o.bottom <= s.top + 1,
      orbCenteredOnSend: Math.abs((o.left + o.w / 2) - (s.left + s.w / 2)) < 6,
      orbOverlapsSend: overlap(o, s),
      orbOverlapsTextarea: overlap(o, t),
      orbOverlapsOval: overlap(o, ov),
      orbOutsideOval: o.bottom <= ov.top + 1,
    };
  })()`);

  if (!geo) {
    record('orb rendered', false);
    return finish();
  }

  record('orb is visible', geo.orbVisible);
  record('orb sits above the send button', geo.orbAboveSend, `orb.bottom=${geo.orb.bottom.toFixed(0)} send.top=${geo.send.top.toFixed(0)}`);
  record('orb is horizontally centred on the send button', geo.orbCenteredOnSend,
    `orb.cx=${(geo.orb.left + geo.orb.w / 2).toFixed(0)} send.cx=${(geo.send.left + geo.send.w / 2).toFixed(0)}`);
  record('orb does not overlap the send button', !geo.orbOverlapsSend);
  record('orb does not overlap the text being rewritten', !geo.orbOverlapsTextarea);
  record('orb sits outside the composer oval', geo.orbOutsideOval, `orb.bottom=${geo.orb.bottom.toFixed(0)} oval.top=${geo.oval.top.toFixed(0)}`);

  // --- menu opens upward, not over the composer --------------------------
  await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    sr.querySelector('.pf-orb').click();
  })()`);
  await sleep(700);

  const menu = await evaluate(`(() => {
    const sr = document.getElementById('promptforge-root').shadowRoot;
    const pop = sr.querySelector('.pf-pop');
    const ta = document.getElementById('ta');
    const oval = document.querySelector('.oval');
    const rect = (n) => { const r = n.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
    const overlap = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
    const p = rect(pop), t = rect(ta), ov = rect(oval);
    return {
      shown: pop.dataset.show === '1',
      bottom: p.bottom,
      top: p.top,
      ovalTop: ov.top,
      overlapsTextarea: overlap(p, t),
      overlapsOval: overlap(p, ov),
      aboveOval: p.bottom <= ov.top + 1,
      autoHint: sr.querySelector('.pf-autohint')?.textContent || '',
      profiles: [...sr.querySelector('.pf-profile').options].map(o => o.value),
      selected: sr.querySelector('.pf-profile').value,
    };
  })()`);

  record('menu opens', menu.shown);
  record('menu does not cover the text being rewritten', !menu.overlapsTextarea);
  record('menu does not cover the composer oval', !menu.overlapsOval, `menu.bottom=${menu.bottom?.toFixed?.(0) ?? '?'}`);
  record('menu opens upward above the composer', menu.aboveOval);
  record('auto-detect option exists', menu.profiles.includes('auto'), menu.profiles.join(','));
  record('auto-detect is the default', menu.selected === 'auto', menu.selected);
  record('auto-detect resolved a target from the page', /Gemini/.test(menu.autoHint), menu.autoHint);

  ws.close();
  finish();
}

function finish() {
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('ui test crashed:', err.message);
  process.exit(1);
});
