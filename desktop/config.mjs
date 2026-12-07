/**
 * Desktop configuration.
 *
 * Keys come from the environment, never from a file committed to the repo.
 * Resolution order per provider:
 *   1. PF_API_KEY                     (explicit override)
 *   2. the provider's conventional var (ANTHROPIC_API_KEY, OPENAI_API_KEY, ...)
 *   3. nothing -> the local prune still works, the model call is skipped
 *
 * Non-secret settings live in ~/.config/promptforge/config.json so they survive
 * across sessions and can be edited without touching env vars.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const CONFIG_DIR = path.join(homedir(), '.config', 'promptforge');
export const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

/** Conventional environment variable per provider. */
const ENV_KEYS = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  minimax: 'MINIMAX_API_KEY',
  gemini: 'GEMINI_API_KEY',
  local: '',
};

export const DEFAULTS = {
  providerId: 'minimax',
  model: '',
  targetProfile: 'claude',
  mode: 'balanced',
  contextHint: 'general',
  endpointOverride: '',
};

/**
 * Read settings, merged over defaults.
 * A malformed config file must not stop the tool: fall back to defaults and say so.
 */
export async function loadConfig() {
  let file = {};
  let warning = '';
  try {
    const raw = await readFile(CONFIG_FILE, 'utf8');
    file = JSON.parse(raw);
    if (typeof file !== 'object' || file === null) {
      file = {};
      warning = 'config.json was not an object; using defaults';
    }
  } catch (err) {
    if (err.code !== 'ENOENT') warning = `could not read ${CONFIG_FILE}: ${err.message}`;
  }

  const settings = { ...DEFAULTS, ...file };
  // Env overrides win, so a CI job or a one-off shell can redirect the tool.
  if (process.env.PF_PROVIDER) settings.providerId = process.env.PF_PROVIDER;
  if (process.env.PF_MODEL) settings.model = process.env.PF_MODEL;
  if (process.env.PF_PROFILE) settings.targetProfile = process.env.PF_PROFILE;
  if (process.env.PF_MODE) settings.mode = process.env.PF_MODE;

  return { settings, warning };
}

/** Resolve the API key for a provider from the environment. */
export function apiKeyFor(providerId) {
  if (process.env.PF_API_KEY) return process.env.PF_API_KEY;
  const name = ENV_KEYS[providerId];
  return name ? process.env[name] || '' : '';
}

/** Persist non-secret settings. */
export async function saveConfig(settings) {
  await mkdir(CONFIG_DIR, { recursive: true });
  // Never write a key here, even if one somehow ended up in the object.
  const { apiKey, ...safe } = settings;
  await writeFile(CONFIG_FILE, JSON.stringify(safe, null, 2) + '\n', 'utf8');
  return CONFIG_FILE;
}
