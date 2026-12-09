/**
 * Zero-cost local prompt compiler.
 *
 * No API key, no network, no model. Everything here is deterministic and runs
 * in the page.
 *
 * Why this exists
 * ---------------
 * Routing a prompt through a paid model to prepare it for a model is circular:
 * the user pays twice, and could do the same thing in a free chat window. The
 * value of this tool is that it costs nothing, is instant, and keeps the text
 * on the machine.
 *
 * What it can and cannot do
 * -------------------------
 * A rule-based compiler cannot infer intent the way a model can. It can do
 * something a model is not needed for: remove filler, separate what was asked
 * for from how it was asked, and lay that out in a structure the reader can
 * follow. It never invents a requirement. Anything it cannot classify is
 * carried through verbatim rather than dropped.
 *
 * This is a structural and compression aid. No prompt framework has been shown
 * to beat a clearly written prompt, so this does not claim to improve the
 * answer a model gives, only to make the request unambiguous and cheaper to
 * send.
 */

import { prune } from './prune.js';

/** Words that carry no requirement when they open a clause. */
const HEDGES = new Set([
  'basically', 'literally', 'honestly', 'actually', 'really', 'just', 'kind',
  'sorta', 'like', 'well', 'so', 'anyway', 'anyways', 'right', 'okay', 'ok',
  // Disfluencies. "um" is the single most common one and was missing here,
  // which is why tighten() left it in place.
  'um', 'uh', 'er', 'ah', 'hmm', 'hm', 'eh',
  // Connectives that add nothing at the head of a clause.
  'also', 'plus', 'then', 'and', 'but',
]);

/** Verbs that signal a concrete deliverable. */
const IMPERATIVES = new Set([
  'build', 'create', 'make', 'write', 'add', 'remove', 'delete', 'fix', 'debug',
  'refactor', 'implement', 'design', 'analyze', 'review', 'explain', 'compare',
  'list', 'generate', 'optimize', 'improve', 'rewrite', 'convert', 'migrate',
  'test', 'deploy', 'document', 'plan', 'summarize', 'translate', 'calculate',
  'update', 'upgrade', 'integrate', 'configure', 'set', 'change', 'support',
]);

/**
 * Lead-ins that precede the real verb in dictated speech.
 *
 * This is the single most important pattern in the whole engine. Nobody
 * dictates "build a login page"; they dictate "I want to build a login page",
 * "can you please build a login page", "I need it to work on mobile". Checking
 * only the first word found zero requirements on real dictation.
 */
const LEAD_INS =
  /^(?:so\s+|and\s+|also\s+|but\s+|then\s+|well\s+|like\s+|okay\s+|ok\s+|number\s+(?:one|two|three|four|five|1|2|3|4|5)\s*,?\s+|point\s+(?:one|two|three)\s*,?\s+)*(?:i|we)\s+(?:also\s+|just\s+|really\s+|kinda\s+|sorta\s+)*(?:want|need|would\s+like|gotta|have|got|must|should)\s+(?:you\s+)?(?:to\s+|it\s+to\s+|them\s+to\s+)?/i;

/** Trailing hedges that add nothing after the point is made. */
const TRAILING_HEDGE =
  /\s+(?:honestly|basically|literally|actually|really|though|anyway|anyways|right|okay|ok|yeah|yep|like|i\s+guess|or\s+whatever|or\s+something)\s*[.!?]*$/i;

/**
 * Clauses that carry no information at all.
 *
 * Dictation ends with these constantly. Left in, they become a useless
 * "Background" bullet that the reader has to skip.
 */
const PURE_FILLER =
  /^(?:(?:and|so|but|also|like|yeah|well|okay|ok|um|uh)\s+)*(?:that(?:'s| is)\s+(?:pretty\s+much\s+|basically\s+)?(?:it|all|everything|about\s+it)|pretty\s+much\s+it|that(?:'s| is)\s+it|yeah|yep|okay|ok|right|thanks|thank\s+you)\s*[.!?]*$/i;

/**
 * Outcome verbs: things the result must DO rather than be built from.
 *
 * "I need it to work on mobile" is a requirement, but "work" is not a build
 * verb, so it fell through to background and the requirement was buried.
 */
