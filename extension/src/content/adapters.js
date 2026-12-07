/**
 * Editor adapters: read and write text in the active composer without breaking
 * the host app.
 *
 * This is where most of the difficulty in an inline rewriter lives. A naive
 * `el.value = x` is silently ignored by React, because React tracks the value
 * on its own descriptor and only reconciles when a real input event fires.
 * Assigning `textContent` on a ProseMirror or Slate node gets overwritten on
 * the next transaction. So each editor family needs its own path.
 *
 * Adapter contract:
 *   matches(el)                 -> boolean
 *   read(el)                    -> string
 *   write(el, text)             -> void   (must notify the framework)
 *   restore(el, original)       -> void   (same path as write)
 *
 * `write` and `restore` share one code path on purpose: if replacing works but
 * restoring does not, the user is left with no way back, which is worse than
 * not offering the feature at all.
 */

/**
 * Set a value on a native input/textarea so React, Vue, and Angular all notice.
 *
 * React installs a value tracker on the element and compares against it. If we
 * set `el.value` directly, the tracker's cached value still equals the new one
 * and React skips the change event. Calling the native setter from the
 * prototype bypasses the instance override and makes the tracker see a change.
 */
function setNativeValue(el, value) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(el, value);
  else el.value = value;

  // Input first (drives onChange in React), then change (drives Vue/vanilla).
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Native textarea / input. */
export const nativeAdapter = {
  id: 'native',
  matches: (el) =>
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement && /^(text|search|url|tel|email)$/i.test(el.type)),
  read: (el) => el.value,
  write: (el, text) => {
    // Preserve the caret when the element is focused: replacing text resets it
    // to the end, which is jarring mid-sentence.
    const hadFocus = document.activeElement === el;
    const start = hadFocus ? el.selectionStart : null;
    const end = hadFocus ? el.selectionEnd : null;

    setNativeValue(el, text);

    if (hadFocus && start !== null) {
      const pos = Math.min(start, text.length);
      try {
        el.setSelectionRange(pos, Math.min(end ?? pos, text.length));
      } catch {
        /* some input types forbid selection ranges */
      }
    }
  },
  restore: (el, original) => nativeAdapter.write(el, original),
};

/**
 * Plain contenteditable, and rich-text editors that expose a usable text model.
 *
 * For ProseMirror/Slate the reliable route is the editor's own transaction API,
 * not the DOM. When we can reach it we use it; otherwise we fall back to
 * replacing the text nodes and dispatching an input event, which works for
 * simple contenteditable and degrades gracefully (the host may re-render, but
 * the text is correct and undo still works through the browser's own stack).
 */
export const contenteditableAdapter = {
  id: 'contenteditable',
  // Check the attribute as well as the property: `isContentEditable` is absent
  // in jsdom, and a host can set the attribute in a way that leaves the
  // property unresolved. Attribute presence is the reliable signal.
  matches: (el) =>
    el?.isContentEditable === true ||
    el?.getAttribute?.('contenteditable') === 'true' ||
    el?.getAttribute?.('contenteditable') === '',
  read: (el) => {
    // innerText respects rendering (line breaks, hidden nodes); textContent does
    // not. For a chat composer the rendered text is what the user means.
    return el.innerText ?? el.textContent ?? '';
  },
  write: (el, text) => {
    // ProseMirror: prefer the real transaction so undo history stays intact.
    const pm = findProseMirrorView(el);
    if (pm) {
      try {
        const { state } = pm;
        const tr = state.tr.replaceWith(0, state.doc.content.size, state.schema.text(text));
        pm.dispatch(tr);
        return;
      } catch {
        // Fall through to the DOM path rather than failing the rewrite.
      }
    }

    // Slate: the editor object is reachable through the DOM node.
    const slate = findSlateEditor(el);
    if (slate) {
      try {
        slate.apply({
          type: 'remove_node',
          path: [0],
          node: slate.children[0],
        });
        slate.apply({
          type: 'insert_node',
          path: [0],
          node: { type: 'paragraph', children: [{ text }] },
        });
        return;
      } catch {
        /* fall through */
      }
    }

    // Plain contenteditable. selectAll + insertText goes through the browser's
    // own editing command, so the native undo stack records it.
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    // execCommand is deprecated but remains the only way to write into a
    // contenteditable while keeping the native undo stack. insertText is the
    // safest variant: it inserts literal text, never HTML.
    const ok = document.execCommand('insertText', false, text);
    if (!ok) {
      // Last resort: replace children directly and tell the host.
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
  },
  restore: (el, original) => contenteditableAdapter.write(el, original),
};

/**
 * Walk up from a node to find a ProseMirror EditorView.
 * ProseMirror does not expose a stable global, but it does attach the view to
 * the DOM node as `pmViewDesc`, and the view is reachable from there.
 */
function findProseMirrorView(el) {
  let node = el;
  for (let i = 0; i < 12 && node; i++) {
    const desc = node.pmViewDesc;
    // state lives on the view, not on the desc. An earlier version checked
    // `desc.state`, which is always undefined, so the transaction path was
    // never taken and every ProseMirror host silently fell back to the DOM.
    if (desc?.view?.dispatch && desc?.view?.state) return desc.view;
    // Some builds expose the view directly.
    if (node.pmView?.dispatch && node.pmView?.state) return node.pmView;
    node = node.parentElement;
  }
  return null;
}

/** Find a Slate editor instance. Slate stores it on a React fiber prop. */
function findSlateEditor(el) {
  let node = el;
  for (let i = 0; i < 12 && node; i++) {
    const fiberKey = Object.keys(node).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    if (fiberKey) {
      let fiber = node[fiberKey];
      for (let d = 0; d < 40 && fiber; d++) {
        const editor = fiber.memoizedProps?.editor || fiber.stateNode?.editor;
        if (editor?.apply && Array.isArray(editor.children)) return editor;
        fiber = fiber.return;
      }
    }
    node = node.parentElement;
  }
  return null;
}

/** Ordered: the first match wins, so put the specific ones first. */
export const ADAPTERS = [nativeAdapter, contenteditableAdapter];

/**
 * Pick the adapter for an element.
 * @param {Element} el
 * @returns {typeof nativeAdapter | null}
 */
export function adapterFor(el) {
  if (!el) return null;
  return ADAPTERS.find((a) => a.matches(el)) || null;
}

/**
 * Find the composer element inside a host page.
 *
 * Prefers the focused element, then a selection inside one, then a visible
 * composer by heuristic. Only text-bearing elements qualify: an empty box has
 * nothing to rewrite.
 *
 * @param {Document} doc
 * @returns {Element|null}
 */
export function findComposer(doc = document) {
  const active = doc.activeElement;
  if (active && adapterFor(active) && adapterFor(active).read(active).trim()) return active;

  const sel = doc.getSelection?.();
  if (sel && sel.anchorNode) {
    const host = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
    const editable = host?.closest?.('[contenteditable="true"]');
    if (editable && editable.innerText?.trim()) return editable;
  }

  // Heuristic fallback: the largest visible composer with text in it.
  const candidates = [
    ...doc.querySelectorAll('textarea'),
    ...doc.querySelectorAll('[contenteditable="true"]'),
    ...doc.querySelectorAll('input[type="text"], input[type="search"]'),
  ].filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 16) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || cs.opacity === '0') return false;
    return adapterFor(el)?.read(el).trim().length > 0;
  });

  if (!candidates.length) return null;
  // Prefer the largest by area: the main composer, not a search box in a corner.
  return candidates.sort((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    return rb.width * rb.height - ra.width * ra.height;
  })[0];
}
