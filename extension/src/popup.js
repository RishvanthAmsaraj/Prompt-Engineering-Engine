/**
 * Toolbar popup: a setup check, not a control panel.
 *
 * The real interaction happens in the page, so this only answers "is it
 * configured?" and points at the options page. It never reads the key itself;
 * it asks the service worker, which reports only whether one is present.
 */

import { PROVIDERS } from './lib/providers.js';

const statusEl = document.getElementById('status');

async function init() {
  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: 'pf:settings' });
  } catch (err) {
    statusEl.textContent = `Extension worker unavailable: ${err?.message || err}`;
    return;
  }

  if (!res?.ok) {
    statusEl.textContent = 'Could not read settings.';
    return;
  }

  const s = res.settings;
  const provider = PROVIDERS[s.providerId] || PROVIDERS.anthropic;
  const needsKey = s.providerId !== 'local';

  statusEl.replaceChildren();
  const line = document.createElement('div');
  const strong = document.createElement('b');
  strong.textContent = provider.label;
  line.append(strong, document.createTextNode(` · ${s.mode} mode`));
  statusEl.append(line);

  const detail = document.createElement('div');
  if (needsKey && !res.hasKey) {
    detail.textContent = `No API key set for ${provider.label}. Add one in options.`;
    detail.style.color = '#ffb86b';
  } else {
    detail.textContent = res.hasKey || !needsKey ? 'Ready.' : 'Ready.';
    detail.style.color = '#5fe0a8';
  }
  statusEl.append(detail);
}

document.getElementById('options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

init();
