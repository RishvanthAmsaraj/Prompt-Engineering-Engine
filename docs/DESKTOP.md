# Desktop setup

The desktop side works through the **clipboard**, not the DOM, so it reaches
every application: Electron apps (Hermes desktop), terminals (Claude Code),
native editors, IDEs, anything a browser extension cannot touch.

The flow is: **select text → hotkey → paste.**

## 1. Install

Requires Node 18+. No native code, no build step.

```bash
cd PromptForge
npm install
node desktop/cli.mjs --config      # confirm the toolchain works
```

Optional, to get `pfc` on your PATH:

```bash
npm link
```

## 2. Give it a key

The desktop side reads keys from the **environment**, never from a config file:

```bash
export MINIMAX_API_KEY=...        # or ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY
export PF_API_KEY=...             # explicit override, wins over the above
```

Put the export in your shell profile so it survives new terminals. Without a
key the tool still strips filler locally and says so.

Non-secret settings persist in `~/.config/promptforge/config.json`:

```bash
pfc --profile gpt --mode speed --save
```

## 3. Bind a hotkey

The CLI is deliberately not a background app with its own global shortcut:
that needs Accessibility permissions on macOS and native code on Windows.
Instead, bind your OS's own tool to it, which you already trust.

### macOS

**Shortcuts app** (built in, no install):

1. New Shortcut → **Run Shell Script**
2. Script: `pfc` (or the full path to `desktop/cli.mjs`)
3. Assign a keyboard shortcut, e.g. `⌃⌥P`

**Raycast / Alfred:** add a Script Command with the same script.

To keep the daemon running at login, save this as
`~/Library/LaunchAgents/so.promptforge.daemon.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>so.promptforge.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/Users/YOU/PromptForge/desktop/server.mjs</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
```

Then `launchctl load ~/Library/LaunchAgents/so.promptforge.daemon.plist`.

### Windows

**PowerToys Run** or **AutoHotkey**:

```ahk
^!p::Run "node C:\path\to\PromptForge\desktop\cli.mjs"
```

### Linux

**xbindkeys** (`~/.xbindkeysrc`):

```
"node ~/PromptForge/desktop/cli.mjs"
  control + alt + p
```

For a login-persistent daemon, a systemd user unit:

```ini
# ~/.config/systemd/user/promptforge.service
[Unit]
Description=PromptForge daemon

[Service]
ExecStart=/usr/bin/node %h/PromptForge/desktop/server.mjs
Restart=on-failure

[Install]
WantedBy=default.target
```

Then `systemctl --user enable --now promptforge`.

## 4. Using it

**Anywhere:** select text, press the hotkey, paste.

**In a terminal (Claude Code):** pipe it.

```bash
pfc --stdin < notes.txt > prompt.txt
```

**From a script or editor plugin:** call the daemon.

```bash
curl -s -X POST http://127.0.0.1:8787/compile \
  -H 'Content-Type: application/json' \
  -d '{"text":"um so like I want to uh refactor the auth module","profile":"claude","mode":"speed"}'
```

## Flags worth knowing

| Flag | Effect |
| --- | --- |
| `--local` | Strip filler only. No model call, no network, instant. |
| `--print` | Compile the clipboard but do not write it back. |
| `--json` | Machine-readable result, including the guard's verdict. |
| `--profile` / `--mode` | Override the saved defaults for one call. |
| `--config` | Show resolved settings, key source, and clipboard tool. |

## Troubleshooting

**"Could not read the clipboard"** — Linux needs `xclip` or `wl-clipboard`.
On Wayland, `xclip` writes to a clipboard nothing reads, so the tool prefers
`wl-copy` when `WAYLAND_DISPLAY` is set.

**Hotkey does nothing** — the shell your hotkey runs in probably has no
`PATH` and no key. Use absolute paths in the script, and export the key in a
file the script sources.

**"No API key"** — the key must be in the environment of the process that runs
`pfc`, which for a hotkey is your OS tool's shell, not your terminal.
