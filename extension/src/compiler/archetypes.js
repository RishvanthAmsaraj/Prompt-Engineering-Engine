/**
 * Archetype-driven question sets for "Help Me Prompt".
 *
 * Why archetypes
 * --------------
 * The rewrite path has to infer what the user wants from a ramble, and a rule
 * engine is bad at that. Asking is not: the user already knows what they want,
 * and the questions are the same ones a competent engineer would ask.
 *
 * A single flat question list asks for too little. "What are you doing?" has a
 * different answer for building an app, researching a topic, and asking a
 * factual question, and the follow-ups differ completely. Branching by
 * archetype means each path asks what actually matters for that kind of work.
 *
 * Everything is local. No model call.
 */

/**
 * The archetypes, in the order they are offered.
 * Each has a label, a one-line description, and its own question set.
 */
export const ARCHETYPES = [
  {
    id: 'build',
    label: 'Building something',
    blurb: 'Software, a plugin, an API, a script, a design.',
    questions: [
      { id: 'what', question: 'What are you building?', hint: 'One sentence. "A habit tracker", "A Chrome extension", "A REST API".', required: true },
      { id: 'platform', question: 'What is it built on?', hint: 'Language, framework, where it runs: web, mobile, desktop, CLI.', required: true },
      { id: 'behaviour', question: 'What should it do?', hint: 'The core behaviours, one per line.', required: true },
      { id: 'users', question: 'Who uses it, and how?', hint: 'A developer reading the code? A customer on a phone?', required: false },
      { id: 'constraints', question: 'What must it respect?', hint: 'No external libraries, must run offline, specific style, performance targets.', required: false },
      { id: 'done', question: 'What does finished look like?', hint: 'The check you would run to know it works.', required: false },
      { id: 'name', question: 'What is it called?', hint: 'Optional.', required: false },
    ],
  },
  {
    id: 'research',
    label: 'Researching something',
    blurb: 'Understanding a topic, comparing options, finding sources.',
    questions: [
      { id: 'topic', question: 'What do you want to understand?', hint: 'Be specific. "How does X work" beats "tell me about X".', required: true },
      { id: 'depth', question: 'How deep do you need to go?', hint: 'A quick overview, a working understanding, or an expert-level treatment?', required: true },
      { id: 'sources', question: 'What sources are acceptable?', hint: 'Peer-reviewed only? Official docs? Any source? A specific time range?', required: false },
      { id: 'known', question: 'What do you already know?', hint: 'Saves the model explaining things you already understand.', required: false },
      { id: 'output', question: 'What should the answer look like?', hint: 'A summary, a comparison table, a reading list, a decision.', required: false },
      { id: 'avoid', question: 'Anything to leave out?', hint: 'Topics, sources, or angles you do not want.', required: false },
    ],
  },
  {
    id: 'ask',
    label: 'Asking a question',
    blurb: 'A direct factual, conceptual, or how-to question.',
    questions: [
      { id: 'question', question: 'What is your question?', hint: 'Ask it as you would ask a colleague.', required: true },
      { id: 'context', question: 'What prompted it?', hint: 'The situation you are in when you need the answer.', required: false },
      { id: 'level', question: 'What level of answer do you want?', hint: 'One line, a paragraph, or a full explanation?', required: false },
      { id: 'tried', question: 'What have you already tried?', hint: 'Stops the model repeating things that did not work.', required: false },
      { id: 'avoid', question: 'Anything to skip?', hint: 'Background you already have, or approaches you do not want.', required: false },
    ],
  },
  {
    id: 'write',
    label: 'Writing something',
    blurb: 'An essay, email, cover letter, report, or message.',
    questions: [
      { id: 'piece', question: 'What are you writing?', hint: 'A cover letter, a cold email, an essay, a report.', required: true },
      { id: 'audience', question: 'Who reads it?', hint: 'A hiring manager, a professor, a client, a teammate.', required: true },
      { id: 'goal', question: 'What should it achieve?', hint: 'Get an interview, explain a decision, persuade, inform.', required: false },
      { id: 'tone', question: 'What tone?', hint: 'Formal, direct, warm, concise. Anything to avoid?', required: false },
      { id: 'length', question: 'How long?', hint: 'A paragraph, one page, three pages.', required: false },
      { id: 'must', question: 'What must it include?', hint: 'Specific facts, achievements, or phrases.', required: false },
    ],
  },
  {
    id: 'fix',
    label: 'Fixing or debugging',
    blurb: 'Something is broken, slow, or behaving wrongly.',
    questions: [
      { id: 'symptom', question: 'What is happening?', hint: 'What you see, not what you think the cause is.', required: true },
      { id: 'expected', question: 'What should happen instead?', hint: 'The behaviour you expected.', required: true },
      { id: 'environment', question: 'Where does it happen?', hint: 'Language, version, OS, browser, framework.', required: false },
      { id: 'tried', question: 'What have you already tried?', hint: 'Stops the model suggesting things you ruled out.', required: false },
      { id: 'repro', question: 'Can you reproduce it reliably?', hint: 'Every time, sometimes, or only under certain conditions?', required: false },
      { id: 'error', question: 'Any exact error text?', hint: 'Paste it verbatim. It matters.', required: false },
    ],
  },
];