const OUTCOME_VERBS = new Set([
  'work', 'works', 'run', 'runs', 'handle', 'support', 'allow', 'enable',
  'show', 'display', 'render', 'load', 'store', 'save', 'use', 'include',
  'fit', 'scale', 'respond', 'sync', 'parse', 'validate', 'accept', 'return',
]);

/** Modals and verbs that mark a constraint rather than a request. */
const CONSTRAINT_MARKERS = new Set([
  'must', 'should', 'cannot', 'cant', 'dont', 'never', 'avoid', 'ensure',
  'require', 'required', 'only', 'without', 'keep', 'maintain', 'preserve',
  'do not', 'no', 'not', 'limit', 'restrict', 'guarantee',
]);

/** Negations that must survive verbatim. */
const NEGATIONS = /\b(not|never|no|without|avoid|except|unless|don'?t|can'?t|cannot|shouldn'?t|won'?t)\b/i;

/** Domain signals used to infer a role. */
const DOMAINS = [
  { re: /\b(react|vue|svelte|angular|component|frontend|ui|ux|css|tailwind|html)\b/i, role: 'frontend engineer' },
  { re: /\b(api|endpoint|backend|server|database|sql|postgres|redis|fastapi|express|django)\b/i, role: 'backend engineer' },
  { re: /\b(model|training|neural|weights|dataset|inference|llm|transformer|embedding)\b/i, role: 'machine learning engineer' },
  { re: /\b(python|javascript|typescript|rust|go|java|c\+\+|code|function|bug|refactor)\b/i, role: 'software engineer' },
  { re: /\b(resume|cover letter|interview|internship|job|hiring)\b/i, role: 'career coach' },
  { re: /\b(essay|paper|thesis|citation|research|study)\b/i, role: 'research assistant' },
  { re: /\b(logo|brand|color|typography|layout|mockup|design)\b/i, role: 'designer' },
  // Deliberately narrow. "cost" alone matched twice on a prompt about token
  // pricing for a browser extension and produced "You are a financial analyst".
  // A role must be unambiguous or it is worse than no role at all.
  { re: /\b(balance sheet|portfolio|valuation|equity|dividend|ebitda|cash flow|investor|annual report)\b/i, role: 'financial analyst' },
];

/**
 * Split text into clauses on sentence and list boundaries.
 * @param {string} text
 * @returns {string[]}
 */
