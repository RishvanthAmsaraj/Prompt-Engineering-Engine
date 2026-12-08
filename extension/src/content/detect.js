/**
 * Auto-detect the target model from the host page.
 *
 * The compiled prompt should be formatted for the model the user is actually
 * talking to, so they should not have to set it. Detection is layered by
 * confidence, and a wrong guess is cheap: profiles only change output
 * structure, never meaning, and the selector stays editable.
 *
 * Order matters. A host's own model selector is stronger evidence than the
 * hostname, and the hostname is stronger than a guess.
 */

/** Hostname to profile. Unambiguous, so high confidence. */
const HOST_MAP = [
  { test: /claude\.ai$/i, profile: 'claude' },
  { test: /chatgpt\.com$|openai\.com$/i, profile: 'gpt' },
  { test: /gemini\.google\.com$|aistudio\.google\.com$/i, profile: 'gemini' },
  { test: /chat\.deepseek\.com$/i, profile: 'fast' },
  { test: /grok\.com$|x\.com$/i, profile: 'fast' },
  { test: /minimax/i, profile: 'minimax' },
  { test: /perplexity\.ai$/i, profile: 'fast' },
  { test: /copilot\.microsoft\.com$/i, profile: 'gpt' },
];

/**
 * Model names that appear in a host's own selector. Checked against visible
 * text, so "Claude Sonnet 4.5" resolves even on an unknown host.
 */
const NAME_MAP = [
  { re: /\bclaude\b/i, profile: 'claude' },
  { re: /\bgpt-?\d|chatgpt|\bo[134]-/i, profile: 'gpt' },
  { re: /\bgemini\b/i, profile: 'gemini' },
  { re: /\bminimax\b/i, profile: 'minimax' },
  { re: /\bllama|\bmistral|\bqwen|\bdeepseek|\bgrok\b/i, profile: 'fast' },
];

/**
 * Detect the target profile for the current page.
 *
 * @param {Document} [doc]
 * @returns {{profile: string, confidence: 'high'|'medium'|'low', reason: string}}
 */
export function detectProfile(doc = document) {
  const host = (location.hostname || '').toLowerCase();

  for (const { test, profile } of HOST_MAP) {
    if (test.test(host)) {
      return { profile, confidence: 'high', reason: `host ${host}` };
    }
  }

  // A model selector on the page is strong evidence even on an unknown host.
  const selectorText = readModelSelector(doc);
  if (selectorText) {
    for (const { re, profile } of NAME_MAP) {
      if (re.test(selectorText)) {
        return { profile, confidence: 'medium', reason: `selector "${selectorText.slice(0, 40)}"` };
      }
    }
  }

  // Page title is weaker, but catches self-hosted front ends.
  const title = doc.title || '';
  for (const { re, profile } of NAME_MAP) {
    if (re.test(title)) {
      return { profile, confidence: 'low', reason: `title "${title.slice(0, 40)}"` };
    }
  }

  return { profile: 'generic', confidence: 'low', reason: 'no signal' };
}

/** Read text from elements that plausibly hold a model name. */
function readModelSelector(doc) {
  const selectors = [
    '[data-testid*="model" i]',
    '[aria-label*="model" i]',
    'button[aria-haspopup][class*="model" i]',
    '[class*="model-selector" i]',
    '[class*="modelSelector" i]',
  ];
  for (const sel of selectors) {
    for (const el of doc.querySelectorAll(sel)) {
      const text = (el.innerText || el.textContent || '').trim();
      // Guard against catching a whole panel: a model name is short.
      if (text && text.length <= 48) return text;
    }
  }
  return '';
}
