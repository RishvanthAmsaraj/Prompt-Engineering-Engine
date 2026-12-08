/**
 * Anchor tests.
 *
 * Send-button detection was abandoned after it failed in the field twice. This
 * module is the replacement, and it is pure, so every case is testable: the
 * orb must always be on screen, the menu must always be on screen, and the menu
 * must open toward whichever side has room.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ORB_SIZE,
  MARGIN,
  clampToViewport,
  defaultPosition,
  menuDirection,
  menuPosition,
} from '../extension/src/content/anchor.js';

const VP = { width: 1200, height: 800 };
const MENU = { width: 320, height: 260 };

test('default position is the bottom-right corner, inset by the margin', () => {
  const p = defaultPosition(VP);
  assert.equal(p.x, VP.width - ORB_SIZE - MARGIN);
  assert.equal(p.y, VP.height - ORB_SIZE - MARGIN);
});

test('default position stays on screen in a tiny viewport', () => {
  const p = defaultPosition({ width: 40, height: 30 });
  assert.ok(p.x >= 0 && p.y >= 0, `off-screen: ${JSON.stringify(p)}`);
  assert.ok(p.x + ORB_SIZE <= 40 || p.x === 0);
});

test('clamp keeps a dragged orb fully on screen', () => {
  const cases = [
    { x: -500, y: -500 },
    { x: 99999, y: 99999 },
    { x: 100, y: 100 },
  ];
  for (const c of cases) {
    const p = clampToViewport(c, VP);
    assert.ok(p.x >= 0, `x below 0: ${p.x}`);
    assert.ok(p.y >= 0, `y below 0: ${p.y}`);
    assert.ok(p.x + ORB_SIZE <= VP.width, `x overflows: ${p.x}`);
    assert.ok(p.y + ORB_SIZE <= VP.height, `y overflows: ${p.y}`);
  }
});

test('clamp handles a viewport smaller than the orb', () => {
  const p = clampToViewport({ x: 50, y: 50 }, { width: 20, height: 20 });
  assert.equal(p.x, 0);
  assert.equal(p.y, 0);
});

test('menu opens up and left from the bottom-right corner', () => {
  const orb = defaultPosition(VP);
  const dir = menuDirection(orb, VP, MENU);
  assert.equal(dir.vertical, 'up', 'a bottom orb must open upward');
  assert.equal(dir.horizontal, 'left', 'a right-side orb must open leftward');
});

test('menu opens down and right from the top-left corner', () => {
  const orb = { x: 10, y: 10 };
  const dir = menuDirection(orb, VP, MENU);
  assert.equal(dir.vertical, 'down');
  assert.equal(dir.horizontal, 'right');
});

test('menu opens up and right from the bottom-left corner', () => {
  const orb = { x: 10, y: VP.height - ORB_SIZE - 10 };
  const dir = menuDirection(orb, VP, MENU);
  assert.equal(dir.vertical, 'up');
  assert.equal(dir.horizontal, 'right');
});

test('menu direction prefers upward even when below has more room', () => {
  // A chat composer sits at the bottom, so the menu must not cover the text.
  const orb = { x: VP.width - ORB_SIZE - 10, y: 300 };
  const dir = menuDirection(orb, VP, MENU);
  assert.equal(dir.vertical, 'up');
});

test('menu stays fully on screen for every corner', () => {
  const corners = [
    { x: 0, y: 0 },
    { x: VP.width - ORB_SIZE, y: 0 },
    { x: 0, y: VP.height - ORB_SIZE },
    { x: VP.width - ORB_SIZE, y: VP.height - ORB_SIZE },
    { x: VP.width / 2, y: VP.height / 2 },
  ];
  for (const orb of corners) {
    const dir = menuDirection(orb, VP, MENU);
    const p = menuPosition(orb, MENU, dir, VP);
    assert.ok(p.x >= 0, `menu x off-screen from ${JSON.stringify(orb)}: ${p.x}`);
    assert.ok(p.y >= 0, `menu y off-screen from ${JSON.stringify(orb)}: ${p.y}`);
    assert.ok(p.x + MENU.width <= VP.width, `menu overflows right from ${JSON.stringify(orb)}`);
    assert.ok(p.y + MENU.height <= VP.height, `menu overflows bottom from ${JSON.stringify(orb)}`);
  }
});

test('menu from the bottom-right does not overlap the orb', () => {
  const orb = defaultPosition(VP);
  const dir = menuDirection(orb, VP, MENU);
  const p = menuPosition(orb, MENU, dir, VP);
  const overlap =
    !(p.x + MENU.width <= orb.x || orb.x + ORB_SIZE <= p.x ||
      p.y + MENU.height <= orb.y || orb.y + ORB_SIZE <= p.y);
  assert.ok(!overlap, 'the menu must not sit on top of its own orb');
});

test('menu is clamped even when the direction has no room', () => {
  // A menu larger than the viewport must still be clamped to 8px, not negative.
  const tiny = { width: 300, height: 200 };
  const huge = { width: 500, height: 500 };
  const orb = defaultPosition(tiny);
  const dir = menuDirection(orb, tiny, huge);
  const p = menuPosition(orb, huge, dir, tiny);
  assert.ok(p.x >= 8, `x must clamp to the edge, got ${p.x}`);
  assert.ok(p.y >= 8, `y must clamp to the edge, got ${p.y}`);
});

test('orb size and margin are sane constants', () => {
  assert.ok(ORB_SIZE >= 28 && ORB_SIZE <= 48, 'a touch target must be at least 28px');
  assert.ok(MARGIN >= 8, 'must not sit flush against the viewport edge');
});
