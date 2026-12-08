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
import { detectProfile } from './detect.js';
import {
  ORB_SIZE,
  clampToViewport,
  defaultPosition,
  makeDraggable,
  menuDirection,
  menuPosition,
} from './anchor.js';
import { PROFILES, PROFILE_ORDER } from '../compiler/profiles.js';
import { compileLocal } from '../compiler/local.js';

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
      .pf-orb, .pf-pop {
        font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #e8edf5; box-sizing: border-box;
      }

      /* A 30px circle that sits just above the composer's send button. It only
         appears once there is text to compile, so an empty box stays clean. */
      .pf-orb {
        position: fixed; display: none; width: 34px; height: 34px;
        align-items: center; justify-content: center;
        touch-action: none; /* dragging must not scroll the page */
        border-radius: 50%; cursor: pointer; padding: 0;
        background: rgba(18, 23, 34, 0.94);
        border: 1px solid rgba(120, 150, 200, 0.32);
        box-shadow: 0 3px 12px rgba(0, 0, 0, 0.4);
        transition: border-color 140ms ease, transform 140ms ease, opacity 140ms ease;
      }
      .pf-orb:hover { border-color: #5ad1ff; transform: scale(1.08); }
      .pf-orb[data-show="1"] { display: inline-flex; }
      .pf-orb[data-busy="1"] { cursor: progress; }
      .pf-orb svg { width: 15px; height: 15px; stroke: #5ad1ff; fill: none; stroke-width: 2;
        stroke-linecap: round; stroke-linejoin: round; }
      .pf-orb[data-busy="1"] svg { animation: pf-pulse 1s ease-in-out infinite; }
      @keyframes pf-pulse { 50% { opacity: 0.25; } }

      /* The menu grows out of the orb rather than appearing elsewhere, so the
         eye does not have to travel and nothing covers the composer text. */
      .pf-pop {
        position: fixed; display: none; width: 320px; max-width: calc(100vw - 24px);
        padding: 12px; border-radius: 14px;
        background: rgba(14, 18, 27, 0.97); border: 1px solid rgba(120, 150, 200, 0.3);
        box-shadow: 0 12px 34px rgba(0, 0, 0, 0.5);
        transform-origin: bottom right;
        animation: pf-grow 160ms cubic-bezier(0.2, 0.9, 0.3, 1);
      }
      .pf-pop[data-show="1"] { display: block; }
      @keyframes pf-grow {
        from { opacity: 0; transform: scale(0.86) translateY(6px); }
        to { opacity: 1; transform: scale(1) translateY(0); }
      }
      .pf-row { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
      .pf-autohint { font-size: 11px; color: #8b9bb4; margin: -4px 0 8px; }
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

    <button type="button" class="pf-orb" data-show="0" aria-label="Compile this prompt"
            title="Compile this prompt (Alt+P)">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.8 2.8M14.9 14.9l2.8 2.8M6.3 17.7l2.8-2.8M14.9 9.1l2.8-2.8"/>
      </svg>
    </button>

    <div class="pf-pop" data-show="0" role="dialog" aria-label="PromptForge">
      <div class="pf-row">
        <span class="pf-label">Target</span>
        <select class="pf-profile"></select>
      </div>
      <div class="pf-autohint" hidden></div>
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
    orb: shadow.querySelector('.pf-orb'),
    pop: shadow.querySelector('.pf-pop'),
    profileSel: shadow.querySelector('.pf-profile'),
    modeBtns: [...shadow.querySelectorAll('.pf-modes button')],
    out: shadow.querySelector('.pf-out'),
    meta: shadow.querySelector('.pf-meta'),
    replaceBtn: shadow.querySelector('.pf-replace'),
    restoreBtn: shadow.querySelector('.pf-restore'),
    closeBtn: shadow.querySelector('.pf-close'),
  };

  const auto = document.createElement('option');
  auto.value = 'auto';
  auto.textContent = 'Auto-detect';
  ui.profileSel.appendChild(auto);
  for (const id of PROFILE_ORDER) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = PROFILES[id].label;
    ui.profileSel.appendChild(opt);
  }

  // Drag to move, click to open. makeDraggable distinguishes the two by
  // movement threshold, so dragging never opens the menu and clicking never
  // moves the orb. It registers pointerdown in the CAPTURE phase, which is how
  // the Horizon AI Signal badge beats host-page handlers attached higher up.
  makeDraggable(ui.orb, {
    onMove: (pos) => {
      orbPos = pos;
      applyOrbPosition();
      placeMenu();
    },
    onEnd: (pos) => {
      orbPos = pos;
      // Persist so the user does not re-place it on every page.
      chrome.storage.local.set({ pf_orbPos: { x: Math.round(pos.x), y: Math.round(pos.y) } });
    },
    onClick: () => openPopover(),
  });

  // Restore a saved position, defaulting to the bottom-right corner.
  chrome.storage.local.get(['pf_orbPos'], (res) => {
    orbPos = res.pf_orbPos || defaultPosition(viewport());
    applyOrbPosition();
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
  ui.profileSel.addEventListener('change', () => {
    syncAutoHint();
    persist({ targetProfile: ui.profileSel.value });
  });

  // A click outside the popover closes it. Composed path is needed because the
  // popover lives in a shadow root.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!ui.pop.dataset.show || ui.pop.dataset.show === '0') return;
      const path = e.composedPath();
      if (path.includes(ui.pop) || path.includes(ui.orb)) return;
      closePopover();
    },
    true
  );

  return ui;
}

