# PromptForge

An inline prompt compiler for developers who dictate or think out loud. It
strips filler, extracts intent, formats for a target model, and replaces your
text in place — without leaving the app you're already in.

```
um so like basically I want to uh build a login page with email and
password, and it should not use any external libraries, and like it
needs rate limiting too
```

becomes

```
so I want to build a login page with email and password, and it should
not use any external libraries, and it needs rate limiting too
```

and, with a model configured, a structured prompt for Claude or GPT with the
same requirements and no invented details.

## Why it is not a paraphraser

The two most successful projects in this space both **refuse to modify user
prompts**:

- **caveman**: "Adobe: cavemanning *your* prompt makes answers worse, so caveman
  never touches your prompt." Measured across eight models.
- **headroom**: "Tool and assistant messages are compressed; **user messages are
  left alone** unless you pass `compress_user_messages=True`."

They are right about semantic compression: it loses information. But removing
"um", "uh", false starts, and repetition loses none. PromptForge draws the line
there and enforces it mechanically:

1. **Prune** (`compiler/prune.js`) runs locally and deterministically. The only
   permitted operation is deleting tokens that carry no information. Code spans,
   quoted strings, URLs, paths, flags, versions, and negations are shielded and
   never touched.
2. **Compile** (`compiler/compile.js`) asks a model to restructure, with seven
   absolute rules against dropping or inventing content.
3. **Guard** (`compiler/guard.js`) verifies the result. If a content token was
   dropped, or a specific was invented (library, version, URL, path, flag), the
   rewrite is **discarded** and the safe prune result is returned instead.

The worst case is a less polished prompt, never a wrong one.

## Surfaces

One compiler, two front ends.

| Surface | Reaches | Mechanism |
| --- | --- | --- |
| **Chrome extension** | Web apps, browser IDEs | Content script + shadow DOM |
| **Desktop CLI** (`pfc`) | Electron apps, terminals, native editors | Clipboard + hotkey |

The desktop side exists because a browser extension cannot touch a native app.
Hermes desktop, Claude Code, VS Code, Slack, a terminal: the CLI reads the
clipboard, compiles, and writes it back, so **select → hotkey → paste** works
everywhere on macOS, Windows, and Linux.

```bash
pfc                    # compile the clipboard, write it back
pfc --local            # filler strip only: no model call, no network
pfc --stdin < in > out # pipes and scripts
pfc --serve            # local daemon for hotkey wrappers and editor plugins
```

See `docs/DESKTOP.md` for hotkey setup on each OS.

## Architecture

```
extension/
  manifest.json              MV3, minimal permissions
  src/
    background.js            service worker: the ONLY place with the API key
    options.html / .js       provider, key, defaults
    popup.html / .js         setup check
    compiler/                <- shared with the desktop CLI
      prune.js               deterministic filler removal (local, free, safe)
      profiles.js            per-target formatting rules (data, not branches)
      compile.js             system-prompt builder + mode rules
      guard.js               information-preservation verification
    lib/providers.js         Anthropic / OpenAI / MiniMax / Gemini / local
    content/
      adapters.js            textarea, contenteditable, ProseMirror, Slate
      content.js             floating pill + popover (shadow DOM)
  dist/content.js            bundled content script (build output)

desktop/
  cli.mjs                    `pfc` command
  server.mjs                 local HTTP daemon (127.0.0.1 only)
  clipboard.mjs              pbcopy / PowerShell / wl-clipboard / xclip
  config.mjs                 env keys + ~/.config/promptforge/config.json
  compile.mjs                same pipeline as the extension
```

The compiler lives under `extension/src/compiler/` and the desktop imports it
directly. There is one implementation, so the guard's guarantees cannot drift
between the browser and the desktop.

### Why the content script is bundled

MV3 content scripts load as **classic scripts**, not modules. The `import`
statements in `content.js` would be a syntax error at runtime, so `build.mjs`
bundles it into an IIFE. The service worker is declared `"type": "module"` and
needs no bundling.

### Why the key never reaches a page

`background.js` reads the key from `chrome.storage.local` and calls the
provider. Content scripts send raw text and receive compiled text. A compromised
page cannot read the key because it is never in the page's context.

### Safe replacement

`adapters.js` handles the part that breaks most inline tools:

- **React / Vue controlled inputs**: assigns through the *prototype* value
  setter, bypassing React's instance-level tracker, then dispatches `input` and
  `change`. Writing through the instance setter would update the tracker and
  React would skip `onChange`.
- **ProseMirror**: dispatches a real transaction so undo history survives.
- **Slate**: applies `remove_node` / `insert_node` on the editor.
- **Plain contenteditable**: `execCommand('insertText')`, which inserts literal
  text (never HTML) and records in the browser's native undo stack.

`write` and `restore` share one code path. If replace worked but restore did
not, the user would be stranded with no way back.

## Setup

```bash
npm install
npm run build

# Chrome: chrome://extensions -> Developer mode -> Load unpacked -> extension/
```

Then open the extension's options and add an API key. Without a key the
filler-stripping step still works, and the UI tells you so.

For the desktop CLI and hotkey binding, see `docs/DESKTOP.md`.

## Tests

```bash
npm test          # 44 unit tests: prune, guard, adapters (jsdom)
npm run verify    # build + unit tests
```

End-to-end against a real Chrome, which is the only test that catches MV3
module loading, content-script injection, and shadow DOM:

```bash
node tests/serve.mjs &                       # fixture on :9334
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --remote-debugging-port=9333 \
  --user-data-dir=/tmp/pf-profile \
  --enable-unsafe-extension-debugging about:blank &
node tests/e2e.mjs                           # 17 checks
```

Chrome 137+ removed `--load-extension`, so the test loads the extension through
the CDP `Extensions.loadUnpacked` API instead. See `docs/TESTING.md`.

## Modes

| Mode | Behaviour |
| --- | --- |
| `speed` | Aggressive compression, minimal framing, temperature 0.1 |
| `balanced` | Clean structure, keeps nuance and acceptance criteria |
| `quality` | Full spec from stated intent; flags genuine ambiguity as an open question |

Target profiles (`claude`, `gpt`, `gemini`, `minimax`, `fast`, `generic`) change
the output *structure* — XML sections for Claude, markdown for GPT-class, a flat
directive for small chat models. They do not change which model compiles.

## Known limits

- **`score_threshold` equivalent does not exist**, so a rewrite is all-or-nothing.
  That is deliberate: a partial rewrite is harder to reason about than a
  verified one or a safe fallback.
- **Voice dictation is not built in.** The tool handles text; pair it with your
  OS or browser dictation.
- **Guard heuristics are shape-based.** It catches identifiers, versions, URLs,
  paths, flags, and numbers. A lowercase real-world library name that was never
  mentioned can still slip through, because no shape distinguishes `bcrypt` from
  ordinary English. The compiler prompt forbids it; the guard cannot prove it.
- **Not tested on every editor.** Textarea, contenteditable, ProseMirror, and
  Slate paths are covered by tests; Lexical, Monaco, and CodeMirror 6 are not.
