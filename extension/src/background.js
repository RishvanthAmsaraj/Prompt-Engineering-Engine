/**
 * Background service worker.
 *
 * The only place that reads the API key and calls a provider. Content scripts
 * message in and receive text back; they never see a credential. This is why
 * the extension has a service worker at all rather than calling the model
 * straight from the page.
 *
 * Pipeline for one compile:
 *   raw -> prune (local, free, always safe) -> LLM -> guard -> result
 *
 * The guard step is what makes the product safe to ship: if the model drops a
 * requirement or invents a library, the rewrite is discarded and the
 * deterministic prune result is returned instead. The user always gets
 * something correct.
 */

import { prune } from './compiler/prune.js';
import { getProfile } from './compiler/profiles.js';
import { buildCompileRequest, estimateTokens, MODES } from './compiler/compile.js';
import { selectResult } from './compiler/guard.js';
import { callProvider, getProvider, ProviderError } from './lib/providers.js';

const DEFAULTS = {
  providerId: 'anthropic',
  model: '',
  targetProfile: 'claude',
  mode: 'balanced',
  contextHint: 'general',
  endpointOverride: '',
  showDiff: true,
};

/** Providers in preference order, used to auto-select when no key is stored. */
const AUTO_ORDER = ['anthropic', 'openai', 'minimax', 'gemini'];

/** Read settings, filling in defaults so a fresh install works. */
async function getSettings() {
  const stored = await chrome.storage.local.get(['pf_settings', 'pf_apiKey', 'pf_keys']);
  const settings = { ...DEFAULTS, ...(stored.pf_settings || {}) };

  // Per-provider keys, so switching provider in options does not strand the
  // key you already entered for a different one.
  const keys = stored.pf_keys || {};
  if (stored.pf_apiKey && !keys[settings.providerId]) keys[settings.providerId] = stored.pf_apiKey;

  // If the chosen provider has no key but another one does, use that instead.
  // Previously the default was Anthropic, so a user with only a MiniMax key saw
  // every rewrite fall back to filler-stripping with a warning about a key
  // they never claimed to have.
  if (settings.providerId !== 'local' && !keys[settings.providerId]) {
    const withKey = AUTO_ORDER.find((id) => keys[id]);
    if (withKey) {
      settings.providerId = withKey;
      settings.autoSwitched = true;
    }
  }

  return { ...settings, apiKey: keys[settings.providerId] || '', keys };
}

/**
 * Run the full compile pipeline.
 * @param {{raw: string, profile?: string, mode?: string, contextHint?: string}} msg
 */
async function compile(msg) {
  const settings = await getSettings();
  const raw = String(msg.raw ?? '');

  if (!raw.trim()) {
    return { ok: false, error: 'Nothing to rewrite.' };
  }

  // Stage 1: deterministic prune. Always runs, always safe.
  const pruned = prune(raw);
  const beforeTokens = estimateTokens(raw);
  const afterPruneTokens = estimateTokens(pruned.text);

  // Nothing left after pruning means the input was only filler.
  if (!pruned.text.trim()) {
    return { ok: false, error: 'That was all filler, nothing to send.' };
  }

  const profileId = msg.profile || settings.targetProfile;
  const mode = MODES[msg.mode] ? msg.mode : settings.mode;
  const profile = getProfile(profileId);

  const provider = getProvider(settings.providerId);
  // A local server needs no key; every hosted provider does.
  if (settings.providerId !== 'local' && !settings.apiKey) {
    return {
      ok: false,
      error: `No API key set for ${provider.label}. Open PromptForge options to add one.`,
      // The prune result is still useful even without a model, so return it.
      fallback: pruned.text,
      tokens: { before: beforeTokens, after: afterPruneTokens },
    };
  }

  const request = buildCompileRequest({
    pruned: pruned.text,
    profile,
    mode,
    contextHint: msg.contextHint || settings.contextHint,
  });

  let completion;
  try {
    completion = await callProvider({
      providerId: settings.providerId,
      apiKey: settings.apiKey,
      model: settings.model || undefined,
      endpointOverride: settings.endpointOverride || undefined,
      request,
    });
  } catch (err) {
    const message = err instanceof ProviderError ? err.message : String(err?.message || err);
    return {
      ok: false,
      error: message,
      // Never strand the user: the local prune is a real improvement on its own.
      fallback: pruned.text,
      tokens: { before: beforeTokens, after: afterPruneTokens },
    };
  }

  // Stage 3: verify, and fall back when the model broke the rules.
  const selected = selectResult(pruned.text, completion);
  const text = selected.text;
  const afterTokens = estimateTokens(text);

  return {
    ok: true,
    text,
    original: raw,
    pruned: pruned.text,
    verified: selected.verified,
    // Surface why a rewrite was rejected; silent fallback would look like a bug.
    guardNote: selected.verified ? '' : selected.detail.reason,
    // Name the actual tokens. A count alone is not actionable: the user cannot
    // tell whether a requirement was lost or the guard is over-strict.
    guardDetail: selected.verified
      ? { dropped: [], invented: [] }
      : { dropped: selected.detail.dropped, invented: selected.detail.invented },
    profile: profile.label,
    mode,
    provider: provider.label,
    tokens: { before: beforeTokens, after: afterTokens, pruned: afterPruneTokens },
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'pf:compile') {
    compile(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true; // keep the channel open for the async response
  }

  if (msg?.type === 'pf:prune') {
    // Local-only path: no key, no network, no cost.
    const pruned = prune(String(msg.raw ?? ''));
    sendResponse({
      ok: true,
      text: pruned.text,
      tokens: { before: estimateTokens(msg.raw), after: estimateTokens(pruned.text) },
    });
    return false;
  }

  if (msg?.type === 'pf:settings') {
    getSettings().then((s) => {
      // Never echo the key back to a content script.
      const { apiKey, ...safe } = s;
      sendResponse({ ok: true, settings: safe, hasKey: Boolean(apiKey) });
    });
    return true;
  }

  return false;
});

// Keyboard shortcut: compile the focused composer.
chrome.commands?.onCommand?.addListener(async (command) => {
  if (command !== 'compile-prompt') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  chrome.tabs.sendMessage(tab.id, { type: 'pf:trigger' }).catch(() => {
    /* no content script on this page */
  });
});
