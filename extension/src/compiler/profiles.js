/**
 * Model profiles: per-target framing rules for the compiled prompt.
 *
 * A profile does NOT change what the user asked for. It changes how the
 * extracted intent is laid out, because different model families respond to
 * different structures. Claude models are trained on XML-delimited sections;
 * GPT-class models do well with markdown headers; fast chat models do better
 * with a single flat directive and no ceremony.
 *
 * Every profile is data, so adding a target is a new entry here and nothing
 * else. The compiler never branches on a model name.
 */

/**
 * @typedef {Object} ModelProfile
 * @property {string} id            stable key, used in settings and storage
 * @property {string} label         shown in the selector
 * @property {string} vendor        provider family, for grouping in the UI
 * @property {'xml'|'markdown'|'flat'} structure  how to lay out sections
 * @property {boolean} wantsVerification  append explicit acceptance criteria
 * @property {boolean} wantsSteps   ask for numbered deliverables
 * @property {number} maxSectionChars  soft cap before a section is trimmed
 * @property {string} [systemHint]  model-specific guidance for the compiler LLM
 */

/** @type {Record<string, ModelProfile>} */
export const PROFILES = {
  claude: {
    id: 'claude',
    label: 'Claude',
    vendor: 'Anthropic',
    structure: 'xml',
    wantsVerification: true,
    wantsSteps: true,
    maxSectionChars: 1200,
    systemHint:
      'Target is Claude. Use XML tags (<task>, <constraints>, <context>, <acceptance>) to delimit sections. ' +
      'Claude responds well to explicit success criteria and to being told what NOT to do.',
  },
  gpt: {
    id: 'gpt',
    label: 'GPT',
    vendor: 'OpenAI',
    structure: 'markdown',
    wantsVerification: true,
    wantsSteps: true,
    maxSectionChars: 1200,
    systemHint:
      'Target is a GPT-class model. Use markdown headers (## Task, ## Constraints, ## Acceptance). ' +
      'Prefer explicit deliverables over open-ended instructions.',
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    vendor: 'Google',
    structure: 'markdown',
    wantsVerification: false,
    wantsSteps: true,
    maxSectionChars: 1500,
    systemHint:
      'Target is Gemini. Use markdown headers. Gemini handles long context well, so preserve nuance rather than compressing.',
  },
  minimax: {
    id: 'minimax',
    label: 'MiniMax',
    vendor: 'MiniMax',
    structure: 'markdown',
    wantsVerification: true,
    wantsSteps: false,
    maxSectionChars: 1000,
    systemHint:
      'Target is MiniMax. Use markdown headers and keep sections short. State the deliverable in the first line.',
  },
  fast: {
    id: 'fast',
    label: 'Fast / small chat model',
    vendor: 'Generic',
    structure: 'flat',
    wantsVerification: false,
    wantsSteps: false,
    maxSectionChars: 600,
    systemHint:
      'Target is a small, fast chat model. Emit ONE flat directive with no headers, no preamble, and no restatement. ' +
      'Put the action first.',
  },
  generic: {
    id: 'generic',
    label: 'Generic / model-agnostic',
    vendor: 'Generic',
    structure: 'markdown',
    wantsVerification: true,
    wantsSteps: true,
    maxSectionChars: 1200,
    systemHint: 'Target is unknown. Use plain markdown headers and explicit constraints. Avoid vendor-specific syntax.',
  },
};

/** Display order for the selector. */
export const PROFILE_ORDER = ['claude', 'gpt', 'gemini', 'minimax', 'fast', 'generic'];

/**
 * Resolve a profile id, falling back to generic rather than throwing.
 * A stale saved setting must never break the rewrite.
 * @param {string} id
 * @returns {ModelProfile}
 */
export function getProfile(id) {
  return PROFILES[id] || PROFILES.generic;
}

/**
 * Open/close tokens for a profile's structure.
 * @param {ModelProfile} profile
 */
export function sectionTokens(profile) {
  switch (profile.structure) {
    case 'xml':
      return { open: (name) => `<${name}>`, close: (name) => `</${name}>`, heading: (name) => name };
    case 'flat':
      // Flat profiles still need separators when multiple sections exist,
      // otherwise the sections run together. A blank line is the least ceremony.
      return { open: () => '', close: () => '', heading: (name) => `${name}:` };
    case 'markdown':
    default:
      return { open: () => '', close: () => '', heading: (name) => `## ${name}` };
  }
}
