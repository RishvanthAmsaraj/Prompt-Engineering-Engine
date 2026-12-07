# Security

## API keys

**Never in a file, always in the environment.**

- The browser extension stores its key in `chrome.storage.local`, read only by
  the background service worker. No content script and no page ever sees it.
- The desktop CLI reads keys from environment variables (`PF_API_KEY`, or the
  provider's conventional variable). `~/.config/promptforge/config.json` holds
  non-secret settings only, and `saveConfig()` strips any key field before
  writing.
- The local daemon binds to `127.0.0.1` only and never returns a key in any
  response.

If you believe a key has leaked, rotate it at the provider first. Removing it
from this machine is not sufficient, because it may already be in a transcript
or a log.

## Reporting a vulnerability

Do not open a public issue for a security bug.

Use GitHub's private vulnerability reporting on this repository, or contact the
maintainer directly. Please include:

- what the issue is and what an attacker gains
- the smallest reproduction you have
- whether it affects the extension, the desktop CLI, or the daemon

You can expect an acknowledgement within a few days. There is no bug bounty.

## Threat model

**In scope**

- A hostile web page trying to read the extension's API key.
- A rewrite injecting HTML or script into a host page. The content script uses
  `execCommand('insertText')`, which inserts literal text, and the markdown
  path builds DOM nodes without ever assigning `innerHTML`.
- A rewrite silently dropping a requirement or inventing a library. This is the
  product's core risk, handled by `compiler/guard.js`, which discards a rewrite
  that loses or invents content.
- The daemon being reachable off-machine. It binds to loopback and caps request
  bodies at 512 kB.

**Out of scope**

- A user who pastes a secret into a prompt. PromptForge processes what you give
  it and sends it to the provider you configured.
- A compromised browser profile or a malicious extension with `storage`
  permission. It could read the extension's key, and nothing here prevents that.
- The provider seeing your prompts. That is what you configured it to do.

## Permissions

The extension requests `storage`, `activeTab`, and `scripting`, with
`<all_urls>` as an **optional** host permission and the provider endpoints as
regular host permissions. It has no page overrides and no bundled features:
a single-purpose extension is a Chrome Web Store requirement, and bundling
unrelated functionality previously caused a rejection on a sibling project.

## Known limitations

- The guard's invention check is shape-based. It catches identifiers, versions,
  URLs, paths, flags, and numbers. A lowercase real-world library name that was
  never mentioned can slip through, because no shape separates `bcrypt` from
  ordinary English. The compiler prompt forbids it; the guard cannot prove it.
- Undo restores the pre-rewrite string. It does not restore a host editor's
  internal undo stack, so a host's own Ctrl+Z may behave differently after a
  rewrite.
