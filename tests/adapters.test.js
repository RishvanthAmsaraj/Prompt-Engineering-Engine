/**
 * Adapter tests against a real DOM (jsdom).
 *
 * The whole risk of this feature is that a write looks successful but the host
 * framework ignores it, or that restore silently fails and strands the user.
 * So these tests assert on observable framework behaviour, not on the DOM alone:
 * a React-style value tracker must see the change, and an input event must fire.
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

let adapters;
let dom;

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement;
  globalThis.HTMLInputElement = dom.window.HTMLInputElement;
  globalThis.Event = dom.window.Event;
  globalThis.InputEvent = dom.window.InputEvent;
  globalThis.getComputedStyle = dom.window.getComputedStyle;
  globalThis.Node = dom.window.Node;
  // jsdom has no execCommand; record calls so the fallback path is observable.
  dom.window.document.execCommand = (cmd, _ui, arg) => {
    document.__exec = { cmd, arg };
    // Emulate the browser inserting text into the selection.
    const sel = dom.window.getSelection();
    if (sel && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(document.createTextNode(arg ?? ''));
    }
    return true;
  };
  // Re-import so module-level `instanceof` checks see the fresh globals.
  adapters = await import(`../extension/src/content/adapters.js?${Math.random()}`);
});

const mk = (html) => {
  document.body.innerHTML = html;
  return document.body.firstElementChild;
};

// ----------------------------------------------------------------------
// native adapter
// ----------------------------------------------------------------------
test('native: reads and writes a textarea', () => {
  const el = mk('<textarea>hello</textarea>');
  const a = adapters.adapterFor(el);
  assert.equal(a.id, 'native');
  assert.equal(a.read(el), 'hello');
  a.write(el, 'goodbye');
  assert.equal(el.value, 'goodbye');
});

test('native: write fires an input event so React reconciles', () => {
  const el = mk('<textarea>old</textarea>');
  let fired = 0;
  el.addEventListener('input', () => fired++);
  adapters.adapterFor(el).write(el, 'new');
  assert.ok(fired > 0, 'input event must fire or React will not see the change');
});

test('native: a React-style value tracker sees the change', () => {
  const el = mk('<textarea>old</textarea>');
  const native = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value');

  // Model React faithfully: React installs an instance-level descriptor that
  // wraps the native one and keeps a cached value. It fires onChange only when
  // the DOM value differs from that cache. Writing through the PROTOTYPE setter
  // leaves the cache stale on purpose, which is exactly what makes React notice.
  const tracker = { value: 'old' };
  Object.defineProperty(el, 'value', {
    configurable: true,
    get() {
      return native.get.call(this);
    },
    set(v) {
      tracker.value = v;
      native.set.call(this, v);
    },
  });

  let events = 0;
  el.addEventListener('input', () => events++);
  adapters.adapterFor(el).write(el, 'new');

  assert.equal(el.value, 'new', 'DOM value must update');
  assert.equal(tracker.value, 'old', 'tracker must stay stale so React sees a change');
  assert.ok(events > 0, 'input event must fire');
});

test('native: writing through the instance setter would defeat React', () => {
  // Guards the reason setNativeValue uses the prototype: if it used the
  // instance setter, the tracker would update and React would skip onChange.
  const el = mk('<textarea>old</textarea>');
  const native = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value');
  const tracker = { value: 'old' };
  Object.defineProperty(el, 'value', {
    configurable: true,
    get() {
      return native.get.call(this);
    },
    set(v) {
      tracker.value = v;
      native.set.call(this, v);
    },
  });

  el.value = 'new'; // the wrong path, shown for contrast
  assert.equal(tracker.value, 'new', 'instance setter updates the tracker, hiding the change');
});

test('native: restore puts back the exact original', () => {
  const el = mk('<textarea>original text</textarea>');
  const a = adapters.adapterFor(el);
  const original = a.read(el);
  a.write(el, 'rewritten completely');
  a.restore(el, original);
  assert.equal(a.read(el), 'original text');
});

test('native: caret stays inside the text after a write', () => {
  const el = mk('<textarea>hello world</textarea>');
  el.focus();
  el.setSelectionRange(4, 4);
  adapters.adapterFor(el).write(el, 'hi');
  const pos = el.selectionStart;
  assert.ok(pos <= 'hi'.length, `caret escaped the text: ${pos}`);
});

test('native: matches text inputs but not checkboxes', () => {
  assert.equal(adapters.adapterFor(mk('<input type="text" value="x">')).id, 'native');
  assert.equal(adapters.adapterFor(mk('<input type="checkbox">')), null);
});

// ----------------------------------------------------------------------
// contenteditable adapter
// ----------------------------------------------------------------------
test('contenteditable: reads innerText', () => {
  const el = mk('<div contenteditable="true">hello there</div>');
  const a = adapters.adapterFor(el);
  assert.equal(a.id, 'contenteditable');
  assert.match(a.read(el), /hello there/);
});

test('contenteditable: write uses execCommand insertText, never HTML', () => {
  const el = mk('<div contenteditable="true">old</div>');
  adapters.adapterFor(el).write(el, 'new text');
  assert.equal(document.__exec.cmd, 'insertText', 'must use insertText so no HTML is parsed');
  assert.match(el.textContent, /new text/);
});

test('contenteditable: a script tag in the rewrite is inserted as text', () => {
  const el = mk('<div contenteditable="true">old</div>');
  adapters.adapterFor(el).write(el, '<script>alert(1)</script>');
  // insertText must not parse HTML, so no script element may exist.
  assert.equal(el.querySelector('script'), null, 'rewrite must never become live markup');
  assert.match(el.textContent, /<script>alert\(1\)<\/script>/);
});

test('contenteditable: restore returns the exact original', () => {
  const el = mk('<div contenteditable="true">original</div>');
  const a = adapters.adapterFor(el);
  const original = a.read(el);
  a.write(el, 'rewritten');
  a.restore(el, original);
  assert.match(a.read(el), /original/);
});

test('contenteditable: ProseMirror transaction path is used when available', () => {
  const el = mk('<div contenteditable="true">old</div>');
  let dispatched = null;
  // Emulate ProseMirror: a view on pmViewDesc with a real state object.
  el.pmViewDesc = {
    view: {
      state: {
        doc: { content: { size: 3 } },
        schema: { text: (t) => ({ text: t }) },
        tr: {
          replaceWith: (from, to, node) => ({ from, to, node, __tr: true }),
        },
      },
      dispatch: (tr) => {
        dispatched = tr;
      },
    },
  };
  adapters.adapterFor(el).write(el, 'new');
  assert.ok(dispatched, 'a ProseMirror transaction must be dispatched');
  assert.ok(dispatched.__tr, 'dispatched value must be the transaction');
});

test('contenteditable: a broken ProseMirror view falls back to the DOM', () => {
  const el = mk('<div contenteditable="true">old</div>');
  el.pmViewDesc = {
    view: {
      state: {
        doc: { content: { size: 3 } },
        schema: { text: () => ({}) },
        tr: {
          replaceWith: () => {
            throw new Error('schema mismatch');
          },
        },
      },
      dispatch: () => {},
    },
  };
  // Must not throw: a rewrite failing to apply is worse than a DOM fallback.
  assert.doesNotThrow(() => adapters.adapterFor(el).write(el, 'new'));
  assert.match(el.textContent, /new/);
});

// ----------------------------------------------------------------------
// findComposer
// ----------------------------------------------------------------------
test('findComposer: prefers the focused element with text', () => {
  const el = mk('<textarea>typed text</textarea>');
  el.focus();
  assert.equal(adapters.findComposer(document), el);
});

test('findComposer: ignores a focused but empty element', () => {
  const el = mk('<textarea></textarea>');
  el.focus();
  assert.equal(adapters.findComposer(document), null);
});

test('findComposer: falls back to a visible composer with text', () => {
  document.body.innerHTML = '<textarea style="width:400px;height:120px">content</textarea>';
  const el = document.querySelector('textarea');
  // jsdom gives zero-size rects, so stub a visible one.
  el.getBoundingClientRect = () => ({ width: 400, height: 120, top: 0, left: 0, right: 400, bottom: 120 });
  assert.equal(adapters.findComposer(document), el);
});

test('findComposer: skips hidden elements', () => {
  document.body.innerHTML = '<textarea style="display:none">content</textarea>';
  const el = document.querySelector('textarea');
  el.getBoundingClientRect = () => ({ width: 400, height: 120, top: 0, left: 0, right: 400, bottom: 120 });
  assert.equal(adapters.findComposer(document), null);
});

test('findComposer: returns null when there is nothing to rewrite', () => {
  document.body.innerHTML = '<div>just a page</div>';
  assert.equal(adapters.findComposer(document), null);
});

test('adapterFor: null and unknown elements are handled', () => {
  assert.equal(adapters.adapterFor(null), null);
  assert.equal(adapters.adapterFor(mk('<div>plain</div>')), null);
});
