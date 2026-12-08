/**
 * Options page logic.
 *
 * The API key is written to `chrome.storage.local`, read only by the service
 * worker. Nothing here sends the key anywhere except the provider the user
 * picked, and "Test connection" goes through the service worker so the key
 * never touches a page context.
 */

import { PROVIDERS, PROVIDER_ORDER } from './lib/providers.js';
import { PROFILES, PROFILE_ORDER } from './compiler/profiles.js';

const $ = (id) => document.getElementById(id);

const DEFAULTS = {
  // Local by default: free, instant, and no key. A model is an upgrade the
  // user opts into, not a requirement.
  engine: 'local',
  providerId: 'anthropic',
  model: '',
  targetProfile: 'claude',
  mode: 'balanced',
  contextHint: 'general',
  endpointOverride: '',
};

function setStatus(text, kind = '') {
  const el = $('status');
  el.textContent = text;
  el.dataset.kind = kind;
}

function fillSelect(sel, ids, labelOf) {
  sel.replaceChildren(
    ...ids.map((id) => {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = labelOf(id);
      return o;
    })
  );
}

function syncProviderUi() {
  const p = PROVIDERS[$('provider').value];
  $('key').placeholder = p.keyHint;
  $('keyHint').textContent =
    p.id === 'local'
      ? 'No key needed for a local server.'
      : `Stored locally. Sent only to ${p.label}.`;
  $('endpointWrap').hidden = p.id !== 'local';
}

/**
 * The provider card is only meaningful when the model engine is selected.
 * Hiding it when local is chosen removes the main source of confusion on this
 * page: a key field that does nothing.
 */
function syncEngineUi() {
  const engine = document.querySelector('input[name="engine"]:checked')?.value || 'local';
  $('providerCard').hidden = engine !== 'model';
  $('test').hidden = engine !== 'model';
}

function selectedEngine() {
  return document.querySelector('input[name="engine"]:checked')?.value || 'local';
}

async function load() {
  fillSelect($('provider'), PROVIDER_ORDER, (id) => PROVIDERS[id].label);
  fillSelect($('targetProfile'), PROFILE_ORDER, (id) => PROFILES[id].label);

  const stored = await chrome.storage.local.get(['pf_settings', 'pf_apiKey']);
  const s = { ...DEFAULTS, ...(stored.pf_settings || {}) };

  $('provider').value = s.providerId;
  $('model').value = s.model;
  $('targetProfile').value = s.targetProfile;
  $('mode').value = s.mode;
  $('contextHint').value = s.contextHint;
  $('endpoint').value = s.endpointOverride;
  $('key').value = stored.pf_apiKey || '';

  const radio = document.querySelector(`input[name="engine"][value="${s.engine}"]`);
  if (radio) radio.checked = true;

  syncProviderUi();
  syncEngineUi();
}

async function save() {
  const settings = {
    engine: selectedEngine(),
    providerId: $('provider').value,
    model: $('model').value.trim(),
    targetProfile: $('targetProfile').value,
    mode: $('mode').value,
    contextHint: $('contextHint').value,
    endpointOverride: $('endpoint').value.trim(),
  };
  const key = $('key').value.trim();

  const payload = { pf_settings: settings };
  // Only write the key when the field has content, so saving other settings
  // cannot blank a key the user did not touch.
  if (key) payload.pf_apiKey = key;
  await chrome.storage.local.set(payload);
  setStatus('Saved.', 'ok');
}

async function test() {
  await save();
  setStatus('Testing...');
  const sample =
    'um so like basically I want to uh build a login page with email and password, ' +
    'and it should not use any external libraries, and like it needs rate limiting too';

  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: 'pf:compile', raw: sample, mode: 'speed' });
  } catch (err) {
    setStatus(`Could not reach the extension worker: ${err?.message || err}`, 'err');
    return;
  }

  if (res?.ok) {
    const saved = res.tokens.before - res.tokens.after;
    setStatus(
      `Connected to ${res.provider}. ${res.tokens.before} -> ${res.tokens.after} tokens on a test prompt` +
        (saved > 0 ? ` (-${Math.round((saved / res.tokens.before) * 100)}%).` : '.'),
      'ok'
    );
  } else if (res?.fallback) {
    setStatus(`${res.error} The filler-stripping step works without a model.`, 'err');
  } else {
    setStatus(res?.error || 'Test failed.', 'err');
  }
}

$('provider').addEventListener('change', syncProviderUi);
for (const r of document.querySelectorAll('input[name="engine"]')) {
  r.addEventListener('change', syncEngineUi);
}
$('save').addEventListener('click', save);
$('test').addEventListener('click', test);

load().catch((err) => setStatus(`Could not load settings: ${err?.message || err}`, 'err'));