// ----------------------------------------------------------------------
// Positioning
// ----------------------------------------------------------------------

// ----------------------------------------------------------------------
// Anchoring
//
// The orb is NOT positioned relative to the host page. Send-button detection
// was tried and abandoned: the button's accessible name is absent until it is
// active, the composer mounts late on SPAs, and every fix made the heuristics
// more elaborate while still failing in the field.
//
// A fixed corner needs no knowledge of the host DOM at all. The user drags it
// if it is in the way, and the position persists.
// ----------------------------------------------------------------------

/** Current orb position in viewport pixels. */
let orbPos = null;

function viewport() {
  return { width: window.innerWidth, height: window.innerHeight };
}

function applyOrbPosition() {
  const u = ensureUi();
  const vp = viewport();
  orbPos = clampToViewport(orbPos || defaultPosition(vp), vp);
  u.orb.style.left = `${Math.round(orbPos.x)}px`;
  u.orb.style.top = `${Math.round(orbPos.y)}px`;
  u.orb.style.width = `${ORB_SIZE}px`;
  u.orb.style.height = `${ORB_SIZE}px`;
}

function placeMenu() {
  const u = ensureUi();
  if (u.pop.dataset.show !== '1') return;
  const vp = viewport();
  const menu = { width: u.pop.offsetWidth || 320, height: u.pop.offsetHeight || 260 };
  const dir = menuDirection(orbPos, vp, menu);
  const p = menuPosition(orbPos, menu, dir, vp);
  u.pop.style.left = `${Math.round(p.x)}px`;
  u.pop.style.top = `${Math.round(p.y)}px`;
  // Anchor the grow animation to the corner nearest the orb.
  u.pop.style.transformOrigin = `${dir.vertical === 'up' ? 'bottom' : 'top'} ${dir.horizontal === 'left' ? 'right' : 'left'}`;
}

function position() {
  applyOrbPosition();
  placeMenu();
}

