# Contributing

PromptForge is open source and meant to be built on. You don't need permission
to fork it, change it, or ship your own version.

## Ways to contribute

- **Add a model profile.** `extension/src/compiler/profiles.js` is a plain
  table. A new target is one entry: structure, verification preference, and a
  system hint. Nothing else branches on model name.
- **Add a provider.** `extension/src/lib/providers.js` needs a request shaper
  and a response extractor. OpenAI-compatible servers are one line.
- **Add an editor adapter.** `extension/src/content/adapters.js` is where the
  difficulty lives. Lexical, Monaco, and CodeMirror 6 are open gaps.
- **Improve the guard.** `extension/src/compiler/guard.js` decides what counts
  as information loss. If you find a false positive, add a test for it.

## Before you open a PR

```bash
npm run verify      # build + unit tests
```

If you touched the content script, also run the browser tests (see
`docs/TESTING.md`) — they catch MV3 module loading, injection, and shadow DOM,
which unit tests cannot.

## The rule that matters

The compiler may **delete tokens that carry no information**. It may not
paraphrase, compress meaning, or invent specifics. Every change to
`prune.js`, `compile.js`, or `guard.js` must preserve that. If a change makes
the output shorter but drops a requirement, it is not an improvement.

Two upstream projects measured this and refused to touch user prompts at all
(caveman, headroom). PromptForge takes the narrower position, so the guard has
to keep holding.

## Adding a profile: worked example

```js
// extension/src/compiler/profiles.js
myModel: {
  id: 'myModel',
  label: 'My Model',
  vendor: 'Acme',
  structure: 'markdown',        // xml | markdown | flat
  wantsVerification: true,
  wantsSteps: false,
  maxSectionChars: 1000,
  systemHint: 'Target is X. Prefer Y. Avoid Z.',
},
```

Then add the id to `PROFILE_ORDER` and write a test asserting a rewrite for that
profile keeps its requirements.

## Reporting a security issue

Do not open a public issue. See `SECURITY.md`.
