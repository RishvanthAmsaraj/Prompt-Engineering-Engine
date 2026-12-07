/**
 * Content script: floating trigger, popover, and in-place replacement.
 *
 * Deliberately small and non-intrusive. The brief asks for a lightweight pill
 * that appears when there is something to rewrite, so nothing is injected into
 * the host page's DOM tree beyond a single shadow-root host. Styles live inside
 * that shadow root, so a host page's CSS cannot leak in and ours cannot leak
 * out.
 *
 * Undo is a first-class action, not an afterthought: the exact original string
 * is captured before any write, and Restore uses the same code path as Replace.
 */

import { adapterFor, findComposer } from './adapters.js';
import { PROFILES, PROFILE_ORDER } from '../compiler/profiles.js';

const HOST_ID = 'promptforge-root';
const MIN_CHARS = 12; // below this there is nothing worth a model call

/** State for the current target element. */
let state = {
  el: null,
  adapter: null,
  original: '',
  result: null,
  busy: false,
};

/** The shadow-root host element, created lazily. */
let host = null;
let ui = null;

// ----------------------------------------------------------------------
// Shadow DOM setup
// ----------------------------------------------------------------------
function ensureUi() {
  if (host && document.contains(host)) return ui;

  host = document.createElement('div');
  host.id = HOST_ID;
  // The host itself must be inert: zero size, no pointer events, so it never
  // intercepts a click meant for the page.
  host.style.cssText = 'position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0;';
  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      .pf-pill, .pf-pop {
        font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #e8edf5; box-sizing: border-box;
      }
      .pf-pill {
        position: fixed; display: none; align-items: center; gap: 6px;
        padding: 5px 10px; border-radius: 999px; cursor: pointer;
        background: rgba(16, 20, 30, 0.92); border: 1px solid rgba(120, 150, 200, 0.28);
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35); user-select: none;
        transition: border-color 120ms ease, transform 120ms ease;
      }
      .pf-pill:hover { border-color: #5ad1ff; transform: translateY(-1px); }
      .pf-pill[data-show="1"] { display: inline-flex; }
      .pf-pill[data-busy="1"] { opacity: 0.7; cursor: progress; }
      .pf-dot { width: 7px; height: 7px; border-radius: 50%; background: #5ad1ff; }
      .pf-pill[data-busy="1"] .pf-dot { animation: pf-pulse 1s ease-in-out infinite; }
      @keyframes pf-pulse { 50% { opacity: 0.25; } }

      .pf-pop {
        position: fixed; display: none; width: 340px; max-width: calc(100vw - 24px);
        padding: 12px; border-radius: 12px;
        background: rgba(14, 18, 27, 0.97); border: 1px solid rgba(120, 150, 200, 0.3);
        box-shadow: 0 12px 34px rgba(0, 0, 0, 0.5);
      }
      .pf-pop[data-show="1"] { display: block; }
      .pf-row { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
      .pf-label { font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: #8b9bb4; }
      select, button {
        font: inherit; color: inherit; background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(120, 150, 200, 0.28); border-radius: 8px; padding: 5px 8px;
      }
      select { flex: 1; min-width: 0; }
      button { cursor: pointer; }
      button:hover:not(:disabled) { border-color: #5ad1ff; }
      button:disabled { opacity: 0.5; cursor: default; }
      .pf-primary { background: #5ad1ff; color: #04121b; border-color: #5ad1ff; font-weight: 600; }
      .pf-modes { display: flex; gap: 4px; }
      .pf-modes button { flex: 1; }
      .pf-modes button[aria-pressed="true"] { border-color: #5ad1ff; background: rgba(90, 209, 255, 0.18); }
      .pf-out {
        max-height: 190px; overflow: auto; margin: 8px 0; padding: 8px;
        border-radius: 8px; background: rgba(0, 0, 0, 0.35); white-space: pre-wrap;
        overflow-wrap: anywhere; font-size: 12.5px; display: none;
      }
      .pf-out[data-show="1"] { display: block; }
      .pf-meta { font-size: 11.5px; color: #8b9bb4; min-height: 16px; margin-bottom: 8px; }
      .pf-meta[data-kind="warn"] { color: #ffb86b; }
      .pf-meta[data-kind="err"] { color: #ff7b7b; }
      .pf-meta[data-kind="ok"] { color: #5fe0a8; }
      .pf-actions { display: flex; gap: 6px; }
      .pf-actions button { flex: 1; }
    </style>

    <div class="pf-pill" data-show="0" role="button" tabindex="0" title="Compile this prompt (Alt+P)">
      <span class="pf-dot"></span><span class="pf-pill-text">Compile</span>
    </div>

    <div class="pf-pop" data-show="0" role="dialog" aria-label="PromptForge">
      <div class="pf-row">
        <span class="pf-label">Target</span>
        <select class="pf-profile"></select>
      </div>
      <div class="pf-row">
        <span class="pf-label">Mode</span>
        <div class="pf-modes">
          <button type="button" data-mode="speed">Speed</button>
          <button type="button" data-mode="balanced">Balanced</button>
          <button type="button" data-mode="quality">Quality</button>
        </div>
      </div>
      <div class="pf-out"></div>
      <div class="pf-meta"></div>
      <div class="pf-actions">
        <button type="button" class="pf-primary pf-replace">Rewrite &amp; Replace</button>
        <button type="button" class="pf-restore" disabled>Undo</button>
        <button type="button" class="pf-close">Close</button>
      </div>
    </div>
  `;

  (document.documentElement || document.body).appendChild(host);

  ui = {
    pill: shadow.querySelector('.pf-pill'),
    pillText: shadow.querySelector('.pf-pill-text'),
    pop: shadow.querySelector('.pf-pop'),
    profileSel: shadow.querySelector('.pf-profile'),
    modeBtns: [...shadow.querySelectorAll('.pf-modes button')],
    out: shadow.querySelector('.pf-out'),
    meta: shadow.querySelector('.pf-meta'),
    replaceBtn: shadow.querySelector('.pf-replace'),
    restoreBtn: shadow.querySelector('.pf-restore'),
    closeBtn: shadow.querySelector('.pf-close'),
  };

  for (const id of PROFILE_ORDER) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = PROFILES[id].label;
    ui.profileSel.appendChild(opt);
  }

  ui.pill.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPopover();
  });
  ui.replaceBtn.addEventListener('click', () => runCompile());
  ui.restoreBtn.addEventListener('click', () => restore());
  ui.closeBtn.addEventListener('click', () => closePopover());
  for (const b of ui.modeBtns) {
    b.addEventListener('click', () => {
      setMode(b.dataset.mode);
      persist({ mode: b.dataset.mode });
    });
  }
  ui.profileSel.addEventListener('change', () => persist({ targetProfile: ui.profileSel.value }));

  // A click outside the popover closes it. Composed path is needed because the
  // popover lives in a shadow root.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!ui.pop.dataset.show || ui.pop.dataset.show === '0') return;
      const path = e.composedPath();
      if (path.includes(ui.pop) || path.includes(ui.pill)) return;
      closePopover();
    },
    true
  );

  return ui;
}

// ----------------------------------------------------------------------
// Positioning
// ----------------------------------------------------------------------
function position() {
  const el = state.el;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const u = ensureUi();

  // Pill: top-right inside the composer, clear of the send button.
  const pillW = u.pill.offsetWidth || 92;
  u.pill.style.top = `${Math.max(4, r.top + 6)}px`;
  u.pill.style.left = `${Math.max(4, r.right - pillW - 10)}px`;
  u.pill.dataset.show = '1';

  // Popover: below the composer when there is room, above it otherwise.
  const popH = u.pop.offsetHeight || 260;
  const below = r.bottom + 8;
  const top = below + popH < window.innerHeight ? below : Math.max(8, r.top - popH - 8);
  u.pop.style.top = `${top}px`;
  u.pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 356))}px`;
}

function hideAll() {
  if (!ui) return;
  ui.pill.dataset.show = '0';
  ui.pop.dataset.show = '0';
}

// ----------------------------------------------------------------------
// Target tracking
// ----------------------------------------------------------------------
function currentTarget() {
  const el = findComposer(document);
  if (!el) return null;
  return { el, adapter: adapterFor(el) };
}

function setMeta(text, kind = '') {
  const u = ensureUi();
  u.meta.textContent = text;
  u.meta.dataset.kind = kind;
}

function setMode(mode) {
  for (const b of ui.modeBtns) b.setAttribute('aria-pressed', b.dataset.mode === mode ? 'true' : 'false');
}

function persist(patch) {
  chrome.storage.local.get(['pf_settings'], (res) => {
    const next = { ...(res.pf_settings || {}), ...patch };
    chrome.storage.local.set({ pf_settings: next });
  });
}

// ----------------------------------------------------------------------
// Actions
// ----------------------------------------------------------------------
function openPopover() {
  const t = currentTarget();
  if (!t) return;
  state.el = t.el;
  state.adapter = t.adapter;
  state.original = t.adapter.read(t.el);

  const u = ensureUi();
  chrome.storage.local.get(['pf_settings'], (res) => {
    const s = res.pf_settings || {};
    u.profileSel.value = s.targetProfile || 'claude';
    setMode(s.mode || 'balanced');
  });

  u.pop.dataset.show = '1';
  u.out.dataset.show = '0';
  u.restoreBtn.disabled = true;
  setMeta('');
  position();
}

function closePopover() {
  if (!ui) return;
  ui.pop.dataset.show = '0';
}

async function runCompile() {
  const u = ensureUi();
  if (state.busy || !state.el) return;

  const raw = state.adapter.read(state.el);
  if (raw.trim().length < MIN_CHARS) {
    setMeta('Too short to rewrite.', 'warn');
    return;
  }

  state.busy = true;
  state.original = raw;
  u.pill.dataset.busy = '1';
  u.replaceBtn.disabled = true;
  setMeta('Compiling...');

  let res;
  try {
    res = await chrome.runtime.sendMessage({
      type: 'pf:compile',
      raw,
      profile: u.profileSel.value,
      mode: u.modeBtns.find((b) => b.getAttribute('aria-pressed') === 'true')?.dataset.mode,
    });
  } catch (err) {
    res = { ok: false, error: String(err?.message || err) };
  }

  state.busy = false;
  u.pill.dataset.busy = '0';
  u.replaceBtn.disabled = false;

  // A failure with a fallback still gets a usable result: the local prune.
  if (!res?.ok && !res?.fallback) {
    setMeta(res?.error || 'Something went wrong.', 'err');
    return;
  }

  const text = res.ok ? res.text : res.fallback;
  state.result = text;

  u.out.textContent = text;
  u.out.dataset.show = '1';
  u.restoreBtn.disabled = false;

  if (!res.ok) {
    setMeta(`${res.error} Showing the filler-stripped version instead.`, 'warn');
  } else if (!res.verified) {
    // Being explicit matters: a silent fallback looks like a bug. Naming the
    // lost tokens matters too: a count alone tells the user nothing about
    // whether a real requirement was dropped or the guard was over-strict.
    const lost = (res.guardDetail?.dropped || []).slice(0, 6);
    const invented = (res.guardDetail?.invented || []).slice(0, 6);
    const parts = [];
    if (lost.length) parts.push(`dropped: ${lost.join(', ')}`);
    if (invented.length) parts.push(`invented: ${invented.join(', ')}`);
    const why = parts.length ? parts.join('; ') : res.guardNote;
    setMeta(`Model rewrite rejected (${why}). Used the safe version.`, 'warn');
  } else {
    const saved = res.tokens.before - res.tokens.after;
    const pct = res.tokens.before ? Math.round((saved / res.tokens.before) * 100) : 0;
    const unchanged = text === raw;
    if (unchanged) {
      setMeta('Already tight, kept as is.');
    } else if (saved > 0) {
      setMeta(`${res.tokens.before} -> ${res.tokens.after} tokens (-${pct}%)`, 'ok');
    } else {
      // Structure costs tokens. Saying "kept as is" here would be false: the
      // text was rewritten, it just did not shrink.
      setMeta(
        `Structured for ${res.profile}: ${res.tokens.before} -> ${res.tokens.after} tokens (+${Math.abs(pct)}%)`,
        ''
      );
    }
  }

  // Replace in place. Same code path as restore, so undo cannot diverge.
  state.adapter.write(state.el, text);
  position();
}

function restore() {
  if (!state.el || !state.original) return;
  state.adapter.restore(state.el, state.original);
  const u = ensureUi();
  u.out.dataset.show = '0';
  u.restoreBtn.disabled = true;
  setMeta('Original restored.', 'ok');
  position();
}

// ----------------------------------------------------------------------
// Wiring
// ----------------------------------------------------------------------
function refreshPill() {
  const t = currentTarget();
  if (!t) {
    hideAll();
    return;
  }
  state.el = t.el;
  state.adapter = t.adapter;
  ensureUi();
  position();
}

// Keyboard shortcut routed from the service worker.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'pf:trigger') {
    const t = currentTarget();
    if (t) {
      state.el = t.el;
      state.adapter = t.adapter;
      openPopover();
      runCompile();
    }
  }
});

// Local shortcut too, so it works even if the command binding is unset.
document.addEventListener('keydown', (e) => {
  if (e.altKey && (e.key === 'p' || e.key === 'P')) {
    const t = currentTarget();
    if (!t) return;
    e.preventDefault();
    state.el = t.el;
    state.adapter = t.adapter;
    openPopover();
  }
});

let raf = 0;
function onChange() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    refreshPill();
  });
}

document.addEventListener('focusin', onChange, true);
document.addEventListener('input', onChange, true);
document.addEventListener('keyup', onChange, true);
window.addEventListener('scroll', onChange, { passive: true, capture: true });
window.addEventListener('resize', onChange, { passive: true });

// Scan once on load. Without this the pill only appears after the user types,
// so a composer that already holds text (a restored draft, a prefilled reply)
// shows nothing until the first keystroke.
refreshPill();

// A late-loading SPA may mount its composer after document_idle, so re-check
// briefly. Cheap: findComposer is a bounded query, and it stops as soon as it
// finds a target or the window closes.
let earlyScans = 0;
const earlyTimer = setInterval(() => {
  earlyScans += 1;
  if (currentTarget() || earlyScans >= 10) {
    clearInterval(earlyTimer);
    if (state.el) refreshPill();
  }
}, 700);