/**
 * @param {string} id
 * @returns {object|null}
 */
export function archetypeById(id) {
  return ARCHETYPES.find((a) => a.id === id) || null;
}

/**
 * @param {string} id
 * @returns {Array}
 */
export function questionsFor(id) {
  return archetypeById(id)?.questions || [];
}

/**
 * Validate answers against the archetype's required questions.
 * @param {string} archetypeId
 * @param {Record<string,string>} answers
 * @returns {{ok: boolean, missing: string[]}}
 */
export function validateArchetype(archetypeId, answers) {
  const qs = questionsFor(archetypeId);
  const missing = qs
    .filter((q) => q.required && !(answers[q.id] || '').trim())
    .map((q) => q.id);
  return { ok: missing.length === 0, missing };
}

/**
 * Split a multi-line answer into items.
 * @param {string} text
 * @returns {string[]}
 */
function items(text) {
  return (text || '')
    .split(/\n+|(?:^|\s)[-*•]\s+/)
    .map((s) => s.replace(/^\s*[-*•\d.)\s]+/, '').trim())
    .filter(Boolean);
}

function cap(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

const ROLE = [
  { re: /\b(react|vue|svelte|angular|frontend|ui|ux|css|tailwind|html|component|page)\b/gi, role: 'frontend engineer' },
  { re: /\b(api|endpoint|backend|server|database|sql|postgres|redis|fastapi|express|django)\b/gi, role: 'backend engineer' },
  { re: /\b(model|training|neural|weights|dataset|inference|llm|transformer|embedding)\b/gi, role: 'machine learning engineer' },
  { re: /\b(python|javascript|typescript|rust|go|java|code|function|bug|refactor|app|script|extension|plugin)\b/gi, role: 'software engineer' },
  { re: /\b(resume|cover letter|interview|internship|job|hiring)\b/gi, role: 'career coach' },
  { re: /\b(essay|paper|thesis|citation|research|study|exam)\b/gi, role: 'research assistant' },
  { re: /\b(logo|brand|color|typography|layout|mockup|design)\b/gi, role: 'designer' },
];

function inferRole(text) {
  let best = null;
  let bestCount = 0;
  for (const d of ROLE) {
    const n = (text.match(d.re) || []).length;
    if (n > bestCount) {
      bestCount = n;
      best = d.role;
    }
  }
  return bestCount >= 2 ? best : null;
}

/**
 * Compile answers into a prompt shaped for the chosen archetype.
 *
 * Only what the user typed is used. Unanswered optional questions produce no
 * section rather than a guess.
 *
 * @param {string} archetypeId
 * @param {Record<string,string>} answers
 * @param {object} [opts]
 * @param {string} [opts.target]
 * @returns {{text: string, ok: boolean, missing: string[]}}
 */
export function compileArchetype(archetypeId, answers, opts = {}) {
  const v = validateArchetype(archetypeId, answers);
  if (!v.ok) return { text: '', ok: false, missing: v.missing };

  const a = (k) => (answers[k] || '').trim();
  const all = Object.values(answers).join(' ');
  const role = inferRole(all);
  const useXml = /^claude|anthropic/i.test(opts.target || '');

  /** @type {Array<{tag: string, title: string, items: string[], ordered?: boolean}>} */
  const blocks = [];
  const push = (tag, title, list, ordered = false) => {
    const clean = (list || []).filter(Boolean);
    if (clean.length) blocks.push({ tag, title, items: clean, ordered });
  };

  if (role) push('role', 'Role & Context', [`You are a ${role}.`]);

  switch (archetypeId) {
    case 'build':
      push('objective', 'Objective', [`Build ${a('what')}${a('name') ? ` (called "${a('name')}")` : ''}.`]);
      push('platform', 'Platform', [cap(a('platform'))]);
      push('requirements', 'Requirements', items(a('behaviour')).map(cap), true);
      push('audience', 'Audience', a('users') ? [cap(a('users'))] : []);
      push('constraints', 'Constraints', items(a('constraints')).map(cap));
      push('acceptance', 'Acceptance Criteria', items(a('done')).map(cap));
      break;

    case 'research':
      push('objective', 'Objective', [`Explain ${a('topic')} at ${a('depth') || 'a working'} level.`]);
      push('known', 'What I Already Know', a('known') ? [cap(a('known'))] : []);
      push('sources', 'Source Requirements', items(a('sources')).map(cap));
      push('output_format', 'Output Format', a('output') ? [cap(a('output'))] : []);
      push('exclude', 'Exclude', items(a('avoid')).map(cap));
      break;

    case 'ask':
      push('objective', 'Question', [cap(a('question'))]);
      push('context', 'Context', a('context') ? [cap(a('context'))] : []);
      push('depth', 'Answer Depth', a('level') ? [cap(a('level'))] : []);
      push('tried', 'Already Tried', items(a('tried')).map(cap));
      push('exclude', 'Exclude', items(a('avoid')).map(cap));
      break;

    case 'write':
      push('objective', 'Objective', [`Write ${a('piece')} for ${a('audience')}.`]);
      push('goal', 'Goal', a('goal') ? [cap(a('goal'))] : []);
      push('tone', 'Tone', a('tone') ? [cap(a('tone'))] : []);
      push('length', 'Length', a('length') ? [cap(a('length'))] : []);
      push('must_include', 'Must Include', items(a('must')).map(cap));
      break;

    case 'fix':
      push('symptom', 'Symptom', [cap(a('symptom'))]);
      push('expected', 'Expected Behaviour', [cap(a('expected'))]);
      push('environment', 'Environment', a('environment') ? [cap(a('environment'))] : []);
      push('error', 'Exact Error', a('error') ? [a('error')] : []);
      push('tried', 'Already Tried', items(a('tried')).map(cap));
      push('reproduction', 'Reproduction', a('repro') ? [cap(a('repro'))] : []);
      break;

    default:
      return { text: '', ok: false, missing: [] };
  }

  // Every archetype gets the same guard: do not invent, ask when unsure.
  const guidelines = [
    'Work only from what is stated above. Do not add unrequested features.',
    'If something essential is missing, say what you need instead of guessing.',
  ];
  if (archetypeId === 'fix') {
    guidelines.push('Explain the cause before proposing a change.');
  } else if (archetypeId === 'research') {
    guidelines.push('Say when a claim is uncertain, and distinguish evidence from inference.');
  } else if (archetypeId === 'write') {
    guidelines.push('Do not invent facts, credentials, or achievements.');
  }
  push('execution_guidelines', 'Execution Guidelines', guidelines);

  const markdown = blocks
    .map((b) => {
      const head = `# ${b.title}`;
      const body = b.ordered
        ? b.items.map((x, i) => `${i + 1}. ${x}`)
        : b.items.map((x) => `- ${x}`);
      return [head, ...body, ''].join('\n');
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!useXml) return { text: markdown, ok: true, missing: [] };

  const xml = blocks
    .map((b) => {
      const body = b.ordered
        ? b.items.map((x, i) => `  ${i + 1}. ${x}`)
        : b.items.map((x) => `  - ${x}`);
      return [`<${b.tag}>`, ...body, `</${b.tag}>`].join('\n');
    })
    .join('\n');

  return { text: xml || markdown, ok: true, missing: [] };
}