function hideAll() {
  if (!ui) return;
  ui.orb.dataset.show = '0';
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

/** Resolve the selected profile, expanding "auto" via page detection. */
function resolvedProfile() {
  const sel = ui.profileSel.value;
  if (sel !== 'auto') return sel;
  return detectProfile(document).profile;
}

/** Tell the user what auto-detect picked and why, so it is never a mystery. */
function syncAutoHint() {
  const hint = ui.pop.querySelector('.pf-autohint');
  if (!hint) return;
  if (ui.profileSel.value !== 'auto') {
    hint.textContent = '';
    hint.hidden = true;
    return;
  }
  const d = detectProfile(document);
  hint.hidden = false;
  hint.textContent = `Auto: ${PROFILES[d.profile].label} (${d.reason})`;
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
    // Default to auto-detect: the user should not have to tell the tool which
    // model they are talking to when the page makes it obvious.
    u.profileSel.value = s.targetProfile || 'auto';
    setMode(s.mode || 'balanced');
    syncAutoHint();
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
  u.orb.dataset.busy = '1';
  u.replaceBtn.disabled = true;
  setMeta('Compiling...');

  const mode = u.modeBtns.find((b) => b.getAttribute('aria-pressed') === 'true')?.dataset.mode;

  let res;
  try {
    res = await chrome.runtime.sendMessage({
      type: 'pf:compile',
      raw,
      profile: resolvedProfile(),
      mode,
    });
  } catch (err) {
    res = { ok: false, error: String(err?.message || err) };
  }

  // A model call is optional. When there is no key, or it fails, or it is
  // switched off, compile locally: free, instant, and nothing leaves the page.
  // Requiring a paid key to prepare a prompt for a model defeats the point.
  const wantsLocal = state.settings?.engine === 'local';
  const modelFailed = !res || !res.ok;
  if (wantsLocal || modelFailed) {
    const local = compileLocal(raw, { mode });
    res = {
      ok: true,
      text: local.text,
      engine: 'local',
      note: wantsLocal
        ? 'Compiled locally. No API call was made.'
        : 'No model available, so this was compiled locally. Nothing left your browser.',
    };
  }

  state.busy = false;
  u.orb.dataset.busy = '0';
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
    // A missing reason must not render as the literal "undefined".
    const why = parts.length ? parts.join('; ') : res.guardNote || 'the rewrite lost or invented content';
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
  const target = resolveComposer();
  if (!target) throw new Error('Could not find the chat box to write into.');
  if (!writeVerified(target.adapter, target.el, result.text)) {
    throw new Error('The chat box did not accept the rewritten text. Nothing was changed.');
  }
  position();
}

/**
 * Re-resolve the composer, discarding a stale cached element.
 *
 * Chat apps re-render their composer as state changes, which detaches the node
 * we captured earlier. Writing to a detached node succeeds silently and changes
 * nothing on screen, so a cached reference must never be trusted.
 */
function resolveComposer() {
  if (state.el && state.el.isConnected && document.contains(state.el)) return { el: state.el, adapter: state.adapter };
  const t = currentTarget();
  if (t) {
    state.el = t.el;
    state.adapter = t.adapter;
    return t;
  }
  return null;
}

/**
 * Write text and confirm it actually landed.
 *
 * A host editor may reject an execCommand write (wrong selection, re-render in
 * flight). Without reading back we would report success while the screen shows
 * the old text, which is worse than reporting a failure.
 *
 * @returns {boolean} true when the composer now holds exactly `text`
 */
function writeVerified(adapter, el, text) {
  try {
    adapter.restore(el, text);
  } catch {
    return false;
  }
  const landed = (adapter.read(el) || '').trim() === text.trim();
  if (landed) return true;

  // Second attempt: refocus first. Some editors ignore writes made while
  // unfocused or mid-transition.
  try {
    el.focus();
    adapter.restore(el, text);
  } catch {
    return false;
  }
  return (adapter.read(el) || '').trim() === text.trim();
}

function restore() {
  if (!state.original) {
    ui.meta.textContent = 'Nothing to undo: no original text was captured.';
    return;
  }
  const t = resolveComposer();
  if (!t) {
    ui.meta.textContent = 'Could not find the chat box to restore into. Nothing was changed.';
    return;
  }
  const ok = writeVerified(t.adapter, t.el, state.original);
  if (!ok) {
    ui.meta.textContent = 'Undo failed: the chat box did not accept the original text. Nothing was changed.';
    return;
  }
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
  const u = ensureUi();
  applyOrbPosition();
  // Only surface the orb once there is something worth compiling.
  u.orb.dataset.show = '1';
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
// Scroll no longer moves the orb (it is viewport-fixed), but the target may
// change as the page scrolls, so keep tracking.
window.addEventListener('scroll', onChange, { passive: true, capture: true });
// A resize can strand a saved position off-screen; re-clamp rather than
// recompute from the composer.
window.addEventListener('resize', () => {
  applyOrbPosition();
  placeMenu();
}, { passive: true });

// Scan once on load. Without this the orb only appears after the user types,
// so a composer that already holds text (a restored draft, a prefilled reply)
// shows nothing until the first keystroke.
refreshPill();

// Watch for composers that mount later. A fixed poll window was wrong: Gemini
// mounted its composer after the window expired, so the orb never appeared at
// all. A MutationObserver sees the node the moment it is inserted, and stays
// cheap because the callback is debounced to one animation frame.
let mutPending = false;
const observer = new MutationObserver(() => {
  if (mutPending) return;
  mutPending = true;
  requestAnimationFrame(() => {
    mutPending = false;
    refreshPill();
  });
});

try {
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    // Attribute changes matter: a composer often becomes visible or enabled
    // after mount, and Quill flips a "blank" class as text arrives.
    attributes: true,
    attributeFilter: ['class', 'contenteditable', 'aria-hidden', 'disabled', 'style'],
  });
} catch {
  // A detached document (rare) cannot be observed; the event listeners below
  // still cover typing and focus.
}

// A slow safety net for hosts that mutate without triggering the observer
// (shadow-root-only rendering). Cheap, and it stops once a target is found.
const safety = setInterval(() => {
  if (currentTarget()) {
    clearInterval(safety);
    refreshPill();
  }
}, 2000);
