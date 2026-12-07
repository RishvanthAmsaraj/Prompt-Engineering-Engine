# Testing

Three layers. Each catches something the one below cannot.

## 1. Unit tests (no browser)

```bash
npm test
```

44 tests across two files:

- **`tests/compiler.test.js`** — prune and guard. These carry the product's
  central claim, so they run before anything is built on them. Covers filler
  removal, stutter, false starts, and — critically — preservation of negations,
  code fences, inline code, quoted strings, URLs, versions, paths, flags, and
  `like` used as a comparison. The guard tests assert that dropped requirements
  and invented specifics are both rejected, and that structural vocabulary is
  allowed.
- **`tests/adapters.test.js`** — DOM replacement against a real DOM (jsdom).
  Asserts on framework-observable behaviour, not just the DOM: a React-style
  value tracker must see the change, an `input` event must fire, a `<script>` in
  a rewrite must stay text, and ProseMirror must receive a transaction.

## 2. Build

```bash
npm run build
```

Bundles `content.js` into an IIFE. This is not optional: MV3 content scripts are
classic scripts, so bare `import` statements are a runtime syntax error.

## 3. End-to-end against a real Chrome

The only layer that catches MV3 module loading, content-script injection,
shadow-DOM isolation, and the `chrome.*` APIs.

### Why not `--load-extension`

Chrome 137+ **removed** the `--load-extension` flag; it was being abused by
malware. Passing it now loads nothing and prints no error, which looks exactly
like a broken extension. The supported path is the CDP `Extensions.loadUnpacked`
method, which needs `--enable-unsafe-extension-debugging`.

### Why an HTTP server

Content scripts do not run on `file://` URLs unless file access is granted.
`tests/serve.mjs` serves the fixture on `127.0.0.1:9334`.

### Running it

```bash
# terminal 1
node tests/serve.mjs

# terminal 2
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --disable-gpu --no-sandbox \
  --user-data-dir=/tmp/pf-profile \
  --remote-debugging-port=9333 \
  --enable-unsafe-extension-debugging \
  about:blank

# terminal 3
node tests/e2e.mjs
```

Expect `17/17 passed`.

### What it asserts

| Area | Checks |
| --- | --- |
| Loading | extension loads via CDP; host page opens; content script injects |
| Trigger | pill appears for a composer that **already** has text |
| Popover | opens; profile selector populated; all three modes present |
| Rewrite | text replaced in place; filler gone; negation kept; both requirements kept |
| Honesty | UI states that no key is set and that the safe version is shown |
| Undo | restores the original **byte-identical** |
| Isolation | no globals leaked into the host page |

The rewrite assertions run with **no API key configured on purpose**. That is
the path that matters most: the deterministic prune must still improve the text,
and the UI must explain itself rather than silently doing nothing.

## Manual checks worth doing before a store submission

Unit and e2e tests cannot cover a real user's browser. Before publishing:

1. **A real chat app** (ChatGPT, Claude, Gemini). Confirm the pill appears and
   replace does not break the send button.
2. **A real IDE-in-browser** (StackBlitz, CodeSandbox, vscode.dev). Monaco and
   CodeMirror 6 are not covered by the adapter tests.
3. **A real microphone.** Dictation is the primary use case; the tool handles
   text, so confirm your dictation path feeds it cleanly.
4. **Undo after a manual edit.** Type more, then press Undo, and confirm you
   get the pre-rewrite text rather than something surprising.
5. **A very long prompt.** Confirm the popover scrolls and the rewrite does not
   truncate silently.

## Chrome Web Store note

Horizon Tab was previously rejected under "Red Argon" for bundling a new-tab page
with a search experience. PromptForge is single-purpose from the start: one
content script, no page overrides, no bundled features. Keep it that way —
adding an unrelated feature to this extension would reintroduce the same
rejection.
