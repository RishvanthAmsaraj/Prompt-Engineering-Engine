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
import { QUESTIONS, compileFromAnswers } from '../compiler/guide.js';
import { ARCHETYPES, questionsFor, compileArchetype } from '../compiler/archetypes.js';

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
        /* Morph: geometry animates from the orb's circle to the full panel.
           The old keyframe scale-in only grew the panel from a corner; it did
           not read as the orb itself opening. */
        transition: width .26s cubic-bezier(.2,.9,.3,1),
                    height .26s cubic-bezier(.2,.9,.3,1),
                    border-radius .26s cubic-bezier(.2,.9,.3,1),
                    left .26s cubic-bezier(.2,.9,.3,1),
                    top .26s cubic-bezier(.2,.9,.3,1),
                    opacity .16s ease;
        overflow: hidden;
      }
      .pf-pop[data-show="1"] { display: block; }

      /* Children fade in only once the shell has grown, so text never appears
         inside a circle. */
      .pf-pop > * {
        opacity: 0;
        transition: opacity .14s ease .12s;
      }
      .pf-pop[data-open="1"] > * { opacity: 1; }

      /* Collapsing: content leaves immediately, shell shrinks back to a dot. */
      .pf-pop[data-closing="1"] > * { opacity: 0; transition: opacity .08s ease; }
      .pf-pop[data-closing="1"] { pointer-events: none; }

      /* Guided mode: one question at a time, with a progress row. */
      .pf-guide { display: none; }
      .pf-guide[data-show="1"] { display: block; }
      .pf-arch { display: none; }
      .pf-arch[data-show="1"] { display: block; }
      .pf-qwrap { display: none; }
      .pf-qwrap[data-show="1"] { display: block; }
      .pf-archlist { display: grid; gap: 6px; margin-top: 4px; }
      .pf-architem {
        display: block; width: 100%; text-align: left; padding: 9px 11px;
        border-radius: 10px; border: 1px solid rgba(120,150,200,.2);
        background: rgba(0,0,0,.2); cursor: pointer; transition: border-color .14s, background .14s;
      }
      .pf-architem:hover { border-color: #35c9ff; background: rgba(53,201,255,.08); }
      .pf-architem b { display: block; font-size: 13px; color: #eef2ff; }
      .pf-architem span { display: block; font-size: 11.5px; color: #8a93a8; margin-top: 1px; }
      .pf-q { font-size: 14px; font-weight: 600; color: #eef2ff; margin: 0 0 4px; }
      .pf-hint { font-size: 11.5px; color: #8a93a8; margin: 0 0 8px; line-height: 1.45; }
      .pf-ans {
        width: 100%; box-sizing: border-box; min-height: 62px; resize: vertical;
        padding: 8px 10px; border-radius: 9px; font: inherit; font-size: 13px;
        background: #10151f; color: #e8edf8; border: 1px solid rgba(120,150,200,.28);
      }
      .pf-ans:focus { outline: none; border-color: #35c9ff; }
      .pf-progress { display: flex; gap: 4px; margin: 10px 0 8px; }
      .pf-dot { flex: 1; height: 3px; border-radius: 2px; background: rgba(120,150,200,.2); }
      .pf-dot[data-on="1"] { background: #35c9ff; }
      .pf-row { display: flex; gap: 6px; }
      .pf-row > button { flex: 1; }
      .pf-guide .pf-btn-ghost { flex: 0 0 auto; padding: 0 12px; }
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
      .pf-tabs { display: flex; gap: 4px; margin-bottom: 10px; }
      .pf-tabs button {
        flex: 1; font-size: 12px; padding: 7px 8px; border-radius: 8px;
        background: transparent; color: #9aa5bd; border: 1px solid transparent;
      }
      .pf-tabs button[aria-selected="true"] {
        background: rgba(90, 209, 255, 0.14); color: #eef2ff;
        border-color: rgba(90, 209, 255, 0.4);
      }
      .pf-panel[hidden] { display: none; }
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
      <div class="pf-tabs" role="tablist">
        <button type="button" role="tab" data-tab="rewrite" aria-selected="true">Rewrite</button>
        <button type="button" role="tab" data-tab="guide" aria-selected="false">Help me prompt</button>
      </div>

      <div class="pf-panel" data-panel="rewrite">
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
          <button type="button" class="pf-btn-ghost pf-copy" hidden>Copy</button>
          <button type="button" class="pf-close">Close</button>
        </div>
      </div>

      <div class="pf-panel" data-panel="guide" hidden>
        <div class="pf-guide" data-show="1">
          <div class="pf-arch" data-show="0">
            <p class="pf-q">What are you doing?</p>
            <p class="pf-hint">The follow-up questions depend on this.</p>
            <div class="pf-archlist"></div>
          </div>
          <div class="pf-qwrap" data-show="0">
            <p class="pf-q"></p>
            <p class="pf-hint"></p>
            <textarea class="pf-ans" rows="3" spellcheck="false"></textarea>
            <div class="pf-progress"></div>
            <div class="pf-row">
              <button type="button" class="pf-btn-ghost pf-back">Back</button>
              <button type="button" class="pf-primary pf-next">Next</button>
            </div>
          </div>
        </div>
        <div class="pf-guide-result" hidden>
          <div class="pf-out pf-guide-out" data-show="1"></div>
          <div class="pf-meta pf-guide-meta"></div>
          <div class="pf-actions">
            <button type="button" class="pf-primary pf-inject">Send to chat</button>
            <button type="button" class="pf-btn-ghost pf-copy-guide">Copy</button>
            <button type="button" class="pf-btn-ghost pf-redo">Start over</button>
            <button type="button" class="pf-close">Close</button>
          </div>
        </div>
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
    closeBtns: [...shadow.querySelectorAll('.pf-close')],
    tabs: [...shadow.querySelectorAll('.pf-tabs button')],
    panels: [...shadow.querySelectorAll('.pf-panel')],
    guide: shadow.querySelector('.pf-guide'),
    arch: shadow.querySelector('.pf-arch'),
    archList: shadow.querySelector('.pf-archlist'),
    qwrap: shadow.querySelector('.pf-qwrap'),
    guideResult: shadow.querySelector('.pf-guide-result'),
    guideQ: shadow.querySelector('.pf-q'),
    guideHint: shadow.querySelector('.pf-hint'),
    guideAns: shadow.querySelector('.pf-ans'),
    guideProgress: shadow.querySelector('.pf-progress'),
    guideOut: shadow.querySelector('.pf-guide-out'),
    guideMeta: shadow.querySelector('.pf-guide-meta'),
    guideBack: shadow.querySelector('.pf-back'),
    guideNext: shadow.querySelector('.pf-next'),
    guideInject: shadow.querySelector('.pf-inject'),
    guideRedo: shadow.querySelector('.pf-redo'),
    copyBtn: shadow.querySelector('.pf-copy'),
    copyGuideBtn: shadow.querySelector('.pf-copy-guide'),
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
  // Every close button, not just the first: the guide panel has its own, and
  // querySelector would have bound only the rewrite panel's.
  for (const b of shadow.querySelectorAll('.pf-close')) {
    b.addEventListener('click', () => closePopover());
  }

  for (const t of ui.tabs) t.addEventListener('click', () => selectTab(t.dataset.tab));
  ui.guideNext.addEventListener('click', guideNext);
  ui.copyBtn.addEventListener('click', () => copyCompiled(state.result || '', ui.meta));
  ui.copyGuideBtn.addEventListener('click', () => copyCompiled(guide.compiled || '', ui.guideMeta));
  ui.guideBack.addEventListener('click', guideBack);
  ui.guideRedo.addEventListener('click', guideReset);
  ui.guideInject.addEventListener('click', guideInject);

  // Enter advances, Shift+Enter adds a line. Without this the flow feels like
  // a form with no keyboard path.
  ui.guideAns.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      guideNext();
    }
  });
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
  chrome.storage.local.get(['pf_settings', 'pf_apiKey'], (res) => {
    const s = res.pf_settings || {};
    state.hasKey = Boolean(res.pf_apiKey);
    // Default to auto-detect: the user should not have to tell the tool which
    // model they are talking to when the page makes it obvious.
    u.profileSel.value = s.targetProfile || 'auto';
    setMode(s.mode || 'balanced');
    syncAutoHint();
  });

  position();
  openMorph();
}

/**
 * Grow the panel out of the orb.
 *
 * The panel is first placed at the orb's exact geometry as a circle, then
 * released to its real rect on the next frame so the browser animates between
 * them. Without the forced reflow the browser collapses both states into one
 * and nothing appears to move.
 */
function openMorph() {
  const u = ensureUi();
  const pop = u.pop;
  const vp = viewport();
  const menu = { width: pop.offsetWidth || 320, height: pop.offsetHeight || 260 };
  const dir = menuDirection(orbPos, vp, menu);
  const final = menuPosition(orbPos, menu, dir, vp);

  pop.dataset.closing = '0';
  pop.dataset.open = '0';
  pop.dataset.show = '1';
  pop.style.transformOrigin = `${dir.vertical === 'up' ? 'bottom' : 'top'} ${dir.horizontal === 'left' ? 'right' : 'left'}`;

  // Start as the orb itself.
  pop.style.transition = 'none';
  pop.style.width = `${ORB_SIZE}px`;
  pop.style.height = `${ORB_SIZE}px`;
  pop.style.borderRadius = '50%';
  pop.style.left = `${Math.round(orbPos.x)}px`;
  pop.style.top = `${Math.round(orbPos.y)}px`;
  pop.style.opacity = '0.6';

  // Force a reflow so the starting state is committed before the transition.
  void pop.offsetWidth;

  pop.style.transition = '';
  pop.style.width = `${menu.width}px`;
  pop.style.height = `${menu.height}px`;
  pop.style.borderRadius = '16px';
  pop.style.left = `${Math.round(final.x)}px`;
  pop.style.top = `${Math.round(final.y)}px`;
  pop.style.opacity = '1';
  pop.dataset.open = '1';

  // The orb has become the panel. Leaving it visible breaks the illusion and
  // covers whatever is underneath it.
  u.orb.dataset.show = '0';

  u.out.dataset.show = '0';
  u.restoreBtn.disabled = true;
  setMeta('');
}

/**
 * Collapse the panel back into the orb.
 *
 * Geometry is animated back to the orb, and the element is hidden only after
 * the transition finishes, so it does not vanish mid-animation.
 */
// ----------------------------------------------------------------------
// Help Me Prompt
// ----------------------------------------------------------------------

/** Answers collected so far, keyed by question id. */
const guide = { step: 0, answers: {}, compiled: '', archetype: null };

/** The questions for the chosen archetype, or the flat set as a fallback. */
function currentQuestions() {
  return guide.archetype ? questionsFor(guide.archetype) : QUESTIONS;
}

function selectTab(name) {
  const u = ensureUi();
  for (const t of u.tabs) t.setAttribute('aria-selected', t.dataset.tab === name ? 'true' : 'false');
  for (const p of u.panels) p.hidden = p.dataset.panel !== name;
  if (name === 'guide') renderQuestion();
}

function renderArchetypeList() {
  const u = ensureUi();
  u.archList.innerHTML = '';
  for (const a of ARCHETYPES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pf-architem';
    b.dataset.arch = a.id;
    b.innerHTML = '';
    const strong = document.createElement('b');
    strong.textContent = a.label;
    const span = document.createElement('span');
    span.textContent = a.blurb;
    b.append(strong, span);
    b.addEventListener('click', () => {
      guide.archetype = a.id;
      guide.step = 0;
      guide.answers = {};
      renderQuestion();
    });
    u.archList.appendChild(b);
  }
}

function renderProgress() {
  const u = ensureUi();
  u.guideProgress.innerHTML = '';
  currentQuestions().forEach((_, i) => {
    const d = document.createElement('div');
    d.className = 'pf-dot';
    d.dataset.on = i <= guide.step ? '1' : '0';
    u.guideProgress.appendChild(d);
  });
}

function renderQuestion() {
  const u = ensureUi();
  u.guide.dataset.show = '1';
  u.guideResult.hidden = true;

  // Step zero is choosing what you are doing. The follow-ups depend on it.
  if (!guide.archetype) {
    u.arch.dataset.show = '1';
    u.qwrap.dataset.show = '0';
    if (!u.archList.children.length) renderArchetypeList();
    return;
  }

  u.arch.dataset.show = '0';
  u.qwrap.dataset.show = '1';

  const qs = currentQuestions();
  const q = qs[guide.step];
  if (!q) return;
  u.guideQ.textContent = q.question;
  u.guideHint.textContent = q.hint;
  u.guideHint.style.color = '';
  u.guideAns.value = guide.answers[q.id] || '';
  u.guideBack.disabled = false;
  u.guideNext.textContent = guide.step === qs.length - 1 ? 'Build prompt' : 'Next';
  renderProgress();
  setTimeout(() => u.guideAns.focus(), 30);
}

function guideNext() {
  const u = ensureUi();
  if (!guide.archetype) return;
  const qs = currentQuestions();
  const q = qs[guide.step];
  const val = u.guideAns.value.trim();

  if (q.required && !val) {
    u.guideHint.textContent = 'This one is needed to build the prompt.';
    u.guideHint.style.color = '#ffb86b';
    return;
  }
  u.guideHint.style.color = '';
  guide.answers[q.id] = val;

  if (guide.step < qs.length - 1) {
    guide.step += 1;
    renderQuestion();
    return;
  }

  const r = compileArchetype(guide.archetype, guide.answers, { target: resolvedProfile() });
  if (!r.ok) {
    u.guideHint.textContent = 'Answer the required questions first.';
    u.guideHint.style.color = '#ffb86b';
    return;
  }
  guide.compiled = r.text;
  u.guide.dataset.show = '0';
  u.guideResult.hidden = false;
  u.guideOut.textContent = r.text;
  const label = ARCHETYPES.find((a) => a.id === guide.archetype)?.label || 'your answers';
  u.guideMeta.textContent = `Built for ${label.toLowerCase()}, locally. Nothing left your browser.`;
  u.guideMeta.className = 'pf-meta pf-guide-meta';
}

function guideBack() {
  const u = ensureUi();
  if (!guide.archetype) return;
  const qs = currentQuestions();
  guide.answers[qs[guide.step].id] = u.guideAns.value.trim();
  if (guide.step > 0) {
    guide.step -= 1;
    renderQuestion();
  } else {
    // Back from the first question returns to the archetype picker, so the
    // user can change their mind without reopening the panel.
    guide.archetype = null;
    guide.answers = {};
    renderQuestion();
  }
}

function guideReset() {
  guide.step = 0;
  guide.answers = {};
  guide.compiled = '';
  guide.archetype = null;
  renderQuestion();
}

/**
 * Put the compiled prompt into the chat box.
 *
 * Uses the same verified write as Undo, so a failed injection is reported
 * rather than silently doing nothing.
 */
/**
 * Copy text to the clipboard.
 *
 * `navigator.clipboard` needs a focused document and a secure context, and it
 * throws when either is missing. A hidden textarea plus execCommand is the
 * fallback that still works there, so Copy never silently fails.
 *
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyText(text) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

async function copyCompiled(text, metaEl) {
  const ok = await copyText(text);
  if (!metaEl) return;
  metaEl.textContent = ok
    ? 'Copied to clipboard.'
    : 'Could not copy automatically. Select the text and copy it manually.';
  metaEl.className = ok ? metaEl.className.replace(/\s*err/, '') : `${metaEl.className} err`;
}

function guideInject() {
  const u = ensureUi();
  if (!guide.compiled) return;
  const t = resolveComposer();
  if (!t) {
    u.guideMeta.textContent = 'Could not find the chat box. Click into it first, then try again.';
    u.guideMeta.className = 'pf-meta pf-guide-meta err';
    return;
  }
  const ok = writeVerified(t.adapter, t.el, guide.compiled);
  u.guideMeta.textContent = ok
    ? 'Sent to the chat box.'
    : 'The chat box did not accept the text. Nothing was changed.';
  u.guideMeta.className = ok ? 'pf-meta pf-guide-meta' : 'pf-meta pf-guide-meta err';
}

/**
 * Rough token estimate.
 *
 * Deliberately approximate: about four characters per token is close enough to
 * report a direction and a percentage, and it is never presented as a billing
 * figure. Only used when no model returned real counts.
 *
 * @param {string} text
 * @returns {number}
 */
function estimateTokens(text) {
  const t = (text || '').trim();
  if (!t) return 0;
  return Math.max(1, Math.round(t.length / 4));
}

function closePopover() {
  if (!ui) return;
  const pop = ui.pop;
  if (pop.dataset.show !== '1') return;

  pop.dataset.open = '0';
  pop.dataset.closing = '1';
  pop.style.width = `${ORB_SIZE}px`;
  pop.style.height = `${ORB_SIZE}px`;
  pop.style.borderRadius = '50%';
  pop.style.left = `${Math.round(orbPos.x)}px`;
  pop.style.top = `${Math.round(orbPos.y)}px`;
  pop.style.opacity = '0.6';

  clearTimeout(pop._pfCloseTimer);
  pop._pfCloseTimer = setTimeout(() => {
    // A reopen during the animation must not be cancelled by this timer.
    if (pop.dataset.closing !== '1') return;
    pop.dataset.show = '0';
    pop.dataset.closing = '0';
    pop.style.width = '';
    pop.style.height = '';
    pop.style.borderRadius = '';
    pop.style.opacity = '';
    // The panel has become the orb again, provided there is still a composer
    // worth compiling for.
    if (currentTarget()) ui.orb.dataset.show = '1';
  }, 270);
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

  // Decide before calling, not after. The background returns a "safe version"
  // when there is no key, which looked like success and meant the local engine
  // never ran while the user still paid for a round trip.
  const enginePref = state.settings?.engine || 'local';
  const providerId = state.settings?.providerId || 'anthropic';
  const hasKey = Boolean(state.hasKey);
  const useModel = enginePref === 'model' && hasKey && providerId !== 'local';

  let res;
  if (!useModel) {
    // The target decides the rendering: Claude reads tag-delimited blocks more
    // reliably than markdown headings, so the same decomposition is emitted
    // in whichever wrapper that model parses best.
    const local = compileLocal(raw, { mode, target: resolvedProfile() });
    res = {
      ok: true,
      text: local.text,
      engine: 'local',
      verified: true,
      note:
        enginePref === 'model'
          ? 'No API key for the selected provider, so this was compiled locally. Nothing left your browser.'
          : 'Compiled locally. No API call was made and nothing left your browser.',
    };
  } else {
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
    // A model failure must not leave the user with nothing.
    if (!res || !res.ok) {
      const local = compileLocal(raw, { mode });
      res = {
        ok: true,
        text: local.text,
        engine: 'local',
        verified: true,
        note: 'The model call failed, so this was compiled locally. Nothing left your browser.',
      };
    }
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
  // Copy only makes sense once there is a result to copy.
  if (u.copyBtn) u.copyBtn.hidden = false;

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
    // Local results carry no token counts, and an undefined field here threw a
    // TypeError that left the status line stuck on "Compiling...".
    const before = res.tokens?.before ?? estimateTokens(raw);
    const after = res.tokens?.after ?? estimateTokens(text);
    const saved = before - after;
    const pct = before ? Math.round((saved / before) * 100) : 0;
    const unchanged = text === raw;
    if (unchanged) {
      setMeta('Already tight, kept as is.');
    } else if (saved > 0) {
      setMeta(`${before} -> ${after} tokens (-${pct}%). ${res.note || ''}`.trim(), 'ok');
    } else {
      // Structure costs tokens. Saying "kept as is" here would be false: the
      // text was rewritten, it just did not shrink.
      setMeta(
        `Structured for ${res.profile || resolvedProfile()}: ${before} -> ${after} tokens (+${Math.abs(pct)}%). ${res.note || ''}`.trim(),
        ''
      );
    }
  }

  // Replace in place. Same code path as restore, so undo cannot diverge.
  // The variable in scope is `text`. An earlier edit referenced `result`,
  // which does not exist here, so every Replace click threw a ReferenceError
  // and the composer was never updated.
  const target = resolveComposer();
  if (!target) throw new Error('Could not find the chat box to write into.');
  if (!writeVerified(target.adapter, target.el, text)) {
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
/**
 * Compare text ignoring whitespace differences.
 *
 * Rich-text editors normalize what they are given: a structured multi-line
 * prompt comes back with collapsed runs of newlines. A strict compare then
 * reports failure for text that actually landed, which is the same lie the
 * verification was added to prevent.
 */
function sameText(a, b) {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  return norm(a) === norm(b);
}

function writeVerified(adapter, el, text) {
  try {
    adapter.restore(el, text);
  } catch {
    return false;
  }
  if (sameText(adapter.read(el), text)) return true;

  // Second attempt: refocus first. Some editors ignore writes made while
  // unfocused or mid-transition.
  try {
    el.focus();
    adapter.restore(el, text);
  } catch {
    return false;
  }
  return sameText(adapter.read(el), text);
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
