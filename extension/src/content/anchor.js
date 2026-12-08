/**
 * Orb anchoring: fixed position, draggable, with a menu that opens toward
 * whatever space is available.
 *
 * Why this replaced send-button detection
 * ---------------------------------------
 * The earlier version located the composer's send button and placed the orb
 * above it. That failed twice in the field: the button's accessible name is
 * absent until it becomes active, and the composer mounts late on SPAs. Each
 * fix made the heuristics more elaborate and still wrong.
 *
 * A fixed corner is predictable, works on every host, and needs no knowledge of
 * the host's DOM at all. The user moves it if it is in the way, and the
 * position persists.
 *
 * The orb still acts on the composer: `content.js` finds the text field
 * independently. Anchoring and targeting are separate concerns, and only one
 * of them depends on the host page.
 */

/** Default inset from the viewport edges, in CSS pixels. */
export const MARGIN = 20;
export const ORB_SIZE = 34;

/** Movement below this is treated as a click, not a drag. */
const DRAG_THRESHOLD = 4;

/**
 * Clamp a position inside the viewport, keeping the orb fully visible.
 *
 * @param {{x: number, y: number}} pos
 * @param {{width: number, height: number}} viewport
 * @returns {{x: number, y: number}}
 */
export function clampToViewport(pos, viewport) {
  const maxX = Math.max(0, viewport.width - ORB_SIZE);
  const maxY = Math.max(0, viewport.height - ORB_SIZE);
  return {
    x: Math.min(Math.max(0, pos.x), maxX),
    y: Math.min(Math.max(0, pos.y), maxY),
  };
}

/**
 * Default position: bottom-right, clear of scrollbars.
 *
 * @param {{width: number, height: number}} viewport
 * @returns {{x: number, y: number}}
 */
export function defaultPosition(viewport) {
  return clampToViewport(
    { x: viewport.width - ORB_SIZE - MARGIN, y: viewport.height - ORB_SIZE - MARGIN },
    viewport
  );
}

/**
 * Which way the menu should grow from the orb.
 *
 * Opens toward whichever side has room. With the orb in the bottom-right, that
 * is up-and-left; in the top-left, down-and-right. This is the only placement
 * logic left, and it depends on the orb's own position rather than the host.
 *
 * @param {{x: number, y: number}} orb
 * @param {{width: number, height: number}} viewport
 * @param {{width: number, height: number}} menu
 * @returns {{vertical: 'up'|'down', horizontal: 'left'|'right'}}
 */
export function menuDirection(orb, viewport, menu) {
  const spaceBelow = viewport.height - (orb.y + ORB_SIZE);
  const spaceAbove = orb.y;
  const spaceRight = viewport.width - (orb.x + ORB_SIZE);
  const spaceLeft = orb.x;

  // Prefer opening upward, because a chat composer is usually at the bottom and
  // the menu must not cover the text being rewritten.
  const vertical = spaceAbove >= menu.height || spaceAbove >= spaceBelow ? 'up' : 'down';
  const horizontal = spaceLeft >= menu.width || spaceLeft >= spaceRight ? 'left' : 'right';
  return { vertical, horizontal };
}

/**
 * Absolute top-left for the menu, given the orb and a direction.
 *
 * @param {{x: number, y: number}} orb
 * @param {{width: number, height: number}} menu
 * @param {{vertical: 'up'|'down', horizontal: 'left'|'right'}} dir
 * @param {{width: number, height: number}} viewport
 * @param {number} [gap]
 * @returns {{x: number, y: number}}
 */
export function menuPosition(orb, menu, dir, viewport, gap = 10) {
  let x = dir.horizontal === 'left' ? orb.x + ORB_SIZE - menu.width : orb.x;
  let y = dir.vertical === 'up' ? orb.y - menu.height - gap : orb.y + ORB_SIZE + gap;

  // Final clamp so the menu is never cut off even if the direction was wrong.
  x = Math.min(Math.max(8, x), Math.max(8, viewport.width - menu.width - 8));
  y = Math.min(Math.max(8, y), Math.max(8, viewport.height - menu.height - 8));
  return { x, y };
}

/**
 * Wire drag behaviour onto the orb.
 *
 * Distinguishes a click from a drag by movement threshold, so dragging never
 * accidentally opens the menu and clicking never moves the orb.
 *
 * `pointerdown` is registered in the CAPTURE phase: host pages attach their own
 * mousedown/click handlers on document and window, and a bubble-phase listener
 * can be beaten by them. This is the same technique the Horizon AI Signal badge
 * uses.
 *
 * @param {HTMLElement} orb
 * @param {object} opts
 * @param {(pos: {x:number,y:number}) => void} opts.onMove
 * @param {(pos: {x:number,y:number}) => void} opts.onEnd
 * @param {() => void} opts.onClick
 */
export function makeDraggable(orb, { onMove, onEnd, onClick }) {
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;
  let pointerId = null;

  orb.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      moved = false;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      const r = orb.getBoundingClientRect();
      originX = r.left;
      originY = r.top;
      try {
        orb.setPointerCapture(pointerId);
      } catch {
        /* capture is a nicety, not a requirement */
      }
    },
    true
  );

  orb.addEventListener(
    'pointermove',
    (e) => {
      if (!dragging || e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved = true;
      e.preventDefault();
      onMove(clampToViewport({ x: originX + dx, y: originY + dy }, viewport()));
    },
    true
  );

  const finish = (e) => {
    if (!dragging || (e && e.pointerId !== pointerId)) return;
    dragging = false;
    try {
      orb.releasePointerCapture(pointerId);
    } catch {
      /* already released */
    }
    pointerId = null;
    if (moved) {
      const r = orb.getBoundingClientRect();
      onEnd({ x: r.left, y: r.top });
    } else {
      onClick();
    }
  };

  orb.addEventListener('pointerup', finish, true);
  orb.addEventListener('pointercancel', finish, true);
}

function viewport() {
  return { width: window.innerWidth, height: window.innerHeight };
}
