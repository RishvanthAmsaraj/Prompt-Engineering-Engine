# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-07

First release. Browser extension and desktop CLI, sharing one compiler.

### Added

**Compiler** (shared by every surface)

- `prune.js` — deterministic disfluency removal. Runs locally, costs nothing,
  and only deletes tokens that carry no information. Shields code fences,
  inline code, quoted strings, URLs, paths, CLI flags, and version numbers.
- `profiles.js` — per-target formatting as data: XML sections for Claude,
  markdown for GPT-class, a flat directive for small chat models.
- `compile.js` — system-prompt builder with seven absolute rules against
  dropping or inventing content, plus `speed` / `balanced` / `quality` modes.
- `guard.js` — verifies a rewrite kept every content token and invented no
  specifics. On failure the rewrite is discarded and the safe prune result
  ships instead.

**Browser extension** (Chrome MV3)

- Floating pill and popover in a shadow root, so host CSS cannot leak in.
- Adapters for textarea, contenteditable, ProseMirror, and Slate. React and Vue
  controlled inputs are written through the prototype value setter so the
  framework's change tracker sees the update.
- One-click undo that restores the original byte-identical, using the same code
  path as replace.
- Providers: Anthropic, OpenAI, MiniMax, Gemini, and local (Ollama / LM Studio).
- Token-reduction badge, and a named rejection reason when the guard refuses a
  rewrite.

**Desktop**

- `pfc` CLI that works through the clipboard, so it reaches Electron apps,
  terminals, and native editors that no extension can.
- Cross-platform clipboard: `pbcopy`/`pbpaste`, PowerShell, `wl-clipboard`,
  `xclip`, `xsel`.
- Local HTTP daemon on `127.0.0.1` for hotkey wrappers, Raycast scripts,
  Shortcuts, and editor plugins. Never returns a key.
- `--local` mode: filler stripping with no model call and no network.

**Project**

- 49 unit tests, 17 end-to-end checks against a real Chrome, 10 live checks
  against a real model.
- CI on Node 18/20/22, including a check that the bundle contains no bare
  imports and that no credential-shaped string is committed.
- `docs/TESTING.md`, `docs/DESKTOP.md`, `SECURITY.md`, `CONTRIBUTING.md`.

### Fixed

Found by running the live model path, which unit tests could not simulate
because model output varies between runs:

- The guard rejected a correct rewrite for dropping `needs` and `too`. Those
  carry no requirement; the stopword list had `need` but not its inflections
  and no adverbs.
- The guard rejected a correct rewrite for "inventing" `-limiting`, when the
  model hyphenated `rate-limiting`. The CLI-flag pattern matched a hyphen
  mid-word; it now requires a token boundary.
- The UI reported "Already tight, kept as is" when the rewrite had actually
  grown. It now reports the real direction and size.
- A rejection said only "dropped 2 content tokens". It now names them, which is
  what made the two guard bugs diagnosable.
- The pill did not appear for a composer that already contained text, because
  the UI was created lazily on input events.

### Known limitations

- The guard's invention check is shape-based. A lowercase real-world library
  name that was never mentioned can slip through.
- Lexical, Monaco, and CodeMirror 6 are not covered by adapter tests.
- Voice dictation is not built in; pair it with your OS or browser dictation.

[0.1.0]: https://github.com/RishvanthAmsaraj/Prompt-Engineering-Engine/releases/tag/v0.1.0
