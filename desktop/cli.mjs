#!/usr/bin/env node
/**
 * `pfc` — the desktop prompt compiler.
 *
 * Works in any application on any OS, because it goes through the clipboard
 * rather than the DOM. That covers Electron apps (Hermes desktop), terminals
 * (Claude Code), native editors, and anything else a browser extension cannot
 * reach.
 *
 * Usage
 *   pfc                      compile the clipboard, write the result back
 *   pfc --text "..."         compile a literal string, print to stdout
 *   pfc --stdin              read stdin, print to stdout (pipes, scripts)
 *   pfc --profile gpt        target profile: claude|gpt|gemini|minimax|fast|generic
 *   pfc --mode speed         speed|balanced|quality
 *   pfc --local              filler-strip only, no model call, no network
 *   pfc --json               machine-readable output
 *   pfc --print              compile the clipboard but do not write it back
 *   pfc --serve [--port N]   run the local HTTP daemon
 *   pfc --config             show resolved settings and where they came from
 *
 * Exit codes: 0 ok, 1 nothing to do, 2 usage error.
 */

import { clipboardFor, clipboardAvailable } from './clipboard.mjs';
import { loadConfig, saveConfig, apiKeyFor, CONFIG_FILE } from './config.mjs';
import { compile } from './compile.mjs';
import { PROFILES, PROFILE_ORDER } from '../extension/src/compiler/profiles.js';
import { MODES } from '../extension/src/compiler/compile.js';
import { PROVIDERS, PROVIDER_ORDER } from '../extension/src/lib/providers.js';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : fallback;
};

/**
 * Read stdin to EOF.
 *
 * `fs/promises.readFile(0)` does not accept a file descriptor, so piping into
 * `--stdin` failed with a type error. Reading the stream works for pipes and
 * for redirected files.
 */
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function usage(code = 0) {
  console.log(`pfc - prompt compiler

  pfc                     compile the clipboard and write it back
  pfc --text "..."        compile a literal string
  pfc --stdin             read stdin
  pfc --profile <id>      ${PROFILE_ORDER.join(' | ')}
  pfc --mode <id>         ${Object.keys(MODES).join(' | ')}
  pfc --local             strip filler only (no model call, no network)
  pfc --print             do not write back to the clipboard
  pfc --json              machine-readable output
  pfc --serve [--port N]  run the local HTTP daemon (default 8787)
  pfc --config            show resolved settings
  pfc --save              persist --profile/--mode/--provider as defaults
  pfc --help              this text

Providers: ${PROVIDER_ORDER.join(', ')}
Config:    ${CONFIG_FILE}
Keys:      read from the environment, never stored in config`);
  process.exit(code);
}

async function main() {
  if (flag('help') || flag('h')) usage(0);
  if (argv.length && argv[0] === 'help') usage(0);

  const { settings, warning } = await loadConfig();
  if (warning) console.error(`note: ${warning}`);

  if (flag('config')) {
    const key = apiKeyFor(settings.providerId);
    console.log(
      JSON.stringify(
        {
          configFile: CONFIG_FILE,
          settings,
          provider: PROVIDERS[settings.providerId]?.label,
          apiKeyPresent: Boolean(key),
          apiKeySource: process.env.PF_API_KEY
            ? 'PF_API_KEY'
            : key
              ? 'provider env var'
              : 'none',
          clipboard: clipboardFor().name,
          clipboardAvailable: await clipboardAvailable(),
        },
        null,
        2
      )
    );
    return;
  }

  if (flag('save')) {
    const next = { ...settings };
    if (opt('profile')) next.targetProfile = opt('profile');
    if (opt('mode')) next.mode = opt('mode');
    if (opt('provider')) next.providerId = opt('provider');
    const file = await saveConfig(next);
    console.log(`saved to ${file}`);
    return;
  }

  if (flag('serve')) {
    const { startServer } = await import('./server.mjs');
    await startServer({ port: Number(opt('port', 8787)), settings });
    return; // keeps running
  }

  const profile = opt('profile');
  const mode = opt('mode');
  if (profile && !PROFILES[profile]) {
    console.error(`unknown profile "${profile}". Try: ${PROFILE_ORDER.join(', ')}`);
    process.exit(2);
  }
  if (mode && !MODES[mode]) {
    console.error(`unknown mode "${mode}". Try: ${Object.keys(MODES).join(', ')}`);
    process.exit(2);
  }

  // --- input ---------------------------------------------------------
  let raw;
  let fromClipboard = false;
  if (opt('text')) {
    raw = opt('text');
  } else if (flag('stdin')) {
    raw = await readStdin();
  } else {
    fromClipboard = true;
    try {
      raw = await clipboardFor().read();
    } catch (err) {
      console.error(
        `Could not read the clipboard (${err.message}).\n` +
          `Use --text "..." or --stdin instead, or install a clipboard tool ` +
          `(xclip / wl-clipboard on Linux).`
      );
      process.exit(2);
    }
  }

  if (!raw || !raw.trim()) {
    console.error('Nothing to rewrite.');
    process.exit(1);
  }

  // --- compile -------------------------------------------------------
  const res = await compile({
    raw,
    settings,
    profile,
    mode,
    localOnly: flag('local'),
  });

  if (!res.ok) {
    console.error(res.error || 'Nothing to rewrite.');
    process.exit(1);
  }

  // --- output --------------------------------------------------------
  if (flag('json')) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    const saved = res.tokens.before - res.tokens.after;
    const pct = res.tokens.before ? Math.round((saved / res.tokens.before) * 100) : 0;
    const delta =
      saved > 0
        ? `${res.tokens.before} -> ${res.tokens.after} tokens (-${pct}%)`
        : saved < 0
          ? `${res.tokens.before} -> ${res.tokens.after} tokens (+${Math.abs(pct)}%, structure)`
          : `${res.tokens.after} tokens (unchanged)`;

    if (fromClipboard && !flag('print')) {
      await clipboardFor().write(res.text);
      console.error(`Compiled and copied back to the clipboard. ${delta}`);
      if (res.note) console.error(res.note);
      // The compiled text is on the clipboard; printing it too would be noise.
    } else {
      process.stdout.write(res.text.endsWith('\n') ? res.text : res.text + '\n');
      console.error(delta);
      if (res.note) console.error(res.note);
    }
  }
}

main().catch((err) => {
  console.error(`pfc failed: ${err?.message || err}`);
  process.exit(1);
});
