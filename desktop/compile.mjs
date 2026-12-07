/**
 * Shared compile pipeline for the desktop surfaces.
 *
 * Deliberately the same modules the extension uses. There is one compiler, so
 * the guard's guarantees cannot drift between the browser and the desktop: if
 * the extension refuses to drop a requirement, so does the CLI.
 */

import { prune } from '../extension/src/compiler/prune.js';
import { getProfile } from '../extension/src/compiler/profiles.js';
import { buildCompileRequest, estimateTokens, MODES } from '../extension/src/compiler/compile.js';
import { selectResult } from '../extension/src/compiler/guard.js';
import { callProvider, getProvider } from '../extension/src/lib/providers.js';
import { apiKeyFor } from './config.mjs';

/**
 * @param {object} opts
 * @param {string} opts.raw
 * @param {object} opts.settings      from loadConfig
 * @param {string} [opts.profile]
 * @param {string} [opts.mode]
 * @param {string} [opts.contextHint]
 * @param {boolean} [opts.localOnly]  skip the model call entirely
 * @returns {Promise<object>}
 */
export async function compile({ raw, settings, profile, mode, contextHint, localOnly = false }) {
  const input = String(raw ?? '');
  if (!input.trim()) return { ok: false, error: 'Nothing to rewrite.' };

  // Stage 1: deterministic prune. Always runs, always safe, costs nothing.
  const pruned = prune(input);
  const beforeTokens = estimateTokens(input);

  if (!pruned.text.trim()) {
    return { ok: false, error: 'That was all filler, nothing to send.' };
  }

  const profileId = profile || settings.targetProfile;
  const modeId = MODES[mode] ? mode : settings.mode;
  const prof = getProfile(profileId);
  const prunedTokens = estimateTokens(pruned.text);

  // Local-only mode: the user asked for no model call (or has no key).
  const provider = getProvider(settings.providerId);
  const key = apiKeyFor(settings.providerId);
  const needsKey = settings.providerId !== 'local';

  if (localOnly || (needsKey && !key)) {
    const why = localOnly
      ? 'Local-only mode.'
      : `No API key for ${provider.label} (set ${provider.id === 'local' ? 'nothing' : 'PF_API_KEY'}).`;
    return {
      ok: true,
      text: pruned.text,
      original: input,
      verified: true,
      modelUsed: false,
      note: `${why} Filler stripped locally.`,
      profile: prof.label,
      mode: modeId,
      provider: 'local prune',
      tokens: { before: beforeTokens, after: prunedTokens },
    };
  }

  // Stage 2: model compile.
  const request = buildCompileRequest({
    pruned: pruned.text,
    profile: prof,
    mode: modeId,
    contextHint: contextHint || settings.contextHint,
  });

  let completion;
  try {
    completion = await callProvider({
      providerId: settings.providerId,
      apiKey: key,
      model: settings.model || undefined,
      endpointOverride: settings.endpointOverride || undefined,
      request,
    });
  } catch (err) {
    return {
      ok: true,
      text: pruned.text,
      original: input,
      verified: true,
      modelUsed: false,
      note: `${err.message} Filler stripped locally instead.`,
      profile: prof.label,
      mode: modeId,
      provider: 'local prune',
      tokens: { before: beforeTokens, after: prunedTokens },
    };
  }

  // Stage 3: verify. A rewrite that lost or invented content is discarded.
  const selected = selectResult(pruned.text, completion);
  const text = selected.text;
  const afterTokens = estimateTokens(text);

  return {
    ok: true,
    text,
    original: input,
    verified: selected.verified,
    modelUsed: true,
    note: selected.verified ? '' : `Rewrite rejected (${describe(selected.detail)}). Used the safe version.`,
    guardDetail: selected.verified
      ? { dropped: [], invented: [] }
      : { dropped: selected.detail.dropped, invented: selected.detail.invented },
    profile: prof.label,
    mode: modeId,
    provider: provider.label,
    tokens: { before: beforeTokens, after: afterTokens, pruned: prunedTokens },
  };
}

function describe(detail) {
  const parts = [];
  if (detail.dropped?.length) parts.push(`dropped: ${detail.dropped.slice(0, 6).join(', ')}`);
  if (detail.invented?.length) parts.push(`invented: ${detail.invented.slice(0, 6).join(', ')}`);
  return parts.length ? parts.join('; ') : detail.reason;
}
