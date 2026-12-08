import { renderXml } from './local.js';

/**
 * "Help Me Prompt" mode: ask targeted questions, then compile the answers.
 *
 * Why this exists
 * ---------------
 * Rewriting text you already wrote is only half the job. Often the hard part is
 * not phrasing, it is knowing what to specify: the model has to guess, and
 * guessing is where requirements get dropped.
 *
 * Asking the user the questions a good engineer would ask converts a vague idea
 * into a spec. This mode does that, then hands the result to the chat box.
 *
 * Everything is local. No model call, no API key, no cost.
 */

/**
 * The question set. Each entry is a plain-language question plus a hint about
 * what a useful answer looks like.
 *
 * These are ordered so the answers assemble into a coherent prompt: what it is,
 * what it does, what it must respect, then the details that are easy to forget.
 */
export const QUESTIONS = [
  {
    id: 'goal',
    question: 'What are you trying to get?',
    hint: 'One sentence. "A login page", "A study plan for my exam", "A fix for this bug".',
    required: true,
  },
  {
    id: 'features',
    question: 'What should it do or include?',
    hint: 'List the parts that matter. One per line is easiest.',
    required: true,
  },
  {
    id: 'audience',
    question: 'Who is it for, and how will they use it?',
    hint: 'A developer reading the code? A customer on a phone? You, next week?',
    required: false,
  },
  {
    id: 'constraints',
    question: 'Anything it must or must not do?',
    hint: 'Tech stack, style, limits, things to avoid. "No external libraries".',
    required: false,
  },
  {
    id: 'name',
    question: 'What should it be called?',
    hint: 'Optional. A name makes the result feel concrete.',
    required: false,
  },
];

/**
 * Split a multi-line answer into individual items.
 * @param {string} text
 * @returns {string[]}
 */
export function splitItems(text) {
  if (!text) return [];
  return text
    .split(/\n+|(?:^|\s)[-*•]\s+/)
    .map((s) => s.replace(/^\s*[-*•\d.)\s]+/, '').trim())
    .filter((s) => s.length > 0);
}

/**
 * Validate answers before compiling.
 *
 * @param {Record<string, string>} answers
 * @returns {{ok: boolean, missing: string[]}}
 */
export function validate(answers) {
  const missing = QUESTIONS.filter((q) => q.required && !(answers[q.id] || '').trim()).map(
    (q) => q.id
  );
  return { ok: missing.length === 0, missing };
}

/**
 * Infer a role from the combined answers.
 * @param {string} text
 * @returns {string|null}
 */
function inferRole(text) {
  const domains = [
    { re: /\b(react|vue|svelte|angular|component|frontend|ui|ux|css|tailwind|html|page)\b/gi, role: 'frontend engineer' },
    { re: /\b(api|endpoint|backend|server|database|sql|postgres|redis|fastapi|express|django)\b/gi, role: 'backend engineer' },
    { re: /\b(model|training|neural|weights|dataset|inference|llm|transformer|embedding)\b/gi, role: 'machine learning engineer' },
    { re: /\b(python|javascript|typescript|rust|go|java|code|function|bug|refactor|app|script)\b/gi, role: 'software engineer' },
    { re: /\b(resume|cover letter|interview|internship|job)\b/gi, role: 'career coach' },
    { re: /\b(essay|paper|thesis|citation|research|study|exam)\b/gi, role: 'research assistant' },
    { re: /\b(logo|brand|color|typography|layout|mockup|design)\b/gi, role: 'designer' },
  ];
  let best = null;
  let bestCount = 0;
  for (const d of domains) {
    const n = (text.match(d.re) || []).length;
    if (n > bestCount) {
      bestCount = n;
      best = d.role;
    }
  }
  return bestCount >= 1 ? best : null;
}

function cap(s) {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Compile answers into a structured prompt.
 *
 * Only what the user typed is used. Nothing is invented, and unanswered
 * optional questions are simply omitted rather than filled with a guess.
 *
 * @param {Record<string, string>} answers
 * @returns {{text: string, ok: boolean, missing: string[]}}
 */
export function compileFromAnswers(answers, opts = {}) {
  const v = validate(answers);
  if (!v.ok) return { text: '', ok: false, missing: v.missing };

  // Claude parses tag-delimited sections more reliably than markdown headings.
  const useXml = /^claude|anthropic/i.test(opts.target || '');

  const goal = (answers.goal || '').trim();
  const features = splitItems(answers.features || '');
  const audience = (answers.audience || '').trim();
  const constraints = splitItems(answers.constraints || '');
  const name = (answers.name || '').trim();

  const combined = [goal, features.join(' '), audience, constraints.join(' ')].join(' ');
  const role = inferRole(combined);

  const lines = [];

  if (role) {
    lines.push('# Role & Context', `You are a ${role}.`, '');
  }

  lines.push('# Objective', cap(name ? `${goal} (called "${name}")` : goal), '');

  if (features.length) {
    lines.push('# Requirements');
    features.forEach((f, i) => lines.push(`${i + 1}. ${cap(f)}`));
    lines.push('');
  }

  if (audience) {
    lines.push('# Audience', cap(audience), '');
  }

  if (constraints.length) {
    lines.push('# Constraints');
    for (const c of constraints) lines.push(`- ${cap(c)}`);
    lines.push('');
  }

  lines.push(
    '# Execution Guidelines',
    '- Build only what is specified above. Do not add unrequested features.',
    '- If something essential is missing, state what you need instead of guessing.',
    '- Explain any decision that is not forced by the requirements.',
    ''
  );

  const markdown = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!useXml) return { text: markdown, ok: true, missing: [] };

  // Same content, tag-delimited.
  const blocks = [
    { tag: 'role', items: role ? [`You are a ${role}.`] : [] },
    { tag: 'objective', items: [cap(name ? `${goal} (called "${name}")` : goal)] },
    { tag: 'requirements', items: features.map(cap), ordered: true },
    { tag: 'audience', items: audience ? [cap(audience)] : [] },
    { tag: 'constraints', items: constraints.map(cap) },
    {
      tag: 'execution_guidelines',
      items: [
        'Build only what is specified above. Do not add unrequested features.',
        'If something essential is missing, state what you need instead of guessing.',
        'Explain any decision that is not forced by the requirements.',
      ],
    },
  ];
  return { text: renderXml(blocks) || markdown, ok: true, missing: [] };
}