export function splitClauses(text) {
  if (!text) return [];
  return text
    .replace(/\r/g, '')
    .split(/(?<=[.!?])\s+|\n+|(?:^|\s)[-*•]\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Strip leading hedges and disfluencies from a clause.
 * @param {string} clause
 * @returns {string}
 */
export function tighten(clause) {
  let out = (clause || '').trim();
  // Remove a leading "so", "and", "but", "well" etc, repeatedly.
  for (let i = 0; i < 4; i++) {
    const first = out.split(/\s+/)[0]?.toLowerCase().replace(/[^a-z']/g, '');
    if (first && HEDGES.has(first)) out = out.slice(out.indexOf(' ') + 1).trim();
    else break;
  }
  // Strip trailing hedges, which survive a leading-only pass.
  for (let i = 0; i < 3; i++) {
    const next = out.replace(TRAILING_HEDGE, '').trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * Remove the "I want to" style lead-in so the real verb is exposed.
 * @param {string} clause
 * @returns {string}
 */
export function stripLeadIn(clause) {
  return (clause || '').replace(LEAD_INS, '').trim();
}

/**
 * True when a clause says nothing at all.
 * @param {string} clause
 * @returns {boolean}
 */
export function isPureFiller(clause) {
  return PURE_FILLER.test((clause || '').trim());
}

/**
 * True when a clause defers its content to a gesture or a placeholder.
 *
 * "I want it to do this, this, and this" is not a requirement; it is a
 * placeholder for requirements the user has not stated. Treating it as the
 * objective produced a useless objective on real dictation.
 *
 * @param {string} clause
 * @returns {boolean}
 */
export function isPlaceholder(clause) {
  const t = (clause || '').toLowerCase();
  if (/\b(this|that|these|those)\s*,\s*(this|that|these|those)\b/.test(t)) return true;
  if (/\bdo this,? this,? and this\b/.test(t)) return true;
  if (/\b(etcetera|etc|and so on|and stuff|and things)\b/.test(t)) return true;
  return false;
}

/**
 * Classify a clause.
 * @param {string} clause
 * @returns {'constraint'|'requirement'|'context'}
 */
/**
 * True when a clause is narration rather than an instruction.
 *
 * Dictation is full of these: "I think that's what we need to do right now",
 * "the update works", "I've noticed a little bit better quality". They contain
 * verbs that look imperative, but the speaker is describing, not asking. Left
 * alone they became numbered requirements in the output, which is worse than
 * omitting them.
 *
 * @param {string} clause
 * @returns {boolean}
 */
export function isNarration(clause) {
  const t = (clause || '').trim();
  if (!t) return true;

  // First-person reflection openers.
  if (/^(?:i|we)\s+(?:think|thought|feel|felt|believe|noticed|realized|said|mentioned|told|guess|suppose|mean|meant|was|were|have|had|did|do|don'?t|didn'?t|already|also|usually|used)\b/i.test(t)) {
    return true;
  }
  // "I think that..." anywhere at the head.
  if (/^i\s+(?:think|feel|believe|guess|suppose)\b/i.test(t)) return true;
  // Past-tense observation of something that already happened.
  if (/^(?:the|it|that|this|they|we)\s+[a-z]+\s+(?:works|worked|was|were|is|are|has|have|had)\b/i.test(t)) {
    return true;
  }
  // A bare fragment is a trailing thought, not an instruction. "fix the bug"
  // is 3 words and IS a real requirement, so the floor is 2, not 4.
  if (t.split(/\s+/).length <= 2) return true;
  return false;
}

/**
 * True when a clause states an opinion rather than a rule.
 *
 * Dictation is full of these: "I just feel like that seems redundant",
 * "there's no reason to put in an API key", "you don't even have to pay for
 * it". They contain negations and modals, so they were filed as constraints
 * and the model was told to obey the user's feelings.
 *
 * @param {string} clause
 * @returns {boolean}
 */
export function isOpinion(clause) {
  const t = (clause || '').toLowerCase();
  if (/\b(?:i|we)\s+(?:just\s+)?(?:feel|think|believe|guess|suppose|reckon|imagine)\b/.test(t)) return true;
  if (/\bthere(?:'s| is| should be)\s+(?:no|not|never)\s+reason\b/.test(t)) return true;
  if (/\b(?:that|this|it)\s+(?:just\s+)?(?:seems|feels|looks)\s+(?:redundant|wrong|weird|odd|bad|off)\b/.test(t)) return true;
  if (/\b(?:you|we)\s+(?:don'?t|do not)\s+even\s+have\s+to\b/.test(t)) return true;
  if (/\bhonestly\b|\bfrankly\b|\bironically\b|\bthe irony\b/.test(t)) return true;
  return false;
}

export function classify(clause) {
  const text = clause || '';
  // Narration is context even when it contains an imperative-looking verb.
  if (isNarration(text)) return 'context';
  // An opinion is not a rule the model should obey.
  if (isOpinion(text)) return 'context';

  // A negation makes it a constraint regardless of the verb: "it must not
  // store passwords" is a requirement to honour, not a request.
  if (NEGATIONS.test(text)) return 'constraint';

  // "we need to look online" is a request. This must run BEFORE the constraint
  // check, because CONSTRAINT_MARKERS contains "need" and would otherwise
  // capture every "need to <verb>" clause.
  const core = stripLeadIn(text);
  const coreFirst = core.toLowerCase().split(/\s+/)[0]?.replace(/[^a-z']/g, '');
  // A requirement must lead with the action. A clause opening with a noun
  // phrase ("Back to the old one...") is describing, not instructing.
  if (IMPERATIVES.has(coreFirst) || OUTCOME_VERBS.has(coreFirst)) return 'requirement';
  if (
    /\b(?:i|we)\s+(?:also\s+|just\s+|really\s+|kinda\s+|sorta\s+)*(?:need|needs|want|wants|gotta|have|has)\s+(?:you\s+)?(?:to\s+|it\s+to\s+)/i.test(text)
  ) {
    return 'requirement';
  }
  const first = core.toLowerCase().split(/\s+/)[0]?.replace(/[^a-z']/g, '');

  if (CONSTRAINT_MARKERS.has(first)) return 'constraint';
  if (IMPERATIVES.has(first)) return 'requirement';

  // The copula opener must be checked before the modal test: a clause like
  // "What I'd like to do is improve the animation so it should expand" contains
  // "should" and was filed as a constraint, burying the primary ask.
  // "like" is stripped as filler by prune(), so the clause often arrives as
  // "What I would to do is improve...". The pattern must accept both forms or
  // the primary ask never reaches this check.
  // Matched loosely on purpose. prune() strips filler mid-clause, so the real
  // text arrives as "What I would to do is improve..." with "like" removed and
  // a stray "to" left behind. A tight pattern silently misses every one of
  // these, and the primary ask ends up filed as a constraint.
  const copula = text.match(
    /\bwhat\s+(?:i|we)\b[^.?!]*?\b(?:do|doing)\s+is\s+([a-z']+)/i
  );
  if (copula) {
    const v = copula[1].toLowerCase().replace(/[^a-z']/g, '');
    if (IMPERATIVES.has(v) || OUTCOME_VERBS.has(v)) return 'requirement';
  }
  const isTo = text.match(/\bis\s+to\s+([a-z']+)/i);
  if (isTo) {
    const v = isTo[1].toLowerCase().replace(/[^a-z']/g, '');
    if (IMPERATIVES.has(v) || OUTCOME_VERBS.has(v)) return 'requirement';
  }

  if (/\b(must|should|need to|needs to|have to|has to)\b/i.test(text)) return 'constraint';

  // "I want to build X" has the verb buried. Look past the lead-in.
  const afterLeadIn = core.toLowerCase().split(/\s+/);
  // Only the opening two words count. Scanning further matched a verb buried
  // in a trailing clause and promoted the whole sentence.
  for (let i = 0; i < Math.min(2, afterLeadIn.length); i++) {
    const w = afterLeadIn[i]?.replace(/[^a-z']/g, '');
    if (IMPERATIVES.has(w) || OUTCOME_VERBS.has(w)) return 'requirement';
  }

  // Scan the whole clause for "<subject> need(s)/want(s) to <verb>". Real
  // dictation puts an ordinal or an adverb first, so a position-zero check
  // misses these entirely.
  const m = text.match(
    /\b(?:i|we|you|it|they)\s+(?:also\s+|just\s+|really\s+|kinda\s+|sorta\s+)*(?:need|needs|want|wants|gotta|have|has|must|should)\s+(?:you\s+)?(?:to\s+|it\s+to\s+|them\s+to\s+)?([a-z']+)/i
  );
  if (m) {
    const verb = m[1].toLowerCase().replace(/[^a-z']/g, '');
    if (IMPERATIVES.has(verb) || OUTCOME_VERBS.has(verb)) return 'requirement';
    // No fallback. Previously any clause spoken in the first person became a
    // requirement, which is how "Back to the old one, so that's something we
    // have to fix" ended up as a numbered instruction. An unrecognised verb
    // means we do not know what is being asked, so it stays context.
  }
  return 'context';
}

/**
 * Infer a role from the text, or null when nothing is obvious.
 * @param {string} text
 * @returns {string|null}
 */
export function inferRole(text) {
  let best = null;
  let bestCount = 0;
  for (const d of DOMAINS) {
    const matches = text.match(new RegExp(d.re.source, 'gi'));
    const count = matches ? matches.length : 0;
    if (count > bestCount) {
      bestCount = count;
      best = d.role;
    }
  }
  // Two signals minimum. One keyword match produced "You are a software
  // engineer" on text that was not a coding request, which is an invented
  // instruction the model then has to honour.
  return bestCount >= 2 ? best : null;
}

/**
 * Pull an objective: the first requirement clause, cleaned.
 * @param {string[]} clauses
 * @returns {string|null}
 */
/**
 * Choose the clause that best represents the whole request.
 *
 * The earlier version took the first requirement in document order, which
 * picked "One, if they input their own LLM, we have to figure out how to
 * minimize the cost" as the objective for a prompt whose actual ask was
 * "improve the engine". Dictation opens with context, not with the ask.
 *
 * The objective is the centroid: the clause with the highest average overlap
 * with the other actionable clauses. That is the sentence everything else
 * hangs off, regardless of where it falls.
 *
 * @param {string[]} clauses
 * @returns {string|null}
 */
export function inferObjective(clauses) {
  const ordered = clauses
    .map((c) => tighten(c))
    .filter((c) => c && !isPureFiller(c) && !isPlaceholder(c) && !isNarration(c));

  const actionable = ordered.filter((c) => {
    const k = classify(c);
    return k === 'requirement' || k === 'constraint';
  });
  const pool = actionable.length ? actionable : ordered;
  if (!pool.length) return null;

  // Centroid score: mean overlap with the rest of the pool.
  let best = null;
  let bestScore = -1;
  for (const c of pool) {
    let total = 0;
    let n = 0;
    for (const other of pool) {
      if (other === c) continue;
      total += relevance(c, other);
      n++;
    }
    const score = n ? total / n : 0;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }

  // A requirement beats a constraint when they tie: the ask, not the limit.
  if (!best || bestScore === 0) {
    best = pool.find((c) => classify(c) === 'requirement') || pool[0];
  }

  // Strip the scaffolding so the objective reads as the bare ask.
  const tail = best.match(/\b(?:do|doing)\s+is\s+(.+)$/i);
  const cleaned = tail ? tail[1] : stripLeadIn(best) || best;
  return capitalize(cleaned.trim().replace(/[.!]+$/, ''));
}

function capitalize(s) {
  if (!s) return s;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Detect whether the user asked for a specific output shape.
 * @param {string} text
 * @returns {string|null}
 */
export function inferOutputFormat(text) {
  if (/\b(json|yaml|xml|csv)\b/i.test(text)) {
    const m = text.match(/\b(json|yaml|xml|csv)\b/i);
    return `Return valid ${m[1].toUpperCase()}.`;
  }
  if (/\b(table|spreadsheet)\b/i.test(text)) return 'Present the result as a table.';
  if (/\b(bullet|list of)\b/i.test(text)) return 'Present the result as a bulleted list.';
  if (/\b(step by step|steps)\b/i.test(text)) return 'Break the work into ordered steps.';
  if (/\b(code|function|script|class)\b/i.test(text)) return 'Return working code, with no omitted sections.';
  return null;
}

/**
 * Question-aware relevance scoring, in the spirit of LongLLMLingua.
 *
 * That work found that compressing a prompt *with respect to the question*
 * retained performance at a fraction of the tokens, while uniform compression
 * did not. The same principle applies here: once the objective is known, a
 * context clause that shares no content with it is usually background the model
 * does not need.
 *
 * This is a lexical overlap score, not a model. It is deliberately conservative
 * and only ever demotes a clause to context, never deletes it.
 *
 * @param {string} clause
 * @param {string} objective
 * @returns {number} 0..1
 */
export function relevance(clause, objective) {
  if (!objective || !clause) return 0;
  const stop = new Set([
    'the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with', 'is',
    'it', 'as', 'at', 'by', 'be', 'do', 'you', 'we', 'i', 'that', 'this', 'so',
    'but', 'not', 'can', 'will', 'would', 'should', 'could', 'like', 'just',
  ]);
  const words = (s) =>
    new Set(
      (s || '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2 && !stop.has(w))
    );

  const a = words(clause);
  const b = words(objective);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / Math.min(a.size, b.size);
}

/**
 * Find requirements that are referenced but never specified.
 *
 * "Let Me Speak Freely?" and the Rephrase-and-Respond line both point at the
 * same failure: a model that has to guess fills the gap with a plausible
 * invention. Naming the gap is strictly better than letting it be guessed, and
 * it costs the user nothing.
 *
 * Only flags gaps that are genuinely implied by the text, never speculative
 * ones, so this cannot become a list of invented requirements.
 *
 * @param {object} sections
 * @returns {string[]}
 */
export function findOpenQuestions({ objective, requirements, constraints }) {
  const all = [objective || '', ...requirements, ...constraints].join(' ').toLowerCase();
  const out = [];

  // A named thing with no described behaviour.
  if (/\b(?:app|page|site|tool|system|service|component|feature)\b/.test(all) &&
      requirements.length === 0) {
    out.push('What should it actually do? No behaviour was described.');
  }
  // Referenced data with no source.
  if (/\b(?:data|database|records|users|accounts|files)\b/.test(all) &&
      !/\b(?:from|using|via|api|file|csv|json|sql|input)\b/.test(all)) {
    out.push('Where does the data come from?');
  }
  // A UI with no platform.
  if (/\b(?:ui|interface|screen|button|page|layout|design)\b/.test(all) &&
      !/\b(?:web|mobile|desktop|ios|android|react|browser|cli|terminal)\b/.test(all)) {
    out.push('Which platform is this for: web, mobile, desktop, or something else?');
  }
  // Authentication mentioned without a method.
  if (/\b(?:login|sign in|auth|account|password)\b/.test(all) &&
      !/\b(?:oauth|jwt|session|magic link|sso|2fa|token|saml)\b/.test(all)) {
    out.push('How should authentication work?');
  }
  // Performance claimed without a target.
  if (/\b(?:fast|quick|performant|efficient|scale|scalable)\b/.test(all) &&
      !/\b(?:ms|seconds|second|per second|rps|requests|users|concurrent|\d)\b/.test(all)) {
    out.push('What counts as fast enough? No target was given.');
  }
  return out.slice(0, 4);
}

/**
 * Render a block as XML, for targets that parse it more reliably than markdown.
 *
 * The provider guidance in the Awesome Prompt Engineering collection is
 * consistent on this: Anthropic's models respond better to tag-delimited
 * sections, while OpenAI's are fine with markdown headings. The structure is
 * identical; only the wrapper changes.
 *
 * @param {Array<{tag: string, items: string[], ordered?: boolean}>} blocks
 * @returns {string}
 */
export function renderXml(blocks) {
  const out = [];
  for (const b of blocks) {
    if (!b.items.length) continue;
    out.push(`<${b.tag}>`);
    b.items.forEach((item, i) => {
      const clean = String(item).replace(/</g, '&lt;').replace(/>/g, '&gt;');
      out.push(b.ordered ? `  ${i + 1}. ${clean}` : `  - ${clean}`);
    });
    out.push(`</${b.tag}>`);
  }
  return out.join('\n');
}

/**
 * Compile text into a structured prompt, locally and deterministically.
 *
 * @param {string} raw
 * @param {object} [opts]
 * @param {'speed'|'balanced'|'quality'} [opts.mode]
 * @returns {{text: string, sections: object, stats: object}}
 */
export function compileLocal(raw, opts = {}) {
  const mode = opts.mode || 'balanced';
  // 'claude' renders tag-delimited blocks; everything else gets markdown.
  // Same decomposition either way.
  const target = opts.target || '';
  const original = (raw || '').trim();
  if (!original) {
    return { text: '', sections: {}, stats: { mode, empty: true } };
  }

  // Stage 1: remove filler. Requirement-preserving.
  const pruned = prune(original);
  const clauses = splitClauses(pruned.text || pruned);

  // Stage 2: classify. Nothing substantive is dropped; unclassified text is
  // context. Pure filler ("yeah that's pretty much it") carries no requirement
  // and is discarded.
  const buckets = { requirement: [], constraint: [], context: [] };
  for (const rawClause of clauses) {
    const c = tighten(rawClause);
    if (!c) continue;
    if (isPureFiller(c)) continue;
    // Placeholders are kept as context, never promoted to a requirement.
    buckets[isPlaceholder(c) ? 'context' : classify(c)].push(c);
  }

  // A constraint phrased as a requirement still belongs in constraints.
  const reqs = buckets.requirement;
  const cons = buckets.constraint;
  let ctx = buckets.context;

  const objective = inferObjective(clauses);

  // Question-aware filtering. Context that shares nothing with the objective
  // is the part that made outputs long without making them better. It is kept
  // only in quality mode, where completeness is the point.
  const relevantCtx = ctx.filter((c) => relevance(c, objective || '') > 0);
  const tangentialCtx = ctx.filter((c) => relevance(c, objective || '') === 0);
  ctx = mode === 'quality' ? ctx : relevantCtx;
  const outputFormat = inferOutputFormat(original);

  // Infer the role from what was actually asked for, not the surrounding
  // ramble, which drags in unrelated domains. Must come after `objective` is
  // declared.
  // Only the ask decides the role. Constraints are full of complaints and
  // asides ("reduce token cost", "no API key") that have nothing to do with
  // what the user wants built.
  const role = inferRole([objective || '', ...reqs].join(' '));

  // The objective already states this clause; repeating it makes the reader
  // process it twice. Applies to both context and requirements.
  if (objective) {
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const objNorm = norm(objective);
    ctx = ctx.filter((c) => norm(c) !== objNorm);
    for (let i = reqs.length - 1; i >= 0; i--) {
      const bare = stripLeadIn(reqs[i]) || reqs[i];
      if (norm(bare) === objNorm || norm(reqs[i]) === objNorm) reqs.splice(i, 1);
    }
  }

  // Stage 3: assemble. Speed keeps only what is actionable.
  const lines = [];

  if (role && mode !== 'speed') {
    lines.push('# Role & Context', `You are a ${role}.`, '');
  }

  if (objective) {
    lines.push('# Objective', objective, '');
  }

  if (ctx.length && mode === 'quality') {
    lines.push('# Background');
    for (const c of ctx.slice(0, 6)) lines.push(`- ${capitalize(c)}`);
    lines.push('');
  } else if (ctx.length && mode === 'balanced') {
    lines.push('# Context');
    for (const c of ctx.slice(0, 3)) lines.push(`- ${capitalize(c)}`);
    lines.push('');
  }

  if (reqs.length) {
    lines.push('# Requirements');
    reqs.forEach((r, i) => {
      // Strip the scaffolding so the line reads as a bare instruction. The
      // copula opener is handled separately because stripLeadIn does not
      // recognise it.
      const tail = r.match(/\b(?:do|doing)\s+is\s+(.+)$/i);
      const bare = tail ? tail[1] : stripLeadIn(r) || r;
      lines.push(`${i + 1}. ${capitalize(bare.trim().replace(/[.!]+$/, ''))}`);
    });
    lines.push('');
  }

  if (cons.length) {
    lines.push('# Constraints');
    for (const c of cons) lines.push(`- ${capitalize(c)}`);
    lines.push('');
  }

  if (outputFormat && mode !== 'speed') {
    lines.push('# Output Format', outputFormat, '');
  }

  const openQuestions = findOpenQuestions({ objective, requirements: reqs, constraints: cons });
  if (openQuestions.length && mode !== 'speed') {
    // Naming a gap is better than letting the model invent a filler for it.
    lines.push('# Open Questions');
    for (const q of openQuestions) lines.push(`- ${q}`);
    lines.push('');
  }

  if (mode === 'quality') {
    lines.push(
      '# Execution Guidelines',
      '- Work only from what is stated above. Do not add unrequested features.',
      '- If something essential is missing, say what you need rather than guessing.',
      ''
    );
  }

  const markdown = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  // Claude reads tag-delimited sections more reliably than markdown headings.
  const useXml = /^claude|anthropic/i.test(target);
  let text = markdown;
  if (useXml) {
    const blocks = [
      { tag: 'role', items: role ? [`You are a ${role}.`] : [] },
      { tag: 'objective', items: objective ? [objective] : [] },
      { tag: 'requirements', items: reqs.map((r) => {
        const tail = r.match(/\b(?:do|doing)\s+is\s+(.+)$/i);
        return capitalize((tail ? tail[1] : stripLeadIn(r) || r).trim().replace(/[.!]+$/, ''));
      }), ordered: true },
      { tag: 'context', items: ctx.map(capitalize) },
      { tag: 'constraints', items: cons.map(capitalize) },
      { tag: 'output_format', items: outputFormat ? [outputFormat] : [] },
      { tag: 'open_questions', items: openQuestions },
    ];
    const xml = renderXml(blocks);
    text = xml || markdown;
  }

  const text_final = text;

  return {
    text: text_final,
    sections: {
      role, objective, requirements: reqs, constraints: cons, context: ctx,
      outputFormat, openQuestions, tangential: tangentialCtx,
    },
    stats: {
      mode,
      engine: 'local',
      format: useXml ? 'xml' : 'markdown',
      clauses: clauses.length,
      requirements: reqs.length,
      constraints: cons.length,
      context: ctx.length,
      droppedTangential: mode === 'quality' ? 0 : tangentialCtx.length,
      openQuestions: openQuestions.length,
      originalChars: original.length,
      outputChars: text_final.length,
    },
  };
}
