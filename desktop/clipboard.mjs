/**
 * Cross-platform clipboard access.
 *
 * The desktop story is "select, hotkey, paste": read the selection from the
 * clipboard, compile it, write it back. That works in every application on
 * every OS, including Electron apps (Hermes desktop) and terminals (Claude
 * Code), where no browser extension can reach.
 *
 * Each platform gets its native tool. No native code and no npm dependency,
 * so there is nothing to compile and nothing to break on an OS upgrade.
 */

import { spawn } from 'node:child_process';

/**
 * @typedef {Object} Clipboard
 * @property {() => Promise<string>} read
 * @property {(t: string) => Promise<void>} write
 * @property {string} name
 */

function run(cmd, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} exited ${code}: ${err.trim()}`));
    });
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
}

/** macOS: pbpaste / pbcopy, always present. */
const mac = {
  name: 'pbcopy/pbpaste',
  read: () => run('pbpaste', []),
  write: (t) => run('pbcopy', [], t),
};

/**
 * Windows: `clip` writes, PowerShell reads. `clip` mangles non-ASCII on some
 * builds, so writes go through PowerShell too, which handles UTF-8 reliably.
 */
const win = {
  name: 'powershell',
  read: () => run('powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw']),
  write: (t) =>
    run('powershell', ['-NoProfile', '-Command', '$input | Set-Clipboard'], t),
};

/**
 * Linux: Wayland and X11 use different tools. Try both, and prefer Wayland when
 * WAYLAND_DISPLAY is set, because an X11 tool on a Wayland session silently
 * writes to a clipboard nothing reads.
 */
const linux = {
  name: 'wl-clipboard/xclip',
  async read() {
    if (process.env.WAYLAND_DISPLAY) {
      try {
        return await run('wl-paste', ['--no-newline']);
      } catch {
        /* fall through to X11 */
      }
    }
    try {
      return await run('xclip', ['-selection', 'clipboard', '-o']);
    } catch {
      return run('xsel', ['--clipboard', '--output']);
    }
  },
  async write(text) {
    if (process.env.WAYLAND_DISPLAY) {
      try {
        await run('wl-copy', [], text);
        return;
      } catch {
        /* fall through to X11 */
      }
    }
    try {
      await run('xclip', ['-selection', 'clipboard'], text);
    } catch {
      await run('xsel', ['--clipboard', '--input'], text);
    }
  },
};

/** @returns {Clipboard} */
export function clipboardFor(platform = process.platform) {
  if (platform === 'darwin') return mac;
  if (platform === 'win32') return win;
  return linux;
}

/** True when a clipboard tool is actually available on this machine. */
export async function clipboardAvailable() {
  try {
    await clipboardFor().read();
    return true;
  } catch {
    return false;
  }
}
